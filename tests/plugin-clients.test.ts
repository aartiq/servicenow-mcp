import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync, statSync } from 'fs';
import { join } from 'path';

// Packages for other AI tools (Cursor, Gemini CLI, Antigravity, Continue, Cline, Docker catalog).
// The Claude Code and Codex bundle is covered by plugin-bundle.test.ts.
const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const readJson = (p: string) => JSON.parse(read(p));
const pkg = readJson('package.json');
const pinned = `nowaikit@${pkg.version}`;

function listFiles(dir: string, base = dir): string[] {
  return readdirSync(dir).filter((n) => !n.startsWith('.')).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? listFiles(full, base) : [full.slice(base.length + 1)];
  });
}

const canonicalSkills = readdirSync(join(root, 'skills')).filter((n) => !n.startsWith('.'))
  .filter((d) => existsSync(join(root, 'skills', d, 'SKILL.md')))
  .sort();

describe('client plugin packages', () => {
  it('pins every package to the package version', () => {
    const gemini = readJson('gemini-extension.json');
    expect(gemini.version).toBe(pkg.version);
    expect(gemini.mcpServers.nowaikit.args).toContain(pinned);

    expect(readJson('plugins/nowaikit/.cursor-plugin/plugin.json').version).toBe(pkg.version);

    const agy = readJson('clients/antigravity/nowaikit/plugin.json');
    expect(agy.version).toBe(pkg.version);
    const agyMcp = readJson('clients/antigravity/nowaikit/mcp_config.json');
    const agyServer = Object.values(agyMcp.mcpServers)[0] as { args: string[] };
    expect(agyServer.args).toContain(pinned);

    const cont = read('clients/continue/nowaikit.yaml');
    expect(cont).toMatch(new RegExp(`^version: ${pkg.version.replace(/\./g, '\\.')}$`, 'm'));
    expect(cont).toContain(`"${pinned}"`);
  });

  it('starts the server in lean mode and carries no credentials', () => {
    const gemini = readJson('gemini-extension.json').mcpServers.nowaikit;
    const agy = Object.values(readJson('clients/antigravity/nowaikit/mcp_config.json').mcpServers)[0];
    for (const server of [gemini, agy]) {
      expect((server as { env: unknown }).env).toEqual({ MCP_TOOL_DISCOVERY: 'lean' });
      expect(JSON.stringify(server)).not.toMatch(/password|secret|token|SERVICENOW_/i);
    }
    const cont = read('clients/continue/nowaikit.yaml');
    expect(cont).toContain('MCP_TOOL_DISCOVERY: lean');
    expect(cont).not.toMatch(/password|secret|token/i);
    expect(read('llms-install.md')).toContain('"MCP_TOOL_DISCOVERY": "lean"');
  });

  it('keeps the Antigravity skills in step with skills/ (run scripts/sync-plugin-skills.sh)', () => {
    const agyDir = join(root, 'clients', 'antigravity', 'nowaikit', 'skills');
    for (const skill of canonicalSkills) {
      for (const file of listFiles(join(root, 'skills', skill))) {
        if (file.endsWith('.DS_Store')) continue;
        expect(readFileSync(join(agyDir, skill, file), 'utf8'), `${skill}/${file}`).toBe(read(join('skills', skill, file)));
      }
    }
    // Each skill's frontmatter name must match its folder (Antigravity publishing rule).
    for (const skill of readdirSync(agyDir).filter((n) => !n.startsWith('.'))) {
      const name = readFileSync(join(agyDir, skill, 'SKILL.md'), 'utf8').match(/^name:\s*"?([^"\n]+)"?$/m)?.[1];
      expect(name, skill).toBe(skill);
    }
  });

  it('uses brand-first names and relative paths in the Cursor and Gemini manifests', () => {
    const cursor = readJson('plugins/nowaikit/.cursor-plugin/plugin.json');
    expect(cursor.name).toBe('nowaikit');
    expect(cursor.description.startsWith('NowAIKit')).toBe(true);
    expect(existsSync(join(root, 'plugins', 'nowaikit', cursor.logo))).toBe(true);
    const market = readJson('.cursor-plugin/marketplace.json');
    expect(market.plugins[0]).toMatchObject({ name: 'nowaikit', source: 'plugins/nowaikit' });
    const gemini = readJson('gemini-extension.json');
    expect(gemini.name).toBe('nowaikit');
    expect(gemini.description.startsWith('NowAIKit')).toBe(true);
    expect(existsSync(join(root, gemini.contextFileName))).toBe(true);
    expect(readJson('clients/antigravity/nowaikit/plugin.json').displayName).toBe('NowAIKit');
  });
});
