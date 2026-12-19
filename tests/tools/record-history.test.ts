import { describe, it, expect, vi, beforeEach } from 'vitest';
import { executeRecordHistoryToolCall, getRecordHistoryToolDefinitions } from '../../src/tools/record-history.js';
import type { ServiceNowClient } from '../../src/servicenow/client.js';

const ID = 'a'.repeat(32);
const USER_OLD = 'b'.repeat(32);
const USER_NEW = 'c'.repeat(32);

const client = {
  instanceUrl: 'https://x.service-now.com',
  queryRecords: vi.fn(),
  runStats: vi.fn(),
  recordUrl: (t: string, id: string) => `https://x.service-now.com/${t}.do?sys_id=${id}`,
} as unknown as ServiceNowClient;
const q = client.queryRecords as ReturnType<typeof vi.fn>;
const stats = client.runStats as ReturnType<typeof vi.fn>;

function fake(audit: any[], total = audit.length) {
  q.mockImplementation(async (p: any) => {
    switch (p.table) {
      case 'incident': return { records: [{ sys_id: ID, number: 'INC0010001' }] };
      case 'sys_audit': return { records: audit };
      case 'sys_db_object': return { records: [{ name: 'incident', 'super_class.name': p.query === 'name=incident' ? 'task' : '' }] };
      case 'sys_dictionary': return { records: [
        { name: 'task', element: 'priority', column_label: 'Priority', internal_type: 'integer', reference: '' },
        { name: 'task', element: 'assigned_to', column_label: 'Assigned to', internal_type: 'reference', reference: 'sys_user' },
      ] };
      case 'sys_choice': return { records: [{ name: 'incident', element: 'priority', value: '1', label: '1 - Critical' }, { name: 'task', element: 'priority', value: '3', label: '3 - Moderate' }] };
      case 'sys_user': return { records: [{ sys_id: USER_OLD, name: 'Beth Anglin' }, { sys_id: USER_NEW, name: 'David Loo' }] };
      case 'sys_journal_field': return { records: [{ element: 'work_notes', value: 'Raised priority', sys_created_by: 'admin', sys_created_on: '2026-12-19 10:00:00' }] };
      default: return { records: [] };
    }
  });
  stats.mockResolvedValue([{ stats: { count: String(total) } }]);
}

beforeEach(() => vi.resetAllMocks());

describe('get_record_history', () => {
  it('is a read-only tool that needs a table', () => {
    const [d] = getRecordHistoryToolDefinitions();
    expect(d.name).toBe('get_record_history');
    expect(d.annotations.readOnlyHint).toBe(true);
    expect(d.inputSchema.required).toEqual(['table']);
  });

  it('finds the record by number and returns readable changes, newest first, with work notes', async () => {
    fake([
      { fieldname: 'priority', oldvalue: '3', newvalue: '1', user: 'admin', sys_created_on: '2026-12-19 10:00:00', record_checkpoint: '5' },
      { fieldname: 'assigned_to', oldvalue: USER_OLD, newvalue: USER_NEW, user: 'admin', sys_created_on: '2026-12-19 09:00:00', record_checkpoint: '4' },
    ]);
    const r = await executeRecordHistoryToolCall(client, 'get_record_history', { table: 'incident', number: 'INC0010001' });
    expect(r).toMatchObject({ table: 'incident', sys_id: ID, number: 'INC0010001', count: 2, total: 2, offset: 0 });
    expect(r.record_url).toContain(`incident.do?sys_id=${ID}`);
    expect(r.changes[0]).toMatchObject({ field: 'priority', field_label: 'Priority', old_value: '3', old_display: '3 - Moderate', new_value: '1', new_display: '1 - Critical', user: 'admin', update: 5 });
    expect(r.changes[1]).toMatchObject({ field: 'assigned_to', old_display: 'Beth Anglin', new_display: 'David Loo' });
    expect(r.journal[0]).toMatchObject({ field: 'work_notes', text: 'Raised priority' });
    expect(r.next_offset).toBeUndefined();
    const auditCall = q.mock.calls.find((c) => c[0].table === 'sys_audit')![0];
    expect(auditCall.query).toBe(`documentkey=${ID}^tablename=incident^ORDERBYDESCsys_created_on^ORDERBYDESCrecord_checkpoint`);
    expect(auditCall.limit).toBe(50);
  });

  it('pages with limit and offset, and filters by field, user and date', async () => {
    fake([{ fieldname: 'priority', oldvalue: '3', newvalue: '1', sys_created_by: 'beth', sys_created_on: '2026-12-19 10:00:00' }], 7);
    const r = await executeRecordHistoryToolCall(client, 'get_record_history', { table: 'incident', sys_id: ID, field: 'priority', user: 'beth', since: '2026-12-01', limit: 1, offset: 2 });
    expect(r).toMatchObject({ count: 1, total: 7, offset: 2, limit: 1, next_offset: 3 });
    expect(r.changes[0].user).toBe('beth');
    expect(r.journal).toBeUndefined();
    const auditCall = q.mock.calls.find((c) => c[0].table === 'sys_audit')![0];
    expect(auditCall.query).toContain('fieldname=priority^sys_created_by=beth^sys_created_on>=2026-12-01');
    expect(auditCall).toMatchObject({ limit: 1, offset: 2 });
  });

  it('caps the page size and rejects unsafe input', async () => {
    fake([]);
    const r = await executeRecordHistoryToolCall(client, 'get_record_history', { table: 'incident', sys_id: ID, limit: 5000 });
    expect(r.limit).toBe(200);
    expect(r.note).toMatch(/No audit rows/);
    await expect(executeRecordHistoryToolCall(client, 'get_record_history', { table: 'incident' })).rejects.toThrow(/sys_id or number/);
    await expect(executeRecordHistoryToolCall(client, 'get_record_history', { table: 'incident', sys_id: 'x^ORactive=true' })).rejects.toThrow();
    await expect(executeRecordHistoryToolCall(client, 'get_record_history', { table: 'incident;drop', sys_id: ID })).rejects.toThrow();
    await expect(executeRecordHistoryToolCall(client, 'get_record_history', { table: 'incident', number: 'INC1^ORnumber=INC2' })).rejects.toThrow();
    await expect(executeRecordHistoryToolCall(client, 'get_record_history', { table: 'incident', sys_id: ID, since: 'yesterday' })).rejects.toThrow(/since/);
    await expect(executeRecordHistoryToolCall(client, 'get_record_history', { table: 'incident', sys_id: ID, field: 'caller_id.name' })).rejects.toThrow(/dot-walked/);
  });

  it('says when the number does not exist', async () => {
    q.mockResolvedValue({ records: [] });
    await expect(executeRecordHistoryToolCall(client, 'get_record_history', { table: 'incident', number: 'INC404' })).rejects.toThrow(/No incident record with number INC404/);
  });

  it('ignores other tool names', async () => {
    expect(await executeRecordHistoryToolCall(client, 'get_record', {})).toBeNull();
  });
});
