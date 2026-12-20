import { describe, it, expect, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildCatalog, defaultSkillsDir, parseFrontmatter, skillsEnabled } from '../../src/skills/serve.js';

const dirs: string[] = [];
function skillDir(files: Record<string, string>): string {
  const d = mkdtempSync(join(tmpdir(), 'nk-skills-'));
  dirs.push(d);
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(join(d, p, '..'), { recursive: true });
    writeFileSync(join(d, p), body);
  }
  return d;
}
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); delete process.env.NOWAIKIT_MCP_SKILLS; });

describe('skill frontmatter', () => {
  it('reads flat key: value frontmatter and quoted values', () => {
    expect(parseFrontmatter('---\nname: a-b\ndescription: Does things, well.\nversion: "1.0"\n---\n# x')).toEqual({ name: 'a-b', description: 'Does things, well.', version: '1.0' });
  });
  it('refuses what YAML would read differently', () => {
    expect(parseFrontmatter('no frontmatter')).toBeNull();
    expect(parseFrontmatter('---\nname: a\ndescription: x: y\n---\n')).toBeNull();
    expect(parseFrontmatter('---\nname: a\nenabled: yes\n---\n')).toBeNull();
    expect(parseFrontmatter('---\nname: a\ntags:\n  - x\n---\n')).toBeNull();
    expect(parseFrontmatter('---\nname: &anchor a\n---\n')).toBeNull();
  });
});

describe('skill catalog', () => {
  it('builds entries with sha256 digests and sizes for every file, SKILL.md first', () => {
    const md = '---\nname: my-skill\ndescription: A test skill.\n---\nRead references/a.md\n';
    const d = skillDir({ 'my-skill/SKILL.md': md, 'my-skill/references/a.md': 'A\n', 'my-skill/.DS_Store': 'x' });
    const c = buildCatalog(d);
    expect(c.skipped).toEqual([]);
    expect(c.entries).toHaveLength(1);
    const e = c.entries[0]!;
    expect(e.uri).toBe('skill://my-skill/SKILL.md');
    expect(e.frontmatter).toEqual({ name: 'my-skill', description: 'A test skill.' });
    expect(e.resources.map((r) => r.uri)).toEqual(['skill://my-skill/SKILL.md', 'skill://my-skill/references/a.md']);
    expect(e.resources[0]).toEqual({ uri: e.uri, size: Buffer.byteLength(md), digest: `sha256:${createHash('sha256').update(md).digest('hex')}` });
    expect(c.files.get('skill://my-skill/references/a.md')?.mimeType).toBe('text/markdown');
  });
  it('skips skills that break the naming rules instead of serving them', () => {
    const d = skillDir({
      'anthropic-skills/SKILL.md': '---\nname: anthropic-skills\ndescription: reserved\n---\n',
      'Bad_Name/SKILL.md': '---\nname: Bad_Name\ndescription: bad\n---\n',
      'mismatch/SKILL.md': '---\nname: other\ndescription: x\n---\n',
      'nodesc/SKILL.md': '---\nname: nodesc\n---\n',
      'good/SKILL.md': '---\nname: good\ndescription: fine\n---\n',
      'notaskill/README.md': 'x',
    });
    const c = buildCatalog(d);
    expect(c.entries.map((e) => e.frontmatter.name)).toEqual(['good']);
    expect(c.skipped).toHaveLength(4);
  });
  it('serves the bundled skills folder, and is on unless turned off', () => {
    const c = buildCatalog(defaultSkillsDir());
    expect(c.entries.length).toBe(13);
    expect(c.skipped).toEqual([]);
    expect(skillsEnabled()).toBe(true);
    process.env.NOWAIKIT_MCP_SKILLS = 'false';
    expect(skillsEnabled()).toBe(false);
  });
  it('handles a missing folder', () => {
    expect(buildCatalog(join(tmpdir(), 'nk-no-such-skills')).entries).toEqual([]);
    expect(buildCatalog(null).entries).toEqual([]);
  });
});
