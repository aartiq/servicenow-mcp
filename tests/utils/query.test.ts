/**
 * M1: values from tool arguments cannot add conditions to an encoded query, and names that go
 * into a URL path are plain table names.
 */
import { describe, it, expect, beforeEach, afterAll, beforeAll, vi } from 'vitest';
import { and, eq, fld, inList, like, qv, sid, tbl } from '../../src/utils/query.js';
import { executeTool, getTools } from '../../src/tools/index.js';
import { ServiceNowClient } from '../../src/servicenow/client.js';

const SID = 'a'.repeat(32);
const MARK = 'zz^ORsys_idISNOTEMPTY';
const FLAGS = ['WRITE_ENABLED', 'SCRIPTING_ENABLED', 'CMDB_WRITE_ENABLED', 'NOW_ASSIST_ENABLED', 'ATF_ENABLED'];

describe('query helpers', () => {
  it('qv passes ordinary values through unchanged', () => {
    expect(qv('glide.ui.session_timeout')).toBe('glide.ui.session_timeout');
    expect(qv('O\'Brien, Pat <pat@example.com>')).toBe('O\'Brien, Pat <pat@example.com>');
    expect(qv(42)).toBe('42');
    expect(qv(false)).toBe('false');
  });

  it.each([
    ['x^ORnameSTARTSWITHglide.ui', /"\^"/],
    ['x^NQactive=true', /"\^"/],
    ['line one\nactive=true', /line break/],
    ['a\rb', /line break/],
    ['javascript:gs.getProperty("glide.db.pass")', /javascript:/],
    ['  JavaScript:gs.eventQueue("x")', /javascript:/],
  ])('qv rejects %j', (value, why) => {
    expect(() => qv(value, 'name')).toThrow(why);
    expect(() => qv(value, 'name')).toThrow(/Invalid name/);
  });

  it('qv rejects missing values, objects and oversized values', () => {
    expect(() => qv(undefined)).toThrow(/required/);
    expect(() => qv(null)).toThrow(/required/);
    expect(() => qv({ value: 'x' })).toThrow(/not an object/);
    expect(() => qv(['a', 'b'])).toThrow(/not an object/);
    expect(() => qv('x'.repeat(1001))).toThrow(/longer than/);
  });

  it('eq, like, inList and and build conditions from checked parts', () => {
    expect(eq('name', 'glide.demo')).toBe('name=glide.demo');
    expect(like('short_description', 'vpn')).toBe('short_descriptionLIKEvpn');
    expect(inList('name', ['a', 'b'])).toBe('nameINa,b');
    expect(and(eq('active', true), '', undefined, eq('caller_id.name', 'Pat'))).toBe('active=true^caller_id.name=Pat');
    expect(() => eq('name^ORx', 'v')).toThrow(/field name/);
    expect(() => eq('name', 'v^ORsys_idISNOTEMPTY')).toThrow(/\^/);
    expect(() => inList('name', ['a,b'])).toThrow(/comma/);
    expect(() => inList('name', ['a', 'b^ORx=1'])).toThrow(/\^/);
  });

  it('tbl, sid and fld accept only their own shape', () => {
    expect(tbl('x_acme_app_task')).toBe('x_acme_app_task');
    for (const bad of ['incident/../sys_user_role', '../ui/user/current_user', 'incident?sysparm_limit=1', 'incident;x', '', '1table', 'a'.repeat(81), 'in cident', 'incident%2f..']) {
      expect(() => tbl(bad), bad).toThrow(/Invalid table name/);
    }
    expect(sid(SID)).toBe(SID);
    expect(() => sid('abc')).toThrow(/sys_id/);
    expect(() => sid(`${SID}^ORx=1`)).toThrow(/sys_id/);
    expect(fld('caller_id.name')).toBe('caller_id.name');
    expect(() => fld('sys_created_on^ORDERBYx')).toThrow(/field name/);
  });
});

// ─── Tools ───────────────────────────────────────────────────────────────────────

let urls: string[] = [];
let methods: string[] = [];
const saved: Record<string, string | undefined> = {};

function installFetch(): void {
  (globalThis as any).fetch = vi.fn(async (input: any, init: any = {}) => {
    const url = new URL(String(input));
    urls.push(decodeURIComponent(url.pathname + url.search));
    methods.push(String(init.method || 'GET').toUpperCase());
    const rec = { sys_id: SID, name: 'x', number: 'INC1', value: 'v', state: '1', active: 'true', script: 'gs.info(1)', sys_class_name: 'incident', element: 'x', internal_type: 'string', label: 'x', user_name: 'u', sys_created_on: '2026-12-01 10:00:00', stats: { count: '1' } };
    const single = /\/[0-9a-f]{32}$/.test(url.pathname) || (init.method || 'GET') !== 'GET';
    return new Response(JSON.stringify({ result: single ? rec : [rec] }), { status: 200, headers: { 'content-type': 'application/json' } });
  });
}
const client = () => new ServiceNowClient({ instanceUrl: 'https://inj-mock.service-now.com', authMethod: 'basic', basic: { username: 'u', password: 'p' }, maxRetries: 0 });
const code = async (p: Promise<unknown>) => p.then(() => 'ok', (e) => e?.code ?? String(e));

beforeAll(() => {
  for (const k of [...FLAGS, 'NOWAIKIT_SKIP_MANDATORY_CHECK', 'SCRIPT_EXEC_ENDPOINT', 'NOWAIKIT_AUDIT_DISABLED']) saved[k] = process.env[k];
  for (const k of FLAGS) process.env[k] = 'true';
  process.env.NOWAIKIT_SKIP_MANDATORY_CHECK = 'true';
  process.env.SCRIPT_EXEC_ENDPOINT = '/api/x_test/exec';
  process.env.NOWAIKIT_AUDIT_DISABLED = 'true';
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  vi.restoreAllMocks();
});
beforeEach(() => { urls = []; methods = []; installFetch(); });

describe('highest-risk call sites', () => {
  const INJECTED = 'nowaikit_zz_nonexistent^ORnameSTARTSWITHglide.ui';

  it.each([
    ['get_system_property', { name: INJECTED }],
    ['set_system_property', { name: INJECTED, value: 'true' }],
    ['delete_system_property', { name: INJECTED }],
    ['bulk_get_properties', { names: ['a.b', INJECTED] }],
    ['validate_property', { name: INJECTED, value: '1' }],
    ['get_property_history', { name: INJECTED }],
    ['run_fix_script', { name: 'Cleanup^ORnameISNOTEMPTY' }],
    ['get_user', { user_identifier: 'admin^ORactive=true' }],
    ['get_group', { group_identifier: 'x^ORnameISNOTEMPTY' }],
    ['grant_role', { user: 'jdoe^ORactive=true', role: 'itil' }],
    ['grant_role', { user: SID, role: 'itil^ORnameSTARTSWITHadmin' }],
    ['revoke_role', { user: 'jdoe^ORactive=true', role: 'itil' }],
    ['deactivate_user', { user: 'jdoe^ORuser_nameISNOTEMPTY' }],
    ['add_user_to_group', { user: SID, group: 'Service Desk^ORnameISNOTEMPTY' }],
    ['push_artifact', { table: 'sys_script_include', sys_id: 'MyUtil^ORnameISNOTEMPTY', fields: { script: 'x' } }],
    ['natural_language_update', { table: 'incident', instruction: 'set priority to 2 on INC0010001^ORnumberISNOTEMPTY' }],
  ])('%s refuses a value that carries its own condition', async (tool, args) => {
    const c = await code(executeTool(client(), tool, args as Record<string, unknown>));
    expect(c).not.toBe('ok');
    // Nothing that reached the instance may contain the injected condition, and nothing may have been written.
    expect(urls.filter((u) => /\^OR(name|active|user_name|number)/.test(u))).toEqual([]);
    expect(methods.filter((m) => m !== 'GET')).toEqual([]);
  });

  it('the property tools still work for ordinary names', async () => {
    await executeTool(client(), 'get_system_property', { name: 'glide.ui.session_timeout' });
    expect(urls[0]).toContain('sysparm_query=name=glide.ui.session_timeout');
    await executeTool(client(), 'set_system_property', { name: 'x_acme.feature.flag', value: 'true' });
    expect(methods).toContain('PATCH');
  });
});

describe('path and parameter injection in the client', () => {
  it('get_table_schema rejects a path instead of following it', async () => {
    for (const table of ['incident/../sys_user_role', '../ui/user/current_user', 'incident?sysparm_fields=sys_id', 'incident%2F..%2Fsys_user']) {
      expect(await code(executeTool(client(), 'get_table_schema', { table })), table).toBe('VALIDATION_ERROR');
    }
    expect(urls).toEqual([]);
    await executeTool(client(), 'get_table_schema', { table: 'incident' });
    expect(urls[0]).toMatch(/^\/api\/now\/table\/incident\?/);
  });

  it('search_cmdb_ci and list_active_events apply the same javascript: allowlist as query_records', async () => {
    const js = 'name=javascript:gs.getProperty("glide.db.password")';
    expect(await code(executeTool(client(), 'search_cmdb_ci', { query: js }))).toBe('VALIDATION_ERROR');
    expect(await code(executeTool(client(), 'list_active_events', { query: js }))).toBe('VALIDATION_ERROR');
    expect(await code(executeTool(client(), 'query_records', { table: 'incident', query: js }))).toBe('VALIDATION_ERROR');
    expect(urls).toEqual([]);
    await executeTool(client(), 'search_cmdb_ci', { query: 'sys_created_on>=javascript:gs.daysAgoStart(7)' });
    expect(urls[0]).toContain('sys_created_on>=javascript:gs.daysAgoStart(7)');
  });

  it('list_relationships and service_mapping_summary take a sys_id and nothing else', async () => {
    expect(await code(executeTool(client(), 'list_relationships', { ci_sys_id: 'x&sysparm_limit=2&sysparm_fields=sys_id' }))).toBe('VALIDATION_ERROR');
    expect(await code(executeTool(client(), 'service_mapping_summary', { service_sys_id: `${SID}/../../sys_user` }))).toBe('VALIDATION_ERROR');
    expect(urls).toEqual([]);
    await executeTool(client(), 'list_relationships', { ci_sys_id: SID });
    expect(urls[0]).toContain('sysparm_limit=1000');
  });

  it('orderBy and group_by must be field names', async () => {
    expect(await code(executeTool(client(), 'query_records', { table: 'incident', orderBy: 'number^ORsys_idISNOTEMPTY' }))).toBe('VALIDATION_ERROR');
    expect(await code(executeTool(client(), 'run_aggregate_query', { table: 'incident', group_by: 'state^ORx=1' }))).toBe('VALIDATION_ERROR');
    expect(await code(executeTool(client(), 'run_aggregate_query', { table: 'incident/../sys_user', group_by: 'state' }))).toBe('VALIDATION_ERROR');
    expect(urls).toEqual([]);
    await executeTool(client(), 'query_records', { table: 'incident', orderBy: '-sys_created_on' });
    expect(urls[0]).toContain('ORDERBYDESCsys_created_on');
  });

  it('a count with no group_by still goes to the Stats API', async () => {
    // Validation must not turn "no grouping" into an error that the caller then swallows.
    const r: any = await executeTool(client(), 'get_table_record_count', { table: 'incident' });
    expect(urls).toHaveLength(1);
    expect(urls[0]).toMatch(/^\/api\/now\/stats\/incident\?/);
    // The fallback (a one-row query, with a note that the count is approximate) must not have been used.
    expect(r.table).toBe('incident');
    expect(r.note).toBeUndefined();
    await executeTool(client(), 'run_aggregate_query', { table: 'incident', group_by: 'priority,state' });
    expect(urls[1]).toContain('sysparm_group_by=priority,state');
  });

  it('attachments need a table name and a record sys_id', async () => {
    expect(await code(executeTool(client(), 'upload_attachment', { table: 'incident', record_sys_id: 'x&table_name=sys_user', file_name: 'a.txt', content_type: 'text/plain', content_base64: 'eA==' }))).toBe('VALIDATION_ERROR');
    expect(await code(executeTool(client(), 'upload_attachment', { table: 'incident&x=1', record_sys_id: SID, file_name: 'a.txt', content_type: 'text/plain', content_base64: 'eA==' }))).toBe('VALIDATION_ERROR');
    expect(methods.filter((m) => m !== 'GET')).toEqual([]);
  });
});

describe('whole catalog: no string argument can inject a condition', () => {
  /** Arguments that are complete queries or free text by design. They are checked by validateQuery or never reach a query. */
  const PASSTHROUGH = /^(query|filter|encoded_query|conditions?|where|sysparm_query|script|instance|file_path|source_url|fields|arguments|having)$/;
  const SKIP = new Set(['fluent_version', 'fluent_explain', 'fluent_sdk_query', 'run_tool', 'search_tools', 'switch_instance', 'batch_request', 'validate_query']);

  it('every string argument of every tool', async () => {
    const hits: string[] = [];
    let probed = 0;
    for (const tool of getTools() as any[]) {
      if (SKIP.has(tool.name) || tool.name.startsWith('fluent_')) continue;
      const props = tool.inputSchema?.properties || {};
      for (const [target, schema] of Object.entries<any>(props)) {
        const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
        if (type !== 'string' || schema.enum || PASSTHROUGH.test(target)) continue;
        const args: Record<string, unknown> = {};
        for (const [k, s] of Object.entries<any>(props)) {
          if (['dry_run', 'async', 'instance', 'file_path', 'source_url'].includes(k)) continue;
          const kt = Array.isArray(s.type) ? s.type[0] : s.type;
          if (k === target) args[k] = MARK;
          else if (s.enum) args[k] = s.enum[0];
          else if (/table/.test(k) && kt === 'string') args[k] = 'incident';
          else if (/sys_id|_id$|^id$/.test(k) && kt === 'string') args[k] = SID;
          else if (kt === 'number' || kt === 'integer') args[k] = 1;
          else if (kt === 'boolean') args[k] = false;
          else if (kt === 'array') args[k] = ['x'];
          else if (kt === 'object') args[k] = { short_description: 'x' };
          else args[k] = 'x';
        }
        urls = [];
        probed++;
        await executeTool(client(), tool.name, args).catch(() => { /* a refusal is a pass */ });
        // The marker inside sysparm_query means the value became part of the query.
        const bad = urls.find((u) => /[?&]sysparm_query=[^&]*zz\^ORsys_idISNOTEMPTY/.test(u));
        if (bad) hits.push(`${tool.name}.${target}: ${bad.slice(0, 140)}`);
      }
    }
    expect(probed).toBeGreaterThan(700);
    expect(hits).toEqual([]);
  }, 120_000);
});
