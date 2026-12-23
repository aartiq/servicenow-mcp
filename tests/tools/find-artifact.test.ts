import { describe, expect, it, vi } from 'vitest';
import { executeTool } from '../../src/tools/index.js';

describe('find_artifact', () => {
  it('looks in sys_metadata by sys_name, exact names first', async () => {
    const queryRecords = vi.fn(async (p: any) => (p.query.startsWith('sys_name=')
      ? { count: 1, records: [{ sys_id: '1', sys_name: 'TaskUtils' }] }
      : { count: 1, records: [{ sys_id: '2', sys_name: 'TaskUtilsSNC' }] }));
    const out = await executeTool({ queryRecords } as any, 'find_artifact', { name: 'TaskUtils', limit: 5 });
    expect(out).toMatchObject({ count: 2, exact_matches: 1 });
    expect(out.artifacts.map((a: any) => a.name)).toEqual(['TaskUtils', 'TaskUtilsSNC']);
    expect(queryRecords.mock.calls[1][0]).toMatchObject({ table: 'sys_metadata', limit: 4 });
  });
  it('uses name on a typed table', async () => {
    const queryRecords = vi.fn(async () => ({ count: 0, records: [] }));
    await executeTool({ queryRecords } as any, 'find_artifact', { name: 'X', type: 'script_include' });
    expect((queryRecords.mock.calls as any)[0][0]).toMatchObject({ table: 'sys_script_include' });
    expect((queryRecords.mock.calls as any)[0][0].query).toMatch(/^name=X/);
  });
});
