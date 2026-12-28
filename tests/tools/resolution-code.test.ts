import { beforeEach, describe, expect, it, vi } from 'vitest';
import { executeIncidentToolCall } from '../../src/tools/incident.js';
import { executeProblemToolCall } from '../../src/tools/problem.js';

const args = { sys_id: 'a'.repeat(32), resolution_notes: 'done' };
const client = (choices: unknown): any => ({
  queryRecords: vi.fn(async () => { if (choices instanceof Error) throw choices; return { count: 2, records: choices }; }),
  updateRecord: vi.fn(async (_t: string, _s: string, f: object) => ({ ...f })),
});
const list = [{ name: 'incident', value: 'Solution provided', label: 'Solution provided' }, { name: 'incident', value: 'dup', label: 'Duplicate' }];

describe('resolve_incident resolution code', () => {
  beforeEach(() => { process.env.WRITE_ENABLED = 'true'; });
  it('refuses a code the instance does not have, and lists the ones it has', async () => {
    const c = client(list);
    await expect(executeIncidentToolCall(c, 'resolve_incident', { ...args, resolution_code: 'Solved (Permanently)' })).rejects.toThrow(/Solution provided.*dup/);
    expect(c.updateRecord).not.toHaveBeenCalled();
  });
  it('accepts a label or different capitals and stores the real value', async () => {
    const c = client(list);
    await executeIncidentToolCall(c, 'resolve_incident', { ...args, resolution_code: 'duplicate' });
    expect(c.updateRecord.mock.calls[0][2].close_code).toBe('dup');
  });
  it('still works when the list cannot be read', async () => {
    const c = client(new Error('403'));
    await executeIncidentToolCall(c, 'resolve_incident', { ...args, resolution_code: 'Anything' });
    expect(c.updateRecord.mock.calls[0][2].close_code).toBe('Anything');
  });
  it('does the same for a problem', async () => {
    const c = client([{ name: 'problem', value: 'fix_applied', label: 'Fix Applied' }]);
    await expect(executeProblemToolCall(c, 'resolve_problem', { ...args, root_cause: 'x', resolution_code: 'Solved' })).rejects.toThrow(/fix_applied/);
    expect(c.updateRecord).not.toHaveBeenCalled();
  });
});
