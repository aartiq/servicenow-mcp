/**
 * Fonts for PDF reports. The standard font has Latin, Greek and Cyrillic letters. Everything else (Japanese, Chinese,
 * Korean, Thai, Hindi, Arabic, Hebrew, ticks and arrows) comes from the fonts in assets/fonts, which ship with NowAIKit,
 * so nobody has to install one. A font file is only opened when the report has text that needs it.
 */
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { brotliDecompressSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// The build puts the fonts next to the code. Run from source, they are in assets.
const built = join(here, '..', 'fonts');
export const FONT_DIR = existsSync(built) ? built : join(here, '..', '..', 'assets', 'fonts');
const require = createRequire(import.meta.url);
/** The standard font comes with pdfmake. */
const BASE_DIR = join(dirname(require.resolve('pdfmake/package.json')), 'fonts', 'Roboto');
const BASE = 'roboto';
const BASE_FONT = 'Roboto';
const EXTRA = ['jp', 'sc', 'tc', 'kr', 'thai', 'hebrew', 'arabic', 'devanagari', 'symbols', 'symbols-2'] as const;
type Extra = (typeof EXTRA)[number];

/** Signs that AI reports like to use and no text font draws. */
const LOOKALIKE: Record<string, string> = {
  '✅': '✔', '☑': '✔', '❌': '✘', '❎': '✘', '🔴': '●', '🔵': '●', '🟠': '●', '🟡': '●', '🟢': '●', '⚪': '○', '⚫': '●', '⛔': '✘', '🚫': '✘',
  '🚨': '⚠', '❗': '!', '❕': '!', '❓': '?', '❔': '?', 'ℹ': 'i', '⇒': '→', '➡': '→', '➜': '→', '➔': '→', '⬆': '↑', '⬇': '↓', '⬅': '←', '⭐': '★',
};
/** Arabic and Hebrew. */
export const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;
const LTR = /[\p{L}\p{N}]/u;
const HAN = /\p{Script=Han}/u;
const THAI = /[\u0e00-\u0e7f]+/g;
const MIRROR: Record<string, string> = { '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '<': '>', '>': '<', '«': '»', '»': '«' };
// Common characters that exist in only one of the two ways to write Chinese.
const TRADITIONAL = /[這個們來時會說對學國發過經還點樣與變應關開問題實現從長進電動機設資訊單據處請將無為務統業檢測庫頁網際優錯誤級組權]/g;
const SIMPLIFIED = /[这个们来时会说对学国发过经还点样与变应关开问题实现从长进电动机设资讯单据处请将无为务统业检测库页网际优错误级组权]/g;

let cached: Map<string, Set<number>> | null | undefined;

/** The characters of every font, or null when the font files are not there. */
function coverage(): Map<string, Set<number>> | null {
  if (cached !== undefined) return cached;
  const file = join(FONT_DIR, 'coverage.json');
  if (!existsSync(file)) return (cached = null);
  const map = new Map<string, Set<number>>();
  for (const [name, text] of Object.entries(JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>)) {
    const set = new Set<number>();
    let last = 0;
    for (const part of text.split(',')) {
      const [gap, count] = part.split('-');
      const start = last + parseInt(gap!, 36);
      const n = count ? parseInt(count, 36) : 1;
      for (let i = 0; i < n; i++) set.add(start + i);
      last = start + n - 1;
    }
    map.set(name, set);
  }
  return (cached = map);
}

export type CjkLanguage = 'jp' | 'sc' | 'tc' | 'kr';

/** Which East Asian language a text is in. The same character is drawn differently in Japanese and Chinese. */
export function cjkLanguage(text: string): CjkLanguage | undefined {
  const count = (re: RegExp): number => text.match(re)?.length ?? 0;
  const kana = count(/[\u3041-\u30ff]/g);
  const hangul = count(/[\uac00-\ud7af]/g);
  if (kana || hangul) return kana >= hangul ? 'jp' : 'kr';
  if (!HAN.test(text)) return undefined;
  return count(TRADITIONAL) > count(SIMPLIFIED) ? 'tc' : 'sc';
}

/** The font Word and PowerPoint have for each language. */
export const OFFICE_FONTS: Record<CjkLanguage, { face: string; lang: string }> = {
  jp: { face: 'Yu Gothic', lang: 'ja-JP' },
  sc: { face: 'Microsoft YaHei', lang: 'zh-CN' },
  tc: { face: 'Microsoft JhengHei', lang: 'zh-TW' },
  kr: { face: 'Malgun Gothic', lang: 'ko-KR' },
};

/** Whether a text reads from right to left. */
export const isRtl = (text: string): boolean => {
  for (const c of text) {
    if (RTL.test(c)) return true;
    if (/\p{L}/u.test(c)) return false;
  }
  return false;
};

export interface FontRun { text: string; font: string }

/** Splits text into pieces that one font can draw. */
export function fontRuns(text: string, language: CjkLanguage = 'sc'): FontRun[] {
  const fonts = coverage();
  if (!fonts || !/[^\u0000-\u007f]/.test(text)) return [{ text, font: BASE_FONT }];
  const order: Extra[] = [language, ...EXTRA.filter((f) => f !== language)];
  // Thai has no spaces between words. An invisible mark between them lets a line break in the right place.
  const prepared = text.normalize('NFC').replace(THAI, (t) =>
    [...new Intl.Segmenter('th', { granularity: 'word' }).segment(t)].map((s) => s.segment).join('\u200b'));
  const runs: FontRun[] = [];
  let gap = false; // a sign was left out after a space, so the space behind it goes too
  for (const raw of prepared) {
    if (gap && raw === ' ') { gap = false; continue; }
    let char = raw;
    const code = raw.codePointAt(0)!;
    const has = (f: string): boolean => code < 0x80 ? f === BASE : fonts.get(f)!.has(code);
    let font: string | undefined = has(BASE) ? BASE : order.find(has);
    const last = runs[runs.length - 1];
    if (LOOKALIKE[raw]) {
      char = LOOKALIKE[raw]!;
      const c = char.codePointAt(0)!;
      font = c < 0x80 || fonts.get(BASE)!.has(c) ? BASE : order.find((f) => fonts.get(f)!.has(c));
    }
    if (!font) {
      // Marks that only change the look of the sign before them, and emoji, are left out: a box says nothing.
      if (code === 0x200b && last) { last.text += raw; continue; }
      if (/[\p{Extended_Pictographic}\p{M}\p{Cf}\u{1f1e6}-\u{1f1ff}\u{1f3fb}-\u{1f3ff}]/u.test(raw)) { gap = !last || / $/.test(last.text); continue; }
      font = BASE;
    }
    // Vowel signs and accents stay with the letter they belong to.
    if (last && /\p{M}|\u200b/u.test(raw)) { last.text += raw; continue; }
    const name = font === BASE ? BASE_FONT : font;
    gap = false;
    if (last?.font === name) last.text += char;
    else runs.push({ text: char, font: name });
  }
  return runs.length ? runs : [{ text: '', font: BASE_FONT }];
}

/** Font files by name, in the form pdfmake wants. */
export function reportFonts(): Record<string, Record<string, string>> {
  const fonts: Record<string, Record<string, string>> = {
    [BASE_FONT]: {
      normal: join(BASE_DIR, 'Roboto-Regular.ttf'), bold: join(BASE_DIR, 'Roboto-Medium.ttf'),
      italics: join(BASE_DIR, 'Roboto-Italic.ttf'), bolditalics: join(BASE_DIR, 'Roboto-MediumItalic.ttf'),
    },
  };
  if (!coverage()) return fonts;
  for (const name of EXTRA) {
    const normal = `${name}-400.ttf`;
    const bold = existsSync(join(FONT_DIR, `${name}-700.ttf.br`)) ? `${name}-700.ttf` : normal;
    fonts[name] = { normal, bold, italics: normal, bolditalics: bold };
  }
  return fonts;
}

/** Unpacks the fonts a document uses, once per run of the program. */
function openFonts(pdfmake: any, used: Set<string>): void {
  const files = new Set([...used].flatMap((name) => name === BASE_FONT ? [] : Object.values(reportFonts()[name] ?? {})));
  for (const file of files) {
    if (!pdfmake.sharedVirtualfs.existsSync(file)) pdfmake.sharedVirtualfs.writeFileSync(file, brotliDecompressSync(readFileSync(join(FONT_DIR, `${file}.br`))));
  }
}

/** The names of the fonts in a finished document. */
function usedFonts(node: any, found = new Set<string>()): Set<string> {
  if (Array.isArray(node)) node.forEach((n) => usedFonts(n, found));
  else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === 'font' && typeof value === 'string') found.add(value);
      else if (key === 'svg') for (const m of String(value).matchAll(/font-family="([^"]+)"/g)) found.add(m[1]!);
      else usedFonts(value, found);
    }
  }
  return found;
}

const escapeXml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const unescapeXml = (s: string): string => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');

/** The words of a node, without its styles. */
const plainText = (n: any): string => typeof n === 'string' ? n : Array.isArray(n) ? n.map(plainText).join('') : plainText(n?.text ?? '');

/** Text pieces side by side, each with one font. pdfmake drops the style of pieces inside pieces, so the list stays flat. */
function pieces(text: any, language: CjkLanguage | undefined, style: Record<string, unknown> = {}): any[] {
  if (Array.isArray(text)) return text.flatMap((t) => pieces(t, language, style));
  if (text && typeof text === 'object') {
    const { text: inner, ...own } = text;
    return pieces(inner ?? '', language, { ...style, ...own });
  }
  return fontRuns(String(text ?? ''), language).map((r) => ({ ...style, text: r.text, ...(r.font === BASE_FONT ? {} : { font: r.font }) }));
}

/** Gives every text in a pdfmake document the fonts it needs. */
export function applyFonts(node: any, language?: CjkLanguage, inList = false): any {
  if (typeof node === 'string') return /[^\u0000-\u007f]/.test(node) ? applyFonts({ text: node }, language, inList) : node;
  if (Array.isArray(node)) return node.map((n) => applyFonts(n, language, inList));
  if (node === null || typeof node !== 'object') return node;
  const out: any = { ...node };
  if (typeof out.svg === 'string') {
    out.svg = out.svg.replace(/>([^<>]*[^\u0000-\u007f][^<>]*)<\/text>/g, (_: string, t: string) =>
      `>${fontRuns(unescapeXml(t), language).map((r) => `<tspan font-family="${r.font}">${escapeXml(r.text)}</tspan>`).join('')}</text>`);
  }
  const words = out.text === undefined ? '' : plainText(out.text);
  if (/[^\u0000-\u007f]/.test(words)) {
    out.text = pieces(out.text, language, { ...(out.link ? { link: out.link } : {}), ...(out.decoration ? { decoration: out.decoration } : {}) });
    if (isRtl(words) && !out.alignment && !inList) out.alignment = 'right';
  }
  for (const key of ['stack', 'columns', 'content']) if (out[key]) out[key] = applyFonts(out[key], language, inList);
  for (const key of ['ul', 'ol']) if (out[key]) out[key] = applyFonts(out[key], language, true);
  if (out.table?.body) out.table = { ...out.table, body: applyFonts(out.table.body, language, inList) };
  return out;
}

interface Inline { text: string; x: number; width: number; trailingCut?: number; font?: { widthOfString(text: string, size: number): number }; fontSize?: number }
interface Line { inlines: Inline[]; getWidth(): number; visual?: boolean }

/** Moves the width of a sign from one word to another. */
function move(from: Inline, to: Inline, sign: string): void {
  const width = from.font && from.fontSize ? from.font.widthOfString(sign, from.fontSize) : 0;
  from.width -= width;
  to.width += width;
}

/** Puts the words of a line that has Arabic or Hebrew in the order they are read. */
export function orderLine(line: Line): void {
  if (line.visual || !line.inlines.some((i) => RTL.test(i.text))) return;
  line.visual = true;
  const kinds = line.inlines.map((i) => RTL.test(i.text) ? 'R' : LTR.test(i.text) ? 'L' : '');
  const base = isRtl(line.inlines.map((i) => i.text).join('')) ? 'R' : 'L';
  // A bracket or comma takes the direction of the words around it.
  const resolved = kinds.map((k, i) => {
    if (k) return k;
    const before = kinds.slice(0, i).reverse().find(Boolean) ?? base;
    const after = kinds.slice(i + 1).find(Boolean) ?? base;
    return before === after ? before : base;
  });
  const groups: Array<{ kind: string; items: Inline[] }> = [];
  line.inlines.forEach((inline, i) => {
    if (resolved[i] === 'R' && !kinds[i]) inline.text = [...inline.text].reverse().map((c) => MIRROR[c] ?? c).join('').trim();
    const last = groups[groups.length - 1];
    if (last?.kind === resolved[i]) last!.items.push(inline);
    else groups.push({ kind: resolved[i]!, items: [inline] });
  });
  // In a right-to-left line, the bracket or comma at the edge of an English name belongs to the line, not to the name.
  if (base === 'R') {
    const flip = (t: string): string => [...t].reverse().map((c) => MIRROR[c] ?? c).join('');
    for (const { kind, items } of groups) {
      if (kind !== 'L') continue;
      const first = items[0]!;
      const final = items[items.length - 1]!;
      const lead = /^[^\p{L}\p{N}\s]+/u.exec(first.text)?.[0] ?? '';
      if (lead) first.text = first.text.slice(lead.length);
      const tail = /([^\p{L}\p{N}\s]+)\s*$/u.exec(final.text)?.[1] ?? '';
      if (tail) final.text = final.text.trimEnd().slice(0, -tail.length);
      // Each sign is drawn at the other end of the group, in the place its own width leaves free.
      if (items.length === 1) { first.text = `${flip(tail)}${first.text.trimEnd()}${flip(lead)}`; continue; }
      if (tail) { first.text = `${flip(tail)}${first.text}`; move(final, first, tail); }
      if (lead) { final.text = `${final.text.trimEnd()}${flip(lead)}`; move(first, final, lead); }
    }
  }
  const total = line.getWidth();
  let at = 0;
  const cut = (i: Inline): number => i.trailingCut ?? 0;
  // Positions are counted from the side the line starts on.
  const place = (inline: Inline, reversed: boolean): void => {
    const shown = inline.width - cut(inline);
    inline.x = reversed ? total - at - shown : at;
    at += inline.width;
  };
  for (const group of groups) {
    const against = group.kind !== base;
    if (!against) { group.items.forEach((i) => place(i, base === 'R')); continue; }
    // Words that run against the line keep their own order inside the space they take.
    const start = at;
    const width = group.items.reduce((sum, i) => sum + i.width, 0);
    const tail = cut(group.items[group.items.length - 1]!);
    let inner = 0;
    for (const i of group.items) {
      const shown = i.width - cut(i);
      inline(i, inner, shown);
      inner += i.width;
    }
    at = start + width;
    function inline(i: Inline, offset: number, shown: number): void {
      i.x = base === 'R' ? total - start - (width - tail) + offset : start + (width - tail) - offset - shown;
    }
  }
}

/** Makes the PDF: pdfmake for the server, with these fonts and with right-to-left lines. */
export async function renderPdf(definition: any, language?: CjkLanguage): Promise<Buffer> {
  const pdfmake = require('pdfmake');
  const Renderer = require('pdfmake/js/Renderer.js').default;
  if (!Renderer.prototype.nowaikitLines) {
    const renderLine = Renderer.prototype.renderLine;
    Renderer.prototype.renderLine = function (line: Line, x: number, y: number) { orderLine(line); return renderLine.call(this, line, x, y); };
    Renderer.prototype.nowaikitLines = true;
  }
  pdfmake.setFonts(reportFonts());
  // A report never loads anything from the web, and only the standard font from the disk.
  pdfmake.setUrlAccessPolicy(() => false);
  pdfmake.setLocalAccessPolicy((path: string) => path.startsWith(BASE_DIR));
  const footer = definition.footer as (page: number, pages: number) => unknown;
  const ready = { ...definition, content: applyFonts(definition.content, language), footer: (page: number, pages: number) => applyFonts(footer(page, pages), language) };
  openFonts(pdfmake, usedFonts([ready.content, ready.footer(1, 1)]));
  return Buffer.from(await pdfmake.createPdf(ready).getBuffer());
}
