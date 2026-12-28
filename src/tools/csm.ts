/**
 * Customer Service Management (CSM) tools: cases, consumers, accounts, and contacts.
 * Read tools: Tier 0. Write tools: Tier 1 (WRITE_ENABLED=true).
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { qv } from '../utils/query.js';
import { requireWrite } from '../utils/permissions.js';

/** A case stores its resolution code as a number. Accepts the label too, and refuses one ServiceNow does not have. */
async function resolutionCode(client: ServiceNowClient, code: string): Promise<string> {
  if (/^\d+$/.test(code)) return code;
  const choices = await client.queryRecords({ table: 'sys_choice', query: 'name=sn_customerservice_case^element=resolution_code^inactive=false^language=en', fields: 'label,value', limit: 100 });
  const found = choices.records.find((c: any) => String(c.label).trim().toLowerCase() === code.trim().toLowerCase());
  if (found) return String(found.value);
  throw new ServiceNowError(`"${code}" is not a resolution code of a case. Use one of: ${choices.records.map((c: any) => `${c.label} (${c.value})`).join(', ') || 'none could be read'}. Nothing was changed.`, 'INVALID_REQUEST');
}

export function getCsmToolDefinitions() {
  return [
    {
      name: 'create_csm_case',
      description: 'Create a new Customer Service case (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          short_description: { type: 'string', description: 'Brief summary of the customer issue' },
          account: { type: 'string', description: 'Account name or sys_id' },
          contact: { type: 'string', description: 'Contact name or sys_id (the person raising the case)' },
          category: { type: 'string', description: 'Case category (e.g., "Product", "Billing", "Technical")' },
          subcategory: { type: 'string', description: 'Case subcategory' },
          priority: { type: 'number', description: '1=Critical, 2=High, 3=Moderate, 4=Low' },
          description: { type: 'string', description: 'Detailed description of the customer issue' },
          product: { type: 'string', description: 'Product or service sys_id related to the case' },
          assignment_group: { type: 'string', description: 'CSM assignment group' },
        },
        required: ['short_description'],
      },
    },
    {
      name: 'get_csm_case',
      description: 'Get full details of a CSM case by number (e.g. CS0001234) or sys_id',
      inputSchema: {
        type: 'object',
        properties: {
          number_or_sysid: { type: 'string', description: 'Case number (CS...) or sys_id' },
        },
        required: ['number_or_sysid'],
      },
    },
    {
      name: 'update_csm_case',
      description: 'Update fields on an existing CSM case (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'System ID of the CSM case' },
          fields: { type: 'object', description: 'Key-value pairs of fields to update' },
        },
        required: ['sys_id', 'fields'],
      },
    },
    {
      name: 'list_csm_cases',
      description: 'List customer service cases (sn_customerservice_case), all filters combined. For one case use get_csm_case, for employee cases list_hr_cases, and for the customers themselves list_csm_accounts or list_csm_contacts. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          account: { type: 'string', description: 'Account sys_id or exact name' },
          contact: { type: 'string', description: 'Contact sys_id or exact name' },
          state: { type: 'string', description: 'State value as stored, normally a number, not the label' },
          priority: { type: 'number', description: 'Priority, 1 (highest) to 4' },
          limit: { type: 'number', description: 'Max cases to return (default 25)' },
          query: { type: 'string', description: 'Extra encoded query, e.g. active=true' },
        },
        required: [],
      },
    },
    {
      name: 'close_csm_case',
      description: 'Close a CSM case with resolution details (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'System ID of the CSM case' },
          resolution_code: { type: 'string', description: 'Resolution code, as its label or stored number' },
          resolution_notes: { type: 'string', description: 'Detailed resolution notes' },
        },
        required: ['sys_id', 'resolution_notes'],
      },
    },
    {
      name: 'get_csm_account',
      description: 'Get details of a customer account including contacts and open cases count',
      inputSchema: {
        type: 'object',
        properties: {
          name_or_sysid: { type: 'string', description: 'Account name or sys_id' },
        },
        required: ['name_or_sysid'],
      },
    },
    {
      name: 'list_csm_accounts',
      description: 'List Customer Service Management customer accounts (customer_account), optionally filtered by text in the name. Only active accounts unless active is false. Returns the accounts and a count. Use get_csm_account for one account, list_csm_contacts for its contacts and list_csm_cases for its cases. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Text the account name contains, for example "Acme"' },
          active: { type: 'boolean', description: 'Filter to active accounts only (default true)' },
          limit: { type: 'number', description: 'Max records to return (default 50)' },
        },
        required: [],
      },
    },
    {
      name: 'get_csm_contact',
      description: 'Get details of a customer contact (name, account, phone, email)',
      inputSchema: {
        type: 'object',
        properties: {
          name_or_sysid: { type: 'string', description: 'Contact name, email, or sys_id' },
        },
        required: ['name_or_sysid'],
      },
    },
    {
      name: 'list_csm_contacts',
      description: 'List contacts for an account or search across all contacts',
      inputSchema: {
        type: 'object',
        properties: {
          account_sysid: { type: 'string', description: 'Filter contacts by account sys_id' },
          query: { type: 'string', description: 'Search by name or email' },
          limit: { type: 'number', description: 'Max records to return (default 25)' },
        },
        required: [],
      },
    },
    {
      name: 'get_csm_case_sla',
      description: 'Get SLA details and remaining time for a CSM case',
      inputSchema: {
        type: 'object',
        properties: {
          case_sysid: { type: 'string', description: 'sys_id of the CSM case' },
        },
        required: ['case_sysid'],
      },
    },
    {
      name: 'list_csm_products',
      description: 'List products and services available in the CSM catalog. Returns the identifying columns of each service, not the whole record: pass fields to choose others, or use get_record for one in full.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search products by name' },
          limit: { type: 'number', description: 'Max records to return (default 50, max 500)' },
          fields: { type: 'string', description: 'Comma-separated columns to return instead of the default list columns' },
        },
        required: [],
      },
    },
  ];
}

export async function executeCsmToolCall(
  client: ServiceNowClient,
  name: string,
  args: Record<string, any>
): Promise<any> {
  switch (name) {
    case 'create_csm_case': {
      requireWrite();
      if (!args.short_description) throw new ServiceNowError('short_description is required', 'INVALID_REQUEST');
      const result = await client.createRecord('sn_customerservice_case', args);
      return { ...result, summary: `Created CSM case ${result.number || result.sys_id}` };
    }
    case 'get_csm_case': {
      if (!args.number_or_sysid) throw new ServiceNowError('number_or_sysid is required', 'INVALID_REQUEST');
      if (/^[0-9a-f]{32}$/i.test(args.number_or_sysid)) {
        return await client.getRecord('sn_customerservice_case', args.number_or_sysid);
      }
      const resp = await client.queryRecords({ table: 'sn_customerservice_case', query: `number=${qv(args.number_or_sysid)}`, limit: 1 });
      if (resp.count === 0) throw new ServiceNowError(`CSM case not found: ${args.number_or_sysid}`, 'NOT_FOUND');
      return resp.records[0];
    }
    case 'update_csm_case': {
      requireWrite();
      if (!args.sys_id || !args.fields) throw new ServiceNowError('sys_id and fields are required', 'INVALID_REQUEST');
      const result = await client.updateRecord('sn_customerservice_case', args.sys_id, args.fields);
      return { ...result, summary: `Updated CSM case ${args.sys_id}` };
    }
    case 'list_csm_cases': {
      const parts: string[] = [];
      // A reference is matched by sys_id, a name through the referenced record.
      const ref = (field: string, value: unknown) => (/^[0-9a-f]{32}$/i.test(String(value).trim()) ? `${field}=${qv(String(value).trim())}` : `${field}.name=${qv(value)}`);
      if (args.account) parts.push(ref('account', args.account));
      if (args.contact) parts.push(ref('contact', args.contact));
      if (args.state) parts.push(`state=${qv(args.state)}`);
      if (args.priority) parts.push(`priority=${qv(args.priority)}`);
      if (args.query) parts.push(args.query);
      const resp = await client.queryRecords({ table: 'sn_customerservice_case', query: parts.join('^') || '', limit: args.limit ?? 25 });
      return resp;
    }
    case 'close_csm_case': {
      requireWrite();
      if (!args.sys_id || !args.resolution_notes) throw new ServiceNowError('sys_id and resolution_notes are required', 'INVALID_REQUEST');
      const code = args.resolution_code ? await resolutionCode(client, String(args.resolution_code)) : undefined;
      const result = await client.updateRecord('sn_customerservice_case', args.sys_id, {
        state: '3', // Closed (sn_customerservice_case.state is an integer choice)
        close_notes: args.resolution_notes,
        ...(code ? { resolution_code: code } : {}),
      });
      return { ...result, summary: `Closed CSM case ${args.sys_id}` };
    }
    case 'get_csm_account': {
      if (!args.name_or_sysid) throw new ServiceNowError('name_or_sysid is required', 'INVALID_REQUEST');
      if (/^[0-9a-f]{32}$/i.test(args.name_or_sysid)) {
        return await client.getRecord('customer_account', args.name_or_sysid);
      }
      const resp = await client.queryRecords({ table: 'customer_account', query: `name=${qv(args.name_or_sysid)}`, limit: 1 });
      if (resp.count === 0) throw new ServiceNowError(`Account not found: ${args.name_or_sysid}`, 'NOT_FOUND');
      return resp.records[0];
    }
    case 'list_csm_accounts': {
      const active = args.active !== false ? 'active=true' : '';
      const q = args.query ? `nameCONTAINS${qv(args.query)}` : '';
      const query = [active, q].filter(Boolean).join('^');
      return await client.queryRecords({ table: 'customer_account', query, limit: args.limit ?? 50 });
    }
    case 'get_csm_contact': {
      if (!args.name_or_sysid) throw new ServiceNowError('name_or_sysid is required', 'INVALID_REQUEST');
      if (/^[0-9a-f]{32}$/i.test(args.name_or_sysid)) {
        return await client.getRecord('customer_contact', args.name_or_sysid);
      }
      const resp = await client.queryRecords({
        table: 'customer_contact',
        query: `nameCONTAINS${qv(args.name_or_sysid)}^ORemail=${qv(args.name_or_sysid)}`,
        limit: 1,
      });
      if (resp.count === 0) throw new ServiceNowError(`Contact not found: ${args.name_or_sysid}`, 'NOT_FOUND');
      return resp.records[0];
    }
    case 'list_csm_contacts': {
      const parts: string[] = [];
      if (args.account_sysid) parts.push(`account=${qv(args.account_sysid)}`);
      if (args.query) parts.push(`nameCONTAINS${qv(args.query)}^ORemail=${qv(args.query)}`);
      return await client.queryRecords({ table: 'customer_contact', query: parts.join('^') || '', limit: args.limit ?? 25 });
    }
    case 'get_csm_case_sla': {
      if (!args.case_sysid) throw new ServiceNowError('case_sysid is required', 'INVALID_REQUEST');
      return await client.queryRecords({ table: 'task_sla', query: `task=${qv(args.case_sysid)}`, limit: 10 });
    }
    case 'list_csm_products': {
      const q = args.query ? `nameCONTAINS${qv(args.query)}` : '';
      return await client.queryRecords({
        table: 'cmdb_ci_service', query: q, limit: Math.min(Number(args.limit) > 0 ? Number(args.limit) : 50, 500),
        // A service CI has well over 100 columns. A list returns the ones that identify it.
        fields: typeof args.fields === 'string' && args.fields.trim() ? args.fields : 'sys_id,name,short_description,sys_class_name,operational_status,busines_criticality,service_classification,owned_by,sys_updated_on',
      });
    }
    default:
      return null;
  }
}
