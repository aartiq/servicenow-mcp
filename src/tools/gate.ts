/**
 * The central tool gate. Every tool call passes through runGated(), from every entry point (MCP
 * tools/call, run_tool, the REST and A2A routes, background jobs, embed, direct mode), because it is
 * the body of executeTool().
 *
 * For each call it:
 *   1. works out the instance the call really targets and that instance's own permission flags
 *      (the `instance` argument, or the instance switch_instance selected), never the flags of
 *      whichever instance the server happened to start on;
 *   2. enforces the tool's declared tier from the one table in tiers.ts, before the handler runs;
 *   3. binds the call context, so the write gate in the HTTP client checks every request the call
 *      sends against the tiers and the table and field guardrails (utils/write-gate.ts);
 *   4. writes one audit entry for every call to a write tool and for any call that sent a write,
 *      naming the instance it actually hit.
 *
 * Confirmation of destructive tools needs the MCP request (elicitation), so the prompt is raised in
 * server.ts, from destructiveConfirmation() in tools/index.ts, on the same unwrapped target tool.
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { instanceManager } from '../servicenow/instances.js';
import { appendAudit, hashPayload, type AuditEntry } from '../utils/audit.js';
import { getToolCall, runWithToolCall, type ToolCallContext } from '../utils/call-context.js';
import { ServiceNowError } from '../utils/errors.js';
import { requireAtf, requireCmdbWrite, requireFluent, requireNowAssist, requireScripting, requireWrite } from '../utils/permissions.js';
import { getDelegatedAuth } from '../utils/request-context.js';
import { DRY_RUN_TOOLS, tiersFor, toolAnnotations, type Tier } from './tiers.js';
import {
  CONFIRM_TOKEN_ARG,
  checkConfirmToken,
  confirmationMessage,
  confirmationReason,
  mintConfirmToken,
} from '../utils/write-confirm.js';
import { SKIP_UPDATE_SET_ARG } from '../utils/update-set-guard.js';

/** Codes that mean "stopped by a permission tier or a guardrail", as opposed to "tried and failed". */
const REFUSAL_CODES = new Set([
  'WRITE_NOT_ENABLED', 'CMDB_WRITE_NOT_ENABLED', 'SCRIPTING_NOT_ENABLED', 'NOW_ASSIST_NOT_ENABLED',
  'ATF_NOT_ENABLED', 'FLUENT_NOT_ENABLED', 'WRITE_GUARDRAIL', 'CONFIRMATION_REQUIRED',
  'UPDATE_SET_REQUIRED',
]);

function hostOf(url: string | undefined): string {
  if (!url) return '';
  try { return new URL(url).host.toLowerCase(); } catch { return String(url).toLowerCase(); }
}

/** Build the call context for a client: which instance it is, and that instance's own flags. */
export function contextFor(client: ServiceNowClient, tool: string, via?: string): ToolCallContext {
  // Test doubles and embedders may pass a bare object, so every client property is optional here.
  const c = client as Partial<ServiceNowClient> | undefined;
  const host = c?.instanceHost || hostOf(c?.instanceUrl);
  const managed = c?.instanceName ? instanceManager.info(c.instanceName) : undefined;
  // Only trust the stored flags when the client still points at that instance's host. A delegated
  // per-request instance URL is not the managed instance, so it gets the environment ceiling only.
  const info = managed && (!host || managed.host === host) ? managed : undefined;
  const envHost = hostOf(process.env.SERVICENOW_INSTANCE_URL);
  return {
    tool,
    instanceName: info?.name ?? (host || 'unknown'),
    instanceHost: host || info?.host || '',
    flags: info?.flags,
    envInstance: !!envHost && envHost === (host || info?.host),
    writes: [],
    internal: 0,
    via,
  };
}

function enforce(tier: Tier, tool: string): void {
  const why = `"${tool}" needs the ${tier === 'agentic' ? 'Now Assist' : tier} tier.`;
  switch (tier) {
    case 'write': return requireWrite(why);
    case 'cmdb': return requireCmdbWrite(why);
    case 'scripting': return requireScripting(why);
    case 'agentic': return requireNowAssist(why);
    case 'atf': return requireAtf(why);
    case 'fluent': return requireFluent();
    default: return;
  }
}

function actionOf(ctx: ToolCallContext): string {
  const first = ctx.writes.find((w) => !w.blocked) ?? ctx.writes[0];
  if (!first) return 'execute';
  if (!first.table) return 'execute';
  if (first.method === 'POST') return 'create';
  if (first.method === 'DELETE') return 'delete';
  return 'update';
}

async function audit(ctx: ToolCallContext, args: Record<string, unknown>, tiers: Tier[], started: number, error?: unknown): Promise<void> {
  const writeTool = tiers.some((t) => t === 'write' || t === 'cmdb' || t === 'scripting');
  if (!writeTool && ctx.writes.length === 0) return;
  const code = error instanceof ServiceNowError ? error.code : undefined;
  const first = ctx.writes.find((w) => w.table) ?? ctx.writes[0];
  const fields = args['fields'] && typeof args['fields'] === 'object' && !Array.isArray(args['fields'])
    ? (args['fields'] as Record<string, unknown>)
    : undefined;
  const entry: AuditEntry = {
    instance: ctx.instanceName,
    instance_host: ctx.instanceHost || undefined,
    tool: ctx.tool,
    via: ctx.via,
    action: actionOf(ctx),
    table: first?.table ?? (typeof args['table'] === 'string' ? args['table'] : undefined),
    sys_id: first?.sys_id ?? (typeof args['sys_id'] === 'string' ? args['sys_id'] : undefined),
    writes: ctx.writes.length ? ctx.writes.slice(0, 50) : undefined,
    // Names only, never values: field names when the tool takes a `fields` object, else argument names.
    field_names: Object.keys(fields ?? args),
    payload_hash: hashPayload(fields ?? args),
    dry_run: args['dry_run'] ? true : undefined,
    result: error === undefined ? 'ok' : code && REFUSAL_CODES.has(code) ? 'refused' : 'error',
    error_code: code,
    error: error === undefined ? undefined : String(error instanceof Error ? error.message : error).split('\n')[0].slice(0, 300),
    user: getDelegatedAuth()?.user,
    duration_ms: Date.now() - started,
  };
  await appendAudit(entry);
}

/** The environment label of the managed instance a context points at ("production", "development"...). */
function environmentOf(ctx: ToolCallContext): string | undefined {
  const info = instanceManager.info(ctx.instanceName);
  return info && (!ctx.instanceHost || info.host === ctx.instanceHost) ? info.environment : undefined;
}

const WRITE_TIERS: Tier[] = ['write', 'cmdb', 'scripting'];

/**
 * Why this call needs a confirmation before it runs (NOWAIKIT_CONFIRM_WRITES, NOWAIKIT_PROTECTED_TABLES),
 * or null. Off by default. Exported so server.ts can ask the user through elicitation first.
 */
export function writeConfirmationReason(client: ServiceNowClient, tool: string, args: Record<string, unknown>): string | null {
  const ctx = contextFor(client, tool);
  return confirmationReason({
    writeTool: tiersFor(tool, args).some((t) => WRITE_TIERS.includes(t)),
    args,
    instanceName: ctx.instanceName,
    environment: environmentOf(ctx),
    table: typeof args['table'] === 'string' ? args['table'] : undefined,
  });
}

/** A one-time confirm token for this exact call, for a caller that has already asked the user. */
export function confirmTokenFor(client: ServiceNowClient, tool: string, args: Record<string, unknown>): string {
  return mintConfirmToken(tool, contextFor(client, tool).instanceName, args);
}

/** Enforce the confirmation rule for one call inside the gate. Removes confirm_token from args. */
function enforceConfirmation(ctx: ToolCallContext, tiers: Tier[], args: Record<string, unknown>): void {
  const reason = confirmationReason({
    writeTool: tiers.some((t) => WRITE_TIERS.includes(t)),
    args,
    instanceName: ctx.instanceName,
    environment: environmentOf(ctx),
    table: typeof args['table'] === 'string' ? args['table'] : undefined,
  });
  const hasToken = args[CONFIRM_TOKEN_ARG] !== undefined;
  const check = reason || hasToken ? checkConfirmToken(ctx.tool, ctx.instanceName, args) : 'missing';
  if (check === 'ok') ctx.confirmed = true;
  if (hasToken) delete args[CONFIRM_TOKEN_ARG];
  if (reason && check !== 'ok') {
    throw new ServiceNowError(confirmationMessage(ctx.tool, reason, mintConfirmToken(ctx.tool, ctx.instanceName, args), check), 'CONFIRMATION_REQUIRED');
  }
}

/** Argument checks cheap enough to run before a confirmation prompt, per tool. Each throws on bad input. */
const PRECHECKS: Record<string, (args: Record<string, unknown>) => void> = {};

/** Register a tool's own argument check, so precheck() can run it before asking the user to confirm. */
export function registerPrecheck(tool: string, check: (args: Record<string, unknown>) => void): void {
  PRECHECKS[tool] = check;
}

/**
 * Would this call be refused before it does anything? Runs the permission tiers for the instance the
 * call targets, and the tool's registered argument check, without calling ServiceNow. Returns the
 * error it would fail with, or undefined. Used to skip a confirmation prompt for a call that cannot
 * run anyway: asking someone to approve a write that the tier gate will then refuse wastes their
 * decision and hides the real reason behind "not confirmed".
 */
export function precheck(client: ServiceNowClient, tool: string, args: Record<string, unknown>): unknown {
  const ctx = contextFor(client, tool, getToolCall()?.tool);
  try {
    runWithToolCall(ctx, () => {
      for (const tier of tiersFor(tool, args)) enforce(tier, tool);
    });
    assertDryRunSupported(tool, args);
    PRECHECKS[tool]?.(args);
    return undefined;
  } catch (error) {
    return error;
  }
}

/** A write tool without a dry-run mode would ignore dry_run and make the change, so say so instead. */
function assertDryRunSupported(tool: string, args: Record<string, unknown>): void {
  if (!args['dry_run'] || DRY_RUN_TOOLS.has(tool) || toolAnnotations(tool).readOnlyHint) return;
  throw new ServiceNowError(`"${tool}" has no dry-run mode, so nothing was done. Call it without dry_run to make the change.`, 'INVALID_REQUEST');
}

/** Take skip_update_set off the arguments, so it never reaches the tool. */
function readUpdateSetOptOut(ctx: ToolCallContext, args: Record<string, unknown>): void {
  const v = args[SKIP_UPDATE_SET_ARG];
  if (v === true || v === 'true') ctx.skipUpdateSet = true;
  delete args[SKIP_UPDATE_SET_ARG];
}

/**
 * What the client noticed while the tool ran, added to the reply here so that no tool has to pass it
 * on: values that were not saved, and an update set that was put back.
 */
function withFindings<T>(ctx: ToolCallContext, result: T): T {
  const refused = ctx.updateSet?.refused;
  // A tool that catches write errors must not turn "nothing was written" into a normal reply.
  if (refused && ctx.writes.every((w) => w.blocked)) throw refused;
  if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
  const extra: Record<string, unknown> = {};
  if (ctx.writeWarnings?.length && !('_write_warning' in result)) {
    const unique = [...new Set(ctx.writeWarnings)];
    extra._write_warning = unique.slice(0, 10).join(' ') + (unique.length > 10 ? ` (and ${unique.length - 10} more)` : '');
  }
  const note = refused ? `Part of this call was not run. ${refused.message}` : ctx.updateSet?.note;
  if (note) extra._update_set_note = note;
  return Object.keys(extra).length ? { ...result, ...extra } : result;
}

/** Run one tool call inside the gate. `via` names the wrapper tool when there is one (run_tool). */
export async function runGated<T>(
  client: ServiceNowClient,
  tool: string,
  args: Record<string, unknown>,
  run: () => Promise<T>,
  via?: string,
): Promise<T> {
  const outer = getToolCall();
  const ctx = contextFor(client, tool, via ?? outer?.tool);
  // A step of a playbook inherits the opt-out of the call around it.
  ctx.skipUpdateSet = outer?.skipUpdateSet;
  if (typeof args['query'] === 'string') ctx.query = args['query'].trim();
  if (typeof args['orderBy'] === 'string') ctx.sort = args['orderBy'].replace(/^-/, '').trim();
  const tiers = tiersFor(tool, args);
  const started = Date.now();
  // A confirm token is bound to the arguments as they were sent, skip_update_set included.
  const asked = { ...args };
  return runWithToolCall(ctx, async () => {
    try {
      for (const tier of tiers) enforce(tier, tool);
      assertDryRunSupported(tool, args);
      enforceConfirmation(ctx, tiers, args);
      readUpdateSetOptOut(ctx, args);
      const result = withFindings(ctx, await run());
      await audit(ctx, args, tiers, started);
      return result;
    } catch (error) {
      // A protected-table write found on the wire (a tool that names no table argument): refuse with a
      // plan and a token for this exact call, so the caller can confirm and repeat it.
      const table = (error as { protectedTable?: string })?.protectedTable;
      const out = table && !ctx.confirmed
        ? new ServiceNowError(confirmationMessage(tool, `it writes to the protected table "${table}" on ${ctx.instanceName}`, mintConfirmToken(tool, ctx.instanceName, asked), 'missing'), 'CONFIRMATION_REQUIRED')
        : error;
      await audit(ctx, args, tiers, started, out);
      throw out;
    }
  });
}
