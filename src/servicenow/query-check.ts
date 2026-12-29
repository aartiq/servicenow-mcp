/**
 * Does this table have the fields a query names?
 *
 * ServiceNow drops a condition on a field it does not know and answers with everything else, so a
 * misspelled "prioritee=1" returns incidents of every priority and looks like a normal result.
 * A query that came from the caller is therefore checked, and refused when a condition would be ignored.
 *
 * A field that is missing from one record of the table is only a suspect (this user may not be allowed to read
 * it). ServiceNow then settles it: "is empty and is not empty" matches nothing on a real field, and
 * everything on a field it ignores.
 */
import { ServiceNowError } from '../utils/errors.js';

interface ProbeClient {
  readonly instanceHost: string;
  probe(path: string): Promise<{ status: number; body: any }>;
}

const KNOWN_FOR_MS = 30 * 60 * 1000;
const known = new Map<string, number>();

const OPERATOR = '(?:[=<>]|!=|!?(?:IN|LIKE)|NOT ?(?:IN|LIKE|ON)|DOES NOT CONTAIN|CONTAINS|STARTSWITH|ENDSWITH|IS(?:NOT)?EMPTY|EMPTYSTRING|ANYTHING|BETWEEN|ON|DATEPART|RELATIVE|N?SAMEAS|[GL]T_|MORETHAN|LESSTHAN|DYNAMIC|INSTANCEOF|MATCH_|VALCHANGES|CHANGES)';
const CONDITION = new RegExp(`^(?:OR|NQ)?([a-z][a-z0-9_]*(?:\\.[a-z0-9_]+)*)${OPERATOR}`);

/** The fields an encoded query filters or sorts on. Anything that does not look like a field is left out. */
export function queryFields(query: string): string[] {
  const own = query.replace(/\^?RLQUERY.*?(\^ENDRLQUERY|$)/g, '').replace(/\^\^/g, ' ');
  const fields = own.split('^').map((part) => {
    const sort = /^(?:ORDERBY(?:DESC)?|GROUPBY)([a-z][a-z0-9_.]*)$/.exec(part);
    return (sort ?? CONDITION.exec(part))?.[1];
  });
  return [...new Set(fields.filter((f): f is string => !!f))];
}

const firstRow = async (client: ProbeClient, table: string, params: Record<string, string>): Promise<Record<string, unknown> | undefined> => {
  const r = await client.probe(`/api/now/table/${table}?${new URLSearchParams({ ...params, sysparm_limit: '1', sysparm_exclude_reference_link: 'true' })}`);
  return r.status < 400 && Array.isArray(r.body?.result) ? r.body.result[0] : undefined;
};

/** Edits needed to turn one name into the other. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

function closest(field: string, names: string[]): string[] {
  const near = names.map((n) => ({ n, d: distance(field, n) })).filter((x) => x.d <= Math.max(2, Math.floor(field.length / 3)));
  const partly = names.filter((n) => n.length > 3 && (n.includes(field) || field.includes(n))).map((n) => ({ n, d: 9 }));
  return [...new Set([...near.sort((x, y) => x.d - y.d), ...partly].map((x) => x.n))].slice(0, 3);
}

/** Refuse a query with a condition or sort that ServiceNow would ignore. Never throws for any other reason. */
export async function refuseIgnoredFields(client: ProbeClient, table: string, query: string): Promise<void> {
  const key = (f: string) => `${client.instanceHost}|${table}|${f}`;
  const fields = queryFields(query).filter((f) => !((known.get(key(f)) ?? 0) > Date.now()));
  if (!fields.length) return;
  const ignored: string[] = [];
  let names: string[] = [];
  try {
    const row = await firstRow(client, table, { sysparm_fields: fields.join(',') });
    if (!row) return; // An empty or unreadable table: nothing wrong can come back.
    const real = (f: string) => known.set(key(f), Date.now() + KNOWN_FOR_MS);
    for (const f of fields.slice(0, 40)) {
      if (f in row) real(f);
      else if (await firstRow(client, table, { sysparm_query: `${f}ISEMPTY^${f}ISNOTEMPTY`, sysparm_fields: 'sys_id' })) ignored.push(f);
      else real(f);
    }
    if (ignored.length) names = Object.keys((await firstRow(client, table, {})) ?? {});
  } catch {
    if (!ignored.length) return;
  }
  if (!ignored.length) return;
  const each = ignored.map((f) => {
    const near = f.includes('.') ? [] : closest(f, names);
    return `"${f}"${near.length ? ` (did you mean ${near.join(' or ')}?)` : ''}`;
  });
  throw new ServiceNowError(
    `The query was not run. ServiceNow does not know ${each.join(', ')} on ${table}. It would ignore that part of the query and return records that do not match. ` +
    `Correct the field name (get_table_schema lists the fields of ${table}) and try again.`,
    'INVALID_REQUEST',
  );
}
