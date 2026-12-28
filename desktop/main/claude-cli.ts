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
  const args = ['-p', '--output-format', 'json', '--mcp-config', configPath, '--strict-mcp-config', '--tools', '', '--allowedTools', 'mcp__nowaikit'];
  if (model && /^claude-[a-z0-9.-]+$/.test(model)) args.push('--model', model);
  return args;
}

export function parseAnswer(stdout: string): ClaudeCliResult {
  try {
    const out = JSON.parse(stdout) as { result?: string; is_error?: boolean };
    if (out.is_error) return { error: `Claude CLI: ${out.result || 'the request failed'}` };
    return { content: [{ type: 'text', text: out.result || '(no output)' }], stop_reason: 'end_turn' };
  } catch {
    return { content: [{ type: 'text', text: stdout.trim() || '(no output)' }], stop_reason: 'end_turn' };
  }
}

const TIMEOUT_MS = 10 * 60 * 1000;
const MAX_OUTPUT = 5 * 1024 * 1024;

export function askClaude(server: ServerCommand, messages: Array<{ role: string; content: unknown }>, system: string, model?: string): Promise<ClaudeCliResult> {
  const prompt = buildPrompt(messages);
  if (!prompt) return Promise.resolve({ error: 'No question to send' });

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
    const timer = setTimeout(() => { child.kill(); finish({ error: 'Claude CLI took longer than 10 minutes, so it was stopped.' }); }, TIMEOUT_MS);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => { stdout += d; if (stdout.length > MAX_OUTPUT) child.kill(); });
    child.stderr.on('data', d => { stderr += d; });
    child.stdin.on('error', () => { /* the close or error event reports it */ });
    child.on('error', (e: NodeJS.ErrnoException) => finish({
      error: e.code === 'ENOENT' ? 'Claude CLI was not found on this computer. Install Claude Code and sign in with "claude", then try again.' : `Claude CLI error: ${e.message}`,
    }));
    child.on('close', code => finish(code !== 0 && !stdout ? { error: `Claude CLI stopped with code ${code}${stderr ? `: ${stderr.slice(0, 500)}` : ''}` } : parseAnswer(stdout)));
    child.stdin.end(system ? `${system}\n\n${prompt}` : prompt);
  });
}
