import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { executeCatalogTestToolCall as run, refuseOrder } from '../../src/tools/catalog-test.js';

const I = 'a'.repeat(32); const R = 'b'.repeat(32); const T = 'c'.repeat(32);
const args = { item_id: I, is_test_instance: true, wait_seconds: 0 };
function client(o: any = {}) {
  return { instanceName: 'nowhere', instanceUrl: 'https://x', recordUrl: (t: string, id: string) => `https://x/${t}/${id}`,
    getRecord: vi.fn(async () => ({ sys_id: I, name: 'Cable', active: o.active ?? 'true', flow_designer_flow: 'Item flow' })),
    apiRequest: vi.fn(async () => { if (o.orderError) throw new Error(o.orderError); return { result: { request_id: R, request_number: 'REQ1' } }; }),
    updateRecord: vi.fn(async () => ({})),
    queryRecords: vi.fn(async (q: any) => ({ records: q.table === 'item_option_new' ? [{ name: 'why', question_text: 'Reason' }, { name: 'who', question_text: 'For' }] : q.table === 'sc_req_item' ? [{ sys_id: T, number: 'RITM1', cat_item: 'Cable', state: 'Open' }] : o[q.table] ?? [] })) } as any;
}
describe('test_catalog_order', () => {
  beforeEach(() => {
    process.env.WRITE_ENABLED = 'true';
    // The waits are for a real instance. Here they pass at once.
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void) => { queueMicrotask(fn); return 0; }) as any);
  });
  afterEach(() => { delete process.env.WRITE_ENABLED; vi.restoreAllMocks(); });
  it('never orders on production, and asks when the connection has no label', () => {
    expect(refuseOrder('production', true)).toContain('labelled production');
    expect(refuseOrder(undefined, undefined)).toContain('could be production');
    expect(refuseOrder(undefined, true)).toBeNull(); expect(refuseOrder('dev', undefined)).toBeNull();
  });
  it('places no order when it refuses', async () => {
    const c = client();
    await expect(run(c, 'test_catalog_order', { item_id: I })).rejects.toThrow('Nothing was ordered');
    await expect(run(client({ active: 'false' }), 'test_catalog_order', args)).rejects.toThrow('not active');
    expect(c.apiRequest).not.toHaveBeenCalled();
  });
  it('names the mandatory variables that are missing', async () => {
    await expect(run(client({ orderError: 'Mandatory Variables are required' }), 'test_catalog_order', { ...args, variables: { who: 'me' } })).rejects.toThrow('missing: why (Reason)');
  });
  it('shows a failed flow as a problem', async () => {
    const r = await run(client({ sys_flow_context: [{ sys_id: T, name: 'Item flow', state: 'ERROR', error_message: 'no group' }] }), 'test_catalog_order', args);
    expect(r).toMatchObject({ result: 'needs a look', problems: ['The flow "Item flow" failed: no group'] });
  });
  it('says when the flow on the item never ran, and what the order waits for', async () => {
    expect((await run(client(), 'test_catalog_order', args)).problems[0]).toContain('no run of it was found');
    const r = await run(client({ sys_flow_context: [{ sys_id: T, name: 'Item flow', state: 'WAITING' }], sc_task: [{ sys_id: T, number: 'SCTASK1', state: 'Open', assignment_group: 'Desk' }] }), 'test_catalog_order', { ...args, cancel_after: true });
    expect(r).toMatchObject({ result: 'working, waiting for people', waiting_for: ['SCTASK1 in Desk'], cleanup: expect.stringContaining('closed as incomplete') });
    const c = client({ sc_task: [{ sys_id: T, number: 'SCTASK1', state: 'Open' }, { sys_id: I, number: 'SCTASK2', state: 'Closed Complete' }] });
    await run(c, 'test_catalog_order', { ...args, cancel_after: true });
    expect(c.updateRecord.mock.calls.map((x: any) => x[0])).toEqual(['sc_task', 'sc_req_item', 'sc_request']);
  });
  it('also closes a task the flow opens after the first one is closed', async () => {
    const c = client({ sc_task: [{ sys_id: T, number: 'SCTASK1', state: 'Open' }] }); const q = c.queryRecords.getMockImplementation();
    c.queryRecords.mockImplementation(async (a: any) => a.table === 'sc_task' && c.updateRecord.mock.calls.length ? { records: [{ sys_id: T, number: 'SCTASK1', state: 'Closed Incomplete' }, { sys_id: I, number: 'SCTASK2', state: c.updateRecord.mock.calls.length > 1 ? 'Closed Incomplete' : 'Open' }] } : q(a));
    await run(c, 'test_catalog_order', { ...args, cancel_after: true });
    expect(c.updateRecord.mock.calls.filter((x: any) => x[0] === 'sc_task').map((x: any) => x[1])).toEqual([T, I]);
  });
});
