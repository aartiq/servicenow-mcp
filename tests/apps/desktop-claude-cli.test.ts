import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { askClaude, buildPrompt, claudeArgs, findClaude, parseAnswer } from '../../desktop/main/claude-cli.js';

const server = { command: 'node', args: ['server.js'], env: { A: 'secret-value' } };
const stub = (body: string): string => {
  const dir = mkdtempSync(join(tmpdir(), 'nwk-stub-')); const file = join(dir, 'claude');
  writeFileSync(file, `#!/usr/bin/env node\n${body}`); chmodSync(file, 0o755); return file;
};

describe('desktop chat through the Claude CLI', () => {
  afterEach(() => { delete process.env.NOWAIKIT_CLAUDE_BIN; });

  it('gives Claude the NowAIKit tools only', () => {
    const args = claudeArgs('/x/mcp.json', 'claude-opus-5-6');
    expect(args).toContain('--strict-mcp-config');
    expect(args[args.indexOf('--tools') + 1]).toBe('');
    expect(args[args.indexOf('--allowedTools') + 1]).toBe('mcp__nowaikit');
    expect(args.slice(-2)).toEqual(['--model', 'claude-opus-5-6']);
    expect(claudeArgs('/x', '--dangerous').includes('--dangerous')).toBe(false);
  });
  it('keeps the conversation in order', () => {
    expect(buildPrompt([{ role: 'user', content: 'a' }, { role: 'assistant', content: [{ type: 'text', text: 'b' }] }])).toBe('User: a\n\nAssistant: b');
  });
  it('reports a failure instead of showing it as an answer', () => {
    expect(parseAnswer('{"is_error":true,"result":"Please sign in"}').error).toContain('Please sign in');
    expect(parseAnswer('{"result":"72"}').content?.[0].text).toBe('72');
  });
  it.skipIf(process.platform === 'win32')('asks on stdin, never puts the login on the command line, and cleans up', async () => {
    process.env.NOWAIKIT_CLAUDE_BIN = stub(`let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const a=process.argv.slice(2);const f=a[a.indexOf('--mcp-config')+1];const c=JSON.parse(require('fs').readFileSync(f,'utf8'));console.log(JSON.stringify({result:JSON.stringify({s,leak:a.join(' ').includes('secret-value'),env:c.mcpServers.nowaikit.env.A,f})}))})`);
    const r = JSON.parse((await askClaude(server, [{ role: 'user', content: 'How many?' }], 'Rules')).content![0].text!);
    expect(r).toMatchObject({ s: 'Rules\n\nUser: How many?', leak: false, env: 'secret-value' });
    expect(() => findClaude([r.f])).not.toThrow();
    const { existsSync } = await import('node:fs'); expect(existsSync(r.f)).toBe(false);
  });
  it.skipIf(process.platform === 'win32')('says when the CLI is missing', async () => {
    process.env.NOWAIKIT_CLAUDE_BIN = '/nowhere/claude';
    expect((await askClaude(server, [{ role: 'user', content: 'x' }], '')).error).toContain('not found');
  });
});
