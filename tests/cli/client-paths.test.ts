import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'path';

const fake = vi.hoisted(() => ({ home: '' }));
vi.mock('os', async (orig) => { const os = await orig<typeof import('os')>(); return { ...os, homedir: () => fake.home || os.homedir() }; });

import { installableClients, installIntoClients, writeClientConfig } from '../../src/cli/writers/index.js';
import { clientChecks } from '../../src/cli/doctor.js';
import { detectClients } from '../../src/cli/detect-clients.js';

/**
 * Verifies the per-OS MCP config paths for each client without needing Windows/Linux hardware,
 * by mocking process.platform. (path.join uses the host separator, so we assert on segments.)
 */
const original = process.platform;
function setPlatform(p: NodeJS.Platform) { Object.defineProperty(process, 'platform', { value: p, configurable: true }); }
afterEach(() => setPlatform(original));

const pathOf = (id: string) => detectClients().find((c) => c.id === id)!.configPath;

describe('cross-platform MCP config paths', () => {
  it('macOS: VS Code global, Cline, Antigravity', () => {
    setPlatform('darwin');
    expect(pathOf('vscode')).toContain(join('Library', 'Application Support', 'Code', 'User', 'mcp.json'));
    expect(pathOf('cline')).toContain(join('.cline', 'data', 'settings', 'cline_mcp_settings.json'));
    expect(pathOf('antigravity')).toContain(join('.gemini', 'config', 'mcp_config.json'));
    expect(pathOf('gemini-cli')).toContain(join('.gemini', 'settings.json'));
  });

  it('Windows: VS Code under the Code/User profile (APPDATA), Cline in the home folder', () => {
    setPlatform('win32');
    process.env.APPDATA = process.env.APPDATA || 'C:\\Users\\test\\AppData\\Roaming';
    expect(pathOf('vscode')).toContain(join('Code', 'User', 'mcp.json'));
    expect(pathOf('vscode')).not.toContain('Application Support');
    expect(pathOf('cline')).toContain(join('.cline', 'data', 'settings'));
  });

  it('Linux: VS Code under ~/.config/Code/User', () => {
    setPlatform('linux');
    expect(pathOf('vscode')).toContain(join('.config', 'Code', 'User', 'mcp.json'));
  });

  it('Cursor + Antigravity are home-relative on every platform', () => {
    for (const p of ['darwin', 'win32', 'linux'] as NodeJS.Platform[]) {
      setPlatform(p);
      expect(pathOf('cursor')).toContain(join('.cursor', 'mcp.json'));
      expect(pathOf('antigravity')).toContain(join('.gemini', 'config', 'mcp_config.json'));
    }
  });
});

describe('finding installed clients', () => {
  const KEYS = ['LOCALAPPDATA', 'APPDATA', 'ProgramFiles', 'ProgramFiles(x86)', 'XDG_CONFIG_HOME', 'CODEX_HOME', 'COPILOT_HOME', 'CLINE_DIR', 'CLINE_DATA_DIR', 'CLINE_MCP_SETTINGS_PATH'];
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  const instance = { name: 'dev', instanceUrl: 'https://acme.service-now.com', authMethod: 'basic' as const, username: 'svc', password: 'pw', addedAt: '' };
  const get = (id: string) => detectClients().find((c) => c.id === id)!;
  const at = (...parts: string[]) => join(fake.home, ...parts);
  const make = (...parts: string[]) => mkdirSync(at(...parts), { recursive: true });
  beforeEach(() => {
    fake.home = mkdtempSync(join(tmpdir(), 'nwk-clients-'));
    for (const k of KEYS) delete process.env[k];
    process.env.LOCALAPPDATA = at('AppData', 'Local'); process.env.APPDATA = at('AppData', 'Roaming'); process.env.ProgramFiles = at('Program Files');
    make('AppData', 'Local'); make('AppData', 'Roaming');
    setPlatform('win32');
  });
  afterEach(() => { fake.home = ''; for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

  it('Claude Desktop on Windows: the folder in use since November 2026 comes first', () => {
    make('AppData', 'Local', 'Claude-Data', 'claude_abc123');
    make('AppData', 'Local', 'Packages', 'Claude_abc123', 'LocalCache', 'Roaming');
    expect(get('claude-desktop').configPath).toBe(at('AppData', 'Local', 'Claude-Data', 'claude_abc123', 'claude_desktop_config.json'));
    expect(get('claude-desktop').detected).toBe(true);
  });

  it('Claude Desktop on Windows: every folder that exists gets the entry, the others are not created', () => {
    make('AppData', 'Local', 'Claude-Data', 'claude_abc123');
    make('AppData', 'Local', 'Packages', 'Claude_abc123', 'LocalCache', 'Roaming', 'Claude');
    expect(writeClientConfig(get('claude-desktop'), instance).success).toBe(true);
    for (const f of [at('AppData', 'Local', 'Claude-Data', 'claude_abc123'), at('AppData', 'Local', 'Packages', 'Claude_abc123', 'LocalCache', 'Roaming', 'Claude')]) {
      expect(JSON.parse(readFileSync(join(f, 'claude_desktop_config.json'), 'utf8')).mcpServers.nowaikit.command).toBe('node');
    }
    expect(existsSync(at('AppData', 'Roaming', 'Claude'))).toBe(false);
  });

  it('Claude Desktop on Windows: Store only, and the older installer only', () => {
    make('AppData', 'Local', 'Packages', 'Claude_abc123', 'LocalCache', 'Roaming', 'Claude');
    expect(get('claude-desktop').configPath).toContain(join('Packages', 'Claude_abc123'));
    fake.home = mkdtempSync(join(tmpdir(), 'nwk-clients-')); process.env.LOCALAPPDATA = at('none'); process.env.APPDATA = at('AppData', 'Roaming');
    expect(get('claude-desktop')).toMatchObject({ configPath: at('AppData', 'Roaming', 'Claude', 'claude_desktop_config.json') });
  });

  it('Windows: finds the ChatGPT app from the Store, VS Code for all users, and Visual Studio', () => {
    expect(get('visual-studio').detected).toBe(false);
    make('AppData', 'Local', 'Packages', 'OpenAI.Codex_abc123');
    make('Program Files', 'Microsoft VS Code'); writeFileSync(at('Program Files', 'Microsoft VS Code', 'Code.exe'), '');
    make('Program Files', 'Microsoft Visual Studio', '2022');
    expect(get('codex')).toMatchObject({ detected: true, configPath: at('.codex', 'config.toml') });
    expect(get('vscode').detected).toBe(true);
    expect(get('visual-studio')).toMatchObject({ detected: true, configPath: at('.mcp.json'), configKey: 'servers' });
    writeClientConfig(get('visual-studio'), instance);
    expect(JSON.parse(readFileSync(at('.mcp.json'), 'utf8')).servers.nowaikit.command).toBe('node');
  });

  it('Visual Studio is only offered on Windows', () => {
    setPlatform('darwin');
    expect(detectClients().some((c) => c.id === 'visual-studio')).toBe(false);
  });

  it('an Antigravity folder does not count as Gemini CLI', () => {
    make('.gemini', 'config');
    expect(get('antigravity').detected).toBe(true);
    process.env.PATH_BEFORE = process.env.PATH; process.env.PATH = at('no-programs');
    try { expect(get('gemini-cli').detected).toBe(false); } finally { process.env.PATH = process.env.PATH_BEFORE; delete process.env.PATH_BEFORE; }
  });

  it.each([['lmstudio', ['.lmstudio'], ['mcp.json']], ['kiro', ['.kiro'], ['settings', 'mcp.json']], ['junie', ['.junie'], ['mcp', 'mcp.json']], ['antigravity', ['.gemini', 'config'], ['mcp_config.json']], ['cline', ['.cline'], ['data', 'settings', 'cline_mcp_settings.json']]])('%s: found, written, and doctor reads it back', (id, dir, file) => {
    make(...dir);
    expect(get(id).detected).toBe(true);
    expect(writeClientConfig(get(id), instance).success).toBe(true);
    expect(JSON.parse(readFileSync(at(...dir, ...file), 'utf8')).mcpServers.nowaikit.env.WRITE_ENABLED).toBe('false');
    expect(clientChecks().find((c) => c.id === `client:${id}`)?.detail).toMatch(/configured \(node .*server\.js\)/);
  });

  it('OpenCode has its own shape, and an existing .jsonc file is used', () => {
    make('.config', 'opencode'); writeFileSync(at('.config', 'opencode', 'opencode.jsonc'), '{ // mine\n "theme": "x" }');
    expect(writeClientConfig(get('opencode'), instance).success).toBe(true);
    const doc = JSON.parse(readFileSync(at('.config', 'opencode', 'opencode.jsonc'), 'utf8'));
    expect(doc).toMatchObject({ theme: 'x', mcp: { nowaikit: { type: 'local', enabled: true, environment: { MCP_TOOL_DISCOVERY: 'lean' } } } });
    expect(doc.mcp.nowaikit.command[0]).toBe('node');
    expect(clientChecks().find((c) => c.id === 'client:opencode')).toMatchObject({ status: 'ok' });
  });

  it('doctor finds VS Code when only the current Copilot file has the entry', () => {
    make('.copilot'); writeFileSync(at('.copilot', 'mcp-config.json'), '{ "mcpServers": { "nowaikit": { "command": "npx", "args": ["-y", "nowaikit"], "env": { "MCP_TOOL_DISCOVERY": "lean" }, "tools": ["*"] } } }');
    expect(clientChecks().find((c) => c.id === 'client:vscode')).toMatchObject({ status: 'ok' });
  });

  it('the desktop app: lists every app, adds only the chosen ones, and can start the server with its own program', () => {
    make('.kiro'); make('.lmstudio');
    expect(installableClients().find((c) => c.id === 'kiro')).toEqual({ id: 'kiro', name: 'Kiro', detected: true });
    expect(installableClients().some((c) => c.id === 'dotenv')).toBe(false);
    const program = { command: 'C:\\Program Files\\nowaikit\\nowaikit.exe', args: ['C:\\app\\server.js'], env: { ELECTRON_RUN_AS_NODE: '1' } };
    expect(installIntoClients(instance, ['kiro', 'dotenv'], program)).toMatchObject([{ id: 'kiro', success: true }]);
    const entry = JSON.parse(readFileSync(at('.kiro', 'settings', 'mcp.json'), 'utf8')).mcpServers.nowaikit;
    expect(entry).toMatchObject({ command: program.command, args: program.args, env: { ELECTRON_RUN_AS_NODE: '1', SERVICENOW_BASIC_PASSWORD: 'pw' } });
    expect(existsSync(at('.lmstudio', 'mcp.json'))).toBe(false);
  });
});
