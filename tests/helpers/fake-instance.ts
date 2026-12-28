/**
 * A small in-memory ServiceNow behind fetch, for tests about numbers. It copies the parts that make
 * counts go wrong: the Table API never returns more than 1000 rows, X-Total-Count says how many match,
 * the stats API counts everything, and a condition on a column the table does not have is ignored.
 */
import { vi } from 'vitest';
import { ServiceNowClient } from '../../src/servicenow/client.js';

export type Row = Record<string, any>;

export interface FakeOptions {
  /** Tables whose rows cannot be read (403). */
  deny?: string[];
  /** Tables whose stats cannot be read (403). */
  denyStats?: string[];
}

export interface FakeInstance {
  client: ServiceNowClient;
  tables: Record<string, Row[]>;
  /** Every request, as "METHOD path?query" with the query decoded. */
  requests: string[];
  /** Bodies of every write. */
  writes: Array<{ method: string; table: string; body: any }>;
}

const plain = (v: any): string => String((v && typeof v === 'object' ? v.value : v) ?? '');
const shown = (v: any): string => String((v && typeof v === 'object' ? v.display_value ?? v.value : v) ?? '');

function dateOf(value: string): string {
  const m = /^javascript:gs\.(?:daysAgo|daysAgoStart|beginningOfLast\w+)\((\d*)\)$/.exec(value);
  return m ? new Date(Date.now() - Number(m[1] || 0) * 86_400_000).toISOString().slice(0, 19).replace('T', ' ') : value;
}

const OPERATORS = ['ISNOTEMPTY', 'ISEMPTY', 'NOT IN', 'NOT LIKE', 'STARTSWITH', 'ENDSWITH', 'CONTAINS', 'LIKE', '!=', '>=', '<=', 'IN', '=', '>', '<'];

function condition(text: string, columns: Set<string>): ((r: Row) => boolean) | null {
  const m = /^([a-z0-9_.]+)(.*)$/.exec(text);
  const op = m && OPERATORS.find((o) => m[2]!.startsWith(o));
  if (!m || !op || !columns.has(m[1]!)) return null; // ServiceNow drops a condition it does not understand
  const field = m[1]!;
  const wanted = dateOf(m[2]!.slice(op.length));
  const list = wanted.split(',');
  const low = wanted.toLowerCase();
  return (r) => {
    const v = plain(r[field]);
    const l = v.toLowerCase();
    switch (op) {
      case 'ISEMPTY': return v === '';
      case 'ISNOTEMPTY': return v !== '';
      case 'IN': return list.includes(v);
      case 'NOT IN': return !list.includes(v);
      case 'LIKE': case 'CONTAINS': return l.includes(low);
      case 'NOT LIKE': return !l.includes(low);
      case 'STARTSWITH': return l.startsWith(low);
      case 'ENDSWITH': return l.endsWith(low);
      case '!=': return v !== wanted;
      case '>=': return v >= wanted;
      case '<=': return v <= wanted;
      case '>': return v > wanted;
      case '<': return v !== '' && v < wanted;
      default: return v === wanted;
    }
  };
}

function select(rows: Row[], query: string): Row[] {
  const columns = new Set(rows.flatMap((r) => Object.keys(r)));
  const groups: Array<Array<(r: Row) => boolean>> = [];
  const order: Array<[string, number]> = [];
  for (const part of query.split('^').filter(Boolean)) {
    const sort = /^ORDERBY(DESC)?(.+)$/.exec(part);
    if (sort) { order.push([sort[2]!, sort[1] ? -1 : 1]); continue; }
    const or = part.startsWith('OR');
    const test = condition(or ? part.slice(2) : part, columns);
    if (!test) continue;
    if (or && groups.length) groups[groups.length - 1]!.push(test); else groups.push([test]);
  }
  const found = rows.filter((r) => groups.every((g) => g.some((t) => t(r))));
  if (order.length) found.sort((a, b) => { for (const [f, dir] of order) { const c = plain(a[f]) < plain(b[f]) ? -1 : plain(a[f]) > plain(b[f]) ? 1 : 0; if (c) return c * dir; } return 0; });
  return found;
}

/** Start a fake instance. A table that is not listed answers "Invalid table". */
export function fakeInstance(tables: Record<string, Row[]>, opts: FakeOptions = {}): FakeInstance {
  const requests: string[] = [];
  const writes: FakeInstance['writes'] = [];
  const reply = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  const refuse = (table: string) => reply({ error: { message: 'User Not Authorized', detail: `No read access to ${table}` }, status: 'failure' }, 403);
  (globalThis as any).fetch = vi.fn(async (input: any, init: any = {}) => {
    const url = new URL(String(input));
    const method = String(init.method ?? 'GET').toUpperCase();
    const q = url.searchParams;
    requests.push(`${method} ${url.pathname}?${[...q.entries()].map(([k, v]) => `${k}=${v}`).join('&')}`);
    const [, api, table = '', id] = /^\/api\/now\/(?:v\d\/)?(table|stats)\/([^/]+)(?:\/([^/]+))?$/.exec(url.pathname) ?? [];
    if (!api) return reply({ error: { message: `No such API ${url.pathname}` } }, 404);
    if (method !== 'GET') {
      const body = init.body ? JSON.parse(String(init.body)) : {};
      writes.push({ method, table, body });
      return reply({ result: { sys_id: id ?? 'c'.repeat(32), number: 'NEW0001', ...body } }, method === 'POST' ? 201 : 200);
    }
    if (opts.deny?.includes(table) || (api === 'stats' && opts.denyStats?.includes(table))) return refuse(table);
    const rows = tables[table];
    if (!rows) return reply({ error: { message: `Invalid table ${table}`, detail: null }, status: 'failure' }, 400);
    const display = q.get('sysparm_display_value');
    const fields = q.get('sysparm_fields')?.split(',').map((f) => f.trim());
    const out = (r: Row): Row => Object.fromEntries((fields ?? Object.keys(r)).filter((f) => f in r)
      .map((f) => [f, display === 'all' ? { value: plain(r[f]), display_value: shown(r[f]) } : display === 'true' ? shown(r[f]) : plain(r[f])]));
    if (id) {
      const row = rows.find((r) => plain(r.sys_id) === id);
      return row ? reply({ result: out(row) }) : reply({ error: { message: 'No Record found', detail: 'Record doesn\'t exist or ACL restricts the record retrieval' }, status: 'failure' }, 404);
    }
    const found = select(rows, q.get('sysparm_query') ?? '');
    if (api === 'table') {
      const offset = Number(q.get('sysparm_offset') ?? 0);
      const limit = Math.min(Number(q.get('sysparm_limit') ?? 10_000), 1000);
      return reply({ result: found.slice(offset, offset + limit).map(out) }, 200, { 'X-Total-Count': String(found.length) });
    }
    const figures = (some: Row[]) => {
      const stats: Row = { count: String(some.length) };
      for (const kind of ['avg', 'sum', 'min', 'max'] as const) {
        for (const f of (q.get(`sysparm_${kind}_fields`) ?? '').split(',').filter(Boolean)) {
          const xs = some.map((r) => plain(r[f])).filter((v) => v !== '').map(Number);
          const sum = xs.reduce((a, b) => a + b, 0);
          (stats[kind] ??= {})[f] = !xs.length ? '' : String(kind === 'avg' ? sum / xs.length : kind === 'sum' ? sum : kind === 'min' ? Math.min(...xs) : Math.max(...xs));
        }
      }
      return stats;
    };
    const by = q.get('sysparm_group_by')?.split(',').filter(Boolean) ?? [];
    if (!by.length) return reply({ result: { stats: figures(found) } });
    const groups = new Map<string, Row[]>();
    for (const r of found) { const k = JSON.stringify(by.map((f) => plain(r[f]))); const g = groups.get(k); if (g) g.push(r); else groups.set(k, [r]); }
    const having = /^count\^[^^]+\^>\^(\d+)$/.exec(q.get('sysparm_having') ?? '');
    return reply({
      result: [...groups.values()].filter((g) => !having || g.length > Number(having[1])).map((g) => ({
        stats: figures(g),
        groupby_fields: by.map((f) => ({ field: f, value: plain(g[0]![f]), display_value: shown(g[0]![f]) })).sort((a, b) => a.field.localeCompare(b.field)),
      })),
    });
  });
  const client = new ServiceNowClient({ instanceUrl: 'https://acme.service-now.com', authMethod: 'basic', basic: { username: 'u', password: 'p' }, maxRetries: 0 } as any);
  return { client, tables, requests, writes };
}

/** A valid sys_id that ends in a number. */
export const id = (n: number, prefix = 'a'): string => prefix + String(n).padStart(31, '0');

/** n rows with a sys_id each, plus whatever `fields` adds. */
export const many = (n: number, fields: Row | ((i: number) => Row) = {}, prefix = 'a'): Row[] =>
  Array.from({ length: n }, (_, i) => ({ sys_id: id(i, prefix), ...(typeof fields === 'function' ? fields(i) : fields) }));

/** A ServiceNow date this many days ago. */
export const ago = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 19).replace('T', ' ');
