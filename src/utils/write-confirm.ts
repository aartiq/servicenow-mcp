/**
 * Opt-in confirmation for risky writes: production instances and protected tables.
 *
 * Off by default, so nothing changes until an operator turns it on:
 *   NOWAIKIT_CONFIRM_WRITES   off (default) | production | always
 *       production: every write tool aimed at an instance whose environment is "production" needs
 *                   a confirmation. always: every write tool on every instance does.
 *   NOWAIKIT_PROTECTED_TABLES comma-separated tables whose writes always need a confirmation. When
 *                   NOWAIKIT_CONFIRM_WRITES is on and this is unset, a built-in list of role, group
 *                   membership, ACL, property and OAuth tables applies. "none" turns the list off.
 *
 * How a call gets confirmed:
 *   - Clients with elicitation: the server asks the user (server.ts) and, on yes, attaches a token.
 *   - Everyone else: the gate refuses the call with CONFIRMATION_REQUIRED and a plan: what the call
 *     would do and a one-time confirm_token. Show the plan to the user; if they agree, repeat the
 *     same call with the same arguments plus confirm_token. The token is bound to the tool, the
 *     instance and the exact arguments, lasts 10 minutes and works once.
 *
 * Dry runs (dry_run: true) never need a confirmation: they change nothing.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const CONFIRM_TOKEN_ARG = 'confirm_token';
const TOKEN_TTL_MS = 10 * 60_000;
const SECRET = randomBytes(32);
const used = new Map<string, number>();

/** Tables a confirmation protects by default once NOWAIKIT_CONFIRM_WRITES is on. */
export const DEFAULT_PROTECTED_TABLES = [
  'sys_user_has_role', 'sys_user_grmember', 'sys_user_role', 'sys_user_role_contains', 'sys_group_has_role',
  'sys_security_acl', 'sys_security_acl_role', 'sys_properties', 'oauth_entity', 'oauth_credential',
  'sys_auth_profile_basic', 'discovery_credentials',
];

export type ConfirmMode = 'off' | 'production' | 'always';

export function confirmMode(): ConfirmMode {
  const v = (process.env.NOWAIKIT_CONFIRM_WRITES ?? '').trim().toLowerCase();
  if (v === 'production' || v === 'prod') return 'production';
  if (v === 'always' || v === 'all' || v === 'true') return 'always';
  return 'off';
}

export function protectedTables(): string[] {
  const raw = process.env.NOWAIKIT_PROTECTED_TABLES;
  if (raw !== undefined && raw.trim() !== '') {
    if (raw.trim().toLowerCase() === 'none') return [];
    return raw.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
  }
  return confirmMode() === 'off' ? [] : DEFAULT_PROTECTED_TABLES;
}

export function isProtectedTable(table: string | undefined): boolean {
  return !!table && protectedTables().includes(table.toLowerCase());
}

export function isProductionEnvironment(environment: string | undefined): boolean {
  return /^(prod|production|live)$/i.test(String(environment ?? '').trim());
}

/**
 * Why this call needs a confirmation, or null. `writeTool` is true for tools in a write tier
 * (write, CMDB, scripting). `table` is the table the arguments name, when they name one.
 */
export function confirmationReason(opts: {
  writeTool: boolean;
  args: Record<string, unknown>;
  instanceName: string;
  environment?: string;
  table?: string;
}): string | null {
  if (opts.args['dry_run'] === true) return null;
  if (opts.table && isProtectedTable(opts.table)) return `it writes to the protected table "${opts.table}" on ${opts.instanceName}`;
  if (!opts.writeTool) return null;
  const mode = confirmMode();
  if (mode === 'always') return `it changes data on ${opts.instanceName}`;
  if (mode === 'production' && isProductionEnvironment(opts.environment)) return `it changes data on ${opts.instanceName}, a production instance`;
  return null;
}

/** Arguments as they are bound into a token: confirm_token removed, keys sorted at every level. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([k, v]) => k !== CONFIRM_TOKEN_ARG && v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

function sign(tool: string, instance: string, args: Record<string, unknown>, expires: number, nonce: string): string {
  return createHmac('sha256', SECRET).update(`${tool}\n${instance}\n${expires}\n${nonce}\n${canonical(args)}`).digest('base64url');
}

/** A one-time token that confirms exactly this call. */
export function mintConfirmToken(tool: string, instance: string, args: Record<string, unknown>, now = Date.now()): string {
  const expires = now + TOKEN_TTL_MS;
  const nonce = randomBytes(9).toString('base64url');
  return `nkc1.${expires}.${nonce}.${sign(tool, instance, args, expires, nonce)}`;
}

export type TokenCheck = 'ok' | 'missing' | 'invalid' | 'expired' | 'used';

/** Check (and spend) a confirm token for this call. */
export function checkConfirmToken(tool: string, instance: string, args: Record<string, unknown>, now = Date.now()): TokenCheck {
  const token = args[CONFIRM_TOKEN_ARG];
  if (token === undefined || token === null || token === '') return 'missing';
  if (typeof token !== 'string') return 'invalid';
  const m = /^nkc1\.(\d{10,16})\.([A-Za-z0-9_-]{8,32})\.([A-Za-z0-9_-]{20,})$/.exec(token);
  if (!m) return 'invalid';
  const expires = Number(m[1]);
  const expected = Buffer.from(sign(tool, instance, args, expires, m[2]!));
  const given = Buffer.from(m[3]!);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return 'invalid';
  if (now > expires) return 'expired';
  for (const [k, exp] of used) if (exp < now) used.delete(k);
  if (used.has(m[2]!)) return 'used';
  used.set(m[2]!, expires);
  return 'ok';
}

/** The refusal text for a call that needs a confirmation: the plan and the token to repeat it with. */
export function confirmationMessage(tool: string, reason: string, token: string, check: TokenCheck): string {
  const why = check === 'expired' ? 'The confirm_token has expired. ' : check === 'used' ? 'That confirm_token was already used. ' : check === 'invalid' ? 'The confirm_token does not match this call. ' : '';
  return `${why}Confirmation required: "${tool}" was not run because ${reason}. Show the user what this call will change and ask them to approve it. ` +
    `If they approve, call "${tool}" again with exactly the same arguments plus confirm_token: "${token}" (valid once, for 10 minutes). Do not reuse the token for a different call.`;
}
