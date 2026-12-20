/**
 * A YAML 1.2.2 parser for CRAFT.md frontmatter, limited to what CSP allows (data-model.md#yaml-frontmatter).
 *
 * - Plain scalars resolve under the YAML 1.2 Core schema, never YAML 1.1 typing (`no` stays a string).
 * - Directives, anchors, aliases, custom tags, merge keys and duplicate keys are rejected, as CSP requires.
 * - Supports block mappings and sequences, single-line flow collections, quoted scalars and block scalars.
 *   Multi-line plain or quoted scalars are rejected as unsupported rather than guessed at.
 */
import { CspError } from './json.js';

const RULE = 'data-model.md#yaml-frontmatter';

interface Line { indent: number; text: string; no: number }

function err(msg: string, line?: Line): never {
  throw new CspError(line ? `YAML line ${line.no}: ${msg}` : `YAML: ${msg}`, RULE);
}

/** Remove a trailing comment that starts with `#` after whitespace, outside quotes. */
function stripComment(s: string): string {
  let q: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (q) {
      if (q === '"' && c === '\\') { i++; continue; }
      if (c === q) {
        if (q === "'" && s[i + 1] === "'") { i++; continue; }
        q = null;
      }
      continue;
    }
    if (c === '"' || c === "'") {
      const prev = i === 0 ? ' ' : s[i - 1]!;
      // Quotes only open a quoted scalar at the start of a token.
      if (' \t[{,:-'.includes(prev)) q = c;
      continue;
    }
    if (c === '#' && (i === 0 || s[i - 1] === ' ' || s[i - 1] === '\t')) return s.slice(0, i).trimEnd();
  }
  return s.trimEnd();
}

const NULL_RE = /^(?:null|Null|NULL|~)$/;
const TRUE_RE = /^(?:true|True|TRUE)$/;
const FALSE_RE = /^(?:false|False|FALSE)$/;
const INT_RE = /^[-+]?[0-9]+$/;
const OCT_RE = /^0o[0-7]+$/;
const HEX_RE = /^0x[0-9a-fA-F]+$/;
const FLOAT_RE = /^[-+]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)(?:[eE][-+]?[0-9]+)?$/;
const INF_RE = /^[-+]?\.(?:inf|Inf|INF)$/;
const NAN_RE = /^\.(?:nan|NaN|NAN)$/;

/** YAML 1.2 Core schema resolution of a plain scalar. */
export function resolvePlain(s: string): unknown {
  if (s === '' || NULL_RE.test(s)) return null;
  if (TRUE_RE.test(s)) return true;
  if (FALSE_RE.test(s)) return false;
  if (INT_RE.test(s)) return Number(s);
  if (OCT_RE.test(s)) return parseInt(s.slice(2), 8);
  if (HEX_RE.test(s)) return parseInt(s.slice(2), 16);
  if (FLOAT_RE.test(s)) return Number(s);
  if (INF_RE.test(s)) return s.startsWith('-') ? -Infinity : Infinity;
  if (NAN_RE.test(s)) return NaN;
  return s;
}

function checkPlainStart(s: string, line?: Line): void {
  const c = s[0];
  if (c === '&') err('anchors are not allowed', line);
  if (c === '*') err('aliases are not allowed', line);
  if (c === '!') err('tags are not allowed', line);
  if (c === '%') err('directives are not allowed', line);
  if (c === '@' || c === '`') err(`a plain scalar cannot start with "${c}"`, line);
  if ((c === '?' || c === ':' || c === '-') && (s.length === 1 || s[1] === ' ')) err(`unexpected "${c}" indicator`, line);
}

function parseDoubleQuoted(s: string, start: number, line?: Line): { value: string; end: number } {
  let out = '';
  let i = start + 1;
  while (i < s.length) {
    const c = s[i]!;
    if (c === '"') return { value: out, end: i + 1 };
    if (c === '\\') {
      const e = s[i + 1];
      const simple: Record<string, string> = {
        '0': '\0', a: '\x07', b: '\b', t: '\t', '\t': '\t', n: '\n', v: '\v', f: '\f', r: '\r', e: '\x1b',
        ' ': ' ', '"': '"', '/': '/', '\\': '\\', N: '\u0085', _: '\u00a0', L: '\u2028', P: '\u2029',
      };
      if (e !== undefined && e in simple) { out += simple[e]; i += 2; continue; }
      const len = e === 'x' ? 2 : e === 'u' ? 4 : e === 'U' ? 8 : 0;
      if (!len) err(`unknown escape "\\${e ?? ''}"`, line);
      const hex = s.slice(i + 2, i + 2 + len);
      if (!new RegExp(`^[0-9a-fA-F]{${len}}$`).test(hex)) err('bad hexadecimal escape', line);
      out += String.fromCodePoint(parseInt(hex, 16));
      i += 2 + len;
      continue;
    }
    out += c;
    i++;
  }
  return err('unterminated double-quoted scalar (multi-line quoted scalars are not supported)', line);
}

function parseSingleQuoted(s: string, start: number, line?: Line): { value: string; end: number } {
  let out = '';
  let i = start + 1;
  while (i < s.length) {
    const c = s[i]!;
    if (c === "'") {
      if (s[i + 1] === "'") { out += "'"; i += 2; continue; }
      return { value: out, end: i + 1 };
    }
    out += c;
    i++;
  }
  return err('unterminated single-quoted scalar (multi-line quoted scalars are not supported)', line);
}

/** Single-line flow collection or scalar inside a flow context. */
function parseFlow(s: string, start: number, line?: Line): { value: unknown; end: number } {
  let i = start;
  const ws = () => { while (s[i] === ' ' || s[i] === '\t') i++; };
  const scalar = (inKey: boolean): unknown => {
    ws();
    const c = s[i];
    if (c === '"') { const r = parseDoubleQuoted(s, i, line); i = r.end; return r.value; }
    if (c === "'") { const r = parseSingleQuoted(s, i, line); i = r.end; return r.value; }
    if (c === '[' || c === '{') { const r = parseFlow(s, i, line); i = r.end; return r.value; }
    let j = i;
    while (j < s.length) {
      const d = s[j]!;
      if (d === ',' || d === ']' || d === '}' || d === '[' || d === '{') break;
      if (d === ':' && (s[j + 1] === ' ' || s[j + 1] === ',' || s[j + 1] === '}' || s[j + 1] === ']' || j + 1 === s.length)) break;
      j++;
    }
    const raw = s.slice(i, j).trim();
    if (raw) checkPlainStart(raw, line);
    i = j;
    if (inKey && raw === '<<') err('merge keys are not allowed', line);
    return resolvePlain(raw);
  };
  if (s[i] === '[') {
    i++;
    const out: unknown[] = [];
    ws();
    if (s[i] === ']') return { value: out, end: i + 1 };
    for (;;) {
      ws();
      out.push(scalar(false));
      ws();
      if (s[i] === ',') { i++; ws(); if (s[i] === ']') return { value: out, end: i + 1 }; continue; }
      if (s[i] === ']') return { value: out, end: i + 1 };
      err('expected "," or "]" in flow sequence', line);
    }
  }
  if (s[i] === '{') {
    i++;
    const out: Record<string, unknown> = {};
    ws();
    if (s[i] === '}') return { value: out, end: i + 1 };
    for (;;) {
      const key = scalar(true);
      if (typeof key !== 'string') err('mapping keys must be strings', line);
      if (Object.prototype.hasOwnProperty.call(out, key)) err(`duplicate key "${key}"`, line);
      ws();
      if (s[i] !== ':') err('expected ":" in flow mapping', line);
      i++;
      out[key] = scalar(false);
      ws();
      if (s[i] === ',') { i++; ws(); if (s[i] === '}') return { value: out, end: i + 1 }; continue; }
      if (s[i] === '}') return { value: out, end: i + 1 };
      err('expected "," or "}" in flow mapping', line);
    }
  }
  return { value: scalar(false), end: i };
}

/** Try to read `key:` at the start of a content string. Returns null when the content is not a mapping entry. */
function readKey(content: string, line: Line): { key: string; rest: string } | null {
  if (content.startsWith('? ') || content === '?') err('complex mapping keys are not supported', line);
  let key: unknown;
  let end: number;
  if (content[0] === '"') { const r = parseDoubleQuoted(content, 0, line); key = r.value; end = r.end; }
  else if (content[0] === "'") { const r = parseSingleQuoted(content, 0, line); key = r.value; end = r.end; }
  else {
    if (content[0] === '[' || content[0] === '{') return null;
    const m = /^(.*?):(?: |$)/.exec(content);
    if (!m) return null;
    const raw = m[1]!.trim();
    if (!raw) return null;
    checkPlainStart(raw, line);
    if (raw === '<<') err('merge keys are not allowed', line);
    key = resolvePlain(raw);
    if (typeof key !== 'string') err(`mapping key "${raw}" must be a string`, line);
    end = m[1]!.length;
  }
  if (content[end] !== ':' || !(content.length === end + 1 || content[end + 1] === ' ')) return null;
  return { key: key as string, rest: content.slice(end + 1).trim() };
}

class Parser {
  private pos = 0;
  constructor(private readonly lines: Line[]) {}

  /** Next structural line (skips blank and comment-only lines). */
  private peek(): Line | null {
    while (this.pos < this.lines.length) {
      const l = this.lines[this.pos]!;
      const c = stripComment(l.text);
      if (c === '') { this.pos++; continue; }
      return l;
    }
    return null;
  }

  parseDocument(): unknown {
    const first = this.peek();
    if (!first) return null;
    const v = this.parseBlock(first.indent);
    const extra = this.peek();
    if (extra) err('unexpected content', extra);
    return v;
  }

  private isSeqItem(text: string): boolean {
    return text === '-' || text.startsWith('- ');
  }

  private parseBlock(indent: number): unknown {
    const l = this.peek()!;
    return this.isSeqItem(stripComment(l.text)) ? this.parseSequence(indent) : this.parseMapping(indent);
  }

  private parseMapping(indent: number): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (;;) {
      const l = this.peek();
      if (!l || l.indent < indent) return out;
      if (l.indent > indent) err('unexpected indentation', l);
      const content = stripComment(l.text);
      if (this.isSeqItem(content)) return out;
      if (content === '---' || content === '...') err('document markers are not allowed in frontmatter', l);
      const kv = readKey(content, l);
      if (!kv) err('expected a "key: value" mapping entry', l);
      if (Object.prototype.hasOwnProperty.call(out, kv.key)) err(`duplicate key "${kv.key}"`, l);
      this.pos++;
      out[kv.key] = this.parseValue(kv.rest, indent, l, true);
    }
  }

  private parseSequence(indent: number): unknown[] {
    const out: unknown[] = [];
    for (;;) {
      const l = this.peek();
      if (!l || l.indent < indent) return out;
      if (l.indent > indent) err('unexpected indentation', l);
      const content = stripComment(l.text);
      if (!this.isSeqItem(content)) return out;
      const rest = content === '-' ? '' : content.slice(2).trimStart();
      if (rest === '') {
        this.pos++;
        const next = this.peek();
        out.push(next && next.indent > indent ? this.parseBlock(next.indent) : null);
        continue;
      }
      // "- key: value" or "- - item": re-read this line as a block one level deeper.
      const offset = l.text.indexOf(rest, 1);
      if (this.isSeqItem(rest) || readKey(rest, l)) {
        this.lines[this.pos] = { indent: indent + offset, text: rest, no: l.no };
        out.push(this.parseBlock(indent + offset));
        continue;
      }
      this.pos++;
      out.push(this.parseValue(rest, indent, l, false));
    }
  }

  /** Value after "key:" or "- ". `indent` is the indent of the owning entry. */
  private parseValue(rest: string, indent: number, l: Line, inMapping: boolean): unknown {
    if (rest === '') {
      const next = this.peek();
      if (next && next.indent > indent) return this.parseBlock(next.indent);
      if (inMapping && next && next.indent === indent && this.isSeqItem(stripComment(next.text))) return this.parseSequence(indent);
      return null;
    }
    const c = rest[0]!;
    if (c === '|' || c === '>') return this.parseBlockScalar(rest, indent, l);
    if (c === '"' || c === "'") {
      const r = c === '"' ? parseDoubleQuoted(rest, 0, l) : parseSingleQuoted(rest, 0, l);
      if (rest.slice(r.end).trim() !== '') err('unexpected text after quoted scalar', l);
      return r.value;
    }
    if (c === '[' || c === '{') {
      const r = parseFlow(rest, 0, l);
      if (rest.slice(r.end).trim() !== '') err('unexpected text after flow collection (multi-line flow is not supported)', l);
      return r.value;
    }
    checkPlainStart(rest, l);
    if (/:\s/.test(rest)) err('a plain value cannot contain ": "', l);
    const next = this.peek();
    if (next && next.indent > indent) err('multi-line plain scalars are not supported', next);
    return resolvePlain(rest);
  }

  private parseBlockScalar(header: string, indent: number, l: Line): string {
    const m = /^([|>])([1-9])?([+-])?$|^([|>])([+-])([1-9])$/.exec(header);
    if (!m) err(`unsupported block scalar header "${header}"`, l);
    const style = (m[1] ?? m[4])!;
    const explicit = Number(m[2] ?? m[6] ?? 0);
    const chomp = (m[3] ?? m[5] ?? '') as '' | '+' | '-';
    this.pos++;
    const raw: string[] = [];
    let blockIndent = explicit ? indent + explicit : 0;
    while (this.pos < this.lines.length) {
      const line = this.lines[this.pos]!;
      const isEmpty = line.text.trim() === '';
      if (!isEmpty) {
        if (!blockIndent) {
          if (line.indent <= indent) break;
          blockIndent = line.indent;
        }
        if (line.indent < blockIndent) break;
      }
      raw.push(isEmpty ? '' : ' '.repeat(line.indent - blockIndent) + line.text);
      this.pos++;
    }
    let trailing = 0;
    while (raw.length && raw[raw.length - 1] === '') { raw.pop(); trailing++; }
    let body: string;
    if (style === '|') body = raw.join('\n');
    else {
      body = '';
      for (let i = 0; i < raw.length; i++) {
        const cur = raw[i]!;
        if (i === 0) { body = cur; continue; }
        const prev = raw[i - 1]!;
        const moreIndented = (s: string) => s.startsWith(' ');
        if (cur === '') body += '\n';
        else if (prev === '' || moreIndented(cur) || moreIndented(prev)) body += (prev === '' ? '' : '\n') + cur;
        else body += ' ' + cur;
      }
    }
    if (raw.length === 0) return chomp === '+' ? '\n'.repeat(trailing) : '';
    if (chomp === '-') return body;
    if (chomp === '+') return body + '\n' + '\n'.repeat(trailing);
    return body + '\n';
  }
}

/** Parse YAML frontmatter text (without the `---` delimiter lines). */
export function parseFrontmatterYaml(text: string): unknown {
  const rawLines = text.split('\n').map((s) => (s.endsWith('\r') ? s.slice(0, -1) : s));
  if (rawLines.length && rawLines[rawLines.length - 1] === '') rawLines.pop();
  const lines: Line[] = rawLines.map((s, idx) => {
    const m = /^( *)(.*)$/.exec(s)!;
    const rest = m[2]!;
    if (rest.startsWith('\t') && rest.trim() !== '') err(`tab used for indentation`, { indent: 0, text: s, no: idx + 1 });
    return { indent: m[1]!.length, text: rest, no: idx + 1 };
  });
  for (const l of lines) {
    if (l.indent === 0 && l.text.startsWith('%')) err('directives are not allowed', l);
  }
  return new Parser(lines).parseDocument();
}
