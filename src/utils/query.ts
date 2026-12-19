/**
 * Safe building blocks for ServiceNow encoded queries.
 *
 * An encoded query is a flat string: conditions are joined with "^" (AND), "^OR" and "^NQ". A value
 * dropped into one with string interpolation can therefore add conditions of its own. A property
 * name of `x^ORnameSTARTSWITHglide` turns "this one property" into "this one or any glide property",
 * and a tool that then updates or deletes the first match acts on a record nobody named.
 *
 * Every value that comes from a tool argument goes through qv() (or eq()/like()) before it is
 * placed in a query, and every table name through tbl(). Whole queries a caller passes on purpose
 * (the `query` argument) are not values: they are checked by validateQuery in the client instead.
 */
import { ServiceNowError } from './errors.js';
import { TABLE_NAME_PATTERN } from './table-tiers.js';

const SYS_ID = /^[0-9a-f]{32}$/i;
const FIELD = /^[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)*$/;

function reject(what: string, why: string): never {
  throw new ServiceNowError(`Invalid ${what}: ${why}`, 'VALIDATION_ERROR');
}

/**
 * A value that is safe to place after an operator in an encoded query. Rejects the characters and
 * prefixes that would let it change the query: "^" (condition separator), line breaks, and a
 * leading "javascript:" (server-side evaluation). Returns the value as a string.
 */
export function qv(value: unknown, what = 'value'): string {
  if (value === undefined || value === null) reject(what, 'a value is required.');
  if (typeof value === 'object') reject(what, 'expected text or a number, not an object.');
  const s = String(value);
  if (s.length > 1000) reject(what, 'longer than 1000 characters.');
  if (s.includes('^')) reject(what, 'it contains "^", which separates conditions in a ServiceNow query. Remove it, or pass a complete query through the tool\'s query argument instead.');
  if (/[\r\n\0\u2028\u2029]/.test(s)) reject(what, 'it contains a line break or control character.');
  if (/^\s*javascript:/i.test(s)) reject(what, 'a "javascript:" expression is not accepted as a value.');
  return s;
}

/** A table name: a letter, then letters, digits and underscores. Safe in a URL path and in a query. */
export function tbl(value: unknown, what = 'table name'): string {
  if (typeof value !== 'string' || !TABLE_NAME_PATTERN.test(value)) {
    reject(what, `"${String(value).slice(0, 80)}" must contain only letters, numbers and underscores, and start with a letter.`);
  }
  return value as string;
}

/** A 32-character hex sys_id. */
export function sid(value: unknown, what = 'sys_id'): string {
  if (typeof value !== 'string' || !SYS_ID.test(value)) reject(what, `"${String(value).slice(0, 80)}" is not a 32-character sys_id.`);
  return value as string;
}

/** A field name, optionally dot-walked (caller_id.name). */
export function fld(value: unknown, what = 'field name'): string {
  if (typeof value !== 'string' || !FIELD.test(value)) reject(what, `"${String(value).slice(0, 80)}" is not a field name.`);
  return value as string;
}

/** `field=value`, with the field and the value both checked. */
export function eq(field: string, value: unknown): string {
  return `${fld(field)}=${qv(value, field)}`;
}

/** `fieldLIKEvalue` (contains), with the field and the value both checked. */
export function like(field: string, value: unknown): string {
  return `${fld(field)}LIKE${qv(value, field)}`;
}

/** `fieldINa,b,c`: each element is checked and may not itself contain a comma. */
export function inList(field: string, values: unknown[]): string {
  const items = values.map((v) => {
    const s = qv(v, field);
    if (s.includes(',')) reject(field, 'a list value may not contain a comma.');
    return s;
  });
  return `${fld(field)}IN${items.join(',')}`;
}

/** Join conditions with "^" (AND), skipping empty ones. */
export function and(...conditions: Array<string | undefined | null | false>): string {
  return conditions.filter((c): c is string => typeof c === 'string' && c.length > 0).join('^');
}
