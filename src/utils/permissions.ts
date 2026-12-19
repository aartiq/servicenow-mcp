import { ServiceNowError } from './errors.js';
import { getDelegatedAuth } from './request-context.js';
import { getToolCall, type InstanceFlags } from './call-context.js';

/**
 * Permission tier utilities for NowAIKit tools.
 *
 * Tier 0 – Always available (all read tools)
 * Tier 1 – WRITE_ENABLED=true (standard ITSM writes)
 * Tier 2 – WRITE_ENABLED=true + CMDB_WRITE_ENABLED=true (CI create/update)
 * Tier 3 – WRITE_ENABLED=true + SCRIPTING_ENABLED=true (scripts/changesets)
 * Tier AI – NOW_ASSIST_ENABLED=true (generative AI tools)
 * Tier ATF – ATF_ENABLED=true (test execution)
 *
 * Flags are resolved PER TARGET INSTANCE, on every call. Inside a tool call the target instance
 * comes from the call context (the `instance` argument, or the instance switch_instance selected):
 *
 *   - An instance that stores its own flag (writeEnabled and friends in instances.json) is governed
 *     by that flag. The environment variable is then only a ceiling: an explicit `false` turns the
 *     tier off everywhere, but `true` never widens an instance that says `false`.
 *   - An instance with no stored flag, and the instance that SERVICENOW_INSTANCE_URL itself
 *     describes, are governed by the environment variable.
 *
 * When a request runs under a delegated-auth context (DELEGATED_AUTH mode, e.g. behind a trusted
 * gateway), the per-user policy can only NARROW the result, never widen it: a forged or
 * over-permissive delegated flag can never enable a tier the operator left disabled.
 */

type FlagKey = keyof InstanceFlags;

const ENV_KEY: Record<FlagKey, string> = {
  write: 'WRITE_ENABLED',
  cmdbWrite: 'CMDB_WRITE_ENABLED',
  scripting: 'SCRIPTING_ENABLED',
  nowAssist: 'NOW_ASSIST_ENABLED',
  atf: 'ATF_ENABLED',
};

/** The key a stored instance uses for each flag (instances.json). */
const STORE_KEY: Record<FlagKey, string> = {
  write: 'writeEnabled',
  cmdbWrite: 'cmdbWriteEnabled',
  scripting: 'scriptingEnabled',
  nowAssist: 'nowAssistEnabled',
  atf: 'atfEnabled',
};

type Verdict = { on: boolean; blockedBy?: 'env' | 'instance' | 'delegated' };

function resolve(key: FlagKey): Verdict {
  const env = process.env[ENV_KEY[key]];
  const ctx = getToolCall();
  const own = ctx?.flags?.[key];

  let verdict: Verdict;
  if (own === undefined || (ctx?.envInstance && env !== undefined)) {
    verdict = env === 'true' ? { on: true } : { on: false, blockedBy: 'env' };
  } else if (!own) {
    verdict = { on: false, blockedBy: 'instance' };
  } else {
    verdict = env === 'false' ? { on: false, blockedBy: 'env' } : { on: true };
  }

  const d = getDelegatedAuth();
  if (verdict.on && d && d.flags?.[key] !== true) return { on: false, blockedBy: 'delegated' };
  return verdict;
}

/** How to switch the missing flags on, worded for whoever blocked them. */
function howToEnable(keys: FlagKey[]): string {
  const missing = keys.map((k) => ({ k, v: resolve(k) })).filter((x) => !x.v.on);
  const ctx = getToolCall();
  const byInstance = missing.filter((x) => x.v.blockedBy === 'instance').map((x) => x.k);
  const byEnv = missing.filter((x) => x.v.blockedBy === 'env').map((x) => x.k);
  const byPolicy = missing.filter((x) => x.v.blockedBy === 'delegated').map((x) => x.k);
  const parts: string[] = [];
  if (byEnv.length) parts.push(`Set ${byEnv.map((k) => `${ENV_KEY[k]}=true`).join(' and ')} to enable.`);
  if (byInstance.length) {
    parts.push(
      `Instance "${ctx?.instanceName}" has ${byInstance.map((k) => `"${STORE_KEY[k]}": false`).join(' and ')} in its stored settings, ` +
        `and each instance follows its own settings. Set ${byInstance.map((k) => `"${STORE_KEY[k]}": true`).join(' and ')} for that instance ` +
        '(run `nowaikit setup`, or edit instances.json) and restart to enable.',
    );
  }
  if (byPolicy.length) parts.push(`Your gateway policy does not grant ${byPolicy.map((k) => ENV_KEY[k]).join(', ')} for this user.`);
  return parts.join(' ');
}

function where(): string {
  const ctx = getToolCall();
  return ctx && ctx.flags ? ` on instance "${ctx.instanceName}"` : '';
}

function deny(what: string, keys: FlagKey[], code: string, reason?: string): never {
  throw new ServiceNowError(`${reason ? `${reason} ` : ''}${what} disabled${where()}. ${howToEnable(keys)}`.trim(), code);
}

export function isWriteEnabled(): boolean {
  return resolve('write').on;
}

export function isCmdbWriteEnabled(): boolean {
  return resolve('write').on && resolve('cmdbWrite').on;
}

export function isScriptingEnabled(): boolean {
  return resolve('write').on && resolve('scripting').on;
}

export function isNowAssistEnabled(): boolean {
  return resolve('nowAssist').on;
}

export function isAtfEnabled(): boolean {
  return resolve('atf').on;
}

/**
 * `reason` is an optional lead-in that says what needed the tier (a tool or table name).
 * When the write tier itself is off, the message still names every flag the caller will need, so
 * nobody has to fix one flag only to be told about the next.
 */
export function requireWrite(reason?: string, alsoNeeds: FlagKey[] = []): void {
  if (!isWriteEnabled()) deny('Write operations are', ['write', ...alsoNeeds], 'WRITE_NOT_ENABLED', reason);
}

export function requireCmdbWrite(reason?: string): void {
  requireWrite(reason, ['cmdbWrite']);
  if (!isCmdbWriteEnabled()) deny('CMDB write operations are', ['write', 'cmdbWrite'], 'CMDB_WRITE_NOT_ENABLED', reason);
}

export function requireScripting(reason?: string): void {
  requireWrite(reason, ['scripting']);
  if (!isScriptingEnabled()) deny('Scripting operations are', ['write', 'scripting'], 'SCRIPTING_NOT_ENABLED', reason);
}

export function requireNowAssist(reason?: string): void {
  if (!isNowAssistEnabled()) deny('Now Assist / AI features are', ['nowAssist'], 'NOW_ASSIST_NOT_ENABLED', reason);
}

export function requireAtf(reason?: string): void {
  if (!isAtfEnabled()) deny('ATF test execution is', ['atf'], 'ATF_NOT_ENABLED', reason);
}

// Fluent/now-sdk availability is a local server concern, not a per-user or per-instance policy:
// it always reads from the environment.
export function requireFluent(): void {
  if (process.env.FLUENT_ENABLED !== 'true') {
    throw new ServiceNowError(
      'Fluent/now-sdk operations are disabled. Set FLUENT_ENABLED=true to enable.',
      'FLUENT_NOT_ENABLED'
    );
  }
}

export function isFluentEnabled(): boolean {
  return process.env.FLUENT_ENABLED === 'true';
}
