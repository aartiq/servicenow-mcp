/**
 * H8: files that hold credentials are owner-only, the password never goes through a shell string,
 * and http:// instance URLs are refused.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync, readFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';

const cp = vi.hoisted(() => ({ execFileSync: vi.fn(), execSync: vi.fn() }));
vi.mock('child_process', () => ({ execFileSync: cp.execFileSync, execSync: cp.execSync, default: { execFileSync: cp.execFileSync, execSync: cp.execSync } }));

import { addInstance, loadConfig, type InstanceConfig } from '../../src/cli/config-store.js';
import { writeClientConfig, claudeMcpAddArgs } from '../../src/cli/writers/index.js';
import type { DetectedClient } from '../../src/cli/detect-clients.js';

const posix = process.platform !== 'win32';
const mode = (p: string) => statSync(p).mode & 0o777;
const NASTY = 'p@ss word$HOME;`touch pwned`"\'&|';

const instance = (over: Partial<InstanceConfig> = {}): InstanceConfig => ({
  name: 'dev', instanceUrl: 'https://dev-mock.service-now.com', authMethod: 'basic', username: 'admin', password: NASTY,
  writeEnabled: true, addedAt: '2026-12-19T00:00:00Z', ...over,
});
const client = (writeMethod: DetectedClient['writeMethod'], configPath: string) =>
  ({ id: 'x', name: 'X', configPath, configKey: 'mcpServers', writeMethod, detected: true } as unknown as DetectedClient);

let home: string;
const savedHome = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };

beforeEach(() => {
  home = mkdtempSync(join(os.tmpdir(), 'nwk-cred-'));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  cp.execFileSync.mockReset();
  cp.execSync.mockReset();
  delete process.env.NOWAIKIT_ALLOW_INSECURE_HTTP;
});
afterEach(() => {
  process.env.HOME = savedHome.HOME;
  if (savedHome.USERPROFILE === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = savedHome.USERPROFILE;
  rmSync(home, { recursive: true, force: true });
});

describe('instances.json', () => {
  it.skipIf(!posix)('is created 0600 inside a 0700 directory, whatever the umask', () => {
    const old = process.umask(0o022);
    try {
      addInstance(instance());
    } finally {
      process.umask(old);
    }
    const dir = join(home, '.config', 'nowaikit');
    expect(mode(join(dir, 'instances.json'))).toBe(0o600);
    expect(mode(dir)).toBe(0o700);
    expect(loadConfig().instances.dev.password).toBe(NASTY);
  });

  it.skipIf(!posix)('tightens a store an older version left world-readable', () => {
    const dir = join(home, '.config', 'nowaikit');
    mkdirSync(dir, { recursive: true, mode: 0o755 });
    writeFileSync(join(dir, 'instances.json'), JSON.stringify({ version: 1, defaultInstance: '', instances: {} }), { mode: 0o644 });
    addInstance(instance());
    expect(mode(join(dir, 'instances.json'))).toBe(0o600);
    expect(mode(dir)).toBe(0o700);
  });

  it('refuses an http:// instance URL unless NOWAIKIT_ALLOW_INSECURE_HTTP=true', () => {
    expect(() => addInstance(instance({ instanceUrl: 'http://dev-mock.service-now.com' }))).toThrow(/only connects over https/);
    expect(loadConfig().instances.dev).toBeUndefined();
    process.env.NOWAIKIT_ALLOW_INSECURE_HTTP = 'true';
    expect(() => addInstance(instance({ instanceUrl: 'http://127.0.0.1:9099' }))).not.toThrow();
  });
});

describe('generated client configs', () => {
  it.skipIf(!posix)('JSON client configs and .env files are written 0600', () => {
    const json = join(home, 'client', 'mcp.json');
    const vscode = join(home, 'client', 'vscode.json');
    const env = join(home, '.env');
    expect(writeClientConfig(client('json-mcpServers', json), instance()).success).toBe(true);
    expect(writeClientConfig(client('json-servers', vscode), instance()).success).toBe(true);
    expect(writeClientConfig(client('env', env), instance()).success).toBe(true);
    for (const f of [json, vscode, env]) expect(mode(f), f).toBe(0o600);
    expect(JSON.parse(readFileSync(json, 'utf8')).mcpServers.nowaikit.env.SERVICENOW_BASIC_PASSWORD).toBe(NASTY);
  });

  it.skipIf(!posix)('an existing client config keeps its other servers and is tightened to 0600', () => {
    const json = join(home, 'mcp.json');
    writeFileSync(json, JSON.stringify({ mcpServers: { other: { command: 'x' } } }), { mode: 0o644 });
    writeClientConfig(client('json-mcpServers', json), instance());
    expect(Object.keys(JSON.parse(readFileSync(json, 'utf8')).mcpServers).sort()).toEqual(['nowaikit', 'other']);
    expect(mode(json)).toBe(0o600);
  });
});

describe('an existing client config', () => {
  it('that is not JSON is left exactly as it was', () => {
    const json = join(home, 'broken.json');
    const text = '{ "mcpServers": { "other": { "command": "x" } ';
    writeFileSync(json, text);
    const result = writeClientConfig(client('json-mcpServers', json), instance());
    expect(result).toMatchObject({ success: false, message: expect.stringContaining('nothing was changed') });
    expect(readFileSync(json, 'utf8')).toBe(text);
  });

  it('with comments keeps its other servers, and a copy of the original', () => {
    const json = join(home, 'commented.json');
    const text = '\uFEFF{\n  // mine\n  "mcpServers": { "other": { "url": "https://x.example/a,}" /* keep */, }, },\n}';
    writeFileSync(json, text);
    expect(writeClientConfig(client('json-mcpServers', json), instance()).success).toBe(true);
    const now = JSON.parse(readFileSync(json, 'utf8')).mcpServers;
    expect(now.other).toEqual({ url: 'https://x.example/a,}' });
    expect(now.nowaikit.command).toBe('node');
    expect(readFileSync(`${json}.before-nowaikit`, 'utf8')).toBe(text);
  });

  it('that is empty is filled in', () => {
    const json = join(home, 'empty.json');
    writeFileSync(json, '');
    expect(writeClientConfig(client('json-mcpServers', json), instance()).success).toBe(true);
    expect(JSON.parse(readFileSync(json, 'utf8')).mcpServers.nowaikit.command).toBe('node');
  });
});

describe('claude mcp add', () => {
  it('passes the password as one literal argument, never through a shell string', () => {
    const result = writeClientConfig(client('command', ''), instance());
    expect(result.success).toBe(true);
    expect(cp.execSync).not.toHaveBeenCalled();
    const calls = cp.execFileSync.mock.calls.filter((c: any) => c[1][0] === 'mcp');
    // An entry from an earlier setup is replaced, in this folder and for every folder.
    expect(calls.slice(0, 2).map((c: any) => c[1].join(' '))).toEqual(['mcp remove --scope user nowaikit', 'mcp remove --scope local nowaikit']);
    expect(calls).toHaveLength(3);
    const [bin, args, opts] = calls[2];
    expect(bin).toBe(posix ? 'claude' : 'claude.exe');
    expect(Array.isArray(args)).toBe(true);
    expect(args.slice(0, 6)).toEqual(['mcp', 'add', '--scope', 'user', 'nowaikit', 'node']);
    expect(args).toContain(`SERVICENOW_BASIC_PASSWORD=${NASTY}`);
    expect(args[args.indexOf(`SERVICENOW_BASIC_PASSWORD=${NASTY}`) - 1]).toBe('--env');
    expect(opts.shell).toBeUndefined();
  });

  it('builds one --env pair per variable', () => {
    const args = claudeMcpAddArgs(instance(), { command: 'node', args: ['/opt/nowaikit/dist/server.js'] });
    expect(args.slice(0, 7)).toEqual(['mcp', 'add', '--scope', 'user', 'nowaikit', 'node', '/opt/nowaikit/dist/server.js']);
    const pairs = args.slice(7);
    expect(pairs.length % 2).toBe(0);
    for (let i = 0; i < pairs.length; i += 2) {
      expect(pairs[i]).toBe('--env');
      expect(pairs[i + 1]).toMatch(/^[A-Z_]+=/);
    }
  });

  it('a failure message never repeats the command line or the password', () => {
    cp.execFileSync.mockImplementation(() => { throw new Error(`Command failed: claude mcp add --env SERVICENOW_BASIC_PASSWORD=${NASTY}`); });
    const result = writeClientConfig(client('command', ''), instance());
    expect(result.success).toBe(false);
    expect(result.message).not.toContain(NASTY);
    // With only the .cmd shim there, Windows would re-read this password, so it is never handed over.
    expect(result.message).toMatch(posix ? /claude mcp add failed/ : /Add the server by hand/);
  });
});
