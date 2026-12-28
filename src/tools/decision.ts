/**
 * Decision Builder tools: author and inspect ServiceNow Decision Tables
 * (Decision Builder / Workflow Studio). Read tools: Tier 0. Write tools: Tier 1
 * (WRITE_ENABLED=true). The data model and the calls that change it are in decision-model.ts.
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { qv, sid } from '../utils/query.js';
import { requireWrite } from '../utils/permissions.js';
import {
  MULTI_RESULT, createResultColumn, editableModel, findOrCreateAnswer, markPublished, norm, publishDraft, readDecision,
  readInputs, readResultColumns, readRows, readValues, stateOf, toRow, val,
  type Cell, type Decision, type Row, type State,
} from './decision-model.js';

type Column = Record<string, string>;

/** Result column types, by what a caller may write. Choice columns are left to Decision Builder. */
const RESULT_TYPES: Record<string, string> = {
  string: 'string', boolean: 'boolean', integer: 'integer', decimal: 'decimal', reference: 'reference', date: 'glide_date', date_time: 'glide_date_time',
};

export function getDecisionToolDefinitions() {
  return [
    {
      name: 'list_decision_tables',
      description: 'List Decision Builder decision tables (sys_decision), optionally filtered by name or active status',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search decision tables by name or description' },
          active: { type: 'boolean', description: 'Filter to active decision tables only' },
          limit: { type: 'number', description: 'Max records to return (default 50)' },
        },
        required: [],
      },
    },
    {
      name: 'get_decision_table',
      description: 'Get a decision table by name or sys_id in one answer: its inputs, result columns, and every row with its condition and the value it returns per column. When a draft is open, the draft rows are shown next to the published ones.',
      inputSchema: {
        type: 'object',
        properties: {
          name_or_sysid: { type: 'string', description: 'Decision table name or sys_id' },
        },
        required: ['name_or_sysid'],
      },
    },
    {
      name: 'list_decision_inputs',
      description: 'List the inputs of a decision table',
      inputSchema: {
        type: 'object',
        properties: {
          decision_sys_id: { type: 'string', description: 'sys_id of the decision table (sys_decision)' },
        },
        required: ['decision_sys_id'],
      },
    },
    {
      name: 'list_decision_answers',
      description: 'List the answer/result rows of a decision table',
      inputSchema: {
        type: 'object',
        properties: {
          decision_sys_id: { type: 'string', description: 'sys_id of the decision table (sys_decision)' },
          limit: { type: 'number', description: 'Max records to return (default 100)' },
        },
        required: ['decision_sys_id'],
      },
    },
    {
      name: 'create_decision_table',
      description: 'Create an empty decision table (sys_decision) and return it. Next add inputs with create_decision_input, result columns with add_decision_result and rows with set_decision_row, then run publish_decision_table. If an access rule blocks the name or answer table, the new record is removed and an error is returned. (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Decision table name, also used as its label' },
          description: { type: 'string', description: 'What the table decides' },
          active: { type: 'boolean', description: 'Whether it is active (default true)' },
          answer_table: { type: 'string', description: 'What a row returns. Default sys_decision_multi_result: values in result columns you add with add_decision_result. Name another table (e.g. sys_user_group) to return one of its records instead' },
          fields: { type: 'object', description: 'Other sys_decision columns as {column: value}. These win over the values above' },
        },
        required: ['name'],
      },
    },
    {
      name: 'create_decision_input',
      description: 'Add an input to a decision table (sys_decision_input). Requires WRITE_ENABLED=true',
      inputSchema: {
        type: 'object',
        properties: {
          decision_sys_id: { type: 'string', description: 'sys_id of the parent decision table (sys_decision)' },
          name: { type: 'string', description: 'Input name/label' },
          type: { type: 'string', description: 'Input data type (e.g., string, integer, reference, boolean)' },
          order: { type: 'number', description: 'Display order of the input' },
          fields: { type: 'object', description: 'Additional sys_decision_input field values to set' },
        },
        required: ['decision_sys_id', 'name'],
      },
    },
    {
      name: 'add_decision_result',
      description: 'Add a result column (output) to a decision table, for example a True/False column. Rows keep their values, and the new column is empty (false for True/False) until set_decision_row fills it in. On a published table with draft authoring the column goes into a draft, opened if needed, and works after publish_decision_table. Otherwise it works at once. Requires WRITE_ENABLED=true',
      inputSchema: {
        type: 'object',
        properties: {
          decision_sys_id: { type: 'string', description: 'sys_id of the decision table (sys_decision)' },
          label: { type: 'string', description: 'Column label, e.g. "Needs approval"' },
          type: { type: 'string', enum: Object.keys(RESULT_TYPES), description: 'Value type (default string)' },
          name: { type: 'string', description: 'Column name used in scripts and flows. Default: made from the label, e.g. u_needs_approval' },
          reference: { type: 'string', description: 'Table the column points to, required for type reference' },
          max_length: { type: 'number', description: 'Longest text allowed, for type string (default 100)' },
          order: { type: 'number', description: 'Position of the column. Default: last' },
          description: { type: 'string', description: 'What the value means' },
        },
        required: ['decision_sys_id', 'label'],
      },
    },
    {
      name: 'set_decision_row',
      description: 'Add a row to a decision table, or change the condition, result values, order or active flag of an existing one. Only what you pass changes. On a published table with draft authoring the change goes into a draft and works after publish_decision_table. Otherwise it works at once. Use get_decision_table for row sys_ids, inputs and columns. Requires WRITE_ENABLED=true',
      inputSchema: {
        type: 'object',
        properties: {
          decision_sys_id: { type: 'string', description: 'sys_id of the decision table (sys_decision)' },
          row_sys_id: { type: 'string', description: 'sys_id of the row to change. Leave out to add a row' },
          condition: { type: 'string', description: 'When the row matches, as an encoded query on the inputs, e.g. "u_score>=75^u_region=EMEA"' },
          results: { type: 'object', description: 'Result values by column name or label, e.g. {"Needs approval": true}. An empty value clears the column. References take a sys_id' },
          answer: { type: 'string', description: 'sys_id of the record to return, only for a table whose rows return a record instead of result columns' },
          order: { type: 'number', description: 'Rows are tried from the lowest order up. Default for a new row: last' },
          active: { type: 'boolean', description: 'false switches the row off' },
          default_row: { type: 'boolean', description: 'New row only: true makes it the row used when no other matches' },
        },
        required: ['decision_sys_id'],
      },
    },
    {
      name: 'publish_decision_table',
      description: 'Publish a decision table so flows and scripts use the changes. Merges the open draft (new result columns, new and changed rows) into the published version and checks the outcome, or publishes a table that never was. ServiceNow keeps no copy of the version it replaces. A table without draft authoring needs no publishing, and the answer says so. Requires WRITE_ENABLED=true',
      inputSchema: {
        type: 'object',
        properties: {
          decision_sys_id: { type: 'string', description: 'sys_id of the decision table (sys_decision)' },
        },
        required: ['decision_sys_id'],
      },
    },
  ];
}

const bad = (message: string): never => { throw new ServiceNowError(message, 'INVALID_REQUEST'); };

/** Turn a value into what the column stores, or say why it does not fit. */
export function toStored(column: Column, value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'object') return bad(`"${column.label}" takes a single value.`);
  const s = String(value).trim();
  const wrong = (needs: string) => bad(`"${column.label}" is a ${column.internal_type} column, so "${s.slice(0, 60)}" does not fit. It needs ${needs}.`);
  switch (column.internal_type) {
    case 'boolean': return /^(true|1|yes)$/i.test(s) ? '1' : /^(false|0|no)$/i.test(s) ? '0' : wrong('true or false');
    case 'integer': case 'longint': return /^-?\d+$/.test(s) ? s : wrong('a whole number');
    case 'decimal': return /^-?\d+(\.\d+)?$/.test(s) ? s : wrong('a number');
    case 'reference': return /^[0-9a-f]{32}$/i.test(s) ? s : wrong(`the sys_id of a ${column.reference || 'record'}`);
    case 'glide_date': return /^\d{4}-\d\d-\d\d$/.test(s) ? s : wrong('a date like 2027-01-31');
    case 'glide_date_time': return /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(s) ? s : wrong('a UTC time like 2027-01-31 14:00:00');
    default: return column.max_length && String(value).length > Number(column.max_length) ? wrong(`at most ${column.max_length} characters`) : String(value);
  }
}

const readsAs = (column: Column, value: string) => (column.internal_type === 'boolean' ? (/^(1|true)$/.test(value) ? '1' : '0') : column.internal_type === 'decimal' && value ? String(Number(value)) : value);

/** ServiceNow ignores a condition on an unknown field, and the row then matches everything, so every field is checked. */
export function checkCondition(condition: string, inputs: string[]): string {
  const known = (s: string) => inputs.some((i) => s.startsWith(i) && /^([^a-z0-9_]|$)/.test(s.slice(i.length)) && s.length > i.length);
  const unknown = condition.replace(/\^\^/g, '\0').split('^').filter((p) => p && p !== 'EQ' && !known(p) && !known(p.replace(/^(OR|NQ)/, '')));
  if (unknown.length) bad(`Not a condition on an input of this decision table: ${unknown.map((u) => `"${u.replace(/\0/g, '^^').slice(0, 80)}"`).join(', ')}. Inputs: ${inputs.join(', ') || 'none yet, add one with create_decision_input'}.`);
  return !condition || /\^EQ$/.test(condition) ? condition : `${condition.replace(/\^+$/, '')}^EQ`;
}

function findColumn(columns: Column[], key: string): Column {
  return columns.find((c) => c.element === key) ?? columns.find((c) => norm(c.label) === norm(key) || norm(c.element) === norm(key))
    ?? bad(`There is no result column "${key}". Columns: ${columns.map((c) => `${c.label} (${c.element})`).join(', ') || 'none yet, add one with add_decision_result'}.`);
}

/** What the caller needs to know about when a change starts to work. `s` is the state before the change. */
function effect(s: State): { applies: string; next_step?: string } {
  if (s === 'live') return { applies: 'Now. This table has no draft authoring, so saved changes are used at once.' };
  if (s === 'unpublished') return { applies: 'After the first publish.', next_step: 'Call publish_decision_table when the table is ready.' };
  return { applies: `After publishing. The change is in ${s === 'draft' ? 'the open draft' : 'a new draft'}, and flows and scripts still use the published version.`, next_step: 'Call publish_decision_table when the draft is ready.' };
}

async function showRows(client: ServiceNowClient, d: Decision, columns: Column[], rows: Row[]) {
  const multi = d.answerTable === MULTI_RESULT;
  const values = multi ? await readValues(client, columns, rows.map((r) => r.answer)) : new Map<string, Record<string, Cell>>();
  return rows.map((r) => {
    const cells = values.get(r.answer);
    const results = multi ? Object.fromEntries(columns.map((c) => {
      const cell = cells?.[c.element!];
      return [c.element!, cell?.display_value ? cell : cell?.value ?? ''];
    })) : undefined;
    return {
      sys_id: r.sys_id, order: Number(r.order) || 0, condition: r.condition, ...(r.isDefault ? { default_row: true } : {}), ...(r.active ? {} : { active: false }),
      ...(multi ? { results } : { answer: r.answer }),
      ...(multi && r.answer && !cells && columns.length ? { note: 'The result values of this row could not be read.' } : {}),
    };
  });
}

async function describeDecision(client: ServiceNowClient, d: Decision) {
  const column = (c: Column) => ({ sys_id: c.sys_id, name: c.element, label: c.label, type: c.internal_type, ...(c.reference ? { reference: c.reference } : {}), ...(c.mandatory === 'true' ? { mandatory: true } : {}) });
  const [inputs, columns, rows] = await Promise.all([readInputs(client, d.id), readResultColumns(client, d.id), readRows(client, d.id)]);
  const s = stateOf(d);
  const out: Record<string, unknown> = {
    decision: {
      sys_id: d.id, name: d.name, description: d.description, active: d.active, answer_table: d.answerTable, scope: d.scope, draft_authoring: d.publishing,
      state: { live: 'live, saved changes are used at once', unpublished: 'draft, never published', published: 'published', draft: 'published, with an open draft' }[s],
      record_url: client.recordUrl('sys_decision', d.id),
    },
    inputs: inputs.map(column), result_columns: columns.map(column), rows: await showRows(client, d, columns, rows),
  };
  if (s === 'draft') {
    const [draftColumns, draftRows] = await Promise.all([readResultColumns(client, d.draft), readRows(client, d.draft)]);
    const blank = Object.fromEntries(draftColumns.map((c) => [c.element!, '']));
    const kept = (await showRows(client, d, columns, rows.filter((r) => !r.replaced))).map((r) => ('results' in r && r.results ? { ...r, results: { ...blank, ...r.results } } : r));
    const changed = (await showRows(client, d, draftColumns, draftRows.filter((r) => !r.replaced))).map((r) => ({ ...r, changed_in_draft: true }));
    out.draft = { sys_id: d.draft, result_columns: draftColumns.map(column), rows: [...kept, ...changed].sort((a, b) => a.order - b.order) };
  }
  if (rows.length >= 1000) out.note = 'Only the first 1000 rows are shown.';
  return out;
}

async function addResult(client: ServiceNowClient, args: Record<string, any>) {
  const label = String(args.label ?? '').trim();
  if (!label) bad('label is required');
  const type = RESULT_TYPES[String(args.type ?? 'string').toLowerCase()] ?? bad(`Unknown type "${args.type}". Use ${Object.keys(RESULT_TYPES).join(', ')}. Add choice columns in Decision Builder.`);
  if (type === 'reference' && !/^[a-z][a-z0-9_]*$/.test(String(args.reference ?? ''))) bad('A reference column needs reference: the name of the table it points to.');
  // The name Decision Builder itself would make from the label.
  let element = String(args.name ?? label).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (!element) bad('The label has no letters or digits to make a column name from. Pass name as well.');
  if (!element.startsWith('u_')) element = `u_${element}`;

  const d = await readDecision(client, args.decision_sys_id);
  if (d.answerTable !== MULTI_RESULT) bad(`"${d.name}" returns a ${d.answerTable || 'record'} per row, so it cannot have result columns. Only a table with answer_table ${MULTI_RESULT} can.`);
  const before = stateOf(d);
  const columns = await readResultColumns(client, d.draft || d.id);
  const twin = columns.find((c) => c.element === element || norm(c.label) === norm(label));
  if (twin) bad(`"${d.name}" already has the result column ${twin.label} (${twin.element}, ${twin.internal_type}).`);

  const model = await editableModel(client, d);
  const order = args.order ?? Math.max(0, ...columns.map((c) => Number(c.order) || 0)) + 100;
  const id = await createResultColumn(client, d, model, {
    label, element, internal_type: type, order: String(order), ...(type === 'string' ? { max_length: String(args.max_length ?? 100) } : {}),
    ...(type === 'reference' ? { reference: String(args.reference) } : {}), ...(args.description ? { comments: String(args.description) } : {}),
  });
  const saved = (await readResultColumns(client, model)).find((c) => c.sys_id === id);
  if (!saved || saved.element !== element || saved.internal_type !== type) throw new ServiceNowError(`ServiceNow answered, but the column "${label}" does not read back as requested. Check it in Decision Builder: ${client.recordUrl('sys_decision', d.id)}`, 'WRITE_NOT_APPLIED');
  return {
    column: { sys_id: id, name: element, label, type }, decision_sys_id: d.id, ...effect(before),
    summary: `Added the result column "${label}" (${element}) to "${d.name}". Existing rows return ${type === 'boolean' ? 'false' : 'an empty value'} for it until you set one with set_decision_row.`,
  };
}

async function setRow(client: ServiceNowClient, args: Record<string, any>) {
  const d = await readDecision(client, args.decision_sys_id);
  const before = stateOf(d); const multi = d.answerTable === MULTI_RESULT;
  if (!d.answerTable) bad(`"${d.name}" has no answer table, so its rows cannot return anything.`);
  if (args.results !== undefined && (!args.results || typeof args.results !== 'object' || Array.isArray(args.results))) bad('results must be an object, e.g. {"Needs approval": true}.');
  if (args.results && !multi) bad(`Rows of "${d.name}" return a ${d.answerTable} record. Pass answer with its sys_id instead of results.`);
  if (args.answer !== undefined && multi) bad(`"${d.name}" returns result columns. Pass results instead of answer.`);
  if (args.answer !== undefined) sid(args.answer, 'answer');
  if (args.order !== undefined && !Number.isInteger(args.order)) bad('order must be a whole number.');
  const changes = ['condition', 'results', 'answer', 'order', 'active'].filter((k) => args[k] !== undefined);
  if (!changes.length) bad('Nothing to set. Pass condition, results, answer, order or active.');

  const current = d.draft || d.id;
  const [inputs, columns, liveRows, draftRows] = await Promise.all([readInputs(client, current), readResultColumns(client, current), readRows(client, d.id), d.draft ? readRows(client, d.draft) : Promise.resolve([] as Row[])]);
  const rows = [...liveRows, ...draftRows];
  const row = args.row_sys_id === undefined ? undefined : rows.find((r) => r.sys_id === sid(args.row_sys_id, 'row_sys_id')) ?? bad(`Row ${args.row_sys_id} is not in "${d.name}". Use get_decision_table for its rows.`);
  if (row?.replaced) bad('This row was already changed or removed in the open draft. Use the row from the draft part of get_decision_table.');
  if (row && args.default_row !== undefined) bad('default_row can only be set when adding a row.');
  const inUse = rows.filter((r) => !r.replaced);
  if (!row) {
    const other = args.default_row ? inUse.find((r) => r.isDefault) : undefined;
    if (other) bad(`"${d.name}" already has a default row (${other.sys_id}). Change that one.`);
    if (!args.default_row && !args.condition) bad('A new row needs a condition, or default_row true.');
    if (multi ? !Object.keys(args.results ?? {}).length : !args.answer) bad(`A new row needs ${multi ? 'results' : 'answer'}.`);
  }
  const isDefault = row ? row.isDefault : args.default_row === true;
  if (isDefault && args.condition) bad('A default row has no condition: it is used when no other row matches.');
  if (row && !isDefault && args.condition === '') bad('An empty condition would match everything. To make a row match nothing, set active to false.');
  const condition = args.condition === undefined ? row?.condition ?? '' : checkCondition(String(args.condition), inputs.map((i) => i.element!));

  // Every value the row should end up with, so nothing it already returns is lost.
  const values: Record<string, string> = {};
  if (multi) {
    const given = Object.entries(args.results ?? {}).map(([k, v]) => { const c = findColumn(columns, k); return [c.element!, toStored(c, v)] as const; });
    if (row?.answer) {
      const own = row.model === d.id && d.draft ? await readResultColumns(client, d.id) : columns;
      const old = (await readValues(client, own, [row.answer])).get(row.answer);
      if (!old && own.length) throw new ServiceNowError('The values this row returns now could not be read, so changing it could lose them. Nothing was changed.', 'READ_FAILED');
      for (const c of columns) values[c.element!] = old?.[c.element!]?.value ? toStoredAgain(c, old[c.element!]!.value) : '';
    }
    for (const [k, v] of given) values[k] = v;
  }

  const model = await editableModel(client, d);
  const intoDraft = !row || row.model !== model;
  const answer = multi
    ? (args.results || intoDraft ? await findOrCreateAnswer(client, d, model, columns, values) : row!.answer)
    : args.answer ?? row?.answer ?? '';
  const order = args.order ?? (row ? Number(row.order) : Math.max(0, ...inUse.filter((r) => !r.isDefault).map((r) => Number(r.order) || 0)) + 100);
  const active = args.active ?? row?.active ?? true;
  const wanted = { condition, answer, order: String(order), active: String(active) };

  let id = row?.sys_id ?? '';
  if (intoDraft) {
    const made = await client.createRecord('sys_decision_question', {
      ...wanted, decision_table: model, input_table: `var__m_sys_decision_input_${model}`, default_answer: String(isDefault), marked_for_deletion: 'false',
      label: row?.label || (isDefault ? `${d.name} default result` : `${d.name}_${order}`),
    });
    id = val(made.sys_id);
    if (row) {
      try {
        const old = toRow(await client.updateRecord('sys_decision_question', row.sys_id, { marked_for_deletion: 'true' }));
        if (!old.replaced) throw new ServiceNowError('ServiceNow did not mark the old row as replaced.', 'WRITE_NOT_APPLIED');
      } catch (e) {
        await client.deleteRecord('sys_decision_question', id).catch(() => undefined);
        throw e;
      }
    }
  } else {
    await client.updateRecord('sys_decision_question', id, wanted);
  }

  const saved = toRow(await client.getRecord('sys_decision_question', id));
  const cells = multi && saved.answer ? (await readValues(client, columns, [saved.answer])).get(saved.answer) : undefined;
  const wrong = [
    ...(['condition', 'answer', 'order'] as const).filter((k) => saved[k] !== wanted[k]), ...(saved.active !== active ? ['active'] : []), ...(saved.model !== model ? ['decision table'] : []),
    ...(multi ? columns.filter((c) => readsAs(c, cells?.[c.element!]?.value ?? '') !== readsAs(c, values[c.element!] ?? '') && (args.results || intoDraft)).map((c) => `result "${c.label}"`) : []),
  ];
  if (wrong.length) throw new ServiceNowError(`The row ${id} was saved, but these do not read back as requested: ${wrong.join(', ')}. An access rule or business rule may have changed them. Check the row with get_decision_table.`, 'WRITE_NOT_APPLIED');
  const [shown] = await showRows(client, d, columns, [saved]);
  return {
    row: shown, decision_sys_id: d.id, ...(row && intoDraft ? { replaces_row: row.sys_id } : {}), ...effect(before),
    summary: `${row ? 'Changed' : 'Added'} the ${isDefault ? 'default row' : `row at order ${order}`} of "${d.name}".`,
  };
}

/** A value read back from ServiceNow, in the form the column stores. Never refused: it is already there. */
const toStoredAgain = (c: Column, v: string) => (c.internal_type === 'boolean' ? readsAs(c, v) : v);

async function publish(client: ServiceNowClient, args: Record<string, any>) {
  const d = await readDecision(client, args.decision_sys_id);
  const s = stateOf(d);
  const base = { decision_sys_id: d.id, name: d.name, record_url: client.recordUrl('sys_decision', d.id) };
  if (s === 'live') {
    return { ...base, published: false, live: d.active, summary: d.active
      ? `Nothing to publish: draft authoring is off for "${d.name}", so every saved change is already in use.`
      : `Nothing to publish: draft authoring is off for "${d.name}". The table is inactive, so it is not in use. Set active to true on the record to use it.` };
  }
  if (s === 'published') return { ...base, published: false, live: d.active, summary: `Nothing to publish: "${d.name}" is already published and has no open draft.` };
  if (s === 'unpublished') {
    await markPublished(client, d);
    return { ...base, published: true, live: true, summary: `Published "${d.name}" for the first time. Read back as published and active.` };
  }
  const r = await publishDraft(client, d);
  return { ...base, published: true, live: true, new_result_columns: r.columns, rows_from_draft: r.rows, summary: `Published "${d.name}": ${r.columns.length} new result column(s) and ${r.rows} new or changed row(s) are now in use. Checked by reading the table back. Changed rows have new sys_ids.` };
}

export async function executeDecisionToolCall(
  client: ServiceNowClient,
  name: string,
  args: Record<string, any>,
): Promise<any> {
  switch (name) {
    case 'list_decision_tables': {
      const parts: string[] = [];
      if (args.active !== undefined) parts.push(`active=${args.active ? 'true' : 'false'}`);
      if (args.query) parts.push(`nameCONTAINS${qv(args.query)}^ORdescriptionCONTAINS${qv(args.query)}`);
      return await client.queryRecords({ table: 'sys_decision', query: parts.join('^'), limit: args.limit ?? 50 });
    }
    case 'get_decision_table': {
      if (!args.name_or_sysid) throw new ServiceNowError('name_or_sysid is required', 'INVALID_REQUEST');
      let id = String(args.name_or_sysid);
      if (!/^[0-9a-f]{32}$/i.test(id)) {
        const find = (op: string) => client.queryRecords({ table: 'sys_decision', query: `name${op}${qv(id)}^sys_class_name!=sys_decision_delta`, fields: 'sys_id,name', limit: 6 });
        let hits = (await find('=')).records;
        if (!hits.length) hits = (await find('LIKE')).records;
        if (!hits.length) throw new ServiceNowError(`Decision table not found: ${id}`, 'NOT_FOUND');
        if (hits.length > 1) throw new ServiceNowError(`More than one decision table matches "${id}": ${hits.slice(0, 5).map((h) => `${val(h.name)} (${val(h.sys_id)})`).join(', ')}${hits.length > 5 ? ' and more' : ''}. Pass the sys_id.`, 'INVALID_REQUEST');
        id = val(hits[0]!.sys_id);
      }
      return await describeDecision(client, await readDecision(client, id));
    }
    case 'list_decision_inputs': {
      if (!args.decision_sys_id) throw new ServiceNowError('decision_sys_id is required', 'INVALID_REQUEST');
      return await client.queryRecords({ table: 'sys_decision_input', query: `model=${qv(args.decision_sys_id)}`, limit: 100 });
    }
    case 'list_decision_answers': {
      if (!args.decision_sys_id) throw new ServiceNowError('decision_sys_id is required', 'INVALID_REQUEST');
      // Each decision table row (sys_decision_question) holds its conditions and the answer it returns.
      return await client.queryRecords({
        table: 'sys_decision_question',
        query: `decision_table=${qv(args.decision_sys_id)}`,
        limit: args.limit ?? 100,
        orderBy: 'order',
        fields: 'sys_id,label,order,answer,default_answer,condition,active,decision_table',
      });
    }
    case 'create_decision_table': {
      requireWrite();
      if (!args.name) throw new ServiceNowError('name is required', 'INVALID_REQUEST');
      const payload: Record<string, any> = { name: args.name, label: args.name, description: args.description ?? '', active: args.active === false ? 'false' : 'true', answer_table: args.answer_table || MULTI_RESULT, ...(args.fields ?? {}) };
      const result = await client.createRecord('sys_decision', payload);
      // An access rule can refuse the fields while the insert itself goes through, which leaves an empty record.
      const dropped = ['name', 'answer_table'].filter((f) => val(result[f]) !== String(payload[f]));
      if (dropped.length) {
        const removed = await client.deleteRecord('sys_decision', val(result.sys_id)).then(() => true, () => false);
        throw new ServiceNowError(`ServiceNow refused these fields of the new decision table: ${dropped.join(', ')}. ${removed ? 'The empty record was removed, so nothing was created.' : `An empty record is left behind: ${val(result.sys_id)}.`} An access rule on sys_decision blocks this account. Ask an administrator to check the write rules on that table.`, 'INSUFFICIENT_PRIVILEGES');
      }
      return { ...result, summary: `Created decision table "${args.name}"` };
    }
    case 'create_decision_input': {
      requireWrite();
      if (!args.decision_sys_id) throw new ServiceNowError('decision_sys_id is required', 'INVALID_REQUEST');
      if (!args.name) throw new ServiceNowError('name is required', 'INVALID_REQUEST');
      const parent = await readDecision(client, args.decision_sys_id);
      if (parent.draft) bad(`"${parent.name}" has an open draft. Publish it first, or add the input to the draft in Decision Builder: ${client.recordUrl('sys_decision', parent.id)}`);
      // sys_decision_input extends var_dictionary: the column is "element", the display name "label",
      // and the data type "internal_type" (there are no name/type columns).
      const element = String(args.name).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'input';
      const payload: Record<string, any> = { model: args.decision_sys_id, element, label: args.name, column_label: args.name, internal_type: args.type ?? 'string', ...(args.fields ?? {}) };
      if (args.order !== undefined) payload.order = args.order;
      const result = await client.createRecord('sys_decision_input', payload);
      return { ...result, summary: `Added input "${args.name}" to decision ${args.decision_sys_id}` };
    }
    case 'add_decision_result':
      requireWrite();
      return await addResult(client, args);
    case 'set_decision_row':
      requireWrite();
      return await setRow(client, args);
    case 'publish_decision_table':
      requireWrite();
      return await publish(client, args);
    default:
      return null;
  }
}
