import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'fs';
import { join } from 'path';
import { directorySafe, findRefused } from '../scripts/lib/directory-safe.mjs';

const dir = join(__dirname, '..', 'plugins', 'nowaikit-skills', 'skills');
const capDir = join(__dirname, '..', 'src', 'prompts', 'capabilities');

describe('skills-only plugin (Claude directory)', () => {
  const skills = readdirSync(dir).filter((d) => existsSync(join(dir, d, 'SKILL.md')));

  it('carries every Apex capability plus the curated extras (run scripts/sync-plugin-skills.sh after a build)', () => {
    const caps = readdirSync(capDir).filter((f) => f.endsWith('.ts')).map((f) => `nowaikit-${f.replace(/\.ts$/, '')}`);
    for (const c of caps) expect(skills, c).toContain(c);
    for (const extra of ['servicenow-flow-debugger', 'servicenow-update-set-review']) expect(skills).toContain(extra);
  });

  it('gives each skill frontmatter whose name matches its folder, and no em or en dashes', () => {
    for (const s of skills) {
      const t = readFileSync(join(dir, s, 'SKILL.md'), 'utf8');
      expect(t.startsWith('---\n'), s).toBe(true);
      expect(t, s).toMatch(new RegExp(`^name: ${s}$`, 'm'));
      expect(/[–—]/.test(t), `${s} has a dash`).toBe(false);
    }
  });

  // The Claude plugin directory refuses files with commands or web addresses. Every skill file is checked
  // against the full rule set, and the README (which must link to the site) against the wording rules.
  it('keeps every skill file free of install wording, commands, variables, code spans, character codes and web addresses', () => {
    expect(skills).toHaveLength(42);
    for (const s of skills) {
      const hits = findRefused(readFileSync(join(dir, s, 'SKILL.md'), 'utf8'));
      expect(hits.map((h) => `${s}:${h.line} [${h.rule}] ${h.text}`)).toEqual([]);
    }
  });

  it('keeps the README free of commands and install wording', () => {
    const hits = findRefused(readFileSync(join(dir, '..', 'README.md'), 'utf8')).filter((h) => h.rule !== 'web address');
    expect(hits).toEqual([]);
  });

  it.each([
    ['Run `npm i -g x`', 'package manager or shell command'],
    ['Installed (1)', 'install wording'],
    ['Use $scope.data', 'variable'],
    ['Needs WRITE_ENABLED=true', 'variable'],
    ['call ${gs.getMessage}', 'template expression'],
    ['the {price_list} list', 'template expression'],
    ['call `query_records`', 'code span'],
    ['a &#36; sign', 'character code'],
    ['see https://nowaikit.com/docs', 'web address'],
    ['use --run-scan', 'command-line option'],
  ])('the check refuses %j', (text, rule) => {
    expect(findRefused(text).map((h) => h.rule)).toContain(rule);
  });

  it('rewording keeps the meaning: tool names, inputs and samples survive', () => {
    const cpq = readFileSync(join(dir, 'nowaikit-cpq-price-book-change', 'SKILL.md'), 'utf8');
    for (const t of ['cpq_pricing_model', 'cpq_preview_price_change', 'cpq_apply_price_change', '[price_list]', 'rollback list']) expect(cpq).toContain(t);
    expect(directorySafe('Use `get_flow` on {scope}:\n```js\nvar a = 1;\n```')).toBe('Use get_flow on [scope]:\n    var a = 1;');
  });
});
