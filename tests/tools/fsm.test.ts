import { describe, it, expect, vi } from 'vitest';
import { executeFsmToolCall, getFsmToolDefinitions, FSM_TASK_STATES } from '../../src/tools/fsm.js';
import { executeTool, getCatalogTool, getTools } from '../../src/tools/index.js';
import { tiersFor } from '../../src/tools/tiers.js';
import type { ServiceNowClient } from '../../src/servicenow/client.js';

const T1 = 'a'.repeat(32);
const U1 = 'b'.repeat(32);
const G1 = 'c'.repeat(32);
const A1 = 'd'.repeat(32);
const M1 = 'e'.repeat(32);

type Q = { table: string; query?: string; fields?: string; limit?: number };

/** A fresh fake client per test (the table-exists cache is per client). */
function fake(opts: { fsm?: boolean; rows?: (p: Q) => any[] } = {}) {
  const fsm = opts.fsm !== false;
  const queryRecords = vi.fn(async (p: Q) => {
    if (p.table === 'sys_db_object') return { count: fsm ? 1 : 0, records: fsm ? [{ name: 'x' }] : [] };
    const records = opts.rows ? opts.rows(p) : [];
    return { count: records.length, records };
  });
  const client = {
    queryRecords,
    getRecord: vi.fn(async (_t: string, id: string) => ({ sys_id: id, user_name: 'tech1', ci: { value: '' } })),
    updateRecord: vi.fn(async () => ({ sys_id: T1 })),
  } as unknown as ServiceNowClient;
  return { client, queryRecords, updateRecord: client.updateRecord as ReturnType<typeof vi.fn> };
}

describe('field service tool definitions', () => {
  const defs = getFsmToolDefinitions();
  it('exposes the field service tools', () => {
    expect(defs.map((d) => d.name)).toEqual([
      'fsm_work_due_soon', 'fsm_site_work', 'fsm_asset_visit_history', 'fsm_technician_availability',
      'fsm_parts_availability', 'fsm_mobile_sync_diagnostics', 'fsm_dispatch_task', 'fsm_update_task_status',
    ]);
  });
  it('marks reads read-only and the two admin actions as write tier', () => {
    for (const d of defs) {
      const ann = getCatalogTool(d.name)?.annotations as { readOnlyHint?: boolean };
      const write = d.name === 'fsm_dispatch_task' || d.name === 'fsm_update_task_status';
      expect(ann.readOnlyHint, d.name).toBe(!write);
      expect(tiersFor(d.name), d.name).toEqual(write ? ['write'] : ['read']);
    }
  });
  it('is in the full catalogue and not in the lean list', () => {
    const prev = process.env.MCP_TOOL_DISCOVERY;
    process.env.MCP_TOOL_DISCOVERY = 'lean';
    try {
      expect(getTools().some((t) => t.name.startsWith('fsm_'))).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.MCP_TOOL_DISCOVERY; else process.env.MCP_TOOL_DISCOVERY = prev;
    }
    expect(getCatalogTool('fsm_work_due_soon')).toBeDefined();
  });
});

describe('field service tools', () => {
  it('answers not_installed when Field Service Management is missing', async () => {
    const { client } = fake({ fsm: false });
    const r = await executeFsmToolCall(client, 'fsm_work_due_soon', {});
    expect(r.status).toBe('not_installed');
  });

  it('ignores tools that are not field service tools', async () => {
    const { client } = fake();
    expect(await executeFsmToolCall(client, 'list_assets', {})).toBeNull();
  });

  it('finds tasks due soon from task SLAs and appointment windows', async () => {
    const { client, queryRecords } = fake({
      rows: (p) => {
        if (p.table === 'sys_user_group') return [{ sys_id: G1 }];
        if (p.table === 'task_sla' && /has_breached=false/.test(p.query || '')) return [{ task: { value: T1, display_value: 'WOT001' }, planned_end_time: '2026-12-21 09:00:00', sla: 'P1 fix', percentage: '80' }];
        if (p.table === 'wm_task') return [{ sys_id: T1, number: 'WOT002', state: '16' }];
        return [];
      },
    });
    const r = await executeFsmToolCall(client, 'fsm_work_due_soon', { hours: 48, assignment_group: 'Field East' });
    expect(r.look_ahead_hours).toBe(48);
    expect(r.sla_due_soon[0]).toMatchObject({ task: 'WOT001', task_sys_id: T1 });
    expect(r.window_ending_soon[0].number).toBe('WOT002');
    const slaQuery = queryRecords.mock.calls.find((c) => c[0].table === 'task_sla')![0].query as string;
    expect(slaQuery).toContain('task.sys_class_name=wm_task');
    expect(slaQuery).toContain('planned_end_timeRELATIVELT@hour@ahead@48');
    expect(slaQuery).toContain(`task.assignment_group=${G1}`);
  });

  it('fills the SLA due date from task SLAs and says who has each task', async () => {
    const { client } = fake({
      rows: (p) => {
        if (p.table === 'task_sla' && /has_breached=false/.test(p.query || '')) return [{ task: { value: T1, display_value: 'WOT001' }, 'task.assigned_to': { value: U1, display_value: 'Beth Anglin' }, 'task.assignment_group': { value: G1, display_value: 'Field East' }, planned_end_time: '2026-12-21 09:00:00' }];
        if (p.table === 'task_sla') return [{ task: { value: T1, display_value: 'WOT001' }, planned_end_time: '2026-12-20 09:00:00' }];
        if (p.table === 'wm_task') return [{ sys_id: T1, number: 'WOT001', sla_due: 'UNKNOWN' }, { sys_id: A1, number: 'WOT009', sla_due: 'UNKNOWN' }];
        return [];
      },
    });
    const r = await executeFsmToolCall(client, 'fsm_work_due_soon', {});
    expect(r.sla_due_soon[0]).toMatchObject({ assigned_to: 'Beth Anglin', assignment_group: 'Field East' });
    expect(r.window_ending_soon[0].sla_due).toBe('2026-12-20 09:00:00');
    expect(r.window_ending_soon[1].sla_due).toBe('');
  });

  it('covers every group with open work when no group or crew is given', async () => {
    const { client } = fake({
      rows: (p) => {
        if (p.table === 'wm_task' && (p.fields || '').startsWith('dispatch_group')) return [{ dispatch_group: { value: G1, display_value: 'Field East' }, assignment_group: { value: G1, display_value: 'Field East' } }];
        if (p.table === 'sys_user_grmember') return [{ user: { value: U1, display_value: 'Tech One' }, group: { value: G1, display_value: 'Field East' } }];
        return [];
      },
    });
    const r = await executeFsmToolCall(client, 'fsm_technician_availability', {});
    expect(r.groups).toEqual(['Field East']);
    expect(r.members[0]).toMatchObject({ name: 'Tech One', group: 'Field East' });
  });

  it('checks every part with open demand when no model is given', async () => {
    const { client } = fake({
      rows: (p) => {
        if (p.table === 'sm_part_requirement' && (p.fields || '') === 'model') return [{ model: { value: M1, display_value: 'Battery module' } }];
        if (p.table === 'cmdb_model') return [{ sys_id: M1 }];
        if (p.table === 'alm_asset') return [{ stockroom: { value: 'r1', display_value: 'Main' }, quantity: '2' }];
        if (p.table === 'sm_part_requirement') return [{ number: 'PR1', required_quantity: '8', reserved_quantity: '0' }];
        return [];
      },
    });
    const r = await executeFsmToolCall(client, 'fsm_parts_availability', {});
    expect(r.short).toEqual([{ model: 'Battery module', shortfall: 6, in_stock: 2, unreserved_demand: 8 }]);
  });

  it('refuses a group name that tries to inject a query condition', async () => {
    const { client } = fake();
    await expect(executeFsmToolCall(client, 'fsm_work_due_soon', { assignment_group: 'x^active=false' })).rejects.toThrow(/\^/);
  });

  it('sums stock by stockroom and reports a shortfall against open requirements', async () => {
    const { client } = fake({
      rows: (p) => {
        if (p.table === 'cmdb_model') return [{ sys_id: M1 }];
        if (p.table === 'alm_asset') return [
          { stockroom: { value: 'r1', display_value: 'Main' }, quantity: '2' },
          { stockroom: { value: 'r1', display_value: 'Main' }, quantity: '1' },
          { stockroom: { value: 'r2', display_value: 'Van 4' }, quantity: '1' },
        ];
        if (p.table === 'sm_part_requirement') return [{ number: 'PR1', required_quantity: '6', reserved_quantity: '0' }];
        return [];
      },
    });
    const r = await executeFsmToolCall(client, 'fsm_parts_availability', { model: 'Pump seal' });
    expect(r.in_stock_total).toBe(4);
    expect(r.by_stockroom[0]).toMatchObject({ stockroom: 'Main', quantity: 3 });
    expect(r.unreserved_demand).toBe(6);
    expect(r.shortfall).toBe(2);
  });

  it('ranks technicians by open workload', async () => {
    const { client } = fake({
      rows: (p) => {
        if (p.table === 'sys_user_group') return [{ sys_id: G1 }];
        if (p.table === 'sys_user_grmember') return [{ user: { value: U1, display_value: 'Tech One' } }, { user: { value: A1, display_value: 'Tech Two' } }];
        if (p.table === 'wm_task' && /stateIN12,16,17,18/.test(p.query || '')) return [{ assigned_to: U1 }, { assigned_to: U1 }];
        return [];
      },
    });
    const r = await executeFsmToolCall(client, 'fsm_technician_availability', { group: 'Field East' });
    expect(r.members.map((m: any) => m.name)).toEqual(['Tech Two', 'Tech One']);
    expect(r.members[1].open_assigned_tasks).toBe(2);
  });

  it('explains mobile sync problems from failures, deny list and data items', async () => {
    const { client } = fake({
      rows: (p) => {
        if (p.table === 'sys_user') return [{ sys_id: U1 }];
        if (p.table === 'sys_sg_offline_sync') return [{ record_id: T1, status: 'error', message: 'Data policy: close notes mandatory' }];
        if (p.table === 'sys_sg_offline_result') return [{ timeout: 'true' }];
        if (p.table === 'sys_sg_incremental_offline_exclusion_list') return [{ table: 'wm_task' }];
        if (p.table === 'sys_sg_data_item') return [];
        return [];
      },
    });
    const r = await executeFsmToolCall(client, 'fsm_mobile_sync_diagnostics', { table: 'wm_task', record: T1, user: 'tech1' });
    const text = r.findings.join(' ');
    expect(text).toMatch(/did not succeed/);
    expect(text).toMatch(/timed out/);
    expect(text).toMatch(/deny list/);
    expect(text).toMatch(/No mobile data item reads wm_task/);
  });

  it('dispatches an open task and refuses a closed one', async () => {
    const open = fake({
      rows: (p) => {
        if (p.table === 'wm_task') return [{ sys_id: T1, number: 'WOT001', state: '10' }];
        if (p.table === 'sys_user') return [{ sys_id: U1 }];
        return [];
      },
    });
    const r = await executeFsmToolCall(open.client, 'fsm_dispatch_task', { task: 'WOT001', assigned_to: 'tech1', work_note: 'Customer called' });
    expect(r.action).toBe('dispatched');
    expect(open.updateRecord).toHaveBeenCalledWith('wm_task', T1, { state: FSM_TASK_STATES.assigned, assigned_to: U1, work_notes: 'Customer called' });

    const closed = fake({ rows: (p) => (p.table === 'wm_task' ? [{ sys_id: T1, number: 'WOT001', state: '3' }] : []) });
    await expect(executeFsmToolCall(closed.client, 'fsm_dispatch_task', { task: 'WOT001', assigned_to: U1 })).rejects.toThrow(/closed/);
    expect(closed.updateRecord).not.toHaveBeenCalled();
  });

  it('needs close notes to close a task', async () => {
    const { client, updateRecord } = fake({ rows: (p) => (p.table === 'wm_task' ? [{ sys_id: T1, number: 'WOT001', state: '18' }] : []) });
    await expect(executeFsmToolCall(client, 'fsm_update_task_status', { task: 'WOT001', status: 'closed_complete' })).rejects.toThrow(/close_notes/);
    const r = await executeFsmToolCall(client, 'fsm_update_task_status', { task: 'WOT001', status: 'closed_complete', close_notes: 'Seal replaced' });
    expect(r.to_state).toBe('3');
    expect(updateRecord).toHaveBeenCalledWith('wm_task', T1, { state: '3', close_notes: 'Seal replaced' });
  });

  it('the write tools are refused by the gate without WRITE_ENABLED', async () => {
    const prev = process.env.WRITE_ENABLED;
    delete process.env.WRITE_ENABLED;
    try {
      const { client, updateRecord } = fake({ rows: (p) => (p.table === 'wm_task' ? [{ sys_id: T1, number: 'WOT001', state: '10' }] : []) });
      await expect(executeTool(client, 'fsm_dispatch_task', { task: 'WOT001', assigned_to: U1 })).rejects.toThrow(/WRITE_ENABLED/);
      expect(updateRecord).not.toHaveBeenCalled();
    } finally {
      if (prev !== undefined) process.env.WRITE_ENABLED = prev;
    }
  });
});
