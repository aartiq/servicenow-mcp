/**
 * Config writers — each writer knows how to inject nowaikit into a specific AI client.
 */
import { readFileSync, mkdirSync, existsSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { execFileSync } from 'child_process';
import { writeSecretFile, type InstanceConfig } from '../config-store.js';
import { copilotMcpConfigPath, type DetectedClient } from '../detect-clients.js';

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
  // tools). search_tools + dynamic execution still reach every one of the 500+ tools on demand.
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

/** Read + merge JSON config, creating it if needed. */
function mergeJsonConfig(path: string, key: string, entry: Record<string, unknown>): void {
  const dir = dirname(path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

  let existing: Record<string, unknown> = {};
  if (existsSync(path)) {
    try {
      existing = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    } catch {
      existing = {};
    }
  }

  if (!existing[key] || typeof existing[key] !== 'object') {
    existing[key] = {};
  }
  (existing[key] as Record<string, unknown>)['nowaikit'] = entry;
  // The entry carries the instance password or client secret: keep the file owner-only.
  writeSecretFile(path, JSON.stringify(existing, null, 2));
}

/** Write to any client that uses `mcpServers` JSON key. */
function writeMcpServersJson(client: DetectedClient, instance: InstanceConfig): WriteResult {
  const entry = {
    command: 'node',
    args: [serverPath()],
    env: buildEnvBlock(instance),
  };
  try {
    mergeJsonConfig(client.configPath, 'mcpServers', entry);
    const written = [client.configPath];
    if (client.olderConfigPath && existsSync(dirname(client.olderConfigPath))) {
      mergeJsonConfig(client.olderConfigPath, 'mcpServers', entry);
      written.push(client.olderConfigPath);
    }
    return { success: true, message: `Written to ${written.join(' and ')}` };
  } catch (err) {
    return { success: false, message: `Failed to write ${client.configPath}: ${err}` };
  }
}

/**
 * Write to VS Code. Current VS Code reads the Copilot user file ($COPILOT_HOME/mcp-config.json or
 * ~/.copilot/mcp-config.json, `mcpServers` key). Older VS Code reads the profile mcp.json (`servers`
 * key), so that one is updated too. Both entries are stdio.
 */
function writeVsCodeJson(client: DetectedClient, instance: InstanceConfig): WriteResult {
  const entry = {
    type: 'stdio',
    command: 'node',
    args: [serverPath()],
    env: buildEnvBlock(instance),
  };
  const native = copilotMcpConfigPath();
  const written: string[] = [];
  const failed: string[] = [];
  try {
    mergeJsonConfig(native, 'mcpServers', entry);
    written.push(native);
  } catch (err) {
    failed.push(`${native}: ${err}`);
  }
  if (client.configPath && client.configPath !== native) {
    try {
      mergeJsonConfig(client.configPath, 'servers', entry);
      written.push(client.configPath);
    } catch (err) {
      failed.push(`${client.configPath}: ${err}`);
    }
  }
  if (written.length === 0) return { success: false, message: `Failed to write VS Code config: ${failed.join('; ')}` };
  return { success: true, message: `Written to ${written.join(' and ')}` };
}

/**
 * Write Continue's MCP block: a YAML file of its own, so nothing the user wrote is touched. Values are
 * JSON strings, which YAML reads as double-quoted scalars, so no password can break the file.
 */
function writeContinueYaml(client: DetectedClient, instance: InstanceConfig): WriteResult {
  const q = (v: string) => JSON.stringify(v);
  const yaml = [
    'name: NowAIKit',
    'version: 1.0.0',
    'schema: v1',
    'mcpServers:',
    '  - name: NowAIKit',
    '    type: stdio',
    '    command: node',
    '    args:',
    `      - ${q(serverPath())}`,
    '    env:',
    ...Object.entries(buildEnvBlock(instance)).map(([k, v]) => `      ${k}: ${q(v)}`),
    '',
  ].join('\n');
  try {
    mkdirSync(dirname(client.configPath), { recursive: true });
    writeSecretFile(client.configPath, yaml);
    return { success: true, message: `Written to ${client.configPath}` };
  } catch (err) {
    return { success: false, message: `Failed to write ${client.configPath}: ${err}` };
  }
}

/** Characters cmd.exe treats specially even inside an argument (it expands %VAR% and splits on quotes). */
const CMD_UNSAFE = /["%^&|<>!\r\n]/;

/**
 * Arguments for `claude mcp add`, as an array. Values are never joined into a shell string, so a
 * password with a space, `$`, `;` or a backtick is passed through as one literal argument.
 */
export function claudeMcpAddArgs(instance: InstanceConfig, server: string = serverPath()): string[] {
  const args = ['mcp', 'add', 'nowaikit', 'node', server];
  for (const [k, v] of Object.entries(buildEnvBlock(instance))) args.push('--env', `${k}=${v}`);
  return args;
}

/** Run `claude mcp add` for Claude Code. */
function writeClaudeCode(_client: DetectedClient, instance: InstanceConfig): WriteResult {
  const args = claudeMcpAddArgs(instance);
  try {
    if (process.platform === 'win32') {
      // `claude` is a .cmd shim on Windows, which Node only runs through cmd.exe. cmd re-parses the
      // line, so values it could reinterpret are not passed at all.
      if (args.some((a) => CMD_UNSAFE.test(a))) {
        return {
          success: false,
          message: 'A value (usually the password) contains characters cmd.exe cannot pass safely. Add the server by hand: run `claude mcp add nowaikit node <path to dist/server.js>` with the --env values from `nowaikit setup`, or use a JSON-configured client.',
        };
      }
      execFileSync('claude', args.map((a) => (/[\s]/.test(a) ? `"${a}"` : a)), { stdio: 'pipe', shell: true });
    } else {
      execFileSync('claude', args, { stdio: 'pipe' });
    }
    return { success: true, message: 'Added via `claude mcp add nowaikit`' };
  } catch (err) {
    // The failed command line is part of the error text, and it contains the credentials.
    const reason = (err as { code?: string })?.code === 'ENOENT' ? 'the `claude` command was not found' : 'the command exited with an error';
    return { success: false, message: `claude mcp add failed: ${reason}` };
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

/**
 * Clients with no writable config file (e.g. ChatGPT desktop): MCP is added in the
 * app's own UI. Print the exact STDIO details for the user to paste in.
 */
function printManualInstructions(_client: DetectedClient, instance: InstanceConfig): WriteResult {
  const env = buildEnvBlock(instance);
  const envLines = Object.entries(env).map(([k, v]) => `      ${k} = ${v}`).join('\n');
  const msg = [
    'ChatGPT has no config file — add the server in its UI:',
    '  Settings → Connectors (Developer mode) → MCP servers → Add → STDIO',
    '  Name:    nowaikit',
    '  Command: node',
    `  Args:    ${serverPath()}`,
    '  Environment variables:',
    envLines,
  ].join('\n');
  return { success: true, message: msg };
}

/** Write to the appropriate config based on client type. */
export function writeClientConfig(client: DetectedClient, instance: InstanceConfig): WriteResult {
  switch (client.writeMethod) {
    case 'json-mcpServers':
      return writeMcpServersJson(client, instance);
    case 'yaml-continue':
      return writeContinueYaml(client, instance);
    case 'json-servers':
      return writeVsCodeJson(client, instance);
    case 'command':
      return writeClaudeCode(client, instance);
    case 'env':
      return writeDotEnv(client, instance);
    case 'manual':
      return printManualInstructions(client, instance);
    default:
      return { success: false, message: `Unknown write method: ${client.writeMethod}` };
  }
}
