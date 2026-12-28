import { readFileSync, readdirSync } from 'node:fs';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { runShortcuts } from '../../src/cli/shortcuts.js';
import { skillGroups } from '../../src/cli/skill-list.js';
import { getCapabilityMeta } from '../../src/prompts/index.js';

afterEach(() => vi.restoreAllMocks());

describe('nowaikit shortcuts', () => {
  it('lists every skill in the catalog', () => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((s = '') => { lines.push(String(s)); });
    runShortcuts();
    const out = lines.join('\n');
    const all = getCapabilityMeta();
    expect(all.length).toBeGreaterThanOrEqual(40);
    for (const c of all) expect(out, c.name).toContain(c.name);
    expect(skillGroups().flatMap((g) => g.names)).toHaveLength(all.length);
  });
  it('lists every terminal command', () => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((s = '') => { lines.push(String(s)); });
    runShortcuts();
    const out = lines.join('\n');
    const src = readdirSync('src/cli').filter((f) => f.endsWith('.ts')).map((f) => readFileSync(`src/cli/${f}`, 'utf8')).join('\n');
    const commands = [...src.matchAll(/\bprogram\s*\.command\('([a-z]+)/g)].map((m) => m[1]);
    expect(commands.length).toBeGreaterThan(12);
    for (const c of commands) expect(out, c).toContain(`nowaikit ${c === 'capabilities' ? 'caps' : c}`);
  });
});
