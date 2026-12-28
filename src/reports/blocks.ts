/** What every report format needs from the markdown: paragraphs, lists and the lines to leave out. */
import type { ReportData, ReportSection, ReportTable } from './types.js';
import { plainMarks } from './brand.js';

export type ProseBlock = { type: 'p'; text: string } | { type: 'ul' | 'ol'; items: string[] };

/** Shown where a finding states no impact or recommendation. */
export const NOT_STATED = 'Not stated';

/** Markdown prose as paragraphs, bullet lists and numbered lists. Code fences, rules and minor headings are layout. */
export function markdownBlocks(markdown: string): ProseBlock[] {
  const out: ProseBlock[] = [];
  let para: string[] = [];
  let list: { type: 'ul' | 'ol'; items: string[] } | null = null;
  const flush = () => {
    if (para.length) out.push({ type: 'p', text: para.join(' ') });
    if (list) out.push(list);
    para = [];
    list = null;
  };
  let inFence = false;
  for (const raw of (markdown || '').split('\n')) {
    const line = raw.trim();
    if (line.startsWith('```')) { inFence = !inFence; continue; }
    if (inFence || /^[=-]{3,}$/.test(line) || /^#{4,}/.test(line)) continue;
    if (!line) { flush(); continue; }
    const item = /^(?:[-*]|(\d+)[.)])\s+(.*)$/.exec(line);
    if (item) {
      const type = item[1] ? 'ol' : 'ul';
      if (para.length || (list && list.type !== type)) flush();
      list ??= { type, items: [] };
      list.items.push(item[2]!);
    } else if (list && /^\s{2,}\S/.test(raw)) {
      list.items[list.items.length - 1] += ` ${line}`;
    } else {
      if (list) flush();
      para.push(line);
    }
  }
  flush();
  return out;
}

/** The sections with something to show, each with its prose. The executive summary has its own page. */
export function reportSections(data: ReportData): Array<{ section: ReportSection; prose: ProseBlock[] }> {
  return data.sections
    .filter((s) => !(/^executive summary/i.test(s.title) && data.executiveSummary))
    .map((section) => ({ section, prose: markdownBlocks(section.content) }))
    .filter(({ section, prose }) => section.findings.length > 0 || section.tables.length > 0 || prose.length > 0);
}

/**
 * The share of the table width each column gets (they add up to 1). First every column gets room for its longest
 * word, so headings and numbers do not break, then what is left goes to the columns with the longest text.
 * `lineLength` is roughly how many characters fit across the whole table.
 */
export function columnShares(table: ReportTable, lineLength: number): number[] {
  const PADDING = 3;
  const columns = table.headers.map((header, i) => {
    const texts = [header, ...table.rows.map((row) => row[i] ?? '')].map((t) => plainMarks(t.replace(/\*\*/g, '')));
    const word = Math.max(1, ...texts.flatMap((t) => t.split(/\s+/).map((w) => w.length)));
    return { least: Math.min(16, word) + PADDING, most: Math.min(48, Math.max(word, ...texts.map((t) => t.length))) + PADDING };
  });
  const sum = (pick: (c: { least: number; most: number }) => number) => columns.reduce((n, c) => n + pick(c), 0);
  const left = Math.max(0, lineLength - sum((c) => c.least));
  const wanted = sum((c) => c.most - c.least) || 1;
  const widths = columns.map((c) => c.least + Math.min(1, left / wanted) * (c.most - c.least));
  const total = widths.reduce((a, b) => a + b, 0);
  return widths.map((w) => w / total);
}

/** "3 findings", "1 finding". */
export const findingCount = (n: number): string => `${n} ${n === 1 ? 'finding' : 'findings'}`;
