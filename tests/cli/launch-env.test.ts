import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { prepareEnvironment, startsServer } from '../../src/cli/launch.js';
import { loadEnvFile } from '../../src/utils/env-file.js';
import { envFileCheck } from '../../src/cli/doctor.js';

const root = join(__dirname, '..', '..');

/** A working folder with a .env and an empty home, optionally with a saved instance. */
function sandbox(envFile: string, saved = false) {
  const cwd = mkdtempSync(join(tmpdir(), 'nwk-cwd-'));
  const home = mkdtempSync(join(tmpdir(), 'nwk-home-'));
  writeFileSync(join(cwd, '.env'), envFile);
  if (saved) {
    mkdirSync(join(home, '.config', 'nowaikit'), { recursive: true });
    writeFileSync(join(home, '.config', 'nowaikit', 'instances.json'), JSON.stringify({
      version: 1, defaultInstance: 'saved', instances: { saved: { name: 'saved', instanceUrl: 'https://saved.service-now.com', authMethod: 'basic', username: 'u', password: 'p' } },
    }));
  }
  return { cwd, home };
}

const DOTENV = 'SERVICENOW_INSTANCE_URL=https://fromfile.service-now.com\nSERVICENOW_BASIC_USERNAME=file_user\nSERVICENOW_BASIC_PASSWORD=file_pw\nMCP_TOOL_DISCOVERY=lean\n';

describe('what a bare nowaikit starts', () => {
  it('TRANSPORT=http or sse starts the server in a terminal', () => {
    expect(startsServer([], { TRANSPORT: 'http' }, false)).toBe(true);
    expect(startsServer([], { TRANSPORT: 'SSE' }, false)).toBe(true);
    expect(startsServer([], {}, false)).toBe(false);
    expect(startsServer([], { TRANSPORT: 'stdio' }, false)).toBe(false);
  });

  it('TRANSPORT never hijacks another command, and piped or flag launches work as before', () => {
    for (const cmd of ['setup', 'doctor', 'serve', '--help', '--version']) expect(startsServer([cmd], { TRANSPORT: 'http' }, false), cmd).toBe(false);
    expect(startsServer([], {}, true)).toBe(true);
    expect(startsServer(['mcp'], {}, false)).toBe(true);
    expect(startsServer(['--allow-write'], {}, false)).toBe(true);
    expect(startsServer(['--persona', 'developer'], {}, false)).toBe(true);
  });

  it('listens on this machine only when started by hand, unless HOST is set', () => {
    const { cwd, home } = sandbox('');
    const env: Record<string, string | undefined> = { TRANSPORT: 'http' };
    prepareEnvironment([], env, false, { cwd, home });
    expect(env.HOST).toBe('127.0.0.1');
    const open: Record<string, string | undefined> = { TRANSPORT: 'http', HOST: '0.0.0.0' };
    prepareEnvironment([], open, false, { cwd, home });
    expect(open.HOST).toBe('0.0.0.0');
  });
});

describe('.env precedence', () => {
  it('fills in what the environment does not set, and never replaces what it does', () => {
    const { cwd, home } = sandbox(DOTENV);
    const env: Record<string, string | undefined> = { SERVICENOW_BASIC_USERNAME: 'real_user', MCP_TOOL_DISCOVERY: '' };
    const r = loadEnvFile({ cwd, home, env });
    expect(env).toMatchObject({ SERVICENOW_INSTANCE_URL: 'https://fromfile.service-now.com', SERVICENOW_BASIC_USERNAME: 'real_user', MCP_TOOL_DISCOVERY: '' });
    expect(r.applied.sort()).toEqual(['SERVICENOW_BASIC_PASSWORD', 'SERVICENOW_INSTANCE_URL']);
  });

  it('leaves saved instances alone: no connection setting is taken, everything else is', () => {
    const { cwd, home } = sandbox(`${DOTENV}SN_INSTANCES_CONFIG=./x.json\nSN_PASSWORD=x\nSN_INSTANCE_DEV_URL=https://d.service-now.com\n`, true);
    const env: Record<string, string | undefined> = {};
    const r = loadEnvFile({ cwd, home, env });
    expect(env).toEqual({ MCP_TOOL_DISCOVERY: 'lean' });
    expect(r.skippedConnection).toHaveLength(6);
  });

  it('never takes a variable that weakens TLS or changes how Node loads code', () => {
    const { cwd, home } = sandbox('NODE_TLS_REJECT_UNAUTHORIZED=0\nNODE_OPTIONS=--require ./x.js\nWRITE_ENABLED=false\n');
    const env: Record<string, string | undefined> = {};
    expect(loadEnvFile({ cwd, home, env }).refused).toEqual(['NODE_TLS_REJECT_UNAUTHORIZED', 'NODE_OPTIONS']);
    expect(env).toEqual({ WRITE_ENABLED: 'false' });
  });

  it('is read for mcp, serve, doctor and a server launch only', () => {
    const { cwd, home } = sandbox(DOTENV);
    for (const argv of [['mcp'], ['serve'], ['doctor'], ['--lean']]) {
      const env: Record<string, string | undefined> = {};
      prepareEnvironment(argv, env, false, { cwd, home });
      expect(env.SERVICENOW_INSTANCE_URL, argv[0]).toBe('https://fromfile.service-now.com');
    }
    for (const argv of [['setup'], ['auth', 'login'], []]) {
      const env: Record<string, string | undefined> = {};
      prepareEnvironment(argv, env, false, { cwd, home });
      expect(env, String(argv[0])).toEqual({});
    }
  });

  it('doctor reports the file by name and count, never a value', () => {
    const { cwd, home } = sandbox(DOTENV, true);
    const [check] = envFileCheck(loadEnvFile({ cwd, home, env: {} }));
    expect(check).toMatchObject({ id: 'env_file', status: 'info' });
    expect(check!.detail).toMatch(/come first/);
    expect(check!.detail).not.toMatch(/file_pw|file_user/);
    expect(envFileCheck(undefined)).toEqual([]);
  });
});

describe('nowaikit mcp end to end', () => {
  /** Run the real CLI over stdio and return the get_current_instance answer. */
  async function currentInstance(cwd: string, home: string, args: string[]): Promise<string> {
    const { PATH } = process.env;
    const child = spawn(process.execPath, ['--import', pathToFileURL(join(root, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href, join(root, 'src', 'cli', 'index.ts'), ...args], { cwd, env: { PATH, HOME: home, USERPROFILE: home } });
    const send = (m: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
    try {
      return await new Promise<string>((resolve, reject) => {
        let buf = '';
        let err = '';
        child.stderr.on('data', (d) => { err += d; });
        child.on('exit', () => reject(new Error(`exited: ${err}`)));
        child.stdout.on('data', (d) => {
          buf += d;
          const lines = buf.split('\n');
          buf = lines.pop()!;
          for (const line of lines) {
            const m = JSON.parse(line);
            if (m.id === 1) send({ id: 2, method: 'tools/call', params: { name: 'get_current_instance', arguments: {} } });
            if (m.id === 2) resolve(m.result.content[0].text);
          }
        });
        send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
      });
    } finally {
      child.kill();
    }
  }

  it('connects with the .env in the current folder', async () => {
    const { cwd, home } = sandbox(DOTENV);
    expect(await currentInstance(cwd, home, ['mcp'])).toContain('fromfile.service-now.com');
  }, 30_000);

  it('keeps using a saved instance', async () => {
    const { cwd, home } = sandbox(DOTENV, true);
    expect(await currentInstance(cwd, home, ['mcp'])).toContain('saved.service-now.com');
  }, 30_000);

  it('--instance picks the starting instance', async () => {
    const { cwd, home } = sandbox('SN_INSTANCE_DEV_URL=https://dev-x.service-now.com\nSN_INSTANCE_TEST_URL=https://test-x.service-now.com\n');
    expect(await currentInstance(cwd, home, ['mcp', '--instance', 'test'])).toContain('test-x.service-now.com');
  }, 30_000);
});
