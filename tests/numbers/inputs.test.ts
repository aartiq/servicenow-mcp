/**
 * Tools do what their inputs say: filters reach the right values, and people are told what was not done.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { executeTool } from '../../src/tools/index.js';
import { ago, fakeInstance, id, many, type FakeOptions, type Row } from '../helpers/fake-instance.js';

const FLAGS = ['WRITE_ENABLED', 'SCRIPTING_ENABLED', 'NOW_ASSIST_ENABLED'];
const saved = Object.fromEntries(FLAGS.map((f) => [f, process.env[f]]));
beforeEach(() => { for (const f of FLAGS) process.env[f] = 'true'; });
afterEach(() => { for (const f of FLAGS) if (saved[f] === undefined) delete process.env[f]; else process.env[f] = saved[f]; });

const start = (tables: Record<string, Row[]>, opts: FakeOptions = {}) => {
  const f = fakeInstance(tables, opts);
  return { ...f, run: async (tool: string, args: Row = {}): Promise<any> => executeTool(f.client, tool, args) };
};
const X = id(1, 'e');
const ids = (r: any): string[] => (r.records ?? r.acls ?? []).map((x: any) => x.sys_id).sort();

describe('flow runs', () => {
  const runs = [
    { sys_id: id(1), state: 'ERROR', flow: X, sys_created_on: ago(1) }, { sys_id: id(2), state: 'COMPLETE', flow: X, sys_created_on: ago(1) },
    { sys_id: id(3), state: 'IN_PROGRESS', flow: X, sys_created_on: ago(1) }, { sys_id: id(4), state: 'CANCELLED', flow: X, sys_created_on: ago(1) },
  ];
  it.each([['error', 1], ['failed', 1], ['completed', 2], ['running', 3], ['canceled', 4], ['IN_PROGRESS', 3]])('list_flow_executions filters on "%s"', async (status, n) => {
    expect(ids(await start({ sys_flow_context: runs }).run('list_flow_executions', { flow_sys_id: X, status }))).toEqual([id(n)]);
  });
  it('list_flow_executions accepts several states', async () => {
    expect(ids(await start({ sys_flow_context: runs }).run('list_flow_executions', { flow_sys_id: X, status: 'error, complete' }))).toEqual([id(1), id(2)]);
  });
  it('get_flow_error_log returns only failed runs', async () => {
    expect(ids(await start({ sys_flow_context: runs }).run('get_flow_error_log', { flow_sys_id: X }))).toEqual([id(1)]);
  });
});

describe('filters', () => {
  it('list_acls with active still lists the access rules on fields', async () => {
    const acl = [{ sys_id: id(1), name: 'incident', active: 'true' }, { sys_id: id(2), name: 'incident.state', active: 'true' }, { sys_id: id(3), name: 'incident_task', active: 'true' }, { sys_id: id(4), name: 'incident.state', active: 'false' }];
    expect(ids(await start({ sys_security_acl: acl }).run('list_acls', { table: 'incident', active: true }))).toEqual([id(1), id(2)]);
  });
  const cases = [{ sys_id: id(1), account: X, 'account.name': 'Acme', contact: id(7), 'contact.name': 'Ada Example', active: 'true' }, { sys_id: id(2), account: id(2, 'e'), 'account.name': 'Other', contact: id(8), 'contact.name': 'Bo', active: 'true' }];
  it('list_csm_cases finds an account by sys_id', async () => {
    expect(ids(await start({ sn_customerservice_case: cases }).run('list_csm_cases', { account: X }))).toEqual([id(1)]);
  });
  it('list_csm_cases finds a contact by sys_id', async () => {
    expect(ids(await start({ sn_customerservice_case: cases }).run('list_csm_cases', { contact: id(7) }))).toEqual([id(1)]);
  });
  it('list_csm_cases finds an account by name', async () => {
    expect(ids(await start({ sn_customerservice_case: cases }).run('list_csm_cases', { account: 'Acme' }))).toEqual([id(1)]);
  });
  it('get_approval_history finds approvals of a record that is not a task', async () => {
    const rows = [{ sys_id: id(1), sysapproval: '', document_id: X, source_table: 'kb_knowledge', state: 'approved' }, { sys_id: id(2), sysapproval: id(9), document_id: id(9), source_table: 'change_request', state: 'requested' }];
    const r = await start({ sysapproval_approver: rows }).run('get_approval_history', { record: X });
    expect(r.records.map((x: any) => x.source_table)).toEqual(['kb_knowledge']);
  });
});

describe('get_table_schema', () => {
  const tables = {
    sys_db_object: [{ sys_id: id(1), name: 'incident', super_class: id(2), 'super_class.name': 'task', label: 'Incident' }, { sys_id: id(2), name: 'task', super_class: '', 'super_class.name': '', label: 'Task' }],
    sys_dictionary: [
      { sys_id: id(1, 'd'), name: 'incident', element: 'caller_id', column_label: 'Caller', internal_type: 'reference', reference: 'sys_user', mandatory: 'true', display: 'false', max_length: '32', active: 'true' },
      { sys_id: id(2, 'd'), name: 'task', element: 'number', column_label: 'Number', internal_type: 'string', reference: '', mandatory: 'false', display: 'true', max_length: '40', active: 'true' },
    ],
    incident: [{ sys_id: X, caller_id: id(3), number: 'INC0000001' }],
  };
  it('returns types from the dictionary, with inherited columns', async () => {
    const r = await start(tables).run('get_table_schema', { table: 'incident' });
    const by = Object.fromEntries((r.columns ?? r.fields).map((c: any) => [c.element, c]));
    expect(by.caller_id).toMatchObject({ type: 'reference', reference: 'sys_user', mandatory: true });
    expect(by.number).toMatchObject({ type: 'string', inherited_from: 'task' });
  });
});

describe('machine learning risk', () => {
  const change = (n: number, risk: string, type: string, i = 0) => many(n, { risk, type, category: 'Network', state: '3', sys_created_on: ago(20) }, String(i));
  it('ml_predict_change_risk reads risk 2 as high', async () => {
    const r = await start({ change_request: [...change(30, '2', 'normal', 1), ...change(10, '4', 'normal', 2)] }).run('ml_predict_change_risk', { short_description: 'x', type: 'normal' });
    expect(r).toMatchObject({ high_risk_changes: 30, similar_changes_with_risk: 40 });
    expect(JSON.stringify(r)).toContain('75');
  });
  it('ml_predict_change_risk compares with changes like the one given', async () => {
    const rows = [{ sys_id: X, risk: '', type: 'emergency', category: 'Network', state: '-5', sys_created_on: ago(1) }, ...change(10, '2', 'emergency', 1), ...change(90, '4', 'standard', 2)];
    const r = await start({ change_request: rows }).run('ml_predict_change_risk', { change_sys_id: X, sys_id: X });
    expect(r).toMatchObject({ high_risk_changes: 10, similar_changes_with_risk: 10 });
  });
});

describe('get_license_compliance', () => {
  it('calls more use than licenses under-licensed, with the shortfall', async () => {
    const r = await start({ alm_license: [{ sys_id: X, display_name: 'CAD', license_count: '10', license_inuse: '14', rights: '10', allocated: '14' }] }).run('get_license_compliance');
    expect(JSON.stringify(r)).toContain('under-licensed');
    expect(JSON.stringify(r)).toContain('"shortfall":4');
  });
});

describe('data quality, deployments and threat intelligence', () => {
  it('analyze_data_quality finds duplicates', async () => {
    const r = await start({ cmdb_ci: many(1100, (i) => ({ name: i < 2 ? 'web01' : `ci${i}` })) }).run('analyze_data_quality', { table: 'cmdb_ci', duplicate_field: 'name' });
    expect(r.duplicates).toMatchObject({ field: 'name', duplicate_values: 1, records_involved: 2, top: [{ value: 'web01', count: 2 }] });
  });
  it('analyze_data_quality says when a field does not exist', async () => {
    const r = await start({ incident: many(4, { number: 'x' }), sys_db_object: [{ sys_id: id(1), name: 'incident', super_class: '' }], sys_dictionary: [{ sys_id: id(1, 'd'), name: 'incident', element: 'number', display: 'true', internal_type: 'string' }] }).run('analyze_data_quality', { table: 'incident', required_fields: 'colour' });
    expect(r.empty_records).toEqual({ colour: null });
    expect(r.notes.join(' ')).toContain('colour is not a field on incident');
  });
  it('list_deployment_history includes app installs', async () => {
    const r = await start({ sys_update_set: [], sys_store_app: [{ sys_id: X, name: 'Acme App', scope: 'x_acme', version: '1.2.0', install_date: ago(3), update_date: ago(3) }, { sys_id: id(2), name: 'Old', install_date: ago(900), update_date: ago(900) }] }).run('list_deployment_history');
    expect(r.app_install_count).toBe(1);
    expect(r.app_installs[0]).toMatchObject({ name: 'Acme App', version: '1.2.0' });
  });
  it('list_deployment_history says when app installs could not be read', async () => {
    const r = await start({ sys_update_set: [], sys_store_app: [] }, { deny: ['sys_store_app'] }).run('list_deployment_history');
    expect(r.app_installs).toBeNull();
    expect(r.app_installs_note).toContain('could not be read');
  });
  it('get_threat_intelligence adds threat actors and campaigns', async () => {
    const r = await start({ sn_ti_observable: [], sn_ti_stix2_threat_actor: [{ sys_id: X, name: 'Example Bear', aliases: '', description: '' }], sn_ti_stix2_campaign: [] }).run('get_threat_intelligence', { query: 'Bear' });
    expect(r.threat_actors).toHaveLength(1);
    expect(r.campaigns).toEqual([]);
  });
});

describe('send_emergency_broadcast', () => {
  const people = {
    sys_user: [{ sys_id: id(1), user_name: 'ada', email: 'ada@example.com', active: 'true' }, { sys_id: id(2), user_name: 'bo', email: '', active: 'true' }],
    sys_user_group: [{ sys_id: X, name: 'Major Incident' }],
    sys_user_grmember: [{ sys_id: id(1, 'b'), group: X, user: id(3), 'user.active': 'true', 'user.email': 'cy@example.com' }],
  };
  it('sends to the email addresses of users and group members', async () => {
    const s = start(people);
    const r = await s.run('send_emergency_broadcast', { subject: 'S', message: 'M', body: 'M', recipients: `ada,${X},dee@example.com,bo` });
    expect(s.writes).toHaveLength(1);
    expect(s.writes[0]!.body.recipients).toBe('ada@example.com,cy@example.com,dee@example.com');
    expect(r.recipient_count).toBe(3);
    expect(r.unresolved.join(' ')).toContain('bo: the user has no email address');
  });
  it('sends nothing when nobody can be reached', async () => {
    const s = start(people);
    await expect(s.run('send_emergency_broadcast', { subject: 'S', message: 'M', body: 'M', recipients: 'nobody,bo' })).rejects.toThrow(/Nothing was sent/);
    expect(s.writes).toEqual([]);
  });
});

describe('joiner and leaver cases', () => {
  const base = { sys_user: [{ sys_id: X, name: 'Ada Example' }], sn_hr_core_service: [{ sys_id: id(3), name: 'Onboarding and offboarding', value: 'x', active: 'true' }], sn_hr_core_case: [] };
  it.each(['create_onboarding_case', 'create_offboarding_case'])('%s does not assign the case to the manager and says what was not created', async (tool) => {
    const s = start(base);
    const r = await s.run(tool, { employee: id(5), employee_sys_id: id(5), subject_person: id(5), start_date: '2027-01-04', last_day: '2027-01-04', manager: X });
    expect(s.writes).toHaveLength(1);
    expect(s.writes[0]!.body.assigned_to).toBeUndefined();
    expect(s.writes[0]!.body.description).toContain('Manager: Ada Example');
    expect(r.created).toHaveLength(1);
    expect(r.not_created.join(' ')).toContain('none were added by this call');
  });
});
