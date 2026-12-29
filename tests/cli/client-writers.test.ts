import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fake = vi.hoisted(() => ({ home: '' }));
vi.mock('os', async (orig) => ({ ...(await orig<typeof import('os')>()), homedir: () => fake.home }));

import { detectClients } from '../../src/cli/detect-clients.js';
import { writeClientConfig } from '../../src/cli/writers/index.js';
import { clientChecks, inspectClientConfig } from '../../src/cli/doctor.js';
import { parseFrontmatterYaml } from '../../src/csp/yaml.js';
import type { InstanceConfig } from '../../src/cli/config-store.js';

const instance: InstanceConfig = {
  name: 'dev', instanceUrl: 'https://acme.service-now.com', authMethod: 'basic', username: 'svc', password: 'p"a: #s\\s', addedAt: '',
};
const client = (id: string) => detectClients().find((c) => c.id === id)!;
const saved = { xdg: process.env.XDG_CONFIG_HOME, appdata: process.env.APPDATA };

beforeEach(() => { fake.home = mkdtempSync(join(tmpdir(), 'nwk-home-')); delete process.env.XDG_CONFIG_HOME; process.env.APPDATA = join(fake.home, 'AppData', 'Roaming'); });
afterEach(() => { if (saved.xdg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = saved.xdg; if (saved.appdata === undefined) delete process.env.APPDATA; else process.env.APPDATA = saved.appdata; });

describe('Continue', () => {
  it('gets its own YAML block, not the retired config.json', () => {
    mkdirSync(join(fake.home, '.continue'));
    expect(client('continue').detected).toBe(true);
    expect(writeClientConfig(client('continue'), instance).success).toBe(true);
    expect(existsSync(join(fake.home, '.continue', 'config.json'))).toBe(false);
    const file = join(fake.home, '.continue', 'mcpServers', 'nowaikit.yaml');
    const raw = readFileSync(file, 'utf8');
    const doc = parseFrontmatterYaml(raw) as any;
    expect(doc).toMatchObject({ name: 'NowAIKit', schema: 'v1' });
    expect(doc.mcpServers[0]).toMatchObject({ name: 'NowAIKit', type: 'stdio', command: 'node' });
    expect(doc.mcpServers[0].env).toMatchObject({ SERVICENOW_INSTANCE_URL: 'https://acme.service-now.com', SERVICENOW_BASIC_PASSWORD: 'p"a: #s\\s' });
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o077).toBe(0);
  });

  it('doctor reads the block back', () => {
    writeClientConfig(client('continue'), instance);
    const r = inspectClientConfig(readFileSync(client('continue').configPath, 'utf8'), 'yaml');
    expect(r).toMatchObject({ found: true, fullToolList: false });
    expect(r.launch).toMatch(/^node .*server\.js$/);
    const shipped = inspectClientConfig(readFileSync(join(__dirname, '..', '..', 'clients', 'continue', 'nowaikit.yaml'), 'utf8'), 'yaml');
    expect(shipped).toMatchObject({ found: true, fullToolList: false });
    expect(shipped.launch).toMatch(/^npx -y nowaikit@/);
  });
});

describe('Claude Code', () => {
  it('doctor finds the entry setup added', () => {
    writeFileSync(join(fake.home, '.claude.json'), JSON.stringify({ mcpServers: { nowaikit: { command: 'node', args: [__filename.replace(/client-writers.*$/, 'missing.js')] } } }));
    const found = clientChecks().find((c) => c.id === 'client:claude-code');
    expect(found).toMatchObject({ status: 'fail', fix: expect.stringContaining('nowaikit setup') });
    writeFileSync(join(fake.home, '.claude.json'), JSON.stringify({ mcpServers: { nowaikit: { command: 'npx', args: ['-y', 'nowaikit'] } } }));
    expect(clientChecks().find((c) => c.id === 'client:claude-code')).toMatchObject({ status: 'ok', detail: 'configured (npx -y nowaikit)' });
  });

  it('a broken file is to be corrected by hand, and comments are fine in the VS Code one', () => {
    writeFileSync(join(fake.home, '.claude.json'), '{ "mcpServers": { ');
    expect(clientChecks().find((c) => c.id === 'client:claude-code')!.fix).toContain('Correct ');
    expect(inspectClientConfig('{ // mine\n "servers": { "nowaikit": { "command": "npx", "args": ["nowaikit"] }, } }', 'servers').found).toBe(true);
  });
});

describe('Codex and ChatGPT desktop', () => {
  const file = () => join(fake.home, '.codex', 'config.toml');
  const write = (text: string) => { mkdirSync(join(fake.home, '.codex'), { recursive: true }); writeFileSync(file(), text); };
  const run = () => writeClientConfig(client('codex'), instance);

  it('writes a new config.toml that doctor reads back', () => {
    expect(run().success).toBe(true);
    const raw = readFileSync(file(), 'utf8');
    expect(raw).toContain('[mcp_servers.nowaikit]\ncommand = "node"');
    expect(raw).toContain('SERVICENOW_BASIC_PASSWORD = "p\\"a: #s\\\\s"');
    expect(raw).toContain('MCP_TOOL_DISCOVERY = "lean"');
    if (process.platform !== 'win32') expect(statSync(file()).mode & 0o077).toBe(0);
    const r = inspectClientConfig(raw, 'mcp_servers');
    expect(r).toMatchObject({ found: true, fullToolList: false });
    expect(r.launch).toMatch(/^node .*server\.js$/);
  });

  it('keeps everything else in the file, comments and tool approvals included, however often it runs', () => {
    const mine = '# my settings\nmodel = "gpt-6.2-sol"\n\n[mcp_servers.docs]\nurl = "https://example.com/mcp" # keep\n';
    const approvals = '[mcp_servers.nowaikit.tools.create_incident]\napproval_mode = "prompt"\n';
    write(`${mine}\n[mcp_servers."nowaikit"]\ncommand = "npx"\nargs = [\n  "-y",\n  "nowaikit",\n]\n[mcp_servers.nowaikit.env]\nOLD = "1"\n\n${approvals}\n[projects."/a [b]"]\ntrust_level = "trusted"\n`);
    run(); const once = readFileSync(file(), 'utf8'); run(); const twice = readFileSync(file(), 'utf8');
    expect(twice).toBe(once);
    expect(once.startsWith(mine)).toBe(true);
    expect(once).toContain(approvals);
    expect(once).toContain('[projects."/a [b]"]\ntrust_level = "trusted"');
    expect(once).not.toMatch(/OLD|npx/);
    expect(once.match(/^\[mcp_servers\.nowaikit\]$/gm)).toHaveLength(1);
  });

  it('keeps Windows line endings', () => {
    write('model = "x"\r\n');
    run();
    expect(readFileSync(file(), 'utf8').replace(/\r\n/g, '')).not.toContain('\n');
  });

  it.each(['mcp_servers = { nowaikit = { command = "npx" } }\n', 'mcp_servers.nowaikit.command = "npx"\n', '[mcp_servers]\nnowaikit = { command = "npx" }\n'])('leaves a file alone when the entry is written another way: %s', (text) => {
    write(text);
    expect(run()).toMatchObject({ success: false });
    expect(readFileSync(file(), 'utf8')).toBe(text);
  });

  it('follows CODEX_HOME', () => {
    process.env.CODEX_HOME = join(fake.home, 'elsewhere');
    try { run(); expect(existsSync(join(fake.home, 'elsewhere', 'config.toml'))).toBe(true); } finally { delete process.env.CODEX_HOME; }
  });

  it('doctor reads what `codex mcp add` writes, and says when it lists every tool', () => {
    expect(inspectClientConfig('[mcp_servers.nowaikit]\ncommand = "npx"\nargs = ["-y", "nowaikit"]\nenv = { MCP_TOOL_DISCOVERY = "lean" }\n', 'mcp_servers')).toMatchObject({ found: true, launch: 'npx -y nowaikit', fullToolList: false });
    expect(inspectClientConfig('[mcp_servers.nowaikit]\ncommand = "npx"\nargs = ["-y", "nowaikit"]\n', 'mcp_servers')).toMatchObject({ found: true, fullToolList: true });
    expect(inspectClientConfig('[mcp_servers.nowaikit]\nurl = "https://mcp.nowaikit.com/mcp"\n', 'mcp_servers')).toMatchObject({ launch: 'https://mcp.nowaikit.com/mcp' });
    expect(inspectClientConfig('[mcp_servers.other]\ncommand = "x"\n', 'mcp_servers').found).toBe(false);
  });
});

describe('Windsurf', () => {
  it('writes the current file, and the older one only where that version is in use', () => {
    const current = join(fake.home, ...(process.platform === 'win32' ? ['AppData', 'Roaming'] : ['.config']), 'devin', 'mcp_config.json');
    const older = join(fake.home, '.codeium', 'windsurf', 'mcp_config.json');
    writeClientConfig(client('windsurf'), instance);
    expect(JSON.parse(readFileSync(current, 'utf8')).mcpServers.nowaikit.command).toBe('node');
    expect(existsSync(older)).toBe(false);
    mkdirSync(join(fake.home, '.codeium', 'windsurf'), { recursive: true });
    expect(writeClientConfig(client('windsurf'), instance).message).toContain(older);
    expect(JSON.parse(readFileSync(older, 'utf8')).mcpServers.nowaikit.command).toBe('node');
  });

  it.skipIf(process.platform === 'win32')('follows XDG_CONFIG_HOME', () => {
    process.env.XDG_CONFIG_HOME = join(fake.home, 'xdg');
    expect(client('windsurf').configPath).toBe(join(fake.home, 'xdg', 'devin', 'mcp_config.json'));
  });
});

describe('doctor', () => {
  it('does not read a .env file as a client config', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nwk-env-'));
    writeFileSync(join(dir, '.env'), 'SERVICENOW_INSTANCE_URL=https://acme.service-now.com\n# nowaikit\n');
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(dir);
    try {
      expect(clientChecks().map((c) => c.id)).toEqual(['clients']);
    } finally {
      cwd.mockRestore();
    }
  });
});
