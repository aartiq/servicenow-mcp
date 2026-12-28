import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { executePromoteToolCall, explainProblem } from '../../src/tools/promote.js';
import type { ServiceNowClient } from '../../src/servicenow/client.js';

const R = 'a'.repeat(32); const P = 'b'.repeat(32); const Q = 'c'.repeat(32); const L = 'd'.repeat(32); const S = 'e'.repeat(32);
const done = { result: { status: '2', status_message: 'done', links: { progress: { id: 'p1' } } } };

function mock(o: { state?: string; open?: number; problems?: any[]; sources?: any[]; existing?: any[]; keepStatus?: boolean } = {}) {
  const statuses = new Map<string, string>(); let committed = false;
  const c = {
    getRecord: vi.fn(async (t: string, id: string) => t === 'sys_update_preview_problem' ? { sys_id: id, status: statuses.get(id) ?? '' }
      : t === 'sys_update_set' ? { sys_id: id, name: 'Local set' }
        : { sys_id: id, name: 'Laptop form', state: committed ? 'committed' : o.state ?? 'previewed', application_name: 'Global', update_set: committed ? L : '' }),
    queryRecords: vi.fn(async (q: any) => ({ count: 0, records: q.table === 'sys_update_set_source' ? o.sources ?? [] : q.table === 'sys_update_preview_problem' ? o.problems ?? [] : /remote_sys_id/.test(q.query ?? '') ? o.existing ?? [] : [] })),
    runStats: vi.fn(async (t: string) => t === 'sys_update_preview_problem' ? [{ stats: { count: String(o.open ?? 0) } }] : [{ stats: { count: '3' }, groupby_fields: [{ field: 'type', value: 'Script Include' }] }]),
    updateRecord: vi.fn(async (_t: string, id: string, f: any) => { if (o.keepStatus !== false) statuses.set(id, f.status); return {}; }),
    apiRequest: vi.fn(async (_m: string, path: string) => { if (path.includes('/commit/')) committed = true; return done; }),
    recordUrl: (t: string, id: string) => `https://x/${t}.do?sys_id=${id}`,
  };
  return c as typeof c & ServiceNowClient;
}
const run = (c: any, n: string, a: any) => executePromoteToolCall(c, n, a);

describe('promoting an update set', () => {
  beforeEach(() => { process.env.WRITE_ENABLED = 'true'; process.env.SCRIPTING_ENABLED = 'true'; });
  afterEach(() => { delete process.env.WRITE_ENABLED; delete process.env.SCRIPTING_ENABLED; });

  it('refuses every step that changes something without the scripting flag, before any call', async () => {
    delete process.env.SCRIPTING_ENABLED;
    const c = mock();
    for (const [n, a] of [['retrieve_update_set', { update_set_id: S }], ['preview_retrieved_update_set', { remote_update_set_id: R }], ['resolve_preview_problem', { problem_ids: [P], decision: 'skip' }], ['commit_retrieved_update_set', { remote_update_set_id: R }], ['back_out_update_set', { update_set_id: L }]] as const) {
      await expect(run(c, n, a)).rejects.toThrow(/SCRIPTING_ENABLED/);
    }
    expect(c.apiRequest).not.toHaveBeenCalled(); expect(c.updateRecord).not.toHaveBeenCalled();
  });

  it('does not commit while a preview problem is open', async () => {
    const c = mock({ open: 2 });
    await expect(run(c, 'commit_retrieved_update_set', { remote_update_set_id: R })).rejects.toThrow(/2 open preview problems.*Nothing was committed/s);
    expect(c.apiRequest).not.toHaveBeenCalled();
  });

  it('does not commit a set that was never previewed, or commit twice', async () => {
    await expect(run(mock({ state: 'loaded' }), 'commit_retrieved_update_set', { remote_update_set_id: R })).rejects.toThrow(/Preview it first/);
    await expect(run(mock({ state: 'committed' }), 'commit_retrieved_update_set', { remote_update_set_id: R })).rejects.toThrow(/already committed/);
  });

  it('commits a clean set and says how to undo it', async () => {
    const c = mock();
    const r = await run(c, 'commit_retrieved_update_set', { remote_update_set_id: R });
    expect(c.apiRequest).toHaveBeenCalledWith('POST', `/api/sn_cicd/update_set/commit/${R}`, {});
    expect(r).toMatchObject({ status: 'successful', state: 'committed', local_update_set_id: L });
    expect(r.undo).toContain(L);
  });

  it('accepts only where ServiceNow offers it', async () => {
    const c = mock({ problems: [
      { sys_id: P, status: '', available_actions: { value: 'x', display_value: 'Accept remote update, Skip remote update' }, remote_update_set: R },
      { sys_id: Q, status: '', description: 'Could not find a record', available_actions: { value: 'y', display_value: 'Skip remote update' }, remote_update_set: R }] });
    const r = await run(c, 'resolve_preview_problem', { problem_ids: [P, Q], decision: 'accept' });
    expect(r.results.map((x: any) => x.result)).toEqual(['accepted', 'refused']);
    expect(c.updateRecord).toHaveBeenCalledTimes(1);
    expect(c.updateRecord).toHaveBeenCalledWith('sys_update_preview_problem', P, { status: 'ignored' });
  });

  it('says so when ServiceNow drops the decision', async () => {
    const c = mock({ keepStatus: false, problems: [{ sys_id: P, status: '', available_actions: '', remote_update_set: R }] });
    const r = await run(c, 'resolve_preview_problem', { problem_ids: [P], decision: 'skip' });
    expect(r.results[0].result).toBe('not saved');
  });

  it('explains how to add an Update Source when there is none', async () => {
    const c = mock();
    await expect(run(c, 'retrieve_update_set', { update_set_id: S })).rejects.toThrow(/Update Sources > New/);
    expect(c.apiRequest).not.toHaveBeenCalled();
  });

  it('asks which source when there are several, and does not retrieve twice', async () => {
    expect((await run(mock({ sources: [{ sys_id: P, name: 'Dev' }, { sys_id: Q, name: 'Test' }] }), 'retrieve_update_set', { update_set_id: S })).status).toBe('choose_source');
    const c = mock({ existing: [{ sys_id: R, name: 'Laptop form', state: 'loaded' }] });
    expect(await run(c, 'retrieve_update_set', { update_set_id: S })).toMatchObject({ status: 'already_here', remote_update_set_id: R });
    expect(c.apiRequest).not.toHaveBeenCalled();
  });

  it('marks a previewed set without open problems as ready', async () => {
    expect(await run(mock(), 'get_update_set_preview', { remote_update_set_id: R })).toMatchObject({ ready_to_commit: true, open_problems: 0, changes_total: 3 });
    expect(await run(mock({ state: 'loaded' }), 'get_update_set_preview', { remote_update_set_id: R })).toMatchObject({ ready_to_commit: false });
  });

  it('refuses ids that could change the query', async () => {
    await expect(run(mock(), 'get_update_set_preview', { remote_update_set_id: 'x^ORstate=loaded' })).rejects.toThrow(/sys_id/);
  });
});

describe('explainProblem', () => {
  it('reads the common ServiceNow messages', () => {
    expect(explainProblem({ description: 'Could not find a table field (cmdb_ci.u_x) referenced in this update' }).meaning).toMatch(/field that does not exist/);
    expect(explainProblem({ description: 'Could not find a record in sys_x for column y referenced in this update, but did find it in another uncommitted update set' }).why).toMatch(/other update set first/);
    expect(explainProblem({ description: 'Could not find a record in sys_x for column y referenced in this update', missing_item_table: 'sys_x' }).meaning).toMatch(/in sys_x/);
    expect(explainProblem({ description: "Cannot commit Update Set because: Update scope id 'a' is different than update set scope id 'b'" }).meaning).toMatch(/different application/);
    expect(explainProblem({ description: 'Found a local update that is newer than this one' }).suggestion).toBe('fix first');
  });
});
