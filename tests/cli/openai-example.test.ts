/** clients/codex/servicenow_openai_client.py against the built server: a slow tool answer must arrive. */
import { describe, it, expect } from 'vitest';
import { execFile, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

const root = join(__dirname, '..', '..');
const python = ['python3', 'python'].find((p) => spawnSync(p, ['--version']).status === 0);

describe.skipIf(!python)('OpenAI example client', () => {
  it('lists tools and gets the result of a call that takes a moment', async () => {
    const stub = createServer((_req, res) => setTimeout(() => {
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('X-Total-Count', '1');
      res.end(JSON.stringify({ result: [{ number: 'INC0010001' }] }));
    }, 400));
    await new Promise<void>((r) => stub.listen(0, '127.0.0.1', r));
    const home = mkdtempSync(join(tmpdir(), 'nwk-py-'));
    const script = [
      'import servicenow_openai_client as c',
      's = c.NowAIKit()',
      'fns = c.mcp_tools_as_openai_functions(s.tools())',
      'print(len(fns), fns[0]["type"])',
      'print(s.call("query_records", {"table": "incident", "limit": 1}))',
      's.close()',
    ].join('\n');
    const out = await new Promise<string>((done, fail) => {
      execFile(python!, ['-c', script], {
        cwd: join(root, 'clients', 'codex'),
        env: {
          PATH: process.env.PATH, HOME: home, USERPROFILE: home, PYTHONDONTWRITEBYTECODE: '1',
          NOWAIKIT_COMMAND: `"${process.execPath}" "${join(root, 'dist', 'server.js')}"`,
          SERVICENOW_INSTANCE_URL: `http://127.0.0.1:${(stub.address() as AddressInfo).port}`, SERVICENOW_USERNAME: 'u', SERVICENOW_PASSWORD: 'p', NOWAIKIT_ALLOW_INSECURE_HTTP: 'true',
        },
      }, (err, stdout, stderr) => (err ? fail(new Error(stderr)) : done(stdout)));
    });
    stub.close();
    expect(out).toMatch(/^\d{2} function/);
    expect(out).toContain('INC0010001');
  }, 30_000);
});
