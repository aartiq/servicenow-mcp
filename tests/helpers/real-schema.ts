/**
 * The real columns of the ServiceNow tables our tools use, and the check that a request uses only those.
 * ServiceNow never complains about a wrong name: it drops the condition, leaves the column out of the
 * answer, or ignores the value and still reports success. The snapshot is built by scripts/schema-fixture.mjs.
 */
import { readFileSync } from 'node:fs';

export interface Column { ref?: string; choices?: string[] }
export type Schema = Map<string, Map<string, Column>>;

/** Text the test passes as tool input. A field or value that holds it is the caller's, not ours. */
export const CALLER = 'callerinput';
export const CALLER_ID = '0123456789abcdef0123456789abcdef';

/**
 * Tables that the instance behind the snapshot would not describe, with only the columns that are
 * confirmed elsewhere. Same format as the snapshot. Add a column here only with a source.
 */
const CONFIRMED: Record<string, string> = {
  // Used this way by ServiceNow's own scripts and in published apps.
  sys_trigger: 'document_key;next_action',
  sys_import_set_run: 'set>sys_import_set;total;errors',
  sys_cs_consumer: 'user_id>sys_user',
  // Exported records in public update sets, including ServiceNow's developer training app.
  sys_properties_category: 'name;title',
  sys_properties_category_m2m: 'category>sys_properties_category;property>sys_properties;order',
  sys_hub_category: 'name;order',
  sp_column: 'sp_row>sp_row',
  sp_row: 'sp_container>sp_container',
  sp_container: 'sp_page>sp_page',
  sp_rectangle_menu_item: 'sp_rectangle_menu>sp_instance_menu;sp_page>sp_page',
  // ServiceNow documentation and public code for Contract Management and GRC.
  clm_m2m_contract_asset: 'contract>ast_contract;asset>alm_asset;removed',
  sn_risk_m2m_risk_control: 'sn_risk_risk>sn_risk_risk;sn_compliance_control>sn_compliance_control',
  sn_compliance_m2m_policy_policy_statement: 'document>sn_compliance_policy;content>sn_grc_content',
};
const EVERY_TABLE = ['sys_created_on', 'sys_created_by', 'sys_updated_on', 'sys_updated_by', 'sys_mod_count'];

export function loadSchema(): Schema {
  const snapshot = JSON.parse(readFileSync(new URL('../fixtures/servicenow-schema.json', import.meta.url), 'utf8')) as Record<string, string>;
  // The snapshot wins as soon as it has one of these tables.
  const raw = { ...Object.fromEntries(Object.entries(CONFIRMED).map(([t, columns]) => [t, `${columns};${EVERY_TABLE.join(';')}`])), ...snapshot };
  const schema: Schema = new Map();
  const load = (table: string): Map<string, Column> => {
    const done = schema.get(table);
    if (done) return done;
    const parts = raw[table]!.split(';');
    const columns = new Map(parts[0]!.startsWith('@') ? load(parts.shift()!.slice(1)) : []);
    for (const part of parts) {
      const [, name, ref, choices] = /^([^>=]+)(?:>([^=]+))?(?:=(.*))?$/.exec(part)!;
      columns.set(name!, { ref, choices: choices?.split('|') });
    }
    schema.set(table, columns);
    return columns;
  };
  Object.keys(raw).forEach(load);
  return schema;
}

const OPERATORS = ['ISNOTEMPTY', 'ISEMPTY', 'ANYTHING', 'EMPTYSTRING', 'NOT LIKE', 'NOT IN', 'DOES NOT CONTAIN', 'STARTSWITH', 'ENDSWITH', 'DATEPART',
  'RELATIVEGT', 'RELATIVELT', 'RELATIVEGE', 'RELATIVELE', 'RELATIVEEE', 'BETWEEN', 'INSTANCEOF', 'DYNAMIC', 'VALCHANGES', 'NSAMEAS', 'SAMEAS',
  'CONTAINS', 'LIKE', 'IN', 'ON', '>=', '<=', '!=', '=', '>', '<'];
const CONDITION = new RegExp(`^([a-z][a-zA-Z0-9_.]*?)(${OPERATORS.join('|')})(.*)$`, 's');

/** The conditions and sort columns of an encoded query. */
export function conditions(query: string): Array<{ field: string; op: string; value: string }> {
  const out: Array<{ field: string; op: string; value: string }> = [];
  for (const part of query.replace(/\^(NQ|EQ)/g, '^').split('^')) {
    const text = part.replace(/^OR(?=[a-z_])/, '');
    const sort = /^(?:ORDERBYDESC|ORDERBY|GROUPBY)(.*)$/.exec(text);
    if (sort) { out.push({ field: sort[1]!, op: 'ORDERBY', value: '' }); continue; }
    if (!text || /^(RLQUERY|JOIN|SUBQUERY|ENDRLQUERY|123TEXT|GOTO)/.test(text)) continue;
    const m = CONDITION.exec(text);
    out.push(m ? { field: m[1]!, op: m[2]!, value: m[3]! } : { field: text, op: '?', value: '' });
  }
  return out;
}

export interface Request { method: string; path: string; params: URLSearchParams; body?: any }

/** What is wrong with a request, in words. Empty when every table, field and stored value exists. */
export function problems(schema: Schema, request: Request): string[] {
  const [, table, id] = /^\/api\/now\/(?:v\d\/)?(?:table|stats)\/([^/]+)(?:\/([^/]+))?$/.exec(request.path) ?? [];
  if (!table || table.includes(CALLER)) return [];
  if (!schema.has(table)) return [`table ${table} is not in the snapshot`];
  const found: string[] = [];
  const mine = (text: string) => !text.toLowerCase().includes(CALLER) && !text.includes(CALLER_ID);

  const column = (path: string, use: string): Column | undefined => {
    let at = table;
    const parts = path.split('.');
    for (const [i, name] of parts.entries()) {
      const columns = schema.get(at);
      if (!columns || name === 'sys_id' || name === 'sys_tags') return undefined; // past the edge of the snapshot
      const c = columns.get(name);
      if (!c) { found.push(`${use}: ${at}.${name} does not exist`); return undefined; }
      if (i === parts.length - 1) return c;
      if (!c.ref) { found.push(`${use}: ${at}.${name} is not a reference`); return undefined; }
      at = c.ref;
    }
    return undefined;
  };
  const stored = (c: Column | undefined, path: string, value: string, use: string) => {
    if (c?.choices && value !== '' && mine(value) && !/^javascript:/.test(value) && !c.choices.includes(value)) found.push(`${use}: ${table}.${path} is never "${value}"`);
  };

  const p = request.params;
  for (const [key, use] of [['sysparm_fields', 'field'], ['sysparm_group_by', 'group'], ['sysparm_sum_fields', 'sum'], ['sysparm_avg_fields', 'avg'], ['sysparm_min_fields', 'min'], ['sysparm_max_fields', 'max']] as const) {
    for (const f of (p.get(key) ?? '').split(',').map((x) => x.trim()).filter(Boolean)) if (mine(f)) column(f, use);
  }
  for (const { field, op, value } of conditions(p.get('sysparm_query') ?? '')) {
    if (!mine(field)) continue;
    if (op === '?') { found.push(`filter: "${field}" on ${table} is not a condition`); continue; }
    const c = column(field, 'filter');
    if (['=', '!=', 'IN', 'NOT IN'].includes(op)) for (const v of op.includes('IN') ? value.split(',') : [value]) stored(c, field, v, 'filter');
  }
  if (['POST', 'PATCH', 'PUT'].includes(request.method) && request.body && typeof request.body === 'object' && (request.method !== 'POST' || !id)) {
    for (const [f, v] of Object.entries(request.body)) if (mine(f) && !f.startsWith('sysparm_')) {
      const c = column(f, 'write');
      if (['string', 'number', 'boolean'].includes(typeof v)) stored(c, f, String(v), 'write');
    }
  }
  return found;
}
