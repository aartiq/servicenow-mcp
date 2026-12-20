/**
 * CRAFT.md: YAML frontmatter between `---` lines, then a Markdown body (CSP 0.19.0, data-model.md#craft-metadata),
 * and the canonical frontmatter encoding publishers use before hashing (data-model.md#publication).
 */
import { CspError, decodeUtf8, isPlainObject } from './json.js';
import { parseFrontmatterYaml } from './yaml.js';

export const FRONTMATTER_LIMIT = 65536;

export interface CraftDocument { metadata: Record<string, unknown>; body: string; frontmatterText: string }

/** Split and parse a CRAFT.md document from bytes. */
export function parseCraftDocument(bytes: Uint8Array): CraftDocument {
  const text = decodeUtf8(bytes, 'CRAFT.md');
  const open = /^---(\r?\n)/.exec(text);
  if (!open) throw new CspError('CRAFT.md must start with a "---" frontmatter line', 'data-model.md#craft-metadata');
  let i = open[0].length;
  const start = i;
  for (;;) {
    const nl = text.indexOf('\n', i);
    if (nl === -1) {
      // A closing delimiter needs a complete line, even with an empty body.
      throw new CspError('CRAFT.md frontmatter has no closing "---" line', 'data-model.md#craft-metadata');
    }
    const line = text.slice(i, nl).replace(/\r$/, '');
    if (line === '---') {
      const frontmatterText = text.slice(start, i);
      if (Buffer.byteLength(frontmatterText, 'utf8') > FRONTMATTER_LIMIT) {
        throw new CspError('CRAFT.md frontmatter is over 65,536 bytes', 'data-model.md#craft-metadata');
      }
      const parsed = parseFrontmatterYaml(frontmatterText);
      if (!isPlainObject(parsed)) throw new CspError('CRAFT.md frontmatter must be a mapping', 'data-model.md#craft-metadata');
      return { metadata: parsed, body: text.slice(nl + 1), frontmatterText };
    }
    i = nl + 1;
  }
}

const EXTRA_ESCAPES = /[\u007f-\u009f\u2028\u2029\ufeff\ufffe\uffff]/g;
const RESERVED_KEYS = new Set(['false', 'true', 'null', 'y', 'n', 'yes', 'no', 'on', 'off']);

function encodeString(s: string): string {
  return JSON.stringify(s).replace(EXTRA_ESCAPES, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

function encodeNumber(n: number): string {
  if (!Number.isFinite(n)) throw new CspError('Non-finite numbers cannot be published');
  let s = JSON.stringify(n);
  const e = s.search(/e/i);
  if (e !== -1) {
    const mantissa = s.slice(0, e);
    if (!mantissa.includes('.')) s = `${mantissa}.0${s.slice(e)}`;
    return s;
  }
  if (!s.includes('.') && Math.abs(n) > Number.MAX_SAFE_INTEGER) s += '.0';
  return s;
}

function encodeKey(k: string): string {
  const plain = /^[a-z][a-z0-9_.-]*$/.test(k) && !RESERVED_KEYS.has(k);
  return plain ? k : encodeString(k);
}

function encodeScalar(v: unknown): string {
  if (v === null) return 'null';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') return encodeNumber(v);
  if (typeof v === 'string') return encodeString(v);
  throw new CspError(`Cannot encode a value of type ${typeof v}`);
}

function isNonEmptyCollection(v: unknown): boolean {
  return (Array.isArray(v) && v.length > 0) || (isPlainObject(v) && Object.keys(v).length > 0);
}

function inline(v: unknown): string {
  if (Array.isArray(v)) return '[]';
  if (isPlainObject(v)) return '{}';
  return encodeScalar(v);
}

function emit(v: unknown, level: number, out: string[]): void {
  const pad = '  '.repeat(level);
  if (Array.isArray(v)) {
    for (const item of v) {
      if (isNonEmptyCollection(item)) { out.push(`${pad}-`); emit(item, level + 1, out); }
      else out.push(`${pad}- ${inline(item)}`);
    }
    return;
  }
  if (isPlainObject(v)) {
    for (const k of Object.keys(v).sort()) {
      const key = encodeKey(k);
      const val = v[k];
      if (Buffer.byteLength(key, 'utf8') > 1024) {
        out.push(`${pad}? ${key}`);
        if (isNonEmptyCollection(val)) { out.push(`${pad}:`); emit(val, level + 1, out); }
        else out.push(`${pad}: ${inline(val)}`);
        continue;
      }
      if (isNonEmptyCollection(val)) { out.push(`${pad}${key}:`); emit(val, level + 1, out); }
      else out.push(`${pad}${key}: ${inline(val)}`);
    }
    return;
  }
  out.push(`${pad}${encodeScalar(v)}`);
}

/** Canonical CRAFT.md bytes for publication: sorted keys, JSON string literals, two-space indent. */
export function encodeCraftDocument(metadata: Record<string, unknown>, body: string): string {
  const lines: string[] = [];
  emit(metadata, 0, lines);
  return `---\n${lines.map((l) => `${l}\n`).join('')}---\n${body}`;
}
