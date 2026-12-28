/**
 * Did ServiceNow keep the values we sent?
 *
 * The Table API answers 200 or 201 even when an ACL, a data policy or a business rule dropped or
 * replaced a value, and it ignores unknown fields without a word. createRecord and updateRecord both
 * compare what they sent with what came back, and put a _write_warning on the record.
 *
 * A difference is only a suspect at first. Extra reads (the dictionary, then the record with its
 * display values) run for suspects alone, and clear the harmless ones: a reference or choice sent by
 * name, journal and password fields that never read back, a date without a time.
 */
import { tableHierarchy } from './mandatory-fields.js';

/** Journal fields always read back empty after a write, so they can't be verified from the response. */
export const JOURNAL_FIELDS = new Set(['work_notes', 'comments', 'comments_and_work_notes']);

/** Field types that never read back as sent: journals are empty, passwords masked or encrypted. */
const UNREADABLE_TYPES = /^(journal|journal_input|journal_list|password|password2|glide_encrypted)$/;
const UNREADABLE_NAMES = /password|passwd|secret/i;
const SYS_ID = /^[0-9a-f]{32}$/i;

interface CheckClient {
  readonly instanceHost: string;
  queryRecords(params: { table: string; query?: string; fields?: string; limit?: number }): Promise<{ records: Record<string, any>[] }>;
  getRecord(table: string, sysId: string, fields?: string, displayValue?: boolean | 'all'): Promise<Record<string, any>>;
}

/** The text of a value as sent or returned. Accepts { value, display_value } objects on both sides. */
function text(v: unknown): string {
  const raw = v && typeof v === 'object' && !Array.isArray(v)
    ? ((v as any).value ?? (v as any).display_value ?? (v as any).link ?? JSON.stringify(v))
    : v;
  return String(raw ?? '').replace(/\r\n?/g, '\n').trim();
}

/** "2026-12-31", "2026-12-31 10:00:00" and "2026-12-31T10:00:00Z" as one UTC time. A bare date is midnight. */
function time(s: string): number | undefined {
  const m = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/i.exec(s);
  if (!m) return undefined;
  const t = Date.parse(`${m[1]}T${m[2] ?? '00:00'}:${m[3] ?? '00'}${m[4] ?? 'Z'}`);
  return Number.isNaN(t) ? undefined : t;
}

function sameValue(sent: string, got: string): boolean {
  if (sent === got) return true;
  const g = got.toLowerCase();
  if (g === 'true' || g === 'false') return (sent === '1' ? 'true' : sent === '0' ? 'false' : sent.toLowerCase()) === g;
  if (sent && got && /^[-+]?[\d.]+$/.test(sent) && /^[-+]?[\d.]+$/.test(got)) return Number(sent) === Number(got);
  const a = time(sent);
  return a !== undefined && a === time(got);
}

/** Fields whose value differs from the one sent, or that did not come back although the whole record did. */
export function suspectFields(sent: Record<string, any>, result: Record<string, any>, action: 'create' | 'update'): { changed: string[]; missing: string[]; unmatched: string[] } {
  const changed: string[] = [];
  const missing: string[] = [];
  const unmatched: string[] = [];
  // Only a full record tells us something about a field that is not in it.
  const full = 'sys_id' in result && 'sys_created_on' in result;
  for (const [field, value] of Object.entries(sent)) {
    if (value === undefined || JOURNAL_FIELDS.has(field) || UNREADABLE_NAMES.test(field)) continue;
    const want = text(value);
    // Evaluated by the server, so the result is meant to differ.
    if (/^javascript:/i.test(want)) continue;
    const back = result[field];
    if (back === undefined) {
      if (full && want && !field.includes('.')) missing.push(field);
      continue;
    }
    const got = text(back);
    // Left empty on a new record: a default filled it.
    if (action === 'create' && !want) continue;
    if (!sameValue(want, got)) changed.push(field);
    // A reference sent by a name that matches nothing is stored as that text, pointing nowhere.
    else if (back && typeof back === 'object' && want && !SYS_ID.test(want)) unmatched.push(field);
  }
  return { changed, missing, unmatched };
}

/** One sentence naming the values that were not saved, or undefined when everything was. */
export async function unsavedValuesWarning(
  client: CheckClient, table: string, sent: Record<string, any>, result: Record<string, any> | undefined, action: 'create' | 'update',
): Promise<string | undefined> {
  if (!result || typeof result !== 'object') return undefined;
  const { changed, missing, unmatched } = suspectFields(sent, result, action);
  if (!changed.length && !missing.length && !unmatched.length) return undefined;

  const types = changed.length || missing.length ? await fieldTypes(client, table, [...changed, ...missing]) : undefined;
  const readable = changed.filter((f) => !UNREADABLE_TYPES.test(types?.get(f) ?? ''));
  const shown = readable.length || unmatched.length ? await displayValues(client, table, text(result.sys_id), [...readable, ...unmatched]) : undefined;
  const display = (f: string) => text((shown?.[f] as any)?.display_value);

  const parts = [
    ...readable
      .filter((f) => text(sent[f]).toLowerCase() !== display(f).toLowerCase())
      .map((f) => { const got = text(result[f]); return got ? `${f} (now "${got.length > 60 ? `${got.slice(0, 60)}...` : got}")` : `${f} (empty)`; }),
    ...unmatched.filter((f) => shown && f in shown && !display(f)).map((f) => `${f} (no matching record)`),
    // Without the dictionary we cannot tell an unknown field from one this user may not read.
    ...missing.filter((f) => types && !types.has(f)).map((f) => `${f} (no such field on ${table})`),
  ];
  if (!parts.length) return undefined;
  return `Requested value(s) not reflected after the write for: ${parts.join(', ')}. ` +
    `ServiceNow reports success even when an ACL or a data policy drops a value or a business rule changes it. Check the record before relying on these values.`;
}

/** Field name to type for the fields that exist, or undefined when the dictionary cannot be read. */
async function fieldTypes(client: CheckClient, table: string, fields: string[]): Promise<Map<string, string> | undefined> {
  try {
    const names = (await tableHierarchy(client, table)).join(',');
    const wanted = fields.filter((f) => /^[a-z0-9_]+$/i.test(f));
    // sys_created_on exists on every table: when it is absent, this user cannot read the dictionary.
    const r = await client.queryRecords({ table: 'sys_dictionary', query: `nameIN${names}^elementIN${[...wanted, 'sys_created_on'].join(',')}`, fields: 'element,internal_type', limit: 500 });
    if (!r.records.some((x) => text(x.element) === 'sys_created_on')) return undefined;
    return new Map(r.records.map((x) => [text(x.element), text(x.internal_type)]));
  } catch {
    return undefined;
  }
}

async function displayValues(client: CheckClient, table: string, sysId: string, fields: string[]): Promise<Record<string, any> | undefined> {
  if (!SYS_ID.test(sysId)) return undefined;
  try {
    return await client.getRecord(table, sysId, fields.join(','), 'all');
  } catch {
    return undefined;
  }
}
