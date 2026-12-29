import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../..');
const home = mkdtempSync(join(tmpdir(), 'nwk-web-'));
const port = 20000 + Math.floor(Math.random() * 20000);
let server: ChildProcess;
const post = async (route: string, body: unknown): Promise<{ status: number; error?: string }> => {
  const res = await fetch(`http://127.0.0.1:${port}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-NowAIKit-Proxy': '1' }, body: JSON.stringify(body) });
  return { status: res.status, ...await res.json() as { error?: string } };
};

// The web version never swaps in the default instance when it does not know the one on screen.
describe.skipIf(!existsSync(join(root, 'dist', 'server.js')))('web version, instance not in the list', () => {
  beforeAll(async () => {
    mkdirSync(join(home, '.config', 'nowaikit'), { recursive: true });
    writeFileSync(join(home, '.config', 'nowaikit', 'instances.json'), JSON.stringify({ version: 1, defaultInstance: 'main', instances: { main: { name: 'main', instanceUrl: 'https://main.example.test', authMethod: 'basic', username: 'u', password: 'p' } } }));
    server = spawn(process.execPath, [join(root, 'desktop', 'serve.cjs')], { env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, PORT: String(port), HOST: '127.0.0.1', NOWAIKIT_CLAUDE_BIN: '/nowhere/claude' }, stdio: 'ignore' });
    const up = (): Promise<boolean> => fetch(`http://127.0.0.1:${port}/api/mcp/status`).then(() => true, () => false);
    for (let n = 0; n < 100 && !(await up()); n++) await new Promise(r => setTimeout(r, 100));
  }, 20000);
  afterAll(() => { server.kill(); });

  it('refuses tool calls and says how to add it', async () => {
    const r = await post('/api/mcp/call', { name: 'list_incidents', arguments: {}, instanceUrl: 'https://other.example.test' });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.error).toContain('not in the NowAIKit list');
  });
  it('refuses a chat through the Claude CLI too', async () => {
    const ask = (instanceUrl: string): Promise<{ error?: string }> => post('/api/ai/claude-cli', { messages: [{ role: 'user', content: 'hi' }], instanceUrl });
    expect((await ask('https://other.example.test')).error).toContain('not in the NowAIKit list');
    expect((await ask('https://main.example.test/')).error).toContain('Claude CLI not found');
  });
});
