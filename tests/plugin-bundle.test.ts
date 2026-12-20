import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync, statSync } from 'fs';
import { join } from 'path';

const root = process.cwd();
const pluginDir = join(root, 'plugins', 'nowaikit');
const readJson = (p: string) => JSON.parse(readFileSync(join(root, p), 'utf8'));

function listFiles(dir: string, base = dir): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? listFiles(full, base) : [full.slice(base.length + 1)];
  });
}

describe('plugin bundle', () => {
  const pkg = readJson('package.json');
  const claude = readJson('plugins/nowaikit/.claude-plugin/plugin.json');
  const portable = readJson('plugins/nowaikit/plugin.json');
  const claudeMcp = readJson('plugins/nowaikit/.mcp.json');
  const portableMcp = readJson('plugins/nowaikit/mcp.json');

  it('keeps every manifest on the package version', () => {
    expect(claude.version).toBe(pkg.version);
    expect(portable.version).toBe(pkg.version);
    expect(claudeMcp.mcpServers.nowaikit.args).toContain(`nowaikit@${pkg.version}`);
    expect(portableMcp.mcpServers.nowaikit.args).toContain(`nowaikit@${pkg.version}`);
  });

  it('starts the server in lean mode with no credentials', () => {
    for (const cfg of [claudeMcp, portableMcp]) {
      const server = cfg.mcpServers.nowaikit;
      expect(server.env).toEqual({ MCP_TOOL_DISCOVERY: 'lean' });
      expect(JSON.stringify(server)).not.toMatch(/password|secret|token|SERVICENOW_/i);
    }
  });

  it('carries an exact copy of skills/ (run scripts/sync-plugin-skills.sh after editing skills)', () => {
    const source = readdirSync(join(root, 'skills')).filter((d) => existsSync(join(root, 'skills', d, 'SKILL.md'))).sort();
    const bundled = readdirSync(join(pluginDir, 'skills')).sort();
    expect(bundled).toEqual(source);
    for (const skill of source) {
      for (const file of listFiles(join(root, 'skills', skill))) {
        if (file.endsWith('.DS_Store')) continue;
        const a = readFileSync(join(root, 'skills', skill, file), 'utf8');
        const b = readFileSync(join(pluginDir, 'skills', skill, file), 'utf8');
        expect(b, `${skill}/${file}`).toBe(a);
      }
    }
  });

  it('points both marketplaces at the bundle and uses brand-first names', () => {
    const cc = readJson('.claude-plugin/marketplace.json');
    const codex = readJson('.agents/plugins/marketplace.json');
    expect(cc.plugins[0]).toMatchObject({ name: 'nowaikit', source: './plugins/nowaikit' });
    expect(codex.plugins[0].source).toEqual({ source: 'local', path: './plugins/nowaikit' });
    expect(claude.name).toBe('nowaikit');
    expect(claude.description.startsWith('NowAIKit')).toBe(true);
    expect(portable.extensions['com.openai'].interface.displayName).toBe('NowAIKit');
  });

  it('ships the icon and license the listings need', () => {
    for (const f of ['icon.png', 'LICENSE', 'NOTICE', 'README.md']) expect(existsSync(join(pluginDir, f)), f).toBe(true);
    expect(listFiles(pluginDir).some((f) => /\.DS_Store$|Thumbs\.db$/.test(f))).toBe(false);
  });
});
