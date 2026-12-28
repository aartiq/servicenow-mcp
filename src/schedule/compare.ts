/** What changed between two runs of the same report, from their findings registers. */
export interface Finding { id: string; severity: string; category: string; title: string; record_url?: string }
export interface Register { unreadable?: boolean; date?: string; score?: number | null; findings: Finding[] }
export interface Changes { since: string; new: Finding[]; resolved: Finding[]; still_open: number; worse: Array<{ title: string; from: string; to: string }>; score?: { from: number; to: number } }

const words = (s: string) => new Set(s.toLowerCase().replace(/\d+/g, ' ').replace(/[^a-z_]+/g, ' ').split(' ').filter((w) => w.length > 2 && !/^(the|and|with|for|are|has|have|not|from|that|this|without)$/.test(w)));
const RANK = ['info', 'low', 'medium', 'high', 'critical'];
const rank = (s: string) => RANK.indexOf(s.toLowerCase());

/** How alike two findings are, 0 to 1. The text is written by a model, so the wording moves between runs. */
export function likeness(a: Finding, b: Finding): number {
  if (a.record_url && a.record_url === b.record_url && /[?&]sys_id=/.test(a.record_url)) return 1;
  const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (plain(a.title) && plain(a.title) === plain(b.title)) return 1;
  const x = words(a.title); const y = words(b.title);
  if (!x.size || !y.size) return a.title === b.title ? 1 : 0;
  const both = [...x].filter((w) => y.has(w)).length;
  // The report is asked to keep the ID of a finding that is still there. With a word in common, that is the same finding.
  if (a.id && a.id === b.id && both) return 0.95;
  return both / Math.min(x.size, y.size) * 0.7 + both / new Set([...x, ...y]).size * 0.3 + (a.category && a.category === b.category ? 0.05 : 0);
}

export function compareRegisters(before: Register, now: Register): Changes {
  const pairs = now.findings.flatMap((n, i) => before.findings.map((o, j) => ({ i, j, s: likeness(n, o) }))).filter((p) => p.s >= 0.6).sort((a, b) => b.s - a.s);
  const usedNow = new Map<number, number>(); const usedOld = new Set<number>();
  for (const p of pairs) if (!usedNow.has(p.i) && !usedOld.has(p.j)) { usedNow.set(p.i, p.j); usedOld.add(p.j); }
  const worse = [...usedNow].map(([i, j]) => ({ n: now.findings[i]!, o: before.findings[j]! })).filter(({ n, o }) => rank(n.severity) > rank(o.severity) && rank(o.severity) >= 0).map(({ n, o }) => ({ title: n.title, from: o.severity, to: n.severity }));
  return {
    since: before.date ?? '', new: now.findings.filter((_, i) => !usedNow.has(i)), resolved: before.findings.filter((_, j) => !usedOld.has(j)), still_open: usedNow.size, worse,
    ...(typeof before.score === 'number' && typeof now.score === 'number' ? { score: { from: before.score, to: now.score } } : {}),
  };
}

const list = (f: Finding[], max = 15) => [...f.slice(0, max).map((x) => `- ${x.title}${x.severity ? ` (${x.severity.toLowerCase()})` : ''}`), ...(f.length > max ? [`- and ${f.length - max} more`] : [])];

/** The section that goes at the top of a scheduled report. */
export function changesMarkdown(c: Changes | null, unreadable = false): string {
  if (unreadable) return '## What changed since last time\n\nThe findings in this report have no severity labels, so they could not be compared with the last run. A larger model usually fixes that. The next run is compared with the last report that could be read.\n';
  if (!c) return '## What changed since last time\n\nThis is the first run, so there is nothing to compare with yet. The next one starts with what is new and what was fixed.\n';
  const out = ['## What changed since last time', '', `Compared with the run of ${c.since || 'last time'}: ${c.new.length} new, ${c.resolved.length} no longer reported, ${c.still_open} still open.${c.score ? ` Score ${c.score.from} then, ${c.score.to} now.` : ''}`, ''];
  if (c.new.length) out.push('**New**', '', ...list(c.new), '');
  if (c.worse.length) out.push('**Got more serious**', '', ...c.worse.map((w) => `- ${w.title} (${w.from.toLowerCase()} to ${w.to.toLowerCase()})`), '');
  if (c.resolved.length) out.push('**No longer reported**', '', ...list(c.resolved), '');
  return out.join('\n');
}
