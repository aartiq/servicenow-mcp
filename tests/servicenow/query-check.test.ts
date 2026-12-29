import { afterEach, describe, expect, it, vi } from 'vitest';
import { queryFields } from '../../src/servicenow/query-check.js';
import { ServiceNowClient } from '../../src/servicenow/client.js';
import { executeTool } from '../../src/tools/index.js';

afterEach(() => vi.unstubAllGlobals());

let n = 0;
/** A stand-in that treats unknown fields the way ServiceNow does: it ignores them. */
function instance(row: Record<string, unknown> | undefined, hidden: string[] = []) {
  const urls: URL[] = [];
  vi.stubGlobal('fetch', vi.fn(async (u: string) => {
    const url = new URL(String(u)); urls.push(url);
    const reply = (result: unknown) => new Response(JSON.stringify({ result }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.pathname.includes('/stats/')) return reply({ stats: { count: '73' } });
    const test = /^(\S+)ISEMPTY\^\1ISNOTEMPTY$/.exec(url.searchParams.get('sysparm_query') ?? '');
    if (test) return reply(test[1]! in (row ?? {}) ? [] : [{ sys_id: '1' }]);
    if (!row) return reply([]);
    const fields = url.searchParams.get('sysparm_fields')?.split(',');
    return reply([Object.fromEntries(Object.entries(row).filter(([k]) => !hidden.includes(k) && (!fields || fields.includes(k))))]);
  }));
  const client = new ServiceNowClient({ instanceUrl: `https://acme${++n}.service-now.com`, authMethod: 'basic', basic: { username: 'u', password: 'p' } } as never);
  return { client, urls };
}
const incident = { sys_id: '1', number: 'INC1', priority: '1', active: 'true', short_description: 'x', 'assignment_group.name': 'Network' };

describe('fields named in a query', () => {
  it('finds the fields and leaves values, sorting words and plain text alone', () => {
    expect(queryFields('active=true^ORpriorityIN1,2^NQassignment_group.nameLIKEnet^sys_created_on>=javascript:gs.daysAgo(7)^ORDERBYDESCnumber^EQ')).toEqual(['active', 'priority', 'assignment_group.name', 'sys_created_on', 'number']);
    expect(queryFields('short_descriptionLIKEa^^b=c^123TEXTQUERY321=vpn^RLQUERYtask_sla.task,>=1^has_breached=true^ENDRLQUERY')).toEqual(['short_description']);
    for (const text of ['iPhone is broken', 'macOS update', 'vpn', 'reset my password', '']) expect(queryFields(text)).toEqual([]);
  });

  it('refuses a list, a count and a sort that ServiceNow would get wrong, and names the likely field', async () => {
    const { client } = instance(incident);
    await expect(executeTool(client, 'query_records', { table: 'incident', query: 'active=true^prioritee=1' })).rejects.toThrow(/"prioritee" \(did you mean priority\?\) on incident/);
    await expect(executeTool(client, 'get_table_record_count', { table: 'incident', query: 'active=true^prioritee=1' })).rejects.toThrow(/prioritee/);
    await expect(executeTool(client, 'query_records', { table: 'incident', orderBy: '-openedat' })).rejects.toThrow(/openedat/);
    await expect(executeTool(client, 'query_records', { table: 'incident', query: 'assignment_group.nmae=Network' })).rejects.toThrow(/assignment_group\.nmae/);
  });

  it('lets a right query through and asks about its fields only once', async () => {
    const { client, urls } = instance(incident);
    const run = () => executeTool(client, 'query_records', { table: 'incident', query: 'active=true^assignment_group.name=Network', orderBy: '-number' });
    expect((await run()).count).toBe(1);
    const first = urls.length;
    await run();
    expect([first, urls.length]).toEqual([2, 3]);
  });

  it('does not refuse a real field this user cannot read, or anything on an empty table', async () => {
    const hidden = instance(incident, ['priority']);
    expect((await executeTool(hidden.client, 'query_records', { table: 'incident', query: 'priority=1' })).count).toBe(1);
    const empty = instance(undefined);
    expect((await executeTool(empty.client, 'query_records', { table: 'incident', query: 'nonsense=1' })).count).toBe(0);
  });
});
