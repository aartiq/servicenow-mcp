/**
 * M6: a tool never reports success for something it did not do. Tools that cannot do what their
 * name says return an explicit not_supported result; the rest now do the real thing.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { executeTool, getCatalogTool } from '../../src/tools/index.js';
import { ServiceNowClient } from '../../src/servicenow/client.js';
import { interpretSearch } from '../../src/tools/nl-search.js';
import { NOT_SUPPORTED_TOOLS, tiersFor } from '../../src/tools/tiers.js';

const SID = 'a'.repeat(32);
const FLAGS = ['WRITE_ENABLED', 'SCRIPTING_ENABLED', 'CMDB_WRITE_ENABLED', 'NOW_ASSIST_ENABLED', 'ATF_ENABLED', 'FLUENT_ENABLED'];
const saved: Record<string, string | undefined> = {};

interface Sent { method: string; path: string; query: URLSearchParams; body?: any }
let sent: Sent[] = [];
let respond: (s: Sent) => { status?: number; body: unknown } | undefined;

beforeAll(() => {
  for (const k of [...FLAGS, 'NOWAIKIT_SKIP_MANDATORY_CHECK', 'NOWAIKIT_AUDIT_DISABLED']) saved[k] = process.env[k];
  process.env.NOWAIKIT_SKIP_MANDATORY_CHECK = 'true';
  process.env.NOWAIKIT_AUDIT_DISABLED = 'true';
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  vi.restoreAllMocks();
});
beforeEach(() => {
  for (const k of FLAGS) delete process.env[k];
  sent = [];
  respond = () => undefined;
  (globalThis as any).fetch = vi.fn(async (input: any, init: any = {}) => {
    const url = new URL(String(input));
    const s: Sent = { method: String(init.method || 'GET').toUpperCase(), path: url.pathname, query: url.searchParams, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined };
    sent.push(s);
    const custom = respond(s);
    if (custom) return new Response(JSON.stringify(custom.body), { status: custom.status ?? 200, headers: { 'content-type': 'application/json' } });
    const rec = { sys_id: SID, name: 'Deploy 42', number: 'CHG0030001', state: 'complete', event_name: 'incident.assigned', collection: 'incident', active: 'true' };
    const single = /\/[0-9a-f]{32}$/.test(url.pathname) || s.method !== 'GET';
    return new Response(JSON.stringify({ result: single ? rec : [rec] }), { status: 200, headers: { 'content-type': 'application/json' } });
  });
});

const client = () => new ServiceNowClient({ instanceUrl: 'https://honest-mock.service-now.com', authMethod: 'basic', basic: { username: 'u', password: 'p' }, maxRetries: 0 });
const writes = () => sent.filter((s) => s.method !== 'GET');

describe('tools that cannot do what their name says', () => {
  const calls: Record<string, Record<string, unknown>> = {
    scan_vulnerabilities: { ci_sys_ids: [SID] },
    ml_train_anomaly_detector: { table: 'incident', field: 'reassignment_count' },
    schedule_notification: { notification_id: SID, schedule: '0 9 * * 1' },
    rollback_deployment: { update_set_sys_id: SID, reason: 'bad release' },
    create_solution_package: { name: 'Release 12', update_sets: [SID] },
    run_atf_test: { sys_id: SID },
    run_security_playbook: { playbook_sys_id: SID, incident_sys_id: SID },
  };

  it('covers every tool on the not-supported list', () => {
    expect(Object.keys(calls).sort()).toEqual([...NOT_SUPPORTED_TOOLS].sort());
  });

  for (const [tool, args] of Object.entries(calls)) {
    it(`${tool} returns not_supported with what to use instead, and changes nothing`, async () => {
      // No flag set: saying "not supported" must not itself need a write flag.
      const r: any = await executeTool(client(), tool, args);
      expect(r).toMatchObject({ status: 'not_supported', performed: false, tool });
      expect(r.message).toMatch(/^Not supported: /);
      expect(r.message).toMatch(/Nothing was changed\. Use instead: /);
      expect(r.use_instead.length).toBeGreaterThan(0);
      // Nothing in the result may read like success.
      expect(JSON.stringify(r)).not.toMatch(/"action":"(created|package_created|rollback_requested|scheduled|executed|submitted)"/);
      expect(r.action).toBeUndefined();
      expect(writes()).toEqual([]);

      const def = getCatalogTool(tool)!;
      expect(def.description).toMatch(/^Not supported: /);
      expect(def.annotations).toMatchObject({ readOnlyHint: true });
      expect(tiersFor(tool, args)).toEqual(['read']);
    });
  }

  it('the alternatives name real tools', async () => {
    const all = (await Promise.all(Object.entries(calls).map(([t, a]) => executeTool(client(), t, a)))).flatMap((r: any) => r.use_instead as string[]).join(' ');
    for (const name of ['list_vulnerabilities', 'ml_detect_anomalies', 'create_scheduled_job', 'create_scheduled_report', 'fluent_cicd', 'run_atf_suite', 'export_update_set', 'back_out_update_set', 'retrieve_update_set', 'update_security_incident', 'validate_deployment']) {
      expect(all, name).toContain(name);
      expect(getCatalogTool(name), name).toBeTruthy();
    }
  });
});

describe('natural_language_search', () => {
  it('picks the table, filters and keywords from the request', () => {
    expect(interpretSearch('open p1 incidents about the email server')).toMatchObject({
      table: 'incident', filters: ['priority 1', 'open'], keywords: ['email', 'server'],
      query: 'priority=1^active=true^short_descriptionLIKEemail^ORdescriptionLIKEemail^short_descriptionLIKEserver^ORdescriptionLIKEserver',
    });
    expect(interpretSearch('changes for payroll in the last 7 days')).toMatchObject({ table: 'change_request', keywords: ['payroll'], query: expect.stringContaining('sys_created_on>=javascript:gs.daysAgoStart(7)') });
    expect(interpretSearch('knowledge articles on vpn')).toMatchObject({ table: 'kb_knowledge', query: 'workflow_state=published^short_descriptionLIKEvpn^ORtextLIKEvpn' });
    expect(interpretSearch('users named garcia')).toMatchObject({ table: 'sys_user', keywords: ['named', 'garcia'] });
    expect(interpretSearch('tickets assigned to me')).toMatchObject({ table: 'incident', query: 'assigned_to=javascript:gs.getUserID()' });
    expect(interpretSearch('"email server down"')).toMatchObject({ table: 'incident', keywords: ['email server down'] });
  });

  it('keeps plain text working as an incident search', () => {
    expect(interpretSearch('email server down')).toMatchObject({ table: 'incident', keywords: ['email', 'server', 'down'] });
    // A table noun that is one of the words to look for does not change the table.
    expect(interpretSearch('users cannot log in to vpn')).toMatchObject({ table: 'incident' });
    expect(interpretSearch('printer problems on floor 3')).toMatchObject({ table: 'incident' });
    expect(interpretSearch('list servers named web')).toMatchObject({ table: 'cmdb_ci', keywords: ['named', 'web'] });
  });

  it('cannot be used to inject a condition, and refuses an empty request', () => {
    // "^" never survives into the query, so the words cannot become a condition of their own.
    const injected = interpretSearch('incidents about x^ORactive=true');
    expect(injected.query).not.toMatch(/\^ORactive=true|\^active=true/);
    expect(injected.query.split('^').every((c) => /LIKE/.test(c))).toBe(true);
    expect(() => interpretSearch('show me the')).toThrow(/Nothing to search for/);
    expect(() => interpretSearch('')).toThrow(/query is required/);
  });

  it('runs the interpreted query and reports what it searched', async () => {
    const r: any = await executeTool(client(), 'natural_language_search', { query: 'open problems about database', limit: 5 });
    expect(sent[0].path).toBe('/api/now/table/problem');
    expect(sent[0].query.get('sysparm_query')).toBe('active=true^short_descriptionLIKEdatabase^ORdescriptionLIKEdatabase^ORDERBYDESCsys_updated_on');
    expect(sent[0].query.get('sysparm_limit')).toBe('5');
    expect(r.interpreted).toMatchObject({ table: 'problem', filters: ['open'], keywords: ['database'] });
    expect(r.summary).toMatch(/problems \(problem\), open, matching "database"/);
    expect(r.note).toMatch(/not semantic/);
    expect(getCatalogTool('natural_language_search')!.description).toMatch(/Keyword parsing, not a language model/);
  });
});

describe('import_cmdb_data', () => {
  beforeEach(() => { process.env.WRITE_ENABLED = 'true'; process.env.CMDB_WRITE_ENABLED = 'true'; });
  const rows = [{ name: 'web01', serial_number: 'SN1' }, { name: 'web02', serial_number: 'SN2' }, { name: 'web03' }];

  it('loads a CMDB class through Identification and Reconciliation and reports each outcome', async () => {
    respond = (s) => (s.path === '/api/now/identifyreconcile' ? { body: { result: { items: [
      { className: 'cmdb_ci_server', operation: 'INSERT', sysId: 'b'.repeat(32), identifierEntrySysId: 'c'.repeat(32) },
      { className: 'cmdb_ci_server', operation: 'UPDATE', sysId: 'd'.repeat(32) },
      { className: 'cmdb_ci_server', operation: 'NO_CHANGE', sysId: 'Unknown', errors: [{ error: 'MISSING_MATCHING_ATTRIBUTES', message: 'In payload missing minimum set of input values' }] },
    ] } } } : undefined);
    const r: any = await executeTool(client(), 'import_cmdb_data', { table: 'cmdb_ci_server', data: rows, data_source: 'ServiceNow' });
    expect(writes()).toHaveLength(1);
    expect(writes()[0]).toMatchObject({ method: 'POST', path: '/api/now/identifyreconcile' });
    expect(writes()[0].query.get('sysparm_data_source')).toBe('ServiceNow');
    expect(writes()[0].body.items).toEqual(rows.map((values) => ({ className: 'cmdb_ci_server', values })));
    expect(r).toMatchObject({ reconciliation: 'identification_and_reconciliation', created: 1, updated: 1, failed: 1 });
    expect(r.results.map((x: any) => x.status)).toEqual(['created', 'updated', 'failed']);
    expect(r.results[2].errors[0]).toMatch(/missing minimum set/);
    expect(r.warning).toBeUndefined();
  });

  it('falls back to direct inserts with a loud warning when IRE is not available', async () => {
    respond = (s) => (s.path === '/api/now/identifyreconcile' ? { status: 403, body: { error: { message: 'User Not Authorized' } } } : undefined);
    const r: any = await executeTool(client(), 'import_cmdb_data', { table: 'cmdb_ci_server', data: rows.slice(0, 2) });
    expect(writes().map((w) => w.path)).toEqual(['/api/now/identifyreconcile', '/api/now/table/cmdb_ci_server', '/api/now/table/cmdb_ci_server']);
    expect(r).toMatchObject({ reconciliation: 'skipped', created: 2 });
    expect(r.warning).toMatch(/Existing CIs were NOT matched/);
    expect(r.warning).toMatch(/cmdb_find_duplicates/);
  });

  it('use_ire: true fails instead of falling back, and use_ire: false skips IRE with a warning', async () => {
    respond = (s) => (s.path === '/api/now/identifyreconcile' ? { status: 403, body: { error: { message: 'User Not Authorized' } } } : undefined);
    const err: any = await executeTool(client(), 'import_cmdb_data', { table: 'cmdb_ci_server', data: rows, use_ire: true }).catch((e) => e);
    expect(err.code).toBe('IRE_FAILED');
    expect(err.message).toMatch(/Nothing was created/);
    expect(writes().filter((w) => w.path.includes('/table/'))).toEqual([]);

    sent = [];
    const r: any = await executeTool(client(), 'import_cmdb_data', { table: 'cmdb_ci_server', data: rows.slice(0, 1), use_ire: false });
    expect(writes().map((w) => w.path)).toEqual(['/api/now/table/cmdb_ci_server']);
    expect(r).toMatchObject({ reconciliation: 'skipped' });
    expect(r.warning).toMatch(/duplicates are possible/);
  });

  it('a table that is not a CMDB class is inserted directly, with a warning that says so', async () => {
    delete process.env.CMDB_WRITE_ENABLED;
    const r: any = await executeTool(client(), 'import_cmdb_data', { table: 'u_asset_staging', data: [{ name: 'a' }] });
    expect(writes().map((w) => w.path)).toEqual(['/api/now/table/u_asset_staging']);
    expect(r).toMatchObject({ reconciliation: 'not_applicable', created: 1 });
    expect(r.warning).toMatch(/not a CMDB class/);
  });

  it('rejects a table name that is not a table name', async () => {
    const err: any = await executeTool(client(), 'import_cmdb_data', { table: 'cmdb_ci_server/../sys_user', data: rows }).catch((e) => e);
    expect(err.code).toBe('VALIDATION_ERROR');
    expect(writes()).toEqual([]);
  });
});

describe('schedule_cab_meeting', () => {
  it('says it recorded a date and did not schedule a meeting', async () => {
    process.env.WRITE_ENABLED = 'true';
    const r: any = await executeTool(client(), 'schedule_cab_meeting', { change_id: SID, date: '2026-12-22 14:00:00', duration_minutes: 30 });
    expect(writes()).toHaveLength(1);
    expect(writes()[0].body).toMatchObject({ cab_date: '2026-12-22 14:00:00', cab_required: 'true' });
    expect(r).toMatchObject({ action: 'cab_date_recorded', cab_meeting_record_created: false, calendar_invites_sent: false });
    expect(r.summary).toMatch(/No CAB meeting record was created and no invites were sent/);
    expect(r.summary).not.toMatch(/^Scheduled CAB meeting/);
  });
});

describe('create_flow and create_subflow', () => {
  beforeEach(() => { process.env.WRITE_ENABLED = 'true'; });

  it('create_flow reports an empty draft, not a working flow', async () => {
    const r: any = await executeTool(client(), 'create_flow', { name: 'Notify on P1', trigger_type: 'record', trigger_table: 'incident' });
    expect(writes()[0]).toMatchObject({ method: 'POST', path: '/api/now/table/sys_hub_flow' });
    expect(writes()[0].body).toEqual({ name: 'Notify on P1', active: 'false' });
    expect(r).toMatchObject({ action: 'empty_draft_created', has_trigger: false, has_actions: false, runnable: false, ignored_arguments: ['trigger_type', 'trigger_table'] });
    expect(r.summary).toMatch(/empty draft flow .* cannot run yet/);
    expect(r.note).toMatch(/trigger_type and trigger_table could not be applied/);
    expect(getCatalogTool('create_flow')!.description).toMatch(/empty draft flow record/);
  });

  it('create_subflow reports an empty draft too', async () => {
    const r: any = await executeTool(client(), 'create_subflow', { name: 'Lookup owner' });
    expect(writes()[0].body).toMatchObject({ name: 'Lookup owner', type: 'subflow' });
    expect(r).toMatchObject({ action: 'empty_draft_created', runnable: false });
    expect(r.ignored_arguments).toBeUndefined();
  });
});

describe('fluent_query', () => {
  const stats = (extra: Record<string, unknown>) => ({ body: { result: { stats: { count: '12', ...extra } } } });

  it.each([
    ['SUM', 'sysparm_sum_fields', { sum: { reassignment_count: '34' } }, '34'],
    ['AVG', 'sysparm_avg_fields', { avg: { reassignment_count: '2.83' } }, '2.83'],
    ['MIN', 'sysparm_min_fields', { min: { reassignment_count: '0' } }, '0'],
    ['MAX', 'sysparm_max_fields', { max: { reassignment_count: '9' } }, '9'],
  ])('%s is computed by the Stats API on the named field', async (op, param, payload, expected) => {
    respond = (s) => (s.path === '/api/now/stats/incident' ? stats(payload) : undefined);
    const r: any = await executeTool(client(), 'fluent_query', { table: 'incident', where: [['active', '=', true]], aggregate: op, aggregateField: 'reassignment_count' });
    expect(sent).toHaveLength(1);
    expect(sent[0].path).toBe('/api/now/stats/incident');
    expect(sent[0].query.get(param)).toBe('reassignment_count');
    expect(sent[0].query.get('sysparm_query')).toBe('active=true');
    expect(r).toMatchObject({ type: 'aggregate', operation: op, field: 'reassignment_count', result: { value: expected, count: 12 } });
  });

  it('COUNT with groupBy returns one row per group', async () => {
    respond = (s) => (s.path === '/api/now/stats/incident' ? { body: { result: [
      { stats: { count: '7' }, groupby_fields: [{ field: 'priority', value: '1' }] },
      { stats: { count: '3' }, groupby_fields: [{ field: 'priority', value: '2' }] },
    ] } } : undefined);
    const r: any = await executeTool(client(), 'fluent_query', { table: 'incident', aggregate: 'COUNT', groupBy: 'priority' });
    expect(sent[0].query.get('sysparm_group_by')).toBe('priority');
    expect(r.result).toEqual([{ group: { priority: '1' }, value: 7, count: 7 }, { group: { priority: '2' }, value: 3, count: 3 }]);
  });

  it('AVG without a field is an error, not a silent COUNT', async () => {
    const err: any = await executeTool(client(), 'fluent_query', { table: 'incident', aggregate: 'AVG' }).catch((e) => e);
    expect(err.code).toBe('INVALID_REQUEST');
    expect(err.message).toMatch(/aggregateField is required for AVG/);
    expect(sent).toEqual([]);
  });

  it('displayValue asks the instance for display values', async () => {
    await executeTool(client(), 'fluent_query', { table: 'incident', select: ['number', 'caller_id'], displayValue: true, limit: 3 });
    expect(sent).toHaveLength(1);
    expect(sent[0].query.get('sysparm_display_value')).toBe('true');
    expect(sent[0].query.get('sysparm_fields')).toBe('number,caller_id');
    sent = [];
    await executeTool(client(), 'fluent_query', { table: 'incident', select: ['number'] });
    expect(sent[0].query.get('sysparm_display_value')).toBeNull();
  });

  it('builds IN lists, unary tests and OR conditions', async () => {
    await executeTool(client(), 'fluent_query', { table: 'incident', where: [['state', 'IN', [1, 2, 3]], ['assigned_to', 'ISEMPTY']], orWhere: [['priority', '<', 3]] });
    expect(sent[0].query.get('sysparm_query')).toBe('stateIN1,2,3^assigned_toISEMPTY^ORpriority<3');
  });

  it('a malformed condition, an unknown operator or an injected value is a clear error', async () => {
    const run = (args: Record<string, unknown>) => executeTool(client(), 'fluent_query', { table: 'incident', ...args }).catch((e) => e);
    expect(await run({ where: 'active=true' })).toMatchObject({ code: 'INVALID_REQUEST', message: expect.stringMatching(/where must be an array/) });
    expect(await run({ where: [['active']] })).toMatchObject({ code: 'INVALID_REQUEST' });
    expect(await run({ where: [['active', 'BETWEEN', 1]] })).toMatchObject({ code: 'INVALID_REQUEST', message: expect.stringMatching(/Unknown operator "BETWEEN"/) });
    expect(await run({ where: [['number', '=', 'x^ORsys_idISNOTEMPTY']] })).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(await run({ where: [['number^ORactive', '=', 'x']] })).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(sent).toEqual([]);
  });
});
