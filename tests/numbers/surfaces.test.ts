/** Counts outside the MCP tools: comparing instances, push, report data plans and the instance scan summary. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { executeTool } from '../../src/tools/index.js';
import { instanceManager } from '../../src/servicenow/instances.js';
import { gatherPlan } from '../../src/direct/data-plans.js';
import { getInstanceScanSummary } from '../../src/servicenow/instance-scan.js';
import { ago, fakeInstance, id, many } from '../helpers/fake-instance.js';

afterEach(() => vi.restoreAllMocks());

describe('compare_instances', () => {
  it('compares whole tables', async () => {
    const { client } = fakeInstance({ incident: many(4200) });
    vi.spyOn(instanceManager, 'getClient').mockReturnValue(client);
    const r: any = await executeTool(client, 'compare_instances', { instance_a: 'dev', instance_b: 'test', table: 'incident' });
    expect(r.record_count).toMatchObject({ dev: 4200, test: 4200, match: true });
  });
  it('does not call it a match when neither side can be counted', async () => {
    const { client } = fakeInstance({ incident: many(3) }, { deny: ['incident'] });
    vi.spyOn(instanceManager, 'getClient').mockReturnValue(client);
    const r: any = await executeTool(client, 'compare_instances', { instance_a: 'dev', instance_b: 'test', table: 'incident' });
    expect(r.record_count).toMatchObject({ dev: null, test: null, match: null });
    expect(r.record_count.errors.dev).toContain('could not be counted');
  });
});

describe('send_push_notification', () => {
  it('counts every member of a group before refusing one that is too large', async () => {
    const app = id(1, 'f');
    const group = id(2, 'f');
    const members = many(1100, (i) => ({ group, user: id(i, 'c'), 'user.active': 'true' }), 'b');
    const f = fakeInstance({ sys_properties: [], sys_push_application: [{ sys_id: app, name: 'SkyNowPushApp', parent_app: '' }], sys_user_group: [{ sys_id: group, name: 'Field' }], sys_user_grmember: members, sys_user: [{ sys_id: id(0, 'c') }], sysevent_register: [], sys_push_notif_msg: [], sysevent_email_action: [], cmn_notif_device: many(1100, (i) => ({ type: 'Push', active: 'true', push_app: app, user: id(i, 'c') }), 'd') });
    const before = process.env.WRITE_ENABLED;
    process.env.WRITE_ENABLED = 'true';
    try {
      await expect(executeTool(f.client, 'send_push_notification', { group, title: 'T', body: 'B' })).rejects.toThrow('1100 recipients');
    } finally { if (before === undefined) delete process.env.WRITE_ENABLED; else process.env.WRITE_ENABLED = before; }
  });
});

describe('report data plans', () => {
  it('a section says how many records match behind the rows shown', async () => {
    const { client } = fakeInstance({ sys_user_has_role: many(140, { 'role.name': 'admin', state: 'active', 'user.active': 'true' }) });
    const r = await gatherPlan(client, 'scan-security', { args: {}, table: '' }, { isReadOnlyTool: () => true, runTool: async () => ({}) } as any);
    expect(r.results.admin_role_holders).toMatchObject({ count: 60, total_matching: 140 });
  });
});

describe('instance scan summary', () => {
  const tables = {
    scan_combo: [], scan_result: [], scan_check: many(5, { active: 'true', category: 'security' }), scan_check_suite: many(3, { active: 'true' }),
    scan_mute_rule: many(2), scan_queue: [], sys_properties: [],
  };
  it('says mute rules are not readable instead of 0', async () => {
    const r = await getInstanceScanSummary(fakeInstance(tables, { denyStats: ['scan_mute_rule'] }).client);
    expect(r.inventory).toMatchObject({ mute_rules: 'not readable', active_suites: 3 });
  });
  it('says muted findings could not be counted', async () => {
    const f = fakeInstance({ ...tables, scan_combo: [{ sys_id: id(1), number: 'C1', sources: '' }], scan_result: [{ sys_id: id(2), combo: id(1), number: 'SR1', state: 'complete', finding_count: '4', sys_created_on: ago(1) }], scan_finding: many(4, { result: id(2), check: id(1), muted: 'false', source_table: 'sys_script' }) });
    const real = globalThis.fetch;
    (globalThis as any).fetch = async (input: any, init: any) => (decodeURIComponent(String(input)).includes('muted=true')
      ? new Response(JSON.stringify({ error: { message: 'User Not Authorized' } }), { status: 403 }) : (real as any)(input, init));
    const r = await getInstanceScanSummary(f.client);
    expect((r.notes as string[]).join(' ')).toContain('could not be counted');
  });
});
