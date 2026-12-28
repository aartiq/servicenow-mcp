/**
 * Order a catalog item on a test instance and show everything the order started: the requested
 * items, approvals, catalog tasks, flows, workflows and emails, and what it is waiting for now.
 *
 * It places a real order, so it is never run on an instance labelled as production, and on an
 * instance without a label the caller has to say that it is a test instance.
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { instanceManager } from '../servicenow/instances.js';
import { ServiceNowError } from '../utils/errors.js';
import { sid } from '../utils/query.js';
import { requireWrite } from '../utils/permissions.js';
import { isProductionEnvironment } from '../utils/write-confirm.js';

const val = (v: any): string => String((v && typeof v === 'object' && 'value' in v ? v.value : v) ?? '');
const disp = (v: any): string => String((v && typeof v === 'object' ? v.display_value ?? v.value : v) ?? '');
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).split('\n')[0]!;

export function getCatalogTestToolDefinitions() {
  return [{
    name: 'test_catalog_order',
    description: 'Order a catalog item on a test instance and show what happened: requested items, approvals, catalog tasks, the flow or workflow that ran, emails, and what the order is waiting for. Good for checking an item after you build or change it. It places a real order, so it refuses to run on production. To order something for real use order_catalog_item. **[Write]**',
    inputSchema: {
      type: 'object',
      properties: {
        item_id: { type: 'string', description: 'sys_id of the catalog item (from search_catalog or list_catalog_items)' },
        variables: { type: 'object', description: 'Values for the item\'s variables by name. Mandatory ones are needed, see get_catalog_item.' },
        quantity: { type: 'number', description: 'Quantity (default 1)' },
        is_test_instance: { type: 'boolean', description: 'Set to true only after the user confirmed this is not production. Needed when the connection has no environment label.' },
        wait_seconds: { type: 'number', description: 'How long to let the flow work before reading the result (default 15, max 120)' },
        cancel_after: { type: 'boolean', description: 'Close the request, its items and its open tasks as incomplete afterwards, so the test does not stay open (default false)' },
      },
      required: ['item_id'],
    },
  }];
}

/** Why the order may not be placed here, or null. */
export function refuseOrder(environment: string | undefined, saidTest: unknown): string | null {
  if (isProductionEnvironment(environment)) return 'This connection is labelled production, and this check places a real order. Run it on a development or test instance.';
  if (!String(environment ?? '').trim() && saidTest !== true) return 'This connection has no environment label, so it could be production, and this check places a real order. Ask the user, then call again with is_test_instance: true. Setting the environment of the instance in "nowaikit setup" removes this question.';
  return null;
}

async function read(client: ServiceNowClient, table: string, query: string, fields: string, notes: string[]): Promise<any[]> {
  try { return (await client.queryRecords({ table, query, fields, limit: 100, displayValue: 'all' })).records; } catch (e) {
    notes.push(/invalid table/i.test(errText(e)) ? `${table} does not exist on this instance.` : `${table} could not be read by this account, so it is missing here.`);
    return [];
  }
}

async function trace(client: ServiceNowClient, requestId: string) {
  const notes: string[] = [];
  const items = await read(client, 'sc_req_item', `request=${requestId}`, 'sys_id,number,cat_item,state,stage,approval', notes);
  const ids = items.map((r) => val(r.sys_id)); const all = [requestId, ...ids].join(',');
  const [approvals, tasks, flows, workflows, emails] = await Promise.all([
    read(client, 'sysapproval_approver', `sysapprovalIN${all}`, 'sys_id,approver,state', notes),
    ids.length ? read(client, 'sc_task', `request_itemIN${ids.join(',')}^ORDERBYnumber`, 'sys_id,number,short_description,state,assignment_group', notes) : [],
    read(client, 'sys_flow_context', `source_recordIN${all}`, 'sys_id,name,state,error_message', notes),
    read(client, 'wf_context', `idIN${all}`, 'sys_id,name,state', notes),
    read(client, 'sys_email', `instanceIN${all}`, 'sys_id,subject,type', notes),
  ]);
  const url = (t: string, r: any) => client.recordUrl(t, val(r.sys_id));
  return {
    items, tasks, notes: [...new Set(notes)],
    view: {
      requested_items: items.map((r) => ({ number: val(r.number), item: disp(r.cat_item), state: disp(r.state), stage: disp(r.stage) || undefined, approval: disp(r.approval), url: url('sc_req_item', r) })),
      approvals: approvals.map((r) => ({ approver: disp(r.approver), state: disp(r.state), url: url('sysapproval_approver', r) })),
      catalog_tasks: tasks.map((r) => ({ number: val(r.number), task: disp(r.short_description), state: disp(r.state), group: disp(r.assignment_group) || undefined, url: url('sc_task', r) })),
      flows: flows.map((r) => ({ flow: disp(r.name), state: val(r.state).toLowerCase(), error: disp(r.error_message) || undefined, url: url('sys_flow_context', r) })),
      workflows: workflows.map((r) => ({ workflow: disp(r.name), state: disp(r.state), url: url('wf_context', r) })),
      emails: emails.map((r) => ({ subject: disp(r.subject), type: disp(r.type) })),
    },
  };
}

export async function executeCatalogTestToolCall(client: ServiceNowClient, name: string, args: Record<string, any>): Promise<any> {
  if (name !== 'test_catalog_order') return null;
  requireWrite();
  const itemId = sid(args.item_id, 'item_id');
  const refusal = refuseOrder(instanceManager.info(client.instanceName)?.environment, args.is_test_instance);
  if (refusal) throw new ServiceNowError(`${refusal} Nothing was ordered.`, 'TEST_INSTANCE_ONLY');
  const item: any = await client.getRecord('sc_cat_item', itemId, 'sys_id,name,active,flow_designer_flow,workflow,delivery_plan', 'all');
  if (!val(item?.sys_id)) throw new ServiceNowError('That catalog item was not found on this instance.', 'NOT_FOUND');
  if (val(item.active) === 'false') throw new ServiceNowError(`"${disp(item.name)}" is not active, so it cannot be ordered. Nothing was ordered.`, 'INVALID_STATE');

  let placed: any;
  try {
    placed = await client.apiRequest('POST', `/api/sn_sc/servicecatalog/items/${itemId}/order_now`, { sysparm_quantity: String(Math.min(Math.max(Number(args.quantity) || 1, 1), 100)), variables: args.variables ?? {} });
  } catch (e) {
    if (!/mandatory/i.test(errText(e))) throw e;
    const vars = await client.queryRecords({ table: 'item_option_new', query: `cat_item=${itemId}^active=true^mandatory=true^ORDERBYorder`, fields: 'name,question_text', limit: 50 }).catch(() => ({ records: [] as any[] }));
    const missing = vars.records.filter((v: any) => !String(args.variables?.[val(v.name)] ?? '').trim()).map((v: any) => `${val(v.name)} (${val(v.question_text)})`);
    throw new ServiceNowError(`Nothing was ordered: mandatory variables are missing${missing.length ? `: ${missing.join(', ')}` : ''}. ${missing.length ? '' : 'They can come from a variable set. '}See get_catalog_item for all variables.`, 'MANDATORY_VARIABLES');
  }
  const order = placed?.result ?? placed;
  const requestId = String(order?.request_id ?? order?.sys_id ?? '');
  if (!/^[0-9a-f]{32}$/i.test(requestId)) throw new ServiceNowError('ServiceNow took the order but did not return a request number. Look under Service Catalog > Open Records > Requests.', 'ORDER_UNKNOWN');

  const wait = Number.isFinite(Number(args.wait_seconds)) && args.wait_seconds !== undefined ? Math.min(Math.max(Number(args.wait_seconds), 0), 120) : 15;
  const until = Date.now() + wait * 1000;
  let t = await trace(client, requestId);
  // Stop early once a flow or workflow has come to rest (finished, failed or waiting for somebody).
  const settled = () => [...t.view.flows, ...t.view.workflows].length > 0 && t.view.flows.every((f) => !/queued|in_progress/.test(f.state));
  while (!settled() && Date.now() < until) { await new Promise((r) => setTimeout(r, 3000)); t = await trace(client, requestId); }

  const v = t.view;
  const failed = v.flows.filter((f) => f.state === 'error' || f.error);
  const waitingFor = [
    ...v.approvals.filter((a) => /requested/i.test(a.state) && !/not/i.test(a.state)).map((a) => `approval from ${a.approver}`),
    ...v.catalog_tasks.filter((c) => !/closed|complete|cancel/i.test(c.state)).map((c) => `${c.number}${c.group ? ` in ${c.group}` : ''}`),
  ];
  const expected = disp(item.flow_designer_flow) || disp(item.workflow) || disp(item.delivery_plan);
  const problems = [
    ...failed.map((f) => `The flow "${f.flow}" failed${f.error ? `: ${f.error.slice(0, 300)}` : '.'}`),
    ...(!v.flows.length && !v.workflows.length ? [expected ? `"${expected}" is set on the item, but no run of it was found after ${wait} seconds.` : 'The item has no flow or workflow, so nobody is told about the order.'] : []),
  ];
  let cancelled: string | undefined;
  if (args.cancel_after === true) {
    // Closing a task lets the flow move on, and it may then open the next one, so look again until none is left.
    const left: string[] = [];
    const close = (table: string, r: any, fields: Record<string, string>) => client.updateRecord(table, val(r.sys_id), fields).catch(() => left.push(val(r.number)));
    const seen = new Set<string>();
    let tasks = t.tasks;
    for (let round = 0; round < 6; round++) {
      const open = tasks.filter((r) => !seen.has(val(r.sys_id)) && !/closed|complete|cancel/i.test(disp(r.state)));
      if (!open.length) break;
      for (const r of open) { seen.add(val(r.sys_id)); await close('sc_task', r, { state: '4', work_notes: 'Closed after a catalog test order.' }); }
      await new Promise((r) => setTimeout(r, 2500));
      tasks = (await trace(client, requestId)).tasks;
    }
    for (const r of t.items) await close('sc_req_item', r, { state: '4', comments: 'Closed after a catalog test order.' });
    await close('sc_request', { sys_id: requestId, number: order.request_number ?? 'the request' }, { state: '4', request_state: 'closed_incomplete' });
    cancelled = left.length ? `Could not close ${left.join(', ')}. Close it in ServiceNow.` : 'The request, its items and its open tasks were closed as incomplete.';
  }
  return {
    action: 'ordered', item: disp(item.name), request: String(order.request_number ?? order.number ?? ''), url: client.recordUrl('sc_request', requestId), fulfilled_by: expected || undefined,
    result: problems.length ? 'needs a look' : waitingFor.length ? 'working, waiting for people' : 'worked', problems, waiting_for: waitingFor, ...v, ...(t.notes.length ? { not_readable: t.notes } : {}), ...(cancelled ? { cleanup: cancelled } : { note: 'This is a real order on this instance. Pass cancel_after: true next time to close it when the check is done.' }),
  };
}
