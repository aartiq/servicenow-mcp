/**
 * How a decision table is stored, and the calls that change it. Verified on a live instance.
 *
 *   sys_decision                       the table. With draft authoring on (enable_publishing), `status` is
 *                                      draft or published and `delta` points at the open draft.
 *   sys_decision_delta                 the draft of a published table: its own copies of the inputs, condition
 *                                      columns and result columns (each with `parent` = the original), plus only
 *                                      the rows that changed. The original of a changed row stays in the
 *                                      published table with marked_for_deletion until the draft is published.
 *   sys_decision_input                 input columns (`model` = the table or the draft)
 *   sys_decision_multi_result_element  result columns (`model` = the table or the draft)
 *   sys_decision_question              rows: condition, order, default_answer, answer
 *   sys_decision_multi_result          one combination of result values. Rows can share one, so a changed value
 *                                      means pointing the row at another combination, never editing this record.
 *
 * Result columns, combinations and the draft merge go through the GraphQL API Decision Builder itself uses
 * (sn_dt.DecisionTableBuilderAPI behind it). It runs as the signed-in user, so ServiceNow's own access rules
 * apply. The documented sn_dt.DecisionTableAPI only runs inside a server script and has no publish call.
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { sid } from '../utils/query.js';
import { assertTableWrite } from '../utils/write-gate.js';

export const MULTI_RESULT = 'sys_decision_multi_result';
const INPUT_VARS = 'var__m_sys_decision_input_';
const RESULT_VARS = 'var__m_sys_decision_multi_result_element_';
const ROW_LIMIT = 1000;

export const val = (v: any): string => String((v && typeof v === 'object' && 'value' in v ? v.value : v) ?? '');
export const norm = (s: unknown) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const flat = (r: any): Record<string, string> => Object.fromEntries(Object.entries(r ?? {}).map(([k, v]) => [k, val(v)]));
type Rec = Record<string, string>;

export interface Decision {
  id: string; name: string; description: string; answerTable: string; scope: string; access: string;
  active: boolean; publishing: boolean; status: string; draft: string; raw: any;
}
export interface Cell { value: string; display_value?: string }
export interface Row { sys_id: string; model: string; order: string; label: string; condition: string; answer: string; isDefault: boolean; active: boolean; replaced: boolean }

/** live: saved changes work at once. unpublished: never published. published: changes need a draft. draft: one is open. */
export type State = 'live' | 'unpublished' | 'published' | 'draft';

export function stateOf(d: Decision): State {
  if (d.draft) return 'draft';
  if (!d.publishing) return 'live';
  return d.status === 'draft' ? 'unpublished' : 'published';
}

export async function readDecision(client: ServiceNowClient, id: unknown): Promise<Decision> {
  const raw: any = await client.getRecord('sys_decision', sid(id, 'decision_sys_id'));
  const r = flat(raw);
  if (r.sys_class_name === 'sys_decision_delta') {
    throw new ServiceNowError('This sys_id is the draft of a decision table. Use the sys_id of the decision table itself: the draft is found from there.', 'INVALID_REQUEST');
  }
  return {
    id: r.sys_id!, name: r.name ?? '', description: r.description ?? '', answerTable: r.answer_table ?? '', scope: r.sys_scope || 'global', access: r.access || 'public',
    active: r.active === 'true', publishing: r.enable_publishing === 'true', status: r.status ?? '', draft: r.delta ?? '', raw,
  };
}

const COLUMN_FIELDS = 'sys_id,model,parent,element,label,internal_type,order,mandatory,max_length,reference,reference_qual_condition,choice,choice_table,choice_field,comments,attributes';

async function list(client: ServiceNowClient, table: string, query: string, fields: string, limit = ROW_LIMIT): Promise<Rec[]> {
  return (await client.queryRecords({ table, query, fields, limit })).records.map(flat);
}

export const readInputs = (client: ServiceNowClient, model: string) => list(client, 'sys_decision_input', `model=${sid(model)}^ORDERBYorder`, COLUMN_FIELDS);
export const readResultColumns = (client: ServiceNowClient, model: string) => list(client, 'sys_decision_multi_result_element', `model=${sid(model)}^ORDERBYorder`, COLUMN_FIELDS);

export async function readRows(client: ServiceNowClient, model: string): Promise<Row[]> {
  const rows = await list(client, 'sys_decision_question', `decision_table=${sid(model)}^ORDERBYorder`, 'sys_id,decision_table,order,label,condition,answer,default_answer,active,marked_for_deletion');
  return rows.map(toRow);
}

export const toRow = (raw: any): Row => {
  const r = flat(raw);
  return {
    sys_id: r.sys_id!, model: r.decision_table ?? '', order: r.order ?? '', label: r.label ?? '', condition: r.condition ?? '', answer: r.answer ?? '',
    isDefault: r.default_answer === 'true', active: r.active !== 'false', replaced: r.marked_for_deletion === 'true',
  };
};

/** The values behind each answer, by column name. An answer that cannot be read is left out of the map. */
export async function readValues(client: ServiceNowClient, columns: Rec[], answers: string[]): Promise<Map<string, Record<string, Cell>>> {
  const out = new Map<string, Record<string, Cell>>();
  const ids = [...new Set(answers.filter(Boolean))];
  if (!columns.length) return out;
  const fields = ['sys_id', ...columns.map((c) => `result_elements.${c.element}`)].join(',');
  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50);
    const resp = await client.queryRecords({ table: MULTI_RESULT, query: `sys_idIN${batch.join(',')}`, fields, displayValue: 'all', limit: batch.length });
    for (const r of resp.records as any[]) {
      out.set(val(r.sys_id), Object.fromEntries(columns.map((c) => {
        const f = r[`result_elements.${c.element}`];
        const value = val(f); const shown = String(f?.display_value ?? '');
        return [c.element!, shown && shown !== value ? { value, display_value: shown } : { value }];
      })));
    }
  }
  return out;
}

/** Call the API Decision Builder uses. `tables` are what it writes, checked against the operator's guardrails first. */
async function builder(client: ServiceNowClient, d: Decision, tables: string[], query: string, variables: Record<string, unknown>, path: string[], what: string): Promise<any> {
  for (const t of tables) assertTableWrite(t);
  const r = await client.apiRequest('POST', `/api/now/graphql?sysparm_transaction_scope=${encodeURIComponent(d.scope)}`, { query, variables });
  const problem = Array.isArray(r?.errors) && r.errors.length ? String(r.errors[0]?.message ?? 'unknown error') : '';
  const out = path.reduce((o: any, k) => o?.[k], r?.data);
  if (problem || out === null || out === undefined || out.__typename?.endsWith('_Error')) {
    throw new ServiceNowError(
      `ServiceNow did not ${what}. ${problem || out?.errorMessage || 'The Decision Builder API gave no answer, which is what an account without the decision_table_admin role gets.'}`.trim(),
      'DECISION_WRITE_REFUSED',
    );
  }
  return out;
}

const pick = (c: Rec, keys: string[]) => Object.fromEntries(keys.filter((k) => c[k]).map((k) => [k, c[k]]));
const INPUT_COPY = ['label', 'element', 'internal_type', 'mandatory', 'max_length', 'order', 'choice', 'choice_table', 'choice_field', 'reference', 'reference_qual_condition'];
const RESULT_COPY = ['label', 'element', 'internal_type', 'max_length', 'order', 'choice', 'choice_table', 'choice_field', 'reference', 'reference_qual_condition', 'comments', 'attributes'];

export async function createResultColumn(client: ServiceNowClient, d: Decision, model: string, column: Rec, parent?: string): Promise<string> {
  const q = 'mutation($c: snDecisionTable_answerElement_CreateDecisionAnswerElement!){snDecisionTable{answerElement{createDecisionAnswerElement(decisionAnswerElement:$c){__typename ... on snDecisionTable_answerElement_AnswerElementDetails{sys_id{value}} ... on snDecisionTable_answerElement_Error{errorMessage}}}}}';
  const c = { ...pick(column, RESULT_COPY), model, active: 'true', sys_scope: d.scope, ...(parent ? { parent } : {}) };
  const r = await builder(client, d, ['sys_decision_multi_result_element'], q, { c }, ['snDecisionTable', 'answerElement', 'createDecisionAnswerElement'], `add the result column "${column.label}"`);
  return val(r.sys_id);
}

async function copyInput(client: ServiceNowClient, d: Decision, model: string, input: Rec): Promise<string> {
  const q = 'mutation($c: snDtableDesigner_decisionInput_CreateDecisionInput!){snDtableDesigner{decisionInput{createDecisionInput(decisionInput:$c){__typename ... on snDtableDesigner_decisionInput_DecisionInputDetails{sys_id{value}} ... on snDtableDesigner_decisionInput_Error{errorMessage}}}}}';
  const c = { ...pick(input, INPUT_COPY), model, parent: input.sys_id, active: 'true', sys_scope: d.scope };
  const r = await builder(client, d, ['sys_decision_input'], q, { c }, ['snDtableDesigner', 'decisionInput', 'createDecisionInput'], `copy the input "${input.label}" to the draft`);
  return val(r.sys_id);
}

/** The record holding this combination of values: an existing one, or a new one. Other rows are never touched. */
export async function findOrCreateAnswer(client: ServiceNowClient, d: Decision, model: string, columns: Rec[], values: Record<string, string>): Promise<string> {
  const set = columns.filter((c) => (values[c.element!] ?? '') !== '');
  if (!set.length) return '';
  const q = 'mutation($m:String!,$v:[snDecisionTable_decisionAnswer_answerElementValuesDetailsInput]!){snDecisionTable{decisionAnswer{getOrCreateMultiAnswerRecords(decisionTableSysId:$m,answerElementValuesDetails:$v){answerSysId}}}}';
  const shown = (c: Rec) => (c.internal_type === 'boolean' ? (values[c.element!] === '1' ? 'true' : 'false') : values[c.element!]);
  const v = [{ decisionQuestionSysId: 'row', label: set.map((c) => `${c.label}: ${shown(c)}`).join(', '), answerElementValues: set.map((c) => ({ name: c.element, value: values[c.element!] })) }];
  const r = await builder(client, d, [MULTI_RESULT], q, { m: model, v }, ['snDecisionTable', 'decisionAnswer', 'getOrCreateMultiAnswerRecords'], 'save the result values');
  const id = val(r?.[0]?.answerSysId);
  if (!/^[0-9a-f]{32}$/i.test(id)) throw new ServiceNowError('ServiceNow did not save the result values.', 'DECISION_WRITE_REFUSED');
  return id;
}

async function deleteDraft(client: ServiceNowClient, d: Decision, draft: string): Promise<void> {
  await builder(client, d, ['sys_decision_delta'], 'mutation($id:String!){snDecisionTable{decisionTable{deleteDecisionTable(sys_id:$id){modified_count}}}}', { id: draft }, ['snDecisionTable', 'decisionTable', 'deleteDecisionTable'], 'remove the draft record');
}

/** Opening and publishing a draft end with a write to sys_decision, so prove that write is allowed before anything else changes. */
async function requireTableWrite(client: ServiceNowClient, d: Decision, what: string): Promise<void> {
  try {
    await client.updateRecord('sys_decision', d.id, { active: String(d.active) });
  } catch (e) {
    if (e instanceof ServiceNowError && e.code === 'INSUFFICIENT_PRIVILEGES') {
      throw new ServiceNowError(`An access rule on this instance does not let this account change the decision table record (sys_decision), so NowAIKit cannot ${what} "${d.name}". Nothing was changed. Ask an administrator to check the write rules on sys_decision.`, 'INSUFFICIENT_PRIVILEGES');
    }
    throw e;
  }
}

const ownChoices = (c: Rec) => c.internal_type === 'choice' && !(c.choice_table && c.choice_field);
const CONDITION_FIELDS = 'sys_id,parent,label,decision_input,description,field,field_label,type,default_operator,order,reference,field_parent_table';
const readConditions = (client: ServiceNowClient, model: string) => list(client, 'sn_decision_table_decision_condition', `decision_table=${sid(model)}^ORDERBYorder`, CONDITION_FIELDS);

/** Open a draft of a published table, the way Create Draft in Decision Builder does. Returns the draft's sys_id. */
export async function openDraft(client: ServiceNowClient, d: Decision): Promise<string> {
  const [inputs, columns, conditions] = await Promise.all([readInputs(client, d.id), readResultColumns(client, d.id), readConditions(client, d.id)]);
  const lists = [...inputs, ...columns].filter(ownChoices).map((c) => c.label);
  if (lists.length) {
    throw new ServiceNowError(`"${d.name}" is published and has columns with their own choice list (${lists.join(', ')}). NowAIKit does not copy choice lists into a new draft. Nothing was changed. Open the table in Decision Builder, choose Create Draft, then make this call again: ${client.recordUrl('sys_decision', d.id)}`, 'DRAFT_NEEDED');
  }
  await requireTableWrite(client, d, 'open a draft of');
  const q = 'mutation($t: snDecisionTable_decisionTable_CreateDecisionTable!){snDecisionTable{decisionTable{createDecisionTable(sys_class_name:"sys_decision_delta",decisionTable:$t){__typename ... on snDecisionTable_decisionTable_DecisionTableDetails{sys_id{value} name{value} answer_table{value}} ... on snDecisionTable_decisionTable_Error{errorMessage}}}}}';
  const t = { name: `${d.name} delta`, description: d.description, parent: d.id, active: 'false', enable_publishing: 'false', status: 'draft', answer_table: d.answerTable, access: d.access, sys_scope: d.scope };
  const made = await builder(client, d, ['sys_decision_delta'], q, { t }, ['snDecisionTable', 'decisionTable', 'createDecisionTable'], 'open a draft');
  const draft = val(made.sys_id);
  try {
    if (val(made.name) !== t.name || val(made.answer_table) !== t.answer_table) throw new ServiceNowError('ServiceNow created the draft without its name and answer table, which means an access rule refused those fields.', 'INSUFFICIENT_PRIVILEGES');
    const inputCopy = new Map<string, string>();
    for (const i of inputs) inputCopy.set(i.sys_id!, await copyInput(client, d, draft, i));
    for (const c of columns) await createResultColumn(client, d, draft, c, c.sys_id);
    for (const { sys_id, decision_input, ...rest } of conditions) {
      await client.createRecord('sn_decision_table_decision_condition', { ...pick(rest, Object.keys(rest)), parent: sys_id, decision_table: draft, decision_input: inputCopy.get(decision_input!) ?? '' });
    }
    const saved = flat(await client.updateRecord('sys_decision', d.id, { status: 'draft', delta: draft }));
    if (saved.delta !== draft) throw new ServiceNowError('ServiceNow did not link the draft to the decision table.', 'WRITE_NOT_APPLIED');
  } catch (e) {
    const removed = await deleteDraft(client, d, draft).then(() => true, () => false);
    throw new ServiceNowError(`Could not open a draft of "${d.name}": ${e instanceof Error ? e.message : String(e)} ${removed ? 'The unfinished draft was removed and the published version is unchanged.' : `The unfinished draft ${draft} could not be removed. The published rows are unchanged.`}`, e instanceof ServiceNowError ? e.code : 'DRAFT_FAILED');
  }
  d.draft = draft; d.status = 'draft';
  return draft;
}

/** Where a change belongs: the open draft, a new draft for a published table, or the table itself. */
export async function editableModel(client: ServiceNowClient, d: Decision): Promise<string> {
  const s = stateOf(d);
  if (s === 'draft') return d.draft;
  return s === 'published' ? openDraft(client, d) : d.id;
}

async function choiceLists(client: ServiceNowClient, prefix: string, model: string): Promise<Map<string, string>> {
  const rows = await list(client, 'sys_choice', `name=${prefix}${sid(model)}^inactive=false^ORDERBYsequence`, 'element,value,label,sequence,language');
  const out = new Map<string, string[]>();
  for (const r of rows) out.set(r.element!, [...(out.get(r.element!) ?? []), [r.language, r.sequence, r.value, r.label].join('|')]);
  return new Map([...out].map(([k, v]) => [k, v.sort().join('\n')]));
}

function columnChanges(kind: string, live: Rec[], draft: Rec[], fields: string[]): { changes: string[]; added: Rec[] } {
  const changes: string[] = [];
  // ServiceNow fills these in on insert, so a blank on either side is not a change.
  const defaulted = new Set(['max_length', 'choice', 'mandatory']);
  for (const a of live) {
    // By name when a publish stopped after adding the column to the table: the draft's own copy has no parent.
    const b = draft.find((x) => x.parent === a.sys_id) ?? draft.find((x) => !x.parent && !!a.element && x.element === a.element);
    if (!b) { changes.push(`${kind} "${a.label}" is not in the draft`); continue; }
    const diff = fields.filter((f) => (a[f] ?? '') !== (b[f] ?? '') && !(defaulted.has(f) && (!a[f] || !b[f])));
    if (diff.length) changes.push(`${kind} "${a.label}" has a different ${diff.join(', ')}`);
  }
  return { changes, added: draft.filter((x) => !x.parent) };
}

const sameCells = (a: Record<string, Cell> | undefined, b: Record<string, Cell> | undefined) => {
  const keys = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
  return [...keys].every((k) => (a?.[k]?.value ?? '') === (b?.[k]?.value ?? ''));
};

/**
 * Publish an open draft: add its new result columns to the table, let ServiceNow merge the rows, check the
 * merged rows, then remove the draft and mark the table published. ServiceNow keeps no older version, so
 * everything that can be checked is checked first, and a draft with other kinds of change is refused.
 */
export async function publishDraft(client: ServiceNowClient, d: Decision): Promise<{ columns: string[]; rows: number }> {
  const draft = d.draft; const url = client.recordUrl('sys_decision', d.id);
  const read = (m: string) => Promise.all([readInputs(client, m), readResultColumns(client, m), readConditions(client, m), readRows(client, m), choiceLists(client, INPUT_VARS, m), choiceLists(client, RESULT_VARS, m)]);
  const [live, next] = await Promise.all([read(d.id), read(draft)]);
  const inputs = columnChanges('input', live[0], next[0], INPUT_COPY);
  const results = columnChanges('result column', live[1], next[1], RESULT_COPY);
  const conditions = columnChanges('condition column', live[2], next[2], ['label', 'description', 'field', 'type', 'default_operator', 'order', 'reference', 'field_parent_table']);
  const other = [
    ...inputs.changes, ...results.changes, ...conditions.changes,
    ...inputs.added.map((x) => `new input "${x.label}"`), ...conditions.added.map((x) => `new condition column "${x.label}"`),
    ...results.added.filter(ownChoices).map((x) => `new result column "${x.label}" with its own choice list`),
    ...[...live[0], ...live[1]].filter(ownChoices).filter((c) => { const k = live[0].includes(c) ? 4 : 5; return live[k].get(c.element!) !== next[k].get(c.element!); }).map((c) => `choice list of "${c.label}"`),
  ];
  if (other.length) {
    throw new ServiceNowError(`The draft of "${d.name}" has changes NowAIKit does not publish: ${other.join('; ')}. Nothing was changed. It publishes new result columns and changed or new rows. Publish this draft in Decision Builder: ${url}`, 'PUBLISH_IN_BUILDER');
  }
  if (live[3].length >= ROW_LIMIT || next[3].length >= ROW_LIMIT) throw new ServiceNowError(`"${d.name}" has ${ROW_LIMIT} rows or more, too many to check after publishing. Nothing was changed. Publish it in Decision Builder: ${url}`, 'PUBLISH_IN_BUILDER');
  await requireTableWrite(client, d, 'publish');

  const multi = d.answerTable === MULTI_RESULT;
  const before = await readValues(client, next[1], next[3].map((r) => r.answer));
  const done: string[] = [];
  try {
    for (const c of results.added) {
      // Already there when an earlier publish stopped half way.
      if (live[1].some((x) => x.element === c.element)) continue;
      await createResultColumn(client, d, d.id, c);
      done.push(`added result column "${c.label}"`);
    }
    const sync = await builder(client, d, ['sys_decision_question'], 'mutation($id:String!,$draft:String!,$answers:String!){snDtableDesigner{decision{syncDecisionsFromDelta(sys_id:$id,delta:$draft,answerTable:$answers)}}}', { id: d.id, draft, answers: d.answerTable }, ['snDtableDesigner', 'decision', 'syncDecisionsFromDelta'], 'merge the draft rows');
    if (sync !== 'Success') throw new ServiceNowError(`ServiceNow answered "${String(sync)}" when merging the draft rows.`, 'PUBLISH_INCOMPLETE');
    done.push('merged the draft rows');

    const [columns, rows] = await Promise.all([readResultColumns(client, d.id), readRows(client, d.id)]);
    const after = multi ? await readValues(client, columns, rows.map((r) => r.answer)) : new Map<string, Record<string, Cell>>();
    for (const r of next[3].filter((x) => !x.replaced)) {
      const m = rows.find((x) => x.sys_id === r.sys_id);
      const same = m && m.condition === r.condition && m.order === r.order && m.isDefault === r.isDefault && m.active === r.active
        && (multi ? sameCells(before.get(r.answer), after.get(m.answer)) : m.answer === r.answer);
      if (!same) throw new ServiceNowError(`The row at order ${r.order} did not arrive in the published table as it was in the draft.`, 'PUBLISH_INCOMPLETE');
    }

    if (rows.some((r) => r.replaced)) {
      const gone = await builder(client, d, ['sys_decision_question'], 'mutation($id:String!){snDtableDesigner{decision{deleteObsoleteDecisions(sys_id:$id)}}}', { id: d.id }, ['snDtableDesigner', 'decision', 'deleteObsoleteDecisions'], 'remove the replaced rows');
      if (gone !== 'Success') throw new ServiceNowError(`ServiceNow answered "${String(gone)}" when removing the replaced rows.`, 'PUBLISH_INCOMPLETE');
      done.push('removed the replaced rows');
    }
    await deleteDraft(client, d, draft);
    done.push('removed the draft');
    await markPublished(client, d);
  } catch (e) {
    if (!done.length) throw e;
    throw new ServiceNowError(`Publishing "${d.name}" stopped part way. Done: ${done.join(', ')}. Then: ${e instanceof Error ? e.message : String(e)} Open the table in Decision Builder and check it before anything else runs on it: ${url}`, 'PUBLISH_INCOMPLETE');
  }
  return { columns: results.added.map((c) => c.label!), rows: next[3].filter((r) => !r.replaced).length };
}

/** Set the published state and read it back. */
export async function markPublished(client: ServiceNowClient, d: Decision): Promise<void> {
  await client.updateRecord('sys_decision', d.id, { status: 'published', active: 'true', delta: '' });
  const now = await readDecision(client, d.id);
  if (now.status !== 'published' || !now.active || now.draft) {
    throw new ServiceNowError(`ServiceNow accepted the update but the table still reads status "${now.status}", active ${now.active}. An access rule or business rule may have dropped the change.`, 'WRITE_NOT_APPLIED');
  }
}
