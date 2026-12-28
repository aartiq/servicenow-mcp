/** Notification, flow, integration, reporting, case and scheduling tools use the columns and values ServiceNow has. */
import { describe, it, expect } from 'vitest';
import { allTiers, id, tool, X } from './harness.js';

allTiers();
const only = (rows: any[], key = 'sys_id') => rows.map((r) => r[key]);

describe('email and notifications', () => {
  const sys_email = [
    { sys_id: id(1), type: 'sent', state: 'processed', recipients: 'ann@example.com', subject: 'a', sys_created_on: '1' },
    { sys_id: id(2), type: 'send-failed', state: 'error', recipients: 'bob@example.com', subject: 'b', sys_created_on: '2' },
    { sys_id: id(3), type: 'send-ready', state: 'ready', recipients: 'ann@example.com', subject: 'c', sys_created_on: '3' },
  ];
  it.each([['sent', 1], ['failed', 2], ['ready', 3], ['error', 2]])('list_email_logs finds "%s" mail', async (state, n) => {
    expect(only((await tool('list_email_logs', { state }, { sys_email })).r.records)).toEqual([id(n)]);
  });
  it('list_email_logs filters on the recipient and refuses an unknown state', async () => {
    expect((await tool('list_email_logs', { recipient: 'bob' }, { sys_email })).r.records).toMatchObject([{ receiver: 'bob@example.com' }]);
    await expect(tool('list_email_logs', { state: 'lost' }, { sys_email })).rejects.toThrow(/Unknown email state/);
  });
  it('list_notification_subscriptions returns whether each one is active', async () => {
    const sys_notif_subscription = [{ sys_id: id(1), user: X, notification: id(2), active: 'false', name: 'n' }];
    expect((await tool('list_notification_subscriptions', { user_sys_id: X }, { sys_notif_subscription })).r.records).toMatchObject([{ active: 'false' }]);
  });
});

it('list_action_instances finds steps by action name and category', async () => {
  const step = (n: number, name: string, category: string) => ({ sys_id: id(n), flow: X, order: n, display_text: '', comment: '', 'action_type_parent.name': name, 'action_type_parent.category.name': category });
  const sys_hub_action_instance = [step(1, 'Create Record', 'Core'), step(2, 'Send Email', 'Mail')];
  expect((await tool('list_action_instances', { category: 'Mail' }, { sys_hub_action_instance })).r.records).toMatchObject([{ name: 'Send Email', category: 'Mail' }]);
  expect(only((await tool('list_action_instances', { query: 'create' }, { sys_hub_action_instance })).r.records)).toEqual([id(1)]);
});

describe('integrations', () => {
  it('list_import_sets returns the counts of the last run', async () => {
    const tables = {
      sys_import_set: [{ sys_id: id(1), number: 'ISET1', short_description: 'Users', state: 'processed', table_name: 't' }, { sys_id: id(2), number: 'ISET2', short_description: '', state: 'loaded', table_name: 't' }],
      sys_import_set_run: [{ set: id(1), total: '9', errors: '4', sys_created_on: '2026-01-01' }, { set: id(1), total: '10', errors: '1', sys_created_on: '2026-01-02' }],
    };
    expect((await tool('list_import_sets', {}, tables)).r.records).toMatchObject([{ label: 'Users', import_count: '10', error_count: '1' }, { label: 'ISET2', import_count: null, error_count: null }]);
    expect((await tool('list_import_sets', {}, tables, { deny: ['sys_import_set_run'] })).r.note).toContain('could not be read');
  });
  it('list_rest_messages and their methods return the endpoint', async () => {
    const tables = { sys_rest_message: [{ sys_id: X, name: 'Weather', rest_endpoint: 'https://example.com' }], sys_rest_message_fn: [{ sys_id: id(1), rest_message: X, function_name: 'Get', rest_endpoint: '/now' }] };
    expect((await tool('list_rest_messages', {}, tables)).r.records).toMatchObject([{ endpoint: 'https://example.com' }]);
    expect((await tool('list_rest_message_functions', { rest_message_sys_id: X }, tables)).r.records).toMatchObject([{ name: 'Get', relative_path: '/now' }]);
  });
  it('list_event_registry searches the event name', async () => {
    const sysevent_register = [{ sys_id: id(1), event_name: 'incident.closed', description: '' }, { sys_id: id(2), event_name: 'user.login', description: '' }];
    expect((await tool('list_event_registry', { query: 'incident' }, { sysevent_register })).r.records).toMatchObject([{ name: 'incident.closed' }]);
  });
});

describe('reports, jobs and update sets', () => {
  it('list_reports says that reports have no category', async () => {
    expect((await tool('list_reports', { category: 'x' }, { sys_report: [{ sys_id: X, title: 'R' }] })).r).toMatchObject({ count: 1, note: expect.stringContaining('no category') });
  });
  it('list_scheduled_jobs reads the next run from the trigger', async () => {
    const tables = { sysauto: [{ sys_id: X, name: 'A', active: 'true' }, { sys_id: id(2), name: 'B', active: 'true' }], sys_trigger: [{ document_key: X, next_action: '2027-01-01 00:00:00' }] };
    expect(only((await tool('list_scheduled_jobs', {}, tables)).r.jobs, 'next_action')).toEqual(['2027-01-01 00:00:00', null]);
    expect((await tool('list_scheduled_jobs', {}, tables, { deny: ['sys_trigger'] })).r.note).toContain('could not be read');
  });
  it('create_update_set keeps the release in the description', async () => {
    const f = await tool('create_update_set', { name: 'S', description: 'Fixes', release: 'R7', switch_to: false }, {});
    expect(f.writes[0]!.body).toMatchObject({ description: 'Fixes\nRelease: R7' });
    expect(f.writes[0]!.body).not.toHaveProperty('release');
  });
  it('list_update_sets returns the release date', async () => {
    expect((await tool('list_update_sets', {}, { sys_update_set: [{ sys_id: X, name: 'S', release_date: '2027-01-01' }] })).r.update_sets).toMatchObject([{ release_date: '2027-01-01' }]);
  });
});

it('list_active_slas leaves out finished and breached SLAs', async () => {
  const task_sla = [{ sys_id: id(1), active: 'true', stage: 'in_progress', has_breached: 'false' }, { sys_id: id(2), active: 'false', stage: 'completed', has_breached: 'false' }, { sys_id: id(3), active: 'true', stage: 'in_progress', has_breached: 'true' }];
  expect(only((await tool('list_active_slas', {}, { task_sla })).r.slas)).toEqual([id(1)]);
});

describe('writes keep to columns and values that exist', () => {
  it('create_catalog_ui_policy applies to the item', async () => {
    expect((await tool('create_catalog_ui_policy', { cat_item_id: X, short_description: 'p' }, {})).writes[0]!.body.applies_to).toBe('item');
  });
  it('run_discovery_scan uses the stored state, and refuses a MID server before writing', async () => {
    const f = await tool('run_discovery_scan', { schedule_id: X }, {});
    expect(f.writes[0]!.body).toEqual({ dscheduler: X, state: 'Active' });
    expect(f.r.summary).toContain('started count');
    await expect(tool('run_discovery_scan', { schedule_id: X, mid_server: 'mid1' }, {})).rejects.toThrow(/Nothing was started/);
  });
  it('create_rota_schedule says the time zone was not saved', async () => {
    const f = await tool('create_rota_schedule', { name: 'R', group: X, time_zone: 'US/Eastern' }, { sys_user_group: [{ sys_id: X, name: 'G' }] });
    expect(f.writes[0]!.body).not.toHaveProperty('time_zone');
    expect(f.r.note).toContain('time_zone was not used');
  });
  it('close_csm_case stores the resolution code by label or number, and refuses an unknown one', async () => {
    const tables = { sys_choice: [{ name: 'sn_customerservice_case', element: 'resolution_code', inactive: 'false', language: 'en', label: 'Solved - Fixed by Support', value: '1' }] };
    const run = (resolution_code: string) => tool('close_csm_case', { sys_id: X, resolution_notes: 'n', resolution_code }, tables);
    expect((await run('solved - fixed by support')).writes[0]!.body).toMatchObject({ resolution_code: '1', close_notes: 'n' });
    expect((await run('4')).writes[0]!.body).toMatchObject({ resolution_code: '4' });
    await expect(run('Magic')).rejects.toThrow(/Solved - Fixed by Support \(1\).*Nothing was changed/);
  });
  it('close_hr_case writes the code into the notes and says so', async () => {
    const f = await tool('close_hr_case', { sys_id: X, close_notes: 'done', close_code: 'Resolved' }, {});
    expect(f.writes[0]!.body).toEqual({ state: '3', close_notes: 'Resolved: done' });
    expect(f.r.note).toContain('no closure code field');
  });
  it('create_scoped_app saves the description as the short description', async () => {
    const f = await tool('create_scoped_app', { name: 'A', scope: 'x_acme_a', description: 'What it does' }, { sys_properties: [] });
    const body = f.writes.find((w) => w.table === 'sys_app')!.body;
    expect(body.short_description).toBe('What it does');
    expect(body).not.toHaveProperty('description');
  });
});

describe('other lists', () => {
  it('preview_approval_routing names the user group', async () => {
    const sysapproval_approver = [{ approver: id(2), state: 'requested', order: '1', group: id(3), 'group.assignment_group.name': 'CAB', sysapproval: X, document_id: '' }];
    expect((await tool('preview_approval_routing', { record: X }, { sysapproval_approver })).r.planned_approvers).toMatchObject([{ 'group.name': 'CAB' }]);
  });
  it('search_knowledge returns the view count', async () => {
    const kb_knowledge = [{ sys_id: X, number: 'KB1', workflow_state: 'published', sys_view_count: '12' }];
    expect((await tool('search_knowledge', { query: 'vpn' }, { kb_knowledge })).r.articles).toMatchObject([{ view_count: '12' }]);
  });
  it('list_demands returns the dates a demand has', async () => {
    expect((await tool('list_demands', {}, { dmn_demand: [{ sys_id: X, number: 'D1', due_date: '2027-01-01', approved_end_date: '2027-02-01' }] })).r.demands).toMatchObject([{ due_date: '2027-01-01', approved_end_date: '2027-02-01' }]);
  });
  it('get_pi_models names the solution, its table and its kind', async () => {
    const ml_solution = [{ sys_id: X, solution_name: 'Incident category', table: 'incident', capability: 'classification_trainer', active: 'true' }];
    expect((await tool('get_pi_models', {}, { ml_solution })).r.models).toMatchObject([{ name: 'Incident category', table_name: 'incident', type: 'classification_trainer' }]);
  });
  it('get_cmdb_data_foundations names what each table points to', async () => {
    const f = await tool('get_cmdb_data_foundations', {}, {
      sn_getwell_cmdb_score: [], sn_getwell_csdm_score: [],
      sn_getwell_duplicate_location: [{ to_delete: 'false', location: { value: id(1), display_value: 'Paris' } }],
      sn_getwell_unconventional_custom_table: [{ to_delete: 'false', table: { value: id(2), display_value: 'My table' } }],
    });
    const samples = Object.fromEntries(f.r.drill_downs.filter((d: any) => d.sample).map((d: any) => [d.table, d.sample[0].name]));
    expect(samples).toEqual({ sn_getwell_duplicate_location: 'Paris', sn_getwell_unconventional_custom_table: 'My table' });
  });
  it('get_mcp_exposure says where the address of an external server is', async () => {
    const { r } = await tool('get_mcp_exposure', {}, { sn_mcp_server: [{ sys_id: X, name: 'Docs', description: 'd', connection_alias: 'Docs alias' }] });
    expect(r.external_mcp_servers).toMatchObject([{ name: 'Docs', connection_alias: 'Docs alias' }]);
    expect(r.external_mcp_servers[0]).not.toHaveProperty('active');
    expect(JSON.stringify(r.notes)).toContain('sn_mcp_list_registry');
  });
});

describe('quotes and compliance', () => {
  const dictionary = { sys_db_object: [{ name: 'sn_quote_mgmt_core_quote', 'super_class.name': '' }], sys_dictionary: [{ name: 'sn_quote_mgmt_core_quote', element: 'state', active: 'true' }] };
  const sn_quote_mgmt_core_quote = [{ sys_id: X, number: 'Q1', state: 'draft' }, { sys_id: id(2), number: 'Q2', state: 'approved' }];
  it('list_quotes filters only on a column the table has', async () => {
    const { r } = await tool('list_quotes', { state: 'draft', account: id(9) }, { ...dictionary, sn_quote_mgmt_core_quote });
    expect(r).toMatchObject({ count: 1, note: expect.stringContaining('no account column') });
  });
  it('quotes name the application they need, and no other table is tried', async () => {
    const f = await tool('list_quotes', {}, {});
    expect(f.r.note).toContain('Quote Management');
    expect(f.requests).toHaveLength(1);
    await expect(tool('get_quote', { number: 'Q1' }, {})).rejects.toThrow(/Quote Management/);
    expect((await tool('get_quote', { number: 'Q2' }, { sn_quote_mgmt_core_quote })).r.quote.sys_id).toBe(id(2));
  });
  it('get_compliance_assessment follows a policy to its controls and attestations', async () => {
    const tables = {
      sn_compliance_policy: [{ sys_id: X, name: 'Security', state: 'published', compliance_score: '50' }],
      sn_compliance_m2m_policy_policy_statement: [{ document: X, content: id(10) }, { document: id(9), content: id(11) }],
      sn_compliance_control: [{ sys_id: id(20), number: 'C1', content: id(10), status: 'compliant' }, { sys_id: id(21), number: 'C2', content: id(11), status: 'non_compliant' }],
      asmt_assessment_instance: [{ sys_id: id(30), number: 'A1', sn_grc_item: id(20), state: 'complete' }, { sys_id: id(31), number: 'A2', sn_grc_item: id(21), state: 'ready' }],
    };
    expect((await tool('get_compliance_assessment', { policy_sys_id: X }, tables)).r).toMatchObject({ count: 1, records: [{ number: 'A1' }], controls: [{ number: 'C1', status: 'compliant' }], policy: { compliance_score: '50' } });
    expect((await tool('get_compliance_assessment', { control_sys_id: id(21) }, tables)).r.records).toMatchObject([{ number: 'A2' }]);
    await expect(tool('get_compliance_assessment', { control_sys_id: X }, {})).rejects.toThrow(/Policy and Compliance/);
  });
});
