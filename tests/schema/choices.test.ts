/** Words people use for a state, type or priority become the value ServiceNow stores. */
import { describe, it, expect } from 'vitest';
import { storedChoice } from '../../src/utils/choices.js';
import { fakeInstance } from '../helpers/fake-instance.js';
import { allTiers, id, tool, X } from './harness.js';

allTiers();
const choice = (name: string, element: string, value: string, label: string) => ({ name, element, value, label, inactive: 'false', language: 'en' });
const sys_choice = [
  choice('sn_hr_core_case', 'state', '18', 'Work in Progress'), choice('sn_hr_core_case', 'state', '3', 'Closed Complete'),
  choice('task', 'state', '2', 'Work in Progress'), choice('sn_risk_risk', 'state', 'monitor', 'Monitor'), choice('sys_data_source', 'type', 'JDBC', 'JDBC'),
  choice('change_request', 'risk', '2', 'High'), choice('change_request', 'risk', '4', 'Low'), choice('task', 'priority', '1', '1 - Critical'),
  choice('pm_project', 'state', '-5', 'Pending'), choice('asmt_metric_type', 'evaluation_method', 'quiz', 'Quiz'),
];

describe('storedChoice', () => {
  const run = (given: string, tables = ['sn_hr_core_case', 'task']) => storedChoice(fakeInstance({ sys_choice }).client, tables, 'state', given);
  it('accepts a label, however it is written, and prefers the nearest table', async () => {
    expect(await run('work_in_progress')).toBe('18');
    expect(await run('Work in progress', ['pm_task', 'task'])).toBe('2');
    expect(await run('18')).toBe('18');
  });
  it('names the choices when there is no match, and passes the input on when they cannot be read', async () => {
    await expect(run('lost')).rejects.toThrow(/Work in Progress \(18\), Closed Complete \(3\)/);
    expect(await storedChoice(fakeInstance({ sys_choice }, { deny: ['sys_choice'] }).client, ['task'], 'state', 'lost')).toBe('lost');
  });
});

it('list_hr_cases and list_hr_tasks understand open, closed and state names', async () => {
  const row = (n: number, state: string, active: string) => ({ sys_id: id(n), state, active, parent: X, 'subject_person.user_name': 'ann', subject_person: id(40 + n) });
  const rows = [row(1, '18', 'true'), row(2, '3', 'false'), row(3, '10', 'true')];
  const cases = async (args: any) => (await tool('list_hr_cases', args, { sys_choice, sn_hr_core_case: rows })).r.records.map((r: any) => r.sys_id);
  expect(await cases({ state: 'open' })).toEqual([id(1), id(3)]);
  expect(await cases({ state: 'work_in_progress' })).toEqual([id(1)]);
  expect(await cases({ subject_person: id(42) })).toEqual([id(2)]);
  expect((await tool('list_hr_tasks', { hr_case_sysid: X, state: 'closed' }, { sys_choice, sn_hr_core_task: rows })).r.count).toBe(1);
});

it.each([
  ['list_grc_risks', { state: 'Monitor' }, 'sn_risk_risk', { state: 'monitor' }, { state: 'draft' }],
  ['list_data_sources', { type: 'jdbc' }, 'sys_data_source', { type: 'JDBC', name: 'a' }, { type: 'File', name: 'b' }],
])('%s finds records by the word for a choice', async (name, args, table, match, other) => {
  const { r } = await tool(name, args, { sys_choice, [table]: [{ sys_id: id(1), ...match }, { sys_id: id(2), ...other }] });
  expect(r.records.map((x: any) => x.sys_id)).toEqual([id(1)]);
});

it('list_deployments finds successful and running deployments', async () => {
  const run = (n: number, result: string) => ({ sys_id: id(n), result, 'orchestration_task.step.type': 'prod_deploy' });
  const sn_devops_task_execution = [run(1, 'successful'), run(2, 'building'), run(3, 'failed')];
  for (const [state, n] of [['success', 1], ['in_progress', 2], ['failed', 3]] as const) {
    const { requests } = await tool('list_deployments', { state }, { sn_devops_task_execution });
    expect(requests.join(' ')).toContain({ 1: 'result=successful', 2: 'resultINpending,building,validating', 3: 'result=failed' }[n]);
  }
});

it('create_change_request, create_project, create_survey and advance_hr_case store the value, not the word', async () => {
  const body = async (name: string, args: any) => (await tool(name, args, { sys_choice, chg_model: [] })).writes[0]!.body;
  expect(await body('create_change_request', { short_description: 'a', type: 'normal', risk: 'High', priority: '1 - Critical' })).toMatchObject({ risk: '2', priority: '1' });
  expect(await body('create_project', { short_description: 'a', state: 'pending' })).toMatchObject({ state: '-5' });
  expect(await body('create_survey', { name: 'a', type: 'Quiz' })).toMatchObject({ evaluation_method: 'quiz' });
  expect(await body('advance_hr_case', { case: X, state: 'Closed Complete' })).toMatchObject({ state: '3' });
  const f = fakeInstance({ sys_choice, chg_model: [] });
  await expect(tool('create_change_request', { short_description: 'a', type: 'normal', risk: 'Scary' }, f.tables)).rejects.toThrow(/Nothing was changed/);
});

it('find_artifact finds a UI policy by its description, which is its name', async () => {
  const sys_ui_policy = [{ sys_id: id(1), short_description: 'Hide VIP fields', active: 'true' }, { sys_id: id(2), short_description: 'Other', active: 'true' }];
  expect((await tool('find_artifact', { name: 'VIP', type: 'ui_policy' }, { sys_ui_policy })).r.artifacts).toMatchObject([{ name: 'Hide VIP fields' }]);
});
