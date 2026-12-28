import { describe, it, expect, vi, afterEach } from 'vitest';
import { ServiceNowClient } from '../../src/servicenow/client.js';
import { executeTool } from '../../src/tools/index.js';

/** updateRecord flags fields whose value didn't come back, but journal fields always read back empty. */
const mk = () => new ServiceNowClient({
  instanceUrl: 'https://example.service-now.com',
  authMethod: 'basic', basic: { username: 'a', password: 'b' },
  maxRetries: 0,
});
const reply = (result: Record<string, unknown>) =>
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ result }), { status: 200, headers: { 'content-type': 'application/json' } })));

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('updateRecord write verification', () => {
  it('does not warn for work notes and comments, which always read back empty', async () => {
    process.env.NOWAIKIT_SKIP_MANDATORY_CHECK = 'true';
    reply({ sys_id: 'a'.repeat(32), work_notes: '', comments: '', state: '2' });
    const r: any = await mk().updateRecord('incident', 'a'.repeat(32), { work_notes: 'Rollback starting', comments: 'Update for the caller', state: '2' });
    expect(r._write_warning).toBeUndefined();
  });

  it('still warns when an ordinary field was discarded', async () => {
    process.env.NOWAIKIT_SKIP_MANDATORY_CHECK = 'true';
    reply({ sys_id: 'a'.repeat(32), work_notes: '', state: '1' });
    const r: any = await mk().updateRecord('incident', 'a'.repeat(32), { work_notes: 'note', state: '2' });
    expect(r._write_warning).toMatch(/state/);
    expect(r._write_warning).not.toMatch(/work_notes/);
  });
});

describe('createRecord write verification', () => {
  const ID = 'a'.repeat(32);
  const REF = 'b'.repeat(32);
  const ref = (value: string) => ({ link: `https://example.service-now.com/api/now/table/x/${value}`, value });
  /** Answers the write with `back`, the dictionary with `types`, and the display read with `shown`. */
  const answer = (back: Record<string, unknown>, types: Record<string, string> = {}, shown: Record<string, unknown> = {}) => {
    process.env.NOWAIKIT_SKIP_MANDATORY_CHECK = 'true';
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string, init?: RequestInit) => {
      const path = new URL(String(u)).pathname;
      calls.push(`${init?.method || 'GET'} ${path}`);
      const result = init?.method === 'POST' ? { sys_id: ID, sys_created_on: '2026-12-28 10:00:00', ...back }
        : path.endsWith('/sys_dictionary') ? Object.entries({ sys_created_on: 'glide_date_time', ...types }).map(([element, t]) => ({ element, internal_type: { value: t } }))
          : path.endsWith('/sys_db_object') ? [] : shown;
      return new Response(JSON.stringify({ result }), { status: init?.method === 'POST' ? 201 : 200, headers: { 'content-type': 'application/json' } });
    }));
    return calls;
  };
  const create = async (fields: Record<string, unknown>) => (await mk().createRecord('incident', fields) as any)._write_warning as string | undefined;

  it('makes no extra call when everything was saved, however it is written', async () => {
    const calls = answer({ short_description: 'x', description: 'a\nb', active: 'true', reassignment_count: '2', opened_at: '2026-12-01 00:00:00', due: '2026-12-31 10:00:00', caller_id: ref(REF), work_notes: '', opened_by: ref(REF), category: 'inquiry' });
    expect(await create({ short_description: 'x  ', description: 'a\r\nb', active: 1, reassignment_count: '2.0', opened_at: '2026-12-01', due: '2026-12-31T10:00:00Z', caller_id: REF, work_notes: 'n', opened_by: 'javascript:gs.getUserID()', category: '' })).toBeUndefined();
    expect(calls).toHaveLength(1);
  });

  it('accepts names and labels, and fields that never read back', async () => {
    answer({ caller_id: ref(REF), impact: '1', pin: '****', log: '' }, { caller_id: 'reference', impact: 'integer', pin: 'password2', log: 'journal' }, { caller_id: { value: REF, display_value: 'Ann Lee' }, impact: { value: '1', display_value: '1 - High' } });
    expect(await create({ caller_id: 'ann lee', impact: '1 - High', pin: '1234', log: 'text' })).toBeUndefined();
  });

  it('reports a replaced value, a reference to nothing and an unknown field', async () => {
    answer({ priority: '5', cmdb_ci: ref('No such ci') }, { priority: 'integer' }, { priority: { value: '5', display_value: '5 - Planning' }, cmdb_ci: { value: 'No such ci', display_value: '' } });
    const w = await create({ priority: '1', cmdb_ci: 'No such ci', bogus: 'v' });
    expect(w).toMatch(/^Requested value\(s\) not reflected after the write for: priority \(now "5"\), cmdb_ci \(no matching record\), bogus \(no such field on incident\)\./);
  });

  it('reaches the reply of a tool that builds its own', async () => {
    process.env.WRITE_ENABLED = 'true';
    answer({ number: 'INC1', impact: '3' }, { impact: 'integer' }, { impact: { value: '3', display_value: '3 - Low' } });
    const r: any = await executeTool(mk(), 'bulk_create_records', { table: 'incident', records: [{ impact: '1' }] });
    delete process.env.WRITE_ENABLED;
    expect(r._write_warning).toMatch(/impact \(now "3"\)/);
  });
});

describe('writes that time out', () => {
  it('reads the record back and says the update may have committed, instead of UPDATE_FAILED', async () => {
    process.env.NOWAIKIT_SKIP_MANDATORY_CHECK = 'true';
    const abort = Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init?: RequestInit) => {
      if ((init?.method || 'GET') === 'PATCH') throw abort;
      return new Response(JSON.stringify({ result: { sys_id: 'a'.repeat(32), state: '3' } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));
    await expect(mk().updateRecord('change_request', 'a'.repeat(32), { state: '3' })).rejects.toMatchObject({
      code: 'WRITE_UNCONFIRMED',
      message: expect.stringMatching(/appears to have committed/),
    });
  });

  it('gives writes a longer timeout than reads by default', () => {
    const c: any = mk();
    expect(c.writeTimeoutMs).toBeGreaterThanOrEqual(120000);
    expect(c.requestTimeoutMs).toBe(30000);
  });
});
