import { describe, it, expect, vi } from 'vitest';
import { AUDIT_CHECKS, executeInstanceAuditToolCall as run, firstMonth } from '../../src/tools/instance-audit.js';

const base = (o: any = {}) => ({ instanceUrl: 'https://x', recordUrl: (t: string, id: string) => `https://x/${t}/${id}`, runStats: vi.fn(async (_t: string, o2: any) => (o2?.groupBy ? [] : [{ stats: { count: '0' } }])), queryRecords: vi.fn(async () => ({ count: 0, records: [] })), ...o }) as any;
const row = (count: number, ...g: Array<[string, string]>) => ({ stats: { count: String(count) }, groupby_fields: g.map(([field, value]) => ({ field, value })) });

describe('get_instance_audit', () => {
  it('is fine on an empty instance', async () => {
    const r = await run(base(), 'get_instance_audit', {});
    expect(r.checks).toHaveLength(AUDIT_CHECKS.length); expect(r.checks.every((c: any) => c.status === 'ok')).toBe(true);
  });
  it('never reports a table it could not read as fine', async () => {
    const r = await run(base({ runStats: vi.fn(async () => { throw new Error('User Not Authorized'); }), queryRecords: vi.fn(async () => { throw new Error('Invalid table x'); }) }), 'get_instance_audit', {});
    expect(r.checks.every((c: any) => c.status === 'not_available')).toBe(true);
    expect(r.summary).toContain('0 fine');
  });
  it('reads grouped rows by field name, not by position', async () => {
    const c = base({ runStats: vi.fn(async () => [row(7, ['state', 'WAITING'], ['name', 'Order flow'])]) });
    const r = await run(c, 'get_instance_audit', { checks: ['stalled_flows'] });
    expect(r.checks[0].items[0]).toEqual({ flow: 'Order flow', state: 'waiting', runs: 7 });
  });
  it('judges the emergency share only with enough changes', async () => {
    const at = async (e: number, n: number) => (await run(base({ runStats: vi.fn(async () => [row(e, ['type', 'emergency']), row(n, ['type', 'normal'])]) }), 'get_instance_audit', { checks: ['emergency_changes'] })).checks[0].status;
    expect(await at(1, 5)).toBe('ok'); expect(await at(3, 12)).toBe('attention'); expect(await at(1, 30)).toBe('ok');
  });
  it('ranks slow work by total cost and flags only what is slow and frequent', async () => {
    const f = (value: string) => ({ value, display_value: value });
    const c = base({ queryRecords: vi.fn(async (q: any) => ({ records: q.table === 'sys_script_pattern'
      ? [{ sys_id: f('a'), label: f('sys_script:Slow rule'), script_source: { value: 'x', display_value: 'Business Rule: Slow rule' }, average: f('2000'), count: f('50') }, { sys_id: f('b'), label: f('Rare'), average: f('9000'), count: f('2') }]
      : q.table === 'sys_transaction_pattern' ? [{ sys_id: f('c'), url: f('/incident_list.do'), average: f('3000'), count: f('400') }] : [] })) });
    const r = (await run(c, 'get_instance_audit', { checks: ['slow_work'] })).checks[0];
    expect(r.status).toBe('attention');
    expect(r.items.map((x: any) => x.what)).toEqual(['/incident_list.do', 'Business Rule: Slow rule']);
  });
  it('names the systems that keep failing, who calls them and why, and never prints the address', async () => {
    const f = (value: string, display_value = value) => ({ value, display_value });
    const c = base({
      runStats: vi.fn(async () => [row(90, ['hostname', 'api.example.com'], ['response_status', '200']), row(40, ['hostname', 'api.example.com'], ['response_status', '401']), row(2, ['hostname', 'other.example.com'], ['response_status', '-1']), row(500, ['hostname', 'fine.example.com'], ['response_status', '201'])]),
      queryRecords: vi.fn(async () => ({ records: [{ sys_id: f('a'), sys_created_on: f('2026-12-29 02:28:06'), method: f('GET'), transaction_name: f('Pull results - '), source_record: f('UNKNOWN') }] })),
    });
    const r = (await run(c, 'get_instance_audit', { checks: ['failing_integrations'] })).checks[0];
    expect(r).toMatchObject({ status: 'attention', summary: '42 calls to 2 other systems failed in the last 7 days.' });
    expect(r.items).toEqual([{ host: 'api.example.com', failed_calls: 40, all_calls: 130, answer: 'HTTP 401', meaning: expect.stringContaining('refused the sign-in'), called_by: 'Pull results', last_failure: '2026-12-29 02:28:06', url: 'https://x/sys_outbound_http_log/a' }]);
    expect(c.queryRecords.mock.calls[0][0].fields).not.toMatch(/url|path|query|body|headers/);
  });
  it('shows where the time went, costliest kind first', async () => {
    const t = (type: string, count: number, sum: Record<string, string>) => ({ ...row(count, ['type', type]), stats: { count: String(count), sum } });
    const c = base({ runStats: vi.fn(async () => [t('rest', 100, { response_time: '10000', sql_time: '2500' }), t('scheduler', 10, { response_time: '90000', sql_time: '45000', business_rule_time: '9000' })]) });
    const day = (await run(c, 'get_instance_audit', { checks: ['slow_work'] })).checks[0].last_24_hours;
    expect(day.by_kind.map((k: any) => [k.kind, k.average_ms, k.share_of_time.database])).toEqual([['scheduler', 9000, '50%'], ['rest', 100, '25%']]);
  });
  it('refuses an unknown check', async () => { await expect(run(base(), 'get_instance_audit', { checks: ['x'] })).rejects.toThrow('Unknown check'); });
});

describe('get_product_usage', () => {
  it('counts people once per application and lists licensed products nobody touched', async () => {
    const use = (app: string, id: string, user: string) => row(1, ['app_id', id], ['app_name', app], ['app_type', 'ServiceNow'], ['user', user]);
    const c = base({
      runStats: vi.fn(async () => [use('Approvals', 'com.a', 'one'), use('Approvals', 'com.a.old', 'one'), use('Approvals', 'com.a', 'two')]),
      queryRecords: vi.fn(async (q: any) => ({ records: q.table === 'v_plugin' ? [{ id: 'com.a', name: 'Approvals', license_model: 'capacity' }, { id: 'com.b', name: 'Unused', license_model: 'capacity' }, { id: 'com.c', name: 'Free', license_model: 'none' }]
        : q.table === 'license_details' ? [{ name: 'ITSM', count: '100', allocated: '40' }] : [] })),
    });
    const r = await run(c, 'get_product_usage', {});
    expect(r.used_applications.list).toEqual([{ app: 'Approvals', kind: 'ServiceNow', people: 2 }]);
    expect(r.licensed_without_activity.list.map((x: any) => x.product)).toEqual(['Unused']);
    expect(r.allocations.unused_first[0]).toMatchObject({ purchased: 100, allocated: 40, unused: 60 });
  });
  it('does not call everything unused when there is no usage data', async () => {
    const c = base({ queryRecords: vi.fn(async (q: any) => ({ records: q.table === 'v_plugin' ? [{ id: 'com.b', name: 'B', license_model: 'capacity' }] : [] })) });
    expect((await run(c, 'get_product_usage', {})).licensed_without_activity).toMatchObject({ count: null, note: expect.stringContaining('Cannot be worked out') });
  });
  it('counts the current month in the period', () => { expect(firstMonth(3, new Date('2027-01-15'))).toBe('2026-11'); expect(firstMonth(1, new Date('2027-01-15'))).toBe('2027-01'); });
});
