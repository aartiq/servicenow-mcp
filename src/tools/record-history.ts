/**
 * get_record_history: who changed which field on one record, when, and from what to what.
 *
 * Reads sys_audit (one row per changed field, keyed by documentkey = the record's sys_id) and,
 * optionally, sys_journal_field for work notes and comments. Raw audit values are turned into
 * readable ones where that is cheap: choice labels from sys_choice and reference display names from
 * the referenced table. Read-only.
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { and, eq, fld, inList, qv, sid, tbl } from '../utils/query.js';

const READ = { readOnlyHint: true, openWorldHint: true } as const;

/** Rows per page: default and hard ceiling. */
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
/** Journal entries returned with the first page. */
const MAX_JOURNAL = 50;
/** Reference values resolved to names per call. */
const MAX_REF_LOOKUPS = 100;
/** How far up the table hierarchy to look for field definitions (incident -> task). */
const MAX_PARENTS = 6;

const JOURNAL_FIELDS = new Set(['work_notes', 'comments', 'comments_and_work_notes']);
const SYS_ID_RE = /^[0-9a-f]{32}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}:\d{2})?$/;
/** Fields tried, in order, as the display name of a referenced record. */
const NAME_FIELDS = ['name', 'number', 'user_name', 'short_description', 'title', 'label', 'u_name'];

const val = (v: any): string => String(v && typeof v === 'object' && 'value' in v ? v.value : v ?? '');

export function getRecordHistoryToolDefinitions() {
  return [
    {
      name: 'get_record_history',
      description:
        'Change history of one record: who changed which field, when, and the old and new values, from the audit log (sys_audit), ' +
        'newest first, with choice labels and reference names resolved. Optionally includes work notes and comments (sys_journal_field) ' +
        'and narrows to one field, one user or a start date. Paged with limit and offset. Use get_property_history for system properties. Read-only',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Table of the record, e.g. incident' },
          sys_id: { type: 'string', description: 'sys_id of the record. Use this or number' },
          number: { type: 'string', description: 'Record number, e.g. INC0010062. Use this or sys_id' },
          field: { type: 'string', description: 'Only changes to this field, e.g. priority' },
          user: { type: 'string', description: 'Only changes made by this user name (sys_created_by)' },
          since: { type: 'string', description: 'Only changes on or after this date, YYYY-MM-DD or YYYY-MM-DD HH:MM:SS (UTC)' },
          include_journal: { type: 'boolean', description: 'Also return work notes and comments (default true, first page only)' },
          limit: { type: 'number', description: `Changes per page (default ${DEFAULT_LIMIT}, max ${MAX_LIMIT})` },
          offset: { type: 'number', description: 'Changes to skip, for the next page (default 0)' },
        },
        required: ['table'],
      },
      annotations: READ,
    },
  ];
}

function intArg(v: unknown, def: number, min: number, max: number): number {
  if (v === undefined || v === null || v === '') return def;
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(Math.max(Math.floor(n), min), max);
}

/** The table and its parents, nearest first (incident, task). Stops quietly when sys_db_object is not readable. */
async function tableHierarchy(client: ServiceNowClient, table: string): Promise<string[]> {
  const out = [table];
  let current = table;
  for (let i = 0; i < MAX_PARENTS; i++) {
    try {
      const r = await client.queryRecords({ table: 'sys_db_object', query: eq('name', current), fields: 'name,super_class.name', limit: 1 });
      const parent = val((r.records[0] as any)?.['super_class.name']);
      if (!parent || out.includes(parent)) break;
      out.push(parent);
      current = parent;
    } catch {
      break;
    }
  }
  return out;
}

interface FieldInfo { label?: string; type?: string; reference?: string }

/** Labels, types and reference targets of the changed fields, nearest table definition first. */
async function fieldInfo(client: ServiceNowClient, tables: string[], fields: string[]): Promise<Map<string, FieldInfo>> {
  const info = new Map<string, FieldInfo>();
  const names = fields.filter((f) => /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(f));
  if (!names.length) return info;
  try {
    const r = await client.queryRecords({
      table: 'sys_dictionary',
      query: and(inList('name', tables), inList('element', names)),
      fields: 'name,element,column_label,internal_type,reference',
      limit: 500,
    });
    const rank = (t: string) => tables.indexOf(t);
    const rows = [...r.records].sort((a: any, b: any) => rank(val(a.name)) - rank(val(b.name)));
    for (const row of rows as any[]) {
      const el = val(row.element);
      if (info.has(el)) continue;
      info.set(el, { label: val(row.column_label) || undefined, type: val(row.internal_type) || undefined, reference: val(row.reference) || undefined });
    }
  } catch { /* labels are a nicety */ }
  return info;
}

/** Choice labels for the changed choice fields: field -> value -> label. */
async function choiceLabels(client: ServiceNowClient, tables: string[], fields: string[]): Promise<Map<string, Map<string, string>>> {
  const out = new Map<string, Map<string, string>>();
  if (!fields.length) return out;
  try {
    const r = await client.queryRecords({
      table: 'sys_choice',
      query: and(inList('name', tables), inList('element', fields), 'inactive=false', 'language=en'),
      fields: 'name,element,value,label',
      limit: 1000,
    });
    const rank = (t: string) => tables.indexOf(t);
    const rows = [...r.records].sort((a: any, b: any) => rank(val(a.name)) - rank(val(b.name)));
    for (const row of rows as any[]) {
      const el = val(row.element);
      const m = out.get(el) ?? new Map<string, string>();
      if (!m.has(val(row.value))) m.set(val(row.value), val(row.label));
      out.set(el, m);
    }
  } catch { /* labels are a nicety */ }
  return out;
}

/** Display names for referenced records: table -> sys_id -> name. Capped at MAX_REF_LOOKUPS ids. */
async function referenceNames(client: ServiceNowClient, wanted: Map<string, Set<string>>): Promise<Map<string, Map<string, string>>> {
  const out = new Map<string, Map<string, string>>();
  let budget = MAX_REF_LOOKUPS;
  for (const [table, ids] of wanted) {
    if (budget <= 0) break;
    const list = [...ids].slice(0, budget);
    budget -= list.length;
    try {
      const r = await client.queryRecords({ table: tbl(table), query: inList('sys_id', list), fields: ['sys_id', ...NAME_FIELDS].join(','), limit: list.length });
      const m = new Map<string, string>();
      for (const row of r.records as any[]) {
        const name = NAME_FIELDS.map((f) => val(row[f])).find((v) => v);
        if (name) m.set(val(row.sys_id), name);
      }
      out.set(table, m);
    } catch { /* a table we cannot read keeps raw sys_ids */ }
  }
  return out;
}

export async function getRecordHistory(client: ServiceNowClient, args: Record<string, any>): Promise<Record<string, any>> {
  const table = tbl(String(args.table ?? '').trim(), 'table');
  if (!args.sys_id && !args.number) throw new ServiceNowError('sys_id or number is required', 'INVALID_REQUEST');
  const limit = intArg(args.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);
  const offset = intArg(args.offset, 0, 0, 1_000_000);
  if (args.since !== undefined && args.since !== '' && !DATE_RE.test(String(args.since))) {
    throw new ServiceNowError('since must be YYYY-MM-DD or YYYY-MM-DD HH:MM:SS', 'INVALID_REQUEST');
  }
  const field = args.field ? fld(String(args.field), 'field') : undefined;
  if (field && field.includes('.')) throw new ServiceNowError('field must be a field of the record itself, not a dot-walked path', 'INVALID_REQUEST');

  // Find the record, so a wrong number or table is a clear error instead of an empty history.
  let sysId: string;
  let number: string | undefined;
  if (args.sys_id) {
    sysId = sid(String(args.sys_id).trim());
  } else {
    const n = qv(String(args.number).trim(), 'number');
    const r = await client.queryRecords({ table, query: eq('number', n), fields: 'sys_id,number', limit: 2 });
    if (!r.records.length) throw new ServiceNowError(`No ${table} record with number ${n}`, 'NOT_FOUND');
    sysId = val((r.records[0] as any).sys_id);
    number = val((r.records[0] as any).number) || n;
  }

  const auditQuery = and(
    eq('documentkey', sysId),
    eq('tablename', table),
    field ? eq('fieldname', field) : undefined,
    args.user ? eq('sys_created_by', args.user) : undefined,
    args.since ? `sys_created_on>=${qv(args.since, 'since')}` : undefined,
  );
  let rows: any[];
  try {
    rows = (await client.queryRecords({
      table: 'sys_audit',
      query: `${auditQuery}^ORDERBYDESCsys_created_on^ORDERBYDESCrecord_checkpoint`,
      fields: 'sys_id,fieldname,oldvalue,newvalue,user,sys_created_by,sys_created_on,reason,record_checkpoint',
      limit,
      offset,
    })).records as any[];
  } catch (err) {
    if (/403|not authorized|ACL|insufficient/i.test(String((err as Error).message))) {
      throw new ServiceNowError('The audit log (sys_audit) is not readable for this account. Reading record history needs read access to sys_audit, which admin and auditor roles usually have.', 'FORBIDDEN');
    }
    throw err;
  }

  const total = await client.runStats('sys_audit', { query: auditQuery })
    .then((r) => Number(r?.[0]?.stats?.count ?? (r as any)?.stats?.count))
    .catch(() => NaN);

  const changedFields = [...new Set(rows.map((r) => val(r.fieldname)).filter((f) => f && !JOURNAL_FIELDS.has(f)))];
  const tables = changedFields.length ? await tableHierarchy(client, table) : [table];
  const info = await fieldInfo(client, tables, changedFields);
  const choiceFields = changedFields.filter((f) => !info.get(f)?.reference && /choice|integer|string/i.test(info.get(f)?.type ?? 'choice'));
  const choices = await choiceLabels(client, tables, choiceFields);
  const refs = new Map<string, Set<string>>();
  for (const r of rows) {
    const ref = info.get(val(r.fieldname))?.reference;
    if (!ref) continue;
    for (const v of [val(r.oldvalue), val(r.newvalue)]) if (SYS_ID_RE.test(v)) refs.set(ref, (refs.get(ref) ?? new Set()).add(v.toLowerCase()));
  }
  const names = await referenceNames(client, refs);
  const label = (f: string, v: string): string | undefined => {
    if (!v) return undefined;
    const ref = info.get(f)?.reference;
    if (ref) return names.get(ref)?.get(v.toLowerCase());
    return choices.get(f)?.get(v);
  };

  const changes = rows.map((r) => {
    const f = val(r.fieldname);
    const oldV = val(r.oldvalue);
    const newV = val(r.newvalue);
    const oldL = label(f, oldV);
    const newL = label(f, newV);
    return {
      when: val(r.sys_created_on),
      user: val(r.user) || val(r.sys_created_by),
      field: f,
      field_label: info.get(f)?.label ?? undefined,
      old_value: oldV,
      new_value: newV,
      ...(oldL && oldL !== oldV ? { old_display: oldL } : {}),
      ...(newL && newL !== newV ? { new_display: newL } : {}),
      ...(val(r.reason) ? { reason: val(r.reason) } : {}),
      update: Number(val(r.record_checkpoint)) || undefined,
    };
  });

  const out: Record<string, any> = {
    table,
    sys_id: sysId,
    ...(number ? { number } : {}),
    record_url: typeof (client as any).recordUrl === 'function' ? client.recordUrl(table, sysId) : undefined,
    count: changes.length,
    ...(Number.isFinite(total) ? { total } : {}),
    offset,
    limit,
    times: 'UTC',
    changes,
  };
  const more = Number.isFinite(total) ? offset + changes.length < total : changes.length === limit;
  if (more) out.next_offset = offset + changes.length;

  if (args.include_journal !== false && offset === 0 && (!field || JOURNAL_FIELDS.has(field))) {
    try {
      const j = await client.queryRecords({
        table: 'sys_journal_field',
        query: and(
          eq('element_id', sysId),
          field && field !== 'comments_and_work_notes' ? eq('element', field) : inList('element', ['work_notes', 'comments']),
          args.user ? eq('sys_created_by', args.user) : undefined,
          args.since ? `sys_created_on>=${qv(args.since, 'since')}` : undefined,
        ) + '^ORDERBYDESCsys_created_on',
        fields: 'element,value,sys_created_by,sys_created_on',
        limit: MAX_JOURNAL,
      });
      out.journal = (j.records as any[]).map((e) => ({ when: val(e.sys_created_on), user: val(e.sys_created_by), field: val(e.element), text: val(e.value) }));
      if (out.journal.length === MAX_JOURNAL) out.journal_note = `Showing the newest ${MAX_JOURNAL} work notes and comments.`;
    } catch {
      out.journal_note = 'Work notes and comments (sys_journal_field) are not readable for this account.';
    }
  }

  if (!changes.length && offset === 0) {
    out.note = 'No audit rows for this record. Either nothing was changed with auditing on, or auditing is off for this table '
      + '(the no_audit dictionary attribute, or audit rows removed by an audit retention or cleanup policy). '
      + 'Record creation is only audited when glide.sys.audit_inserts is true.';
  }
  return out;
}

export async function executeRecordHistoryToolCall(client: ServiceNowClient, name: string, args: Record<string, any>): Promise<any> {
  if (name !== 'get_record_history') return null;
  return getRecordHistory(client, args);
}
