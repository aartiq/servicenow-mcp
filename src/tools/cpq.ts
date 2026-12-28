/**
 * CPQ / price book tools: read price lists and change prices with their knock-on records together.
 *
 * Read:  cpq_pricing_model, cpq_list_price_lists, cpq_get_price_list, cpq_preview_price_change
 * Write: cpq_apply_price_change (WRITE_ENABLED, enforced by the tier table)
 *
 * ServiceNow documents the pricing app by its scope (sn_csm_pricing) and its form labels (Price List,
 * Price List Line, Base list price) but not by physical table names, and CPQ builds differ. So these
 * tools discover the tables and fields from the instance's own dictionary at run time:
 *  - price list and price list line tables: tables in the sn_csm_pricing scope with those labels
 *  - the price field: the line field labelled "Base list price" (or the first currency/price field)
 *  - knock-on tables: every dictionary reference field that points at the price list line table
 * Callers can override any of them when their instance differs.
 *
 * A price change is previewed first. Applying it updates the price list lines and only the dependent
 * table/field pairs the caller names, applying the same rule, and returns the old values so the change
 * can be reversed. Price records are data: update sets do not capture them.
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { qv } from '../utils/query.js';
import { tableExists } from './fsm.js';

const SCOPE = 'sn_csm_pricing';
const SYS_ID_RE = /^[0-9a-f]{32}$/;
const TABLE_RE = /^[a-z][a-z0-9_]{0,79}$/;
const FIELD_RE = /^[a-z][a-z0-9_]{0,79}$/;
const PRICE_TYPES = new Set(['currency', 'currency2', 'price', 'decimal', 'float']);

type Rec = Record<string, any>;
const val = (x: any): string => (x && typeof x === 'object' ? String(x.value ?? '') : String(x ?? ''));
const disp = (x: any): string => (x && typeof x === 'object' ? String(x.display_value ?? x.value ?? '') : String(x ?? ''));

export interface PricingModel {
  scope_tables: Array<{ name: string; label: string }>;
  price_list_table: string;
  line_table: string;
  line_to_list_field: string;
  line_price_field: string;
  line_price_fields: Array<{ element: string; label: string; type: string }>;
  line_offering_field: string | null;
  dependents: Array<{ table: string; reference_field: string; label?: string }>;
}

export interface Adjustment { type: 'percent' | 'amount' | 'set'; value: number }

function checkTable(t: unknown, what: string): string {
  const s = String(t ?? '');
  if (!TABLE_RE.test(s)) throw new ServiceNowError(`${what} must be a table name (letters, numbers, underscores)`, 'INVALID_REQUEST');
  return s;
}
function checkField(f: unknown, what: string): string {
  const s = String(f ?? '');
  if (!FIELD_RE.test(s)) throw new ServiceNowError(`${what} must be a field name (letters, numbers, underscores)`, 'INVALID_REQUEST');
  return s;
}

/**
 * Parse a stored price. ServiceNow currency fields keep the amount in the record's own currency in
 * `currency_display_value` ("GBP;2400.00") while `value` holds it converted to the instance base
 * currency. Always read the record's own currency: a GBP list must never be priced in USD.
 * Strings in "GBP;12.50" form carry their code. A bare number has no currency of its own.
 */
export function parsePrice(raw: unknown): { amount: number | null; currency: string | null; prefix: string } {
  let s: string;
  if (raw && typeof raw === 'object') {
    const o = raw as Rec;
    s = String(o.currency_display_value ?? '').trim() || String(o.value ?? '').trim();
  } else {
    s = String(raw ?? '').trim();
  }
  if (!s) return { amount: null, currency: null, prefix: '' };
  const i = s.lastIndexOf(';');
  const code = i >= 0 ? s.slice(0, i).trim().toUpperCase() : '';
  const n = Number(s.slice(i + 1).replace(/,/g, ''));
  const currency = /^[A-Z]{3}$/.test(code) ? code : null;
  return { amount: Number.isFinite(n) ? n : null, currency, prefix: currency ? `${currency};` : '' };
}

/** The value to write back to a currency field: code and amount, so it lands in that currency. */
export function priceValue(currency: string, amount: number): string {
  return `${currency};${amount.toFixed(2)}`;
}

export function applyAdjustment(old: number, adj: Adjustment): number {
  let n: number;
  if (adj.type === 'percent') n = old * (1 + adj.value / 100);
  else if (adj.type === 'amount') n = old + adj.value;
  else n = adj.value;
  return Math.round(n * 100) / 100;
}

export function parseAdjustment(a: unknown): Adjustment {
  const o = (a && typeof a === 'object' ? a : {}) as Rec;
  const type = String(o.type ?? '');
  const value = Number(o.value);
  if (!['percent', 'amount', 'set'].includes(type)) throw new ServiceNowError('adjustment.type must be percent, amount or set', 'INVALID_REQUEST');
  if (!Number.isFinite(value)) throw new ServiceNowError('adjustment.value must be a number', 'INVALID_REQUEST');
  if (type === 'percent' && (value <= -100 || value > 1000)) throw new ServiceNowError('adjustment.value for percent must be above -100 and at most 1000', 'INVALID_REQUEST');
  if (type === 'set' && value < 0) throw new ServiceNowError('a set price cannot be negative', 'INVALID_REQUEST');
  return { type: type as Adjustment['type'], value };
}

/** Discover the pricing data model from the instance dictionary, honouring overrides. */
export async function discoverPricingModel(client: ServiceNowClient, o: Rec = {}): Promise<PricingModel | null> {
  const scope = await client.queryRecords({ table: 'sys_db_object', query: `sys_scope.scope=${SCOPE}^ORDERBYname`, fields: 'name,label', limit: 200 });
  const scopeTables = (scope.records || []).map((r) => ({ name: val(r.name), label: disp(r.label) }));
  const byLabel = (re: RegExp) => scopeTables.find((t) => re.test(t.label))?.name;

  const priceListTable = o.price_list_table ? checkTable(o.price_list_table, 'price_list_table') : byLabel(/^price list$/i);
  const lineTable = o.line_table ? checkTable(o.line_table, 'line_table') : byLabel(/^price list line$/i);
  if (!priceListTable || !lineTable) return null;
  if (!(await tableExists(client, priceListTable)) || !(await tableExists(client, lineTable))) return null;

  const fields = await client.queryRecords({ table: 'sys_dictionary', query: `name=${lineTable}^elementISNOTEMPTY`, fields: 'element,column_label,internal_type,reference', limit: 300 });
  const fieldRows = (fields.records || []).map((f) => ({ element: val(f.element), label: disp(f.column_label), type: val(f.internal_type), reference: val(f.reference) }));
  const priceFields = fieldRows.filter((f) => PRICE_TYPES.has(f.type)).map(({ element, label, type }) => ({ element, label, type }));
  const lineToList = o.line_to_list_field ? checkField(o.line_to_list_field, 'line_to_list_field')
    : fieldRows.find((f) => f.type === 'reference' && f.reference === priceListTable)?.element;
  const priceField = o.price_field ? checkField(o.price_field, 'price_field')
    : (priceFields.find((f) => /base list price/i.test(f.label)) || priceFields.find((f) => /list price|price/i.test(f.label)) || priceFields[0])?.element;
  // The line's own offering ("Product offering"), not the bundle it belongs to ("Top product offering").
  const refFields = fieldRows.filter((f) => f.type === 'reference');
  const offeringField = (refFields.find((f) => f.element === 'product_offering')
    ?? refFields.find((f) => /^product offering$/i.test(f.label))
    ?? refFields.find((f) => /product offering/i.test(f.label) && !/top/i.test(f.label)))?.element ?? null;
  if (!lineToList || !priceField) return null;

  const refs = await client.queryRecords({ table: 'sys_dictionary', query: `internal_type=reference^reference=${lineTable}^elementISNOTEMPTY`, fields: 'name,element,column_label', limit: 100 });
  const dependents = (refs.records || []).map((r) => ({ table: val(r.name), reference_field: val(r.element), label: disp(r.column_label) }))
    .filter((d) => d.table !== lineTable || d.reference_field !== 'sys_id');

  return { scope_tables: scopeTables, price_list_table: priceListTable, line_table: lineTable, line_to_list_field: lineToList, line_price_field: priceField, line_price_fields: priceFields, line_offering_field: offeringField, dependents };
}

function notInstalled() {
  return {
    status: 'not_installed',
    message: `No price list tables were found in the ${SCOPE} scope on this instance. CPQ / Sales and Order Management pricing is either not installed or uses different tables. If your build uses its own tables, pass price_list_table, line_table, line_to_list_field and price_field.`,
  };
}

async function resolvePriceList(client: ServiceNowClient, model: PricingModel, v: unknown): Promise<Rec> {
  const s = String(v ?? '').trim();
  if (!s) throw new ServiceNowError('price_list is required', 'INVALID_REQUEST');
  const q = SYS_ID_RE.test(s) ? `sys_id=${s}` : `name=${qv(s, 'price_list')}`;
  const r = await client.queryRecords({ table: model.price_list_table, query: q, limit: 2, displayValue: 'all' });
  if (!r.records?.length) throw new ServiceNowError(`Price list "${s}" was not found in ${model.price_list_table}`, 'NOT_FOUND');
  if (r.records.length > 1) throw new ServiceNowError(`Price list "${s}" matches more than one record. Pass the sys_id.`, 'INVALID_REQUEST');
  return r.records[0];
}

export interface DependentSpec { table: string; reference_field: string; price_field: string }

function parseDependents(d: unknown): DependentSpec[] {
  if (d === undefined || d === null) return [];
  if (!Array.isArray(d)) throw new ServiceNowError('dependents must be a list of {table, reference_field, price_field}', 'INVALID_REQUEST');
  if (d.length > 10) throw new ServiceNowError('At most 10 dependent tables per change', 'INVALID_REQUEST');
  return d.map((x: Rec, i) => ({
    table: checkTable(x?.table, `dependents[${i}].table`),
    reference_field: checkField(x?.reference_field, `dependents[${i}].reference_field`),
    price_field: checkField(x?.price_field, `dependents[${i}].price_field`),
  }));
}

/** Count matching records server side (a list query would stop at its limit). */
async function countRecords(client: ServiceNowClient, table: string, query: string): Promise<number> {
  try {
    const r = await client.runStats(table, { query });
    const n = Number(r?.[0]?.stats?.count);
    if (Number.isFinite(n)) return n;
  } catch { /* fall back to a list query below */ }
  const r = await client.queryRecords({ table, query, fields: 'sys_id', limit: 1000 });
  return r.records?.length || 0;
}

interface PriceChange {
  table: string; sys_id: string; field: string; old: number | null; new: number | null;
  currency: string | null; prefix: string; note?: string; number?: string; product_offering?: string; line?: string;
}

/** Build the full change plan: every line and every named dependent record, old and new values. */
export async function buildPricePlan(client: ServiceNowClient, model: PricingModel, args: Rec) {
  const adj = parseAdjustment(args.adjustment);
  const deps = parseDependents(args.dependents);
  const list = await resolvePriceList(client, model, args.price_list);
  const listId = val(list.sys_id);
  const listCurrency = (val(list.currency) || '').trim().toUpperCase() || null;
  const maxLines = Math.min(Math.max(Number(args.max_lines) || 200, 1), 500);
  let q = `${model.line_to_list_field}=${listId}`;
  if (args.product_offering) {
    if (!model.line_offering_field) throw new ServiceNowError('This price list line table has no product offering reference, so product_offering cannot be used. Use line_query instead.', 'INVALID_REQUEST');
    const po = String(args.product_offering);
    q += SYS_ID_RE.test(po) ? `^${model.line_offering_field}=${po}` : `^${model.line_offering_field}.name=${qv(po, 'product_offering')}`;
  }
  if (args.line_query) q += `^${String(args.line_query)}`;
  const lines = await client.queryRecords({ table: model.line_table, query: q, fields: ['sys_id', 'number', model.line_offering_field, model.line_price_field].filter(Boolean).join(','), limit: maxLines + 1, displayValue: 'all' });
  const lineRecs = lines.records || [];
  if (lineRecs.length > maxLines) throw new ServiceNowError(`More than ${maxLines} price list lines match. Narrow with product_offering or line_query, or raise max_lines (up to 500).`, 'INVALID_REQUEST');

  // A price is only changed when its currency is known and matches the list's: never guess.
  const priced = (raw: unknown): { amount: number | null; currency: string | null; prefix: string; note?: string } => {
    const p = parsePrice(raw);
    if (p.amount === null) return p;
    if (!p.currency) return { ...p, amount: null, note: 'currency could not be determined, so this price is left alone' };
    if (listCurrency && p.currency !== listCurrency) return { ...p, amount: null, note: `price is in ${p.currency} but the list is in ${listCurrency}, so it is left alone` };
    return p;
  };

  const lineChanges: PriceChange[] = lineRecs.map((l) => {
    const p = priced(l[model.line_price_field]);
    const next = p.amount === null ? null : applyAdjustment(p.amount, adj);
    return { table: model.line_table, sys_id: val(l.sys_id), number: disp(l.number), product_offering: model.line_offering_field ? disp(l[model.line_offering_field]) : '', field: model.line_price_field, old: p.amount, new: next, currency: p.currency, prefix: p.prefix, ...(p.note ? { note: p.note } : {}) };
  });
  const lineIds = lineChanges.map((c) => c.sys_id);
  const newByLine = new Map(lineChanges.map((c) => [c.sys_id, c]));
  const planned = new Set(lineChanges.map((c) => `${c.table}|${c.sys_id}|${c.field}`));

  // Every known knock-on reference, with how many records point at the changed lines (counted server side).
  const knockOn: Array<{ table: string; reference_field: string; label?: string; records: number }> = [];
  if (lineIds.length) {
    for (const d of model.dependents.slice(0, 25)) {
      try {
        knockOn.push({ ...d, records: await countRecords(client, d.table, `${d.reference_field}IN${lineIds.join(',')}`) });
      } catch { knockOn.push({ ...d, records: -1 }); }
    }
  }

  const dependentChanges: PriceChange[] = [];
  let alreadyInLines = 0;
  for (const d of deps) {
    if (!lineIds.length) break;
    const r = await client.queryRecords({ table: d.table, query: `${d.reference_field}IN${lineIds.join(',')}`, fields: `sys_id,${d.reference_field},${d.price_field}`, limit: 1000, displayValue: 'all' });
    for (const rec of r.records || []) {
      const key = `${d.table}|${val(rec.sys_id)}|${d.price_field}`;
      // An add-on line on the same list is already in line_changes: change each record exactly once.
      if (planned.has(key)) { alreadyInLines++; continue; }
      planned.add(key);
      const parent = newByLine.get(val(rec[d.reference_field]));
      const p = priced(rec[d.price_field]);
      let next: number | null = null;
      if (p.amount !== null && parent && parent.old !== null && parent.new !== null) {
        // Same rule as the parent line. For "set", keep the dependent's ratio to its line price.
        next = adj.type === 'set' ? (parent.old === 0 ? parent.new : Math.round(p.amount * (parent.new / parent.old) * 100) / 100) : applyAdjustment(p.amount, adj);
      }
      dependentChanges.push({ table: d.table, sys_id: val(rec.sys_id), field: d.price_field, line: val(rec[d.reference_field]), old: p.amount, new: next, currency: p.currency, prefix: p.prefix, ...(p.note ? { note: p.note } : {}) });
    }
  }

  const skipped = [...lineChanges, ...dependentChanges].filter((c) => c.old === null).length;
  return {
    price_list: { sys_id: listId, name: disp(list.name), currency: listCurrency },
    adjustment: adj,
    line_changes: lineChanges,
    dependent_changes: dependentChanges,
    knock_on_references: knockOn,
    totals: { lines: lineChanges.length, dependent_records: dependentChanges.length, already_in_line_changes: alreadyInLines, skipped_no_price: skipped },
  };
}

const ro = { readOnlyHint: true, openWorldHint: true };
const overrideProps = {
  price_list_table: { type: 'string', description: 'Override: price list table, when your build differs' },
  line_table: { type: 'string', description: 'Override: price list line table' },
  line_to_list_field: { type: 'string', description: 'Override: field on the line that references the price list' },
  price_field: { type: 'string', description: 'Override: price field on the line (default: the field labelled Base list price)' },
};
const changeProps = {
  price_list: { type: 'string', description: 'Price list name or sys_id' },
  adjustment: {
    type: 'object',
    description: 'How to change the price: {type: "percent", value: 5} raises by 5 percent, {type: "amount", value: -2} lowers by 2, {type: "set", value: 99} sets it',
    properties: { type: { type: 'string', enum: ['percent', 'amount', 'set'] }, value: { type: 'number' } },
    required: ['type', 'value'],
  },
  product_offering: { type: 'string', description: 'Only lines for this product offering (name or sys_id)' },
  line_query: { type: 'string', description: 'Extra encoded query to narrow the lines' },
  dependents: {
    type: 'array',
    description: 'Knock-on tables to update with the same rule. Each item: {table, reference_field (points at the price list line), price_field}. cpq_preview_price_change lists the candidates.',
    items: { type: 'object', properties: { table: { type: 'string' }, reference_field: { type: 'string' }, price_field: { type: 'string' } }, required: ['table', 'reference_field', 'price_field'] },
  },
  max_lines: { type: 'number', description: 'Refuse if more lines than this match (default 200, max 500)' },
  ...overrideProps,
};

export function getCpqToolDefinitions() {
  return [
    {
      name: 'cpq_pricing_model',
      description: 'CPQ pricing: discover how price lists are stored on this instance. The price list and price list line tables, the price fields, and every table that references a price list line (the knock-on records a price change can leave stale). Says so clearly when pricing is not installed. Read-only.',
      annotations: ro,
      inputSchema: { type: 'object', properties: { ...overrideProps }, required: [] },
    },
    {
      name: 'cpq_list_price_lists',
      description: 'List CPQ price lists (price books) with their fields. The table is found automatically and named in the answer. Use cpq_get_price_list for the lines and prices of one, and cpq_pricing_model to see which tables this instance uses. Says so when CPQ pricing is not installed. Read-only.',
      annotations: ro,
      inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'Encoded query on the price list table, e.g. nameLIKEretail' }, limit: { type: 'number', description: 'Max price lists to return (default 25, max 200)' }, ...overrideProps }, required: [] },
    },
    {
      name: 'cpq_get_price_list',
      description: 'Get one CPQ price list (price book) with its lines and prices, in each line\'s own currency. Use cpq_list_price_lists to find it, cpq_preview_price_change to try a price change, and get_quote for a customer quote. Says so when CPQ pricing is not installed. Read-only.',
      annotations: ro,
      inputSchema: { type: 'object', properties: { price_list: { type: 'string', description: 'Price list name or sys_id' }, limit: { type: 'number', description: 'Max lines to return (default 100, max 500)' }, ...overrideProps }, required: ['price_list'] },
    },
    {
      name: 'cpq_preview_price_change',
      description: 'CPQ pricing: preview a price book change before making it. Shows every price list line with its old and new price, every knock-on table that references those lines with a record count, and the old and new values for the dependent tables you name. Changes nothing. Run this before cpq_apply_price_change. Read-only.',
      annotations: ro,
      inputSchema: { type: 'object', properties: changeProps, required: ['price_list', 'adjustment'] },
    },
    {
      name: 'cpq_apply_price_change',
      description: 'CPQ pricing: apply a previewed price book change. Updates the matching price list lines and the dependent table/field pairs you name with the same rule, stops at the first failure, and returns the old values for every record it changed so the change can be reversed. Price records are data, so update sets do not capture them: keep the returned rollback list. Needs WRITE_ENABLED=true.',
      inputSchema: {
        type: 'object',
        properties: { ...changeProps, confirm: { type: 'boolean', description: 'Must be true: confirms you reviewed cpq_preview_price_change for the same arguments' } },
        required: ['price_list', 'adjustment', 'confirm'],
      },
    },
  ];
}

export async function executeCpqToolCall(client: ServiceNowClient, name: string, args: Record<string, any>): Promise<any> {
  if (!name.startsWith('cpq_')) return null;
  const model = await discoverPricingModel(client, args);
  if (!model) return notInstalled();

  switch (name) {
    case 'cpq_pricing_model':
      return {
        ...model,
        note: 'knock-on tables are every reference to the price list line table. Some are kept in step by the platform, others are not: check each one with cpq_preview_price_change before a price change.',
      };

    case 'cpq_list_price_lists': {
      const limit = Math.min(Math.max(Number(args.limit) || 25, 1), 200);
      const r = await client.queryRecords({ table: model.price_list_table, query: args.query ? String(args.query) : undefined, limit, displayValue: 'all' });
      return { table: model.price_list_table, count: r.count, price_lists: (r.records || []).map((p) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, disp(v)]))) };
    }

    case 'cpq_get_price_list': {
      const list = await resolvePriceList(client, model, args.price_list);
      const limit = Math.min(Math.max(Number(args.limit) || 100, 1), 500);
      const lines = await client.queryRecords({ table: model.line_table, query: `${model.line_to_list_field}=${val(list.sys_id)}`, limit, displayValue: 'all' });
      // Currency fields show the record's own currency (GBP;2400.00), not the instance base conversion.
      const flat = (r: Rec) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v && typeof v === 'object' && v.currency_display_value ? String(v.currency_display_value) : disp(v)]));
      return { price_list: flat(list), line_table: model.line_table, price_field: model.line_price_field, line_count: lines.count, lines: (lines.records || []).map(flat) };
    }

    case 'cpq_preview_price_change': {
      const plan = await buildPricePlan(client, model, args);
      return { mode: 'preview', ...plan, next_step: 'If this is right, call cpq_apply_price_change with the same arguments and confirm=true. Add any knock-on table that should change to dependents first.' };
    }

    case 'cpq_apply_price_change': {
      if (args.confirm !== true) throw new ServiceNowError('Set confirm=true after reviewing cpq_preview_price_change for the same arguments', 'INVALID_REQUEST');
      const plan = await buildPricePlan(client, model, args);
      if (!plan.price_list.currency) throw new ServiceNowError('The price list has no currency set, so the change cannot be applied safely. Set the currency on the price list first.', 'INVALID_REQUEST');
      const changes = [...plan.line_changes, ...plan.dependent_changes].filter((c) => c.old !== null && c.new !== null && c.currency && c.old !== c.new);
      const applied: Rec[] = [];
      for (const c of changes) {
        try {
          await client.updateRecord(c.table, c.sys_id, { [c.field]: priceValue(c.currency as string, c.new as number) });
          applied.push({ table: c.table, sys_id: c.sys_id, field: c.field, old: priceValue(c.currency as string, c.old as number), new: priceValue(c.currency as string, c.new as number) });
        } catch (err) {
          return {
            status: 'partial',
            message: `Stopped at ${c.table} ${c.sys_id}: ${err instanceof Error ? err.message : String(err)}. ${applied.length} of ${changes.length} records were changed. Use the rollback list to reverse them.`,
            applied: applied.length, planned: changes.length, rollback: applied,
          };
        }
      }
      return {
        status: 'applied', price_list: plan.price_list, adjustment: plan.adjustment, applied: applied.length,
        unchanged_or_skipped: plan.line_changes.length + plan.dependent_changes.length - applied.length,
        knock_on_references: plan.knock_on_references,
        rollback: applied,
        note: 'Price records are data, so update sets did not capture this change. Keep the rollback list. Knock-on tables you did not name were not changed.',
      };
    }

    default:
      return null;
  }
}
