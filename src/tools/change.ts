/**
 * Change Request Management tools.
 * Read tools: Tier 0. Write tools: Tier 1 (WRITE_ENABLED=true).
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { storedChoice } from '../utils/choices.js';
import { qv } from '../utils/query.js';
import { CHANGE_STATES, mapChoice } from './vr-helpers.js';
import { requireWrite } from '../utils/permissions.js';
import { more } from '../utils/counts.js';

export function getChangeToolDefinitions() {
  return [
    {
      name: 'create_change_request',
      description: 'Create a new change request (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          short_description: { type: 'string', description: 'Brief description of the change' },
          description: { type: 'string', description: 'Detailed description and justification' },
          type: { type: 'string', description: 'Change type: "normal", "standard", "emergency"' },
          category: { type: 'string', description: 'Change category (e.g. "Software", "Hardware", "Network")' },
          risk: { type: 'string', description: 'Risk, by label or stored number. Standard values: 2 High, 3 Moderate, 4 Low' },
          impact: { type: 'string', description: 'Impact: "1"=High, "2"=Medium, "3"=Low' },
          priority: { type: 'string', description: 'Priority: "1"=Critical, "2"=High, "3"=Moderate, "4"=Low' },
          assignment_group: { type: 'string', description: 'Assignment group name or sys_id' },
          assigned_to: { type: 'string', description: 'Assignee username or sys_id' },
          start_date: { type: 'string', description: 'Planned start date (ISO: YYYY-MM-DD HH:MM:SS)' },
          end_date: { type: 'string', description: 'Planned end date (ISO: YYYY-MM-DD HH:MM:SS)' },
          implementation_plan: { type: 'string', description: 'Step-by-step implementation plan' },
          backout_plan: { type: 'string', description: 'Rollback plan if change fails' },
          test_plan: { type: 'string', description: 'Testing and validation steps' },
          cmdb_ci: { type: 'string', description: 'Affected CI sys_id' },
        },
        required: ['short_description', 'type'],
      },
    },
    {
      name: 'get_change_request',
      description: 'Get full details of a change request by number (CHG...) or sys_id',
      inputSchema: {
        type: 'object',
        properties: {
          number_or_sysid: { type: 'string', description: 'Change number (CHG...) or sys_id' },
        },
        required: ['number_or_sysid'],
      },
    },
    {
      name: 'update_change_request',
      description: 'Update fields on a change request (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'System ID of the change request' },
          fields: { type: 'object', description: 'Key-value pairs to update' },
        },
        required: ['sys_id', 'fields'],
      },
    },
    {
      name: 'list_change_requests',
      description: 'List change requests (change_request) by state or encoded query, with all fields. For one change use get_change_request, for a pre-approval check change_readiness, and to choose fields, sorting or paging query_records. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Encoded query, e.g. type=emergency^active=true. Combined with state' },
          state: { type: 'string', description: 'Change state: new, assess, authorize, scheduled, implement, review, closed, canceled, or the number (-5 to 4)' },
          limit: { type: 'number', description: 'Max changes to return (default 10)' },
        },
        required: [],
      },
    },
    {
      name: 'submit_change_for_approval',
      description: 'Move a change request to "Requested" state for approval (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'System ID of the change request' },
        },
        required: ['sys_id'],
      },
    },
    {
      name: 'close_change_request',
      description: 'Close a change request with close code and notes (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'System ID of the change request' },
          close_code: { type: 'string', description: 'Close code (e.g., "successful", "unsuccessful")' },
          close_notes: { type: 'string', description: 'Closure notes' },
        },
        required: ['sys_id', 'close_code', 'close_notes'],
      },
    },
    {
      name: 'schedule_cab_meeting',
      description: 'Record a CAB date on a change request: sets cab_date, marks CAB as required and adds a work note with the date, duration and attendee groups. It does not schedule a meeting: no CAB meeting record or agenda item is created and no calendar invites are sent (the result says so with cab_meeting_record_created: false and calendar_invites_sent: false). Use CAB Workbench on the instance for a real CAB agenda. Returns the updated change. Use get_change_request to check the change first and submit_change_for_approval to send it for approval. Requires WRITE_ENABLED=true.',
      inputSchema: {
        type: 'object',
        properties: {
          change_id: { type: 'string', description: 'Change request number (CHG...) or sys_id' },
          date: { type: 'string', description: 'ISO date for the CAB meeting' },
          duration_minutes: { type: 'number', description: 'Meeting duration in minutes' },
          attendees: { type: 'string', description: 'Comma-separated group names, written into the work note only' },
        },
        required: ['change_id', 'date'],
      },
    },
  ];
}

export async function executeChangeToolCall(
  client: ServiceNowClient,
  name: string,
  args: Record<string, any>
): Promise<any> {
  switch (name) {
    case 'create_change_request': {
      requireWrite();
      if (!args.short_description || !args.type)
        throw new ServiceNowError('short_description and type are required', 'INVALID_REQUEST');
      const data: Record<string, any> = {
        short_description: args.short_description,
        type: args.type,
      };
      if (args.description) data.description = args.description;
      if (args.category) data.category = args.category;
      for (const c of ['risk', 'impact', 'priority']) if (args[c]) data[c] = await storedChoice(client, ['change_request', 'task'], c, args[c]);
      if (args.assignment_group) data.assignment_group = args.assignment_group;
      if (args.assigned_to) data.assigned_to = args.assigned_to;
      if (args.start_date) data.start_date = args.start_date;
      if (args.end_date) data.end_date = args.end_date;
      if (args.implementation_plan) data.implementation_plan = args.implementation_plan;
      if (args.backout_plan) data.backout_plan = args.backout_plan;
      if (args.test_plan) data.test_plan = args.test_plan;
      if (args.cmdb_ci) data.cmdb_ci = args.cmdb_ci;
      // On instances with change models, type is derived from chg_model (a bare type=standard is reset to
      // normal), so point chg_model at the model named after the type.
      try {
        const model = await client.queryRecords({ table: 'chg_model', query: `name=${qv(args.type, 'type')}^ORname=${qv(String(args.type).charAt(0).toUpperCase() + String(args.type).slice(1), 'type')}`, limit: 1, fields: 'sys_id' });
        if (model.count) data.chg_model = String((model.records[0] as any).sys_id);
      } catch { /* no change models on this instance: type alone applies */ }
      const result = await client.createRecord('change_request', data);
      const cSid = typeof result.sys_id === 'object' ? result.sys_id?.value : result.sys_id;
      const cUrl = cSid && typeof (client as any).recordUrl === 'function' ? (client as any).recordUrl('change_request', cSid) : undefined;
      return { ...result, url: cUrl, summary: `Created change request: ${result.number || cSid}` };
    }
    case 'get_change_request': {
      if (!args.number_or_sysid) throw new ServiceNowError('number_or_sysid is required', 'INVALID_REQUEST');
      if (/^[0-9a-f]{32}$/i.test(args.number_or_sysid)) {
        return await client.getRecord('change_request', args.number_or_sysid);
      }
      const resp = await client.queryRecords({ table: 'change_request', query: `number=${qv(args.number_or_sysid)}^ORsys_id=${qv(args.number_or_sysid)}`, limit: 1 });
      if (resp.count === 0) throw new ServiceNowError(`Change request not found: ${args.number_or_sysid}`, 'NOT_FOUND');
      return resp.records[0];
    }
    case 'update_change_request': {
      requireWrite();
      if (!args.sys_id || !args.fields) throw new ServiceNowError('sys_id and fields are required', 'INVALID_REQUEST');
      const result = await client.updateRecord('change_request', args.sys_id, args.fields);
      return { ...result, summary: `Updated change request ${args.sys_id}` };
    }
    case 'list_change_requests': {
      let query = args.query || '';
      if (args.state) {
        const st = mapChoice(CHANGE_STATES, args.state, 'change state');
        query = query ? `${query}^state=${qv(st)}` : `state=${qv(st)}`;
      }
      const resp = await client.queryRecords({ table: 'change_request', query: query || undefined, limit: args.limit || 10 });
      return { count: resp.count, ...more(resp), records: resp.records };
    }
    case 'submit_change_for_approval': {
      requireWrite();
      if (!args.sys_id) throw new ServiceNowError('sys_id is required', 'INVALID_REQUEST');
      // "Request Approval" moves a change out of New: normal -> Assess (-4), emergency -> Authorize (-3),
      // standard (pre-approved) -> Scheduled (-2). The previous state=-5 was New, i.e. a no-op.
      const cur = await client.getRecord('change_request', args.sys_id, 'state,type');
      const type = String((cur as any).type || 'normal');
      const next = type === 'emergency' ? '-3' : type === 'standard' ? '-2' : '-4';
      let result;
      try {
        result = await client.updateRecord('change_request', args.sys_id, { state: next });
      } catch (e) {
        if (e instanceof Error && /State Transition/i.test(e.message)) {
          throw new ServiceNowError(`The ${type} change model blocked the move out of New. It usually needs an assignment group (and for normal changes an assignee/planned dates) before approval can be requested. ServiceNow said: ${e.message}`, 'INVALID_STATE');
        }
        throw e;
      }
      const after = String((result as any).state ?? '');
      // Approval engines may move the change on immediately (e.g. no approvers needed), so only New is a failure.
      if (after === '-5') {
        throw new ServiceNowError(`Change ${args.sys_id} stayed in New; the change model did not allow the move to ${next}. Check mandatory fields (assignment group, planned dates, CI) for the ${type} model.`, 'INVALID_STATE');
      }
      return { ...result, summary: `Submitted ${type} change request ${args.sys_id} for approval (state now ${after || next})` };
    }
    case 'close_change_request': {
      requireWrite();
      if (!args.sys_id || !args.close_code || !args.close_notes)
        throw new ServiceNowError('sys_id, close_code, and close_notes are required', 'INVALID_REQUEST');
      // The change model only allows Closed from Review (and Implement > Review). Walk forward from
      // Scheduled/Implement/Review; anything earlier still needs its approvals, so explain that.
      const cur = await client.getRecord('change_request', args.sys_id, 'state,number');
      const state = String((cur as any).state);
      if (state === '3') {
        return { ...cur, already_closed: true, summary: `Change ${(cur as any).number || args.sys_id} is already closed; nothing was changed.` };
      }
      const order = ['-2', '-1', '0'];
      if (!order.includes(state) && state !== '3') {
        throw new ServiceNowError(
          `Change ${args.sys_id} is in state ${state}; the change model only closes changes from Scheduled, Implement or Review. Get it approved and scheduled first (submit_change_for_approval, then approve).`,
          'INVALID_STATE',
        );
      }
      for (const step of order.slice(order.indexOf(state) + 1)) {
        await client.updateRecord('change_request', args.sys_id, { state: step });
      }
      const result = await client.updateRecord('change_request', args.sys_id, {
        state: '3',
        close_code: args.close_code,
        close_notes: args.close_notes,
      });
      return { ...result, summary: `Closed change request ${args.sys_id}` };
    }
    case 'schedule_cab_meeting': {
      requireWrite();
      if (!args.change_id || !args.date)
        throw new ServiceNowError('change_id and date are required', 'INVALID_REQUEST');
      let sysId = args.change_id;
      if (!/^[0-9a-f]{32}$/i.test(args.change_id)) {
        const resp = await client.queryRecords({ table: 'change_request', query: `number=${qv(args.change_id)}^ORsys_id=${qv(args.change_id)}`, limit: 1 });
        if (resp.count === 0) throw new ServiceNowError(`Change request not found: ${args.change_id}`, 'NOT_FOUND');
        sysId = resp.records[0].sys_id;
      }
      const workNote = 'CAB review date set to ' + args.date
        + (args.duration_minutes ? ', duration: ' + args.duration_minutes + ' minutes' : '')
        + (args.attendees ? ', attendees: ' + args.attendees : '');
      const result = await client.updateRecord('change_request', sysId, {
        cab_date: args.date,
        cab_required: 'true',
        work_notes: workNote,
      });
      // Say exactly what happened: three fields on the change were written. No meeting exists anywhere.
      return {
        ...result,
        action: 'cab_date_recorded',
        cab_date: args.date,
        cab_meeting_record_created: false,
        calendar_invites_sent: false,
        summary: `Recorded CAB date ${args.date} on change ${args.change_id} (cab_date, cab_required and a work note). No CAB meeting record was created and no invites were sent.`,
        note: 'To put the change on a real CAB agenda, add it in CAB Workbench on the instance (a CAB meeting and agenda item), or send the invites from your calendar.',
      };
    }
    default:
      return null;
  }
}
