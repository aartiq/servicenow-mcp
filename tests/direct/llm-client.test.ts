import { describe, it, expect } from 'vitest';
import { callLlm, listProviderModels, resolveModel, DEFAULT_MODELS } from '../../src/direct/llm-client.js';

describe('llm-client BYOK', () => {
  it('requires an API key for gemini', async () => {
    const saved = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    await expect(
      callLlm({ provider: 'gemini' }, [{ role: 'user', content: 'hi' }])
    ).rejects.toThrow(/API key required for gemini/);
    if (saved !== undefined) process.env.GEMINI_API_KEY = saved;
  });

  it('does not require an API key for local providers', async () => {
    // Should not throw the API-key error; will fail later on network, not config.
    await expect(
      callLlm({ provider: 'ollama', timeoutMs: 1, maxRetries: 0 }, [{ role: 'user', content: 'hi' }])
    ).rejects.not.toThrow(/API key required/);
  });

  it('listProviderModels returns [] for cloud providers', async () => {
    await expect(listProviderModels({ provider: 'anthropic' })).resolves.toEqual([]);
    await expect(listProviderModels({ provider: 'openai' })).resolves.toEqual([]);
    await expect(listProviderModels({ provider: 'gemini' })).resolves.toEqual([]);
  });
});

describe('model defaults and retired ids', () => {
  it('defaults to the current flagship of each provider', () => {
    expect(resolveModel('anthropic')).toBe('claude-opus-5-6');
    expect(resolveModel('openai')).toBe('gpt-6.3-astra');
    expect(resolveModel('gemini')).toBe('gemini-4-carbon');
  });

  it('falls back to the default when a saved config names a retired model', () => {
    for (const old of ['claude-sonnet-4-20250514', 'claude-opus-4-8', 'claude-haiku-4-5', 'claude-opus-5', 'claude-sonnet-5', 'claude-3-5-sonnet-latest']) {
      expect(resolveModel('anthropic', old)).toBe(DEFAULT_MODELS.anthropic);
    }
    for (const old of ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'gpt-5', 'gpt-5-mini', 'gpt-5.4', 'gpt-5.6-sol', 'o3']) {
      expect(resolveModel('openai', old)).toBe(DEFAULT_MODELS.openai);
    }
    for (const old of ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-3.5-flash', 'gemini-4-argon']) {
      expect(resolveModel('gemini', old)).toBe(DEFAULT_MODELS.gemini);
    }
  });

  it('keeps any current model the user picked', () => {
    for (const m of ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-haiku-5-5']) expect(resolveModel('anthropic', m)).toBe(m);
    for (const m of ['gpt-6.2-sol', 'gpt-6-luna', 'gpt-6.1-terra']) expect(resolveModel('openai', m)).toBe(m);
    for (const m of ['gemini-helium', 'gemini-4-hydrogen', 'gemini-3.8-flash']) expect(resolveModel('gemini', m)).toBe(m);
    expect(resolveModel('ollama', 'gpt-oss:20b')).toBe('gpt-oss:20b');
    expect(resolveModel('claude-cli', 'claude-sonnet-4-6')).toBe('claude-sonnet-4-6');
  });
});

describe('claude-cli provider', () => {
  it('runs a plain text call: no tools, no MCP servers, instructions on stdin', async () => {
    const { mkdtempSync, writeFileSync, chmodSync } = await import('fs');
    const { join } = await import('path');
    const { tmpdir } = await import('os');
    const dir = mkdtempSync(join(tmpdir(), 'nak-cli-'));
    // On Windows npm installs claude as a .cmd file.
    const windows = process.platform === 'win32';
    const bin = join(dir, windows ? 'fake-claude.cmd' : 'fake-claude');
    writeFileSync(join(dir, 'fake.cjs'), "process.stdout.write(process.argv.slice(2).map((a) => 'ARGS:' + a + '|').join('') + '\\n'); process.stdin.pipe(process.stdout);");
    writeFileSync(bin, windows ? '@node "%~dp0fake.cjs" %*\r\n' : `#!/bin/sh\nexec node '${join(dir, 'fake.cjs')}' "$@"\n`);
    chmodSync(bin, 0o755);
    const saved = process.env.NOWAIKIT_CLAUDE_BIN;
    process.env.NOWAIKIT_CLAUDE_BIN = bin;
    try {
      const r = await callLlm({ provider: 'claude-cli', model: 'claude-sonnet-5-5' }, [
        { role: 'system', content: 'SYSTEM RULES' },
        { role: 'user', content: 'THE DATA' },
      ]);
      expect(r.content).toContain('ARGS:-p|ARGS:--tools|ARGS:|ARGS:--strict-mcp-config|ARGS:--effort|ARGS:low|');
      expect(r.content).not.toContain('--append-system-prompt');
      expect(r.content.indexOf('SYSTEM RULES')).toBeLessThan(r.content.indexOf('THE DATA'));
    } finally {
      if (saved === undefined) delete process.env.NOWAIKIT_CLAUDE_BIN; else process.env.NOWAIKIT_CLAUDE_BIN = saved;
    }
  });
});
