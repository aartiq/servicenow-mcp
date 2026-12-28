/**
 * Approval-management parity tools: matches ServiceNow's Advanced Approval Management AI
 * MCP surface (quotes, ad-hoc approvers, routing preview, recall, history) but generalized
 * to any approvable record, not just CPQ quotes. Read: Tier 0. Actions: Tier 1 (WRITE_ENABLED).
 *
 * Tables:
 *   sysapproval_approver: approval requests (the approver rows)
 *   sysapproval_group: approval groups
 *   sn_quote_mgmt_core_quote: quotes (Quote Management)
 *   wf_approval / sys_approval_rule: routing definitions
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { qv } from '../utils/query.js';
import { requireWrite } from '../utils/permissions.js';
import { more } from '../utils/counts.js';
import { named } from '../utils/columns.js';

const QUOTE_TABLE = 'sn_quote_mgmt_core_quote';
const NO_QUOTES = 'Quotes need the Quote Management application (table sn_quote_mgmt_core_quote), which is not on this instance. If yours are in another table, pass its name as table.';

export function getApprovalsExtraToolDefinitions() {
  return [
    {
      name: 'get_quote',
      description: 'Get one sales quote by number or sys_id. It reads the Quote Management table (sn_quote_mgmt_core_quote), or the table you name. To search quotes use list_quotes, and for price books cpq_get_price_list. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          number: { type: 'string', description: 'Exact quote number. Give this or sys_id' },
          sys_id: { type: 'string', description: 'Quote sys_id. Used first when both are given' },
          table: { type: 'string', description: 'Quote table to read (default sn_quote_mgmt_core_quote)' },
        },
        required: [],
      },
    },
    {
      name: 'list_quotes',
      description: 'List sales quotes from Quote Management (sn_quote_mgmt_core_quote) or a table you name, optionally by state or account. For one quote use get_quote. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Quote table to read (default sn_quote_mgmt_core_quote)' },
          state: { type: 'string', description: 'Filter by state' },
          account: { type: 'string', description: 'Filter by account sys_id' },
          limit: { type: 'number', description: 'Max records (default 25)' },
        },
        required: [],
      },
    },
    {
      name: 'get_approval_history',
      description: 'List the approvals on one record (sysapproval_approver), with approver, state, order, comments and dates. It finds approvals on tasks, such as a change or request, and on records that are not tasks. For approvals still to come use preview_approval_routing, and for your own get_my_approvals. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          record: { type: 'string', description: 'sys_id of the record under approval, e.g. a change or request' },
          limit: { type: 'number', description: 'Max approvals to return (default 100)' },
        },
        required: ['record'],
      },
    },
    {
      name: 'preview_approval_routing',
      description: 'Preview the planned approver path for a record before/after submission (existing sysapproval_approver rows + matching approval rules)',
      inputSchema: {
        type: 'object',
        properties: {
          record: { type: 'string', description: 'sys_id of the record to preview routing for' },
          table: { type: 'string', description: 'Table of the record (to match approval rules)' },
        },
        required: ['record'],
      },
    },
    {
      name: 'add_adhoc_approver',
      description: 'Add an ad-hoc approver to an in-flight approval on a record (inserts a sysapproval_approver row). Requires WRITE_ENABLED=true',
      inputSchema: {
        type: 'object',
        properties: {
          record: { type: 'string', description: 'sys_id of the record under approval (sets sysapproval)' },
          approver: { type: 'string', description: 'sys_id of the user to add as approver' },
          source_table: { type: 'string', description: 'Table of the source record (source_table field)' },
        },
        required: ['record', 'approver'],
      },
    },
    {
      name: 'recall_approval_request',
      description: 'Recall/withdraw approval requests on a record by cancelling pending approver rows (state → cancelled/no_longer_required). Requires WRITE_ENABLED=true',
      inputSchema: {
        type: 'object',
        properties: {
          record: { type: 'string', description: 'sys_id of the record whose approvals to recall' },
        },
        required: ['record'],
      },
    },
    {
      name: 'submit_for_approval',
      description: 'Submit any record for approval by setting its approval field to "requested" (generic, not just change). Requires WRITE_ENABLED=true',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Table of the record' },
          sys_id: { type: 'string', description: 'sys_id of the record' },
          approval_field: { type: 'string', description: 'Approval field name (default "approval")' },
        },
        required: ['table', 'sys_id'],
      },
    },
  ];
}

/** Runs a quote read, and names the application when its table is not there. */
async function quotes<T>(args: Record<string, any>, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (err) {
    if (!args.table && /invalid table/i.test(err instanceof Error ? err.message : String(err))) throw new ServiceNowError(NO_QUOTES, 'PLUGIN_NOT_ACTIVE');
    throw err;
  }
}

export async function executeApprovalsExtraToolCall(
  client: ServiceNowClient,
  name: string,
  args: Record<string, any>,
): Promise<any> {
  switch (name) {
    case 'get_quote': {
      if (!args.sys_id && !args.number) throw new ServiceNowError('number or sys_id is required', 'INVALID_REQUEST');
      const table = args.table || QUOTE_TABLE;
      if (args.sys_id) return { table, quote: await quotes(args, () => client.getRecord(table, args.sys_id)) };
      const found = await quotes(args, () => client.queryRecords({ table, query: `number=${qv(args.number)}`, limit: 1 }));
      const quote: any = found.records[0];
      // A table without a number column would return any record.
      if (!quote || String(quote.number) !== String(args.number)) throw new ServiceNowError(`Quote ${args.number} not found in ${table}`, 'NOT_FOUND');
      return { table, quote };
    }
    case 'list_quotes': {
      const table = args.table || QUOTE_TABLE;
      const wanted = ['state', 'account'].filter((c) => args[c]);
      try {
        // ServiceNow ignores a filter on a column the table does not have, so check before filtering.
        const columns = wanted.length ? await client.tableFields(table).then((t) => new Set(t.fields.map((f) => f.element))).catch(() => null) : null;
        const usable = wanted.filter((c) => !columns?.size || columns.has(c));
        const missing = wanted.filter((c) => !usable.includes(c));
        const r = await client.queryRecords({ table, query: usable.map((c) => `${c}=${qv(args[c])}`).join('^'), limit: args.limit ?? 25 });
        const notes = [
          ...(missing.length ? [`${table} has no ${missing.join(' or ')} column, so that filter was not used.`] : []),
          ...(usable.length && !columns?.size ? [`The columns of ${table} could not be read. If it has no ${usable.join(' or ')} column, this list is not filtered.`] : []),
        ];
        return { table, ...r, ...(notes.length ? { note: notes.join(' ') } : {}) };
      } catch (err) {
        const why = (err instanceof Error ? err.message : String(err)).split('\n')[0]!;
        return { count: 0, records: [], note: /invalid table/i.test(why) ? (args.table ? `The table ${table} is not on this instance.` : NO_QUOTES) : `Quotes could not be read: ${table}: ${why}` };
      }
    }
    case 'get_approval_history': {
      if (!args.record) throw new ServiceNowError('record is required', 'INVALID_REQUEST');
      return await client.queryRecords({
        table: 'sysapproval_approver',
        // Approvals on a record that is not a task point to it with document_id.
        query: `sysapproval=${qv(args.record)}^ORdocument_id=${qv(args.record)}^ORDERBYorder`,
        fields: 'approver,approver.name,state,order,comments,sys_created_on,sys_updated_on,group,source_table',
        limit: args.limit ?? 100,
      });
    }
    case 'preview_approval_routing': {
      if (!args.record) throw new ServiceNowError('record is required', 'INVALID_REQUEST');
      const existing = await client.queryRecords({
        table: 'sysapproval_approver',
        query: `sysapproval=${qv(args.record)}^ORdocument_id=${qv(args.record)}^ORDERBYorder`,
        fields: 'approver,approver.name,state,order,group,group.assignment_group.name',
        limit: 100,
      });
      let rules: any = { records: [], count: 0 };
      let rulesNote: string | undefined;
      if (args.table) {
        rules = await client.queryRecords({
          table: 'sysrule_assignment',
          query: `table=${qv(args.table)}`,
          fields: 'name,order,active',
          limit: 20,
        }).catch((err: unknown) => {
          rulesNote = `Assignment rules could not be read (sysrule_assignment): ${(err instanceof Error ? err.message : String(err)).split('\n')[0]}`;
          return { records: [], count: 0 };
        });
      }
      return {
        record: args.record,
        // The group of an approval is a group approval, which holds the user group.
        planned_approvers: named(existing.records, { 'group.name': 'group.assignment_group.name' }),
        ...more(existing),
        matching_assignment_rules: (rules as any).records,
        ...(rulesNote ? { assignment_rules_note: rulesNote } : {}),
        note: 'Shows current sysapproval_approver rows (the actual planned path) plus any assignment rules for the table. A full pre-submission dry-run requires the record to be evaluated by the workflow engine.',
      };
    }
    case 'add_adhoc_approver': {
      requireWrite();
      if (!args.record || !args.approver) throw new ServiceNowError('record and approver are required', 'INVALID_REQUEST');
      const payload: Record<string, any> = { sysapproval: args.record, approver: args.approver, state: 'requested' };
      if (args.source_table) payload.source_table = args.source_table;
      const result = await client.createRecord('sysapproval_approver', payload);
      // Field-level write ACLs (OOB: sysapproval only on change_request on insert) can silently drop the
      // reference fields, leaving an orphan approval row. Detect that, remove it and say why.
      const refVal = (v: any) => (v && typeof v === 'object' ? v.value : v);
      if (!refVal((result as any).sysapproval) || !refVal((result as any).approver)) {
        const orphan = refVal((result as any).sys_id);
        if (orphan) await client.deleteRecord('sysapproval_approver', String(orphan)).catch(() => undefined);
        throw new ServiceNowError(
          `ServiceNow accepted the approval row but dropped its record/approver reference (field-level ACL on sysapproval_approver; OOB only change requests accept ad-hoc approvers over REST). The empty row was removed. Add the approver from the record's form or a flow instead.`,
          'INSUFFICIENT_PRIVILEGES',
        );
      }
      return { ...result, summary: `Added ad-hoc approver ${args.approver} to record ${args.record}` };
    }
    case 'recall_approval_request': {
      requireWrite();
      if (!args.record) throw new ServiceNowError('record is required', 'INVALID_REQUEST');
      const pending = await client.queryRecords({ table: 'sysapproval_approver', query: `sysapproval=${qv(args.record)}^stateINrequested,not requested`, fields: 'sys_id', limit: 100 });
      let cancelled = 0;
      const failed: string[] = [];
      for (const r of pending.records as any[]) {
        await client.updateRecord('sysapproval_approver', r.sys_id, { state: 'cancelled' }).then(() => cancelled++)
          .catch((err: unknown) => { failed.push(`${r.sys_id}: ${(err instanceof Error ? err.message : String(err)).split('\n')[0]}`); });
      }
      return {
        record: args.record, cancelled, ...(failed.length ? { failed } : {}), ...more(pending),
        summary: `Recalled ${cancelled} of ${pending.records.length} pending approval request(s)${pending.has_more ? '. More are pending: run it again' : ''}`,
      };
    }
    case 'submit_for_approval': {
      requireWrite();
      if (!args.table || !args.sys_id) throw new ServiceNowError('table and sys_id are required', 'INVALID_REQUEST');
      const field = args.approval_field || 'approval';
      const result = await client.updateRecord(args.table, args.sys_id, { [field]: 'requested' });
      return { ...result, summary: `Submitted ${args.table}/${args.sys_id} for approval (${field}=requested)` };
    }
    default:
      return null;
  }
}
