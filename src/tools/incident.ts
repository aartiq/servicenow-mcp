/**
 * Incident Management tools: full ITSM incident lifecycle.
 * Read tools: Tier 0. Write tools: Tier 1 (WRITE_ENABLED=true).
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { qv } from '../utils/query.js';
import { requireWrite } from '../utils/permissions.js';

export function getIncidentToolDefinitions() {
  return [
    {
      name: 'create_incident',
      description: 'Create a new incident record (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          short_description: { type: 'string', description: 'Brief description of the issue' },
          urgency: { type: 'number', description: '1=High, 2=Medium, 3=Low' },
          impact: { type: 'number', description: '1=High, 2=Medium, 3=Low' },
          priority: { type: 'number', description: '1=Critical, 2=High, 3=Moderate, 4=Low' },
          description: { type: 'string', description: 'Detailed description' },
          assignment_group: { type: 'string', description: 'Assignment group name or sys_id' },
          caller_id: { type: 'string', description: 'Caller user name or sys_id' },
          category: { type: 'string', description: 'Incident category' },
          subcategory: { type: 'string', description: 'Incident subcategory' },
        },
        required: ['short_description'],
      },
    },
    {
      name: 'get_incident',
      description: 'Get full details of an incident by number (e.g. INC0012345) or sys_id',
      inputSchema: {
        type: 'object',
        properties: {
          number_or_sysid: { type: 'string', description: 'Incident number (INC...) or sys_id' },
        },
        required: ['number_or_sysid'],
      },
    },
    {
      name: 'update_incident',
      description: 'Update fields on an existing incident (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'System ID of the incident' },
          fields: { type: 'object', description: 'Key-value pairs to update (e.g., {"state": "2", "urgency": "1"})' },
        },
        required: ['sys_id', 'fields'],
      },
    },
    {
      name: 'resolve_incident',
      description: 'Resolve one incident: sets state to Resolved (6) and saves the resolution code and notes. It takes a sys_id, not a number, so look it up with get_incident first. To close one that is already resolved use close_incident, and to reopen or change other fields update_incident. (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'Incident 32-character sys_id, not the INC number' },
          resolution_code: { type: 'string', description: 'Resolution code as set up on the instance. The list differs between releases, for example "Solution provided". A code the instance does not have is refused, with the list to choose from' },
          resolution_notes: { type: 'string', description: 'How it was fixed' },
        },
        required: ['sys_id', 'resolution_code', 'resolution_notes'],
      },
    },
    {
      name: 'close_incident',
      description: 'Close a resolved incident (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'System ID of the incident' },
        },
        required: ['sys_id'],
      },
    },
    {
      name: 'add_work_note',
      description: 'Add an internal work note to any ITSM record (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Table name (e.g., "incident", "change_request")' },
          sys_id: { type: 'string', description: 'System ID of the record' },
          note: { type: 'string', description: 'Work note text (internal, not visible to end user)' },
        },
        required: ['table', 'sys_id', 'note'],
      },
    },
    {
      name: 'add_comment',
      description: 'Add a customer-visible comment to any ITSM record (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Table name (e.g., "incident")' },
          sys_id: { type: 'string', description: 'System ID of the record' },
          comment: { type: 'string', description: 'Comment text (visible to end user/caller)' },
        },
        required: ['table', 'sys_id', 'comment'],
      },
    },
  ];
}


/**
 * The instance's own spelling of a resolution code. ServiceNow accepts any text here and may then store a
 * different code, so an unknown one is refused with the list. When the list can't be read, the code goes through as given.
 */
async function resolutionCode(client: ServiceNowClient, wanted: string): Promise<string> {
  let codes: Array<{ value: string; label: string }> = [];
  try {
    const resp = await client.queryRecords({ table: 'sys_choice', query: 'name=incident^element=close_code^inactive=false^language=en', fields: 'value,label', limit: 100 });
    codes = (resp?.records ?? []).map((r: any) => ({ value: String(r.value?.value ?? r.value ?? ''), label: String(r.label?.display ?? r.label?.value ?? r.label ?? '') })).filter(c => c.value);
  } catch { /* no access to the list */ }
  if (codes.length === 0) return wanted;
  const same = (a: string): boolean => a.trim().toLowerCase() === wanted.trim().toLowerCase();
  const found = codes.find(c => same(c.value)) ?? codes.find(c => same(c.label));
  if (!found) throw new ServiceNowError(`This instance has no resolution code "${wanted}". Choose one of: ${codes.map(c => c.value).join(', ')}`, 'INVALID_REQUEST');
  return found.value;
}

export async function executeIncidentToolCall(
  client: ServiceNowClient,
  name: string,
  args: Record<string, any>
): Promise<any> {
  switch (name) {
    case 'create_incident': {
      requireWrite();
      if (!args.short_description) throw new ServiceNowError('short_description is required', 'INVALID_REQUEST');
      const result = await client.createRecord('incident', args);
      const iSid = typeof result.sys_id === 'object' ? result.sys_id?.value : result.sys_id;
      const iUrl = iSid && typeof (client as any).recordUrl === 'function' ? (client as any).recordUrl('incident', iSid) : undefined;
      return { ...result, url: iUrl, summary: `Created incident ${result.number || iSid}` };
    }
    case 'get_incident': {
      if (!args.number_or_sysid) throw new ServiceNowError('number_or_sysid is required', 'INVALID_REQUEST');
      if (/^[0-9a-f]{32}$/i.test(args.number_or_sysid)) {
        return await client.getRecord('incident', args.number_or_sysid, undefined, 'all');
      }
      const resp = await client.queryRecords({ table: 'incident', query: `number=${qv(args.number_or_sysid)}^ORsys_id=${qv(args.number_or_sysid)}`, limit: 1, displayValue: 'all' });
      if (resp.count === 0) throw new ServiceNowError(`Incident not found: ${args.number_or_sysid}`, 'NOT_FOUND');
      return resp.records[0];
    }
    case 'update_incident': {
      requireWrite();
      if (!args.sys_id || !args.fields) throw new ServiceNowError('sys_id and fields are required', 'INVALID_REQUEST');
      const result = await client.updateRecord('incident', args.sys_id, args.fields);
      return { ...result, summary: `Updated incident ${args.sys_id}` };
    }
    case 'resolve_incident': {
      requireWrite();
      if (!args.sys_id || !args.resolution_code || !args.resolution_notes)
        throw new ServiceNowError('sys_id, resolution_code, and resolution_notes are required', 'INVALID_REQUEST');
      const closeCode = await resolutionCode(client, String(args.resolution_code));
      const result = await client.updateRecord('incident', args.sys_id, {
        state: '6',
        close_code: closeCode,
        close_notes: args.resolution_notes,
      });
      return { ...result, summary: `Resolved incident ${args.sys_id}` };
    }
    case 'close_incident': {
      requireWrite();
      if (!args.sys_id) throw new ServiceNowError('sys_id is required', 'INVALID_REQUEST');
      const result = await client.updateRecord('incident', args.sys_id, { state: '7' });
      return { ...result, summary: `Closed incident ${args.sys_id}` };
    }
    case 'add_work_note': {
      requireWrite();
      if (!args.table || !args.sys_id || !args.note) throw new ServiceNowError('table, sys_id, and note are required', 'INVALID_REQUEST');
      const result: any = await client.updateRecord(args.table, args.sys_id, { work_notes: args.note });
      // A short confirmation: the full record would cost the model a few thousand tokens for nothing new.
      return {
        sys_id: result.sys_id, number: result.number, table: args.table, sys_updated_on: result.sys_updated_on,
        record_url: result.record_url, ...(result._write_warning ? { _write_warning: result._write_warning } : {}),
        summary: `Added work note to ${result.number || args.table + ' ' + args.sys_id}`,
      };
    }
    case 'add_comment': {
      requireWrite();
      if (!args.table || !args.sys_id || !args.comment) throw new ServiceNowError('table, sys_id, and comment are required', 'INVALID_REQUEST');
      const result: any = await client.updateRecord(args.table, args.sys_id, { comments: args.comment });
      // A short confirmation: the full record would cost the model a few thousand tokens for nothing new.
      return {
        sys_id: result.sys_id, number: result.number, table: args.table, sys_updated_on: result.sys_updated_on,
        record_url: result.record_url, ...(result._write_warning ? { _write_warning: result._write_warning } : {}),
        summary: `Added comment to ${result.number || args.table + ' ' + args.sys_id}`,
      };
    }
    default:
      return null;
  }
}
