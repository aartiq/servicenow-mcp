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

beforeEach(() => { fake.home = mkdtempSync(join(tmpdir(), 'nwk-home-')); delete process.env.XDG_CONFIG_HOME; });
afterEach(() => { if (saved.xdg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = saved.xdg; });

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

describe('ChatGPT', () => {
  it('prints the steps without the password', () => {
    const { message } = writeClientConfig(client('chatgpt'), { ...instance, password: 'hunter2-long' });
    expect(message).toContain('SERVICENOW_BASIC_USERNAME = svc');
    expect(message).toContain('SERVICENOW_BASIC_PASSWORD = (the one you entered above)');
    expect(message).not.toContain('hunter2-long');
  });
});

describe('Windsurf', () => {
  it('writes the current file, and the older one only where that version is in use', () => {
    const current = join(fake.home, '.config', 'devin', 'mcp_config.json');
    const older = join(fake.home, '.codeium', 'windsurf', 'mcp_config.json');
    writeClientConfig(client('windsurf'), instance);
    expect(JSON.parse(readFileSync(current, 'utf8')).mcpServers.nowaikit.command).toBe('node');
    expect(existsSync(older)).toBe(false);
    mkdirSync(join(fake.home, '.codeium', 'windsurf'), { recursive: true });
    expect(writeClientConfig(client('windsurf'), instance).message).toContain(older);
    expect(JSON.parse(readFileSync(older, 'utf8')).mcpServers.nowaikit.command).toBe('node');
  });

  it('follows XDG_CONFIG_HOME', () => {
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
