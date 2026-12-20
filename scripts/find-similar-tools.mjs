#!/usr/bin/env node
// Find tools whose descriptions are too alike for a model to tell apart.
//   node scripts/find-similar-tools.mjs [threshold=0.5] [limit=40]
// Reads dist/tools-manifest.json (run `npm run build` first). Similarity is the Jaccard overlap of
// description word sets (stop words removed). Pairs at or above the threshold are printed, worst
// first, so descriptions can be rewritten to say when to use each tool instead of its sibling.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const threshold = Number(process.argv[2] || 0.5);
const limit = Number(process.argv[3] || 40);
const tools = JSON.parse(readFileSync(join(root, 'dist', 'tools-manifest.json'), 'utf8'));
const STOP = new Set('a an the and or of to for in on with by from is are be this that it its as at use when you your which what how any all one only get list'.split(' '));
const words = (s) => new Set(String(s || '').toLowerCase().replace(/[^a-z0-9_ ]+/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)));
const sets = tools.map((t) => ({ name: t.name, w: words(t.description), d: t.description || '' }));
const pairs = [];
for (let i = 0; i < sets.length; i++) {
  for (let j = i + 1; j < sets.length; j++) {
    const a = sets[i].w, b = sets[j].w;
    if (!a.size || !b.size) continue;
    let inter = 0;
    for (const x of a) if (b.has(x)) inter++;
    const sim = inter / (a.size + b.size - inter);
    if (sim >= threshold) pairs.push([sim, sets[i].name, sets[j].name]);
  }
}
pairs.sort((x, y) => y[0] - x[0]);
const short = sets.filter((s) => s.d.length < 60).map((s) => s.name);
console.log(`${pairs.length} pairs at or above ${threshold}. ${short.length} descriptions under 60 characters.`);
for (const [s, a, b] of pairs.slice(0, limit)) console.log(`${s.toFixed(2)}  ${a}  <->  ${b}`);
if (process.argv.includes('--short')) console.log('\nShort:', short.join(', '));
