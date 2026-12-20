/**
 * VS Code: setup writes the current Copilot user config (~/.copilot/mcp-config.json, mcpServers) and
 * keeps the older profile mcp.json (servers) up to date for earlier VS Code versions.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { writeClientConfig } from '../../src/cli/writers/index.js';
import { copilotMcpConfigPath, type DetectedClient } from '../../src/cli/detect-clients.js';
import type { InstanceConfig } from '../../src/cli/config-store.js';

const instance: InstanceConfig = {
  name: 'dev', instanceUrl: 'https://dev-mock.service-now.com', authMethod: 'basic', username: 'admin', password: 'pw',
  writeEnabled: false, addedAt: '2026-12-20T00:00:00Z',
};
const vscode = (configPath: string) =>
  ({ id: 'vscode', name: 'VS Code', configPath, configKey: 'servers', writeMethod: 'json-servers', detected: true, requiresRestart: false } as DetectedClient);

let home: string;
const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, COPILOT_HOME: process.env.COPILOT_HOME };

beforeEach(() => {
  home = mkdtempSync(join(os.tmpdir(), 'nwk-vsc-'));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  delete process.env.COPILOT_HOME;
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(home, { recursive: true, force: true });
});

describe('VS Code writer', () => {
  it('uses ~/.copilot/mcp-config.json, or COPILOT_HOME when set', () => {
    expect(copilotMcpConfigPath()).toBe(join(home, '.copilot', 'mcp-config.json'));
    process.env.COPILOT_HOME = join(home, 'custom');
    expect(copilotMcpConfigPath()).toBe(join(home, 'custom', 'mcp-config.json'));
  });

  it('writes the Copilot file with mcpServers and the legacy profile file with servers, both in lean mode', () => {
    const legacy = join(home, 'Library', 'Application Support', 'Code', 'User', 'mcp.json');
    const r = writeClientConfig(vscode(legacy), instance);
    expect(r.success).toBe(true);
    const native = JSON.parse(readFileSync(join(home, '.copilot', 'mcp-config.json'), 'utf8'));
    const old = JSON.parse(readFileSync(legacy, 'utf8'));
    expect(native.mcpServers.nowaikit.type).toBe('stdio');
    expect(native.mcpServers.nowaikit.env.MCP_TOOL_DISCOVERY).toBe('lean');
    expect(old.servers.nowaikit.env.MCP_TOOL_DISCOVERY).toBe('lean');
    expect(native.servers).toBeUndefined();
  });

  it('keeps other servers already in the Copilot file', () => {
    const p = join(home, '.copilot', 'mcp-config.json');
    mkdirSync(join(home, '.copilot'), { recursive: true });
    writeFileSync(p, JSON.stringify({ mcpServers: { other: { command: 'x' } } }));
    writeClientConfig(vscode(join(home, 'legacy', 'mcp.json')), instance);
    const cfg = JSON.parse(readFileSync(p, 'utf8'));
    expect(cfg.mcpServers.other).toEqual({ command: 'x' });
    expect(cfg.mcpServers.nowaikit).toBeDefined();
  });
});
