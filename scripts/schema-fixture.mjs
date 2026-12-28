/**
 * Builds tests/fixtures/servicenow-schema.json, the list of real columns that the schema guard
 * (tests/schema/real-schema.test.ts) checks every tool against.
 *
 *   node scripts/schema-fixture.mjs <schema.json>
 *
 * The input is { table: { c: { column: { t: type, r: referenced table, ch: [choice values] } } } }, taken
 * from GET /api/now/ui/meta/<table>. Only column names, reference targets and short choice lists are
 * kept. Custom (u_, x_) columns, tables and values are left out, so nothing says whose instance it was.
 */
import { readFileSync, writeFileSync } from 'node:fs';

const input = process.argv[2];
if (!input) { console.error('usage: node scripts/schema-fixture.mjs <schema.json>'); process.exit(1); }

const custom = (name) => /^(u_|x_)/.test(name) && !/^x_axis_/.test(name);
// Choice values are kept only for the fields our tools filter on or write. Others (locations, products,
// lists people extend) can say more about an instance than about ServiceNow.
const CHOICES = new Set(('access aggregate agent_type applies_to approval authentication_type capability channel decision_type direction disabled '
  + 'evaluation_method execution_mode frequency generation_type http_method impact inherit install_status mandatory memory_scope metric navigation_type '
  + 'operational_status output_type priority record_type resolution_code result risk_rating run_type search_engine severity stage stage_state state status '
  + 'substatus token_format trigger_type type urgency when workflow_state').split(' '));
const keepChoices = (field, column) => CHOICES.has(field) && column.ch?.length && column.ch.length <= 40
  && !column.ch.some((v) => custom(v) || /^[0-9a-f]{32}$/.test(v));

// Tables outside the snapshot whose columns are confirmed elsewhere (CONFIRMED in tests/helpers/real-schema.ts).
const CONFIRMED = new Set(('sys_trigger sys_import_set_run sys_cs_consumer sys_properties_category sys_hub_category sp_column sp_row sp_container sp_instance_menu').split(' '));

const raw = JSON.parse(readFileSync(input, 'utf8'));
const tables = {};
for (const [table, { c }] of Object.entries(raw)) {
  if (custom(table) || !c || !Object.keys(c).length) continue;
  const fields = {};
  for (const [field, column] of Object.entries(c)) {
    if (custom(field)) continue;
    // For a table that is not in the snapshot it is enough to know that the column is a reference.
    const target = !column.r || custom(column.r) ? '' : raw[column.r]?.c || CONFIRMED.has(column.r) ? column.r : '?';
    fields[field] = `${field}${target ? `>${target}` : ''}${keepChoices(field, column) ? `=${[...new Set(column.ch.map(String))].sort().join('|')}` : ''}`;
  }
  tables[table] = fields;
}

// Most columns are inherited: name the table that shares the most and list only what differs.
const names = Object.keys(tables).sort((a, b) => Object.keys(tables[a]).length - Object.keys(tables[b]).length || a.localeCompare(b));
const out = {};
names.forEach((table, i) => {
  const mine = tables[table];
  let base, most = 5;
  for (const other of names.slice(0, i)) {
    const theirs = Object.keys(tables[other]);
    if (theirs.length > most && theirs.every((f) => f in mine)) { base = other; most = theirs.length; }
  }
  out[table] = [base ? `@${base}` : '', ...Object.values(mine).filter((v) => !base || tables[base][v.split(/[>=]/)[0]] !== v).sort()].filter(Boolean);
});

const text = `{\n${Object.keys(out).sort().map((t) => `${JSON.stringify(t)}: ${JSON.stringify(out[t].join(';'))}`).join(',\n')}\n}\n`;
writeFileSync(new URL('../tests/fixtures/servicenow-schema.json', import.meta.url), text);
console.log(`${names.length} tables, ${Object.values(tables).reduce((n, t) => n + Object.keys(t).length, 0)} columns, ${Math.round(text.length / 1024)} KB`);
