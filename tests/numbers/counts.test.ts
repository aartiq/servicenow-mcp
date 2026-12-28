/** The helpers every total and long list goes through. */
import { describe, it, expect } from 'vitest';
import { countIn, countRecords, hasMore, inQueries, laneCount, queryAll, queryIn, softAll, totalBehind, tryCount } from '../../src/utils/counts.js';
import { fakeInstance, id, many } from '../helpers/fake-instance.js';

describe('counts', () => {
  it('countRecords counts past the page limit and ignores sorting', async () => {
    const f = fakeInstance({ incident: many(3500, (i) => ({ active: i < 3000 ? 'true' : 'false' })) });
    expect(await countRecords(f.client, 'incident', 'active=true^ORDERBYnumber')).toBe(3000);
    expect(f.requests.at(-1)).not.toContain('ORDERBY');
  });
  it('countRecords throws and tryCount explains when the read is refused', async () => {
    const f = fakeInstance({ incident: many(3) }, { denyStats: ['incident'] });
    await expect(countRecords(f.client, 'incident')).rejects.toThrow();
    const r = await tryCount(f.client, 'incident');
    expect(r.count).toBeNull();
    expect(r.error).toContain('incident could not be counted');
  });
  it('countRecords throws when the answer holds no count', async () => {
    const f = fakeInstance({ incident: [] });
    f.client.runStats = (async () => []) as any;
    await expect(countRecords(f.client, 'incident')).rejects.toThrow(/did not return a record count/);
  });
  it('totalBehind only counts when there is more than the page, and says "at least" when refused', async () => {
    const f = fakeInstance({ incident: many(30) }, { denyStats: ['incident'] });
    expect(await totalBehind(f.client, 'incident', '', { count: 30, has_more: false }, 30)).toBe(30);
    expect(await totalBehind(f.client, 'incident', '', { count: 10, has_more: true }, 10)).toMatch(/^at least 10 \(/);
  });
  it('hasMore treats a full page as more only when ServiceNow does not say', () => {
    expect(hasMore(10, 10)).toBe(true);
    expect(hasMore({ count: 10, has_more: false }, 10)).toBe(false);
    expect(hasMore(1000, 5000)).toBe(true);
  });
  it('laneCount names a refused or missing table', async () => {
    const f = fakeInstance({});
    expect(await laneCount(f.client, 't', '', { records: [], note: 't: not available on this instance' }, 10)).toBe('not available');
    expect(await laneCount(f.client, 't', '', { records: [], note: 't: User Not Authorized' }, 10)).toBe('no access');
  });
});

describe('long lists', () => {
  it('queryAll reads every page once and says when it stopped early', async () => {
    const f = fakeInstance({ incident: many(2500, { active: 'true' }) });
    const all = await queryAll(f.client, { table: 'incident', query: 'active=true' }, 10_000);
    expect(new Set(all.records.map((r) => r.sys_id)).size).toBe(2500);
    expect(all.truncated).toBe(false);
    expect(await queryAll(f.client, { table: 'incident' }, 1500)).toMatchObject({ truncated: true });
  });
  it('softAll notes a list cut short', async () => {
    const f = fakeInstance({ incident: many(30) });
    expect((await softAll(f.client, { table: 'incident' }, 20)).note).toContain('only the first 20 rows were read');
  });
  it('queryIn and countIn split long id lists into queries the client accepts', async () => {
    const ids = many(500).map((r) => r.sys_id);
    const f = fakeInstance({ task: many(1500, (i) => ({ parent: id(i % 500), active: 'true' }), 'b') });
    expect(inQueries('parent', ids, 'active=true').every((q) => q.length <= 4000 && q.endsWith('^active=true'))).toBe(true);
    expect((await queryIn(f.client, { table: 'task', query: 'active=true' }, 'parent', ids, 10_000)).records).toHaveLength(1500);
    expect(await countIn(f.client, 'task', 'parent', ids)).toBe(1500);
  });
});
