/**
 * HR Service Delivery (HRSD) tools: full lifecycle for HR cases, services, and profiles.
 * Read tools: Tier 0. Write tools: Tier 1 (WRITE_ENABLED=true).
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { storedChoice } from '../utils/choices.js';
import { qv } from '../utils/query.js';
import { requireWrite } from '../utils/permissions.js';

export function getHrsdToolDefinitions() {
  return [
    {
      name: 'create_hr_case',
      description: 'Create a new HR Service Delivery case (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          short_description: { type: 'string', description: 'Brief description of the HR request' },
          hr_service: { type: 'string', description: 'HR service sys_id or name (e.g. "Onboarding", "Offboarding")' },
          subject_person: { type: 'string', description: 'User sys_id or username the case is about' },
          description: { type: 'string', description: 'Full details of the HR request' },
          assignment_group: { type: 'string', description: 'HR assignment group name or sys_id' },
          priority: { type: 'number', description: '1=Critical, 2=High, 3=Moderate, 4=Low' },
        },
        required: ['short_description', 'hr_service'],
      },
    },
    {
      name: 'get_hr_case',
      description: 'Get full details of an HR case by number (e.g. HRCS0001234) or sys_id',
      inputSchema: {
        type: 'object',
        properties: {
          number_or_sysid: { type: 'string', description: 'HR case number (HRCS...) or sys_id' },
        },
        required: ['number_or_sysid'],
      },
    },
    {
      name: 'update_hr_case',
      description: 'Update fields on an existing HR case (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'System ID of the HR case' },
          fields: { type: 'object', description: 'Key-value pairs to update' },
        },
        required: ['sys_id', 'fields'],
      },
    },
    {
      name: 'list_hr_cases',
      description: 'List HR cases with optional filters (status, subject person, service)',
      inputSchema: {
        type: 'object',
        properties: {
          state: { type: 'string', description: 'open or closed, or one state by label or stored number, e.g. Work in Progress' },
          subject_person: { type: 'string', description: 'User sys_id or username to filter by' },
          hr_service: { type: 'string', description: 'HR service name or sys_id' },
          limit: { type: 'number', description: 'Max records to return (default 25)' },
          query: { type: 'string', description: 'Additional encoded query string' },
        },
        required: [],
      },
    },
    {
      name: 'close_hr_case',
      description: 'Close an HR case with resolution notes (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'System ID of the HR case' },
          close_notes: { type: 'string', description: 'Resolution or closure notes' },
          close_code: { type: 'string', description: 'Closure code, e.g. Resolved or Withdrawn. An HR case has no code field, so it is written at the start of the close notes' },
        },
        required: ['sys_id', 'close_notes'],
      },
    },
    {
      name: 'list_hr_services',
      description: 'List HR services (sn_hr_core_service), such as onboarding, benefits or payroll, to find the hr_service value create_hr_case needs. Use get_hr_service for one service, and list_catalog_items for the IT service catalog. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          active: { type: 'boolean', description: 'Only active services (default true). false returns active and inactive' },
          query: { type: 'string', description: 'Text to find in the name or description, e.g. payroll' },
          limit: { type: 'number', description: 'Max services to return (default 50)' },
        },
        required: [],
      },
    },
    {
      name: 'get_hr_service',
      description: 'Get details of a specific HR service including its tasks and SLAs',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id_or_name: { type: 'string', description: 'HR service sys_id or exact name' },
        },
        required: ['sys_id_or_name'],
      },
    },
    {
      name: 'get_hr_profile',
      description: 'Get the HR profile for a user (employment details, department, manager)',
      inputSchema: {
        type: 'object',
        properties: {
          user_identifier: { type: 'string', description: 'Username, email, or sys_id of the user' },
        },
        required: ['user_identifier'],
      },
    },
    {
      name: 'update_hr_profile',
      description: 'Update HR profile fields for a user (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          user_sys_id: { type: 'string', description: 'sys_id of the user whose profile to update' },
          fields: { type: 'object', description: 'HR profile fields to update (e.g., {"department": "Engineering"})' },
        },
        required: ['user_sys_id', 'fields'],
      },
    },
    {
      name: 'list_hr_tasks',
      description: 'List HR tasks associated with an HR case',
      inputSchema: {
        type: 'object',
        properties: {
          hr_case_sysid: { type: 'string', description: 'sys_id of the parent HR case' },
          state: { type: 'string', description: 'open or closed, or one state by label or stored number' },
        },
        required: ['hr_case_sysid'],
      },
    },
    {
      name: 'create_hr_task',
      description: 'Create a task within an HR case (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          hr_case_sysid: { type: 'string', description: 'sys_id of the parent HR case' },
          short_description: { type: 'string', description: 'Brief description of the task' },
          assigned_to: { type: 'string', description: 'User sys_id or username to assign the task to' },
          due_date: { type: 'string', description: 'Due date in ISO 8601 format' },
        },
        required: ['hr_case_sysid', 'short_description'],
      },
    },
    {
      name: 'get_hr_case_activity',
      description: 'Get the full activity log and journal entries for an HR case',
      inputSchema: {
        type: 'object',
        properties: {
          hr_case_sysid: { type: 'string', description: 'sys_id of the HR case' },
        },
        required: ['hr_case_sysid'],
      },
    },
    // ─── Onboarding / Offboarding ─────────────────────────────────────
    {
      name: 'create_onboarding_case',
      description: 'Create one HR case (sn_hr_core_case) for a new starter, using the onboarding HR service. The start date goes in the title and the job title in the description. It adds no tasks itself, so use create_hr_task for those. For a leaver use create_offboarding_case, and for any other HR matter create_hr_case. (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          employee_sys_id: { type: 'string', description: 'New starter\'s user 32-character sys_id' },
          start_date: { type: 'string', description: 'Start date, e.g. 2027-02-01' },
          department: { type: 'string', description: 'Department sys_id, sent unchanged' },
          manager: { type: 'string', description: 'Manager\'s user sys_id, written to the case description. The case is not assigned to them' },
          location: { type: 'string', description: 'Location sys_id, sent unchanged' },
          job_title: { type: 'string', description: 'Job title, written to the case description' },
          hr_service: { type: 'string', description: 'HR service sys_id or exact name (default: the first active service whose name contains "onboard")' },
        },
        required: ['employee_sys_id', 'start_date'],
      },
    },
    {
      name: 'create_offboarding_case',
      description: 'Create one HR case (sn_hr_core_case) for a leaver, using the offboarding HR service. The last day goes in the title and the reason in the description. It adds no tasks itself, so use create_hr_task for those. For a joiner use create_onboarding_case, and for any other HR matter create_hr_case. (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          employee_sys_id: { type: 'string', description: 'Leaver\'s user 32-character sys_id' },
          last_day: { type: 'string', description: 'Last working day, e.g. 2027-03-31' },
          reason: { type: 'string', description: 'Reason for leaving, e.g. resignation, retirement' },
          hr_service: { type: 'string', description: 'HR service sys_id or exact name (default: the first active service whose name contains "offboard")' },
          manager: { type: 'string', description: 'Manager\'s user sys_id, written to the case description. The case is not assigned to them' },
        },
        required: ['employee_sys_id', 'last_day'],
      },
    },
    {
      name: 'get_hr_lifecycle_events',
      description: 'Get HR lifecycle events for an employee (promotions, transfers, leaves)',
      inputSchema: {
        type: 'object',
        properties: {
          employee_sys_id: { type: 'string', description: 'Employee user sys_id' },
          event_type: { type: 'string', description: 'Filter by type: promotion, transfer, leave, onboarding, offboarding' },
          limit: { type: 'number', description: 'Max records (default 25)' },
        },
        required: ['employee_sys_id'],
      },
    },
    {
      name: 'list_hr_document_templates',
      description: 'List available HR document templates (offer letters, contracts, policies)',
      inputSchema: {
        type: 'object',
        properties: {
          category: { type: 'string', description: 'Filter by category: onboarding, offboarding, benefits, policy' },
          active: { type: 'boolean', description: 'Filter active only (default true)' },
          limit: { type: 'number', description: 'Max records (default 25)' },
        },
        required: [],
      },
    },
  ];
}

/** The state filter for HR records. "open" and "closed" cover several states, so they use the active flag. */
async function hrState(client: ServiceNowClient, table: string, state: unknown): Promise<string> {
  const word = String(state).trim().toLowerCase();
  return word === 'open' || word === 'closed' ? `active=${word === 'open'}` : `state=${qv(await storedChoice(client, [table, 'task'], 'state', state))}`;
}

async function withPlugin<T>(plugin: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ServiceNowError && /Invalid table/i.test(e.message)) {
      throw new ServiceNowError(`This needs the ${plugin} plugin, which isn't active on this instance.`, 'PLUGIN_NOT_ACTIVE');
    }
    throw e;
  }
}

/** hr_service is a reference: resolve a sys_id, an exact name, or the first active service matching a keyword. */
async function resolveHrService(client: ServiceNowClient, value: string | undefined, keyword: string): Promise<string> {
  if (value && /^[0-9a-f]{32}$/i.test(value)) return value;
  const query = value ? `name=${qv(value)}^ORvalue=${qv(value)}` : `active=true^nameLIKE${qv(keyword)}^ORvalueLIKE${qv(keyword)}`;
  const found = await client.queryRecords({ table: 'sn_hr_core_service', query, limit: 1, fields: 'sys_id' });
  if (!found.count) {
    throw new ServiceNowError(
      value ? `HR service not found: ${value}` : `No active HR service matching "${keyword}" exists on this instance; pass hr_service (sys_id or name).`,
      'NOT_FOUND',
    );
  }
  return String((found.records[0] as any).sys_id);
}

/** Case description lines. */
const describe = (lines: Array<string | false | undefined>): { description?: string } => {
  const text = lines.filter(Boolean).join('\n');
  return text ? { description: text } : {};
};

/** The name of a user, or the value as given when it cannot be read. */
async function personName(client: ServiceNowClient, user: unknown): Promise<string> {
  const id = String(user);
  if (!/^[0-9a-f]{32}$/i.test(id)) return id;
  const rec: any = await client.getRecord('sys_user', id, 'name').catch(() => undefined);
  return rec?.name ? `${rec.name} (${id})` : id;
}

/** What a joiner or leaver case did and did not set up. */
function caseOutcome(result: any): { created: string[]; not_created: string[]; summary: string } {
  const number = result?.number || result?.sys_id || '';
  return {
    created: [`HR case ${number}`.trim()],
    not_created: ['HR tasks: none were added by this call. Add them with create_hr_task.', 'Case assignment: left to the assignment rules of the HR service.'],
    summary: `Created HR case ${number}. No tasks were added and nobody was assigned by this call.`,
  };
}

export async function executeHrsdToolCall(
  client: ServiceNowClient,
  name: string,
  args: Record<string, any>
): Promise<any> {
  switch (name) {
    case 'create_hr_case': {
      requireWrite();
      if (!args.short_description || !args.hr_service)
        throw new ServiceNowError('short_description and hr_service are required', 'INVALID_REQUEST');
      const payload: Record<string, any> = { ...args };
      const result = await client.createRecord('sn_hr_core_case', payload);
      return { ...result, summary: `Created HR case ${result.number || result.sys_id}` };
    }
    case 'get_hr_case': {
      if (!args.number_or_sysid) throw new ServiceNowError('number_or_sysid is required', 'INVALID_REQUEST');
      if (/^[0-9a-f]{32}$/i.test(args.number_or_sysid)) {
        return await client.getRecord('sn_hr_core_case', args.number_or_sysid);
      }
      const resp = await client.queryRecords({ table: 'sn_hr_core_case', query: `number=${qv(args.number_or_sysid)}`, limit: 1 });
      if (resp.count === 0) throw new ServiceNowError(`HR case not found: ${args.number_or_sysid}`, 'NOT_FOUND');
      return resp.records[0];
    }
    case 'update_hr_case': {
      requireWrite();
      if (!args.sys_id || !args.fields) throw new ServiceNowError('sys_id and fields are required', 'INVALID_REQUEST');
      const result = await client.updateRecord('sn_hr_core_case', args.sys_id, args.fields);
      return { ...result, summary: `Updated HR case ${args.sys_id}` };
    }
    case 'list_hr_cases': {
      const parts: string[] = [];
      if (args.state) parts.push(await hrState(client, 'sn_hr_core_case', args.state));
      if (args.subject_person) parts.push(`subject_person.user_name=${qv(args.subject_person)}^ORsubject_person=${qv(args.subject_person)}`);
      if (args.hr_service) parts.push(`hr_service.name=${qv(args.hr_service)}^ORhr_service=${qv(args.hr_service)}`);
      if (args.query) parts.push(args.query);
      const resp = await client.queryRecords({ table: 'sn_hr_core_case', query: parts.join('^') || '', limit: args.limit ?? 25 });
      return resp;
    }
    case 'close_hr_case': {
      requireWrite();
      if (!args.sys_id || !args.close_notes) throw new ServiceNowError('sys_id and close_notes are required', 'INVALID_REQUEST');
      const result = await client.updateRecord('sn_hr_core_case', args.sys_id, {
        state: '3', // Closed Complete (sn_hr_core_case.state is an integer choice)
        close_notes: args.close_code ? `${args.close_code}: ${args.close_notes}` : args.close_notes,
      });
      return { ...result, summary: `Closed HR case ${args.sys_id}`, ...(args.close_code ? { note: 'An HR case has no closure code field, so the code was written at the start of the close notes.' } : {}) };
    }
    case 'list_hr_services': {
      const q = args.query ? `nameCONTAINS${qv(args.query)}^ORdescriptionCONTAINS${qv(args.query)}` : '';
      const active = args.active !== false ? 'active=true^' : '';
      const resp = await client.queryRecords({ table: 'sn_hr_core_service', query: `${active}${q}`, limit: args.limit ?? 50 });
      return resp;
    }
    case 'get_hr_service': {
      if (!args.sys_id_or_name) throw new ServiceNowError('sys_id_or_name is required', 'INVALID_REQUEST');
      if (/^[0-9a-f]{32}$/i.test(args.sys_id_or_name)) {
        return await client.getRecord('sn_hr_core_service', args.sys_id_or_name);
      }
      const resp = await client.queryRecords({ table: 'sn_hr_core_service', query: `name=${qv(args.sys_id_or_name)}`, limit: 1 });
      if (resp.count === 0) throw new ServiceNowError(`HR service not found: ${args.sys_id_or_name}`, 'NOT_FOUND');
      return resp.records[0];
    }
    case 'get_hr_profile': {
      if (!args.user_identifier) throw new ServiceNowError('user_identifier is required', 'INVALID_REQUEST');
      const userQ = /^[0-9a-f]{32}$/i.test(args.user_identifier)
        ? `user=${qv(args.user_identifier)}`
        : `user.user_name=${qv(args.user_identifier)}`;
      const resp = await client.queryRecords({ table: 'sn_hr_core_profile', query: userQ, limit: 1 });
      if (resp.count === 0) throw new ServiceNowError(`HR profile not found for: ${args.user_identifier}`, 'NOT_FOUND');
      return resp.records[0];
    }
    case 'update_hr_profile': {
      requireWrite();
      if (!args.user_sys_id || !args.fields) throw new ServiceNowError('user_sys_id and fields are required', 'INVALID_REQUEST');
      const profileResp = await client.queryRecords({ table: 'sn_hr_core_profile', query: `user=${qv(args.user_sys_id)}`, limit: 1 });
      if (profileResp.count === 0) throw new ServiceNowError(`No HR profile found for user ${args.user_sys_id}`, 'NOT_FOUND');
      const profileSysId = String(profileResp.records[0].sys_id);
      const result = await client.updateRecord('sn_hr_core_profile', profileSysId, args.fields);
      return { ...result, summary: `Updated HR profile for user ${args.user_sys_id}` };
    }
    case 'list_hr_tasks': {
      if (!args.hr_case_sysid) throw new ServiceNowError('hr_case_sysid is required', 'INVALID_REQUEST');
      const q = `parent=${qv(args.hr_case_sysid)}${args.state ? `^${await hrState(client, 'sn_hr_core_task', args.state)}` : ''}`;
      return await client.queryRecords({ table: 'sn_hr_core_task', query: q, limit: 50 });
    }
    case 'create_hr_task': {
      requireWrite();
      if (!args.hr_case_sysid || !args.short_description)
        throw new ServiceNowError('hr_case_sysid and short_description are required', 'INVALID_REQUEST');
      const payload: Record<string, any> = { parent: args.hr_case_sysid, short_description: args.short_description };
      if (args.assigned_to) payload.assigned_to = args.assigned_to;
      if (args.due_date) payload.due_date = args.due_date;
      const result = await client.createRecord('sn_hr_core_task', payload);
      return { ...result, summary: `Created HR task ${result.number || result.sys_id}` };
    }
    case 'get_hr_case_activity': {
      if (!args.hr_case_sysid) throw new ServiceNowError('hr_case_sysid is required', 'INVALID_REQUEST');
      return await client.queryRecords({ table: 'sys_journal_field', query: `element_id=${qv(args.hr_case_sysid)}`, limit: 100 });
    }
    case 'create_onboarding_case': {
      requireWrite();
      if (!args.employee_sys_id || !args.start_date) throw new ServiceNowError('employee_sys_id and start_date are required', 'INVALID_REQUEST');
      const onboardingService = await resolveHrService(client, args.hr_service, 'onboard');
      const result = await client.createRecord('sn_hr_core_case', {
        short_description: `Employee Onboarding - ${args.start_date}`,
        hr_service: onboardingService,
        subject_person: args.employee_sys_id,
        ...(args.department ? { department: args.department } : {}),
        ...(args.location ? { location: args.location } : {}),
        ...describe([args.job_title && `Job title: ${args.job_title}`, args.manager && `Manager: ${await personName(client, args.manager)}`]),
      });
      return { action: 'created', type: 'onboarding', ...result, ...caseOutcome(result) };
    }
    case 'create_offboarding_case': {
      requireWrite();
      if (!args.employee_sys_id || !args.last_day) throw new ServiceNowError('employee_sys_id and last_day are required', 'INVALID_REQUEST');
      const offboardingService = await resolveHrService(client, args.hr_service, 'offboard');
      const result = await client.createRecord('sn_hr_core_case', {
        short_description: `Employee Offboarding - ${args.last_day}`,
        hr_service: offboardingService,
        subject_person: args.employee_sys_id,
        ...describe([args.reason && `Offboarding reason: ${args.reason}`, args.manager && `Manager: ${await personName(client, args.manager)}`]),
      });
      return { action: 'created', type: 'offboarding', ...result, ...caseOutcome(result) };
    }
    case 'get_hr_lifecycle_events': {
      if (!args.employee_sys_id) throw new ServiceNowError('employee_sys_id is required', 'INVALID_REQUEST');
      // Lifecycle events are HR cases on sn_hr_le_case; the event type lives on the case's
      // HR service -> Lifecycle Event Type (event_type: onboarding, offboarding, transitions, hr_services).
      let query = `subject_person=${qv(args.employee_sys_id)}`;
      if (args.event_type) query += `^hr_service.le_type.event_type=${qv(args.event_type)}^ORhr_service.le_type.titleLIKE${qv(args.event_type)}`;
      return await withPlugin('HR Lifecycle Events (com.sn_hr_lifecycle_events)', () => client.queryRecords({
        table: 'sn_hr_le_case',
        query,
        limit: args.limit ?? 25,
        orderBy: '-sys_created_on',
        fields: 'sys_id,number,short_description,state,hr_service,subject_person,opened_for,opened_at,closed_at,le_progress,sys_created_on',
      }));
    }
    case 'list_hr_document_templates': {
      const parts: string[] = [];
      if (args.active !== false) parts.push('active=true');
      if (args.category) parts.push(`category.nameLIKE${qv(args.category)}`);
      return await withPlugin('Document Templates (com.snc.document_templates)', () => client.queryRecords({
        table: 'sn_doc_template',
        query: parts.join('^') || '',
        limit: args.limit ?? 25,
        fields: 'sys_id,name,category,table,active,state,owner,signing_type,sys_updated_on',
      }));
    }
    default:
      return null;
  }
}
