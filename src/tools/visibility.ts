/**
 * check_visibility: what this connection can really see, before anyone trusts a row count.
 *
 * The Table API answers 200 with no rows for an empty table and for one this user may not read. The
 * Stats API refuses the second one, so asking both tells them apart most of the time. It also ignores
 * a condition on a field that does not exist, unless glide.invalid_query.returns_no_rows is on, so a
 * misspelled field quietly returns everything. Both behaviours are measured with real queries here,
 * never taken from the property. Whatever cannot be told from the outside is reported as such.
 *
 * validate_query checks the text of one query. This checks the instance the query runs on.
 */
import { validateQuery, validateTableName, type ServiceNowClient } from '../servicenow/client.js';
import { tableHierarchy } from '../servicenow/mandatory-fields.js';
import { ServiceNowError } from '../utils/errors.js';

const val = (v: any): string => String((v && typeof v === 'object' && 'value' in v ? v.value : v) ?? '');

const MAX_TABLES = 25;
const SAMPLE = 10;
const DEFAULT_TABLES = ['incident', 'change_request', 'sys_user', 'cmdb_ci', 'sys_dictionary', 'sys_script', 'sys_update_set', 'syslog'];
/** Tables most users can read some rows of, used to measure how queries behave. */
const ANCHOR_TABLES = ['sys_user', 'sys_user_group', 'incident', 'sys_choice'];
const NO_SUCH_FIELD = 'nowaikit_no_such_field';

/** Used only when this user cannot read the access rules themselves. */
const TYPICAL_ROLES: Record<string, string> = {
  incident: 'itil', problem: 'itil', change_request: 'itil', sc_request: 'itil', cmdb_ci: 'cmdb_read', em_alert: 'evt_mgmt_user',
  sn_customerservice_case: 'sn_customerservice_agent', sn_hr_core_case: 'sn_hr_core.case_reader', sn_si_incident: 'sn_si.read',
  sn_vul_vulnerable_item: 'sn_vul.read_all', syslog: 'syslog_viewer', sys_audit: 'audit_viewer', sys_user_has_role: 'user_admin',
  sys_dictionary: 'personalize_dictionary', sys_script: 'business_rule_admin', sys_update_set: 'update_set_admin',
  sys_security_acl: 'access_control_read_admin',
};
/** Every internal user has these, so naming them helps nobody. */
const BASE_ROLES = new Set(['snc_internal', 'snc_external', 'public', '']);

export function getVisibilityToolDefinitions() {
  return [
    {
      name: 'check_visibility',
      description:
        'Check what this connection can really see, so a count of zero is not mistaken for an empty table. For each table: the HTTP status, the number of rows, ' +
        'whether no rows means empty or not readable, and the role that is probably missing. For the instance: whether a condition on a field that does not exist is ignored ' +
        '(the query then returns too much) or returns nothing, and whether javascript: date functions work in encoded queries, both tested with real queries. ' +
        'Run it once at the start of a session or when a result looks wrong. Use validate_query to check the text of one query, and get_table_record_count for a plain count. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          tables: { type: 'array', items: { type: 'string' }, description: `Tables to check, up to ${MAX_TABLES} (default: ${DEFAULT_TABLES.join(', ')})` },
          instance_checks: { type: 'boolean', description: 'Also test how the instance handles unknown fields and javascript: dates (default true)' },
        },
        required: [],
      },
    },
  ];
}

type Access = 'readable' | 'readable_in_part' | 'empty' | 'not_readable' | 'not_found' | 'unknown';

interface TableReport {
  table: string;
  http_status: number;
  access: Access;
  rows: number | null;
  meaning: string;
  likely_roles?: string[];
  roles_note?: string;
}

const errorOf = (body: any): string => [body?.error?.message, body?.error?.detail].filter(Boolean).join(': ').replace(/\s+/g, ' ').slice(0, 200);
const statsCount = (body: any): number | undefined => {
  const n = Number(body?.result?.stats?.count);
  return Number.isFinite(n) ? n : undefined;
};

async function rowsOf(client: ServiceNowClient, table: string, query?: string, limit = 1) {
  if (query) validateQuery(query);
  const params = new URLSearchParams({ sysparm_fields: 'sys_id', sysparm_limit: String(limit) });
  if (query) params.set('sysparm_query', query);
  const r = await client.probe(`/api/now/table/${table}?${params.toString()}`);
  const rows = Array.isArray(r.body?.result) ? (r.body.result as unknown[]).length : 0;
  return { status: r.status, rows, total: r.total, error: r.status >= 400 ? errorOf(r.body) || `HTTP ${r.status}` : undefined };
}

async function checkTable(client: ServiceNowClient, table: string): Promise<TableReport> {
  const t = await rowsOf(client, table, undefined, SAMPLE);
  const report = (access: Access, rows: number | null, meaning: string): TableReport => ({ table, http_status: t.status, access, rows, meaning });

  if (t.status === 400 && /invalid table/i.test(t.error ?? '')) {
    return report('not_found', null, 'There is no table with this name on the instance. The name may be wrong, or its application is not installed.');
  }
  if (t.status === 401 || t.status === 403) return report('not_readable', null, `ServiceNow refused the read: ${t.error}`);
  // Some releases answer 404 for a list with no rows.
  if (t.status >= 400 && t.status !== 404) return report('unknown', null, `ServiceNow answered with an error, so nothing can be said about the rows: ${t.error}`);

  const s = await client.probe(`/api/now/stats/${table}?sysparm_count=true`);
  const counted = s.status < 400 ? statsCount(s.body) : undefined;
  if (t.rows > 0) {
    const total = t.total ?? counted ?? null;
    if (total !== null && t.rows < Math.min(total, SAMPLE)) {
      return report('readable_in_part', total, `${total} rows match, but only ${t.rows} of the first ${Math.min(total, SAMPLE)} came back. Access rules hide the others from this user.`);
    }
    if (total !== null && counted !== undefined && counted < total) {
      return report('readable', total, `Rows can be read. The Table API counts ${total} and the Stats API ${counted}: some rows may be hidden from this user, or were deleted between the two counts.`);
    }
    return report('readable', total, 'Rows can be read. Rows that ServiceNow leaves out before it counts (domain separation, query business rules) cannot be seen from here.');
  }
  if ((t.total ?? 0) > 0 || (counted ?? 0) > 0) {
    return report('not_readable', null, `The answer has no rows, but ServiceNow counts ${Math.max(t.total ?? 0, counted ?? 0)}. Access rules hide them from this user, at least those at the start of the table.`);
  }
  if (s.status === 401 || s.status === 403) {
    return report('not_readable', null, 'The Table API answers with no rows and no error, but the Stats API refuses this user. Zero does not mean empty here: the table may well hold rows.');
  }
  if (counted === 0) {
    return report('empty', 0, 'Both APIs count zero rows and neither refuses this user, so the table is most likely empty. A query business rule or domain separation could still hide rows, and that cannot be seen from here.');
  }
  return report('unknown', null, `No rows came back, and the second check failed (HTTP ${s.status}), so it is not known whether the table is empty or not readable.`);
}

/** Roles named by the table's read rules, nearest table first. */
async function likelyRoles(client: ServiceNowClient, table: string): Promise<Pick<TableReport, 'likely_roles' | 'roles_note'>> {
  const typical = TYPICAL_ROLES[table];
  try {
    const chain = await tableHierarchy(client as any, table);
    for (const t of chain.length ? chain : [table]) {
      const r = await client.queryRecords({
        table: 'sys_security_acl_role',
        query: `sys_security_acl.name=${t}^sys_security_acl.operation=read^sys_security_acl.active=true`,
        fields: 'sys_user_role.name,sys_security_acl.decision_type', limit: 200,
      });
      const denied = r.records.some((x) => val(x['sys_security_acl.decision_type']) === 'deny');
      const names = [...new Set(r.records.filter((x) => val(x['sys_security_acl.decision_type']) !== 'deny').map((x) => val(x['sys_user_role.name'])))].filter((n) => !BASE_ROLES.has(n));
      if (!names.length) continue;
      if (typical && names.includes(typical)) names.sort((a, b) => Number(b === typical) - Number(a === typical));
      return {
        likely_roles: names.slice(0, 8),
        roles_note: `Any one of these may be enough: they are named by the read rules on ${t}${names.length > 8 ? ` (${names.length} in all)` : ''}. ` +
          `Rules can carry conditions and scripts too${denied ? ', and this table has deny rules' : ''}, so ask an administrator to confirm.`,
      };
    }
  } catch { /* the rules are not readable */ }
  return typical
    ? { likely_roles: [typical], roles_note: 'The usual role for this table. This user cannot see a read rule that names one, so it is not confirmed on this instance.' }
    : { roles_note: 'The role could not be determined: this user sees no read rule that names one.' };
}

type Behaviour = 'ignored' | 'returns_nothing' | 'rejected' | 'mixed' | 'works' | 'unknown';
interface Finding { behaviour: Behaviour; meaning: string; tested_with: string[] }

const outcome = (r: { rows: number; error?: string }): 'rejected' | 'returns_nothing' | 'rows' => (r.error ? 'rejected' : r.rows > 0 ? 'rows' : 'returns_nothing');

/** `table` returned rows a moment ago, so no rows now is the effect of the condition. */
async function testUnknownField(client: ServiceNowClient, table: string): Promise<Finding> {
  const queries = [`${NO_SUCH_FIELD}=1`, `sys_idISNOTEMPTY^${NO_SUCH_FIELD}=1`];
  const [alone, joined] = [await rowsOf(client, table, queries[0]), await rowsOf(client, table, queries[1])];
  const [a, b] = [outcome(alone), outcome(joined)];
  const make = (behaviour: Behaviour, meaning: string): Finding => ({ behaviour, meaning, tested_with: queries });
  if (a !== b) return make('mixed', `The condition on its own: ${a === 'rows' ? 'ignored' : a}. After a valid condition: ${b === 'rows' ? 'ignored' : b}. Check field names before trusting any filtered result.`);
  if (a === 'rows') return make('ignored', 'A condition on a field that does not exist is dropped without an error, so a misspelled field returns more rows than asked for. Check field names with get_table_schema before trusting a filtered count.');
  if (a === 'rejected') return make('rejected', `A condition on a field that does not exist is refused: ${alone.error}`);
  return make('returns_nothing', 'A query with a field that does not exist returns no rows and no error, so zero rows can also mean a misspelled field.');
}

async function testDates(client: ServiceNowClient, table: string): Promise<Finding> {
  // Ten years ahead: nothing was created after it, everything before it. Both need a resolved date.
  const queries = ['sys_created_on>javascript:gs.daysAgo(-3650)', 'sys_created_on<javascript:gs.daysAgo(-3650)'];
  const [after, before] = [await rowsOf(client, table, queries[0]), await rowsOf(client, table, queries[1])];
  const [a, b] = [outcome(after), outcome(before)];
  const make = (behaviour: Behaviour, meaning: string): Finding => ({ behaviour, meaning, tested_with: queries });
  if (a === 'returns_nothing' && b === 'rows') return make('works', 'javascript: date functions such as gs.daysAgo() are evaluated in encoded queries.');
  if (a === 'rows' && b === 'rows') return make('ignored', 'Conditions with a javascript: date are dropped, so the query returns everything. Use fixed dates instead.');
  if (a === 'returns_nothing' && b === 'returns_nothing') return make('returns_nothing', 'Queries with a javascript: date return no rows, whatever the data. Use fixed dates instead.');
  if (a === 'rejected' && b === 'rejected') return make('rejected', `Queries with a javascript: date are refused: ${after.error}. Use fixed dates instead.`);
  return make('unknown', 'The two test queries gave an answer that fits neither case, so this could not be determined.');
}

async function testInstance(client: ServiceNowClient, reports: TableReport[]): Promise<Record<string, unknown>> {
  const readable = reports.filter((r) => r.access === 'readable').map((r) => r.table);
  let anchor: string | undefined;
  for (const t of new Set([...ANCHOR_TABLES.filter((a) => readable.includes(a)), ...ANCHOR_TABLES, ...readable])) {
    if ((await rowsOf(client, t)).rows > 0) { anchor = t; break; }
  }
  if (!anchor) {
    const meaning = 'Could not be tested: this user cannot read a row of any table that was tried.';
    return { unknown_field: { behaviour: 'unknown', meaning, tested_with: [] }, javascript_dates: { behaviour: 'unknown', meaning, tested_with: [] } };
  }
  return { tested_on: anchor, unknown_field: await testUnknownField(client, anchor), javascript_dates: await testDates(client, anchor) };
}

export async function executeVisibilityToolCall(client: ServiceNowClient, name: string, args: Record<string, any>): Promise<any> {
  if (name !== 'check_visibility') return null;
  const given = args.tables === undefined ? DEFAULT_TABLES : Array.isArray(args.tables) ? args.tables : String(args.tables).split(',');
  const tables = [...new Set((given as unknown[]).map((t) => String(t).trim().toLowerCase()).filter(Boolean))];
  if (!tables.length) throw new ServiceNowError('tables must name at least one table', 'INVALID_REQUEST');
  if (tables.length > MAX_TABLES) throw new ServiceNowError(`Check at most ${MAX_TABLES} tables in one call`, 'INVALID_REQUEST');
  tables.forEach(validateTableName);

  const reports: TableReport[] = [];
  for (let i = 0; i < tables.length; i += 5) {
    reports.push(...await Promise.all(tables.slice(i, i + 5).map(async (t) => {
      const r = await checkTable(client, t);
      return r.access === 'not_readable' || r.access === 'readable_in_part' ? { ...r, ...(await likelyRoles(client, t)) } : r;
    })));
  }
  const instance = args.instance_checks === false ? undefined : await testInstance(client, reports);
  const of = (...a: Access[]) => reports.filter((r) => a.includes(r.access)).map((r) => r.table);
  const line = (label: string, list: string[]) => (list.length ? [`${label}: ${list.join(', ')}.`] : []);
  return {
    summary: [
      ...line('Readable', of('readable')),
      ...line('Readable in part, counts are too high or too low', of('readable_in_part')),
      ...line('Most likely empty', of('empty')),
      ...line('Not readable, so zero rows means nothing', of('not_readable')),
      ...line('Not on this instance', of('not_found')),
      ...line('Could not be determined', of('unknown')),
      ...(instance ? [`Unknown field in a query: ${(instance.unknown_field as Finding).behaviour}. javascript: dates: ${(instance.javascript_dates as Finding).behaviour}.`] : []),
    ].join(' '),
    tables: reports,
    ...(instance ? { instance } : {}),
  };
}
