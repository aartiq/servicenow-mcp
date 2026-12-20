/**
 * Strict JSON parsing and RFC 8785 canonical serialization for the Craft Sharing Protocol (CSP 0.19.0).
 *
 * JSON.parse keeps the last of two duplicate member names, but CSP requires rejecting duplicates
 * "before values are lost", so manifests and indexes go through this parser instead.
 */
import { createHash } from 'crypto';

export class CspError extends Error {
  constructor(message: string, public readonly rule = '') {
    super(message);
    this.name = 'CspError';
  }
}

const UTF8 = new TextDecoder('utf-8', { fatal: true });

/** Decode UTF-8 bytes, rejecting a byte order mark and invalid sequences. */
export function decodeUtf8(bytes: Uint8Array, what = 'document'): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    throw new CspError(`${what} starts with a UTF-8 byte order mark`, 'data-model.md#manifests-and-paths');
  }
  try {
    return UTF8.decode(bytes);
  } catch {
    throw new CspError(`${what} is not valid UTF-8`, 'data-model.md#manifests-and-paths');
  }
}

/** Parse JSON text, rejecting duplicate member names at any depth. Numbers follow JSON grammar only. */
export function parseStrictJson(text: string): unknown {
  let i = 0;
  const ws = () => { while (i < text.length && ' \t\n\r'.includes(text[i]!)) i++; };
  const fail = (msg: string): never => { throw new CspError(`Invalid JSON at offset ${i}: ${msg}`); };

  const value = (): unknown => {
    ws();
    const c = text[i];
    if (c === '{') return object();
    if (c === '[') return array();
    if (c === '"') return string();
    if (c === 't' && text.startsWith('true', i)) { i += 4; return true; }
    if (c === 'f' && text.startsWith('false', i)) { i += 5; return false; }
    if (c === 'n' && text.startsWith('null', i)) { i += 4; return null; }
    return number();
  };
  const number = (): number => {
    const m = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(i));
    if (!m) return fail('unexpected token');
    i += m[0].length;
    const n = Number(m[0]);
    if (!Number.isFinite(n)) fail('number out of range');
    return n;
  };
  const string = (): string => {
    const start = i;
    i++;
    while (i < text.length) {
      const c = text[i]!;
      if (c === '"') { i++; return JSON.parse(text.slice(start, i)) as string; }
      if (c === '\\') { i += 2; continue; }
      if (c.charCodeAt(0) < 0x20) fail('control character in string');
      i++;
    }
    return fail('unterminated string');
  };
  const object = (): Record<string, unknown> => {
    i++;
    const out: Record<string, unknown> = Object.create(null);
    const seen = new Set<string>();
    ws();
    if (text[i] === '}') { i++; return { ...out }; }
    for (;;) {
      ws();
      if (text[i] !== '"') fail('expected member name');
      const key = string();
      if (seen.has(key)) throw new CspError(`Duplicate JSON member name "${key}"`, 'data-model.md#manifests-and-paths');
      seen.add(key);
      ws();
      if (text[i] !== ':') fail('expected ":"');
      i++;
      out[key] = value();
      ws();
      if (text[i] === ',') { i++; continue; }
      if (text[i] === '}') { i++; return { ...out }; }
      fail('expected "," or "}"');
    }
  };
  const array = (): unknown[] => {
    i++;
    const out: unknown[] = [];
    ws();
    if (text[i] === ']') { i++; return out; }
    for (;;) {
      out.push(value());
      ws();
      if (text[i] === ',') { i++; continue; }
      if (text[i] === ']') { i++; return out; }
      fail('expected "," or "]"');
    }
  };

  const result = value();
  ws();
  if (i !== text.length) fail('trailing data');
  return result;
}

/** Parse a JSON object document from bytes with a byte limit checked before parsing. */
export function parseJsonObjectBytes(bytes: Uint8Array, limit = 65536, what = 'JSON document'): Record<string, unknown> {
  if (bytes.length > limit) throw new CspError(`${what} is ${bytes.length} bytes, over the ${limit} byte limit`, 'data-model.md#manifests-and-paths');
  const parsed = parseStrictJson(decodeUtf8(bytes, what));
  if (!isPlainObject(parsed)) throw new CspError(`${what} must be a JSON object`, 'data-model.md#manifests-and-paths');
  return parsed;
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** RFC 8785 JSON Canonicalization Scheme. Keys sort by UTF-16 code units; numbers use ECMAScript formatting. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new CspError('Non-finite numbers have no canonical JSON form');
    return JSON.stringify(value);
  }
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  throw new CspError(`Unsupported JSON value of type ${typeof value}`);
}

export function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/** `sha256:` + hex of the RFC 8785 encoding. Used for index and store metadata digests. */
export function canonicalDigest(value: unknown): string {
  return `sha256:${sha256Hex(Buffer.from(canonicalJson(value), 'utf8'))}`;
}
