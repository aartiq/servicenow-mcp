/**
 * Task Management tools.
 * Read tools: Tier 0. Write tools: Tier 1 (WRITE_ENABLED=true).
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { qv } from '../utils/query.js';
import { requireWrite } from '../utils/permissions.js';
import { more } from '../utils/counts.js';

export function getTaskToolDefinitions() {
  return [
    {
      name: 'get_task',
      description: 'Get details of any task record by number or sys_id',
      inputSchema: {
        type: 'object',
        properties: {
          number_or_sysid: { type: 'string', description: 'Task number or sys_id' },
        },
        required: ['number_or_sysid'],
      },
    },
    {
      name: 'update_task',
      description: 'Update fields on a task record (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'System ID of the task' },
          fields: { type: 'object', description: 'Key-value pairs to update' },
        },
        required: ['sys_id', 'fields'],
      },
    },
    {
      name: 'list_my_tasks',
      description: 'List open tasks assigned to the signed-in user (the account the connection runs as)',
      inputSchema: {
        type: 'object',
        properties: {
          limit: { type: 'number', description: 'Max tasks to return (default: 10)' },
        },
        required: [],
      },
    },
    {
      name: 'complete_task',
      description: 'Mark a task as complete (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'System ID of the task' },
          close_notes: { type: 'string', description: 'Optional closure notes' },
          state: { type: 'string', description: 'Closed state value to use (default: the table\'s closed-complete state, 3 for most tasks)' },
        },
        required: ['sys_id'],
      },
    },
  ];
}

export async function executeTaskToolCall(
  client: ServiceNowClient,
  name: string,
  args: Record<string, any>
): Promise<any> {
  switch (name) {
    case 'get_task': {
      if (!args.number_or_sysid) throw new ServiceNowError('number_or_sysid is required', 'INVALID_REQUEST');
      if (/^[0-9a-f]{32}$/i.test(args.number_or_sysid)) {
        return await client.getRecord('task', args.number_or_sysid);
      }
      const resp = await client.queryRecords({ table: 'task', query: `number=${qv(args.number_or_sysid)}^ORsys_id=${qv(args.number_or_sysid)}`, limit: 1 });
      if (resp.count === 0) throw new ServiceNowError(`Task not found: ${args.number_or_sysid}`, 'NOT_FOUND');
      return resp.records[0];
    }
    case 'update_task': {
      requireWrite();
      if (!args.sys_id || !args.fields) throw new ServiceNowError('sys_id and fields are required', 'INVALID_REQUEST');
      const result = await client.updateRecord('task', args.sys_id, args.fields);
      return { ...result, summary: `Updated task ${args.sys_id}` };
    }
    case 'list_my_tasks': {
      // The instance resolves gs.getUserID() to the account the request runs as, on every auth mode.
      const query = 'active=true^state!=3^assigned_to=javascript:gs.getUserID()';
      const resp = await client.queryRecords({ table: 'task', query, limit: args.limit || 10, orderBy: '-sys_updated_on' });
      return { count: resp.count, ...more(resp), tasks: resp.records };
    }
    case 'complete_task': {
      requireWrite();
      if (!args.sys_id) throw new ServiceNowError('sys_id is required', 'INVALID_REQUEST');
      // Most task tables use 3 = Closed Complete; some have their own closed state.
      const CLOSED: Record<string, Record<string, string>> = {
        incident: { state: '7' },
        problem_task: { state: '157', close_code: 'completed' },
        sn_customerservice_case: { state: '3' },
      };
      let cls = '';
      try { cls = String((await client.getRecord('task', args.sys_id, 'sys_class_name') as any).sys_class_name || ''); } catch { /* fall back to 3 */ }
      const data: Record<string, any> = args.state ? { state: String(args.state) } : { ...(CLOSED[cls] || { state: '3' }) };
      if (args.close_notes) data.close_notes = args.close_notes;
      const result = await client.updateRecord('task', args.sys_id, data);
      return { ...result, summary: `Completed task ${args.sys_id}` };
    }
    default:
      return null;
  }
}
