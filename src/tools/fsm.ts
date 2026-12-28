/**
 * Field service tools: usage and admin work on Field Service Management, with EAM and workplace data.
 *
 * Read:  fsm_work_due_soon, fsm_site_work, fsm_asset_visit_history, fsm_technician_availability,
 *        fsm_parts_availability, fsm_mobile_sync_diagnostics
 * Write: fsm_dispatch_task, fsm_update_task_status (WRITE_ENABLED, enforced by the tier table)
 *
 * Tables (verified against a live instance dictionary, December 2026): wm_order, wm_task (extends
 * sm_task), wm_crew, wm_crew_member, task_sla, alm_asset, alm_stockroom, sm_part_requirement,
 * sys_user_grmember, sys_sg_offline_sync, sys_sg_offline_result, sys_sg_data_item,
 * sys_sg_incremental_offline_exclusion_list.
 *
 * Every tool checks that Field Service Management is installed first and answers with a clear
 * "not installed" result instead of failing when it is not.
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { qv } from '../utils/query.js';
import { queryAll, queryIn } from '../utils/counts.js';

const SYS_ID_RE = /^[0-9a-f]{32}$/;
/** wm_task states that still need work (not Closed Complete 3, Closed Incomplete 4, Cancelled 7). */
const OPEN_TASK = 'stateNOT IN3,4,7';
const OPEN_ORDER = 'stateNOT IN3,4,7';

/** Status values fsm_update_task_status accepts, mapped to wm_task state choices. */
export const FSM_TASK_STATES: Record<string, string> = {
  pending_dispatch: '10',
  scheduled: '12',
  assigned: '16',
  accepted: '17',
  work_in_progress: '18',
  closed_complete: '3',
  closed_incomplete: '4',
};
const CLOSED = new Set(['3', '4', '7']);

const TASK_FIELDS = 'sys_id,number,short_description,state,priority,assigned_to,assigned_crew,assignment_group,dispatch_group,location,asset,cmdb_ci,work_order,window_start,window_end,estimated_end,sla_due';

type Rec = Record<string, any>;
const val = (x: any): string => (x && typeof x === 'object' ? String(x.value ?? '') : String(x ?? ''));
const disp = (x: any): string => (x && typeof x === 'object' ? String(x.display_value ?? x.value ?? '') : String(x ?? ''));

const tableCache = new WeakMap<ServiceNowClient, Map<string, boolean>>();

/** True when the table exists on the instance. Cached per client. */
export async function tableExists(client: ServiceNowClient, table: string): Promise<boolean> {
  let m = tableCache.get(client);
  if (!m) { m = new Map(); tableCache.set(client, m); }
  if (m.has(table)) return m.get(table)!;
  const r = await client.queryRecords({ table: 'sys_db_object', query: `name=${qv(table, 'table')}`, fields: 'name', limit: 1 });
  const ok = r.count > 0 || (r.records?.length ?? 0) > 0;
  m.set(table, ok);
  return ok;
}

function notInstalled(feature: string, plugin: string) {
  return {
    status: 'not_installed',
    message: `${feature} is not installed on this instance (table not found). Activate the ${plugin} plugin, or ask your ServiceNow admin which plugin your organisation uses.`,
  };
}

async function requireFsm(client: ServiceNowClient) {
  return (await tableExists(client, 'wm_task')) ? null : notInstalled('Field Service Management', 'Field Service Management (com.snc.work_management)');
}

function limitOf(v: unknown, def: number, max = 200): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), max) : def;
}

function hoursOf(v: unknown, def: number): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 24 * 30) : def;
}

/** Resolve a reference given as a sys_id or a display value (name, number, asset tag). */
async function resolveRef(client: ServiceNowClient, table: string, value: unknown, nameFields: string[], what: string): Promise<string> {
  const s = String(value ?? '').trim();
  if (!s) throw new ServiceNowError(`${what} is required`, 'INVALID_REQUEST');
  if (SYS_ID_RE.test(s)) return s;
  const q = nameFields.map((f) => `${f}=${qv(s, what)}`).join('^OR');
  const r = await client.queryRecords({ table, query: q, fields: 'sys_id', limit: 2 });
  if (!r.records?.length) throw new ServiceNowError(`${what} "${s}" was not found in ${table}`, 'NOT_FOUND');
  if (r.records.length > 1) throw new ServiceNowError(`${what} "${s}" matches more than one record in ${table}. Pass the sys_id instead.`, 'INVALID_REQUEST');
  return val(r.records[0].sys_id);
}

/** The task's own sla_due field is a legacy duration that usually reads "UNKNOWN": only keep a real date. */
function slaDueOf(t: Rec): string {
  const d = disp(t.sla_due).trim();
  return d && !/^unknown$/i.test(d) ? d : '';
}

function slimTask(t: Rec, slaDue?: string) {
  return {
    sys_id: val(t.sys_id), number: disp(t.number), short_description: disp(t.short_description),
    state: disp(t.state), priority: disp(t.priority), assigned_to: disp(t.assigned_to), assigned_crew: disp(t.assigned_crew),
    dispatch_group: disp(t.dispatch_group), location: disp(t.location), asset: disp(t.asset), work_order: disp(t.work_order),
    window_start: disp(t.window_start), window_end: disp(t.window_end), sla_due: slaDue || slaDueOf(t),
  };
}

const ro = { readOnlyHint: true, openWorldHint: true };

export function getFsmToolDefinitions() {
  return [
    {
      name: 'fsm_work_due_soon',
      description: 'Field service: open work order tasks whose SLA breaches, or whose appointment window ends, within the next N hours, plus any already breached. Use for "which work orders are close to breaching this week and who has them". Read-only.',
      annotations: ro,
      inputSchema: {
        type: 'object',
        properties: {
          hours: { type: 'number', description: 'Look-ahead in hours (default 24, max 720)' },
          assignment_group: { type: 'string', description: 'Dispatch or assignment group name or sys_id (optional)' },
          include_breached: { type: 'boolean', description: 'Include tasks already breached (default true)' },
          limit: { type: 'number', description: 'Max tasks per list (default 50)' },
        },
        required: [],
      },
    },
    {
      name: 'fsm_site_work',
      description: 'Field service: open work orders and work order tasks for a site (location) or an asset, with recent completed work. Use before sending someone to a site. Read-only.',
      annotations: ro,
      inputSchema: {
        type: 'object',
        properties: {
          location: { type: 'string', description: 'Location name or sys_id' },
          asset: { type: 'string', description: 'Asset tag or sys_id (alm_asset)' },
          recent_days: { type: 'number', description: 'Also list tasks closed in the last N days (default 30)' },
          limit: { type: 'number', description: 'Max records per list (default 25)' },
        },
        required: [],
      },
    },
    {
      name: 'fsm_asset_visit_history',
      description: 'Field service: what a technician should know before a visit. The asset record, open and past work order tasks on it, parts requirements on those tasks, and recent incidents on its configuration item. Read-only.',
      annotations: ro,
      inputSchema: {
        type: 'object',
        properties: {
          asset: { type: 'string', description: 'Asset tag or sys_id (alm_asset)' },
          limit: { type: 'number', description: 'Max records per list (default 20)' },
        },
        required: ['asset'],
      },
    },
    {
      name: 'fsm_technician_availability',
      description: 'Field service: who can take work. Members of a dispatch or assignment group (or of a crew) with their open assigned task count and the tasks scheduled for them in the next N hours. Leave group and crew out to cover every group that holds open field work. Pair with get_on_call_now for on-call cover. Read-only.',
      annotations: ro,
      inputSchema: {
        type: 'object',
        properties: {
          group: { type: 'string', description: 'Assignment or dispatch group name or sys_id' },
          crew: { type: 'string', description: 'Crew name or sys_id (wm_crew), instead of a group' },
          hours: { type: 'number', description: 'Look-ahead for scheduled work in hours (default 24)' },
        },
        required: [],
      },
    },
    {
      name: 'fsm_parts_availability',
      description: 'Field service: stock for a part (model). In-stock quantity by stockroom, and open part requirements on service tasks that still need it. Leave model out to check every part with open demand, worst shortfall first. Read-only.',
      annotations: ro,
      inputSchema: {
        type: 'object',
        properties: {
          model: { type: 'string', description: 'Model name or sys_id (cmdb_model). Leave out to check every part with open demand.' },
          stockroom: { type: 'string', description: 'Limit to one stockroom (name or sys_id)' },
        },
        required: [],
      },
    },
    {
      name: 'fsm_mobile_sync_diagnostics',
      description: 'Field service mobile: why a record or field is not showing or syncing for a technician. Checks offline sync failures for the record or user, recent offline download runs (timeouts), whether the table or record is on the offline deny list, and which mobile data items cover the table. Read-only.',
      annotations: ro,
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Table of the record that is not syncing (default wm_task)' },
          record: { type: 'string', description: 'sys_id of the record (optional)' },
          user: { type: 'string', description: 'User name or sys_id of the technician (optional)' },
          days: { type: 'number', description: 'Look back this many days (default 7)' },
        },
        required: [],
      },
    },
    {
      name: 'fsm_dispatch_task',
      description: 'Field service: assign a work order task to a technician or a crew and set it to Assigned, with an optional work note. Refuses closed tasks. Needs WRITE_ENABLED=true.',
      inputSchema: {
        type: 'object',
        properties: {
          task: { type: 'string', description: 'Work order task number (WOT...) or sys_id' },
          assigned_to: { type: 'string', description: 'Technician user name or sys_id' },
          crew: { type: 'string', description: 'Crew name or sys_id, instead of a technician' },
          work_note: { type: 'string', description: 'Work note to add (optional)' },
        },
        required: ['task'],
      },
    },
    {
      name: 'fsm_update_task_status',
      description: `Field service: move a work order task to a new status (${Object.keys(FSM_TASK_STATES).join(', ')}), with a work note. Closing needs close notes. Cancelling is not offered here. Needs WRITE_ENABLED=true.`,
      inputSchema: {
        type: 'object',
        properties: {
          task: { type: 'string', description: 'Work order task number (WOT...) or sys_id' },
          status: { type: 'string', enum: Object.keys(FSM_TASK_STATES), description: 'New status' },
          work_note: { type: 'string', description: 'Work note to add (optional)' },
          close_notes: { type: 'string', description: 'Required when closing' },
        },
        required: ['task', 'status'],
      },
    },
  ];
}

async function resolveTask(client: ServiceNowClient, task: unknown): Promise<Rec> {
  const s = String(task ?? '').trim();
  if (!s) throw new ServiceNowError('task is required', 'INVALID_REQUEST');
  const q = SYS_ID_RE.test(s) ? `sys_id=${s}` : `number=${qv(s, 'task')}`;
  const r = await client.queryRecords({ table: 'wm_task', query: q, fields: 'sys_id,number,state', limit: 1 });
  if (!r.records?.length) throw new ServiceNowError(`Work order task "${s}" was not found`, 'NOT_FOUND');
  return r.records[0];
}

export async function executeFsmToolCall(client: ServiceNowClient, name: string, args: Record<string, any>): Promise<any> {
  if (!name.startsWith('fsm_')) return null;
  const missing = await requireFsm(client);
  if (missing) return missing;

  switch (name) {
    case 'fsm_work_due_soon': {
      const hours = hoursOf(args.hours, 24);
      const limit = limitOf(args.limit, 50);
      let groupQ = '';
      if (args.assignment_group) {
        const g = await resolveRef(client, 'sys_user_group', args.assignment_group, ['name'], 'assignment_group');
        groupQ = `^task.assignment_group=${g}^ORtask.ref_sm_task.dispatch_group=${g}`;
      }
      const slaBase = `task.sys_class_name=wm_task^active=true^task.${OPEN_TASK}${groupQ}`;
      const dueSla = await client.queryRecords({
        table: 'task_sla', query: `${slaBase}^has_breached=false^planned_end_timeRELATIVELT@hour@ahead@${hours}^ORDERBYplanned_end_time`,
        fields: 'task,sla,planned_end_time,percentage,stage,task.assigned_to,task.assignment_group', limit, displayValue: 'all',
      });
      const breached = args.include_breached === false ? null : await client.queryRecords({
        table: 'task_sla', query: `${slaBase}^has_breached=true^ORDERBYplanned_end_time`,
        fields: 'task,sla,planned_end_time,percentage,stage,task.assigned_to,task.assignment_group', limit, displayValue: 'all',
      });
      const winGroup = args.assignment_group ? groupQ.replace(/task\.ref_sm_task\./g, '').replace(/task\./g, '') : '';
      const windowDue = await client.queryRecords({
        table: 'wm_task', query: `${OPEN_TASK}^window_endISNOTEMPTY^window_endRELATIVELT@hour@ahead@${hours}${winGroup}^ORDERBYwindow_end`,
        fields: TASK_FIELDS, limit, displayValue: 'all',
      });
      const slaRow = (r: Rec) => ({ task: disp(r.task), task_sys_id: val(r.task), assigned_to: disp(r['task.assigned_to']), assignment_group: disp(r['task.assignment_group']), sla: disp(r.sla), breaches_at: disp(r.planned_end_time), elapsed_percent: disp(r.percentage), stage: disp(r.stage) });
      // The SLA due date for each task: the earliest planned end of its active SLAs.
      const dueByTask = new Map<string, string>();
      for (const r of [...(breached?.records || []), ...(dueSla.records || [])]) {
        const id = val(r.task); const at = disp(r.planned_end_time);
        if (id && at && (!dueByTask.has(id) || at < (dueByTask.get(id) as string))) dueByTask.set(id, at);
      }
      return {
        look_ahead_hours: hours,
        sla_due_soon: (dueSla.records || []).map(slaRow),
        sla_breached: breached ? (breached.records || []).map(slaRow) : undefined,
        window_ending_soon: (windowDue.records || []).map((t) => slimTask(t, dueByTask.get(val(t.sys_id)))),
        note: 'Times are shown in the instance user timezone. Use get_record on wm_task for full detail.',
      };
    }

    case 'fsm_site_work': {
      if (!args.location && !args.asset) throw new ServiceNowError('Give a location or an asset', 'INVALID_REQUEST');
      const limit = limitOf(args.limit, 25);
      const days = hoursOf(args.recent_days, 30);
      const parts: string[] = [];
      let locId = '';
      let assetId = '';
      if (args.location) { locId = await resolveRef(client, 'cmn_location', args.location, ['name', 'full_name'], 'location'); parts.push(`location=${locId}`); }
      if (args.asset) { assetId = await resolveRef(client, 'alm_asset', args.asset, ['asset_tag', 'display_name'], 'asset'); parts.push(`asset=${assetId}`); }
      const where = parts.join('^');
      const [openTasks, openOrders, recent] = await Promise.all([
        client.queryRecords({ table: 'wm_task', query: `${where}^${OPEN_TASK}^ORDERBYwindow_start`, fields: TASK_FIELDS, limit, displayValue: 'all' }),
        client.queryRecords({ table: 'wm_order', query: `${where}^${OPEN_ORDER}^ORDERBYDESCsys_created_on`, fields: 'sys_id,number,short_description,state,priority,location,asset,requested_due_by,assignment_group', limit, displayValue: 'all' }),
        client.queryRecords({ table: 'wm_task', query: `${where}^stateIN3,4^closed_atRELATIVEGT@dayofweek@ago@${days}^ORDERBYDESCclosed_at`, fields: `${TASK_FIELDS},closed_at,close_notes`, limit, displayValue: 'all' }),
      ]);
      return {
        filter: { location: locId || undefined, asset: assetId || undefined },
        open_work_orders: (openOrders.records || []).map((o) => ({ sys_id: val(o.sys_id), number: disp(o.number), short_description: disp(o.short_description), state: disp(o.state), priority: disp(o.priority), requested_due_by: disp(o.requested_due_by) })),
        open_tasks: (openTasks.records || []).map((t) => slimTask(t)),
        closed_last_days: days,
        recently_closed_tasks: (recent.records || []).map((t) => ({ ...slimTask(t), closed_at: disp(t.closed_at), close_notes: disp(t.close_notes) })),
      };
    }

    case 'fsm_asset_visit_history': {
      const limit = limitOf(args.limit, 20);
      const assetId = await resolveRef(client, 'alm_asset', args.asset, ['asset_tag', 'display_name'], 'asset');
      const asset = await client.getRecord('alm_asset', assetId, 'sys_id,asset_tag,display_name,model,ci,install_status,substatus,location,assigned_to,warranty_expiration,install_date', 'all');
      const [openTasks, pastTasks] = await Promise.all([
        client.queryRecords({ table: 'wm_task', query: `asset=${assetId}^${OPEN_TASK}^ORDERBYwindow_start`, fields: TASK_FIELDS, limit, displayValue: 'all' }),
        client.queryRecords({ table: 'wm_task', query: `asset=${assetId}^stateIN3,4^ORDERBYDESCclosed_at`, fields: `${TASK_FIELDS},closed_at,close_notes`, limit, displayValue: 'all' }),
      ]);
      const taskIds = [...(openTasks.records || []), ...(pastTasks.records || [])].map((t) => val(t.sys_id)).filter(Boolean);
      const partReqs = taskIds.length && (await tableExists(client, 'sm_part_requirement'))
        ? await client.queryRecords({ table: 'sm_part_requirement', query: `service_order_taskIN${taskIds.join(',')}`, fields: 'number,service_order_task,model,required_quantity,reserved_quantity,sourced,delivered', limit: 100, displayValue: 'all' })
        : { records: [] as Rec[] };
      const ciId = val((asset as Rec).ci);
      const incidents = ciId
        ? await client.queryRecords({ table: 'incident', query: `cmdb_ci=${ciId}^ORDERBYDESCopened_at`, fields: 'number,short_description,state,priority,opened_at,resolved_at,close_notes', limit: 10, displayValue: 'all' })
        : { records: [] as Rec[] };
      return {
        asset: Object.fromEntries(Object.entries(asset as Rec).map(([k, v]) => [k, disp(v)])),
        open_tasks: (openTasks.records || []).map((t) => slimTask(t)),
        past_tasks: (pastTasks.records || []).map((t) => ({ ...slimTask(t), closed_at: disp(t.closed_at), close_notes: disp(t.close_notes) })),
        part_requirements: (partReqs.records || []).map((p) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, disp(v)]))),
        recent_incidents_on_ci: (incidents.records || []).map((i) => Object.fromEntries(Object.entries(i).map(([k, v]) => [k, disp(v)]))),
      };
    }

    case 'fsm_technician_availability': {
      const hours = hoursOf(args.hours, 24);
      let members: Array<{ sys_id: string; name: string; group?: string }> = [];
      let source: Rec = {};
      if (!args.group && !args.crew) {
        // No group or crew given: cover the groups that hold open field work (dispatch or assignment group).
        const work = await client.queryRecords({ table: 'wm_task', query: OPEN_TASK, fields: 'dispatch_group,assignment_group', limit: 500, displayValue: 'all' });
        const groups = new Map<string, string>();
        for (const t of work.records || []) for (const g of [t.dispatch_group, t.assignment_group]) if (val(g) && groups.size < 5) groups.set(val(g), disp(g));
        if (!groups.size) return { groups: [], members: [], note: 'No open field service work has a dispatch or assignment group, so there is no one to check. Pass a group or a crew.' };
        const r = await queryAll(client, { table: 'sys_user_grmember', query: `groupIN${[...groups.keys()].join(',')}^user.active=true`, fields: 'user,group', displayValue: 'all' }, 2000);
        const seen = new Set<string>();
        for (const m of r.records || []) { const id = val(m.user); if (id && !seen.has(id)) { seen.add(id); members.push({ sys_id: id, name: disp(m.user), group: disp(m.group) }); } }
        source = { groups: [...groups.values()], scope: 'groups with open field work' };
      } else if (args.crew) {
        const crewId = await resolveRef(client, 'wm_crew', args.crew, ['name'], 'crew');
        const r = await client.queryRecords({ table: 'wm_crew_member', query: `crew=${crewId}^active=true`, fields: 'member,role', limit: 200, displayValue: 'all' });
        members = (r.records || []).filter((m) => val(m.member)).map((m) => ({ sys_id: val(m.member), name: disp(m.member) }));
        source = { crew: crewId };
      } else {
        const groupId = await resolveRef(client, 'sys_user_group', args.group, ['name'], 'group');
        const r = await queryAll(client, { table: 'sys_user_grmember', query: `group=${groupId}^user.active=true`, fields: 'user', displayValue: 'all' }, 2000);
        members = (r.records || []).map((m) => ({ sys_id: val(m.user), name: disp(m.user) }));
        source = { group: groupId };
      }
      if (!members.length) return { ...source, members: [], note: 'No active members found.' };
      const ids = members.map((m) => m.sys_id);
      const [open, upcoming] = await Promise.all([
        queryIn(client, { table: 'wm_task', query: 'stateIN12,16,17,18', fields: 'assigned_to,state' }, 'assigned_to', ids, 20_000),
        queryIn(client, { table: 'wm_task', query: `${OPEN_TASK}^window_startRELATIVELT@hour@ahead@${hours}^ORDERBYwindow_start`, fields: 'assigned_to,number,window_start,window_end,location', displayValue: 'all' }, 'assigned_to', ids, 20_000),
      ]);
      const openCount = new Map<string, number>();
      for (const t of open.records || []) openCount.set(val(t.assigned_to), (openCount.get(val(t.assigned_to)) || 0) + 1);
      const upcomingBy = new Map<string, Rec[]>();
      for (const t of upcoming.records || []) {
        const k = val(t.assigned_to);
        upcomingBy.set(k, [...(upcomingBy.get(k) || []), { number: disp(t.number), window_start: disp(t.window_start), window_end: disp(t.window_end), location: disp(t.location) }]);
      }
      const rows = members.map((m) => ({ ...m, open_assigned_tasks: openCount.get(m.sys_id) || 0, scheduled_next_hours: upcomingBy.get(m.sys_id) || [] }))
        .sort((a, b) => a.open_assigned_tasks - b.open_assigned_tasks);
      return { ...source, look_ahead_hours: hours, members: rows, ...(open.truncated || upcoming.truncated ? { partial: true } : {}), note: 'Sorted by fewest open tasks. Shifts and on-call cover: use get_on_call_now. Skills and territories are not checked here.' };
    }

    case 'fsm_parts_availability': {
      if (!args.model) {
        // No model given: check every part with open demand on open field work, worst shortfall first.
        if (!(await tableExists(client, 'sm_part_requirement'))) return { parts: [], note: 'Part requirements (sm_part_requirement) are not installed, so there is no open demand to check.' };
        const open = await queryAll(client, { table: 'sm_part_requirement', query: 'delivered=false^service_order_task.stateNOT IN3,4,7^modelISNOTEMPTY', fields: 'model', displayValue: 'all' }, 5000);
        const wanted = new Map<string, string>();
        for (const r of open.records || []) if (val(r.model)) wanted.set(val(r.model), disp(r.model));
        const models = new Map([...wanted].slice(0, 15));
        const parts: Rec[] = [];
        for (const [id, label] of models) {
          const one = await executeFsmToolCall(client, 'fsm_parts_availability', { model: id, stockroom: args.stockroom });
          parts.push({ model_name: label, ...one });
        }
        parts.sort((a, b) => (b.shortfall || 0) - (a.shortfall || 0));
        return { parts, ...(wanted.size > models.size || open.truncated ? { parts_with_demand: wanted.size, note: `Only the first ${models.size} of ${wanted.size}${open.truncated ? ' or more' : ''} parts with open demand were checked. Pass model to check another.` } : {}), short: parts.filter((p) => (p.shortfall || 0) > 0).map((p) => ({ model: p.model_name, shortfall: p.shortfall, in_stock: p.in_stock_total, unreserved_demand: p.unreserved_demand })) };
      }
      const modelId = await resolveRef(client, 'cmdb_model', args.model, ['name', 'display_name'], 'model');
      let stockQ = `model=${modelId}^install_status=6^substatus=available`;
      if (args.stockroom) stockQ += `^stockroom=${await resolveRef(client, 'alm_stockroom', args.stockroom, ['name'], 'stockroom')}`;
      const stock = await queryAll(client, { table: 'alm_asset', query: stockQ, fields: 'stockroom,quantity', displayValue: 'all' }, 20_000);
      const byRoom = new Map<string, { stockroom: string; stockroom_sys_id: string; quantity: number }>();
      for (const a of stock.records || []) {
        const k = val(a.stockroom) || 'none';
        const row = byRoom.get(k) || { stockroom: disp(a.stockroom) || '(no stockroom)', stockroom_sys_id: val(a.stockroom), quantity: 0 };
        row.quantity += Number(val(a.quantity)) || 1;
        byRoom.set(k, row);
      }
      const demand = (await tableExists(client, 'sm_part_requirement'))
        ? await queryAll(client, { table: 'sm_part_requirement', query: `model=${modelId}^delivered=false^service_order_task.stateNOT IN3,4,7`, fields: 'number,service_order_task,required_quantity,reserved_quantity,required_by_date', displayValue: 'all' }, 5000)
        : { records: [] as Rec[], truncated: false };
      const demandRows = (demand.records || []).map((d) => ({ number: disp(d.number), task: disp(d.service_order_task), required: Number(val(d.required_quantity)) || 0, reserved: Number(val(d.reserved_quantity)) || 0, required_by: disp(d.required_by_date) }));
      const inStock = [...byRoom.values()].reduce((s, r) => s + r.quantity, 0);
      const outstanding = demandRows.reduce((s, d) => s + Math.max(0, d.required - d.reserved), 0);
      return { model: modelId, in_stock_total: inStock, by_stockroom: [...byRoom.values()].sort((a, b) => b.quantity - a.quantity), open_requirements: demandRows, unreserved_demand: outstanding, shortfall: Math.max(0, outstanding - inStock), ...(stock.truncated || demand.truncated ? { partial: true, note: 'Not every stock or requirement record was read, so these sums are partial. Pass a stockroom to narrow it.' } : {}) };
    }

    case 'fsm_mobile_sync_diagnostics': {
      const table = String(args.table || 'wm_task');
      if (!/^[a-z0-9_]{1,80}$/.test(table)) throw new ServiceNowError('Invalid table name', 'INVALID_REQUEST');
      if (args.record && !SYS_ID_RE.test(String(args.record))) throw new ServiceNowError('record must be a 32 character sys_id', 'INVALID_REQUEST');
      const days = hoursOf(args.days, 7);
      const userId = args.user ? await resolveRef(client, 'sys_user', args.user, ['user_name', 'name', 'email'], 'user') : '';
      const findings: string[] = [];
      const out: Rec = { table, record: args.record || undefined, user: userId || undefined, look_back_days: days };

      if (await tableExists(client, 'sys_sg_offline_sync')) {
        let q = `table_name=${table}^sys_created_onRELATIVEGT@dayofweek@ago@${days}`;
        if (args.record) q += `^record_id=${args.record}`;
        if (userId) {
          const userName = val((await client.getRecord('sys_user', userId, 'user_name') as Rec).user_name);
          if (userName) q += `^sys_created_by=${qv(userName, 'user')}`;
        }
        const r = await client.queryRecords({ table: 'sys_sg_offline_sync', query: `${q}^ORDERBYDESCsys_created_on`, fields: 'record_id,status,message,action_id,sys_created_by,sys_created_on', limit: 50 });
        out.offline_sync_events = r.records || [];
        const failed = (r.records || []).filter((e) => !/success|complete|processed/i.test(val(e.status)));
        if (failed.length) findings.push(`${failed.length}${r.has_more ? ` of the latest ${r.records.length}` : ''} offline sync event(s) did not succeed. Read their message field: it usually names the business rule, ACL or data policy that rejected the update.`);
      }
      if (userId && (await tableExists(client, 'sys_sg_offline_result'))) {
        const r = await client.queryRecords({ table: 'sys_sg_offline_result', query: `requested_by=${userId}^sys_created_onRELATIVEGT@dayofweek@ago@${days}^ORDERBYDESCsys_created_on`, fields: 'finished,timeout,result_size,number_documents,processing_duration,sys_created_on', limit: 20 });
        out.offline_download_runs = r.records || [];
        if ((r.records || []).some((x) => val(x.timeout) === 'true')) findings.push('At least one offline download for this user timed out, so the device may hold stale data. Narrow the data item conditions or split the download.');
        if (!(r.records || []).length) findings.push('No offline download ran for this user in the period. The device may not have refreshed offline data.');
      }
      if (await tableExists(client, 'sys_sg_incremental_offline_exclusion_list')) {
        let q = `table=${table}`;
        if (args.record) q += `^record=${args.record}`;
        const r = await client.queryRecords({ table: 'sys_sg_incremental_offline_exclusion_list', query: q, fields: 'table,record,sys_created_on', limit: 20 });
        out.offline_deny_list = r.records || [];
        if ((r.records || []).length) findings.push('The table or record is on the incremental offline deny list, so incremental offline sync skips it.');
      }
      if (await tableExists(client, 'sys_sg_data_item')) {
        const r = await client.queryRecords({ table: 'sys_sg_data_item', query: `table=${table}`, fields: 'sys_id,name,query_condition,offline_query_condition', limit: 50, displayValue: 'all' });
        out.mobile_data_items = (r.records || []).map((d) => ({ sys_id: val(d.sys_id), name: disp(d.name), query_condition: disp(d.query_condition), offline_query_condition: disp(d.offline_query_condition) }));
        if (!(r.records || []).length) findings.push(`No mobile data item reads ${table}, so no mobile screen lists these records.`);
        else findings.push('Check the data item conditions above: a record outside query_condition (online) or offline_query_condition (offline) never reaches the device.');
      }
      findings.push('If a single field is missing, check it is on the record screen for this data item (Mobile App Builder), that the technician can read it (field ACL), and that it is not hidden by a UI policy on the mobile form.');
      out.findings = findings;
      return out;
    }

    case 'fsm_dispatch_task': {
      if (!args.assigned_to && !args.crew) throw new ServiceNowError('Give assigned_to or crew', 'INVALID_REQUEST');
      const task = await resolveTask(client, args.task);
      if (CLOSED.has(val(task.state))) throw new ServiceNowError(`Task ${disp(task.number)} is closed or cancelled and cannot be dispatched`, 'INVALID_REQUEST');
      const update: Rec = { state: FSM_TASK_STATES.assigned };
      if (args.assigned_to) update.assigned_to = await resolveRef(client, 'sys_user', args.assigned_to, ['user_name', 'name', 'email'], 'assigned_to');
      if (args.crew) update.assigned_crew = await resolveRef(client, 'wm_crew', args.crew, ['name'], 'crew');
      if (args.work_note) update.work_notes = String(args.work_note).slice(0, 4000);
      const result = await client.updateRecord('wm_task', val(task.sys_id), update);
      return { action: 'dispatched', task: disp(task.number), sys_id: val(task.sys_id), assigned_to: update.assigned_to, assigned_crew: update.assigned_crew, state: 'Assigned', result };
    }

    case 'fsm_update_task_status': {
      const target = FSM_TASK_STATES[String(args.status)];
      if (!target) throw new ServiceNowError(`status must be one of: ${Object.keys(FSM_TASK_STATES).join(', ')}`, 'INVALID_REQUEST');
      const closing = target === '3' || target === '4';
      if (closing && !String(args.close_notes ?? '').trim()) throw new ServiceNowError('close_notes is required when closing a task', 'INVALID_REQUEST');
      const task = await resolveTask(client, args.task);
      if (CLOSED.has(val(task.state))) throw new ServiceNowError(`Task ${disp(task.number)} is already closed or cancelled`, 'INVALID_REQUEST');
      const update: Rec = { state: target };
      if (args.work_note) update.work_notes = String(args.work_note).slice(0, 4000);
      if (closing) update.close_notes = String(args.close_notes).slice(0, 4000);
      const result = await client.updateRecord('wm_task', val(task.sys_id), update);
      return { action: 'status_updated', task: disp(task.number), sys_id: val(task.sys_id), from_state: val(task.state), to_state: target, result };
    }

    default:
      return null;
  }
}
