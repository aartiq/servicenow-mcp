/**
 * Token-efficient tool output for the model.
 *
 * Tool handlers return the raw ServiceNow shapes (programmatic callers and the views rely on them).
 * What goes to the model is compacted here, because every token in a tool result is paid for on every
 * later turn of the conversation:
 * - compact JSON, no indentation
 * - `{display_value, value}` pairs collapse to one value when they are the same, and `link` URLs go
 *   (a reference link is just the instance URL plus the sys_id that is still there)
 * Nothing is removed: every field and value the tool returned is still in the text.
 * Set NOWAIKIT_COMPACT_OUTPUT=false to get the previous pretty-printed output.
 */

type Json = unknown;

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** A ServiceNow field as returned with sysparm_display_value=all, or a reference with a link. */
function collapseField(v: Record<string, unknown>): Json | undefined {
  const keys = Object.keys(v);
  if (!keys.length || keys.some((k) => k !== 'display_value' && k !== 'value' && k !== 'link')) return undefined;
  if (!('value' in v) && !('display_value' in v)) return undefined;
  const value = v.value ?? '';
  const display = v.display_value ?? '';
  if (display === '' || display === null || display === value) return value;
  if (value === '' || value === null) return display;
  return { value, display };
}

export function compactValue(v: Json): Json {
  if (Array.isArray(v)) return v.map((x) => compactValue(x));
  if (!isPlainObject(v)) return v;
  const collapsed = collapseField(v);
  if (collapsed !== undefined) return collapsed;
  const out: Record<string, unknown> = {};
  for (const [k, raw] of Object.entries(v)) out[k] = compactValue(raw);
  return out;
}

export function compactOutputEnabled(): boolean {
  return !/^(false|0|off|no)$/i.test(process.env.NOWAIKIT_COMPACT_OUTPUT || '');
}

/** The text the model reads for a tool result. */
export function modelText(result: unknown): string {
  if (typeof result === 'string') return result;
  if (!compactOutputEnabled()) return JSON.stringify(result, null, 2);
  return JSON.stringify(compactValue(result));
}

// ─── Output cap ───────────────────────────────────────────────────────────────
// One tool result must not be able to fill the model's context. A default list call returned
// 555 KB (about 140,000 tokens) before this existed.

const DEFAULT_MAX_OUTPUT_CHARS = 100_000; // about 25,000 tokens

/** Largest tool result, in characters of the text the model reads. Infinity when the cap is off. */
export function maxOutputChars(): number {
  const raw = (process.env.NOWAIKIT_MAX_OUTPUT_CHARS || '').trim().toLowerCase();
  if (!raw) return DEFAULT_MAX_OUTPUT_CHARS;
  if (/^(0|off|false|no|none|unlimited)$/.test(raw)) return Infinity;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1000 ? Math.floor(n) : DEFAULT_MAX_OUTPUT_CHARS;
}

export interface CappedResult { result: unknown; truncated: boolean; originalChars?: number }

/**
 * Trim a tool result that is over the output cap, and say so in the result itself.
 *
 * Rows are dropped from the end of the result's main list (the largest array in it) until it fits,
 * and the result gains `truncated: true`, `returned`, `omitted` and a `truncation_note` that says
 * how many more there are and how to get them (fields, limit and offset). A result with no list to
 * shorten, or a single row that is too large on its own, is cut as text with the same note.
 */
export function capResult(result: unknown, limit: number = maxOutputChars()): CappedResult {
  if (!Number.isFinite(limit)) return { result, truncated: false };
  const text = modelText(result);
  if (text.length <= limit) return { result, truncated: false };
  const originalChars = text.length;
  const hint = (shown: number, total: number, what: string) =>
    `Output truncated to fit the ${limit.toLocaleString('en-US')}-character limit: showing ${shown} of ${total} ${what}, ${total - shown} more not shown. ` +
    `Ask for fewer columns with fields, or page with limit and offset (offset ${shown} continues from here). ` +
    'Set NOWAIKIT_MAX_OUTPUT_CHARS to change the limit.';

  // The list to shorten: the result itself, or its largest array property.
  let key: string | undefined;
  let rows: unknown[] | undefined;
  if (Array.isArray(result)) {
    rows = result;
  } else if (isPlainObject(result)) {
    let best = 0;
    for (const [k, v] of Object.entries(result)) {
      if (!Array.isArray(v) || v.length === 0) continue;
      const size = JSON.stringify(v).length;
      if (size > best) { best = size; key = k; rows = v; }
    }
  }

  if (rows && rows.length > 1) {
    const all = rows;
    const build = (keep: number): Record<string, unknown> => {
      const base = key !== undefined ? { ...(result as Record<string, unknown>) } : {};
      base[key ?? 'items'] = all.slice(0, keep);
      base['truncated'] = true;
      base['returned'] = keep;
      base['omitted'] = all.length - keep;
      base['truncation_note'] = hint(keep, all.length, key ?? 'items');
      return base;
    };
    // Largest prefix that fits (binary search: serialised size grows with the number of rows).
    let lo = 0;
    let hi = all.length - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (modelText(build(mid)).length <= limit) lo = mid; else hi = mid - 1;
    }
    if (lo >= 1 && modelText(build(lo)).length <= limit) return { result: build(lo), truncated: true, originalChars };
  }

  // Nothing to shorten row by row: cut the text and say so.
  const note = `\n... [Output truncated: the result was ${originalChars.toLocaleString('en-US')} characters, over the ${limit.toLocaleString('en-US')}-character limit, and ` +
    `${(originalChars - limit).toLocaleString('en-US')} more are not shown. Narrow the request with fields, limit and offset, or a more specific query. Set NOWAIKIT_MAX_OUTPUT_CHARS to change the limit.]`;
  return { result: text.slice(0, Math.max(0, limit - note.length)) + note, truncated: true, originalChars };
}

/** AI chat and coding clients pass tool results to a model; some (Claude Code among them) read structuredContent. */
const AI_CLIENT = /claude|chatgpt|openai|cursor|copilot|vscode|visual studio|gemini|codex|windsurf|cline|continue|zed|goose|antigravity|jetbrains|kiro|amazon q/i;

/**
 * Whether structuredContent should be compacted like the text. AI clients get the compact form (lossless,
 * and it is what reaches the model in clients that prefer structured output). Any other client keeps the
 * raw 4.x shape, so integrations that read structuredContent are unaffected.
 * NOWAIKIT_STRUCTURED_CONTENT=raw or =compact forces one or the other.
 */
export function compactStructuredFor(clientName: string | undefined): boolean {
  const mode = (process.env.NOWAIKIT_STRUCTURED_CONTENT || '').toLowerCase();
  if (mode === 'raw') return false;
  if (mode === 'compact') return true;
  if (!compactOutputEnabled()) return false;
  return AI_CLIENT.test(clientName || '');
}
