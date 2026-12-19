/**
 * The central tool gate (src/tools/gate.ts + src/utils/write-gate.ts).
 *
 * Every test drives executeTool() against a mocked fetch and asserts on what would have left the
 * process. Two configured instances stand in for the real hazard: "dev" allows writes, "prod" is
 * read-only, and nothing a caller does may send a write to prod.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { instanceManager } from '../../src/servicenow/instances.js';
import { executeTool, getCatalogTool, destructiveConfirmation, isDestructiveTool, selectedInstance } from '../../src/tools/index.js';
import { ServiceNowClient } from '../../src/servicenow/client.js';
import { appendAudit } from '../../src/utils/audit.js';

const SID = 'a'.repeat(32);
const FLAGS = ['WRITE_ENABLED', 'SCRIPTING_ENABLED', 'CMDB_WRITE_ENABLED', 'NOW_ASSIST_ENABLED', 'ATF_ENABLED'];
const GUARDS = ['NOWAIKIT_TABLE_DENYLIST', 'NOWAIKIT_FIELD_DENYLIST', 'NOWAIKIT_WRITE_SCOPE_PREFIX'];

interface Sent { method: string; host: string; path: string; body?: string }
let sent: Sent[] = [];
const writes = () => sent.filter((s) => s.method !== 'GET');
const writesTo = (host: string) => writes().filter((s) => s.host === host);

function installFetch(): void {
  (globalThis as any).fetch = vi.fn(async (input: any, init: any = {}) => {
    const url = new URL(String(input));
    const method = String(init.method || 'GET').toUpperCase();
    sent.push({ method, host: url.host, path: url.pathname, body: typeof init.body === 'string' ? init.body : undefined });
    const rec = { sys_id: SID, name: 'x', value: 'v', number: 'INC0010001' };
    const single = /\/[0-9a-f]{32}$/.test(url.pathname) || method !== 'GET';
    return new Response(JSON.stringify({ result: single ? rec : [rec] }), { status: 200, headers: { 'content-type': 'application/json' } });
  });
}

let dir: string;
let auditFile: string;
const saved: Record<string, string | undefined> = {};
const readAudit = () => (existsSync(auditFile) ? readFileSync(auditFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

function configure(instances: Record<string, unknown>, defaultInstance = 'dev'): void {
  const file = join(dir, 'instances.json');
  writeFileSync(file, JSON.stringify({ default_instance: defaultInstance, instances }));
  process.env.SN_INSTANCES_CONFIG = file;
  instanceManager.reload();
}

const TWO = {
  dev: { instance_url: 'https://dev-mock.service-now.com', username: 'u', password: 'p', write_enabled: true, scripting_enabled: true, cmdb_write_enabled: true },
  prod: { instance_url: 'https://prod-mock.service-now.com', username: 'u', password: 'p', write_enabled: false, scripting_enabled: false },
  UAT: { instance_url: 'https://uat-mock.service-now.com', username: 'u', password: 'p' },
};

beforeAll(() => {
  for (const k of [...FLAGS, ...GUARDS, 'SN_INSTANCES_CONFIG', 'NOWAIKIT_AUDIT_LOG', 'NOWAIKIT_SKIP_MANDATORY_CHECK', 'NOWAIKIT_AUDIT_MAX_MB', 'NOWAIKIT_AUDIT_KEEP']) saved[k] = process.env[k];
  dir = mkdtempSync(join(tmpdir(), 'nwk-gate-'));
  auditFile = join(dir, 'audit', 'audit.jsonl');
  process.env.NOWAIKIT_AUDIT_LOG = auditFile;
  process.env.NOWAIKIT_SKIP_MANDATORY_CHECK = 'true';
});

beforeEach(() => {
  for (const k of [...FLAGS, ...GUARDS]) delete process.env[k];
  sent = [];
  installFetch();
  rmSync(join(dir, 'audit'), { recursive: true, force: true });
  configure(TWO);
});

afterAll(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  instanceManager.reload();
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** A client that belongs to no configured instance: governed by the environment flags only. */
const bare = () => new ServiceNowClient({ instanceUrl: 'https://bare-mock.service-now.com', authMethod: 'basic', basic: { username: 'u', password: 'p' }, maxRetries: 0 });
const code = async (p: Promise<unknown>) => p.then(() => 'ok', (e) => e?.code ?? String(e));

// ─── C1: flags are resolved for the instance a call targets ────────────────────

describe('C1: per-instance permission flags', () => {
  it('refuses a write to the read-only instance reached through the instance argument, and allows it on dev', async () => {
    const err: any = await executeTool(instanceManager.getClient('prod'), 'update_record', { table: 'incident', sys_id: SID, fields: { short_description: 'x' }, instance: 'prod' }).catch((e) => e);
    expect(err.code).toBe('WRITE_NOT_ENABLED');
    expect(err.message).toMatch(/instance "prod"/);
    expect(err.message).toMatch(/"writeEnabled": true/);
    expect(writesTo('prod-mock.service-now.com')).toHaveLength(0);

    await executeTool(instanceManager.getClient('dev'), 'update_record', { table: 'incident', sys_id: SID, fields: { short_description: 'x' } });
    expect(writesTo('dev-mock.service-now.com').map((w) => w.method)).toEqual(['PATCH']);
  });

  it('refuses writes and scripts after switch_instance to the read-only instance', async () => {
    const switched = await executeTool(instanceManager.getClient(), 'switch_instance', { name: 'prod' });
    expect(switched.active_instance).toBe('prod');
    expect(switched.permissions).toMatchObject({ write: false, scripting: false });

    expect(await code(executeTool(instanceManager.getClient(), 'delete_record', { table: 'incident', sys_id: SID }))).toBe('WRITE_NOT_ENABLED');
    expect(await code(executeTool(instanceManager.getClient(), 'create_scheduled_job', { name: 'j', script: 'gs.info(1)', run_type: 'daily' }))).toBe('WRITE_NOT_ENABLED');
    expect(await code(executeTool(instanceManager.getClient(), 'execute_script', { script: 'gs.info(1)' }))).toBe('WRITE_NOT_ENABLED');
    expect(writes()).toHaveLength(0);

    // Switching back restores what dev allows: the flags follow the instance, not the session.
    await executeTool(instanceManager.getClient(), 'switch_instance', { name: 'dev' });
    await executeTool(instanceManager.getClient(), 'delete_record', { table: 'incident', sys_id: SID });
    expect(writesTo('dev-mock.service-now.com').map((w) => w.method)).toEqual(['DELETE']);
  });

  it('WRITE_ENABLED=true in the environment does not widen an instance that stores writeEnabled false', async () => {
    process.env.WRITE_ENABLED = 'true';
    process.env.SCRIPTING_ENABLED = 'true';
    expect(await code(executeTool(instanceManager.getClient('prod'), 'create_record', { table: 'incident', fields: { short_description: 'x' } }))).toBe('WRITE_NOT_ENABLED');
    expect(writes()).toHaveLength(0);
  });

  it('WRITE_ENABLED=false in the environment is a ceiling over every instance', async () => {
    process.env.WRITE_ENABLED = 'false';
    const err: any = await executeTool(instanceManager.getClient('dev'), 'create_record', { table: 'incident', fields: { short_description: 'x' } }).catch((e) => e);
    expect(err.code).toBe('WRITE_NOT_ENABLED');
    expect(err.message).toMatch(/Set WRITE_ENABLED=true/);
    expect(writes()).toHaveLength(0);
  });

  it('an instance with no stored flags follows the environment, as before', async () => {
    expect(await code(executeTool(instanceManager.getClient('UAT'), 'create_record', { table: 'incident', fields: { short_description: 'x' } }))).toBe('WRITE_NOT_ENABLED');
    process.env.WRITE_ENABLED = 'true';
    await executeTool(instanceManager.getClient('UAT'), 'create_record', { table: 'incident', fields: { short_description: 'x' } });
    expect(writesTo('uat-mock.service-now.com')).toHaveLength(1);
  });

  it('run_tool honours an instance inside the inner arguments and gates on that instance', async () => {
    const call = { name: 'delete_record', arguments: { table: 'incident', sys_id: SID, instance: 'prod' } };
    expect(selectedInstance('run_tool', call)).toBe('prod');
    // The outer client is dev (the current instance), exactly as server.ts would resolve it without the fix.
    expect(await code(executeTool(instanceManager.getClient('dev'), 'run_tool', call))).toBe('WRITE_NOT_ENABLED');
    expect(writes()).toHaveLength(0);
    const entry = readAudit().at(-1);
    expect(entry).toMatchObject({ instance: 'prod', instance_host: 'prod-mock.service-now.com', tool: 'delete_record', via: 'run_tool', result: 'refused' });
  });

  it('the environment flags speak for the instance SERVICENOW_INSTANCE_URL names, and only for that one', async () => {
    const savedUrl = process.env.SERVICENOW_INSTANCE_URL;
    try {
      // A client config written for prod, with writes switched on by hand: that is an explicit choice for prod.
      process.env.SERVICENOW_INSTANCE_URL = 'https://prod-mock.service-now.com/';
      process.env.WRITE_ENABLED = 'true';
      await executeTool(instanceManager.getClient('prod'), 'update_record', { table: 'incident', sys_id: SID, fields: { state: '2' } });
      expect(writesTo('prod-mock.service-now.com')).toHaveLength(1);

      // The same environment, written for dev, says nothing about prod: prod keeps its own setting.
      sent = [];
      process.env.SERVICENOW_INSTANCE_URL = 'https://dev-mock.service-now.com';
      expect(await code(executeTool(instanceManager.getClient('prod'), 'update_record', { table: 'incident', sys_id: SID, fields: { state: '2' } }))).toBe('WRITE_NOT_ENABLED');
      expect(writes()).toHaveLength(0);

      // A flag the environment does not set at all leaves the stored one in charge, also for that instance.
      delete process.env.WRITE_ENABLED;
      process.env.SERVICENOW_INSTANCE_URL = 'https://prod-mock.service-now.com';
      expect(await code(executeTool(instanceManager.getClient('prod'), 'update_record', { table: 'incident', sys_id: SID, fields: { state: '2' } }))).toBe('WRITE_NOT_ENABLED');
    } finally {
      if (savedUrl === undefined) delete process.env.SERVICENOW_INSTANCE_URL; else process.env.SERVICENOW_INSTANCE_URL = savedUrl;
    }
  });

  it('a setup-format store named by SN_INSTANCES_CONFIG is loaded like the setup store, flags included', async () => {
    // This is what the web dashboard does: it points SN_INSTANCES_CONFIG at ~/.config/nowaikit/instances.json.
    const file = join(dir, 'wizard.json');
    writeFileSync(file, JSON.stringify({
      version: 1,
      defaultInstance: 'Sandbox',
      instances: {
        Sandbox: { name: 'Sandbox', instanceUrl: 'https://sandbox-mock.service-now.com', authMethod: 'basic', username: 'u', password: 'p', writeEnabled: true, scriptingEnabled: false, environment: 'pdi' },
        Live: { name: 'Live', instanceUrl: 'https://live-mock.service-now.com', authMethod: 'basic', username: 'u', password: 'p', writeEnabled: false },
      },
    }));
    process.env.SN_INSTANCES_CONFIG = file;
    instanceManager.reload();
    expect(instanceManager.listNames()).toEqual(['Sandbox', 'Live']);
    expect(instanceManager.getCurrentName()).toBe('Sandbox');
    expect(instanceManager.info('live')).toMatchObject({ name: 'Live', host: 'live-mock.service-now.com', flags: { write: false } });
    expect(instanceManager.info()).toMatchObject({ flags: { write: true, scripting: false }, environment: 'pdi' });

    await executeTool(instanceManager.getClient(), 'create_record', { table: 'incident', fields: { short_description: 'x' } });
    expect(writesTo('sandbox-mock.service-now.com')).toHaveLength(1);
    expect(await code(executeTool(instanceManager.getClient(), 'execute_script', { script: 'gs.info(1)' }))).toBe('SCRIPTING_NOT_ENABLED');
    const err: any = await executeTool(instanceManager.getClient('Live'), 'create_record', { table: 'incident', fields: { short_description: 'x' } }).catch((e) => e);
    expect(err.code).toBe('WRITE_NOT_ENABLED');
    expect(err.message).toMatch(/Instance "Live" has "writeEnabled": false/);
    expect(writesTo('live-mock.service-now.com')).toHaveLength(0);
  });

  it('instance names are matched case-insensitively', () => {
    expect(instanceManager.getClient('uat').instanceUrl).toBe('https://uat-mock.service-now.com');
    instanceManager.switch('Uat');
    expect(instanceManager.getCurrentName()).toBe('UAT');
  });

  it('an unreadable SN_INSTANCES_CONFIG fails every call instead of falling through to another source', () => {
    const file = join(dir, 'broken.json');
    writeFileSync(file, '{ not json');
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    process.env.SN_INSTANCES_CONFIG = file;
    instanceManager.reload();
    expect(() => instanceManager.getClient()).toThrow(/SN_INSTANCES_CONFIG points at .* could not be used/);
    expect(String(err.mock.calls[0]?.[0])).toMatch(/could not be used/);
    err.mockRestore();
  });

  it('rejects an http:// instance URL unless NOWAIKIT_ALLOW_INSECURE_HTTP=true', () => {
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    configure({ plain: { instance_url: 'http://plain-mock.service-now.com', username: 'u', password: 'p' } }, 'plain');
    expect(instanceManager.listNames()).toEqual([]);
    expect(String(err.mock.calls.map((c) => c[0]).join(''))).toMatch(/only connects over https/);
    process.env.NOWAIKIT_ALLOW_INSECURE_HTTP = 'true';
    try {
      configure({ plain: { instance_url: 'http://plain-mock.service-now.com', username: 'u', password: 'p' } }, 'plain');
      expect(instanceManager.listNames()).toEqual(['plain']);
    } finally {
      delete process.env.NOWAIKIT_ALLOW_INSECURE_HTTP;
      err.mockRestore();
    }
  });
});

// ─── C2: scripting and CMDB tiers ───────────────────────────────────────────────

describe('C2: scripting and CMDB tiers are enforced for every path', () => {
  beforeEach(() => { process.env.WRITE_ENABLED = 'true'; });

  const scriptingCalls: Array<[string, Record<string, unknown>]> = [
    ['execute_script', { script: 'gs.info(1)' }],
    ['create_scheduled_job', { name: 'j', script: 'gs.info(1)', run_type: 'daily' }],
    ['update_portal_widget', { sys_id: SID, fields: { script: '(function(){})()' } }],
    ['push_artifact', { table: 'sys_script_include', sys_id: SID, fields: { script: 'var x = 1;' } }],
    ['create_record', { table: 'sys_script_include', fields: { name: 'X', script: 'var X = 1;' } }],
    ['update_record', { table: 'sys_script', sys_id: SID, fields: { active: 'false' } }],
    ['delete_record', { table: 'sys_security_acl', sys_id: SID }],
    ['update_record', { table: 'sysevent_email_action', sys_id: SID, fields: { advanced_condition: 'answer = true;' } }],
    ['update_scheduled_job', { sys_id: SID, fields: { script: 'gs.info(2)' } }],
    ['bulk_create_records', { table: 'sysauto_script', records: [{ name: 'j', script: 'x' }] }],
  ];
  for (const [tool, args] of scriptingCalls) {
    it(`${tool} ${String(args.table ?? '')} needs SCRIPTING_ENABLED, and says so`.replace('  ', ' '), async () => {
      const err: any = await executeTool(bare(), tool, args).catch((e) => e);
      expect(err?.code).toBe('SCRIPTING_NOT_ENABLED');
      expect(err.message).toMatch(/Set SCRIPTING_ENABLED=true to enable\./);
      expect(writes()).toHaveLength(0);
    });
  }

  const cmdbCalls: Array<[string, Record<string, unknown>]> = [
    ['create_record', { table: 'cmdb_ci_server', fields: { name: 'srv1' } }],
    ['update_record', { table: 'cmdb_ci', sys_id: SID, fields: { name: 'srv1' } }],
    ['create_ci_relationship', { parent: SID, child: SID, type: SID }],
    ['create_business_service', { name: 'Payments' }],
    ['import_cmdb_data', { table: 'cmdb_ci_server', data: [{ name: 'srv1' }] }],
  ];
  for (const [tool, args] of cmdbCalls) {
    it(`${tool} ${String(args.table ?? '')} needs CMDB_WRITE_ENABLED, and says so`.replace('  ', ' '), async () => {
      const err: any = await executeTool(bare(), tool, args).catch((e) => e);
      expect(err?.code).toBe('CMDB_WRITE_NOT_ENABLED');
      expect(err.message).toMatch(/Set CMDB_WRITE_ENABLED=true to enable\./);
      expect(writes()).toHaveLength(0);
    });
  }

  it('names both flags when neither is set', async () => {
    delete process.env.WRITE_ENABLED;
    const err: any = await executeTool(bare(), 'execute_script', { script: 'gs.info(1)' }).catch((e) => e);
    expect(err.code).toBe('WRITE_NOT_ENABLED');
    expect(err.message).toMatch(/Set WRITE_ENABLED=true and SCRIPTING_ENABLED=true to enable\./);
  });

  it('ordinary writes still need only WRITE_ENABLED=true', async () => {
    await executeTool(bare(), 'create_record', { table: 'incident', fields: { short_description: 'x' } });
    await executeTool(bare(), 'update_user', { sys_id: SID, fields: { title: 'Engineer' } });
    await executeTool(bare(), 'set_system_property', { name: 'x.demo.flag', value: 'true' });
    await executeTool(bare(), 'import_cmdb_data', { table: 'u_staging_assets', data: [{ name: 'a' }] });
    expect(writes().map((w) => `${w.method} ${w.path.split('/')[4]}`)).toEqual(['POST incident', 'PATCH sys_user', 'PATCH sys_properties', 'POST u_staging_assets']);
  });

  it('with the tier on, the same calls go through', async () => {
    process.env.SCRIPTING_ENABLED = 'true';
    process.env.CMDB_WRITE_ENABLED = 'true';
    await executeTool(bare(), 'create_record', { table: 'sys_script_include', fields: { name: 'X', script: 'var X = 1;' } });
    await executeTool(bare(), 'create_record', { table: 'cmdb_ci_server', fields: { name: 'srv1' } });
    await executeTool(bare(), 'create_scheduled_job', { name: 'j', script: 'gs.info(1)', run_type: 'daily' });
    expect(writes().map((w) => w.path.split('/')[4])).toEqual(['sys_script_include', 'cmdb_ci_server', 'sysauto_script']);
  });
});

// ─── H1: guardrails on every write path ──────────────────────────────────────────

describe('H1: table and field guardrails cover every write tool', () => {
  beforeEach(() => {
    process.env.WRITE_ENABLED = 'true';
    process.env.NOWAIKIT_TABLE_DENYLIST = 'sys_user,sys_properties';
  });

  const blocked: Array<[string, Record<string, unknown>]> = [
    ['update_record', { table: 'sys_user', sys_id: SID, fields: { title: 'x' } }],
    ['update_user', { sys_id: SID, fields: { title: 'x' } }],
    ['create_user', { user_name: 'jdoe', first_name: 'J', last_name: 'Doe', email: 'j@example.com' }],
    ['deactivate_user', { user: SID }],
    ['import_cmdb_data', { table: 'sys_user', data: [{ user_name: 'x' }] }],
    ['set_system_property', { name: 'glide.demo', value: '1' }],
    ['delete_system_property', { name: 'glide.demo' }],
    ['batch_request', { operations: [{ id: '1', method: 'PATCH', url: `/api/now/table/sys_user/${SID}`, body: { title: 'x' } }] }],
    ['bulk_create_records', { table: 'sys_user', records: [{ user_name: 'x' }] }],
  ];
  for (const [tool, args] of blocked) {
    it(`${tool} cannot write a denylisted table`, async () => {
      const result: any = await executeTool(bare(), tool, args).catch((e) => e);
      // import_cmdb_data reports per-row failures instead of throwing: either way nothing may be sent.
      if (result instanceof Error) expect((result as any).code).toBe('WRITE_GUARDRAIL');
      else expect(JSON.stringify(result)).toMatch(/NOWAIKIT_TABLE_DENYLIST/);
      expect(writes()).toHaveLength(0);
    });
  }

  it('the built-in password field denylist applies to domain tools and batches too', async () => {
    delete process.env.NOWAIKIT_TABLE_DENYLIST;
    expect(await code(executeTool(bare(), 'update_user', { sys_id: SID, fields: { user_password: 'hunter2' } }))).toBe('WRITE_GUARDRAIL');
    expect(await code(executeTool(bare(), 'batch_request', { operations: [{ id: '1', method: 'PATCH', url: `/api/now/table/sys_user/${SID}`, body: { user_password: 'hunter2' } }] }))).toBe('WRITE_GUARDRAIL');
    expect(writes()).toHaveLength(0);
  });

  it('NOWAIKIT_WRITE_SCOPE_PREFIX confines domain tools, not only the generic ones', async () => {
    delete process.env.NOWAIKIT_TABLE_DENYLIST;
    process.env.NOWAIKIT_WRITE_SCOPE_PREFIX = 'x_';
    expect(await code(executeTool(bare(), 'create_incident', { short_description: 'x', caller_id: SID }))).toBe('WRITE_GUARDRAIL');
    expect(await code(executeTool(bare(), 'upload_attachment', { table: 'incident', record_sys_id: SID, file_name: 'a.txt', content_type: 'text/plain', content_base64: 'eA==' }))).toBe('WRITE_GUARDRAIL');
    expect(writes()).toHaveLength(0);
    await executeTool(bare(), 'create_record', { table: 'x_acme_app_task', fields: { short_description: 'x' } });
    expect(writes()).toHaveLength(1);
  });

  it('a custom field denylist reaches a domain tool', async () => {
    delete process.env.NOWAIKIT_TABLE_DENYLIST;
    process.env.NOWAIKIT_FIELD_DENYLIST = 'incident.assigned_to';
    expect(await code(executeTool(bare(), 'update_incident', { sys_id: SID, fields: { assigned_to: SID } }))).toBe('WRITE_GUARDRAIL');
    expect(writes()).toHaveLength(0);
  });
});

// ─── H4: audit entry for every write tool ────────────────────────────────────────

describe('H4: every write tool leaves an audit entry naming the instance it hit', () => {
  it('logs domain write tools, with tool, table, record id and outcome', async () => {
    const dev = instanceManager.getClient('dev');
    await executeTool(dev, 'update_user', { sys_id: SID, fields: { title: 'Engineer' } });
    await executeTool(dev, 'set_system_property', { name: 'x.demo.flag', value: 'true' });
    await executeTool(dev, 'create_scheduled_job', { name: 'j', script: 'gs.info(1)', run_type: 'daily' });
    await executeTool(dev, 'batch_request', { operations: [{ id: '1', method: 'DELETE', url: `/api/now/table/incident/${SID}` }] });
    await executeTool(dev, 'query_records', { table: 'incident' }); // reads are not logged

    const log = readAudit();
    expect(log.map((e) => e.tool)).toEqual(['update_user', 'set_system_property', 'create_scheduled_job', 'batch_request']);
    for (const e of log) expect(e).toMatchObject({ instance: 'dev', instance_host: 'dev-mock.service-now.com', result: 'ok' });
    expect(log[0]).toMatchObject({ action: 'update', table: 'sys_user', sys_id: SID, field_names: ['title'] });
    expect(log[2]).toMatchObject({ action: 'create', table: 'sysauto_script', sys_id: SID });
    expect(log[3].writes[0]).toMatchObject({ method: 'DELETE', table: 'incident', sys_id: SID, status: 200 });
    // Values never reach the log.
    expect(JSON.stringify(log)).not.toContain('Engineer');
    expect(JSON.stringify(log)).not.toContain('gs.info');
  });

  it('does not log reads, including a search that happens to be a POST', async () => {
    process.env.NOW_ASSIST_ENABLED = 'true';
    await executeTool(instanceManager.getClient('dev'), 'ai_search', { query: 'vpn' }).catch(() => undefined);
    await executeTool(instanceManager.getClient('dev'), 'get_incident', { number_or_sysid: SID }).catch(() => undefined);
    expect(sent.some((s) => s.method === 'POST' && s.path === '/api/now/aisa/search')).toBe(true);
    expect(readAudit()).toEqual([]);
  });

  it('names the instance a call targeted through the instance argument, not the current one', async () => {
    expect(instanceManager.getCurrentName()).toBe('dev');
    configure({ ...TWO, prod: { ...TWO.prod, write_enabled: true } });
    await executeTool(instanceManager.getClient('prod'), 'update_record', { table: 'incident', sys_id: SID, fields: { state: '2' }, instance: 'prod' });
    expect(readAudit().at(-1)).toMatchObject({ instance: 'prod', instance_host: 'prod-mock.service-now.com', tool: 'update_record', table: 'incident', sys_id: SID, result: 'ok' });
  });

  it('logs refusals and failures with their code', async () => {
    await code(executeTool(instanceManager.getClient('prod'), 'update_user', { sys_id: SID, fields: { title: 'x' } }));
    expect(readAudit().at(-1)).toMatchObject({ instance: 'prod', tool: 'update_user', result: 'refused', error_code: 'WRITE_NOT_ENABLED' });

    (globalThis as any).fetch = vi.fn(async () => new Response(JSON.stringify({ error: { message: 'boom' } }), { status: 500 }));
    await code(executeTool(instanceManager.getClient('dev'), 'update_user', { sys_id: SID, fields: { title: 'x' } }));
    const failed = readAudit().at(-1);
    expect(failed).toMatchObject({ instance: 'dev', tool: 'update_user', result: 'error' });
    expect(failed.writes[0]).toMatchObject({ method: 'PATCH', table: 'sys_user', status: 500 });
  });

  it('creates the log owner-only and tightens an existing world-readable file', async () => {
    if (process.platform === 'win32') return;
    await executeTool(instanceManager.getClient('dev'), 'update_user', { sys_id: SID, fields: { title: 'x' } });
    expect(statSync(auditFile).mode & 0o777).toBe(0o600);
    rmSync(auditFile);
    writeFileSync(auditFile, '', { mode: 0o644 });
    await executeTool(instanceManager.getClient('dev'), 'update_user', { sys_id: SID, fields: { title: 'x' } });
    expect(statSync(auditFile).mode & 0o777).toBe(0o600);
  });

  it('rotates by size and keeps a bounded number of files', async () => {
    process.env.NOWAIKIT_AUDIT_MAX_MB = '0.0005'; // about 500 bytes
    process.env.NOWAIKIT_AUDIT_KEEP = '2';
    try {
      for (let i = 0; i < 12; i++) await appendAudit({ instance: 'dev', tool: 'update_record', action: 'update', table: 'incident', sys_id: SID, result: 'ok', error: 'x'.repeat(200) });
      expect(existsSync(`${auditFile}.1`)).toBe(true);
      expect(existsSync(`${auditFile}.2`)).toBe(true);
      expect(existsSync(`${auditFile}.3`)).toBe(false);
      expect(statSync(auditFile).size).toBeLessThan(1200);
      if (process.platform !== 'win32') expect(statSync(`${auditFile}.1`).mode & 0o777).toBe(0o600);
    } finally {
      delete process.env.NOWAIKIT_AUDIT_MAX_MB;
      delete process.env.NOWAIKIT_AUDIT_KEEP;
    }
  });
});

// ─── H5: batch_request ───────────────────────────────────────────────────────────

describe('H5: batch_request is annotated destructive and its inner calls pass the gate', () => {
  it('is no longer annotated read-only', () => {
    expect(getCatalogTool('batch_request')!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(isDestructiveTool('batch_request')).toBe(true);
  });

  it('a batch of GETs is still a read and needs no flag', async () => {
    await executeTool(bare(), 'batch_request', { operations: [{ id: '1', method: 'get', url: '/api/now/table/incident?sysparm_limit=1' }] });
    expect(sent.map((s) => s.path)).toEqual(['/api/now/v1/batch']);
    expect(readAudit()).toHaveLength(0);
  });

  it('a write in a batch needs WRITE_ENABLED', async () => {
    expect(await code(executeTool(bare(), 'batch_request', { operations: [{ id: '1', method: 'POST', url: '/api/now/table/incident', body: { short_description: 'x' } }] }))).toBe('WRITE_NOT_ENABLED');
    expect(sent).toHaveLength(0);
  });

  it('each sub-request is tiered by its table', async () => {
    process.env.WRITE_ENABLED = 'true';
    const op = (method: string, url: string, body?: unknown) => ({ operations: [{ id: 'r', method: 'GET', url: '/api/now/table/incident' }, { id: 'w', method, url, body }] });
    expect(await code(executeTool(bare(), 'batch_request', op('POST', '/api/now/table/sys_script_include', { name: 'X', script: 'x' })))).toBe('SCRIPTING_NOT_ENABLED');
    expect(await code(executeTool(bare(), 'batch_request', op('PUT', `/api/now/v2/table/sys_script/${SID}`, { active: 'true' })))).toBe('SCRIPTING_NOT_ENABLED');
    expect(await code(executeTool(bare(), 'batch_request', op('DELETE', `https://anything.example.com/api/now/table/cmdb_ci_server/${SID}`)))).toBe('CMDB_WRITE_NOT_ENABLED');
    expect(await code(executeTool(bare(), 'batch_request', op('POST', '/api/now/identifyreconcile', { items: [{ className: 'cmdb_ci_server', values: { name: 'x' } }] })))).toBe('CMDB_WRITE_NOT_ENABLED');
    expect(await code(executeTool(bare(), 'batch_request', op('POST', '/api/now/table/incident', { short_description: 'x', script: 'gs.info(1)' })))).toBe('SCRIPTING_NOT_ENABLED');
    expect(sent).toHaveLength(0);
  });

  it('a batch cannot reach the script helper or the CI/CD API without the scripting tier', async () => {
    process.env.WRITE_ENABLED = 'true';
    process.env.SCRIPT_EXEC_ENDPOINT = '/api/x_acme/exec';
    try {
      const one = (url: string) => ({ operations: [{ id: 'w', method: 'POST', url, body: { script: 'gs.info(1)' } }] });
      expect(await code(executeTool(bare(), 'batch_request', one('/api/x_acme/exec')))).toBe('SCRIPTING_NOT_ENABLED');
      expect(await code(executeTool(bare(), 'batch_request', one('/api/sn_cicd/app_repo/install?scope=x_acme_app')))).toBe('SCRIPTING_NOT_ENABLED');
      expect(await code(executeTool(bare(), 'batch_request', one('/api/now/graphql')))).toBe('SCRIPTING_NOT_ENABLED');
      expect(await code(executeTool(bare(), 'batch_request', one('/api/x_other/anything')))).toBe('SCRIPTING_NOT_ENABLED');
      expect(sent).toHaveLength(0);
      // Record APIs and catalog orders stay on the write tier.
      await executeTool(bare(), 'batch_request', { operations: [{ id: 'o', method: 'POST', url: `/api/sn_sc/servicecatalog/items/${SID}/order_now`, body: { sysparm_quantity: 1 } }] });
      expect(sent).toHaveLength(1);
      sent = [];
      process.env.SCRIPTING_ENABLED = 'true';
      await executeTool(bare(), 'batch_request', one('/api/sn_cicd/app_repo/install?scope=x_acme_app'));
      expect(sent).toHaveLength(1);
    } finally {
      delete process.env.SCRIPT_EXEC_ENDPOINT;
    }
  });

  it('refuses disguised paths and nested batches', async () => {
    process.env.WRITE_ENABLED = 'true';
    const one = (url: string) => ({ operations: [{ id: 'w', method: 'POST', url, body: { a: 1 } }] });
    expect(await code(executeTool(bare(), 'batch_request', one('/api/now/table/incident/../sys_script_include')))).toBe('SCRIPTING_NOT_ENABLED');
    expect(await code(executeTool(bare(), 'batch_request', one('/api/now/table/incident%2f..%2fsys_script')))).toBe('VALIDATION_ERROR');
    expect(await code(executeTool(bare(), 'batch_request', one('/api/now/v1/batch')))).toBe('VALIDATION_ERROR');
    expect(sent).toHaveLength(0);
  });

  it('an allowed batch is sent once and audited with every write in it', async () => {
    process.env.WRITE_ENABLED = 'true';
    await executeTool(bare(), 'batch_request', { operations: [
      { id: '1', method: 'POST', url: '/api/now/table/incident', body: { short_description: 'x' } },
      { id: '2', method: 'DELETE', url: `/api/now/table/problem/${SID}` },
    ] });
    expect(sent.map((s) => `${s.method} ${s.path}`)).toEqual(['POST /api/now/v1/batch']);
    const entry = readAudit().at(-1);
    expect(entry).toMatchObject({ tool: 'batch_request', instance: 'bare-mock.service-now.com', result: 'ok' });
    expect(entry.writes.map((w: any) => `${w.method} ${w.table}`)).toEqual(['POST incident', 'DELETE problem']);
  });
});

// ─── H6: confirmation ────────────────────────────────────────────────────────────

describe('H6: destructive tools are confirmed, also through run_tool', () => {
  it('builds a prompt for a destructive tool reached through run_tool, naming the target instance', () => {
    const msg = destructiveConfirmation('run_tool', { name: 'delete_record', arguments: { table: 'incident', sys_id: SID } }, 'prod (prod-mock.service-now.com)');
    expect(msg).toMatch(/Confirm delete_record on table "incident" \(sys_id a{32}\) on instance "prod \(prod-mock\.service-now\.com\)"/);
  });

  it('asks for nothing on reads, dry runs and read-only batches', () => {
    expect(destructiveConfirmation('query_records', { table: 'incident' }, 'dev')).toBeNull();
    expect(destructiveConfirmation('delete_record', { table: 'incident', sys_id: SID, dry_run: true }, 'dev')).toBeNull();
    expect(destructiveConfirmation('run_tool', { name: 'delete_record', arguments: { table: 'incident', sys_id: SID, dry_run: true } }, 'dev')).toBeNull();
    expect(destructiveConfirmation('batch_request', { operations: [{ method: 'GET', url: '/api/now/table/incident' }] }, 'dev')).toBeNull();
    expect(destructiveConfirmation('ai_kill_switch', { action: 'status', target: 'x' }, 'dev')).toBeNull();
  });

  it('describes the writes inside a batch', () => {
    const msg = destructiveConfirmation('batch_request', { operations: [{ method: 'GET', url: '/a' }, { method: 'delete', url: `/api/now/table/incident/${SID}` }] }, 'dev');
    expect(msg).toMatch(/1 write operation\(s\) on instance "dev": DELETE \/api\/now\/table\/incident\//);
  });

  it('one list: every tool the annotations call destructive is confirmed, including the ones the old list missed', () => {
    for (const name of ['delete_record', 'execute_script', 'execute_background_script', 'run_fix_script', 'fluent_exec', 'bulk_set_properties', 'import_properties', 'grant_role', 'revoke_role', 'deactivate_user', 'send_emergency_broadcast', 'sn_mcp_delete_server', 'batch_request']) {
      expect(isDestructiveTool(name), name).toBe(true);
      expect(getCatalogTool(name)!.annotations, name).toMatchObject({ destructiveHint: true, readOnlyHint: false });
      const args = name === 'batch_request' ? { operations: [{ method: 'DELETE', url: '/api/now/table/incident/x' }] } : {};
      expect(destructiveConfirmation(name, args, 'dev'), name).toBeTruthy();
      expect(destructiveConfirmation('run_tool', { name, arguments: args }, 'dev'), name).toBeTruthy();
    }
    expect(isDestructiveTool('cancel_job')).toBe(false);
    expect(isDestructiveTool('run_aggregate_query')).toBe(false);
  });
});
