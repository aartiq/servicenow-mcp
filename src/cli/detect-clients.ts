/**
 * Auto-detect installed AI clients and their MCP config paths.
 * Checks app binaries and known config file locations per platform.
 */
import { existsSync, readdirSync } from 'fs';
import { homedir } from 'os';
import { join, dirname } from 'path';
import { execSync } from 'child_process';

export type WriteMethod = 'json-mcpServers' | 'yaml-continue' | 'json-servers' | 'command' | 'env' | 'toml-codex' | 'json-opencode';

export interface DetectedClient {
  id: string;
  name: string;
  detected: boolean;
  configPath: string;
  /** Other places the client reads the same file from (earlier versions, other installers). Written when the folder exists. */
  olderConfigPaths?: string[];
  /** JSON key inside the config that holds the server map */
  configKey: string;
  /** How the wizard writes the entry */
  writeMethod: WriteMethod;
  requiresRestart: boolean;
  /** Extra note shown to the user after writing */
  note?: string;
}

function which(bin: string): boolean {
  try {
    // Use 'where' on Windows, 'which' on Unix
    const cmd = process.platform === 'win32' ? `where ${bin}` : `which ${bin}`;
    execSync(cmd, { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

/** Is one of these apps installed? Mac: names in /Applications. Windows: paths under the usual install folders. */
function appExists(macApps: string[], winExes: string[], linuxBin: string): boolean {
  const p = process.platform;
  if (p === 'darwin') return macApps.some((a) => existsSync(join('/Applications', a)) || existsSync(join(homedir(), 'Applications', a)));
  if (p === 'win32') {
    const local = process.env['LOCALAPPDATA'];
    const roots = [local && join(local, 'Programs'), local, process.env['ProgramFiles'], process.env['ProgramFiles(x86)']].filter(Boolean) as string[];
    return roots.some((root) => winExes.some((exe) => existsSync(join(root, exe))));
  }
  return which(linuxBin);
}

/** Folder names below %LOCALAPPDATA%\\<sub> that match, on Windows. Store and MSIX apps are found this way. */
function localFolders(sub: string, pattern: RegExp): string[] {
  const base = process.platform === 'win32' && process.env['LOCALAPPDATA'] ? join(process.env['LOCALAPPDATA'], sub) : '';
  try { return base ? readdirSync(base).filter((d) => pattern.test(d)).map((d) => join(base, d)) : []; } catch { return []; }
}

/**
 * VS Code's GLOBAL (user-profile) MCP config, which applies across every workspace: unlike the
 * project-level .vscode/mcp.json. Path is platform-specific:
 *   macOS   ~/Library/Application Support/Code/User/mcp.json
 *   Windows %APPDATA%\Code\User\mcp.json
 *   Linux   ~/.config/Code/User/mcp.json
 */
function vscodeUserConfigPath(): string {
  const p = process.platform;
  if (p === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Code', 'User', 'mcp.json');
  if (p === 'win32') return join(process.env['APPDATA'] || join(homedir(), 'AppData', 'Roaming'), 'Code', 'User', 'mcp.json');
  return join(homedir(), '.config', 'Code', 'User', 'mcp.json');
}

/**
 * VS Code's current (Copilot harness) user MCP config: $COPILOT_HOME/mcp-config.json, or
 * ~/.copilot/mcp-config.json when COPILOT_HOME is unset. Same path on every platform, `mcpServers` key.
 * The profile mcp.json and .vscode/mcp.json (`servers` key) are now legacy in VS Code.
 */
export function copilotMcpConfigPath(): string {
  const base = (process.env['COPILOT_HOME'] || '').trim() || join(homedir(), '.copilot');
  return join(base, 'mcp-config.json');
}

/**
 * Windsurf (now Devin Desktop) opens $XDG_CONFIG_HOME/devin/mcp_config.json, by default
 * ~/.config/devin/mcp_config.json, and %APPDATA%\\devin\\mcp_config.json on Windows.
 * https://docs.devin.ai/windsurf/plugins/cascade/mcp
 */
function windsurfConfigPath(): string {
  if (process.platform === 'win32') return join(process.env['APPDATA'] || join(homedir(), 'AppData', 'Roaming'), 'devin', 'mcp_config.json');
  return join((process.env['XDG_CONFIG_HOME'] || '').trim() || join(homedir(), '.config'), 'devin', 'mcp_config.json');
}

/** VS Code User directory (holds extension globalStorage), platform-specific. */
function vscodeUserDir(): string {
  const p = process.platform;
  if (p === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Code', 'User');
  if (p === 'win32') return join(process.env['APPDATA'] || join(homedir(), 'AppData', 'Roaming'), 'Code', 'User');
  return join(homedir(), '.config', 'Code', 'User');
}

/**
 * Cline keeps its MCP servers in ~/.cline/data/settings, for the extension and the command line alike.
 * https://docs.cline.bot/getting-started/config
 */
function clineConfigPath(): string {
  const env = (k: string) => (process.env[k] || '').trim();
  if (env('CLINE_MCP_SETTINGS_PATH')) return env('CLINE_MCP_SETTINGS_PATH');
  const data = env('CLINE_DATA_DIR') || join(env('CLINE_DIR') || join(homedir(), '.cline'), 'data');
  return join(data, 'settings', 'cline_mcp_settings.json');
}

/** Earlier Cline versions kept the same file in VS Code's extension storage. */
function olderClineConfigPath(): string {
  return join(vscodeUserDir(), 'globalStorage', 'saoudrizwan.claude-dev', 'settings', 'cline_mcp_settings.json');
}

/**
 * Robust Claude Desktop detection. The config file only appears once you've added an MCP server,
 * so a fresh install shows nothing there. Check the config FOLDER (created on first launch), and on
 * Windows the several places Claude Desktop actually installs, including the Squirrel versioned dir.
 */
function claudeDesktopDetected(configPath: string): boolean {
  const p = process.platform;
  if (existsSync(configPath) || existsSync(dirname(configPath))) return true;
  if (p === 'win32' && localFolders('Packages', /claude/i).length) return true;
  if (p === 'darwin') return existsSync('/Applications/Claude.app');
  if (p === 'win32') {
    const lad = process.env['LOCALAPPDATA'] || '';
    const candidates = [
      join(lad, 'AnthropicClaude', 'claude.exe'),
      join(lad, 'Programs', 'claude', 'Claude.exe'),
      join(lad, 'Programs', 'AnthropicClaude', 'claude.exe'),
    ];
    if (candidates.some(c => c && existsSync(c))) return true;
    // Squirrel installs the exe under %LOCALAPPDATA%\AnthropicClaude\app-<version>\
    try {
      const base = join(lad, 'AnthropicClaude');
      if (existsSync(base) && readdirSync(base).some(d => /^app-/i.test(d))) return true;
    } catch { /* ignore */ }
    return false;
  }
  return existsSync(join(homedir(), '.config', 'Claude'));
}

/**
 * Where Claude Desktop reads its config on Windows, the one in use first. Three folders are possible:
 *   %LOCALAPPDATA%\\Claude-Data\\claude_<id>\\                          Anthropic's installer since November 2026
 *   %LOCALAPPDATA%\\Packages\\Claude_<id>\\LocalCache\\Roaming\\Claude\\   Microsoft Store, and Anthropic's installer before that
 *   %APPDATA%\\Claude\\                                              the older installer
 * Claude ignores the ones it does not use, without a message, so every folder that exists gets the entry.
 * https://claude.com/docs/cowork/changelog
 */
function windowsClaudeConfigPaths(appData: string): string[] {
  const packaged = localFolders('Packages', /claude/i).map((d) => join(d, 'LocalCache', 'Roaming', 'Claude'));
  const folders = [
    ...localFolders('Claude-Data', /claude/i),
    ...packaged.filter((d) => existsSync(d) || existsSync(dirname(d))),
    join(appData, 'Claude'),
  ];
  return folders.map((d) => join(d, 'claude_desktop_config.json'));
}

/** OpenCode reads opencode.json or opencode.jsonc from ~/.config/opencode on every platform. */
function openCodeConfigPath(): string {
  const dir = join((process.env['XDG_CONFIG_HOME'] || '').trim() || join(homedir(), '.config'), 'opencode');
  return join(dir, !existsSync(join(dir, 'opencode.json')) && existsSync(join(dir, 'opencode.jsonc')) ? 'opencode.jsonc' : 'opencode.json');
}

export function detectClients(): DetectedClient[] {
  const home = homedir();
  const p = process.platform;
  const appData = process.env['APPDATA'] || join(home, 'AppData', 'Roaming');
  const [claudeDesktopConfig, ...otherClaudeConfigs] =
    p === 'win32'
      ? (windowsClaudeConfigPaths(appData) as [string, ...string[]])
      : p === 'darwin'
      ? [join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')]
      : [join(home, '.config', 'Claude', 'claude_desktop_config.json')];

  const clients: DetectedClient[] = [
    {
      id: 'claude-desktop',
      name: 'Claude Desktop',
      detected: false,
      configPath: claudeDesktopConfig!,
      olderConfigPaths: otherClaudeConfigs,
      configKey: 'mcpServers',
      writeMethod: 'json-mcpServers',
      requiresRestart: true,
      note: 'Quit Claude Desktop fully (on Windows, right-click its tray icon and choose Quit), then open it again.',
    },
    {
      id: 'cursor',
      name: 'Grok Build (Cursor)',
      detected: false,
      // Renamed from Cursor on 30 November 2026, same file: ~/.cursor/mcp.json on every platform
      // (Windows too: C:\Users\<user>\.cursor\mcp.json), NOT %APPDATA%\Cursor.
      configPath: join(home, '.cursor', 'mcp.json'),
      configKey: 'mcpServers',
      writeMethod: 'json-mcpServers',
      requiresRestart: true,
      note: 'Quit the app and open it again to activate.',
    },
    {
      id: 'vscode',
      name: 'VS Code and Copilot CLI (GitHub Copilot)',
      detected: false,
      // Global user config → works in every workspace (was project-only .vscode/mcp.json, which
      // depended on where setup was run). Cross-platform via vscodeUserConfigPath().
      configPath: vscodeUserConfigPath(),
      configKey: 'servers',
      writeMethod: 'json-servers',
      requiresRestart: false,
      note: 'Restart VS Code. In Copilot Chat, NowAIKit is in the tools list.',
    },
    {
      id: 'windsurf',
      name: 'Devin Desktop (Windsurf)',
      detected: false,
      configPath: windsurfConfigPath(),
      olderConfigPaths: [join(home, '.codeium', 'windsurf', 'mcp_config.json')],
      configKey: 'mcpServers',
      writeMethod: 'json-mcpServers',
      requiresRestart: true,
      note: 'Restart Devin Desktop to activate.',
    },
    {
      id: 'continue',
      name: 'Continue.dev',
      detected: false,
      // One YAML file per server, in the folder Continue reads for every workspace.
      configPath: join(home, '.continue', 'mcpServers', 'nowaikit.yaml'),
      configKey: 'mcpServers',
      writeMethod: 'yaml-continue',
      requiresRestart: false,
      note: 'Continue.dev will pick up the change automatically.',
    },
    {
      id: 'antigravity',
      name: 'Antigravity (Google)',
      detected: false,
      // The app, the IDE and the `agy` command share this file on every platform. https://antigravity.google/docs/mcp
      configPath: join(home, '.gemini', 'config', 'mcp_config.json'),
      olderConfigPaths: [join(home, '.gemini', 'antigravity', 'mcp_config.json')],
      configKey: 'mcpServers',
      writeMethod: 'json-mcpServers',
      requiresRestart: true,
      note: 'Restart Antigravity to activate.',
    },
    {
      id: 'cline',
      name: 'Cline',
      detected: false,
      configPath: clineConfigPath(),
      olderConfigPaths: [olderClineConfigPath()],
      configKey: 'mcpServers',
      writeMethod: 'json-mcpServers',
      requiresRestart: false,
      note: 'Cline picks up the change automatically.',
    },
    {
      id: 'gemini-cli',
      name: 'Gemini CLI',
      detected: false,
      // Global settings ~/.gemini/settings.json (mcpServers). Project .gemini/settings.json also works.
      configPath: join(home, '.gemini', 'settings.json'),
      configKey: 'mcpServers',
      writeMethod: 'json-mcpServers',
      requiresRestart: true,
      note: 'Restart the Gemini CLI session to load the server.',
    },
    {
      id: 'claude-code',
      name: 'Claude Code (CLI)',
      detected: false,
      configPath: join((process.env['CLAUDE_CONFIG_DIR'] || '').trim() || home, '.claude.json'),
      configKey: 'mcpServers',
      writeMethod: 'command',
      requiresRestart: false,
      note: 'Start a new Claude Code session, in any folder, to use it.',
    },
    {
      id: 'codex',
      name: 'Codex and ChatGPT desktop',
      detected: false,
      // The Codex CLI, its editor extension and the ChatGPT desktop app all read this one file.
      configPath: join((process.env['CODEX_HOME'] || '').trim() || join(home, '.codex'), 'config.toml'),
      configKey: 'mcp_servers',
      writeMethod: 'toml-codex',
      requiresRestart: true,
      note: 'Start Codex or the ChatGPT app again to load it. For ChatGPT on the web, add https://mcp.nowaikit.com/mcp under Plugins.',
    },
    {
      id: 'lmstudio',
      name: 'LM Studio',
      detected: false,
      configPath: join(home, '.lmstudio', 'mcp.json'),
      configKey: 'mcpServers',
      writeMethod: 'json-mcpServers',
      requiresRestart: false,
      note: 'Switch NowAIKit on under Program in LM Studio.',
    },
    {
      id: 'kiro',
      name: 'Kiro',
      detected: false,
      configPath: join(home, '.kiro', 'settings', 'mcp.json'),
      configKey: 'mcpServers',
      writeMethod: 'json-mcpServers',
      requiresRestart: false,
      note: 'Kiro reconnects its servers when the file changes.',
    },
    {
      id: 'junie',
      name: 'Junie (JetBrains)',
      detected: false,
      configPath: join(home, '.junie', 'mcp', 'mcp.json'),
      configKey: 'mcpServers',
      writeMethod: 'json-mcpServers',
      requiresRestart: true,
      note: 'Start Junie again to load it. In the JetBrains AI Assistant, use Settings, Tools, AI Assistant, MCP.',
    },
    {
      id: 'opencode',
      name: 'OpenCode',
      detected: false,
      configPath: openCodeConfigPath(),
      configKey: 'mcp',
      writeMethod: 'json-opencode',
      requiresRestart: true,
      note: 'Start OpenCode again to load it.',
    },
    ...(p === 'win32' ? [{
      id: 'visual-studio',
      name: 'Visual Studio (GitHub Copilot)',
      detected: false,
      // For every solution of this user. https://learn.microsoft.com/visualstudio/ide/mcp-servers
      configPath: join(home, '.mcp.json'),
      configKey: 'servers',
      writeMethod: 'json-mcpServers' as const,
      requiresRestart: false,
      note: 'In Copilot Chat choose Agent, open Tools and switch NowAIKit on.',
    }] : []),
    {
      id: 'dotenv',
      name: 'Generate .env file only',
      detected: true,
      configPath: join(process.cwd(), '.env'),
      configKey: '',
      writeMethod: 'env',
      requiresRestart: false,
      note: 'Set SERVICENOW_INSTANCE_URL and credentials in the generated .env file.',
    },
  ];

  // A client counts as installed when its app, its command or a folder only it creates is there.
  const folder = (...parts: string[]) => existsSync(join(home, ...parts));
  const installed: Record<string, () => boolean> = {
    'claude-desktop': () => claudeDesktopDetected(claudeDesktopConfig!),
    cursor: () => folder('.cursor') || appExists(['Grok Build.app', 'Cursor.app'], [join('cursor', 'Cursor.exe')], 'cursor'),
    vscode: () => appExists(['Visual Studio Code.app'], [join('Microsoft VS Code', 'Code.exe')], 'code') || which('copilot'),
    windsurf: () =>
      existsSync(dirname(windsurfConfigPath())) || folder('.codeium', 'windsurf') ||
      appExists(['Devin.app', 'Windsurf.app'], [join('Devin', 'Devin.exe'), join('windsurf', 'Windsurf.exe')], 'devin-desktop'),
    continue: () => folder('.continue'),
    antigravity: () =>
      folder('.gemini', 'config') || folder('.gemini', 'antigravity') || which('agy') ||
      appExists(['Antigravity.app', 'Antigravity IDE.app'], [join('Antigravity', 'Antigravity.exe')], 'antigravity'),
    cline: () => existsSync(clineConfigPath()) || folder('.cline') || existsSync(dirname(olderClineConfigPath())),
    // Not the ~/.gemini folder alone: Antigravity creates that too.
    'gemini-cli': () => folder('.gemini', 'settings.json') || which('gemini'),
    'claude-code': () => which('claude'),
    codex: () =>
      existsSync(dirname(clients.find((c) => c.id === 'codex')!.configPath)) || which('codex') ||
      localFolders('Packages', /^OpenAI\.(Codex|ChatGPT)/i).length > 0 ||
      appExists(['ChatGPT.app', 'Codex.app'], [join('ChatGPT', 'ChatGPT.exe')], 'chatgpt'),
    lmstudio: () => folder('.lmstudio') || appExists(['LM Studio.app'], [join('LM Studio', 'LM Studio.exe')], 'lm-studio'),
    kiro: () => folder('.kiro') || appExists(['Kiro.app'], [join('Kiro', 'Kiro.exe')], 'kiro'),
    junie: () => folder('.junie') || which('junie'),
    opencode: () => existsSync(dirname(openCodeConfigPath())) || which('opencode'),
    'visual-studio': () => appExists([], [join('Microsoft Visual Studio', '18'), join('Microsoft Visual Studio', '2022')], ''),
  };
  // The most used first, the rest in the order above.
  const first = ['claude-desktop', 'claude-code', 'codex', 'vscode', 'cursor', 'antigravity'];
  const place = (id: string) => (first.includes(id) ? first.indexOf(id) : first.length);
  return clients
    .map((c) => (installed[c.id] ? { ...c, detected: installed[c.id]!() } : c))
    .sort((a, b) => place(a.id) - place(b.id));
}
