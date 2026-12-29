import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AnswerReader, askClaude, buildPrompt, claudeArgs, findClaude } from '../../desktop/main/claude-cli.js';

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
    const read = (text: string): ReturnType<AnswerReader['finish']> => { const r = new AnswerReader(); r.add(text); return r.finish(); };
    expect(read('{"type":"result","is_error":true,"result":"Please sign in"}')?.error).toContain('Please sign in');
    expect(read('{"type":"result","result":"72"}\n')?.content?.[0].text).toBe('72');
    expect(read('Invalid API key')?.error).toContain('Invalid API key');
    expect(read('')).toBeUndefined();
  });
  it('names each tool as it is called, also when a line arrives in pieces', () => {
    const steps: string[] = []; const r = new AnswerReader(s => steps.push(s));
    const line = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Looking' }, { type: 'tool_use', name: 'mcp__nowaikit__list_incidents' }] } });
    r.add(line.slice(0, 40)); expect(steps).toEqual([]);
    r.add(`${line.slice(40)}\n{"type":"result","result":"done"}\n`);
    expect(steps).toEqual(['list_incidents']); expect(r.finish()?.content?.[0].text).toBe('done');
  });
  it.skipIf(process.platform === 'win32')('ends the Claude process on Stop', async () => {
    const mark = join(mkdtempSync(join(tmpdir(), 'nwk-stop-')), 'ended');
    process.env.NOWAIKIT_CLAUDE_BIN = stub(`process.on('SIGTERM',()=>{require('fs').writeFileSync(${JSON.stringify(mark)},'');process.exit(0)});console.log(JSON.stringify({type:'assistant',message:{content:[{type:'tool_use',name:'x'}]}}));setInterval(()=>{},1000)`);
    const stop = new AbortController();
    const r = await askClaude(server, [{ role: 'user', content: 'x' }], '', undefined, { signal: stop.signal, onStep: () => stop.abort() });
    expect(r.error).toBe('Stopped.');
    const { existsSync } = await import('node:fs');
    await expect.poll(() => existsSync(mark), { timeout: 5000 }).toBe(true);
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
