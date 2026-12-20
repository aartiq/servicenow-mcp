/**
 * MCP Events extension, poll delivery (src/events/serve.ts), against a fake ServiceNow client.
 */
import { describe, it, expect, afterEach } from 'vitest';
import {
  EVENT_ERRORS,
  EVENT_TYPES,
  afterQuery,
  decodeCursor,
  encodeCursor,
  eventCapabilities,
  listEventsResult,
  pollEvents,
  stampOf,
  validateArgs,
} from '../../src/events/serve.js';

const A = 'a'.repeat(32);
const B = 'b'.repeat(32);
const C = 'c'.repeat(32);

/** Row in display_value=all shape. */
function row(sysId: string, updated: string, extra: Record<string, string> = {}, modCount = '1') {
  const f = (v: string, d = v) => ({ value: v, display_value: d });
  const out: Record<string, unknown> = {
    sys_id: f(sysId), sys_updated_on: f(updated, 'local'), sys_mod_count: f(modCount),
    number: f(`INC${sysId.slice(0, 4)}`), short_description: f('Email down'), priority: f('1', '1 - Critical'),
    state: f('2', 'In Progress'), assignment_group: f(A, 'Service Desk'), assigned_to: f('', ''),
  };
  for (const [k, v] of Object.entries(extra)) out[k] = f(v);
  return out;
}

function fakeClient(pages: Array<Array<Record<string, unknown>>>, fail?: Error) {
  const calls: Array<{ table: string; query?: string; limit?: number; displayValue?: unknown }> = [];
  return {
    calls,
    client: {
      recordUrl: (t: string, id: string) => `https://x.service-now.com/${t}.do?sys_id=${id}`,
      async queryRecords(p: { table: string; query?: string; limit?: number; displayValue?: unknown }) {
        calls.push(p);
        if (fail) throw fail;
        const records = pages.shift() ?? [];
        return { count: records.length, records };
      },
    } as any,
  };
}

const recent = stampOf(Date.now() - 60_000);

afterEach(() => { delete process.env.NOWAIKIT_MCP_EVENTS; delete process.env.NOWAIKIT_EVENTS_POLL_MS; });

describe('events/list', () => {
  it('lists three poll-only event types with schemas', () => {
    const { events } = listEventsResult();
    expect(events.map((e) => e.name)).toEqual(['incident.changed', 'change_request.changed', 'approval.requested']);
    for (const e of events) {
      expect(e.delivery).toEqual(['poll']);
      expect(e.inputSchema.type).toBe('object');
      expect(e.payloadSchema).toBeTruthy();
      expect(e.description.length).toBeGreaterThan(20);
    }
  });

  it('declares the extension unless NOWAIKIT_MCP_EVENTS=false', () => {
    expect(eventCapabilities()).toEqual({ extensions: { 'io.modelcontextprotocol/events': {} } });
    process.env.NOWAIKIT_MCP_EVENTS = 'false';
    expect(eventCapabilities()).toEqual({});
  });
});

describe('arguments', () => {
  const incident = EVENT_TYPES[0]!;
  it('accepts valid arguments and refuses anything else with invalid params', () => {
    expect(validateArgs(incident, { priority: ['1', '2'], assignment_group: A, new_only: true })).toBeTruthy();
    const bad = [{ priority: ['9'] }, { assignment_group: "x' OR 1=1" }, { nope: 1 }, { new_only: 'yes' }, { instance: 'a b' }, []];
    for (const b of bad) {
      try { validateArgs(incident, b); throw new Error('accepted'); } catch (e: any) { expect(e.code).toBe(-32602); }
    }
  });

  it('builds the filter from validated arguments only', () => {
    expect(incident.filter({ priority: ['1', '2'], assigned_to_me: true })).toBe('active=true^assigned_to=javascript:gs.getUserID()^priorityIN1,2');
    expect(incident.filter({ active_only: false, new_only: true })).toBe('sys_mod_count=0');
    expect(EVENT_TYPES[2]!.filter({})).toBe('state=requested^approver=javascript:gs.getUserID()');
  });
});

describe('cursors', () => {
  it('round-trips and is tied to its event type', () => {
    const c = encodeCursor('incident.changed', { t: '2026-12-20 10:00:00', id: A });
    expect(decodeCursor('incident.changed', c)).toEqual({ t: '2026-12-20 10:00:00', id: A });
    expect(() => decodeCursor('change_request.changed', c)).toThrow(/belongs to/);
    expect(() => decodeCursor('incident.changed', 'garbage')).toThrow(/not one this server issued/);
    const forged = Buffer.from(JSON.stringify({ v: 1, e: 'incident.changed', t: "2026-12-20 10:00:00^ORDERBY", id: '' })).toString('base64url');
    expect(() => decodeCursor('incident.changed', forged)).toThrow();
  });

  it('queries strictly after the position, breaking ties on sys_id', () => {
    expect(afterQuery('active=true', { t: '2026-12-20 10:00:00', id: A })).toBe(
      `active=true^sys_updated_on>2026-12-20 10:00:00^NQactive=true^sys_updated_on=2026-12-20 10:00:00^sys_id>${A}^ORDERBYsys_updated_on^ORDERBYsys_id`,
    );
    expect(afterQuery('', { t: '2026-12-20 10:00:00', id: '' })).toBe('sys_updated_on>=2026-12-20 10:00:00^ORDERBYsys_updated_on^ORDERBYsys_id');
  });
});

describe('events/poll', () => {
  it('a null cursor starts from now: no events, a cursor at the newest matching row', async () => {
    const { client, calls } = fakeClient([[{ sys_id: B, sys_updated_on: recent }]]);
    const r = await pollEvents({ name: 'incident.changed', arguments: { priority: ['1'] }, cursor: null }, client);
    expect(r.events).toEqual([]);
    expect(r).toMatchObject({ truncated: false, hasMore: false, nextPollMs: 30_000 });
    expect(decodeCursor('incident.changed', r.cursor)).toEqual({ t: recent, id: B });
    expect(calls[0]!.query).toBe('active=true^priorityIN1^ORDERBYDESCsys_updated_on^ORDERBYDESCsys_id');
  });

  it('returns changes after the cursor as event occurrences and advances the cursor', async () => {
    const t1 = stampOf(Date.now() - 30_000);
    const { client, calls } = fakeClient([[row(B, t1, {}, '0'), row(C, t1, {}, '3')]]);
    const cursor = encodeCursor('incident.changed', { t: recent, id: A });
    const r = await pollEvents({ name: 'incident.changed', cursor, maxEvents: 5 }, client);
    expect(calls[0]!.limit).toBe(6);
    expect(calls[0]!.displayValue).toBe('all');
    expect(r.hasMore).toBe(false);
    expect(r.events).toHaveLength(2);
    expect(r.events[0]).toMatchObject({
      eventId: `incident:${B}:0`, name: 'incident.changed', timestamp: `${t1.replace(' ', 'T')}Z`,
      data: { sys_id: B, priority: '1 - Critical', state: 'In Progress', assignment_group: 'Service Desk', created: true },
    });
    expect(r.events[1]!.data).toMatchObject({ created: false });
    expect(decodeCursor('incident.changed', r.cursor)).toEqual({ t: t1, id: C });
  });

  it('sets hasMore when more rows than maxEvents are waiting', async () => {
    const t1 = stampOf(Date.now() - 30_000);
    const { client } = fakeClient([[row(A, t1), row(B, t1), row(C, t1)]]);
    const r = await pollEvents({ name: 'incident.changed', cursor: encodeCursor('incident.changed', { t: recent, id: '' }), maxEvents: 2 }, client);
    expect(r.hasMore).toBe(true);
    expect(r.events).toHaveLength(2);
    expect(decodeCursor('incident.changed', r.cursor).id).toBe(B);
  });

  it('an empty poll keeps the cursor', async () => {
    const { client } = fakeClient([[]]);
    const cursor = encodeCursor('incident.changed', { t: recent, id: A });
    const r = await pollEvents({ name: 'incident.changed', cursor }, client);
    expect(r.events).toEqual([]);
    expect(decodeCursor('incident.changed', r.cursor)).toEqual({ t: recent, id: A });
  });

  it('maxAgeMs and the replay ceiling move an old cursor forward and report truncated', async () => {
    const { client, calls } = fakeClient([[], []]);
    const old = encodeCursor('incident.changed', { t: '2020-01-01 00:00:00', id: A });
    const r = await pollEvents({ name: 'incident.changed', cursor: old }, client);
    expect(r.truncated).toBe(true);
    expect(calls[0]!.query).toMatch(/sys_updated_on>=\d{4}-\d{2}-\d{2} /);
    const r2 = await pollEvents({ name: 'incident.changed', cursor: encodeCursor('incident.changed', { t: stampOf(Date.now() - 3_600_000), id: A }), maxAgeMs: 60_000 }, client);
    expect(r2.truncated).toBe(true);
  });

  it('answers NotFound for an unknown event type and maps access errors to Forbidden', async () => {
    const { client } = fakeClient([]);
    await expect(pollEvents({ name: 'nope.changed' }, client)).rejects.toMatchObject({ code: EVENT_ERRORS.NotFound });
    const denied = Object.assign(new Error('User not authorized'), { status: 403 });
    const { client: c2 } = fakeClient([], denied);
    await expect(pollEvents({ name: 'incident.changed', cursor: null }, c2)).rejects.toMatchObject({ code: EVENT_ERRORS.Forbidden });
  });

  it('approval events read sysapproval_approver for the signed-in user by default', async () => {
    const { client, calls } = fakeClient([[]]);
    await pollEvents({ name: 'approval.requested', cursor: encodeCursor('approval.requested', { t: recent, id: '' }) }, client);
    expect(calls[0]!.table).toBe('sysapproval_approver');
    expect(calls[0]!.query).toMatch(/^state=requested\^approver=javascript:gs\.getUserID\(\)\^sys_updated_on>=/);
  });

  it('honours NOWAIKIT_EVENTS_POLL_MS with a 5 second floor', async () => {
    process.env.NOWAIKIT_EVENTS_POLL_MS = '1000';
    const { client } = fakeClient([[]]);
    const r = await pollEvents({ name: 'incident.changed', cursor: null }, client);
    expect(r.nextPollMs).toBe(5000);
  });
});
