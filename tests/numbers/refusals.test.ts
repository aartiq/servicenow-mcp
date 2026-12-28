/**
 * A refused read is reported as unknown, with the reason. It never becomes a zero.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { executeTool } from '../../src/tools/index.js';
import { ago, fakeInstance, id, many, type FakeOptions, type Row } from '../helpers/fake-instance.js';

const FLAGS = ['WRITE_ENABLED', 'SCRIPTING_ENABLED', 'CMDB_WRITE_ENABLED', 'NOW_ASSIST_ENABLED', 'ATF_ENABLED'];
const saved = Object.fromEntries(FLAGS.map((f) => [f, process.env[f]]));
beforeEach(() => { for (const f of FLAGS) process.env[f] = 'true'; });
afterEach(() => { for (const f of FLAGS) if (saved[f] === undefined) delete process.env[f]; else process.env[f] = saved[f]; });

const run = async (tables: Record<string, Row[]>, opts: FakeOptions, tool: string, args: Row = {}): Promise<any> => executeTool(fakeInstance(tables, opts).client, tool, args);
const X = id(1, 'e');

describe('refused counts are unknown, not zero', () => {
  it('get_table_record_count reports the refusal', async () => {
    await expect(run({ incident: many(1500) }, { denyStats: ['incident'] }, 'get_table_record_count', { table: 'incident' })).rejects.toThrow();
  });
  it('get_pa_job says the indicators could not be read', async () => {
    const r = await run({ sysauto_pa: [{ sys_id: X, name: 'Daily' }], pa_job_indicators: many(5, { job: X }) }, { deny: ['pa_job_indicators'] }, 'get_pa_job', { sys_id: X });
    expect(r.indicator_count).toBeNull();
    expect(r.indicators_note).toMatch(/pa_job_indicators|could not/i);
  });
  it('service_health says incidents could not be read', async () => {
    const r = await run({ cmdb_ci_service: [{ sys_id: X, name: 'Mail' }], cmdb_ci: [{ sys_id: X, name: 'Mail' }], incident: many(3), cmdb_rel_ci: [], change_request: [] }, { deny: ['incident'] }, 'service_health', { service: X, name_or_sysid: X, service_sys_id: X });
    expect(r.open_incident_count ?? null).toBeNull();
    expect(r.summary).toContain('unknown open incident(s)');
    expect(r.notes.join(' ')).toContain('incident could not be read');
  });
  it('investigate_incident says relationships could not be read', async () => {
    const r = await run({ incident: [{ sys_id: id(9), number: 'INC0000009', short_description: 'mail down', cmdb_ci: X }], cmdb_ci: [{ sys_id: X, name: 'mail01' }], cmdb_rel_ci: [], kb_knowledge: [] }, { deny: ['cmdb_rel_ci'] }, 'investigate_incident', { number_or_sysid: 'INC0000009', incident: 'INC0000009' });
    expect(r.affected_ci.relationship_count).toBeNull();
    expect(r.notes.join(' ')).toContain('cmdb_rel_ci could not be read');
  });
  it('change_readiness says approvals could not be read', async () => {
    const r = await run({ change_request: [{ sys_id: X, number: 'CHG0000001' }], sysapproval_approver: [], task_ci: [] }, { deny: ['sysapproval_approver'] }, 'change_readiness', { number_or_sysid: X, change: X });
    expect(r.summary).toContain('unknown approval(s)');
  });
  it('get_portfolio says linked projects could not be read', async () => {
    const r = await run({ pm_portfolio: [{ sys_id: X, name: 'P' }], pm_m2m_portfolio_project: [] }, { deny: ['pm_m2m_portfolio_project'] }, 'get_portfolio', { sys_id: X });
    expect(r.linked_project_count).toBeNull();
    expect(r.note).toContain('could not be read');
  });
  it('cmdb_find_unmapped_cis does not call every CI unmapped when service maps are refused', async () => {
    const cis = many(3, { active: 'true', operational_status: '1', name: 'x' });
    await expect(run({ cmdb_ci: cis, svc_ci_assoc: [], cmdb_rel_ci: cis.map((c, i) => ({ sys_id: id(i, 'd'), parent: c.sys_id, child: id(i, 'f') })) }, { deny: ['svc_ci_assoc'] }, 'cmdb_find_unmapped_cis')).rejects.toThrow();
  });
  it('cmdb_services_for_ci says relationships could not be read', async () => {
    const r = await run({ svc_ci_assoc: [], cmdb_rel_ci: [], cmdb_ci: [{ sys_id: X }] }, { deny: ['cmdb_rel_ci'] }, 'cmdb_services_for_ci', { ci_sys_id: X, ci: X });
    expect(r.notes.join(' ')).toContain('could not be read');
  });
  it('get_update_set_preview says the changes could not be counted', async () => {
    const r = await run({ sys_remote_update_set: [{ sys_id: X, name: 'R', state: 'previewed' }], sys_update_xml: many(4, { remote_update_set: X, type: 'Script' }), sys_update_preview_problem: [] }, { denyStats: ['sys_update_xml'] }, 'get_update_set_preview', { remote_update_set_id: X });
    expect(r.changes_total).toBeNull();
    expect(r.changes_note).toContain('could not be counted');
  });
  it('list_retrieved_update_sets says open problems could not be counted', async () => {
    const r = await run({ sys_remote_update_set: [{ sys_id: X, name: 'R', state: 'previewed' }], sys_update_preview_problem: [] }, { denyStats: ['sys_update_preview_problem'] }, 'list_retrieved_update_sets');
    expect(JSON.stringify(r)).toContain('"open_problems":null');
    expect(JSON.stringify(r)).toContain('could not be counted');
  });
  it('get_vulnerability says vulnerable items could not be read', async () => {
    const r = await run({ sn_vul_vulnerability: [{ sys_id: X, number: 'VUL0000001' }], sn_vul_m2m_vul_group_item: [], sn_vul_m2m_vg_change_request: [] }, { deny: ['sn_vul_m2m_vul_group_item'] }, 'get_vulnerability', { number_or_sysid: 'VUL0000001' });
    expect(r.notes.join(' ')).toContain('could not be read');
  });
  it('run_security_playbook says earlier runs could not be read', async () => {
    const r = await run({ sys_pd_context: [] }, { deny: ['sys_pd_context'] }, 'run_security_playbook', { playbook_sys_id: id(4), incident_sys_id: X });
    expect(JSON.stringify(r)).toContain('could not be read');
  });
  it('list_quotes says when quotes could not be read', async () => {
    const r = await run({ sn_quote_mgmt_core_quote: many(2) }, { deny: ['sn_quote_mgmt_core_quote'] }, 'list_quotes');
    expect(r.note).toContain('Quotes could not be read');
  });
  it('preview_approval_routing says assignment rules could not be read', async () => {
    const r = await run({ sysapproval_approver: [], sysrule_assignment: [], change_request: [{ sys_id: X }] }, { deny: ['sysrule_assignment'] }, 'preview_approval_routing', { record: X, table: 'change_request' });
    expect(r.assignment_rules_note).toContain('could not be read');
  });
  it('ai_gateway_activity says calls could not be counted', async () => {
    const r = await run({ sn_mcp_execution_logs: many(4, { sys_created_on: ago(1) }) }, { denyStats: ['sn_mcp_execution_logs'] }, 'ai_gateway_activity');
    expect(r.mcp_client_calls.total).toBeNull();
    expect(JSON.stringify(r)).toContain('could not be counted');
  });
  it('get_otto_status says unknown when the app list is refused', async () => {
    const r = await run({ sys_scope: [], sys_store_app: [], sys_properties: [] }, { deny: ['sys_scope', 'sys_store_app'] }, 'get_otto_status');
    expect(JSON.stringify(r)).toContain('"installed":"unknown"');
  });
  it('get_ai_runtime_metrics leaves a refused figure empty', async () => {
    const r = await run({ sn_aia_execution_plan: many(3, { sys_created_on: ago(1) }), sn_aia_tools_execution: many(3) }, { denyStats: ['sn_aia_tools_execution'] }, 'get_ai_runtime_metrics');
    expect(r.summary.agent_tool_calls).toBeNull();
  });
  it('get_ai_runtime_metrics leaves states without a value out of the average', async () => {
    const f = fakeInstance({ sn_aia_execution_plan: many(1, { sys_created_on: ago(1) }) });
    const group = (state: string, count: string, avg: string) => ({ groupby_fields: [{ field: 'agent', value: 'Helper', display_value: 'Helper' }, { field: 'state', value: state, display_value: state }], stats: { count, avg: { execution_time_ms: avg } } });
    f.client.runStats = (async (table: string, o: any) => (table === 'sn_aia_execution_plan' && String(o.groupBy).includes(',') ? [group('completed', '2', '800'), group('in_progress', '2', '')] : [])) as any;
    const r: any = await executeTool(f.client, 'get_ai_runtime_metrics', {});
    expect((r.agents ?? r.by_agent)[0]).toMatchObject({ runs: 4, avg_execution_ms: 800 });
  });
  it('list_agent_teams leaves refused run counts empty', async () => {
    const r = await run({ sn_aia_team: [{ sys_id: X, name: 'T' }], sn_aia_team_member: [], sn_aia_execution_plan: [] }, { denyStats: ['sn_aia_execution_plan'] }, 'list_agent_teams');
    expect(JSON.stringify(r)).toContain('"runs":null');
  });
  it('list_agent_strategies leaves refused agent counts empty', async () => {
    const r = await run({ sn_aia_strategy: [{ sys_id: X, name: 'S' }], sn_aia_agent: [] }, { denyStats: ['sn_aia_agent'] }, 'list_agent_strategies');
    expect(JSON.stringify(r)).toContain('"agents":null');
  });
  it('get_csdm_health leaves refused tables out of the score', async () => {
    const r = await run({ cmdb_ci: many(10, { life_cycle_stage: 'Operational', life_cycle_stage_status: 'In Use' }), sys_properties: [] }, { denyStats: ['cmdb_ci'], deny: [] }, 'get_csdm_health');
    expect(r.domains.life_cycle.adoption_pct).toBeNull();
    expect(r.notes.join(' ')).toContain('could not count');
  });
  it('get_cmdb_data_foundations leaves a metric without a result out of the average', async () => {
    const r = await run({ sn_getwell_cmdb_score: [{ sys_id: id(1), name: 'Owned', active: 'true', result: '90', count: '3' }, { sys_id: id(2), name: 'Never run', active: 'true', result: '', count: '' }], sn_getwell_csdm_score: [], sn_getwell_metric: [] }, {}, 'get_cmdb_data_foundations');
    expect(r.summary).toMatchObject({ cmdb_average_result_pct: 90, metrics_below_80_pct: 0, metrics_without_result: 1 });
  });
  it('get_security_dashboard does not turn an empty answer into zero', async () => {
    const f = fakeInstance({ sn_si_incident: many(2) });
    f.client.runStats = (async () => []) as any;
    const r: any = await executeTool(f.client, 'get_security_dashboard', {});
    expect(r.open_incidents.high).toBe('no access');
  });
  it('find_script_references names the tables it could not read', async () => {
    const r = await run({ sys_script: many(2, { name: 'r', script: 'new Util()' }) }, { deny: ['sys_script_include'] }, 'find_script_references', { name: 'Util' });
    expect(r.total_references).toBe(2);
    expect(JSON.stringify(r.not_read)).toMatch(/script.include/i);
  });
  it('recall_approval_request says which approvals could not be recalled', async () => {
    const f = fakeInstance({ sysapproval_approver: many(2, { sysapproval: X, state: 'requested' }) });
    f.client.updateRecord = (async (_t: string, s: string) => { if (s === id(1)) throw new Error('Operation against file was aborted'); return {}; }) as any;
    const r: any = await executeTool(f.client, 'recall_approval_request', { record: X });
    expect(r.cancelled).toBe(1);
    expect(r.failed.join(' ')).toContain('aborted');
    expect(r.summary).toContain('1 of 2');
  });
  it('sn_a2a_list_agents says when exposure is not known', async () => {
    const r = await run({ sn_aia_agent: many(2, { name: 'A', description: '' }), sn_aia_agent_config: [] }, { deny: ['sn_aia_agent_config'] }, 'sn_a2a_list_agents');
    expect(r).toMatchObject({ count: 2, exposed: null });
  });
  it('analyze_data_quality reports a field it could not count', async () => {
    const f = fakeInstance({ incident: many(5, { category: '' }) });
    const real = globalThis.fetch;
    (globalThis as any).fetch = async (input: any, init: any) => (decodeURIComponent(String(input)).includes('categoryISEMPTY')
      ? new Response(JSON.stringify({ error: { message: 'User Not Authorized' } }), { status: 403 }) : (real as any)(input, init));
    const r: any = await executeTool(f.client, 'analyze_data_quality', { table: 'incident', required_fields: 'category' });
    expect(r.empty_records).toEqual({ category: null });
    expect(r.notes.join(' ')).toContain('could not be counted');
  });
  it('get_kev_compliance says when days to close could not be read', async () => {
    const r = await run({ sn_vul_vulnerable_item: many(3, { active: 'true', state: '1', 'vulnerability.cisa_exists': 'true', 'vulnerability.due_date': '2999-01-01' }) }, { denyStats: ['sn_vul_vulnerable_item'] }, 'get_kev_compliance');
    expect(r.notes.join(' ')).toContain('average days to close could not be read');
  });
  it('get_threat_status leaves the figures empty when vulnerable items cannot be read', async () => {
    const r = await run({ sn_vul_vulnerable_item: many(3), sn_vul_entry: [], sn_si_incident: [] }, { deny: ['sn_vul_vulnerable_item'] }, 'get_threat_status', { cve: 'CVE-2026-1001' });
    expect(r.summary).toMatchObject({ vulnerable_items: null, open_items: null, exception_requests: null });
    expect(r.notes.join(' ')).toContain('sn_vul_vulnerable_item');
  });
  it('get_agent_access_matrix does not say "none" when access rules cannot be read', async () => {
    const r = await run({ sn_aia_agent: many(2, { name: 'A', 'sys_scope.scope': 'global' }), sys_security_acl: [], sn_aia_agent_config: [], sys_agent_access_role_configuration: [] }, { deny: ['sys_security_acl', 'sn_aia_agent_config'] }, 'get_agent_access_matrix');
    expect(r.agents[0]).toMatchObject({ execute_acl: 'unknown', a2a_exposed: null });
    expect(r.summary).toMatchObject({ without_execute_acl: null, a2a_exposed: null });
  });
  it('get_product_usage does not show unreadable subscriptions as 0', async () => {
    const r = await run({ subscription_entitlement: many(2), license_details: [], ua_app_usage: [], v_plugin: [] }, { deny: ['subscription_entitlement', 'ua_app_usage'] }, 'get_product_usage');
    expect(r.subscriptions.count).toBeNull();
    expect(r.used_applications.count).toBeNull();
  });
  it('get_license_optimization does not call a license without a count underutilized', async () => {
    const r = await run({ alm_license: [{ sys_id: X, display_name: 'L', license_count: '', license_inuse: '' }] }, {}, 'get_license_optimization');
    expect(r.underutilized_count).toBe(0);
    expect(r.recommendations[0]).toMatchObject({ usage_pct: null });
  });
});
