import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'fs';
import { join } from 'path';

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

  // The Claude plugin directory refuses install steps, package manager names, command-line options, template or
  // shell variables, settings-file names and character codes in any plugin file (directory policy check).
  it('keeps every plugin file free of text the directory policy check refuses', () => {
    const root = join(__dirname, '..', 'plugins', 'nowaikit-skills');
    const files = ['README.md', ...skills.map((s) => join('skills', s, 'SKILL.md'))];
    const refused = /\b(npm|npx|bunx?|pnpm|yarn|pip3?|brew|curl|wget)\b|\binstall(ed|ing|s|ation)?\b|\$[A-Z_]{2,}|\$\{|\.mcp\.json|CLAUDE\.md|AGENTS\.md|SessionStart|`--[a-z]|&#[0-9a-zA-Z]+;/;
    for (const f of files) {
      const t = readFileSync(join(root, f), 'utf8');
      const hit = t.split('\n').find((line) => refused.test(line));
      expect(hit, `${f}: ${hit}`).toBeUndefined();
    }
  });
});
