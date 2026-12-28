/**
 * Opt-in update set guard: a configuration write never lands in a Default update set unnoticed.
 *
 *   NOWAIKIT_UPDATE_SET_GUARD   off (default) | on
 *
 * When on, a write to a table that ServiceNow captures in update sets is checked before it is sent:
 *   - Current update set is a Default set, closed, or not chosen at all: the call is refused with
 *     UPDATE_SET_REQUIRED and names the tools that fix it.
 *   - This session chose a set (switch_update_set, create_update_set, ensure_active_update_set) and
 *     the user's preference has moved since: the chosen set is made current again first.
 *   - skip_update_set: true on the call skips the check for that call.
 * Process data (incidents, stories, configuration items) is not captured, so it is never checked.
 *
 * Which tables are captured comes from the instance: the update_synch attribute on the table's
 * dictionary entry, inherited from parent tables. Only when that cannot be read does the short
 * built-in list below decide.
 *
 * ServiceNow keeps one current set per user and application: apps.current_app names the application,
 * sys_update_set the set in use, and updateSetForScope<application> the set it goes back to when the
 * application changes. A write is captured in the set of the application the user is in.
 *
 * The chosen set is remembered per instance and per ServiceNow user (resolved by the instance, never
 * taken from a header), because a hosted server handles many users in one process.
 */
import { getToolCall, withInternalWrites, type ObservedWrite, type UpdateSetState } from './call-context.js';
import { ServiceNowError } from './errors.js';
import { logger } from './logging.js';

export const SKIP_UPDATE_SET_ARG = 'skip_update_set';
const CAPTURE_TTL_MS = 30 * 60_000;
const BINDING_TTL_MS = 24 * 60 * 60_000;
const MAX_BINDINGS = 5_000;
/** A bulk call checks the current set again after this long, not on every row. */
const RECHECK_MS = 5_000;

export interface GuardClient {
  readonly instanceHost: string;
  queryRecords(params: { table: string; query?: string; fields?: string; limit?: number }): Promise<{ records: Record<string, any>[] }>;
  updateRecord(table: string, sysId: string, data: Record<string, any>): Promise<unknown>;
  createRecord(table: string, data: Record<string, any>): Promise<unknown>;
}

export function updateSetGuardOn(): boolean {
  return /^(on|true|1|yes)$/i.test((process.env.NOWAIKIT_UPDATE_SET_GUARD ?? '').trim());
}

const val = (v: unknown): string => String((v && typeof v === 'object' && 'value' in v ? (v as { value: unknown }).value : v) ?? '');

// ─── Which tables are captured ───────────────────────────────────────────────

/** Captured by a handler of their own, without the attribute (choice lists, form and list layouts, workflows). */
const SPECIAL_HANDLER_TABLES = new Set([
  'sys_choice', 'sys_ui_element', 'sys_ui_list_element', 'sys_ui_related_list_entry', 'wf_workflow', 'wf_workflow_version',
]);

/** The choice of update set itself. Never checked, or the guard would block its own way out. */
const NEVER_CHECKED = new Set(['sys_user_preference', 'sys_update_set', 'sys_update_xml', 'sys_remote_update_set']);

/** Used only when the instance does not let this user read the dictionary. */
const FALLBACK_TABLES = new Set([
  'sys_script', 'sys_script_include', 'sys_script_client', 'sys_script_fix', 'sys_script_email', 'sys_ui_action', 'sys_ui_script',
  'sys_ui_page', 'sys_ui_macro', 'sys_ui_policy', 'sys_ui_policy_action', 'sys_ui_view', 'sys_ui_list', 'sys_ui_form', 'sys_ui_section',
  'sys_dictionary', 'sys_dictionary_override', 'sys_documentation', 'sys_db_object', 'sys_properties', 'sys_security_acl',
  'sys_security_acl_role', 'sys_user_role', 'sys_user_role_contains', 'sys_data_policy2', 'sys_data_policy_rule', 'sys_report',
  'sys_hub_flow', 'sys_hub_action_type_definition', 'sys_decision', 'sys_rest_message', 'sys_rest_message_fn', 'sys_ws_definition',
  'sys_ws_operation', 'sys_transform_map', 'sys_transform_entry', 'sys_transform_script', 'sysevent_email_action', 'sysevent_register',
  'sysevent_script_action', 'sc_cat_item', 'sc_cat_item_producer', 'sc_category', 'item_option_new', 'catalog_ui_policy',
  'catalog_ui_policy_action', 'catalog_script_client', 'contract_sla', 'sys_app', 'sys_app_module', 'sys_app_application', 'sys_atf_test', 'sys_atf_step',
]);
const FALLBACK_PREFIX = /^(sp_|sys_ux_|sys_cs_topic)/;

interface Capture { captured: boolean; attachments: boolean }
const captureCache = new Map<string, Capture & { at: number }>();

function hasAttribute(attributes: string, name: string, value: string): boolean {
  return attributes.split(',').some((a) => {
    const [k, v] = a.split('=');
    return k!.trim().replace(/^all_tables\./, '') === name && (v ?? '').trim() === value;
  });
}

/** What a table's own attributes say: captured, not captured, or nothing (ask the parent). */
function ownVerdict(attributes: string): boolean | undefined {
  if (hasAttribute(attributes, 'update_synch', 'true')) return true;
  // The handler is "true" or a class name. wf_element_activity has update_synch=false next to one.
  if (/(?:^|,)\s*update_synch_custom=(?!false)/.test(attributes)) return true;
  if (hasAttribute(attributes, 'update_synch', 'false')) return false;
  return undefined;
}

/** Ask the instance. Undefined when this user cannot read the answer. */
async function captureFromInstance(client: GuardClient, table: string): Promise<Capture | undefined> {
  let current = table;
  let own = '';
  const seen = new Set<string>();
  while (!seen.has(current)) {
    seen.add(current);
    // Not internal_type=collection: some tables carry another type on their table entry.
    const dict = await client.queryRecords({ table: 'sys_dictionary', query: `name=${current}^elementISEMPTY`, fields: 'attributes', limit: 1 });
    if (!dict.records.length) return undefined;
    const attributes = val(dict.records[0]!.attributes);
    if (current === table) own = attributes;
    const verdict = ownVerdict(attributes);
    if (verdict !== undefined) return { captured: verdict, attachments: verdict && hasAttribute(own, 'synch_attachments', 'true') };
    // Application files are captured unless their table says otherwise.
    if (current === 'sys_metadata') return { captured: true, attachments: false };
    const parent = await client.queryRecords({ table: 'sys_db_object', query: `name=${current}`, fields: 'super_class.name', limit: 1 });
    if (!parent.records.length) return undefined;
    current = val(parent.records[0]!['super_class.name']);
    if (!current) break;
  }
  return { captured: false, attachments: false };
}

/** Does ServiceNow capture writes to this table in update sets? */
export async function captureOf(client: GuardClient, tableName: string): Promise<Capture> {
  const table = tableName.toLowerCase();
  if (NEVER_CHECKED.has(table)) return { captured: false, attachments: false };
  if (SPECIAL_HANDLER_TABLES.has(table)) return { captured: true, attachments: false };
  const key = `${client.instanceHost}::${table}`;
  const hit = captureCache.get(key);
  if (hit && Date.now() - hit.at < CAPTURE_TTL_MS) return hit;
  const memo = getToolCall()?.updateSet?.fallback;
  if (memo?.has(table)) return { captured: memo.get(table)!, attachments: false };
  const answer = await captureFromInstance(client, table).catch(() => undefined);
  if (answer) {
    captureCache.set(key, { ...answer, at: Date.now() });
    return answer;
  }
  // Remembered for this call only: another user may be able to read the real answer.
  const captured = FALLBACK_TABLES.has(table) || FALLBACK_PREFIX.test(table);
  memo?.set(table, captured);
  return { captured, attachments: false };
}

// ─── The user's current update set ───────────────────────────────────────────

interface SetInfo { id: string; name: string; state: string; isDefault: boolean; app: string; appName: string }
interface UserState { user: string; app: string; currentId: string }

const SET_FIELDS = 'sys_id,name,state,is_default,application,application.scope';
const MINE = 'user=javascript:gs.getUserID()';

async function readSet(client: GuardClient, id: string): Promise<SetInfo | undefined> {
  if (!/^[0-9a-f]{32}$/i.test(id)) return undefined;
  const r = (await client.queryRecords({ table: 'sys_update_set', query: `sys_id=${id}`, fields: SET_FIELDS, limit: 1 })).records[0];
  if (!r) return undefined;
  const app = val(r.application) || 'global';
  return { id, name: val(r.name), state: val(r.state).toLowerCase(), isDefault: val(r.is_default) === 'true', app, appName: val(r['application.scope']) || app };
}

async function readUserState(client: GuardClient): Promise<UserState> {
  const rows = (await client.queryRecords({ table: 'sys_user_preference', query: `nameINsys_update_set,apps.current_app^${MINE}`, fields: 'name,value,user', limit: 10 })).records;
  const pref = (name: string) => val(rows.find((r) => val(r.name) === name)?.value);
  let user = val(rows.find((r) => val(r.user))?.user);
  if (!user) {
    const me = await client.queryRecords({ table: 'sys_user', query: 'sys_id=javascript:gs.getUserID()', fields: 'sys_id', limit: 1 });
    user = val(me.records[0]?.sys_id);
  }
  if (!user) throw new ServiceNowError('Could not resolve the current user', 'NOT_FOUND');
  return { user, app: pref('apps.current_app') || 'global', currentId: pref('sys_update_set') };
}

/** The set ServiceNow will use for the user's application, which is not always the sys_update_set preference. */
async function effectiveSet(client: GuardClient, state: UserState): Promise<SetInfo | undefined> {
  const current = await readSet(client, state.currentId);
  if (current && current.app === state.app) return current;
  const rows = (await client.queryRecords({ table: 'sys_user_preference', query: `name=updateSetForScope${state.app}^${MINE}`, fields: 'value', limit: 1 })).records;
  return readSet(client, val(rows[0]?.value));
}

async function writePreference(client: GuardClient, user: string, name: string, value: string): Promise<void> {
  const found = (await client.queryRecords({ table: 'sys_user_preference', query: `name=${name}^${MINE}`, fields: 'sys_id,value', limit: 1 })).records[0];
  if (found && val(found.value) === value) return;
  // The server's own bookkeeping, so the operator's table guardrails do not apply. The tier does.
  await withInternalWrites(async () => {
    if (found) await client.updateRecord('sys_user_preference', val(found.sys_id), { value });
    else await client.createRecord('sys_user_preference', { name, user, value, type: 'string' });
  });
}

/** The set stays current when ServiceNow leaves the application and comes back to it. */
async function makeCurrent(client: GuardClient, user: string, set: SetInfo): Promise<void> {
  await writePreference(client, user, `updateSetForScope${set.app}`, set.id);
  await writePreference(client, user, 'sys_update_set', set.id);
}

const isNamedDefault = (set: SetInfo): boolean => /^default\s*\d*$/i.test(set.name.trim());
/** ServiceNow flags one set per application as its default. It is usually named Default, but can be renamed. */
export const isDefaultUpdateSet = (set: { name: unknown; is_default?: unknown }): boolean =>
  val(set.is_default) === 'true' || /^default\s*\d*$/i.test(val(set.name).trim());

// ─── What this session chose ─────────────────────────────────────────────────

/** "host user" -> application -> set, so no user ever sees or moves another user's choice. */
const bindings = new Map<string, { sets: Map<string, string>; at: number }>();
const bindingKey = (client: GuardClient, user: string) => `${client.instanceHost} ${user}`;

function bindingFor(client: GuardClient, user: string): Map<string, string> | undefined {
  const b = bindings.get(bindingKey(client, user));
  if (!b) return undefined;
  if (Date.now() - b.at > BINDING_TTL_MS) { bindings.delete(bindingKey(client, user)); return undefined; }
  return b.sets;
}

/** Remember the set a tool just made current for this user. No-op while the guard is off. */
export async function bindUpdateSet(client: GuardClient, id: string): Promise<void> {
  if (!updateSetGuardOn()) return;
  // The switch itself has worked by now. If this fails, the guard goes by the user's preference alone.
  try {
    const set = await readSet(client, id);
    if (!set) return;
    const { user } = await readUserState(client);
    const sets = bindingFor(client, user) ?? new Map<string, string>();
    if (isNamedDefault(set)) sets.delete(set.app);
    else sets.set(set.app, set.id);
    await writePreference(client, user, `updateSetForScope${set.app}`, set.id);
    const key = bindingKey(client, user);
    bindings.delete(key); // re-insert, so the oldest entry is always first
    bindings.set(key, { sets, at: Date.now() });
    if (bindings.size > MAX_BINDINGS) bindings.delete(bindings.keys().next().value!);
  } catch (error) {
    logger.warn(`Could not remember the update set: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Forget a set this user just completed. No-op while the guard is off. */
export async function releaseUpdateSet(client: GuardClient, id: string): Promise<void> {
  if (!updateSetGuardOn()) return;
  try {
    const sets = bindingFor(client, (await readUserState(client)).user);
    for (const [app, bound] of sets ?? []) if (bound === id) sets!.delete(app);
  } catch { /* the next write reads the state of the set anyway */ }
}

/** For tests. */
export function resetUpdateSetGuard(): void {
  captureCache.clear();
  bindings.clear();
}

// ─── The check ───────────────────────────────────────────────────────────────

function refusal(tool: string, table: string, why: string, app?: string): ServiceNowError {
  const scoped = app && app !== 'global' ? ` The write is made in the application ${app}, so the set must belong to it: pass scope: "${app}" to create_update_set.` : '';
  return new ServiceNowError(
    `Not sent: "${tool}" writes to "${table}", which ServiceNow captures in update sets, and ${why}. ` +
    `Ask the user which update set to use. Then call switch_update_set for an existing one, create_update_set for a new one, or ensure_active_update_set, and repeat the call.${scoped} ` +
    `The user can also pick one in ServiceNow. Only if the user wants this change left out of a named update set, repeat the call with ${SKIP_UPDATE_SET_ARG}: true.`,
    'UPDATE_SET_REQUIRED',
  );
}

async function firstCaptured(client: GuardClient, writes: ObservedWrite[]): Promise<string | undefined> {
  for (const w of writes) {
    if (!w.table) continue;
    const attachment = !!w.path && /\/attachment(\/|$)/.test(w.path);
    // Table API writes carry no path. Import sets and the CMDB APIs write data, not configuration.
    if (w.path && !attachment) continue;
    const c = await captureOf(client, w.table);
    if (attachment ? c.attachments : c.captured) return w.table;
  }
  return undefined;
}

/**
 * Check the writes of one outgoing request. Called by the HTTP client after the write gate and before
 * the request is sent. Throws UPDATE_SET_REQUIRED, and marks the writes as blocked, when it must not go.
 */
export async function enforceUpdateSet(client: GuardClient, writes: ObservedWrite[]): Promise<void> {
  const call = getToolCall();
  if (!call || !updateSetGuardOn()) return;
  const state: UpdateSetState = (call.updateSet ??= { okUntil: 0, fallback: new Map<string, boolean>() });
  // The user's application or set may just have changed: look again before the next write.
  if (writes.some((w) => w.table === 'sys_user_preference')) state.okUntil = 0;
  if (call.internal > 0 || call.skipUpdateSet) return;

  const table = await firstCaptured(client, writes);
  if (!table || Date.now() < state.okUntil) return;
  try {
    await checkCurrentSet(client, call.tool, table, state);
  } catch (error) {
    const err = error instanceof ServiceNowError && error.code === 'UPDATE_SET_REQUIRED'
      ? error
      : refusal(call.tool, table, `your current update set could not be read (${(error instanceof Error ? error.message : String(error)).split('\n')[0]!.slice(0, 160)})`);
    for (const w of writes) w.blocked = err.code;
    state.refused = err;
    throw err;
  }
  state.okUntil = Date.now() + RECHECK_MS;
}

async function checkCurrentSet(client: GuardClient, tool: string, table: string, state: UpdateSetState): Promise<void> {
  const user = await readUserState(client);
  const now = await effectiveSet(client, user);
  const boundId = bindingFor(client, user.user)?.get(user.app);
  const appName = user.app === 'global' ? 'global' : (now?.app === user.app && now.appName) || user.app;

  if (boundId && now?.id !== boundId) {
    const bound = await readSet(client, boundId);
    if (bound?.state !== 'in progress') {
      throw refusal(tool, table, `the update set this session was using${bound ? ` ("${bound.name}")` : ''} is no longer in progress${now ? `. The current one is "${now.name}"` : ''}`, appName);
    }
    await makeCurrent(client, user.user, bound);
    state.note = `Your current update set had moved to ${now ? `"${now.name}"` : 'another one'}. It was set back to "${bound.name}", the one chosen in this session, before this change. Use switch_update_set to work in another set.`;
    return;
  }
  if (!now) throw refusal(tool, table, 'no update set is chosen, so the change would land in the Default set', appName);
  if (now.state !== 'in progress') throw refusal(tool, table, `your current update set "${now.name}" is ${now.state || 'closed'}`, appName);
  if (isNamedDefault(now)) throw refusal(tool, table, `your current update set is "${now.name}"`, appName);
  // A renamed default set still collects everybody's stray changes. Choosing it on purpose is fine.
  if (now.isDefault && !boundId) {
    throw refusal(tool, table, `your current update set "${now.name}" is the default set of its application (to use it anyway, call switch_update_set with sys_id "${now.id}")`, appName);
  }
}
