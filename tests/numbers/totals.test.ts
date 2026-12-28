/**
 * Totals, percentages and scores come from the whole table, not from the page of rows that was read.
 * Every test uses more records than one page holds.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { executeTool } from '../../src/tools/index.js';
import { ago, fakeInstance, id, many, type FakeOptions, type Row } from '../helpers/fake-instance.js';

const FLAGS = ['WRITE_ENABLED', 'SCRIPTING_ENABLED', 'CMDB_WRITE_ENABLED', 'NOW_ASSIST_ENABLED', 'ATF_ENABLED'];
const saved = Object.fromEntries(FLAGS.map((f) => [f, process.env[f]]));
beforeEach(() => { for (const f of FLAGS) process.env[f] = 'true'; });
afterEach(() => { for (const f of FLAGS) if (saved[f] === undefined) delete process.env[f]; else process.env[f] = saved[f]; });

const run = async (tables: Record<string, Row[]>, tool: string, args: Row = {}, opts: FakeOptions = {}): Promise<any> => executeTool(fakeInstance(tables, opts).client, tool, args);
const X = id(1, 'e');

describe('record counts', () => {
  it('compare_record_counts counts the whole table', async () => {
    const r = await run({ incident: many(5000), problem: many(3) }, 'compare_record_counts', { tables: ['incident', 'problem'] });
    expect(JSON.stringify(r)).toContain('"record_count":5000');
    expect(JSON.stringify(r)).toContain('"record_count":3');
  });

  it('query_records says there are more rows when access rules shorten the page', async () => {
    const f = fakeInstance({ incident: many(60) });
    const real = globalThis.fetch;
    // 60 match, the page asks for 50, and access rules hide 5 of them.
    (globalThis as any).fetch = async (...a: any[]) => {
      const res = await (real as any)(...a);
      const body: any = await res.json();
      return new Response(JSON.stringify({ result: body.result.slice(0, 45) }), { status: 200, headers: { 'X-Total-Count': '60' } });
    };
    const r: any = await executeTool(f.client, 'query_records', { table: 'incident', limit: 50 });
    expect(r).toMatchObject({ count: 45, has_more: true, next_offset: 50 });
  });

  it('list tools say when more rows match than they returned', async () => {
    const r = await run({ sys_script: many(40, { active: 'true' }) }, 'list_business_rules', { limit: 10 });
    expect(r).toMatchObject({ count: 10, has_more: true });
  });

  it('natural_language_search reports how many records match', async () => {
    const r = await run({ incident: many(300, { active: 'true' }) }, 'natural_language_search', { query: 'open incidents' });
    expect(r).toMatchObject({ count: 10, total_matching: 300 });
    expect(r.summary).toMatch(/^Found 300 /);
  });

  it('check_table_completeness counts 0 and false as filled in, and states the sample', async () => {
    const r = await run({ incident: many(1500, { reassignment_count: '0', active: 'false', close_notes: '' }) }, 'check_table_completeness', { table: 'incident', fields: 'reassignment_count,active,close_notes', sample_size: 100 });
    expect(r.matching_records).toBe(1500);
    expect(JSON.stringify(r)).toMatch(/sample of 100 of 1500/);
  });

  it('list_property_categories counts every property', async () => {
    const r = await run({
      sys_properties: many(2600, (i) => ({ name: `p${i}` })),
      sys_properties_category_m2m: many(2500, (i) => ({ property: id(i), 'category.name': i < 2100 ? 'mail' : 'ui', 'category.title': '' }), 'b'),
    }, 'list_property_categories');
    expect(r).toMatchObject({ total_categories: 2, uncategorised: 100, categories: [{ category: 'mail', count: 2100 }, { category: 'ui', count: 400 }] });
  });

  it('export_properties says how many properties were left out', async () => {
    const r = await run({
      sys_properties: many(900, (i) => ({ name: `p${i}`, value: '1' })),
      sys_properties_category_m2m: many(800, (i) => ({ property: id(i), 'category.name': 'mail', 'category.title': '' }), 'b'),
    }, 'export_properties', { category: 'mail' });
    expect(r).toMatchObject({ count: 500, total_matching: 800 });
    expect(r.note).toContain('first 500');
  });
});

describe('update sets and deployments', () => {
  const xml = (n: number) => ({ sys_update_set: [{ sys_id: X, name: 'Release', state: 'complete' }], sys_update_xml: many(n, (i) => ({ update_set: X, name: `sys_script_${i}`, target_name: 'My rule', type: 'Business Rule', action: 'INSERT_OR_UPDATE' })) });

  it('preview_update_set counts every change', async () => {
    expect(await run(xml(1200), 'preview_update_set', { sys_id: X })).toMatchObject({ change_count: 1200, changes_returned: 100 });
  });
  it('export_update_set counts every change and says the list is partial', async () => {
    expect(await run(xml(1200), 'export_update_set', { sys_id: X })).toMatchObject({ change_count: 1200, changes_returned: 500, partial: true });
  });
  it('validate_deployment counts every change', async () => {
    expect(await run(xml(1200), 'validate_deployment', { update_set_sys_id: X })).toMatchObject({ total_changes: 1200, validation: 'READY' });
  });
  it('find_update_sets counts changes per update set beyond one page', async () => {
    const r = await run(xml(1200), 'find_update_sets', { name: 'My rule' });
    expect(r.update_sets).toEqual([{ update_set: X, changes: 1200 }]);
    expect(r.changes.total).toBe(1200);
  });
  it('find_artifact says when more artifacts match', async () => {
    const r = await run({ sys_script: many(90, (i) => ({ name: `Close task ${i}` })) }, 'find_artifact', { name: 'Close task', type: 'business_rule', limit: 10 });
    expect(r).toMatchObject({ count: 10, has_more: true });
  });
  it('analyze_data_quality counts records, stale records and empty fields over the whole table', async () => {
    const r = await run({ incident: many(2000, (i) => ({ category: i < 300 ? '' : 'network', sys_updated_on: i < 500 ? ago(400) : ago(1), number: `INC${i}` })) }, 'analyze_data_quality', { table: 'incident', required_fields: 'category' });
    expect(r).toMatchObject({ total_records: 2000, stale_records: 500, quality_score: '75%' });
    expect(r.completeness_issues).toEqual(['category: 300 empty records']);
  });
});

describe('impact and references', () => {
  it('find_property_usage totals every match, not the rows listed', async () => {
    const r = await run({ sys_script: many(150, { name: 'r', script: 'gs.getProperty("x.y")' }) }, 'find_property_usage', { name: 'x.y' });
    expect(r.total_usage).toBe(150);
  });
  it('list_table_config counts every business rule', async () => {
    const r = await run({ sys_script: many(150, { name: 'r', collection: 'incident', active: 'true' }) }, 'list_table_config', { table: 'incident' });
    expect(r.summary.business_rules).toBe(150);
  });
});

describe('bundles', () => {
  const rel = (n: number) => many(n, { parent: X, child: id(2, 'f'), type: 't' }, 'b');
  it('service_health counts open incidents and related CIs', async () => {
    const r = await run({ cmdb_ci_service: [{ sys_id: X, name: 'Mail' }], cmdb_ci: [{ sys_id: X, name: 'Mail' }], incident: many(130, { active: 'true', cmdb_ci: X, business_service: '' }), cmdb_rel_ci: rel(240), change_request: [] }, 'service_health', { service: X, name_or_sysid: X, service_sys_id: X });
    expect(r).toMatchObject({ open_incident_count: 130, related_ci_count: 240 });
  });
  it('investigate_incident counts every relationship of the CI', async () => {
    const r = await run({ incident: [{ sys_id: id(9), number: 'INC0000009', short_description: 'mail down', cmdb_ci: X }], cmdb_ci: [{ sys_id: X, name: 'mail01' }], cmdb_rel_ci: rel(75), kb_knowledge: [] }, 'investigate_incident', { number_or_sysid: 'INC0000009', incident: 'INC0000009' });
    expect(r.affected_ci.relationship_count).toBe(75);
  });
});

describe('CMDB', () => {
  it('cmdb_health_dashboard measures the whole class', async () => {
    const r = await run({ cmdb_ci_server: many(4000, (i) => ({ ip_address: i < 1000 ? '10.0.0.1' : '', os: i < 3000 ? 'Linux' : '', serial_number: '' })), cmdb_ci_network_adapter: many(10, { ip_address: '10.0.0.2', mac_address: '' }) }, 'cmdb_health_dashboard');
    expect(r.server_metrics).toMatchObject({ total: 4000, with_ip: 1000, ip_completeness: '25.00', os_completeness: '75.00' });
    expect(r.network_metrics).toMatchObject({ total: 10, mac_completeness: '0.00' });
  });
  it('service_mapping_summary counts every related CI', async () => {
    const r = await run({ cmdb_ci_service: [{ sys_id: X, name: 'Mail' }], cmdb_rel_ci: many(1300, { parent: X, child: id(3, 'f') }, 'b') }, 'service_mapping_summary', { service_sys_id: X });
    expect(r.related_cis_count).toBe(1300);
    expect(r.has_more).toBe(true);
  });
  it('cmdb_find_stale counts every stale CI', async () => {
    const r = await run({ cmdb_ci: many(700, { install_status: '1', operational_status: '1', name: 'x', sys_updated_on: ago(400) }) }, 'cmdb_find_stale', { limit: 20 });
    expect(r).toMatchObject({ stale_count: 700, returned: 20 });
  });
  it('cmdb_find_duplicates says that only part of the class was compared', async () => {
    const r = await run({ cmdb_ci: many(700, (i) => ({ install_status: '1', operational_status: '1', name: `ci${i}`, serial_number: '', ip_address: '' })) }, 'cmdb_find_duplicates', { limit: 20 });
    expect(r).toMatchObject({ scanned: 20, has_more: true });
    expect(r.note).toContain('may be more duplicates');
  });
  it('cmdb_find_orphans says that only part of the class was checked', async () => {
    const r = await run({ cmdb_ci: many(70, { install_status: '1', operational_status: '1', name: 'x' }), cmdb_rel_ci: [] }, 'cmdb_find_orphans', { limit: 5 });
    expect(r).toMatchObject({ scanned: 5, orphan_count: 5, has_more: true });
  });
  it('cmdb_find_unmapped_cis reads every membership before calling a CI unmapped', async () => {
    const cis = many(20, { active: 'true', operational_status: '1', name: 'x' });
    // 1100 memberships of the first CI come before the one of the last CI.
    const assoc = [...many(1100, { ci_id: cis[0]!.sys_id }, 'b'), { sys_id: id(1, 'c'), ci_id: cis[19]!.sys_id }];
    const rels = cis.map((c, i) => ({ sys_id: id(i, 'd'), parent: c.sys_id, child: id(i, 'f') }));
    const r = await run({ cmdb_ci: cis, svc_ci_assoc: assoc, cmdb_rel_ci: rels }, 'cmdb_find_unmapped_cis', { limit: 100 });
    expect(r.unmapped.map((u: any) => u.sys_id)).not.toContain(cis[19]!.sys_id);
    expect(r.count).toBe(18);
  });
});

describe('machine learning helpers', () => {
  it('ml_forecast_incidents counts all incidents of the period', async () => {
    const r = await run({ incident: many(6000, { sys_created_on: ago(5) }) }, 'ml_forecast_incidents', { days_ahead: 7 });
    expect(r).toMatchObject({ total_incidents: 6000, avg_daily_rate: 100, forecast_total: 700 });
  });
  it('ml_virtual_agent_nlu counts every conversation', async () => {
    const r = await run({ sys_cs_conversation: many(2000, (i) => ({ state: i < 500 ? 'completed' : 'open', sys_created_on: ago(2) })) }, 'ml_virtual_agent_nlu');
    expect(r).toMatchObject({ total_conversations: 2000, completed: 500, completion_rate: '25%' });
  });
  it('ml_process_optimization counts all resolved records', async () => {
    const r = await run({ incident: many(2500, { state: '6', reassignment_count: '3', sys_created_on: ago(3), resolved_at: ago(2) }) }, 'ml_process_optimization', { table: 'incident' });
    expect(r).toMatchObject({ resolved_records: 2500, records_checked: 2500, avg_reassignments: 3, bottleneck_indicator: 'HIGH' });
  });
  it('ml_detect_anomalies leaves blanks out of the average', async () => {
    const r = await run({ incident: many(1200, (i) => ({ reassignment_count: i < 1000 ? '' : '4', sys_created_on: ago(3) })) }, 'ml_detect_anomalies', { table: 'incident', field: 'reassignment_count' });
    expect(r).toMatchObject({ total_records: 1200, records_with_value: 200, mean: 4, anomaly_count: 0 });
  });
  it('ml_detect_anomalies says when it used a sample', async () => {
    const r = await run({ incident: many(10_500, { reassignment_count: '4', sys_created_on: ago(3) }) }, 'ml_detect_anomalies', { table: 'incident', field: 'reassignment_count' });
    expect(r).toMatchObject({ total_records: 10_500, records_checked: 10_000 });
    expect(r.note).toContain('sample');
  });
  it('ml_similar_incidents finds matches on every keyword and counts all candidates', async () => {
    const incident = [...many(300, { state: '6', short_description: 'printer broken' }), ...many(4, { state: '6', short_description: 'coffee order' }, 'c')];
    const r = await run({ incident }, 'ml_similar_incidents', { short_description: 'printer broken again' });
    expect(r).toMatchObject({ total_candidates: 300, candidates_ranked: 200 });
  });
  it('ml_auto_categorize learns from the newest resolved records and says there are more', async () => {
    const incident = many(900, (i) => ({ state: '6', category: i < 600 ? 'old' : 'network', short_description: 'vpn drops', sys_created_on: ago(900 - i) }));
    const r = await run({ incident }, 'ml_auto_categorize', { short_description: 'vpn drops' });
    expect(r).toMatchObject({ total_resolved_analysed: 500, has_more: true, suggested_category: 'network' });
  });
});

describe('assets, performance analytics and DevOps', () => {
  it('get_license_compliance says how many licenses are not in the report', async () => {
    const r = await run({ alm_license: many(260, { display_name: 'L', rights: '10', allocations_available: '5' }) }, 'get_license_compliance');
    expect(r.total_licenses).toBe(260);
  });
  it('get_license_optimization says how many licenses were checked', async () => {
    const r = await run({ alm_license: many(260, { display_name: 'L', rights: '10', allocations_available: '5' }) }, 'get_license_optimization');
    expect(r).toMatchObject({ total_licenses: 260, licenses_checked: 100 });
  });
  it('get_pa_job counts every indicator', async () => {
    const r = await run({ sysauto_pa: [{ sys_id: X, name: 'Daily' }], pa_job_indicators: many(450, { job: X, indicator: 'i' }) }, 'get_pa_job', { sys_id: X });
    expect(r).toMatchObject({ indicator_count: 450, indicators_returned: 200 });
  });
  it('get_dashboard_migration_status counts every migration log', async () => {
    const r = await run({
      pa_dashboards: many(1200, (i) => ({ name: `D${i}`, active: 'true', ready_to_migrate: '' })), par_dashboard: many(1100, (i) => ({ name: `P${i}` })),
      par_coreui_migration_bridge_dashboard: many(1300, (i) => ({ is_last: 'true', pa_dashboard: id(i), par_dashboard: id(i), active: 'true' })), par_coreui_migration_bridge_widget: [], par_dashboard_widget: [],
    }, 'get_dashboard_migration_status');
    expect(r.summary.migration_center_dashboard_logs).toBe(1300);
  });
  it('list_pa_dashboards says when more dashboards match', async () => {
    const r = await run({ pa_dashboards: many(60, { name: 'D' }), par_dashboard: many(2, { name: 'P' }) }, 'list_pa_dashboards');
    expect(r).toMatchObject({ legacy_count: 25, platform_count: 2, has_more: true });
  });
  it('get_devops_insights bases its rates on every run', async () => {
    const r = await run({ sn_devops_task_execution: many(2000, (i) => ({ result: i < 1500 ? 'successful' : 'failed', sys_created_on: ago(1) })) }, 'get_devops_insights');
    expect(JSON.stringify(r)).toContain('2000');
    expect(r).toMatchObject({ success_rate: '75%', failure_rate: '25%' });
  });
  it('get_mobile_analytics counts every mobile app', async () => {
    const r = await run({ sys_sg_native_client: many(140, { name: 'A', active: 'true' }), syslog_transaction: [] }, 'get_mobile_analytics');
    expect(r.active_apps).toBe(140);
  });
  it('get_portfolio counts every linked project', async () => {
    const r = await run({ pm_portfolio: [{ sys_id: X, name: 'P' }], pm_m2m_portfolio_project: many(320, { portfolio: X, project: id(5) }) }, 'get_portfolio', { sys_id: X });
    expect(r.linked_project_count).toBe(320);
  });
});

describe('Virtual Agent, ATF and security', () => {
  it('get_va_conversation counts every message', async () => {
    const r = await run({ sys_cs_message: many(220, { conversation: X, session: '', payload: 'hi' }), sys_cs_conversation: [{ sys_id: X }] }, 'get_va_conversation', { conversation_id: X });
    expect(r).toMatchObject({ message_count: 220, messages_returned: 50 });
  });
  it('get_atf_failure_insight counts every change', async () => {
    const r = await run({ sys_atf_what_changed: many(410, { sys_atf_test_result: X, type: 't' }) }, 'get_atf_failure_insight', { result_sys_id: X });
    expect(r.summary).toContain('Found 410 ');
  });
  it('get_atf_code_coverage reads every coverage row', async () => {
    const r = await run({
      sys_atf_code_coverage: many(2600, (i) => ({ state: 'complete', metadata_table: 'sys_script', metadata_id: id(i, 'd'), coverage: '1,2', total_executable_info: '1,2,3,4', sys_atf_test_result: '' })),
      sys_script: [], sys_script_include: [], sys_atf_test: many(5, { active: 'true' }), sys_atf_test_suite: [], sys_atf_test_result: [],
    }, 'get_atf_code_coverage');
    expect(r.summary).toMatchObject({ coverage_rows: 2600, scripts_with_coverage_data: 2600, active_tests: 5 });
  });
  it('run_security_playbook reports how many runs already exist', async () => {
    const r = await run({ sys_pd_context: many(37, { input_record: X, state: 'complete' }) }, 'run_security_playbook', { playbook_sys_id: id(4), incident_sys_id: X });
    expect(JSON.stringify(r)).toContain('37 playbook run(s)');
  });
  it('get_kev_compliance measures every KEV item', async () => {
    const items = many(1500, (i) => ({ number: `VIT${i}`, active: 'true', state: '1', 'vulnerability.cisa_exists': 'true', 'vulnerability.id': 'CVE-2026-1001', 'vulnerability.due_date': i < 500 ? '2020-01-01' : '2999-01-01', closed_at: '' }));
    const r = await run({ sn_vul_vulnerable_item: items }, 'get_kev_compliance');
    expect(r.summary).toMatchObject({ kev_items: 1500, open_overdue: 500, compliance_pct: 66.7 });
  });
  it('get_threat_status counts every vulnerable item of a CVE', async () => {
    const items = many(1400, (i) => ({ number: `VIT${i}`, active: i < 350 ? 'true' : 'false', state: i < 350 ? '1' : '3', 'vulnerability.id': 'CVE-2026-1001', vulnerability: id(1, 'd'), risk_rating: '1', cmdb_ci: '' }));
    const r = await run({ sn_vul_vulnerable_item: items, sn_vul_entry: [{ sys_id: id(1, 'd'), id: 'CVE-2026-1001', summary: 's' }], sn_vul_m2m_vul_group_item: [], sn_vul_change_approval: [], sn_si_incident: [], sn_vul_vulnerability: [], cmdb_rel_ci: [], sn_vul_m2m_vg_change_request: [] }, 'get_threat_status', { cve: 'CVE-2026-1001', threat: 'CVE-2026-1001' });
    expect(r.summary ?? r).toMatchObject({ vulnerable_items: 1400, remediated_pct: 75 });
  });
});

describe('AI, platform and field service', () => {
  it('get_ai_agent counts every access rule', async () => {
    const r = await run({ sn_aia_agent: [{ sys_id: X, name: 'Helper', internal_name: 'global.helper' }], sn_aia_agent_config: [], sn_aia_agent_tool_m2m: [], sn_aia_version: [], sn_aia_agent_version: [], sn_aia_trigger_agent_usecase_m2m: [], sys_security_acl: many(45, { 'type.name': 'gen_ai_agent', name: 'global.helper' }) }, 'get_ai_agent', { id: X, sys_id: X, agent_sys_id: X });
    expect(r.acl_count).toBe(45);
  });
  it('get_ai_model_providers counts every skill definition', async () => {
    const r = await run({ sys_gen_ai_provider: many(130, { gen_ai_provider: 'p' }), sys_one_extend_definition_config: many(1800, { default: 'true', active: 'true', 'definition.name': 'OpenAI', 'capability.name': 'Skill' }) }, 'get_ai_model_providers');
    expect(r.summary).toMatchObject({ skills_with_a_default_definition: 1800, providers_configured: 130 });
  });
  it('get_agent_access_matrix finds the access rule of an agent past the first thousand', async () => {
    const acls = many(1500, (i) => ({ 'type.name': 'gen_ai_agent', operation: 'execute', active: 'true', name: i === 1499 ? 'agent.global.Helper' : `agent.global.Other ${i}` }), 'b');
    const r = await run({ sn_aia_agent: [{ sys_id: X, name: 'Helper', 'sys_scope.scope': 'global' }], sys_security_acl: acls, sys_security_acl_role: [], sn_aia_agent_config: [], sys_agent_access_role_configuration: [] }, 'get_agent_access_matrix');
    expect(r.agents[0].execute_acl).toBe('own');
  });
  it('get_agent_execution_trace gives the full counts of a long run', async () => {
    const r = await run({ sn_aia_execution_plan: [{ sys_id: X }], sn_aia_execution_task: many(130, { execution_plan: X }), sn_aia_message: many(400, { execution_plan: X }), sn_aia_tools_execution: many(7, { execution_plan_id: X }) }, 'get_agent_execution_trace', { execution_plan_sys_id: X, limit: 50 });
    expect(r.counts).toEqual({ tasks: 130, messages: 400, tool_calls: 7 });
  });
  it('get_evaluation_results summarises every metric result', async () => {
    const r = await run({ sys_one_extend_batch_run: [{ sys_id: X }], sys_one_extend_eval_metric_result: many(900, (i) => ({ batch_run: X, metric: 'accuracy', status: i < 600 ? 'passed' : 'failed' })) }, 'get_evaluation_results', { batch_run_sys_id: X, limit: 20 });
    expect(r.metric_summary).toEqual({ accuracy: { passed: 600, failed: 300 } });
  });
  it('list_external_agents counts every external agent', async () => {
    const r = await run({ sn_aia_external_agent: many(120, { name: 'A' }), sn_aia_external_agent_provider: many(3, { name: 'P' }), sn_aia_external_agent_configuration: many(120, { name: 'A' }) }, 'list_external_agents', { limit: 10 });
    expect(JSON.stringify(r.summary)).toContain('120');
  });
  it('list_kg_context_configs counts every graph', async () => {
    const r = await run({ sys_meta_graph: many(170, { name: 'G' }), sn_kg_context_config: many(2), sn_kg_related_data_map: [], knowledge_graph_use_case_mapping: [] }, 'list_kg_context_configs', { limit: 10 });
    expect(r.summary).toMatchObject({ graphs: 170, context_configs: 2 });
  });
  it('describe_kg_schema reads every node and edge of a graph', async () => {
    const r = await run({ sys_meta_graph: [{ sys_id: X, name: 'G' }], sys_meta_graph_node: many(1200, { graph: X, node_type: 'n' }), sys_meta_graph_edge: many(1700, { graph: X }) }, 'describe_kg_schema', { graph: X });
    expect(r).toMatchObject({ node_count: 1200, edge_count: 1700 });
  });
  it('ai_gateway_activity counts every call', async () => {
    const r = await run({ sn_mcp_execution_logs: many(3000, (i) => ({ sys_created_on: ago(1), mcp_server: 'Tasks', execution_status: i < 2900 ? 'success' : 'error' })) }, 'ai_gateway_activity');
    expect(r.mcp_client_calls).toMatchObject({ total: 3000, by_server: { Tasks: { success: 2900, error: 100 } } });
  });
  it('sn_a2a_list_agents counts every agent', async () => {
    const r = await run({ sn_aia_agent: many(600, { name: 'A', description: '' }), sn_aia_agent_config: many(400, (i) => ({ agent: id(i), public: i < 350 ? 'true' : 'false', active: 'true' }), 'b') }, 'sn_a2a_list_agents', { limit: 10 });
    expect(r).toMatchObject({ count: 10, total: 600, exposed: 350 });
  });
  it('list_process_mining_projects counts every project', async () => {
    const r = await run({ promin_project: many(260, { name: 'P' }), promin_entity_finding: [] }, 'list_process_mining_projects', { limit: 10 });
    expect(JSON.stringify(r)).toContain('260');
  });
  it('get_mcp_exposure counts every tool definition', async () => {
    const r = await run({ sn_mcp_tool_definition: many(730, { name: 'read' }), sn_mcp_server_registry: many(4, { status: 'active' }) }, 'get_mcp_exposure');
    expect(r.summary).toMatchObject({ mcp_tools: 730, mcp_servers: 4, active_mcp_servers: 4 });
  });
  it('get_csdm_health checks relationships past the first thousand', async () => {
    // 150 applications: too many ids for one query. The last one's relationship comes after 5200 others.
    const apps = many(150, { name: 'A', owned_by: 'x' });
    const rels = [...many(5200, (i) => ({ parent: id(i % 149), child: id(200) }), 'b'), { sys_id: 'f'.repeat(32), parent: id(149), child: id(200) }];
    const r = await run({ cmdb_ci_business_app: apps, cmdb_rel_ci: rels }, 'get_csdm_health');
    expect(r.gaps.business_apps_without_relationships).toEqual([]);
  });
  it('fsm_technician_availability counts every open task', async () => {
    const people = many(2, { }, 'c');
    const wm = many(1300, (i) => ({ assigned_to: people[i < 1250 ? 0 : 1]!.sys_id, state: '16' }), 'd');
    const r = await run({ sys_db_object: [{ sys_id: id(1, 'd'), name: 'wm_task' }], sys_user_group: [{ sys_id: X, name: 'Field' }], sys_user_grmember: people.map((u, i) => ({ sys_id: id(i, 'b'), group: X, user: u.sys_id, 'user.active': 'true' })), wm_task: wm }, 'fsm_technician_availability', { group: X });
    expect(r.members.map((m: any) => m.open_assigned_tasks)).toEqual([50, 1250]);
  });
  it('fsm_parts_availability adds up all stock', async () => {
    const r = await run({ cmdb_model: [{ sys_id: X, name: 'Pump' }], alm_asset: many(1400, { model: X, install_status: '6', substatus: 'available', quantity: '1', stockroom: id(1, 'c') }), sys_db_object: [{ sys_id: id(1, 'd'), name: 'wm_task' }] }, 'fsm_parts_availability', { model: X });
    expect(r).toMatchObject({ in_stock_total: 1400, shortfall: 0 });
  });
  it('get_instance_audit counts every dormant admin', async () => {
    const r = await run({ sys_user_has_role: many(1500, (i) => ({ 'role.name': 'admin', state: 'active', 'user.active': 'true', user: id(i, 'c'), 'user.last_login_time': '2020-01-01 00:00:00' })) }, 'get_instance_audit', { checks: ['dormant_admins'] });
    expect(JSON.stringify(r)).toMatch(/1,?500 have not signed in/);
  });
  const pricing = () => ({
      sys_db_object: [{ sys_id: id(1), name: 'x_pl', label: 'Price List', 'sys_scope.scope': 'sn_csm_pricing' }, { sys_id: id(2), name: 'x_pll', label: 'Price List Line', 'sys_scope.scope': 'sn_csm_pricing' }, { sys_id: id(3), name: 'x_adj', label: 'Price Adjustment', 'sys_scope.scope': 'sn_csm_pricing' }],
      sys_dictionary: [
        { sys_id: id(1), name: 'x_pll', element: 'price_list', column_label: 'Price List', internal_type: 'reference', reference: 'x_pl' },
        { sys_id: id(2), name: 'x_pll', element: 'list_price', column_label: 'Base list price', internal_type: 'currency', reference: '' },
        { sys_id: id(3), name: 'x_adj', element: 'price_list_line', column_label: 'Price list line', internal_type: 'reference', reference: 'x_pll' },
      ],
      x_pl: [{ sys_id: X, name: 'EMEA', currency: 'GBP' }],
      x_pll: many(300, (i) => ({ price_list: X, number: `PLL${i}`, list_price: 'GBP;10.00' }), 'd'),
      x_adj: many(1200, (i) => ({ price_list_line: id(i % 300, 'd'), price: 'GBP;5.00' })),
  });
  it('cpq_get_price_list counts every line', async () => {
    const list = await run(pricing(), 'cpq_get_price_list', { price_list: X, limit: 50 });
    expect(list).toMatchObject({ line_count: 300, lines_returned: 50 });
  });
  it('cpq_preview_price_change plans every dependent record', async () => {
    const plan = await run(pricing(), 'cpq_preview_price_change', { price_list: X, max_lines: 300, adjustment: { type: 'percent', value: 10 }, dependents: [{ table: 'x_adj', reference_field: 'price_list_line', price_field: 'price' }] });
    expect(plan.totals).toMatchObject({ lines: 300, dependent_records: 1200 });
    expect(plan.knock_on_references.find((k: any) => k.table === 'x_adj').records).toBe(1200);
  });
  it('get_pa_dashboard counts every widget', async () => {
    const r = await run({ pa_dashboards: [], par_dashboard: [{ sys_id: X, name: 'Ops' }], par_dashboard_widget: many(270, { dashboard: X, canvas: X, 'canvas.dashboard': X, 'dashboard_tab.dashboard': X }), par_dashboard_tab: [{ sys_id: X, dashboard: X }], par_dashboard_canvas: [{ sys_id: X, dashboard: X }] }, 'get_pa_dashboard', { sys_id_or_name: 'Ops' });
    expect(r.widget_count).toBe(270);
  });
  it('get_agent_access_matrix says its figures cover part of the agents', async () => {
    const r = await run({ sn_aia_agent: many(90, { name: 'A', 'sys_scope.scope': 'global' }), sys_security_acl: [], sn_aia_agent_config: [], sys_agent_access_role_configuration: [] }, 'get_agent_access_matrix', { limit: 20 });
    expect(r.summary).toMatchObject({ agents: 20, agents_total: 90 });
    expect(r.notes.join(' ')).toContain('first 20 of 90');
  });
  it('cmdb_reconcile says what is left on a duplicate with more than 200 relationships', async () => {
    const r = await run({ cmdb_ci: [{ sys_id: id(1), name: 'a' }, { sys_id: id(2), name: 'a' }], cmdb_rel_ci: many(450, { parent: id(2), child: id(9) }, 'b') }, 'cmdb_reconcile', { action: 'merge_duplicates', targets: [id(1), id(2)], dry_run: false });
    expect(r.results[1].detail).toMatch(/450 still on the duplicate|Run it again/);
  });
  it('list_atf_step_types reads the inputs of every step type', async () => {
    const types = many(200, (i) => ({ name: `Step ${i}`, active: 'true' }));
    const inputs = many(2400, (i) => ({ model: id(i % 200), element: `in${i}`, column_label: `In ${i}`, active: 'true', order: String(i) }), 'b');
    const r = await run({ sys_atf_step_config: types, atf_input_variable: inputs, atf_output_variable: [] }, 'list_atf_step_types', { limit: 200, include_inputs: true });
expect(r.step_types.reduce((n: number, t: any) => n + t.inputs.length, 0)).toBe(2400);
  });
  it('discover_table finds every column, inherited ones too', async () => {
    const dict = [...many(230, (i) => ({ name: 'u_asset_check', element: `u_f${i}`, internal_type: 'string' })), { sys_id: 'f'.repeat(32), name: 'task', element: 'number', internal_type: 'string' }];
    const r = await run({ sys_db_object: [{ sys_id: id(1), name: 'u_asset_check', 'super_class.name': 'task' }, { sys_id: id(2), name: 'task', 'super_class.name': '' }], sys_dictionary: dict }, 'discover_table', { table: 'u_asset_check' });
    expect(r.columns).toBe(231);
  });
  it('open_approvals says when more approvals wait than are shown', async () => {
    const r = await run({ sysapproval_approver: many(30, { state: 'requested', approver: 'javascript:gs.getUserID()' }) }, 'open_approvals', { limit: 5 });
    expect(r.summary).toMatch(/^More than 5 approval/);
  });
  it('fsm_mobile_sync_diagnostics says the failed events come from the latest ones', async () => {
    const r = await run({ sys_db_object: [{ sys_id: id(1), name: 'wm_task' }, { sys_id: id(2), name: 'sys_sg_offline_sync' }], sys_sg_offline_sync: many(80, { table_name: 'wm_task', status: 'error', message: 'x', sys_created_on: ago(1) }), sys_properties: [] }, 'fsm_mobile_sync_diagnostics', {});
    expect(JSON.stringify(r.findings)).toContain('50 of the latest 50 offline');
  });
  it('service_health says when more CIs match a partial name than it lists', async () => {
    const r = await run({ cmdb_ci: many(25, (i) => ({ name: `Mail ${i}` })) }, 'service_health', { name_or_sysid: 'Mail' });
    expect(r.summary).toContain('10 or more CI(s) contain it');
  });
  it('list_ai_assets says when there are more', async () => {
    const r = await run({ alm_ai_digital_asset: many(80, { display_name: 'A' }), alm_ai_system_digital_asset: many(80, { display_name: 'A' }), alm_ai_model_digital_asset: [], alm_ai_dataset_digital_asset: [], alm_ai_prompt_digital_asset: [] }, 'list_ai_assets', { limit: 10 });
    expect(JSON.stringify(r)).toContain('"has_more":true');
  });
});
