import { spawn } from 'child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { delimiter, join } from 'path';

/**
 * Chat through the Claude Code CLI that is installed and signed in on this computer, on the user's own
 * plan. Claude gets the NowAIKit server for the active instance and nothing else: no built-in tools and
 * none of the user's other MCP servers.
 */
export interface ServerCommand { command: string; args: string[]; env: Record<string, string> }
export interface ClaudeCliResult { content?: Array<{ type: string; text?: string }>; stop_reason?: string; error?: string }

/** Apps opened from the Dock or Start menu don't get the shell's PATH, so look where the CLI is usually installed. */
export function cliFolders(home = homedir()): string[] {
  return process.platform === 'win32'
    ? [join(home, '.local', 'bin'), join(home, 'AppData', 'Roaming', 'npm')]
    : [join(home, '.local', 'bin'), join(home, '.claude', 'local'), '/opt/homebrew/bin', '/usr/local/bin', join(home, '.npm-global', 'bin'), join(home, '.bun', 'bin')];
}

export function findClaude(folders = cliFolders()): string {
  if (process.env.NOWAIKIT_CLAUDE_BIN) return process.env.NOWAIKIT_CLAUDE_BIN;
  const names = process.platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude'];
  for (const folder of folders) for (const name of names) if (existsSync(join(folder, name))) return join(folder, name);
  return 'claude';
}

export function buildPrompt(messages: Array<{ role: string; content: unknown }>): string {
  const text = (c: unknown): string =>
    typeof c === 'string' ? c : Array.isArray(c) ? c.map(b => (b as { text?: string })?.text ?? '').join('') : '';
  return messages.map(m => `${m.role === 'assistant' ? 'Assistant' : 'User'}: ${text(m.content)}`).join('\n\n').trim();
}

export function claudeArgs(configPath: string, model?: string): string[] {
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--mcp-config', configPath, '--strict-mcp-config', '--tools', '', '--allowedTools', 'mcp__nowaikit'];
  if (model && /^claude-[a-z0-9.-]+$/.test(model)) args.push('--model', model);
  return args;
}

interface CliEvent { type?: string; result?: string; is_error?: boolean; message?: { content?: Array<{ type?: string; name?: string }> } }

/** Reads what the CLI prints, one JSON event a line: each tool as it is called, then the finished answer. */
export class AnswerReader {
  private rest = '';
  private plain = '';
  private result?: CliEvent;
  constructor(private readonly onStep?: (tool: string) => void) {}

  add(text: string): void {
    const lines = (this.rest + text).split('\n');
    this.rest = lines.pop() ?? '';
    lines.forEach(l => this.line(l));
  }

  private line(line: string): void {
    if (!line.trim()) return;
    let event: CliEvent;
    try { event = JSON.parse(line) as CliEvent; } catch { this.plain = `${this.plain}${line}\n`.slice(0, 2000); return; }
    if (typeof event?.result === 'string' || event?.is_error) this.result = event;
    const parts = event?.type === 'assistant' && Array.isArray(event.message?.content) ? event.message.content : [];
    for (const p of parts) if (p.type === 'tool_use' && p.name) this.onStep?.(p.name.replace(/^mcp__nowaikit__/, ''));
  }

  /** The answer, or undefined when the CLI ended without one. */
  finish(): ClaudeCliResult | undefined {
    this.line(this.rest);
    this.rest = '';
    if (this.result?.is_error) return { error: `Claude CLI: ${this.result.result || 'the request failed'}` };
    if (this.result) return { content: [{ type: 'text', text: this.result.result || '(no output)' }], stop_reason: 'end_turn' };
    return this.plain.trim() ? { error: `Claude CLI: ${this.plain.trim()}` } : undefined;
  }
}

/** A full scan of a large instance can take a while. The screen shows each step, and Stop ends it sooner. */
const TIMEOUT_MS = 30 * 60 * 1000;

export function askClaude(server: ServerCommand, messages: Array<{ role: string; content: unknown }>, system: string, model?: string, { signal, onStep }: { signal?: AbortSignal; onStep?: (tool: string) => void } = {}): Promise<ClaudeCliResult> {
  const prompt = buildPrompt(messages);
  if (!prompt) return Promise.resolve({ error: 'No question to send' });
  if (signal?.aborted) return Promise.resolve({ error: 'Stopped.' });

  const dir = mkdtempSync(join(tmpdir(), 'nowaikit-chat-'));
  const configPath = join(dir, 'mcp.json');
  writeFileSync(configPath, JSON.stringify({ mcpServers: { nowaikit: server } }), { mode: 0o600 });

  return new Promise(resolve => {
    let settled = false;
    const finish = (r: ClaudeCliResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rmSync(dir, { recursive: true, force: true });
      resolve(r);
    };
    // Windows starts a .cmd file through a shell, so each argument is quoted there. The question itself always goes in on stdin.
    const viaShell = process.platform === 'win32';
    const quote = (a: string): string => (viaShell ? `"${a}"` : a);
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: [process.env.PATH, ...cliFolders()].filter(Boolean).join(delimiter) };
    delete env.CLAUDECODE;
    const child = spawn(quote(findClaude()), claudeArgs(configPath, model).map(quote), { cwd: dir, env, shell: viaShell, windowsHide: true });
    const timer = setTimeout(() => { child.kill(); finish({ error: 'Claude CLI took longer than 30 minutes, so it was stopped.' }); }, TIMEOUT_MS);
    signal?.addEventListener('abort', () => { child.kill(); finish({ error: 'Stopped.' }); }, { once: true });
    const reader = new AnswerReader(onStep);
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => reader.add(d));
    child.stderr.on('data', d => { stderr = `${stderr}${d}`.slice(-2000); });
    child.stdin.on('error', () => { /* the close or error event reports it */ });
    child.on('error', (e: NodeJS.ErrnoException) => finish({
      error: e.code === 'ENOENT' ? 'Claude CLI was not found on this computer. Install Claude Code and sign in with "claude", then try again.' : `Claude CLI error: ${e.message}`,
    }));
    child.on('close', code => finish(reader.finish() ?? { error: `Claude CLI stopped with code ${code}${stderr ? `: ${stderr.slice(0, 500)}` : ''}` }));
    child.stdin.end(system ? `${system}\n\n${prompt}` : prompt);
  });
}
