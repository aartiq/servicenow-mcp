/**
 * Turns the word a person uses for a choice ("Work in progress", "jdbc") into the value ServiceNow stores
 * ("18", "JDBC"). ServiceNow does not object to a wrong one: a filter finds nothing and a write saves nonsense.
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from './errors.js';
import { inList } from './query.js';

const plain = (v: unknown): string => String(v ?? '').trim().toLowerCase().replace(/[\s_\u2010-\u2015-]+/g, ' ');

/**
 * The stored value for `given`, which may already be one. `tables` is the table and, for an inherited field,
 * the parents that can define its choices, nearest first. Throws with the valid choices when there is no
 * match. When the choices cannot be read, the input is passed on as it is.
 */
export async function storedChoice(client: ServiceNowClient, tables: string[], element: string, given: unknown): Promise<string> {
  const text = String(given).trim();
  if (/^-?\d+$/.test(text)) return text;
  const rows = await client.queryRecords({
    table: 'sys_choice', query: `${inList('name', tables)}^element=${element}^inactive=false^language=en`, fields: 'name,label,value', limit: 300,
  }).then((r) => r.records as any[]).catch(() => [] as any[]);
  const choices = tables.map((t) => rows.filter((r) => r.name === t)).find((r) => r.length) ?? [];
  if (!choices.length) return text;
  const found = choices.find((c) => String(c.value) === text) ?? choices.find((c) => plain(c.label) === plain(text) || plain(c.value) === plain(text));
  if (found) return String(found.value);
  const list = choices.filter((c) => c.value).map((c) => (plain(c.label) === plain(c.value) ? c.value : `${c.label} (${c.value})`)).join(', ');
  throw new ServiceNowError(`"${text}" is not a ${element.replace(/_/g, ' ')} on ${tables[0]}. Use one of: ${list}. Nothing was changed.`, 'INVALID_REQUEST');
}
