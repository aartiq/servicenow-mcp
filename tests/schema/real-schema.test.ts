/**
 * Every tool, run against a pretend instance that only records, may use only tables, columns and
 * stored values ServiceNow has. ServiceNow does not report a wrong name, so nothing else would.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ServiceNowClient } from '../../src/servicenow/client.js';
import { executeTool, getCallableTools } from '../../src/tools/index.js';
import { DATA_PLANS } from '../../src/direct/data-plans.js';
import { gatherCapabilityData } from '../../src/direct/executor.js';
import { getResources, getResourceTemplates, readResource } from '../../src/resources/index.js';
import { CALLER, CALLER_ID, conditions, loadSchema, problems, type Request } from '../helpers/real-schema.js';

const schema = loadSchema();

/** Things that look wrong in the snapshot and are not. Every entry says why. */
const ALLOWED: Array<[RegExp, string]> = [
  [/\bchange_request\.cab_date does/, 'exists: ServiceNow leaves it out of the description of the table it gives the API'],
  [/\bscan_check_suite\.scorecard does/, 'exists, left out the same way'],
  [/\bsn_nowassist_skill_config\.active does/, 'exists, left out the same way'],
  [/\bsys_security_type\.name does/, 'exists, left out the same way'],
  [/\btask\.ref_sm_task does/, 'not a column: this is how ServiceNow reads a column of the child table sm_task'],
  [/\bsn_nowassist_skill_config\.in_product_roles does/, 'not confirmed. Only read, and a blank is treated as "no role filter"'],
  [/\.nowaikit_no_such_field does/, 'on purpose: check_visibility asks for it to see how the instance treats an unknown column'],
];

/** Tables whose columns could not be read for the snapshot, so requests to them are not checked. */
const UNCHECKED: Record<string, string> = {
  'the login behind the snapshot may not read their columns': 'oauth_entity_cimd sc_req_item sc_task sn_awh_mcp_client_integration sn_awh_mcp_otel_gaic_log sn_awh_mcp_policy '
    + 'sn_awh_mcp_policy_mapping sn_awh_st_ai_connections_view sys_store_app sys_user_basic_auth_exception syslog_app_scope',
  'standard tables that were not asked for when the snapshot was made': 'alm_stockroom cmn_location http_connection pa_units pa_widgets par_dashboard_permission par_dashboard_tab '
    + 'par_dashboard_visibility par_dashboard_widget pm_m2m_portfolio_project sc_item_option_mtom sn_ai_governance_assessment_task sn_decision_table_decision_condition '
    + 'sn_vul_change_approval sn_vul_m2m_vg_change_request sn_vul_m2m_vul_group_item sys_one_extend_batch_result sys_one_extend_definition_attribute '
    + 'sys_one_extend_eval_metric_result sys_security_operation sys_ui_section sys_ws_definition sys_ws_operation wm_crew sys_package',
  'documented by ServiceNow, but the application is not on the instance behind the snapshot': 'sn_quote_mgmt_core_quote sn_audit_engagement',
  'not found in the documentation. Read only when present, and reported as missing otherwise': 'sn_mcp_usage_job_history sys_gen_ai_provider_routing',
};
const unchecked = new Set(Object.values(UNCHECKED).flatMap((t) => t.split(' ')).map((t) => `table ${t} is not in the snapshot`));
const known = (why: string) => unchecked.has(why) || ALLOWED.some(([pattern]) => pattern.test(why));

/** These never reach an instance: they start the SDK command line or change which instance is used. */
const NOT_RUN = /^fluent_(?!explain$)|^(switch_instance|run_tool|search_tools)$/;

const FLAGS = ['WRITE_ENABLED', 'SCRIPTING_ENABLED', 'CMDB_WRITE_ENABLED', 'NOW_ASSIST_ENABLED', 'ATF_ENABLED'];
const saved: Record<string, string | undefined> = {};
const calls = new AsyncLocalStorage<{ log: Request[]; run: number }>();

const GIVEN: Record<string, any> = {
  table: 'incident', target_table: 'incident', collection: 'incident', table_name: 'incident', record_type: 'incident', tables: ['incident', 'problem'],
  fields: { [CALLER]: CALLER }, query: `${CALLER}=1`, question: 'how many open incidents by priority', instruction: 'close incident INC0010001',
  operations: [{ method: 'GET', url: '/api/now/table/incident?sysparm_limit=1' }], records: [{ [CALLER]: 'x' }], data: [{ [CALLER]: 'x' }],
  start_date: '2026-12-01', end_date: '2026-12-28', date: '2026-12-28', last_day: '2026-12-31', start: '2026-12-28 08:00:00', end: '2026-12-28 18:00:00', confirm: true,
};

function value(name: string, p: any = {}): any {
  if (p.enum) return p.enum[0];
  const given = GIVEN[name];
  if (given !== undefined && (p.type === 'array' ? Array.isArray(given) : !p.type || (typeof given === p.type && !Array.isArray(given)))) return given;
  if (p.type === 'number' || p.type === 'integer') return /limit/.test(name) ? 5 : 1;
  if (p.type === 'boolean') return true;
  if (p.type === 'array') return [p.items?.type === 'object' ? inputs(p.items, true) : p.items?.enum?.[0] ?? CALLER_ID];
  if (p.type === 'object') return p.properties ? inputs(p, true) : {};
  if (/date|_at$|_on$|^since$/.test(name)) return '2026-12-28';
  return /sys_?id|_id$|^id$/.test(name) ? CALLER_ID : CALLER;
}

function inputs(s: any, all: boolean): Record<string, any> {
  return Object.fromEntries(Object.entries<any>(s?.properties ?? {}).filter(([k]) => (s.required ?? []).includes(k) || (all && !SKIPPED.test(k))).map(([k, p]) => [k, value(k, p)]));
}
const SKIPPED = /^(instance|confirm_token|dry_run|offset|format)$/;

/** Input that a tool needs to get past its first check. */
const FOR_TOOL: Record<string, Record<string, any>> = { clone_artifact: { table: 'sys_script' }, close_csm_case: { resolution_code: '1' }, list_email_logs: { state: 'sent' }, track_asset_lifecycle: { new_stage: 'in_use' } };

/** A value that suits the column, so a tool that reads a record goes on to its next request. */
function sample(table: string, path: string, run: number): string {
  let at = table;
  const parts = path.split('.');
  for (const name of parts.slice(0, -1)) at = schema.get(at)?.get(name)?.ref ?? '';
  const name = parts.at(-1)!;
  const c = schema.get(at)?.get(name);
  if (name === 'sys_id' || c?.ref) return CALLER_ID;
  if (name === 'sys_class_name') return at || 'incident';
  if (c?.choices) { const some = c.choices.filter(Boolean); return some[run % some.length] ?? ''; }
  if (/(_on|_at|date|time|start|end|expires?|ends|starts)$/.test(name)) return new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 19).replace('T', ' ');
  if (/^(active|is_|has_)|enabled|published|mandatory/.test(name)) return 'true';
  if (/table|collection/.test(name)) return 'incident';
  if (/count|order|percent|score|cost|quantity|rights/.test(name)) return '2';
  return CALLER;
}

async function pretend(input: any, init: any = {}): Promise<Response> {
  const url = new URL(typeof input === 'string' ? input : input.url ?? String(input));
  const { log, run } = calls.getStore() ?? { log: [] as Request[], run: 0 };
  const method = String(init.method ?? 'GET').toUpperCase();
  let body: any;
  try { body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined; } catch { /* a form or a file */ }
  const request: Request = { method, path: url.pathname, params: url.searchParams, body };
  const reply = (result: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify({ result }), { status: method === 'POST' ? 201 : 200, headers: { 'content-type': 'application/json', ...headers } });
  if (url.host !== 'acme.service-now.com') return reply({});
  log.push(request);
  for (const r of body?.rest_requests ?? []) {
    const inner = new URL(r.url, 'https://acme.service-now.com');
    let sent: any;
    try { sent = r.body ? JSON.parse(Buffer.from(r.body, 'base64').toString()) : undefined; } catch { /* not JSON */ }
    log.push({ method: r.method ?? 'GET', path: inner.pathname, params: inner.searchParams, body: sent });
  }
  const [, api, table = '', id] = /^\/api\/now\/(?:v\d\/)?(table|stats)\/([^/]+)(?:\/([^/]+))?$/.exec(url.pathname) ?? [];
  if (!api) return reply({ sys_id: CALLER_ID, status: 'success', state: 'complete', number: CALLER });
  const q = url.searchParams;
  if (method !== 'GET') return reply({ sys_id: id ?? CALLER_ID, number: CALLER, ...body });
  if (api === 'stats') {
    const by = (q.get('sysparm_group_by') ?? '').split(',').filter(Boolean);
    const stats = { count: '2' };
    return reply(by.length ? [{ stats, groupby_fields: by.map((f) => ({ field: f, value: sample(table, f, run), display_value: sample(table, f, run) })) }] : { stats });
  }
  const query = q.get('sysparm_query') ?? '';
  const asked = conditions(query);
  if (table === 'sys_db_object') {
    const names = asked.find((c) => c.field === 'name')?.value.split(',') ?? ['incident'];
    return reply(names.map((name) => ({ sys_id: CALLER_ID, name, label: name, 'super_class.name': '' })), { 'X-Total-Count': String(names.length) });
  }
  if (table === 'sys_dictionary' && asked.some((c) => c.field === 'name')) {
    const wanted = asked.find((c) => c.field === 'element' && /^(=|IN)$/.test(c.op))?.value.split(',');
    const rows = (asked.find((c) => c.field === 'name')!.value.split(',')).flatMap((name) => [...(schema.get(name) ?? [])]
      .filter(([element]) => !wanted || wanted.includes(element))
      .map(([element, c]) => ({ sys_id: CALLER_ID, name, element, column_label: element, internal_type: c.ref ? 'reference' : 'string', reference: c.ref ?? '', active: 'true' })));
    return reply(rows, { 'X-Total-Count': String(rows.length) });
  }
  const fields = q.get('sysparm_fields')?.split(',').map((f) => f.trim()) ?? [...(schema.get(table)?.keys() ?? []), 'sys_id'];
  const all = q.get('sysparm_display_value') === 'all';
  const row = Object.fromEntries(fields.map((f) => { const v = sample(table, f, run); return [f, all ? { value: v, display_value: v } : v]; }));
  if (id) return reply(row);
  return run === EMPTY ? reply([], { 'X-Total-Count': '0' }) : reply([row], { 'X-Total-Count': '1' });
}
const EMPTY = 99;

beforeAll(() => {
  for (const f of FLAGS) { saved[f] = process.env[f]; process.env[f] = 'true'; }
  // Never put back: a tool that is still waiting when the test ends must not reach a real address.
  (globalThis as any).fetch = pretend;
});
afterAll(() => {
  for (const f of FLAGS) { if (saved[f] === undefined) delete process.env[f]; else process.env[f] = saved[f]; }
});

/** The ways to call a tool: as little as possible, nothing found, every option at once, each option alone, each listed value. */
function ways(name: string, schema: any): Array<{ args: Record<string, any>; run: number }> {
  const set = (args: Record<string, any>) => { for (const [k, v] of Object.entries(FOR_TOOL[name] ?? {})) if (k in args) args[k] = v; return args; };
  const least = set(inputs(schema, false));
  const options = Object.entries<any>(schema?.properties ?? {}).filter(([k]) => !SKIPPED.test(k));
  const out = [{ args: least, run: 0 }, { args: least, run: 1 }, { args: least, run: EMPTY }, { args: set(inputs(schema, true)), run: 2 }];
  for (const [k, p] of options) for (const v of p.enum ?? (p.type === 'boolean' ? [true, false] : k in least ? [] : [value(k, p)])) out.push({ args: set({ ...least, [k]: v }), run: 3 });
  return out;
}

const client = new ServiceNowClient({ instanceUrl: 'https://acme.service-now.com', authMethod: 'basic', basic: { username: 'u', password: 'p' }, maxRetries: 0 } as any);

describe('tables, columns and stored values are real', () => {
  it('in every request of every tool', async () => {
    const found = new Map<string, Set<string>>();
    let requests = 0;
    const queue = getCallableTools().filter((t) => !NOT_RUN.test(t.name));
    const total = queue.length;
    const slow: string[] = [];
    await Promise.all(Array.from({ length: 16 }, async () => {
      for (let tool = queue.shift(); tool; tool = queue.shift()) {
        const began = Date.now();
        for (const { args, run } of ways(tool.name, tool.inputSchema)) {
          const log: Request[] = [];
          await calls.run({ log, run }, () => Promise.race([
            executeTool(client, tool!.name, structuredClone(args)).catch(() => undefined),
            new Promise((done) => setTimeout(done, 1500)),
          ]));
          requests += log.length;
          for (const why of log.flatMap((r) => problems(schema, r))) {
            if (!known(why)) (found.get(why) ?? found.set(why, new Set()).get(why)!).add(tool.name);
          }
        }
        if (Date.now() - began > 2000) slow.push(`${tool.name} ${Date.now() - began}`);
      }
    }));
    if (process.env.SCHEMA_REPORT) {
      const { writeFileSync } = await import('node:fs');
      writeFileSync(process.env.SCHEMA_REPORT, `${[...found].map(([w, t]) => `${w} | ${[...t].sort().join(', ')}`).sort().join('\n')}\n${found.size} problems, ${requests} requests, ${total} tools\nslow ${slow.join('; ')}\n`);
    }
    expect(requests).toBeGreaterThan(5000); // otherwise the tools stopped before asking anything
    expect([...found].map(([why, tools]) => `${why} (${[...tools].sort().join(', ')})`).sort()).toEqual([]);
  }, 180_000);

  it('in every resource and every data plan of a report', async () => {
    const log: Request[] = [];
    const uris = [...getResources().map((r) => r.uri), ...getResourceTemplates().map((r) => r.uriTemplate.replace(/\{.*\}/, CALLER))];
    const older = ['query_records', 'get_table_schema', 'list_business_rules', 'list_flows', 'list_client_scripts', 'list_scheduled_jobs', 'get_sys_log', 'list_portal_widgets', 'list_catalog_items', 'list_system_properties', 'search_cmdb_ci', 'cmdb_health_dashboard', 'run_aggregate_query', 'get_instance_scan_summary', 'get_instance_scan_findings'];
    const args = { table: 'incident', scope: 'global', days: '30', sys_id: CALLER_ID, number: CALLER, group: CALLER, change: '+5%', price_list: CALLER, project: CALLER, user: CALLER };
    await calls.run({ log, run: 0 }, async () => {
      for (const uri of uris) await readResource(client, uri).catch(() => undefined);
      for (const plan of [...Object.keys(DATA_PLANS), 'a capability without a plan']) await gatherCapabilityData(client, plan, older, args);
    });
    expect(log.length).toBeGreaterThan(300);
    expect([...new Set(log.flatMap((r) => problems(schema, r)))].filter((why) => !known(why))).toEqual([]);
  }, 60_000);
});
