/**
 * Two read-only looks at a whole instance.
 *
 * get_instance_audit: flows that stopped moving, certificates about to expire, public pages, people
 * with more access than they need, how many changes go in as emergencies,
 * calls to other systems that fail, and what runs slowly.
 *
 * get_product_usage: what is subscribed, what is used, and what nobody touched.
 *
 * Every section stands alone. A table that is missing or not readable makes that section
 * "not_available" with the reason; it never fails the call and is never reported as fine.
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { listUrl } from './platform-insights.js';
import { countRecords, queryAll } from '../utils/counts.js';
import { qv } from '../utils/query.js';

const val = (v: any): string => String((v && typeof v === 'object' && 'value' in v ? v.value : v) ?? '');
const disp = (v: any): string => String((v && typeof v === 'object' ? v.display_value ?? v.value : v) ?? '');
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).split('\n')[0]!;
const num = (v: unknown, def: number, max: number) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n > 0 ? Math.min(n, max) : def; };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

type Status = 'ok' | 'attention' | 'not_available';
interface Section { check: string; title: string; status: Status; summary: string; items?: unknown[]; url?: string; next_step?: string; last_24_hours?: unknown }

export const AUDIT_CHECKS = ['stalled_flows', 'failed_flows', 'certificates', 'public_pages', 'role_sprawl', 'dormant_admins', 'emergency_changes', 'failing_integrations', 'slow_work'] as const;
type Check = typeof AUDIT_CHECKS[number];

export function getInstanceAuditToolDefinitions() {
  return [
    {
      name: 'get_instance_audit',
      description: 'Audit an instance for things that go wrong quietly: flows that stopped moving or keep failing, certificates that expired or are about to, public pages added after install, people given many roles directly, admins who have not signed in for months, the share of emergency changes, calls to other systems that fail (sign-in refused, no answer, too many calls), and slow pages, scripts and queries with where the time goes (database, business rules, access rules, waiting). Each check says ok, attention or not_available, with the records behind it. For code quality use run_instance_scan, for ACLs get_acl_posture. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          checks: { type: 'array', items: { type: 'string', enum: [...AUDIT_CHECKS] }, description: 'Only these checks (default: all)' },
          stalled_after_days: { type: 'number', description: 'A flow counts as stalled when nothing happened for this many days (default 14)' },
          certificate_days: { type: 'number', description: 'Warn about certificates that expire within this many days (default 60)' },
          max_direct_roles: { type: 'number', description: 'Flag people with more directly granted roles than this (default 10)' },
          change_days: { type: 'number', description: 'Period for the emergency change share (default 90)' },
          limit: { type: 'number', description: 'Max records listed per check (default 10)' },
        },
        required: [],
      },
    },
    {
      name: 'get_product_usage',
      description: 'Show what this instance is subscribed to and what people really use: subscriptions with status, end date, purchased and allocated amounts, active applications with the number of people using them, and licensed products with no recorded activity. Based on the subscription and usage data ServiceNow keeps on the instance. Not a licence audit: check with your account team before you drop anything. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          months: { type: 'number', description: 'How many months of activity to look at (default 3, max 12)' },
          limit: { type: 'number', description: 'Max rows per list (default 25)' },
        },
        required: [],
      },
    },
  ];
}

async function count(client: ServiceNowClient, table: string, query: string): Promise<number> {
  return countRecords(client, table, query);
}

async function groups(client: ServiceNowClient, table: string, groupBy: string, query: string, displayValue = false, sumFields?: string[]): Promise<Array<{ keys: string[]; labels: string[]; count: number; sum: Record<string, number> }>> {
  const rows = await client.runStats(table, { query, groupBy, displayValue, sumFields });
  // ServiceNow lists the grouped fields alphabetically, not in the order they were asked for.
  const by = (r: any, f: string) => (r.groupby_fields ?? []).find((g: any) => g.field === f) ?? {};
  const fields = groupBy.split(',');
  return rows.map((r: any) => ({
    keys: fields.map((f) => String(by(r, f).value ?? '')),
    labels: fields.map((f) => String(by(r, f).display_value ?? by(r, f).value ?? '')),
    count: Number(r.stats?.count ?? 0),
    sum: Object.fromEntries(Object.entries(r.stats?.sum ?? {}).map(([k, v]) => [k, Number(v) || 0])),
  })).sort((a, b) => b.count - a.count);
}

interface Opts { stalled: number; cert: number; roles: number; change: number; limit: number }

const CHECKS: Record<Check, { title: string; run: (c: ServiceNowClient, o: Opts) => Promise<Omit<Section, 'check' | 'title'>> }> = {
  stalled_flows: {
    title: 'Flows that stopped moving',
    async run(c, o) {
      const q = `stateINWAITING,IN_PROGRESS,QUEUED,PAUSED,PRESUMED_INTERRUPTED^sys_updated_on<javascript:gs.daysAgoStart(${o.stalled})`;
      const by = await groups(c, 'sys_flow_context', 'name,state', q);
      const total = by.reduce((n, g) => n + g.count, 0);
      const oldest = total ? await c.queryRecords({ table: 'sys_flow_context', query: `${q}^ORDERBYsys_updated_on`, fields: 'sys_id,name,state,source_table,sys_updated_on', limit: 3 }) : { records: [] };
      return {
        status: total ? 'attention' : 'ok',
        summary: total ? `${plural(total, 'flow run')} in ${plural(new Set(by.map((g) => g.keys[0])).size, 'flow')} had no activity for more than ${o.stalled} days. Some wait for an approval or a date on purpose, so check the flow before cancelling runs.` : `No flow run has been waiting for more than ${o.stalled} days.`,
        items: [...by.slice(0, o.limit).map((g) => ({ flow: g.keys[0], state: g.keys[1]?.toLowerCase(), runs: g.count })), ...oldest.records.map((r: any) => ({ oldest_run: val(r.name), table: val(r.source_table) || undefined, last_activity: val(r.sys_updated_on), url: c.recordUrl('sys_flow_context', val(r.sys_id)) }))],
        url: listUrl(c, 'sys_flow_context', q), next_step: total ? 'get_flow_execution on the oldest run shows the step it is waiting at.' : undefined,
      };
    },
  },
  failed_flows: {
    title: 'Flows that keep failing',
    async run(c, o) {
      const q = 'state=ERROR^sys_created_on>=javascript:gs.daysAgoStart(30)';
      const by = await groups(c, 'sys_flow_context', 'name', q);
      const total = by.reduce((n, g) => n + g.count, 0);
      return { status: by.some((g) => g.count >= 3) ? 'attention' : 'ok', summary: total ? `${plural(total, 'failed run')} in the last 30 days, in ${plural(by.length, 'flow')}.` : 'No failed flow run in the last 30 days.', items: by.slice(0, o.limit).map((g) => ({ flow: g.keys[0], failed_runs: g.count })), url: listUrl(c, 'sys_flow_context', q), next_step: total ? 'get_flow_error_log shows the errors.' : undefined };
    },
  },
  certificates: {
    title: 'Certificates',
    async run(c, o) {
      // ServiceNow's own code signing keys are replaced by upgrades and need no action.
      const mine = 'active=true^nameNOT LIKEcode_signing_key';
      const soon = `${mine}^expires>=javascript:gs.nowDateTime()^expires<=javascript:gs.daysAgoEnd(-${o.cert})`;
      const past = `${mine}^expires<javascript:gs.nowDateTime()^expiresISNOTEMPTY`;
      const [next, expired] = await Promise.all([
        c.queryRecords({ table: 'sys_certificate', query: `${soon}^ORDERBYexpires`, fields: 'sys_id,name,expires,type', limit: o.limit }), c.queryRecords({ table: 'sys_certificate', query: `${past}^ORDERBYDESCexpires`, fields: 'sys_id,name,expires,type', limit: o.limit }),
      ]);
      const [a, b] = await Promise.all([count(c, 'sys_certificate', soon), count(c, 'sys_certificate', past)]);
      const row = (state: string) => (r: any) => ({ certificate: val(r.name), state, expires: val(r.expires), type: val(r.type) || undefined, url: c.recordUrl('sys_certificate', val(r.sys_id)) });
      return { status: a + b ? 'attention' : 'ok', summary: a + b ? `${plural(a, 'active certificate')} will expire within ${o.cert} days and ${b} ${b === 1 ? 'has' : 'have'} already expired. An expired one only matters if an integration still uses it.` : `No active certificate has expired or expires within ${o.cert} days.`, items: [...next.records.map(row('expires soon')), ...expired.records.map(row('expired'))], url: listUrl(c, 'sys_certificate', `${mine}^ORDERBYexpires`) };
    },
  },
  public_pages: {
    title: 'Pages anyone can open without signing in',
    async run(c, o) {
      const added = 'active=true^sys_created_by!=system^sys_created_by!=maint^sys_updated_on>=javascript:gs.daysAgoStart(730)';
      const [total, recent, list] = await Promise.all([count(c, 'sys_public', 'active=true'), count(c, 'sys_public', added), c.queryRecords({ table: 'sys_public', query: `${added}^ORDERBYDESCsys_updated_on`, fields: 'sys_id,page,sys_updated_on,sys_updated_by', limit: o.limit })]);
      return { status: recent ? 'attention' : 'ok', summary: `${plural(total, 'public page')} in total. ${recent ? `${recent} ${recent === 1 ? 'was' : 'were'} added or changed in the last two years. Upgrades and installed apps do that too, so check that each one is meant to be public.` : 'None was added or changed in the last two years.'}`, items: list.records.map((r: any) => ({ page: val(r.page), changed: val(r.sys_updated_on), by: val(r.sys_updated_by), url: c.recordUrl('sys_public', val(r.sys_id)) })), url: listUrl(c, 'sys_public', 'active=true') };
    },
  },
  role_sprawl: {
    title: 'People with many roles given directly',
    async run(c, o) {
      const q = 'user.active=true^inherited=false^state=active';
      const over = (await groups(c, 'sys_user_has_role', 'user', q, true)).filter((g) => g.count > o.roles);
      return { status: over.length ? 'attention' : 'ok', summary: over.length ? `${plural(over.length, 'active user')} ${over.length === 1 ? 'has' : 'have'} more than ${o.roles} roles granted one by one. Roles from groups are easier to review and to take away.` : `No active user has more than ${o.roles} directly granted roles.`, items: over.slice(0, o.limit).map((g) => ({ user: g.labels[0], direct_roles: g.count })), url: listUrl(c, 'sys_user_has_role', `${q}^GROUPBYuser`), next_step: over.length ? 'list_user_roles shows the roles of one person.' : undefined };
    },
  },
  dormant_admins: {
    title: 'Admins who no longer sign in',
    async run(c, o) {
      const base = 'role.name=admin^user.active=true^state=active';
      const idle = `${base}^user.last_login_time<javascript:gs.daysAgoStart(90)^ORuser.last_login_timeISEMPTY`;
      const [all, rows] = await Promise.all([groups(c, 'sys_user_has_role', 'user', base), queryAll(c, { table: 'sys_user_has_role', query: idle, fields: 'sys_id,user,user.last_login_time,user.web_service_access_only', displayValue: 'all' }, 20_000)]);
      const seen = new Map<string, any>();
      for (const r of rows.records as any[]) if (!seen.has(val(r.user))) seen.set(val(r.user), r);
      const list = [...seen.values()];
      return { status: list.length ? 'attention' : 'ok', summary: `${plural(all.length, 'active admin')}. ${list.length ? `${list.length} ${list.length === 1 ? 'has' : 'have'} not signed in for 90 days or never did. Integration accounts can show up here too.` : 'All of them signed in during the last 90 days.'}`, items: list.slice(0, o.limit).map((r) => ({ user: disp(r.user), last_login: val(r['user.last_login_time']) || 'never', integration_account: val(r['user.web_service_access_only']) === 'true' || undefined, url: c.recordUrl('sys_user', val(r.user)) })), url: listUrl(c, 'sys_user_has_role', idle) };
    },
  },
  emergency_changes: {
    title: 'Emergency changes',
    async run(c, o) {
      const by = await groups(c, 'change_request', 'type', `sys_created_on>=javascript:gs.daysAgoStart(${o.change})`);
      const total = by.reduce((n, g) => n + g.count, 0);
      const em = by.filter((g) => /emergency/i.test(g.keys[0] ?? '')).reduce((n, g) => n + g.count, 0);
      const share = total ? Math.round((em / total) * 1000) / 10 : 0;
      return { status: total >= 10 && share > 10 ? 'attention' : 'ok', summary: total ? `${em} of ${plural(total, 'change')} in the last ${o.change} days ${em === 1 ? 'was an emergency' : 'were emergencies'} (${share}%).${total < 10 ? ' Too few changes to draw a conclusion.' : share > 10 ? ' Above 10% usually means normal changes are planned too late or take too long to approve.' : ''}` : `No changes were created in the last ${o.change} days.`, items: by.map((g) => ({ type: g.keys[0] || '(empty)', changes: g.count })), url: listUrl(c, 'change_request', `type=emergency^sys_created_on>=javascript:gs.daysAgoStart(${o.change})`) };
    },
  },
  failing_integrations: {
    title: 'Calls to other systems that fail',
    async run(c, o) {
      // Calls made by test steps often fail on purpose.
      const q = 'sys_created_on>=javascript:gs.daysAgoStart(7)^source_table!=sys_atf_step^ORsource_tableISEMPTY';
      const failed = (code: string) => code !== '' && (Number(code) < 0 || Number(code) >= 400);
      const by = await groups(c, 'sys_outbound_http_log', 'hostname,response_status', q);
      const hosts = [...new Set(by.map((g) => g.keys[0]!))].map((host) => {
        const mine = by.filter((g) => g.keys[0] === host);
        const bad = mine.filter((g) => failed(g.keys[1]!));
        return { host, calls: mine.reduce((n, g) => n + g.count, 0), failed: bad.reduce((n, g) => n + g.count, 0), code: bad[0]?.keys[1] ?? '' };
      }).filter((h) => h.failed).sort((a, b) => b.failed - a.failed);
      const often = hosts.filter((h) => h.failed >= 3);
      const shown = (often.length ? often : hosts).slice(0, o.limit);
      const total = hosts.reduce((n, h) => n + h.failed, 0);
      // The address is left out on purpose: some systems put a key in it.
      const items = await Promise.all(shown.map(async (h) => {
        const last = (await c.queryRecords({ table: 'sys_outbound_http_log', query: `${q}^hostname=${qv(h.host)}^response_status=${h.code}^ORDERBYDESCsys_created_on`, fields: 'sys_id,sys_created_on,method,transaction_name,source_table,source_record', limit: 1, displayValue: 'all' }).catch(() => ({ records: [] as any[] }))).records[0] as any;
        const caller = last && [disp(last.source_record), val(last.transaction_name).replace(/[\s-]+$/, '')].find((x) => x && x !== 'UNKNOWN');
        return { host: h.host, failed_calls: h.failed, all_calls: h.calls, answer: h.code.startsWith('-') ? 'no answer' : `HTTP ${h.code}`, meaning: whyCallFails(Number(h.code)), called_by: caller || undefined, last_failure: last ? val(last.sys_created_on) : undefined, url: last ? c.recordUrl('sys_outbound_http_log', val(last.sys_id)) : undefined };
      }));
      return {
        status: often.length ? 'attention' : 'ok',
        summary: total ? `${plural(total, 'call')} to ${plural(hosts.length, 'other system')} failed in the last 7 days.${often.length ? '' : ' None failed more than twice.'}` : 'No logged call to another system failed in the last 7 days.',
        items, url: listUrl(c, 'sys_outbound_http_log', `${q}^response_status>=400^ORresponse_status<0`),
        next_step: often.length ? 'Open the last failure to see the call, and check the REST message or connection of the caller.' : undefined,
      };
    },
  },
  slow_work: {
    title: 'Slow pages, scripts and queries',
    async run(c, o) {
      // ServiceNow groups slow work by itself (System Diagnostics > Slow Scripts, Slow Queries, Slow Transactions).
      const recent = 'last>=javascript:gs.daysAgoStart(30)^ORDERBYDESCtotal';
      const read = async (table: string, kind: string, fields: string, extra = '') => (await c.queryRecords({ table, query: `${extra}${recent}`, fields: `sys_id,label,url,average,count,last${fields}`, limit: o.limit, displayValue: 'all' })).records
        .map((r: any) => ({ kind, what: (disp(r.script_source) || disp(r.label) || disp(r.url)).replace(/\s+/g, ' ').slice(0, 160), table: val(r.table) || undefined, average_ms: Math.round(Number(val(r.average)) || 0), times: Number(val(r.count)) || 0, last_seen: val(r.last), url: c.recordUrl(table, val(r.sys_id)) }));
      const all = (await Promise.all([read('sys_transaction_pattern', 'page or request', ',table', 'type!=scheduler^'), read('sys_script_pattern', 'script', ',script_source'), read('sys_query_pattern', 'database query', '')])).flat();
      const day = await whereTimeGoes(c).catch(() => undefined);
      const bad = all.filter((x) => x.average_ms >= 1000 && x.times >= 10);
      const rank = (x: { average_ms: number; times: number }) => x.average_ms * x.times;
      return {
        status: bad.length ? 'attention' : 'ok',
        summary: bad.length ? `${plural(bad.length, 'pattern')} ${bad.length === 1 ? 'takes' : 'take'} a second or more on average and ran at least 10 times. The list starts with what costs the most time in total.`
          : all.length ? 'Nothing that runs often takes a second or more on average.' : 'ServiceNow logged no slow work in the last 30 days.',
        items: (bad.length ? bad : all).sort((a, b) => rank(b) - rank(a)).slice(0, o.limit),
        next_step: bad.length ? 'Open the script behind it, or use trace_table_operation on its table to see everything that runs there.' : undefined,
        last_24_hours: day,
      };
    },
  },
};

function whyCallFails(code: number): string {
  if (code < 0) return 'The other system could not be reached or did not answer in time. Check the address, the network and its certificate.';
  if (code === 401 || code === 403) return 'The other system refused the sign-in. The key or password is wrong or expired, or the account may not do this.';
  if (code === 404 || code === 410) return 'The address no longer exists on the other system.';
  if (code === 429) return 'Too many calls in a short time. Call it less often or ask for a higher limit.';
  if (code >= 500) return 'The other system had an error of its own.';
  return 'The other system did not accept the request.';
}

/** Where pages, API calls and jobs spent their time during the last day, costliest kind first. */
async function whereTimeGoes(c: ServiceNowClient) {
  const PARTS = { database: 'sql_time', business_rules: 'business_rule_time', access_rules: 'acl_time', waiting_for_a_free_slot: 'semaphore_wait_time', waiting_for_the_same_session: 'session_wait_time' };
  const by = await groups(c, 'syslog_transaction', 'type', 'sys_created_on>=javascript:gs.daysAgo(1)', false, ['response_time', ...Object.values(PARTS)]);
  const kinds = by.filter((g) => g.sum.response_time).sort((a, b) => b.sum.response_time! - a.sum.response_time!).slice(0, 6);
  if (!kinds.length) return undefined;
  return {
    by_kind: kinds.map((g) => ({
      kind: g.keys[0] || 'other', times: g.count, average_ms: Math.round(g.sum.response_time! / g.count),
      share_of_time: Object.fromEntries(Object.entries(PARTS).map(([name, f]) => [name, `${Math.round((100 * (g.sum[f] ?? 0)) / g.sum.response_time!)}%`])),
    })),
    note: 'The parts can overlap and do not cover everything (other scripts, building the page), so they do not add up to 100%.',
  };
}

/** Run one section. A failure says why, and is never shown as a pass. */
async function section<T>(run: () => Promise<T>): Promise<T | { status: 'not_available'; summary: string }> {
  try { return await run(); } catch (e) {
    const m = errText(e);
    return { status: 'not_available', summary: /invalid table/i.test(m) ? 'This instance does not have the table for this check.' : /not authorized|privilege|ACL|403/i.test(m) ? 'This account may not read the data for this check.' : `Could not be checked: ${m}` };
  }
}

/** The first month (YYYY-MM) of a period of `months` that includes the current one. */
export function firstMonth(months: number, now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months + 1, 1)).toISOString().slice(0, 7);
}

async function productUsage(client: ServiceNowClient, months: number, limit: number) {
  const from = firstMonth(months);
  const today = new Date().toISOString().slice(0, 10);
  const soon = new Date(Date.now() + 90 * 86_400_000).toISOString().slice(0, 10);
  const [subs, details, usage, licensed] = await Promise.all([
    section(async () => (await client.queryRecords({ table: 'subscription_entitlement', query: 'ORDERBYend_date', fields: 'sys_id,name,status,end_date,purchased_count,unit_of_meter,for_fee,product_code', limit: 500, displayValue: 'all' })).records),
    section(async () => (await client.queryRecords({ table: 'license_details', fields: 'sys_id,name,count,allocated,end_date,product_code', limit: 500 })).records),
    section(() => groups(client, 'ua_app_usage', 'app_name,app_id,app_type,user', `time_stamp>=${from}`)),
    section(async () => (await client.queryRecords({ table: 'v_plugin', query: 'active=active^licensable=true^trackable=true^license_modelISNOTEMPTY^ORDERBYname', fields: 'id,name,license_model', limit: 1000 })).records),
  ]);
  const why = (x: unknown) => (Array.isArray(x) ? undefined : (x as { summary: string }).summary);

  const subscriptions = (Array.isArray(subs) ? subs : []).map((s: any) => {
    const end = val(s.end_date).slice(0, 10); const status = disp(s.status);
    return { name: disp(s.name), status, end_date: end || undefined, purchased: Number(val(s.purchased_count)) || undefined, unit: disp(s.unit_of_meter) || undefined, paid: val(s.for_fee) === 'true',
      note: /active/i.test(status) && !/inactive/i.test(status) && end && end >= today && end <= soon ? 'ends within 90 days' : undefined, url: client.recordUrl('subscription_entitlement', val(s.sys_id)) };
  });
  const allocations = (Array.isArray(details) ? details : []).map((d: any) => {
    const bought = Number(val(d.count)); const used = Number(val(d.allocated));
    return Number.isFinite(bought) && bought > 0 && Number.isFinite(used) && val(d.allocated) !== '' ? { name: val(d.name), purchased: bought, allocated: used, unused: Math.max(bought - used, 0), over: used > bought || undefined, end_date: val(d.end_date) || undefined } : undefined;
  }).filter(Boolean) as Array<{ name: string; purchased: number; allocated: number; unused: number }>;

  const apps = new Map<string, { app: string; app_ids: Set<string>; kind: string; users: Set<string> }>();
  for (const g of Array.isArray(usage) ? usage : []) {
    const [app = '', id = '', kind = '', user = ''] = g.keys;
    // One application can have several ids (an old and a new version), but people know it by its name.
    const key = (app || id).toLowerCase();
    const a = apps.get(key) ?? { app: app || id, app_ids: new Set<string>(), kind, users: new Set<string>() };
    if (id) a.app_ids.add(id.toLowerCase());
    if (user) a.users.add(user);
    apps.set(key, a);
  }
  const used = [...apps.values()].map((a) => ({ app: a.app, kind: a.kind === 'ServiceNow' ? 'ServiceNow' : a.kind === 'Store' ? 'Store' : 'custom', people: a.users.size })).sort((a, b) => b.people - a.people);
  const active = new Set([...apps.values()].flatMap((a) => [...a.app_ids, a.app.toLowerCase()]));
  const haveUsage = Array.isArray(usage) && used.length > 0;
  const quiet = haveUsage && Array.isArray(licensed) ? licensed.filter((p: any) => !/^(none|not applicable|)$/i.test(val(p.license_model)) && !active.has(val(p.id).toLowerCase()) && !active.has(val(p.name).toLowerCase())).map((p: any) => ({ product: val(p.name), id: val(p.id), licence_model: val(p.license_model) })) : [];

  return {
    period: `${from} to ${new Date().toISOString().slice(0, 7)}`,
    subscriptions: { count: why(subs) ? null : subscriptions.length, active: why(subs) ? null : subscriptions.filter((s) => /^active/i.test(s.status)).length, list: subscriptions.sort((a, b) => Number(/^active/i.test(b.status)) - Number(/^active/i.test(a.status))).slice(0, limit), ...(why(subs) ? { note: why(subs) } : subscriptions.length >= 500 ? { note: 'Only the first 500 subscriptions, by end date, were read.' } : {}) },
    allocations: allocations.length ? { unused_first: allocations.sort((a, b) => b.unused - a.unused).slice(0, limit) } : { note: why(details) ?? 'This instance has no allocation figures. They are filled in by Subscription Management.' },
    used_applications: { count: why(usage) ? null : used.length, list: used.slice(0, limit), ...(why(usage) ? { note: why(usage) } : haveUsage ? {} : { note: 'No usage was recorded in this period.' }) },
    licensed_without_activity: { count: haveUsage && !why(licensed) ? quiet.length : null, list: quiet.slice(0, limit), note: why(licensed) ?? (haveUsage ? 'Active, licensable, and no recorded activity in the period. Background features record no users, so treat this as a list of questions, not of waste.' : 'Cannot be worked out without usage data.') },
    caution: 'This is what the instance records about itself. Your contract decides what you pay for, so confirm with your ServiceNow account team before you change a subscription.',
  };
}

export async function executeInstanceAuditToolCall(client: ServiceNowClient, name: string, args: Record<string, any>): Promise<any> {
  if (name === 'get_instance_audit') {
    const wanted = (Array.isArray(args.checks) && args.checks.length ? args.checks : AUDIT_CHECKS) as Check[];
    const unknown = wanted.filter((w) => !AUDIT_CHECKS.includes(w));
    if (unknown.length) throw new ServiceNowError(`Unknown check: ${unknown.join(', ')}. Use ${AUDIT_CHECKS.join(', ')}.`, 'INVALID_REQUEST');
    const o: Opts = { stalled: num(args.stalled_after_days, 14, 3650), cert: num(args.certificate_days, 60, 730), roles: num(args.max_direct_roles, 10, 500), change: num(args.change_days, 90, 730), limit: num(args.limit, 10, 100) };
    const sections = await Promise.all(wanted.map(async (k): Promise<Section> => ({ check: k, title: CHECKS[k].title, ...(await section(() => CHECKS[k].run(client, o))) })));
    const n = (s: Status) => sections.filter((x) => x.status === s).length;
    return { summary: `${plural(sections.length, 'check')}: ${n('attention')} to look at, ${n('ok')} fine, ${n('not_available')} not available.`, checks: sections };
  }
  if (name === 'get_product_usage') return productUsage(client, num(args.months, 3, 12), num(args.limit, 25, 200));
  return null;
}
