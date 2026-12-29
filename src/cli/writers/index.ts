/**
 * Config writers: each writer knows how to inject nowaikit into a specific AI client.
 */
import { readFileSync, mkdirSync, existsSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { execFileSync } from 'child_process';
import { writeSecretFile, type InstanceConfig } from '../config-store.js';
import { copilotMcpConfigPath, detectClients, type DetectedClient } from '../detect-clients.js';

export interface WriteResult {
  success: boolean;
  message: string;
}

/** Build the env block that goes into any JSON-based MCP config. */
function buildEnvBlock(instance: InstanceConfig): Record<string, string> {
  const env: Record<string, string> = {
    SERVICENOW_INSTANCE_URL: instance.instanceUrl,
    SERVICENOW_AUTH_METHOD: instance.authMethod,
    WRITE_ENABLED: instance.writeEnabled ? 'true' : 'false',
    SCRIPTING_ENABLED: instance.scriptingEnabled ? 'true' : 'false',
    CMDB_WRITE_ENABLED: instance.cmdbWriteEnabled ? 'true' : 'false',
    ATF_ENABLED: instance.atfEnabled ? 'true' : 'false',
    MCP_TOOL_PACKAGE: instance.toolPackage || 'full',
  };
  // Expose the full catalog lazily by default: advertise a small core + search_tools so the
  // tool list stays well under client caps (e.g. Claude cloud tasks limit an MCP server to 500
  // tools). search_tools + dynamic execution still reach every one of the 600+ tools on demand.
  // Role packages are already small, so they stay eager (no discovery override).
  if ((instance.toolPackage || 'full').toLowerCase() === 'full') {
    env['MCP_TOOL_DISCOVERY'] = 'lean';
  }
  if (instance.authMethod === 'basic') {
    env['SERVICENOW_BASIC_USERNAME'] = instance.username || '';
    env['SERVICENOW_BASIC_PASSWORD'] = instance.password || '';
  } else {
    env['SERVICENOW_OAUTH_CLIENT_ID'] = instance.clientId || '';
    env['SERVICENOW_OAUTH_CLIENT_SECRET'] = instance.clientSecret || '';
    env['SERVICENOW_OAUTH_USERNAME'] = instance.username || '';
    env['SERVICENOW_OAUTH_PASSWORD'] = instance.password || '';
  }
  if (instance.authMode && instance.authMode !== 'service-account') {
    env['SERVICENOW_AUTH_MODE'] = instance.authMode;
  }
  env['NOW_ASSIST_ENABLED'] = instance.nowAssistEnabled ? 'true' : 'false';
  if (instance.group) {
    env['SN_INSTANCE_GROUP'] = instance.group;
  }
  if (instance.environment) {
    env['SN_INSTANCE_ENVIRONMENT'] = instance.environment;
  }
  return env;
}

/** Absolute path to the compiled server entry point. */
function serverPath(): string {
  // dist/server.js relative to project root (where package.json lives)
  // Use fileURLToPath to handle Windows drive letters correctly (avoids /C:/... issue)
  const pkgDir = fileURLToPath(new URL('../../../', import.meta.url)).replace(/[\\/]$/, '');
  return join(pkgDir, 'dist', 'server.js');
}

/** The program an AI client starts. The desktop app passes its own when the computer has no Node.js. */
export interface ServerProgram {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

function serverEntry(instance: InstanceConfig, program?: ServerProgram): { command: string; args: string[]; env: Record<string, string> } {
  return {
    command: program?.command ?? 'node',
    args: program?.args ?? [serverPath()],
    env: { ...buildEnvBlock(instance), ...program?.env },
  };
}

const reason = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Remove comments and trailing commas (both allowed by VS Code and others) without touching strings. */
export function plainJson(text: string): string {
  return text
    .replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, (m) => (m[0] === '"' ? m : ' '))
    .replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, (m) => (m[0] === '"' ? m : ''));
}

/**
 * Read + merge JSON config, creating it if needed. A file that cannot be read as JSON is left alone:
 * it holds the user's other servers. One with comments is read, and a copy is kept beside it because
 * the comments cannot be written back.
 */
function mergeJsonConfig(path: string, key: string, entry: Record<string, unknown>): void {
  const dir = dirname(path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

  let existing: Record<string, unknown> = {};
  const raw = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const text = raw.replace(/^\uFEFF/, '');
  if (text.trim()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      try {
        parsed = JSON.parse(plainJson(text));
      } catch {
        throw new Error('the file is not valid JSON, so nothing was changed. Correct it and run setup again');
      }
      writeSecretFile(`${path}.before-nowaikit`, raw);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('the file does not hold a JSON object, so nothing was changed. Correct it and run setup again');
    }
    existing = parsed as Record<string, unknown>;
  }

  if (!existing[key] || typeof existing[key] !== 'object') {
    existing[key] = {};
  }
  (existing[key] as Record<string, unknown>)['nowaikit'] = entry;
  // The entry carries the instance password or client secret: keep the file owner-only.
  writeSecretFile(path, JSON.stringify(existing, null, 2));
}

/** Write to any client that keeps its servers in a JSON map (`mcpServers`, or `servers` in Visual Studio). */
function writeMcpServersJson(client: DetectedClient, instance: InstanceConfig, program?: ServerProgram): WriteResult {
  const entry = serverEntry(instance, program);
  try {
    mergeJsonConfig(client.configPath, client.configKey, entry);
    const written = [client.configPath];
    for (const older of client.olderConfigPaths ?? []) {
      if (!existsSync(dirname(older))) continue;
      // The client may no longer read this one, so a broken file here is no reason to report a failure.
      try { mergeJsonConfig(older, client.configKey, entry); written.push(older); } catch { /* left as it was */ }
    }
    return { success: true, message: `Written to ${written.join(' and ')}` };
  } catch (err) {
    return { success: false, message: `Could not update ${client.configPath}: ${reason(err)}` };
  }
}

/**
 * Write to VS Code. Current VS Code reads the Copilot user file ($COPILOT_HOME/mcp-config.json or
 * ~/.copilot/mcp-config.json, `mcpServers` key). Older VS Code reads the profile mcp.json (`servers`
 * key), so that one is updated too. Both entries are stdio.
 */
function writeVsCodeJson(client: DetectedClient, instance: InstanceConfig, program?: ServerProgram): WriteResult {
  const entry = {
    type: 'stdio',
    ...serverEntry(instance, program),
  };
  const native = copilotMcpConfigPath();
  const written: string[] = [];
  const failed: string[] = [];
  try {
    // `tools` is part of the format Copilot documents for this file.
    mergeJsonConfig(native, 'mcpServers', { ...entry, tools: ['*'] });
    written.push(native);
  } catch (err) {
    failed.push(`${native}: ${reason(err)}`);
  }
  if (client.configPath && client.configPath !== native) {
    try {
      mergeJsonConfig(client.configPath, 'servers', entry);
      written.push(client.configPath);
    } catch (err) {
      failed.push(`${client.configPath}: ${reason(err)}`);
    }
  }
  if (written.length === 0) return { success: false, message: `Could not update the VS Code config: ${failed.join('; ')}` };
  return { success: true, message: `Written to ${written.join(' and ')}` };
}

/** OpenCode has its own shape: one command list, and `environment` instead of `env`. */
function writeOpenCodeJson(client: DetectedClient, instance: InstanceConfig, program?: ServerProgram): WriteResult {
  const { command, args, env } = serverEntry(instance, program);
  try {
    mergeJsonConfig(client.configPath, client.configKey, {
      type: 'local', command: [command, ...args], environment: env, enabled: true,
    });
    return { success: true, message: `Written to ${client.configPath}` };
  } catch (err) {
    return { success: false, message: `Could not update ${client.configPath}: ${reason(err)}` };
  }
}

/**
 * Write Continue's MCP block: a YAML file of its own, so nothing the user wrote is touched. Values are
 * JSON strings, which YAML reads as double-quoted scalars, so no password can break the file.
 */
function writeContinueYaml(client: DetectedClient, instance: InstanceConfig, program?: ServerProgram): WriteResult {
  const q = (v: string) => JSON.stringify(v);
  const { command, args, env } = serverEntry(instance, program);
  const yaml = [
    'name: NowAIKit',
    'version: 1.0.0',
    'schema: v1',
    'mcpServers:',
    '  - name: NowAIKit',
    '    type: stdio',
    `    command: ${q(command)}`,
    '    args:',
    ...args.map((a) => `      - ${q(a)}`),
    '    env:',
    ...Object.entries(env).map(([k, v]) => `      ${k}: ${q(v)}`),
    '',
  ].join('\n');
  try {
    mkdirSync(dirname(client.configPath), { recursive: true });
    writeSecretFile(client.configPath, yaml);
    return { success: true, message: `Written to ${client.configPath}` };
  } catch (err) {
    return { success: false, message: `Could not update ${client.configPath}: ${reason(err)}` };
  }
}

/** Characters cmd.exe treats specially even inside an argument (it expands %VAR% and splits on quotes). */
const CMD_UNSAFE = /["%^&|<>!\r\n]/;

/**
 * Arguments for `claude mcp add`, as an array. The user scope makes NowAIKit available in every folder;
 * the default scope is only the folder setup was run in. Values are never joined into a shell string, so a
 * password with a space, `$`, `;` or a backtick is passed through as one literal argument.
 */
export function claudeMcpAddArgs(instance: InstanceConfig, program?: ServerProgram): string[] {
  const entry = serverEntry(instance, program);
  const args = ['mcp', 'add', '--scope', 'user', 'nowaikit', entry.command, ...entry.args];
  for (const [k, v] of Object.entries(entry.env)) args.push('--env', `${k}=${v}`);
  return args;
}

function startsDirectly(program: string): boolean {
  try { execFileSync(program, ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
}

/** Run `claude mcp add` for Claude Code, replacing an entry from an earlier setup. */
function writeClaudeCode(_client: DetectedClient, instance: InstanceConfig, program?: ServerProgram): WriteResult {
  const args = claudeMcpAddArgs(instance, program);
  // On Windows Claude Code is a program (claude.exe), which Node starts directly, or with npm a .cmd shim that
  // only runs through cmd.exe. cmd re-parses the line, so values it could reinterpret are not passed at all.
  const exe = process.platform === 'win32' && startsDirectly('claude.exe');
  const windows = process.platform === 'win32' && !exe;
  if (windows && args.some((a) => CMD_UNSAFE.test(a))) {
    return {
      success: false,
      message: 'A value (usually the password) contains characters cmd.exe cannot pass safely. Add the server by hand: run `claude mcp add --scope user nowaikit node <path to dist/server.js>` with the --env values from `nowaikit setup`, or use a JSON-configured client.',
    };
  }
  const claude = (a: string[]) => windows
    ? execFileSync('claude', a.map((v) => (/[\s]/.test(v) ? `"${v}"` : v)), { stdio: 'pipe', shell: true })
    : execFileSync(exe ? 'claude.exe' : 'claude', a, { stdio: 'pipe' });
  try {
    // `mcp add` refuses a name that exists, and an entry for this folder wins over the one for every folder.
    for (const scope of ['user', 'local']) {
      try { claude(['mcp', 'remove', '--scope', scope, 'nowaikit']); } catch { /* there was none */ }
    }
    claude(args);
    return { success: true, message: 'Added for every folder via `claude mcp add nowaikit`' };
  } catch (err) {
    // The failed command line is part of the error text, and it contains the credentials.
    const why = (err as { code?: string })?.code === 'ENOENT' ? 'the `claude` command was not found' : 'the command exited with an error';
    return { success: false, message: `claude mcp add failed: ${why}` };
  }
}

/** Write a .env file. */
function writeDotEnv(client: DetectedClient, instance: InstanceConfig): WriteResult {
  const env = buildEnvBlock(instance);
  const lines = Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n');
  try {
    writeSecretFile(client.configPath, lines + '\n');
    return { success: true, message: `Written to ${client.configPath}` };
  } catch (err) {
    return { success: false, message: `Failed to write .env: ${err}` };
  }
}

/** A `[table]` or `[[array of tables]]` header line, with its dotted name. */
const TOML_HEADER = /^\s*\[{1,2}\s*([^\]]+?)\s*\]{1,2}\s*(?:#.*)?$/;
const tomlName = (raw: string): string => raw.replace(/["']/g, '').replace(/\s*\.\s*/g, '.');

/**
 * Put our server into Codex's config.toml and leave every other line as it was, comments included.
 * Only our own table and its env table are replaced: approvals the user gave to single tools
 * (`[mcp_servers.nowaikit.tools.*]`) stay.
 */
export function mergeCodexToml(text: string, command: string, args: string[], env: Record<string, string>): string {
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const kept: string[] = [];
  let ours = false;
  let table = '';
  for (const line of text.split(/\r?\n/)) {
    const header = TOML_HEADER.exec(line);
    if (header) {
      table = tomlName(header[1]!);
      ours = table === 'mcp_servers.nowaikit' || table === 'mcp_servers.nowaikit.env';
    } else if (!ours) {
      // The same server written another way (one line, or dotted keys) cannot sit next to our table.
      const key = tomlName(/^\s*([\w."' -]+?)\s*=/.exec(line)?.[1] ?? '');
      const full = table ? `${table}.${key}` : key;
      if (key && (full === 'mcp_servers' || /^mcp_servers\.nowaikit(\.(?!tools\.)|$)/.test(full))) {
        throw new Error('NowAIKit is already in this file in a form setup cannot change safely, so nothing was changed. Remove that line and run setup again');
      }
    }
    if (!ours) kept.push(line);
  }
  const q = (v: string) => JSON.stringify(v).replace(/\u007f/g, '\\u007F');
  const block = [
    '[mcp_servers.nowaikit]',
    `command = ${q(command)}`,
    `args = [${args.map(q).join(', ')}]`,
    '',
    '[mcp_servers.nowaikit.env]',
    ...Object.entries(env).map(([k, v]) => `${k} = ${q(v)}`),
    '',
  ];
  const before = kept.join(newline).trimEnd();
  return (before ? before + newline + newline : '') + block.join(newline);
}

function writeCodexToml(client: DetectedClient, instance: InstanceConfig, program?: ServerProgram): WriteResult {
  try {
    mkdirSync(dirname(client.configPath), { recursive: true });
    const text = existsSync(client.configPath) ? readFileSync(client.configPath, 'utf8').replace(/^\uFEFF/, '') : '';
    const { command, args, env } = serverEntry(instance, program);
    writeSecretFile(client.configPath, mergeCodexToml(text, command, args, env));
    return { success: true, message: `Written to ${client.configPath}` };
  } catch (err) {
    return { success: false, message: `Could not update ${client.configPath}: ${reason(err)}` };
  }
}

/** Write to the appropriate config based on client type. */
export function writeClientConfig(client: DetectedClient, instance: InstanceConfig, program?: ServerProgram): WriteResult {
  switch (client.writeMethod) {
    case 'json-mcpServers':
      return writeMcpServersJson(client, instance, program);
    case 'yaml-continue':
      return writeContinueYaml(client, instance, program);
    case 'json-servers':
      return writeVsCodeJson(client, instance, program);
    case 'command':
      return writeClaudeCode(client, instance, program);
    case 'env':
      return writeDotEnv(client, instance);
    case 'json-opencode':
      return writeOpenCodeJson(client, instance, program);
    case 'toml-codex':
      return writeCodexToml(client, instance, program);
    default:
      return { success: false, message: `Unknown write method: ${client.writeMethod}` };
  }
}

export interface InstallResult extends WriteResult {
  id: string;
  name: string;
  note?: string;
}

/** The AI clients setup can write to, for a screen that lets the user pick. */
export function installableClients(): Array<{ id: string; name: string; detected: boolean }> {
  return detectClients().filter((c) => c.id !== 'dotenv').map(({ id, name, detected }) => ({ id, name, detected }));
}

/** Put NowAIKit into each chosen client. Used by the desktop app and its web version. */
export function installIntoClients(instance: InstanceConfig, ids: string[], program?: ServerProgram): InstallResult[] {
  return detectClients().filter((c) => c.id !== 'dotenv' && ids.includes(c.id)).map((c) => {
    const result = writeClientConfig(c, instance, program);
    return { id: c.id, name: c.name, ...result, ...(result.success && c.note ? { note: c.note } : {}) };
  });
}
