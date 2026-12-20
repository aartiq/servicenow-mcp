/**
 * MCP Events extension (`io.modelcontextprotocol/events`, SEP-3415, Beta), poll delivery.
 *
 * Wire format (protocol revision 2026-07-28 and later, specification/beta/events in ext-events):
 * - `server/discover` declares `capabilities.extensions["io.modelcontextprotocol/events"]: {}`. The
 *   set of event types is fixed, so `listChanged` is not offered. 2025-era initialize results never
 *   name it (TaskAwareServer.getCapabilities). NOWAIKIT_MCP_EVENTS=false turns it off.
 * - `events/list` returns the event types: incident.changed, change_request.changed and
 *   approval.requested. Each supports `poll` only.
 * - `events/poll` { name, arguments, cursor, maxAgeMs, maxEvents } answers
 *   { events, cursor, truncated, hasMore, nextPollMs }. The first poll with a null cursor returns no
 *   events and a cursor for "now". Nothing is kept per client: the cursor carries the position
 *   (the last sys_updated_on and sys_id seen), so every poll is self-contained.
 * - `events/stream`, `events/subscribe` and `events/unsubscribe` answer Unsupported (-32026), because
 *   no event type offers push or webhook delivery.
 *
 * ServiceNow is only read when a client polls. Each poll is one Table API read as the caller (the
 * delegated per-user token when there is one), so ACLs decide what an event can show.
 */
import * as z from 'zod';
import { ProtocolError, ProtocolErrorCode, type Server, type ServerCapabilities } from '@modelcontextprotocol/server';
import type { ServiceNowClient } from '../servicenow/client.js';
import { instanceManager } from '../servicenow/instances.js';
import { getDelegatedAuth, strictDelegationViolation } from '../utils/request-context.js';
import { ServiceNowError } from '../utils/errors.js';
import { logger } from '../utils/logging.js';

export const EVENTS_EXTENSION = 'io.modelcontextprotocol/events';

/** Error codes from the extension (SEP-3415 Error Handling). */
export const EVENT_ERRORS = {
  NotFound: -32023,
  Forbidden: -32024,
  ResourceExhausted: -32025,
  Unsupported: -32026,
} as const;

const SYS_ID_RE = /^[0-9a-f]{32}$/i;
const INSTANCE_RE = /^[A-Za-z0-9_.-]{1,64}$/;
/** sys_updated_on raw values are UTC `YYYY-MM-DD HH:MM:SS`. */
const STAMP_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

/** On unless NOWAIKIT_MCP_EVENTS is false, 0, off or no. */
export function eventsEnabled(): boolean {
  const v = (process.env.NOWAIKIT_MCP_EVENTS ?? '').trim().toLowerCase();
  return !['false', '0', 'off', 'no'].includes(v);
}

export function eventCapabilities(): ServerCapabilities {
  return eventsEnabled() ? { extensions: { [EVENTS_EXTENSION]: {} } } : {};
}

/** Suggested wait between polls. NOWAIKIT_EVENTS_POLL_MS, at least 5 s, default 30 s. */
export function nextPollMs(): number {
  const n = Number(process.env.NOWAIKIT_EVENTS_POLL_MS);
  return Number.isFinite(n) && n > 0 ? Math.max(5_000, Math.round(n)) : 30_000;
}

/** How far back a stored cursor may replay. NOWAIKIT_EVENTS_MAX_REPLAY_HOURS, default 168 (7 days). */
function maxReplayMs(): number {
  const n = Number(process.env.NOWAIKIT_EVENTS_MAX_REPLAY_HOURS);
  return (Number.isFinite(n) && n > 0 ? n : 168) * 3_600_000;
}

const DEFAULT_MAX_EVENTS = 25;
const MAX_EVENTS = 100;

// ─── Event types ─────────────────────────────────────────────────────────────

type Args = Record<string, unknown>;
type Row = Record<string, unknown>;

interface EventDef {
  name: string;
  title: string;
  description: string;
  table: string;
  inputSchema: { type: 'object'; properties: Record<string, unknown>; additionalProperties: false };
  payloadSchema: Record<string, unknown>;
  /** Extra fields read besides sys_id, sys_updated_on, sys_created_on and sys_mod_count. */
  fields: string[];
  /** Encoded-query filter for the subscription arguments (already validated). */
  filter: (args: Args) => string;
  payload: (row: Row, client: ServiceNowClient) => Record<string, unknown>;
}

const instanceArg = { type: 'string', description: 'Configured instance name to watch (default: the current instance)' };
const assignmentGroupArg = { type: 'string', pattern: '^[0-9a-fA-F]{32}$', description: 'Only records assigned to this group (sys_id)' };
const assignedToMeArg = { type: 'boolean', default: false, description: 'Only records assigned to the signed-in user' };
const newOnlyArg = { type: 'boolean', default: false, description: 'Only newly created records, not later updates' };
const activeOnlyArg = { type: 'boolean', default: true, description: 'Only active records' };

/** Raw value of a field from a display_value=all row. */
function val(row: Row, field: string): string {
  const f = row[field];
  if (f && typeof f === 'object') return String((f as { value?: unknown }).value ?? '');
  return f === undefined || f === null ? '' : String(f);
}

/** Display value of a field from a display_value=all row. */
function disp(row: Row, field: string): string {
  const f = row[field];
  if (f && typeof f === 'object') return String((f as { display_value?: unknown }).display_value ?? (f as { value?: unknown }).value ?? '');
  return f === undefined || f === null ? '' : String(f);
}

function isoOf(stamp: string): string {
  return STAMP_RE.test(stamp) ? `${stamp.replace(' ', 'T')}Z` : stamp;
}

function common(args: Args): string[] {
  const parts: string[] = [];
  if (args['active_only'] !== false) parts.push('active=true');
  if (typeof args['assignment_group'] === 'string') parts.push(`assignment_group=${args['assignment_group']}`);
  if (args['assigned_to_me'] === true) parts.push('assigned_to=javascript:gs.getUserID()');
  if (args['new_only'] === true) parts.push('sys_mod_count=0');
  return parts;
}

const created = (row: Row) => val(row, 'sys_mod_count') === '0';

export const EVENT_TYPES: EventDef[] = [
  {
    name: 'incident.changed',
    title: 'Incident created or updated',
    description: 'Fires when an incident is created or updated. Filter by priority, assignment group, your own assignments, or new incidents only.',
    table: 'incident',
    inputSchema: {
      type: 'object',
      properties: {
        priority: { type: 'array', items: { type: 'string', enum: ['1', '2', '3', '4', '5'] }, description: 'Only these priorities, for example ["1","2"]' },
        assignment_group: assignmentGroupArg,
        assigned_to_me: assignedToMeArg,
        new_only: newOnlyArg,
        active_only: activeOnlyArg,
        instance: instanceArg,
      },
      additionalProperties: false,
    },
    payloadSchema: {
      type: 'object',
      properties: {
        sys_id: { type: 'string' }, number: { type: 'string' }, short_description: { type: 'string' },
        priority: { type: 'string' }, state: { type: 'string' }, assignment_group: { type: 'string' },
        assigned_to: { type: 'string' }, created: { type: 'boolean' },
        updated_on: { type: 'string', format: 'date-time' }, url: { type: 'string' },
      },
    },
    fields: ['number', 'short_description', 'priority', 'state', 'assignment_group', 'assigned_to'],
    filter: (args) => {
      const parts = common(args);
      const p = args['priority'];
      if (Array.isArray(p) && p.length) parts.push(`priorityIN${p.join(',')}`);
      return parts.join('^');
    },
    payload: (row, client) => ({
      sys_id: val(row, 'sys_id'), number: disp(row, 'number'), short_description: disp(row, 'short_description'),
      priority: disp(row, 'priority'), state: disp(row, 'state'), assignment_group: disp(row, 'assignment_group'),
      assigned_to: disp(row, 'assigned_to'), created: created(row), updated_on: isoOf(val(row, 'sys_updated_on')),
      url: client.recordUrl('incident', val(row, 'sys_id')),
    }),
  },
  {
    name: 'change_request.changed',
    title: 'Change request created or updated',
    description: 'Fires when a change request is created or updated. Filter by change type, assignment group, your own assignments, or new changes only.',
    table: 'change_request',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'array', items: { type: 'string', enum: ['normal', 'standard', 'emergency'] }, description: 'Only these change types' },
        assignment_group: assignmentGroupArg,
        assigned_to_me: assignedToMeArg,
        new_only: newOnlyArg,
        active_only: activeOnlyArg,
        instance: instanceArg,
      },
      additionalProperties: false,
    },
    payloadSchema: {
      type: 'object',
      properties: {
        sys_id: { type: 'string' }, number: { type: 'string' }, short_description: { type: 'string' },
        type: { type: 'string' }, state: { type: 'string' }, risk: { type: 'string' }, approval: { type: 'string' },
        start_date: { type: 'string' }, end_date: { type: 'string' }, assignment_group: { type: 'string' },
        created: { type: 'boolean' }, updated_on: { type: 'string', format: 'date-time' }, url: { type: 'string' },
      },
    },
    fields: ['number', 'short_description', 'type', 'state', 'risk', 'approval', 'start_date', 'end_date', 'assignment_group'],
    filter: (args) => {
      const parts = common(args);
      const t = args['type'];
      if (Array.isArray(t) && t.length) parts.push(`typeIN${t.join(',')}`);
      return parts.join('^');
    },
    payload: (row, client) => ({
      sys_id: val(row, 'sys_id'), number: disp(row, 'number'), short_description: disp(row, 'short_description'),
      type: disp(row, 'type'), state: disp(row, 'state'), risk: disp(row, 'risk'), approval: disp(row, 'approval'),
      start_date: disp(row, 'start_date'), end_date: disp(row, 'end_date'), assignment_group: disp(row, 'assignment_group'),
      created: created(row), updated_on: isoOf(val(row, 'sys_updated_on')),
      url: client.recordUrl('change_request', val(row, 'sys_id')),
    }),
  },
  {
    name: 'approval.requested',
    title: 'Approval waiting for a decision',
    description: 'Fires when an approval enters the requested state. By default only approvals assigned to the signed-in user.',
    table: 'sysapproval_approver',
    inputSchema: {
      type: 'object',
      properties: {
        mine_only: { type: 'boolean', default: true, description: 'Only approvals where the signed-in user is the approver' },
        instance: instanceArg,
      },
      additionalProperties: false,
    },
    payloadSchema: {
      type: 'object',
      properties: {
        sys_id: { type: 'string' }, approval_for: { type: 'string' }, source_table: { type: 'string' },
        approver: { type: 'string' }, due_date: { type: 'string' },
        updated_on: { type: 'string', format: 'date-time' }, url: { type: 'string' },
      },
    },
    fields: ['sysapproval', 'source_table', 'approver', 'due_date', 'state'],
    filter: (args) => {
      const parts = ['state=requested'];
      if (args['mine_only'] !== false) parts.push('approver=javascript:gs.getUserID()');
      return parts.join('^');
    },
    payload: (row, client) => ({
      sys_id: val(row, 'sys_id'), approval_for: disp(row, 'sysapproval'), source_table: val(row, 'source_table'),
      approver: disp(row, 'approver'), due_date: disp(row, 'due_date'), updated_on: isoOf(val(row, 'sys_updated_on')),
      url: client.recordUrl('sysapproval_approver', val(row, 'sys_id')),
    }),
  },
];

export function listEventsResult() {
  return {
    events: EVENT_TYPES.map((e) => ({
      name: e.name,
      title: e.title,
      description: e.description,
      delivery: ['poll'],
      inputSchema: e.inputSchema,
      payloadSchema: e.payloadSchema,
    })),
  };
}

// ─── Arguments ───────────────────────────────────────────────────────────────

function invalid(message: string): ProtocolError {
  return new ProtocolError(ProtocolErrorCode.InvalidParams, message);
}

/** Validate subscription arguments against the event type's inputSchema. Throws InvalidParams. */
export function validateArgs(def: EventDef, raw: unknown): Args {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw invalid('arguments must be an object');
  const args = raw as Args;
  const props = def.inputSchema.properties as Record<string, { type: string; items?: { enum?: string[] }; pattern?: string }>;
  for (const [k, v] of Object.entries(args)) {
    const spec = props[k];
    if (!spec) throw invalid(`Unknown argument "${k}" for ${def.name}`);
    if (spec.type === 'boolean' && typeof v !== 'boolean') throw invalid(`${k} must be a boolean`);
    if (spec.type === 'string') {
      if (typeof v !== 'string') throw invalid(`${k} must be a string`);
      if (k === 'assignment_group' && !SYS_ID_RE.test(v)) throw invalid('assignment_group must be a 32-character sys_id');
      if (k === 'instance' && !INSTANCE_RE.test(v)) throw invalid('instance must be a configured instance name');
    }
    if (spec.type === 'array') {
      const allowed = spec.items?.enum ?? [];
      if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !allowed.includes(x))) {
        throw invalid(`${k} must be an array of: ${allowed.join(', ')}`);
      }
    }
  }
  return args;
}

// ─── Cursors ─────────────────────────────────────────────────────────────────

/** A position in one event type's stream: the last sys_updated_on and sys_id delivered. */
export interface Position { t: string; id: string }

export function encodeCursor(name: string, pos: Position): string {
  return Buffer.from(JSON.stringify({ v: 1, e: name, t: pos.t, id: pos.id }), 'utf8').toString('base64url');
}

export function decodeCursor(name: string, cursor: string): Position {
  let parsed: unknown;
  try { parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')); } catch { throw invalid('cursor is not one this server issued'); }
  const c = parsed as { v?: unknown; e?: unknown; t?: unknown; id?: unknown };
  if (c?.v !== 1 || typeof c.t !== 'string' || !STAMP_RE.test(c.t) || typeof c.id !== 'string' || (c.id !== '' && !SYS_ID_RE.test(c.id))) {
    throw invalid('cursor is not one this server issued');
  }
  if (c.e !== name) throw invalid(`cursor belongs to ${String(c.e)}, not ${name}`);
  return { t: c.t, id: c.id };
}

/** `YYYY-MM-DD HH:MM:SS` in UTC, the format of raw sys_updated_on values. */
export function stampOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

/** Rows strictly after a position, oldest first. */
export function afterQuery(filter: string, pos: Position): string {
  const f = filter ? `${filter}^` : '';
  const order = '^ORDERBYsys_updated_on^ORDERBYsys_id';
  if (!pos.id) return `${f}sys_updated_on>=${pos.t}${order}`;
  return `${f}sys_updated_on>${pos.t}^NQ${f}sys_updated_on=${pos.t}^sys_id>${pos.id}${order}`;
}

// ─── Poll ────────────────────────────────────────────────────────────────────

export interface PollParams {
  name: string;
  arguments?: unknown;
  cursor?: string | null;
  maxAgeMs?: number;
  maxEvents?: number;
}

function clientFor(instance: unknown): ServiceNowClient {
  if (strictDelegationViolation('events_poll') === 'DELEGATION_REQUIRED') {
    throw new ProtocolError(EVENT_ERRORS.Forbidden, 'Forbidden', { reason: 'Strict delegated-auth mode is on and this request carries no delegated token.' });
  }
  const delegated = getDelegatedAuth();
  if (typeof instance === 'string' && !delegated?.bearerToken && !instanceManager.info(instance)) {
    throw invalid(`Unknown instance "${instance}". Configured: ${instanceManager.listNames().join(', ')}`);
  }
  const base = instanceManager.getClient(typeof instance === 'string' && !delegated?.bearerToken ? instance : undefined);
  return delegated?.bearerToken ? base.withUser({ bearerToken: delegated.bearerToken, instanceUrl: delegated.instanceUrl }) : base;
}

function rowFields(def: EventDef): string {
  return ['sys_id', 'sys_updated_on', 'sys_created_on', 'sys_mod_count', ...def.fields].join(',');
}

/** Turn a ServiceNow failure into the extension's error vocabulary. */
function mapError(error: unknown): never {
  if (error instanceof ProtocolError) throw error;
  const status = (error as { status?: number; statusCode?: number })?.status ?? (error as { statusCode?: number })?.statusCode;
  const code = error instanceof ServiceNowError ? error.code : '';
  const message = error instanceof Error ? error.message : String(error);
  if (status === 401 || status === 403 || /ACCESS_DENIED|FORBIDDEN|UNAUTHORIZED|AUTH/.test(code)) {
    throw new ProtocolError(EVENT_ERRORS.Forbidden, 'Forbidden', { reason: message.slice(0, 300) });
  }
  if (status === 429 || /RATE_LIMIT/.test(code)) {
    throw new ProtocolError(EVENT_ERRORS.ResourceExhausted, 'ResourceExhausted', { limit: 'upstream_rate_limit' });
  }
  throw new ProtocolError(ProtocolErrorCode.InternalError, `Could not read ServiceNow: ${message.slice(0, 300)}`);
}

export async function pollEvents(params: PollParams, clientOverride?: ServiceNowClient) {
  const def = EVENT_TYPES.find((e) => e.name === params.name);
  if (!def) throw new ProtocolError(EVENT_ERRORS.NotFound, `Unknown event type: ${params.name}`, { kind: 'event' });
  const args = validateArgs(def, params.arguments);
  const maxEvents = Math.min(MAX_EVENTS, Math.max(1, Math.floor(Number(params.maxEvents) || DEFAULT_MAX_EVENTS)));
  const client = clientOverride ?? clientFor(args['instance']);
  const filter = def.filter(args);
  const fields = rowFields(def);

  try {
    // Null (or absent) cursor: start from now. The newest matching row is the watermark, so the
    // instance's own clock decides what "later" means and nothing is replayed.
    if (params.cursor === undefined || params.cursor === null) {
      const top = await client.queryRecords({ table: def.table, query: `${filter ? `${filter}^` : ''}ORDERBYDESCsys_updated_on^ORDERBYDESCsys_id`, fields: 'sys_id,sys_updated_on', limit: 1 });
      const row = top.records[0] as Row | undefined;
      const pos: Position = row ? { t: val(row, 'sys_updated_on'), id: val(row, 'sys_id') } : { t: stampOf(Date.now()), id: '' };
      return { events: [], cursor: encodeCursor(def.name, pos), truncated: false, hasMore: false, nextPollMs: nextPollMs() };
    }

    let pos = decodeCursor(def.name, params.cursor);
    let truncated = false;
    // Replay floor: the later of the client's maxAgeMs and our own ceiling. Moving past the cursor
    // means events were skipped, which the client learns from truncated: true.
    const ages = [maxReplayMs()];
    if (typeof params.maxAgeMs === 'number' && params.maxAgeMs >= 0) ages.push(params.maxAgeMs);
    const floor = stampOf(Date.now() - Math.min(...ages));
    if (pos.t < floor) {
      pos = { t: floor, id: '' };
      truncated = true;
    }

    const page = await client.queryRecords({ table: def.table, query: afterQuery(filter, pos), fields, limit: maxEvents + 1, displayValue: 'all' });
    const rows = page.records as Row[];
    const hasMore = rows.length > maxEvents;
    const batch = rows.slice(0, maxEvents);
    const events = batch.map((row) => ({
      eventId: `${def.table}:${val(row, 'sys_id')}:${val(row, 'sys_mod_count') || val(row, 'sys_updated_on')}`,
      name: def.name,
      timestamp: isoOf(val(row, 'sys_updated_on')),
      data: def.payload(row, client),
    }));
    const last = batch[batch.length - 1];
    const next: Position = last ? { t: val(last, 'sys_updated_on'), id: val(last, 'sys_id') } : pos;
    return { events, cursor: encodeCursor(def.name, next), truncated, hasMore, nextPollMs: nextPollMs() };
  } catch (error) {
    logger.warn(`events/poll ${def.name} failed: ${error instanceof Error ? error.message : String(error)}`);
    return mapError(error);
  }
}

// ─── Handlers ────────────────────────────────────────────────────────────────

const ListParams = z.object({ cursor: z.string().optional() }).passthrough();
const SubscriptionParams = z.object({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
  cursor: z.string().nullable().optional(),
  maxAgeMs: z.number().int().min(0).optional(),
  maxEvents: z.number().int().min(1).optional(),
}).passthrough();
const AnyParams = z.object({}).passthrough();

function unsupportedMode(mode: 'push' | 'webhook'): ProtocolError {
  return new ProtocolError(EVENT_ERRORS.Unsupported, `No event type here offers ${mode} delivery. Use events/poll.`, { feature: 'deliveryMode', value: mode });
}

/** events/list, events/poll, and Unsupported answers for the push and webhook methods. */
export function registerEventHandlers(server: Server): void {
  if (!eventsEnabled()) return;
  // Three event types: always one page, never a nextCursor.
  server.setRequestHandler('events/list', { params: ListParams }, async () => listEventsResult());
  server.setRequestHandler('events/poll', { params: SubscriptionParams }, async (params) => pollEvents(params as PollParams));
  server.setRequestHandler('events/stream', { params: SubscriptionParams }, async () => { throw unsupportedMode('push'); });
  server.setRequestHandler('events/subscribe', { params: AnyParams }, async () => { throw unsupportedMode('webhook'); });
  server.setRequestHandler('events/unsubscribe', { params: AnyParams }, async () => {
    throw new ProtocolError(EVENT_ERRORS.NotFound, 'No webhook subscriptions exist on this server.', { kind: 'subscription' });
  });
}
