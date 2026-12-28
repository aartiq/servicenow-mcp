/** CMDB and Performance Analytics tools read the columns ServiceNow has. */
import { describe, it, expect } from 'vitest';
import { allTiers, id, tool, X } from './harness.js';
import { ago } from '../helpers/fake-instance.js';

allTiers();

describe('CIs that are out of use', () => {
  const ci = (n: number, install_status: string, operational_status: string) => ({ sys_id: id(n), name: 'srv', install_status, operational_status, sys_updated_on: ago(400) });
  const cmdb_ci = [ci(1, '1', '1'), ci(2, '1', '1'), ci(3, '7', '1'), ci(4, '100', '1'), ci(5, '1', '6')];
  it('cmdb_find_duplicates leaves out retired and absent CIs', async () => {
    const { r } = await tool('cmdb_find_duplicates', { match_fields: ['name'] }, { cmdb_ci });
    expect(r.duplicates[0].records.map((x: any) => x.sys_id)).toEqual([id(1), id(2)]);
  });
  it('cmdb_find_orphans leaves them out too', async () => {
    expect((await tool('cmdb_find_orphans', {}, { cmdb_ci, cmdb_rel_ci: [] })).r.orphan_count).toBe(2);
  });
  it('cmdb_find_stale leaves out CIs with install status Retired', async () => {
    const { r } = await tool('cmdb_find_stale', {}, { cmdb_ci });
    expect(r.stale_cis.map((x: any) => x.sys_id)).toEqual([id(1), id(2), id(4)]);
  });
});

it('cmdb_services_for_ci returns the service of a service map', async () => {
  const { r } = await tool('cmdb_services_for_ci', { ci: X }, { svc_ci_assoc: [{ ci_id: X, 'ci_id.name': 'srv', service_id: id(7), 'service_id.name': 'Mail' }], cmdb_rel_ci: [] });
  expect(r.services).toMatchObject([{ cmdb_ci_service: id(7), 'cmdb_ci_service.name': 'Mail' }]);
});

it('suggest_ci_class searches names, labels and class descriptions', async () => {
  const tables = {
    sys_db_object: [{ sys_id: id(1), name: 'cmdb_ci_linux_server', label: 'Linux Server', super_class: '' }, { sys_id: id(2), name: 'cmdb_ci_lb', label: 'Load Balancer', super_class: '' }],
    cmdb_class_info: [{ class: 'cmdb_ci_lb', description: 'Spreads traffic, for example an ADC' }],
  };
  expect((await tool('suggest_ci_class', { keyword: 'linux server' }, tables)).r.suggested_classes).toMatchObject([{ name: 'cmdb_ci_linux_server', description: null }]);
  expect((await tool('suggest_ci_class', { keyword: 'traffic' }, tables)).r.suggested_classes).toMatchObject([{ name: 'cmdb_ci_lb', description: expect.stringContaining('ADC') }]);
});

describe('Performance Analytics', () => {
  const score = (n: number, start_at: string, value: string, element = '') => ({ sys_id: id(n), indicator: X, start_at, value, element, breakdown: element ? id(50) : '', breakdown_level2: '' });
  const tables = {
    pa_indicators: [{ sys_id: X, name: 'Open incidents', unit: '', direction: '2' }],
    pa_scores: [score(1, '20260101', '10'), score(2, '20260102', '12'), score(3, '20260102', '5', id(61)), score(4, '20260102', '7', id(62)), score(5, '20260101', '9', id(61))],
    pa_breakdowns: [{ sys_id: id(50), name: 'Priority', type: '1', facts_table: 'incident', field: 'priority' }],
  };
  it('get_pa_scorecard returns the latest overall score, not one of a breakdown', async () => {
    expect((await tool('get_pa_scorecard', { indicator_sys_id: X }, tables)).r).toMatchObject({ current_value: '12', previous_value: '10', trend: 'up', last_collected: '2026-01-02' });
  });
  it('get_pa_scorecard returns a score per breakdown element, or one element', async () => {
    const { r } = await tool('get_pa_scorecard', { indicator_sys_id: X, breakdown_sys_id: id(50) }, tables);
    expect(r.elements).toMatchObject([{ element: id(61), value: '5', previous_value: '9', trend: 'down' }, { element: id(62), value: '7', previous_value: null }]);
    expect((await tool('get_pa_scorecard', { indicator_sys_id: X, breakdown_sys_id: id(61) }, tables)).r).toMatchObject({ current_value: '5', previous_value: '9' });
  });
  it('get_pa_scorecard limits to a period', async () => {
    expect((await tool('get_pa_scorecard', { indicator_sys_id: X, period: 'last_7_days' }, { ...tables, pa_scores: [score(1, '20200101', '10')] })).r.current_value).toBe('N/A');
  });
  it('get_pa_time_series filters and labels by the score date', async () => {
    const { r } = await tool('get_pa_time_series', { indicator_sys_id: X, start_date: '2026-01-02' }, tables);
    expect(r.records).toMatchObject([{ value: '12', date: '2026-01-02' }]);
  });
  it('list_pa_breakdowns returns the table, and list_pa_indicators says what it cannot filter on', async () => {
    expect((await tool('list_pa_breakdowns', {}, tables)).r.records).toMatchObject([{ table: 'incident' }]);
    const { r } = await tool('list_pa_indicators', { category: 'x' }, tables);
    expect(r.records).toHaveLength(1);
    expect(r.note).toContain('no category');
  });
});
