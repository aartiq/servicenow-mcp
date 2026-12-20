/**
 * ServiceNow SDK 4.15 settings in the fluent_* tools: timeout flags (only on 4.15+), the proxy and
 * update-check environment, and the credential key source report.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const calls: Array<{ args: string[]; env: NodeJS.ProcessEnv }> = [];
let sdkVersion = '4.15.0';
vi.mock('child_process', () => ({
  execFile: (_cmd: string, args: string[], opts: any, cb: (e: any, r: any) => void) => {
    calls.push({ args: args.slice(1), env: opts?.env ?? {} });
    const out = args.includes('--version') ? sdkVersion
      : args[1] === 'auth' ? '[now-sdk] Listing all credentials:\n[mydemo]\n      host = https://demo.service-now.com\n      default = Yes\n'
      : 'done';
    cb(null, { stdout: out, stderr: '' });
  },
}));

const { executeFluentToolCall, sdkEnv, sdkHostNotes, getFluentToolDefinitions } = await import('../../src/tools/fluent.js');
const client = {} as any;
const cmd = (name: string) => calls.filter((c) => c.args[0] === name).pop()!;

describe('now-sdk 4.15 settings', () => {
  const saved = { ...process.env };
  beforeEach(() => {
    calls.length = 0;
    sdkVersion = '4.15.0';
    process.env.FLUENT_ENABLED = 'true';
    process.env.WRITE_ENABLED = 'true';
  });
  afterEach(() => {
    for (const k of ['FLUENT_ENABLED', 'WRITE_ENABLED', 'HTTPS_PROXY', 'NODE_USE_ENV_PROXY', 'SN_SDK_NO_UPDATE_CHECK']) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
  });

  it('passes --connect-timeout to transform and download, and --timeout to init, on 4.15', async () => {
    await executeFluentToolCall(client, 'fluent_transform', { tables: ['sys_script_include'], connect_timeout: 30 });
    expect(cmd('transform').args).toEqual(['transform', '--table', 'sys_script_include', '--connect-timeout', '30']);
    await executeFluentToolCall(client, 'fluent_download', { target: '/tmp/x', connect_timeout: 12 });
    expect(cmd('download').args).toEqual(['download', '/tmp/x', '--connect-timeout', '12']);
    await executeFluentToolCall(client, 'fluent_init', { name: 'Big App', from: 'c'.repeat(32), timeout: 7200, connect_timeout: 20, install: false });
    expect(cmd('init').args).toEqual(['init', '--appName', 'Big App', '--packageName', 'big-app', '--from', 'c'.repeat(32), '--timeout', '7200', '--connect-timeout', '20']);
  });

  it('leaves the flags off on an older SDK and says why, so the command still runs', async () => {
    sdkVersion = '4.14.2';
    const r: any = await executeFluentToolCall(client, 'fluent_transform', { tables: ['sys_script'], connect_timeout: 30 });
    expect(cmd('transform').args).toEqual(['transform', '--table', 'sys_script']);
    expect(r.note).toMatch(/need @servicenow\/sdk 4\.15\.0 or later \(found 4\.14\.2\)/);
  });

  it('refuses a bad timeout before running anything', async () => {
    await expect(executeFluentToolCall(client, 'fluent_transform', { tables: ['sys_script'], connect_timeout: -5 })).rejects.toThrow(/connect_timeout/);
    expect(calls.find((c) => c.args[0] === 'transform')).toBeUndefined();
  });

  it('runs the SDK with the update check off and the proxy flag on when a proxy is set', async () => {
    process.env.HTTPS_PROXY = 'http://proxy.example.com:8080';
    await executeFluentToolCall(client, 'fluent_transform', { tables: ['sys_script'] });
    const env = cmd('transform').env;
    expect(env.SN_SDK_NO_UPDATE_CHECK).toBe('1');
    expect(env.NODE_USE_ENV_PROXY).toBe('1');
    expect(env.NO_COLOR).toBe('1');
    // The operator's own choices win.
    expect(sdkEnv({ HTTPS_PROXY: 'x', NODE_USE_ENV_PROXY: '0', SN_SDK_NO_UPDATE_CHECK: '0' })).toMatchObject({ NODE_USE_ENV_PROXY: '0', SN_SDK_NO_UPDATE_CHECK: '0' });
    expect(sdkEnv({}).NODE_USE_ENV_PROXY).toBeUndefined();
  });

  it('reports the credential key source and warns about a missing key', () => {
    expect(sdkHostNotes('4.15.0', { SN_SDK_KEY_SOURCE: 'env', SN_SDK_ENCRYPTION_KEY: 'k' })).toMatchObject({ credentialKey: 'environment (SN_SDK_KEY_SOURCE=env)' });
    expect(sdkHostNotes('4.15.0', { SN_SDK_KEY_SOURCE: 'env' }).hostWarning).toMatch(/SN_SDK_ENCRYPTION_KEY is not/);
    expect(sdkHostNotes('4.14.2', { SN_SDK_KEY_SOURCE: 'env', SN_SDK_ENCRYPTION_KEY: 'k' }).hostWarning).toMatch(/needs @servicenow\/sdk 4\.15\.0/);
    expect(sdkHostNotes('4.15.0', { HTTPS_PROXY: 'x' }).proxy).toMatch(/NODE_USE_ENV_PROXY=1/);
  });

  it('fluent_version includes the host notes', async () => {
    const r: any = await executeFluentToolCall(client, 'fluent_version', {});
    expect(r).toMatchObject({ installed: '4.15.0', upToDate: true });
    expect(r.credentialKey).toBeTruthy();
    expect(r.proxy).toBeTruthy();
  });

  it('documents the new arguments in the tool schemas', () => {
    const defs = getFluentToolDefinitions() as any[];
    const props = (n: string) => defs.find((d) => d.name === n).inputSchema.properties;
    expect(props('fluent_init')).toHaveProperty('timeout');
    expect(props('fluent_init')).toHaveProperty('connect_timeout');
    expect(props('fluent_transform')).toHaveProperty('connect_timeout');
    expect(props('fluent_download')).toHaveProperty('connect_timeout');
  });
});
