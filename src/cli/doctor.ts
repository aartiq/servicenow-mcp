/**
 * `nowaikit doctor`: one command that checks everything a working setup needs and says how to fix
 * whatever is wrong. It uses the same instance loader and client as the MCP server, so what it reports
 * is what Claude, Cursor or VS Code will actually get.
 */
import chalk from 'chalk';
import { existsSync, readFileSync } from 'fs';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { VERSION } from '../utils/version.js';
import { copilotMcpConfigPath, detectClients } from './detect-clients.js';
import { plainJson } from './writers/index.js';
import { configureProxy, extraCaStatus, proxyStatus, readProxyEnv, type ProxyStatus } from '../utils/proxy.js';
import { runWithToolCall } from '../utils/call-context.js';
import { isAtfEnabled, isCmdbWriteEnabled, isScriptingEnabled, isWriteEnabled } from '../utils/permissions.js';
import type { AdvisoryCheck } from '../servicenow/release.js';
import { MIN_RECOMMENDED_SDK } from '../tools/fluent.js';
import { envFileResult, type EnvFileResult } from '../utils/env-file.js';

const execFileAsync = promisify(execFile);

export type CheckStatus = 'ok' | 'warn' | 'fail' | 'info';

export interface CheckResult {
  id: string;
  title: string;
  status: CheckStatus;
  detail: string;
  fix?: string;
}

export interface DoctorOptions {
  instance?: string;
  json?: boolean;
  /** Skip network calls to npm and the instance (used by tests). */
  offline?: boolean;
}

/**
 * ServiceNow's Basic auth restriction (Brazil, also seen on patched Australia): Basic auth API calls
 * keep working only for accounts on the allowlist once the default decision stops being "Maintain
 * current login". Says whether this connection would break.
 */
export function basicAuthCheck(input: {
  authMethod: string;
  props: Record<string, string>;
  roles: Set<string>;
  webServiceOnly: boolean;
  userName?: string;
}): CheckResult {
  const { props } = input;
  const enforce = props['glide.authenticate.basic_auth.restriction.enforce'];
  const active = props['glide.authenticate.basic_auth.restriction.active'];
  const decision = props['glide.authenticate.basic_auth.restriction.default_decision'] || '';
  const title = 'Basic auth restriction';
  if (enforce === undefined && active === undefined) {
    return { id: 'basic_auth', title, status: 'info', detail: 'not on this release (no glide.authenticate.basic_auth.restriction properties)' };
  }
  const mode = enforce === 'true' ? 'enforce mode' : 'tracking mode';
  if (input.authMethod !== 'basic') {
    return { id: 'basic_auth', title, status: 'ok', detail: `${mode}; this connection uses OAuth, so it is not affected` };
  }
  const allowedRoles = (props['glide.authenticate.basic_auth.allowed_roles'] || 'snc_basic_auth_api_access').split(',').map((r) => r.trim()).filter(Boolean);
  const allowedUsers = (props['glide.authenticate.basic_auth.allowed_users'] || '').split(',').map((u) => u.trim().toLowerCase()).filter(Boolean);
  const viaRole = allowedRoles.some((r) => input.roles.has(r));
  const viaUser = !!input.userName && allowedUsers.includes(input.userName.toLowerCase());
  const viaWsao = input.webServiceOnly && props['glide.authenticate.basic_auth.allow_wsao'] !== 'false';
  const maintained = /maintain current login/i.test(decision);
  if (viaRole || viaUser || viaWsao) {
    const why = viaRole ? `has ${allowedRoles.find((r) => input.roles.has(r))}` : viaUser ? 'is in glide.authenticate.basic_auth.allowed_users' : 'is a web service access only account';
    return { id: 'basic_auth', title, status: 'ok', detail: `${mode}; this Basic auth account ${why}, so it stays allowed` };
  }
  return {
    id: 'basic_auth', title, status: maintained ? 'warn' : 'fail',
    detail: maintained
      ? `${mode}; this connection uses Basic and will break when the default decision flips from "Maintain current login" (the account is not on the Basic auth allowlist)`
      : `${mode}; default decision "${decision || 'unknown'}" and this Basic auth account is not on the allowlist`,
    fix: 'Switch this instance to OAuth in `nowaikit setup` (recommended), or ask an admin to grant snc_basic_auth_api_access to the account.',
  };
}

/**
 * Known ServiceNow security advisories against the instance build tag. The fixed-build lists come from
 * secondary sources (the KB needs a login), so a build that is not listed gets "check the KB", not a verdict.
 */
export function advisoryChecks(checks: AdvisoryCheck[]): CheckResult[] {
  return checks.map((a) => ({
    id: `advisory_${a.id.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
    title: `${a.id} (${a.kb})`,
    status: a.status === 'listed_fixed' ? 'ok' : a.status === 'check_kb' ? 'warn' : 'info',
    detail: a.summary,
    fix: a.status === 'listed_fixed' ? undefined : `Look up your build in ${a.kb} on the ServiceNow Support portal (login needed). The fixed builds we know of, from secondary sources: ${a.fixed_builds}`,
  }));
}

/** Compare dotted versions. Returns -1, 0 or 1. */
export function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/, '').split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/, '').split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, ms = 8000): Promise<Response> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctl.signal, redirect: 'manual' });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Classify an unauthenticated probe of the instance REST API. A healthy instance answers 401 JSON;
 * a sleeping developer instance answers with an HTML page or a redirect to developer.servicenow.com.
 */
export function classifyProbe(status: number, contentType: string, body: string, location: string): { state: 'up' | 'hibernating' | 'down' | 'unexpected'; detail: string } {
  const text = body.slice(0, 4000).toLowerCase();
  if (/hibernat/.test(text) || /developer\.servicenow\.com/.test(location) || /instance\s+is\s+(asleep|sleeping)/.test(text)) {
    return { state: 'hibernating', detail: 'The instance is hibernating (developer instances sleep when unused).' };
  }
  if (status === 401 || status === 200) return { state: 'up', detail: 'up, REST API responding.' };
  if (status >= 300 && status < 400) return { state: 'unexpected', detail: `Redirected to ${location || 'another page'} (HTTP ${status}).` };
  if (status >= 500) return { state: 'down', detail: `Instance error (HTTP ${status}).` };
  if (/text\/html/.test(contentType)) return { state: 'unexpected', detail: `Got an HTML page instead of the REST API (HTTP ${status}).` };
  return { state: 'unexpected', detail: `Unexpected response (HTTP ${status}).` };
}

function nodeCheck(): CheckResult {
  const v = process.versions.node;
  const ok = compareVersions(v, '20.0.0') >= 0;
  return {
    id: 'node', title: 'Node.js', status: ok ? 'ok' : 'fail', detail: `v${v}`,
    fix: ok ? undefined : 'Install Node.js 20 or newer from https://nodejs.org (22 LTS recommended).',
  };
}

/**
 * Proxy and custom CA, as this process sees them. Behind a mandatory proxy the usual symptom is a
 * bare "fetch failed", and behind a TLS-inspecting one a certificate error: both are settings, not
 * NowAIKit faults, so say what is set and what to set.
 */
export function networkCheck(proxy: ProxyStatus, ca: { set: boolean; path?: string; exists?: boolean }): CheckResult {
  const parts: string[] = [];
  let status: CheckStatus = 'info';
  let fix: string | undefined;
  if (!proxy.configured) {
    parts.push('no proxy (HTTPS_PROXY is not set)');
  } else if (proxy.active) {
    parts.push(`proxy ${proxy.httpsProxy || proxy.httpProxy} (via ${proxy.via === 'undici' ? 'undici' : 'Node'})${proxy.noProxy ? `, NO_PROXY ${proxy.noProxy}` : ''}`);
    status = 'ok';
  } else {
    parts.push(`proxy ${proxy.httpsProxy || proxy.httpProxy} is set but not in use`);
    status = 'fail';
    fix = proxy.problem || 'Check the HTTPS_PROXY value.';
  }
  if (ca.set) {
    if (ca.exists) parts.push(`extra CA ${ca.path}`);
    else {
      parts.push(`NODE_EXTRA_CA_CERTS points at ${ca.path}, which does not exist`);
      status = 'fail';
      fix = 'Point NODE_EXTRA_CA_CERTS at your organisation\'s CA bundle (a PEM file). Node reads it once at startup.';
    }
  }
  return { id: 'network', title: 'Proxy and certificates', status, detail: parts.join('; '), fix };
}

/** The .env file in this folder, when there is one: names only, never values. */
export function envFileCheck(r: EnvFileResult | undefined): CheckResult[] {
  if (!r?.path) return [];
  const parts = [r.applied.length ? `read ${r.path} (${r.applied.length} setting${r.applied.length === 1 ? '' : 's'})` : `${r.path} added nothing new`];
  if (r.skippedConnection.length) parts.push('its connection settings were not used, because instances saved by `nowaikit setup` come first');
  if (r.refused.length) parts.push(`${r.refused.join(', ')} can only be set in the environment`);
  return [{ id: 'env_file', title: '.env file', status: 'info', detail: parts.join('; ') }];
}

async function versionCheck(offline?: boolean): Promise<CheckResult> {
  if (offline) return { id: 'version', title: 'NowAIKit version', status: 'info', detail: VERSION };
  try {
    const r = await fetchWithTimeout('https://registry.npmjs.org/nowaikit/latest', { headers: { Accept: 'application/json' } }, 5000);
    const latest = String(((await r.json()) as { version?: string }).version || '');
    if (!latest) throw new Error('no version');
    const cmp = compareVersions(VERSION, latest);
    return cmp >= 0
      ? { id: 'version', title: 'NowAIKit version', status: 'ok', detail: `${VERSION} (latest)` }
      : { id: 'version', title: 'NowAIKit version', status: 'warn', detail: `${VERSION}, latest is ${latest}`, fix: 'Run `nowaikit update`.' };
  } catch {
    return { id: 'version', title: 'NowAIKit version', status: 'info', detail: `${VERSION} (could not reach npm to compare)` };
  }
}

/** The server entry of a Continue MCP block (the YAML `nowaikit setup` writes, or a copy of clients/continue). */
function continueBlock(raw: string): { mcpServers: Record<string, unknown> } {
  const scalar = (s: string) => { const t = s.trim(); return t.startsWith('"') ? (JSON.parse(t) as string) : t; };
  const command = /^\s*command:\s*(.+)$/m.exec(raw)?.[1];
  if (!command) return { mcpServers: {} };
  const args = [...raw.matchAll(/^\s*-\s+(?!name:)(.+)$/gm)].map((m) => scalar(m[1]!));
  const env = Object.fromEntries([...raw.matchAll(/^\s*([A-Z][A-Z0-9_]+):\s*(.+)$/gm)].map((m) => [m[1]!, scalar(m[2]!)]));
  return { mcpServers: { nowaikit: { command: scalar(command), args, env } } };
}

/** Our server's entry in Codex's config.toml: only the plain strings and lists setup and `codex mcp add` write. */
function codexServers(raw: string): { mcp_servers: Record<string, Record<string, unknown>> } {
  const servers: Record<string, Record<string, unknown>> = {};
  let target: Record<string, unknown> | undefined;
  for (const line of raw.split(/\r?\n/)) {
    const header = /^\s*\[+\s*([^\]]+?)\s*\]+/.exec(line)?.[1]?.replace(/["']/g, '');
    if (header) {
      const [root, name, part, ...more] = header.split('.');
      const server = root === 'mcp_servers' && name ? (servers[name] ??= {}) : undefined;
      target = !server || more.length ? undefined : !part ? server : part === 'env' ? ((server.env ??= {}) as Record<string, unknown>) : undefined;
      continue;
    }
    const pair = /^\s*([\w-]+)\s*=\s*(.+?)\s*$/.exec(line);
    if (!pair || !target) continue;
    if (pair[1] === 'env' && pair[2]!.startsWith('{')) {
      target.env = Object.fromEntries([...pair[2]!.matchAll(/([\w-]+)\s*=\s*"((?:\\.|[^"\\])*)"/g)].map((m) => [m[1]!, m[2]!]));
      continue;
    }
    try { target[pair[1]!] = JSON.parse(pair[2]!.replace(/^'([^']*)'$/, (_, s: string) => JSON.stringify(s))); } catch { /* a value this check does not need */ }
  }
  return { mcp_servers: servers };
}

/** Find a nowaikit entry in an MCP client config and check that what it launches exists. */
export function inspectClientConfig(raw: string, configKey: string): { found: boolean; problem?: string; launch?: string; fullToolList?: boolean } {
  let json: any;
  try {
    // VS Code, Visual Studio and OpenCode allow comments in their file; the other clients do not.
    json = configKey === 'yaml' ? continueBlock(raw) : configKey === 'mcp_servers' ? codexServers(raw) : JSON.parse(configKey === 'servers' || configKey === 'mcp' ? plainJson(raw) : raw);
  } catch {
    return { found: false, problem: 'The config file is not valid JSON, so the client ignores every server in it.' };
  }
  const servers = json?.[configKey] || json?.mcpServers || json?.servers || {};
  const entry = Object.entries(servers).find(([k, v]) => /nowaikit|servicenow/i.test(k) || /nowaikit/i.test(JSON.stringify(v)));
  if (!entry) return { found: false };
  const e = entry[1] as { command?: string | string[]; args?: string[]; url?: string; serverUrl?: string; httpUrl?: string; env?: Record<string, string>; environment?: Record<string, string> };
  // OpenCode puts the program and its arguments in one list.
  const [command, ...rest] = Array.isArray(e.command) ? e.command : [e.command];
  const v = { command, args: [...rest.filter((a): a is string => !!a), ...(e.args || [])], url: e.url || e.serverUrl || e.httpUrl, env: e.env || e.environment };
  if (v.url) return { found: true, launch: v.url };
  const launch = [v.command, ...(v.args || [])].filter(Boolean).join(' ');
  const script = (v.args || []).find((a) => /\.(m?js|cjs)$/.test(a));
  if (script && !existsSync(script)) return { found: true, launch, problem: `It points at ${script}, which does not exist.` };
  // No discovery mode and no role package means the whole catalog is listed to the model every session.
  const env = v.env || {};
  const args = (v.args || []).join(' ');
  const fullToolList = !env.MCP_TOOL_DISCOVERY && !env.MCP_TOOL_PACKAGE && !env.SN_PERSONA && !/--lean|--package|--persona|--discovery/.test(args);
  return { found: true, launch, fullToolList };
}

export function clientChecks(): CheckResult[] {
  const out: CheckResult[] = [];
  for (const c of detectClients()) {
    // The .env file is a setup choice, not a client: envFileCheck() reports it.
    if (c.writeMethod === 'env') continue;
    // The file the client reads today first, then the places earlier versions used.
    const places = [
      ...(c.id === 'vscode' ? [{ path: copilotMcpConfigPath(), key: 'mcpServers' }] : []),
      ...[c.configPath, ...(c.olderConfigPaths ?? [])].map((path) => ({ path, key: c.writeMethod === 'yaml-continue' ? 'yaml' : c.configKey })),
    ].filter((f) => existsSync(f.path));
    let r: ReturnType<typeof inspectClientConfig> = { found: false };
    let where = c.configPath;
    for (const f of places) {
      try { r = inspectClientConfig(readFileSync(f.path, 'utf8'), f.key); } catch { continue; }
      where = f.path;
      if (r.found || r.problem) break;
    }
    if (!r.found && !r.problem) continue;
    // Claude Code loads MCP tools on demand, so a full list costs it little.
    const heavy = !r.problem && r.fullToolList && c.id !== 'claude-code';
    out.push({
      id: `client:${c.id}`,
      title: c.name,
      status: r.problem ? 'fail' : heavy ? 'warn' : 'ok',
      detail: r.problem ? r.problem : `configured (${r.launch})${heavy ? '; lists every tool at the start of each conversation, which uses a lot of tokens' : ''}`,
      fix: r.problem
        ? r.found ? 'Run `nowaikit setup` to write this client\'s entry again.' : `Correct ${where} (a missing comma or bracket is the usual cause), then restart the client.`
        : heavy
        ? 'Add "MCP_TOOL_DISCOVERY": "lean" to its env (or re-run `nowaikit setup`). Every tool stays reachable through search_tools.'
        : undefined,
    });
  }
  if (!out.length) {
    out.push({ id: 'clients', title: 'AI clients', status: 'warn', detail: 'No AI client is configured to use NowAIKit yet.', fix: 'Run `nowaikit setup` and pick your client (Claude, ChatGPT and Codex, VS Code, Grok Build (Cursor), Gemini, ...).' });
  }
  return out;
}

async function sdkCheck(offline?: boolean): Promise<CheckResult> {
  if (offline) return { id: 'sdk', title: 'ServiceNow SDK (optional)', status: 'info', detail: 'skipped' };
  try {
    const { stdout } = await execFileAsync('now-sdk', ['--version'], { timeout: 15000 });
    const v = (stdout.match(/\d+\.\d+\.\d+/) || [''])[0];
    const ok = v && compareVersions(v, MIN_RECOMMENDED_SDK) >= 0;
    return {
      id: 'sdk', title: 'ServiceNow SDK (optional)', status: ok ? 'ok' : 'warn',
      detail: ok ? v : `${v || stdout.trim()} (recommended ${MIN_RECOMMENDED_SDK}; older versions keep working, fluent_move needs ${MIN_RECOMMENDED_SDK})`,
      fix: ok ? undefined : 'Only needed for the fluent_* tools: npm i -g @servicenow/sdk@latest',
    };
  } catch {
    return { id: 'sdk', title: 'ServiceNow SDK (optional)', status: 'info', detail: 'not installed globally (only needed for the fluent_* tools; they fall back to npx)' };
  }
}

async function instanceChecks(opts: DoctorOptions): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  let manager: any;
  try {
    const { InstanceManager } = await import('../servicenow/instances.js');
    manager = new InstanceManager();
  } catch (e) {
    out.push({
      id: 'config', title: 'Instance configuration', status: 'fail',
      detail: e instanceof Error ? e.message.split('\n')[0]! : String(e),
      fix: 'Run `nowaikit setup` to connect an instance.',
    });
    return out;
  }
  const names: string[] = manager.listNames();
  if (!names.length) {
    out.push({ id: 'config', title: 'Instance configuration', status: 'fail', detail: 'No ServiceNow instance is configured.', fix: 'Run `nowaikit setup`.' });
    return out;
  }
  const target = opts.instance || manager.getCurrentName();
  if (opts.instance && !names.some((n: string) => n.toLowerCase() === opts.instance!.toLowerCase())) {
    out.push({ id: 'config', title: 'Instance configuration', status: 'fail', detail: `No instance named "${opts.instance}". Configured: ${names.join(', ')}` });
    return out;
  }
  const def = process.env.SN_DEFAULT_INSTANCE;
  out.push({
    id: 'config', title: 'Instance configuration', status: 'ok',
    detail: `${names.length} instance(s); default "${manager.getCurrentName()}"${def ? ` (from SN_DEFAULT_INSTANCE)` : ''}; checking "${target}"`,
  });
  if (opts.offline) return out;

  const client = manager.getClient(target);
  const url: string = client.instanceUrl;

  // Reachability, without credentials.
  let reachable = false;
  try {
    const r = await fetchWithTimeout(`${url}/api/now/table/sys_user?sysparm_limit=1`, { headers: { Accept: 'application/json' } });
    const body = await r.text().catch(() => '');
    const probe = classifyProbe(r.status, r.headers.get('content-type') || '', body, r.headers.get('location') || '');
    reachable = probe.state === 'up';
    out.push({
      id: 'reach', title: 'Instance reachable', status: probe.state === 'up' ? 'ok' : 'fail', detail: `${url}: ${probe.detail}`,
      fix: probe.state === 'hibernating'
        ? 'Wake it at https://developer.servicenow.com (sign in, then "Wake up instance"), wait a few minutes, and run doctor again.'
        : probe.state === 'up' ? undefined : 'Check the instance URL in your config and that the instance is up.',
    });
  } catch (e) {
    const msg = e instanceof Error ? ((e as any).cause?.code || e.message) : String(e);
    out.push({
      id: 'reach', title: 'Instance reachable', status: 'fail', detail: `${url}: ${msg}`,
      fix: /ENOTFOUND/.test(String(msg))
        ? 'The hostname does not resolve. Check the instance URL for typos.'
        : /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|certificate/i.test(String(msg))
        ? 'The TLS certificate was not trusted. Behind a TLS-inspecting proxy, start with NODE_EXTRA_CA_CERTS=/path/to/your-ca.pem.'
        : readProxyEnv().httpsProxy
        ? 'Check your network or VPN, the HTTPS_PROXY value, and the instance URL.'
        : 'Check your network or VPN and the instance URL. Behind a corporate proxy, set HTTPS_PROXY (and NO_PROXY for hosts that bypass it).',
    });
  }
  if (!reachable) return out;

  // Authentication and identity.
  let user: any;
  try {
    user = await client.getCurrentUser();
    out.push({ id: 'auth', title: 'Login', status: 'ok', detail: `signed in as ${user.user_name || user.user_display_name || 'unknown'}` });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    out.push({
      id: 'auth', title: 'Login', status: 'fail', detail: msg.split('\n')[0]!,
      fix: /401/.test(msg)
        ? 'Credentials were rejected. Run `nowaikit auth login`, or for SSO-only accounts switch this instance to OAuth in `nowaikit setup`.'
        : msg.split('\n').slice(1, 4).join(' ').trim() || 'Run `nowaikit auth test` for details.',
    });
    return out;
  }

  // Roles: the common reason a working login still fails on tools.
  let userRoles = new Set<string>();
  try {
    const roles = await client.queryRecords({
      table: 'sys_user_has_role', query: `user=${user.user_sys_id}^state=active`, fields: 'role.name', limit: 500,
    });
    const names = new Set((roles.records as any[]).map((r) => String(r['role.name'] ?? '')).filter(Boolean));
    userRoles = names;
    const admin = names.has('admin');
    const itil = names.has('itil');
    // Australia adds sn_cmdb_admin and sn_cmdb_editor; CMDB tools work with those alone.
    const cmdb = ['sn_cmdb_admin', 'sn_cmdb_editor'].filter((r) => names.has(r));
    const ok = admin || itil || cmdb.length > 0;
    out.push({
      id: 'roles', title: 'Roles', status: ok ? 'ok' : 'warn',
      detail: admin ? 'admin' : itil ? `itil${cmdb.length ? `, ${cmdb.join(', ')}` : ''} (admin-only tools such as scripts, ACLs and update sets will be refused)` : cmdb.length ? `${cmdb.join(', ')} (CMDB tools only; ITSM tools need itil)` : `${names.size} role(s), none of admin, itil, sn_cmdb_admin or sn_cmdb_editor`,
      fix: ok ? undefined : 'Most ITSM tools need itil; developer tools need admin; CMDB work can use sn_cmdb_editor. Ask your ServiceNow admin to grant the roles you need.',
    });
  } catch {
    out.push({ id: 'roles', title: 'Roles', status: 'info', detail: 'could not read your roles (sys_user_has_role is restricted for this account)' });
  }

  // Basic auth restriction: will this connection keep working when ServiceNow tightens Basic auth?
  try {
    const [props, me] = await Promise.all([
      client.queryRecords({ table: 'sys_properties', query: 'nameSTARTSWITHglide.authenticate.basic_auth', fields: 'name,value', limit: 30 }),
      client.queryRecords({ table: 'sys_user', query: `sys_id=${user.user_sys_id}`, fields: 'web_service_access_only,user_name', limit: 1 }).catch(() => ({ records: [] as any[] })),
    ]);
    const map = Object.fromEntries((props.records as any[]).map((p) => [String(p.name), String(p.value ?? '')]));
    const rec = (me.records as any[])[0] || {};
    out.push(basicAuthCheck({
      authMethod: String((client as any).authMethod || 'basic'),
      props: map,
      roles: userRoles,
      webServiceOnly: String(rec.web_service_access_only) === 'true',
      userName: String(rec.user_name || user.user_name || ''),
    }));
  } catch { /* optional */ }

  // Release family, from the build tag.
  try {
    const p = await client.queryRecords({ table: 'sys_properties', query: 'name=glide.buildtag.last', fields: 'value', limit: 1 });
    const tag = String((p.records[0] as any)?.value || '');
    if (tag) {
      const { releaseContext } = await import('../servicenow/release.js');
      const ctx = releaseContext(tag);
      const name = ctx.current.label ? `${ctx.current.label}${ctx.current.patch ? ` patch ${ctx.current.patch}${ctx.current.patch_letter ?? ''}` : ''}` : '';
      const next = ctx.target
        ? `; next family ${ctx.target.label}${ctx.target.status === 'early_availability' ? ' (early availability)' : ctx.target.status === 'ga' ? ' (GA)' : ''}`
        : ctx.planned_next_family ? `; ${ctx.planned_next_family.label} is planned next (unconfirmed)` : '';
      out.push({ id: 'release', title: 'ServiceNow release', status: 'info', detail: name ? `${name}${next} (${tag})` : tag });
      out.push(...advisoryChecks(ctx.security_advisories));
    }
  } catch { /* optional */ }

  // Permission tiers as the server will apply them to THIS instance: its own stored flags, with the
  // environment as the ceiling (see utils/permissions.ts). Each instance can differ.
  const info = manager.info(target);
  const envHost = (() => { try { return new URL(process.env.SERVICENOW_INSTANCE_URL || '').host.toLowerCase(); } catch { return ''; } })();
  const tiers = runWithToolCall(
    { tool: 'doctor', instanceName: info?.name ?? target, instanceHost: info?.host ?? '', flags: info?.flags, envInstance: !!envHost && envHost === info?.host, writes: [], internal: 0 },
    () => ({ write: isWriteEnabled(), scripting: isScriptingEnabled(), cmdb_write: isCmdbWriteEnabled(), atf: isAtfEnabled() }),
  );
  const gates = Object.entries(tiers).map(([k, on]) => `${k} ${on ? 'on' : 'off'}`);
  out.push({
    id: 'gates', title: 'Permissions', status: 'info', detail: `${gates.join(', ')} (for "${info?.name ?? target}")`,
    fix: tiers.write ? undefined : 'Read-only. To allow changes, set writeEnabled for this instance in `nowaikit setup` (or WRITE_ENABLED=true).',
  });
  return out;
}

export async function runDoctorChecks(opts: DoctorOptions = {}): Promise<CheckResult[]> {
  // Idempotent: the CLI entry already applied the proxy settings; this covers programmatic use.
  if (!proxyStatus().configured) await configureProxy();
  const results: CheckResult[] = [nodeCheck(), networkCheck(proxyStatus(), extraCaStatus())];
  const [version, instance, sdk] = await Promise.all([versionCheck(opts.offline), instanceChecks(opts), sdkCheck(opts.offline)]);
  results.push(version, ...envFileCheck(envFileResult()), ...instance, ...clientChecks(), sdk);
  return results;
}

const ICON: Record<CheckStatus, string> = { ok: chalk.green('✓'), warn: chalk.yellow('!'), fail: chalk.red('✗'), info: chalk.dim('·') };

export async function runDoctor(opts: DoctorOptions = {}): Promise<number> {
  const results = await runDoctorChecks(opts);
  if (opts.json) {
    console.log(JSON.stringify({ version: VERSION, checks: results }, null, 2));
  } else {
    console.log('');
    console.log(chalk.bold('NowAIKit doctor'));
    console.log('');
    for (const r of results) {
      console.log(`  ${ICON[r.status]} ${chalk.bold(r.title)}  ${chalk.dim(r.detail)}`);
      if (r.fix && r.status !== 'ok') console.log(`      ${r.fix}`);
    }
    const fails = results.filter((r) => r.status === 'fail').length;
    const warns = results.filter((r) => r.status === 'warn').length;
    console.log('');
    console.log(fails ? chalk.red(`  ${fails} problem(s) to fix.`) : warns ? chalk.yellow(`  Working, with ${warns} suggestion(s).`) : chalk.green('  Everything looks good.'));
    console.log('');
  }
  return results.some((r) => r.status === 'fail') ? 1 : 0;
}
