#!/usr/bin/env node
// Bump the release version everywhere it is pinned, in one go.
//   node scripts/bump-version.mjs 5.3.0           apply
//   node scripts/bump-version.mjs 5.3.0 --dry-run show what would change, write nothing
// Covers package.json and package-lock.json (root entries only), server.json, the Gemini CLI
// extension, every plugin manifest and MCP config under plugins/ and clients/, and the marketplace
// files. Only `"version": "<old>"`, `version: <old>` and `nowaikit@<old>` are replaced, so unrelated
// dependency versions are never touched. tests/plugin-bundle.test.ts and plugin-clients.test.ts
// fail if any pin is missed.
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const [next, flag] = process.argv.slice(2);
const dry = flag === '--dry-run';
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(next || '')) {
  console.error('Usage: node scripts/bump-version.mjs <x.y.z> [--dry-run]');
  process.exit(1);
}
const pkgPath = join(root, 'package.json');
const old = JSON.parse(readFileSync(pkgPath, 'utf8')).version;
if (old === next) { console.log(`Already at ${next}.`); process.exit(0); }

const esc = old.replace(/\./g, '\\.');
const patterns = [
  [new RegExp(`("version"\\s*:\\s*")${esc}(")`, 'g'), `$1${next}$2`],
  [new RegExp(`(^\\s*version:\\s*)${esc}(\\s*$)`, 'gm'), `$1${next}$2`],
  [new RegExp(`(nowaikit@)${esc}\\b`, 'g'), `$1${next}`],
];

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'skills' || name === '.git') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(json|ya?ml)$/.test(name)) out.push(p);
  }
  return out;
}

const files = [
  pkgPath, join(root, 'desktop', 'package.json'), join(root, 'server.json'), join(root, 'gemini-extension.json'),
  ...walk(join(root, 'plugins')), ...walk(join(root, 'clients')),
  ...walk(join(root, '.claude-plugin')), ...walk(join(root, '.cursor-plugin')), ...walk(join(root, '.agents')),
].filter(existsSync);

let changed = 0;
for (const f of files) {
  const src = readFileSync(f, 'utf8');
  let out = src;
  for (const [re, rep] of patterns) out = out.replace(re, rep);
  if (out !== src) {
    changed++;
    console.log(`${dry ? 'would update' : 'updated'} ${relative(root, f)}`);
    if (!dry) writeFileSync(f, out);
  }
}

// package-lock.json: only the two root entries (top level and packages[""]).
const lockPath = join(root, 'package-lock.json');
if (existsSync(lockPath)) {
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
  let touched = false;
  if (lock.version === old) { lock.version = next; touched = true; }
  if (lock.packages?.['']?.version === old) { lock.packages[''].version = next; touched = true; }
  if (touched) {
    changed++;
    console.log(`${dry ? 'would update' : 'updated'} package-lock.json`);
    if (!dry) writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n');
  }
}
console.log(`${old} -> ${next}: ${changed} file(s) ${dry ? 'would change' : 'changed'}.`);
