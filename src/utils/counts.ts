/**
 * Totals and long lists.
 *
 * client.queryRecords() returns one page: its `count` is the number of rows in that page, never more
 * than the limit, and ServiceNow caps a page at 1000 rows. A total, percentage or score therefore
 * comes from the stats API (countRecords), and a list that may pass 1000 rows is paged (queryAll).
 *
 * A refused read is never turned into a zero: countRecords throws, and the soft variants say why.
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from './errors.js';

type QueryParams = Parameters<ServiceNowClient['queryRecords']>[0];

export const PAGE_SIZE = 1000;

const reason = (err: unknown): string => (err instanceof Error ? err.message : String(err)).split('\n')[0]!;

/** Sorting has no meaning for a count, and the stats API can turn it into a grouping. */
function withoutOrder(query: string): string {
  return query.split('^').filter((c) => !/^ORDERBY/.test(c)).join('^');
}

/** How many records match, counted by ServiceNow. Throws when the read is refused. */
export async function countRecords(client: ServiceNowClient, table: string, query = ''): Promise<number> {
  const rows = await client.runStats(table, { query: withoutOrder(query) });
  const raw = rows?.[0]?.stats?.count;
  const n = Number(raw);
  if (raw === undefined || raw === null || raw === '' || !Number.isFinite(n)) {
    throw new ServiceNowError(`ServiceNow did not return a record count for ${table}.`, 'QUERY_FAILED');
  }
  return n;
}

/** The count, or null with the reason when ServiceNow refuses it. */
export async function tryCount(client: ServiceNowClient, table: string, query = ''): Promise<{ count: number | null; error?: string }> {
  try {
    return { count: await countRecords(client, table, query) };
  } catch (err) {
    return { count: null, error: `${table} could not be counted: ${reason(err)}` };
  }
}

/** Counts per value of one field, counted by ServiceNow. Throws when the read is refused. */
export async function countBy(client: ServiceNowClient, table: string, field: string, query = ''): Promise<Array<{ value: string; label: string; count: number }>> {
  const rows = await client.runStats(table, { query: withoutOrder(query), groupBy: field });
  return (rows ?? []).map((r: any) => {
    const g = r.groupby_fields?.[0];
    return { value: String(g?.value ?? ''), label: String(g?.display_value ?? g?.value ?? ''), count: Number(r.stats?.count ?? 0) };
  });
}

/** A page of rows, or just how many rows it had. */
type Page = number | { count?: number | null; records?: any[]; has_more?: boolean };

const rowsIn = (page: Page): number => (typeof page === 'number' ? page : page.count ?? page.records?.length ?? 0);

/** Whether more records match than this page holds. Without word from ServiceNow, a full page counts as "yes". */
export const hasMore = (page: Page, limit: number): boolean =>
  (typeof page === 'object' ? page.has_more : undefined) ?? rowsIn(page) >= Math.min(limit, PAGE_SIZE);

/** For list answers: says whether the rows are everything (`count` is only the rows returned). */
export const more = (page: { has_more?: boolean } | null | undefined): { has_more?: boolean } =>
  (page?.has_more === undefined ? {} : { has_more: page.has_more });

/**
 * The total behind a page that was already read. When ServiceNow says the page is the whole answer,
 * no extra count is made. If the count is refused, the answer says "at least" and why.
 */
export async function totalBehind(client: ServiceNowClient, table: string, query: string, page: Page, limit: number): Promise<number | string> {
  const got = rowsIn(page);
  if (!hasMore(page, limit)) return got;
  const { count, error } = await tryCount(client, table, query);
  return count === null ? `at least ${got} (${error})` : Math.max(count, got);
}

/**
 * Read every matching record up to `max`, 1000 at a time, in a stable order. `truncated` is true when
 * more records match than were read. Throws when a page is refused.
 */
export async function queryAll(client: ServiceNowClient, params: Omit<QueryParams, 'limit' | 'offset'>, max: number, together = 1): Promise<{ records: any[]; truncated: boolean }> {
  // sys_id last keeps pages from overlapping when the caller's own order has ties.
  const query = params.query ? `${params.query}^ORDERBYsys_id` : 'ORDERBYsys_id';
  const records: any[] = [];
  // The first page goes alone: most reads need no second one.
  for (let offset = 0, wide = 1; offset < max; offset += wide * PAGE_SIZE, wide = together) {
    const offsets = Array.from({ length: wide }, (_, i) => offset + i * PAGE_SIZE).filter((o) => o < max);
    const pages = await Promise.all(offsets.map(async (at) => {
      const limit = Math.min(PAGE_SIZE, max - at);
      const page = await client.queryRecords({ ...params, query, limit, ...(at ? { offset: at } : {}) });
      return { rows: page?.records ?? [], more: hasMore(page ?? 0, limit) };
    }));
    for (const page of pages) {
      records.push(...page.rows);
      if (!page.more) return { records, truncated: false };
    }
  }
  return { records, truncated: true };
}

/** The client refuses a query over 4096 characters. */
const MAX_QUERY = 4000;

/** `field IN ids` as one or more queries that each fit, together with the caller's own query. */
export function inQueries(field: string, ids: string[], query = ''): string[] {
  const room = MAX_QUERY - field.length - query.length - 60; // 60: the IN, the caret and the paging order
  const out: string[] = [];
  let part: string[] = [];
  let used = 0;
  const flush = () => { if (part.length) out.push([`${field}IN${part.join(',')}`, query].filter(Boolean).join('^')); part = []; used = 0; };
  for (const id of new Set(ids)) {
    if (part.length && used + id.length + 1 > room) flush();
    part.push(id);
    used += id.length + 1;
  }
  flush();
  return out;
}

/** countRecords for a long list of ids. Throws when a read is refused. */
export async function countIn(client: ServiceNowClient, table: string, field: string, ids: string[], query = ''): Promise<number> {
  let total = 0;
  for (const q of inQueries(field, ids, query)) total += await countRecords(client, table, q);
  return total;
}

/** queryAll for a long list of ids, sent in parts. The caller's query, if any, is added to every request. */
export async function queryIn(client: ServiceNowClient, params: Omit<QueryParams, 'limit' | 'offset'>, field: string, ids: string[], max: number): Promise<{ records: any[]; truncated: boolean }> {
  const records: any[] = [];
  let truncated = false;
  for (const query of inQueries(field, ids, params.query)) {
    if (records.length >= max) return { records, truncated: true };
    const part = await queryAll(client, { ...params, query }, max - records.length);
    records.push(...part.records);
    truncated ||= part.truncated;
  }
  return { records, truncated };
}

/** The total for a list read softly: a refused or missing table says so instead of counting as zero. */
export async function laneCount(client: ServiceNowClient, table: string, query: string, lane: { records: any[]; note?: string; has_more?: boolean }, limit: number): Promise<number | string> {
  if (lane.note) return /not available|not present/i.test(lane.note) ? 'not available' : 'no access';
  return totalBehind(client, table, query, lane, limit);
}

/** Nothing came back and `note` says why: whatever is worked out from this list is unknown, not zero. */
export const refused = (lane: { records: any[]; note?: string }): boolean => !!lane.note && !lane.records.length;

/** queryAll that reports a refusal, or a list that was cut short, in `note`. */
export async function softAll(client: ServiceNowClient, params: Omit<QueryParams, 'limit' | 'offset'>, max: number): Promise<{ records: any[]; truncated: boolean; note?: string }> {
  return soft(params.table, max, () => queryAll(client, params, max));
}

/** queryIn that reports a refusal, or a list that was cut short, in `note`. */
export async function softIn(client: ServiceNowClient, params: Omit<QueryParams, 'limit' | 'offset'>, field: string, ids: string[], max: number): Promise<{ records: any[]; truncated: boolean; note?: string }> {
  return soft(params.table, max, () => queryIn(client, params, field, ids, max));
}

async function soft(table: string, max: number, read: () => Promise<{ records: any[]; truncated: boolean }>): Promise<{ records: any[]; truncated: boolean; note?: string }> {
  try {
    const r = await read();
    return r.truncated ? { ...r, note: `${table}: only the first ${max} rows were read, so figures based on it are partial` } : r;
  } catch (err) {
    return { records: [], truncated: false, note: `${table}: ${/invalid table/i.test(reason(err)) ? 'not available on this instance' : reason(err)}` };
  }
}
