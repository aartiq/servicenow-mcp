/**
 * Interactive setup wizard: `nowaikit setup`
 *
 * Walks the user through:
 *   1.  ServiceNow instance (with reachability auto-detect)
 *   2.  Auth method (Basic / OAuth)
 *   3.  Credentials
 *   4.  Connection test (with auto-fix suggestions on failure)
 *   5.  Permission tier / tool package
 *   6.  Component selection: MCP Server / SDK / Apex AI Skills (checkbox multi-select)
 *   7.  AI Provider: Ollama/LM Studio auto-detect, cloud API key (shown when Apex enabled)
 *   8.  Power Tools & Capabilities overview
 *   9.  Prompts, Shortcuts & Resources
 *   10. AI Client Installation
 *   11. Auto-Configuration (npm link, starter file, client config)
 */
import { input, password, select, checkbox, confirm } from '@inquirer/prompts';
import chalk from 'chalk';
import ora from 'ora';
import { execFileSync, execSync } from 'child_process';
import { fileURLToPath } from 'url';
import { writeFileSync, existsSync } from 'fs';
import path from 'path';
import { homedir } from 'os';
import { addInstance, loadConfig } from './config-store.js';
import { browserSignIn } from './auth.js';
import { NOWAIKIT_CLIENT_ID, SDK_CLIENT_ID, SIGN_IN_LOGO_URL, adminSetupUrl, detectSignIns } from './sign-in.js';
import { detectClients } from './detect-clients.js';
import { writeClientConfig } from './writers/index.js';
import { skillGroups } from './skill-list.js';
import type { InstanceConfig, IntegrationMode } from './config-store.js';
import { DEFAULT_MODELS } from '../direct/llm-client.js';
import type { LlmProvider } from '../direct/llm-client.js';

// ─── Brand colors (matches nowaikit.com, teal/navy palette) ───────────────
// NOTE: `white` and `subtle` use terminal-adaptive styles so text remains
//       visible on both dark *and* light (bright-white) terminal backgrounds.
const teal    = chalk.hex('#00D4AA');        // teal-500: primary brand
const navy    = chalk.hex('#0F4C81');        // deep navy: secondary brand
const bright  = chalk.hex('#00B899');        // darker teal: visible on light bg too
const mint    = chalk.hex('#00997F');        // mint: code/light accent (dark-safe)
const brand   = teal;                        // primary brand color
const brandBg = chalk.bgHex('#00D4AA').hex('#0A1628').bold; // teal badge bg, navy text (bold black turns grey in many terminals)
const accent  = teal;                        // accent (AI highlight)
const success = chalk.hex('#10B981');        // emerald-500
const warn    = chalk.hex('#FF6B35');        // amber/orange
const err     = chalk.hex('#E8466A');        // pink-500
const gray    = chalk.hex('#8B949E');        // muted gray: AI contrast in banner
const dim     = chalk.gray;                  // terminal-adaptive dim text
const white   = chalk.bold;                  // terminal-adaptive primary text (works on light + dark)
const subtle  = chalk.dim;                   // terminal-adaptive secondary text

const TOTAL_STEPS = 11;

const TOOL_PACKAGES = [
  { value: 'full',                 name: `${brand('full')}                 ${dim('- all 600+ tools, loaded on demand (recommended)')}` },
  { value: 'service_desk',        name: `${brand('service_desk')}        ${dim('- help desk agents')}` },
  { value: 'change_coordinator',  name: `${brand('change_coordinator')}  ${dim('- change managers')}` },
  { value: 'knowledge_author',   name: `${brand('knowledge_author')}   ${dim('- KB writers')}` },
  { value: 'catalog_builder',    name: `${brand('catalog_builder')}    ${dim('- catalog admins')}` },
  { value: 'system_administrator', name: `${brand('system_administrator')} ${dim('- SysAdmins')}` },
  { value: 'platform_developer', name: `${brand('platform_developer')} ${dim('- developers')}` },
  { value: 'itom_engineer',      name: `${brand('itom_engineer')}      ${dim('- IT Ops / monitoring')}` },
  { value: 'agile_manager',      name: `${brand('agile_manager')}      ${dim('- Scrum / SAFe teams')}` },
  { value: 'ai_developer',       name: `${brand('ai_developer')}       ${dim('- Now Assist / AI builders')}` },
];

// ─── Box drawing helpers ──────────────────────────────────────────────────────
function box(lines: string[], color = brand): void {
  const maxLen = Math.max(...lines.map(l => stripAnsi(l).length));
  const w = maxLen + 4;
  console.log(color(`  ╭${'─'.repeat(w)}╮`));
  for (const line of lines) {
    const pad = w - stripAnsi(line).length - 2;
    console.log(color('  │') + ' ' + line + ' '.repeat(pad) + color(' │'));
  }
  console.log(color(`  ╰${'─'.repeat(w)}╯`));
}

function divider(): void {
  console.log(dim('  ' + '─'.repeat(56)));
}

function stripAnsi(str: string): string {
  // eslint-disable-next-line no-control-regex
  return str.replace(/\x1B\[[0-9;]*m/g, '');
}

// ─── Progress bar (gradient fill) ─────────────────────────────────────────────
function progressBar(current: number, total: number): string {
  const width = 20;
  const filled = Math.round((current / total) * width);
  const empty = width - filled;
  // Gradient blocks: mint → bright → teal → navy
  const colors = [mint, mint, bright, bright, teal, teal, teal, teal, navy, navy,
                  navy, navy, teal, teal, teal, teal, bright, bright, mint, mint];
  let bar = '';
  for (let i = 0; i < filled; i++) bar += colors[i]('█');
  bar += dim('░'.repeat(empty));
  const pct = dim(`${Math.round((current / total) * 100)}%`);
  return `  ${bar} ${pct}`;
}

// ─── Logo + Banner ────────────────────────────────────────────────────────────
function logoText(): string {
  return white('Now') + teal.bold('AI') + white('Kit');
}

function banner(): void {
  console.log('');
  // ASCII art logo: "NowAIKit" in block thick style, NOW/KIT teal, AI gray
  console.log(teal.bold('  ███╗  ██╗ ██████╗ ██╗    ██╗') + '   ' + gray(' █████╗ ██╗') + '   ' + teal.bold('██╗  ██╗██╗████████╗'));
  console.log(teal.bold('  ████╗ ██║██╔═══██╗██║    ██║') + '   ' + gray('██╔══██╗██║') + '   ' + teal.bold('██║ ██╔╝██║╚══██╔══╝'));
  console.log(teal.bold('  ██╔██╗██║██║   ██║██║ █╗ ██║') + '   ' + gray('███████║██║') + '   ' + teal.bold('█████╔╝ ██║   ██║'));
  console.log(teal.bold('  ██║╚████║██║   ██║██║███╗██║') + '   ' + gray('██╔══██║██║') + '   ' + teal.bold('██╔═██╗ ██║   ██║'));
  console.log(teal.bold('  ██║ ╚███║╚██████╔╝╚███╔███╔╝') + '   ' + gray('██║  ██║██║') + '   ' + teal.bold('██║  ██╗██║   ██║'));
  console.log(teal.bold('  ╚═╝  ╚══╝ ╚═════╝  ╚══╝╚══╝') + '   ' + gray('╚═╝  ╚═╝╚═╝') + '   ' + teal.bold('╚═╝  ╚═╝╚═╝   ╚═╝') + '  ' + teal('✦'));
  console.log('');
  console.log(`  ${logoText()}  ${dim('-')} ${subtle('Setup Wizard')}`);
  console.log('');
  console.log(dim('  Connect ') + teal.bold('Any AI') + dim(' to ServiceNow. Instantly.'));
  console.log(dim('  600+ tools  ·  All modules  ·  Any AI client'));
  console.log('');
  divider();
  console.log('');
}

// ─── Step header ──────────────────────────────────────────────────────────────
function step(n: number, title: string): void {
  console.log('');
  console.log(progressBar(n, TOTAL_STEPS));
  console.log('');
  const badge = brandBg(` ${n}/${TOTAL_STEPS} `);
  console.log(`  ${badge} ${white(title)}`);
  console.log('');
}

// ─── Section label ────────────────────────────────────────────────────────────
function sectionLabel(label: string): void {
  console.log(`  ${accent('▸')} ${subtle(label)}`);
}

// ─── Test connection ──────────────────────────────────────────────────────────

/** Extract the real error message from Node.js fetch failures (cause chain) */
function extractFetchError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);

  // Node.js fetch wraps real errors in .cause
  const cause = (error as Error & { cause?: Error }).cause;
  if (cause) {
    const code = (cause as Error & { code?: string }).code;
    if (code === 'ENOTFOUND')      return `DNS lookup failed: hostname not found. Check the instance name.`;
    if (code === 'ECONNREFUSED')   return `Connection refused: the instance may be down or blocking access.`;
    if (code === 'ECONNRESET')     return `Connection reset by the server. Check firewall or VPN settings.`;
    if (code === 'ETIMEDOUT')      return `Connection timed out. Check network connectivity.`;
    if (code === 'CERT_HAS_EXPIRED') return `SSL certificate has expired on the ServiceNow instance.`;
    if (code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE') return `SSL certificate verification failed.`;
    if (code)                      return `Network error: ${code}, ${cause.message}`;
    return cause.message;
  }
  return error.message;
}

/** A blank username or password only fails later, as a sign-in error. */
const filled = (v: string): true | string => v.trim() ? true : 'Type a value first';

/**
 * Quick HEAD check: returns true if the URL is reachable (any HTTP response).
 * Does not throw; returns false on any network / DNS error.
 */
async function isUrlReachable(url: string): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    await fetch(url, { method: 'HEAD', signal: controller.signal, redirect: 'follow' });
    clearTimeout(timeout);
    return true;
  } catch {
    return false;
  }
}

async function testConnection(
  instanceUrl: string,
  authMethod: 'basic' | 'oauth',
  creds: Partial<InstanceConfig>
): Promise<{ ok: boolean; message: string }> {
  // Pre-flight: verify the hostname is reachable before attempting auth
  const spinner = ora({
    text: dim('  Checking instance reachability…'),
    color: 'cyan',
  }).start();

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    await fetch(instanceUrl, { method: 'HEAD', signal: controller.signal, redirect: 'follow' });
    clearTimeout(timeout);
  } catch (preflight) {
    const msg = extractFetchError(preflight);
    spinner.fail(err(`  Instance unreachable: ${msg}`));
    console.log('');
    console.log(dim('  Verify:'));
    console.log(dim('    • The instance name is correct (just the subdomain)'));
    console.log(dim('    • The instance is online at ') + accent(instanceUrl));
    console.log(dim('    • Your network/VPN allows access'));
    return { ok: false, message: msg };
  }

  spinner.text = dim('  Testing authentication…');

  try {
    const { ServiceNowClient } = await import('../servicenow/client.js');
    const client = new ServiceNowClient({
      instanceUrl,
      authMethod,
      basic: { username: creds.username, password: creds.password },
      oauth: {
        clientId: creds.clientId,
        clientSecret: creds.clientSecret,
        username: creds.username,
        password: creds.password,
      },
      maxRetries: 1,
      requestTimeoutMs: 15000,
    });

    // Least-privilege auth check: current_user works for ANY authenticated user,
    // so a valid non-admin isn't falsely rejected (a sys_user read needs a role).
    const me = await client.getCurrentUser();
    spinner.succeed(success('  Connected: authentication verified'));
    return { ok: true, message: `Connected as ${me.user_name || me.user_display_name || 'user'}` };
  } catch (error) {
    const msg = extractFetchError(error);
    spinner.fail(err(`  Connection failed: ${msg}`));
    return { ok: false, message: msg };
  }
}

/** Paths in the home folder, written the short way. */
const shortPath = (text: string): string => text.split(homedir()).join('~');

/** The instance address and a short name from what was typed: a name, a host, or a URL copied from the browser. */
export function parseInstanceInput(typed: string): { url: string; name: string } {
  const value = typed.trim().toLowerCase();
  const [, scheme, host] = /^(?:(https?):\/\/)?([^/?#]*)/.exec(value)!;
  const insecure = scheme === 'http' && process.env.NOWAIKIT_ALLOW_INSECURE_HTTP === 'true';
  const full = scheme || host.includes('.') ? host : `${host}.service-now.com`;
  return { url: `${insecure ? 'http' : 'https'}://${full}`, name: full.replace(/\.service-now\.com$/, '') };
}

/** Returns true if `cmd` is resolvable on PATH. */
function isCommandAvailable(cmd: string): boolean {
  try {
    const which = process.platform === 'win32' ? 'where' : 'which';
    execFileSync(which, [cmd], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Ensures the `nowaikit` binary is available on PATH by running `npm link`
 * in the package root. Skips silently if it's already linked.
 */
async function ensureGlobalCommand(): Promise<void> {
  if (isCommandAvailable('nowaikit')) return;

  const spinner = ora({
    text: dim('  Making `nowaikit` available as a global command…'),
    color: 'cyan',
  }).start();

  const pkgRoot = path.resolve(fileURLToPath(import.meta.url), '..', '..', '..');

  try {
    execSync('npm link', { cwd: pkgRoot, stdio: 'pipe' });
    spinner.succeed(success('  `nowaikit` is now available as a global command'));
  } catch {
    try {
      const prefix = execSync('npm config get prefix', { encoding: 'utf8', stdio: 'pipe' }).trim();
      execSync('npm link', {
        cwd: pkgRoot,
        stdio: 'pipe',
        env: { ...process.env, npm_config_prefix: prefix },
      });
      spinner.succeed(success('  `nowaikit` linked via npm prefix'));
    } catch {
      spinner.warn(warn('  Could not link globally: permission denied'));
      console.log('');
      console.log(dim('  Fix options (choose one):'));
      console.log(brand('    sudo npm link')            + dim('              # if using system Node'));
      console.log(brand('    npm install -g nowaikit')   + dim('   # install from npm registry'));
      console.log(brand('    npx nowaikit instances list') + dim(' # use npx instead'));
    }
  }
}

// ─── Local AI provider auto-detection ────────────────────────────────────────
interface DetectedProvider {
  running: boolean;
  models: string[];
}

async function detectLocalProviders(): Promise<{ ollama: DetectedProvider; lmstudio: DetectedProvider }> {
  const result = {
    ollama: { running: false, models: [] as string[] },
    lmstudio: { running: false, models: [] as string[] },
  };

  // Ollama: GET http://localhost:11434/api/tags
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2000);
    const res = await fetch('http://localhost:11434/api/tags', { signal: controller.signal });
    clearTimeout(timeout);
    if (res.ok) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const data = await res.json() as any;
      result.ollama.running = true;
      result.ollama.models = (data.models || []).map((m: { name: string }) => m.name.replace(/:latest$/, ''));
    }
  } catch { /* not running */ }

  // LM Studio: GET http://localhost:1234/v1/models
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2000);
    const res = await fetch('http://localhost:1234/v1/models', { signal: controller.signal });
    clearTimeout(timeout);
    if (res.ok) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const data = await res.json() as any;
      result.lmstudio.running = true;
      result.lmstudio.models = (data.data || []).map((m: { id: string }) => m.id);
    }
  } catch { /* not running */ }

  return result;
}

/** Fetch available models from Anthropic API, filtered to latest chat models. */
async function fetchAnthropicModels(apiKey: string): Promise<string[]> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const res = await fetch('https://api.anthropic.com/v1/models', {
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!res.ok) return [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const data = await res.json() as any;
    const models: string[] = (data.data || [])
      .map((m: { id: string }) => m.id)
      .filter((id: string) => /^claude-/.test(id) && !/-\d{8}$/.test(id))
      .sort();
    return models;
  } catch { return []; }
}

/** Fetch available models from OpenAI API, filtered to latest GPT chat models. */
async function fetchOpenAIModels(apiKey: string): Promise<string[]> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const res = await fetch('https://api.openai.com/v1/models', {
      headers: { 'Authorization': `Bearer ${apiKey}` },
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!res.ok) return [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const data = await res.json() as any;
    const models: string[] = (data.data || [])
      .map((m: { id: string }) => m.id)
      .filter((id: string) => /^gpt-/.test(id) && !/instruct|realtime|audio|search|image|transcribe|tts|live|cyber/.test(id))
      .sort()
      .reverse();
    return models;
  } catch { return []; }
}

/**
 * Print the exact steps to register the NowAIKit OAuth app on the instance. For the CLI the redirect
 * is the local loopback the login listens on.
 * Kept as concrete, do-able steps so setup never assumes an app that isn't there.
 */
function printOAuthAppSteps(instanceUrl: string): void {
  console.log('');
  box([
    accent('Create an OAuth app (one time, ~2 minutes)'),
    dim('Any OAuth app works: it does not have to be a NowAIKit one.'),
  ], accent);
  console.log('');
  console.log('  ' + brand('1.') + ' Open ' + accent(`${instanceUrl}/nav_to.do?uri=oauth_entity_list.do`));
  console.log('     ' + dim('System OAuth > Application Registry'));
  console.log('  ' + brand('2.') + ' New > ' + accent('Create an OAuth API endpoint for external clients'));
  console.log('  ' + brand('3.') + ' Name: ' + accent('NowAIKit') + dim(' (any name)   Grant type: ') + accent('Authorization Code'));
  console.log('  ' + brand('4.') + ' Redirect URL: ' + accent('http://localhost:8765/callback'));
  console.log('     ' + dim('(this is the CLI loopback; the gateway path uses its own https callback)'));
  console.log('  ' + brand('5.') + ' Logo URL: ' + accent(SIGN_IN_LOGO_URL) + dim(' (optional, shown when people sign in)'));
  console.log('  ' + brand('6.') + ' Save, then open the record and copy the ' + accent('Client ID') + ' and ' + accent('Client Secret') + '.');
  console.log('');
  console.log('  ' + dim('Already have an OAuth app? Just add the redirect URL above to it and reuse its Client ID / Secret.'));
  console.log('');
}

/**
 * Look for an OAuth app already registered on the instance for the CLI loopback, so the user does not
 * have to know whether an admin created one. Returns the app if found, 'forbidden' when the account
 * cannot read oauth_entity (i.e. not an admin, so we cannot detect), or null when none exists.
 * oauth_entity is admin-only, so this only detects for privileged accounts: regular users cannot.
 */
async function findExistingOAuthApp(
  instanceUrl: string,
  user: string,
  pass: string,
): Promise<{ clientId: string; clientSecret: string } | 'forbidden' | null> {
  const authz = 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64');
  const q = encodeURIComponent('type=client^active=true^redirect_urlLIKElocalhost:8765');
  const resp = await fetch(
    `${instanceUrl}/api/now/table/oauth_entity?sysparm_query=${q}&sysparm_fields=client_id,client_secret&sysparm_limit=1`,
    { headers: { Authorization: authz, Accept: 'application/json' } },
  );
  if (resp.status === 401) throw new Error('Sign-in failed (401). Check the username and password.');
  if (resp.status === 403) return 'forbidden';
  if (!resp.ok) return null;
  const data = await resp.json() as { result?: Array<{ client_id?: string; client_secret?: string }> };
  const r = data.result?.[0];
  if (!r || !r.client_id) return null;
  return { clientId: r.client_id, clientSecret: r.client_secret || '' };
}

/**
 * Auto-provision an OAuth app on the instance via the Table API so the customer never opens the OAuth
 * UI. Needs a one-time admin sign-in. Creates an Authorization Code client with the redirect pre-set,
 * then reads back the generated client id/secret. Throws a readable reason (bad login, missing role,
 * masked secret) so the caller can fall back to the manual steps.
 */
/**
 * Detect whether the instance supports modern OAuth (public client + PKCE) by probing the
 * dictionary for the oauth_entity fields present on Australia+ releases. Returns false on any error
 * so setup safely uses the older confidential-client path on instances that predate this.
 */
async function detectModernOAuth(
  instanceUrl: string,
  user: string,
  pass: string,
): Promise<boolean> {
  const authz = 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64');
  try {
    const q = encodeURIComponent('name=oauth_entity^elementINuse_pkce,public_client');
    const resp = await fetch(
      `${instanceUrl}/api/now/table/sys_dictionary?sysparm_query=${q}&sysparm_fields=element&sysparm_limit=5`,
      { headers: { Authorization: authz, Accept: 'application/json' } },
    );
    if (!resp.ok) return false;
    const data = await resp.json() as { result?: Array<{ element?: string }> };
    const els = new Set((data.result || []).map(r => r.element));
    return els.has('use_pkce') && els.has('public_client');
  } catch {
    return false;
  }
}

/** The configured redirect plus two spare ports (8765 → 8766, 8767), matching the CLI's port fallback. */
export function loopbackRedirects(redirectUrl: string): string[] {
  const m = redirectUrl.match(/^(http:\/\/(?:localhost|127\.0\.0\.1)):(\d+)(\/.*)$/);
  if (!m) return [redirectUrl];
  const port = Number(m[2]);
  return [0, 1, 2].map((i) => `${m[1]}:${port + i}${m[3]}`);
}

/**
 * Give the new app the auth scopes ServiceNow's MCP servers and A2A agents check for (useraccount,
 * a2aauthscope) when the instance has them. Best effort: older instances without these scopes skip it.
 */
async function mapActionFabricScopes(instanceUrl: string, authz: string, appSysId: string): Promise<void> {
  const headers = { Authorization: authz, 'Content-Type': 'application/json', Accept: 'application/json' };
  try {
    const r = await fetch(`${instanceUrl}/api/now/table/sys_auth_scope?sysparm_query=nameINuseraccount,a2aauthscope&sysparm_fields=sys_id,name`, { headers });
    if (!r.ok) return;
    const scopes = ((await r.json()) as { result?: Array<{ sys_id: string }> }).result || [];
    for (const sc of scopes) {
      await fetch(`${instanceUrl}/api/now/table/oauth_entity_auth_scope_mapping`, {
        method: 'POST', headers, body: JSON.stringify({ oauth_entity: appSysId, auth_scope: sc.sys_id }),
      });
    }
  } catch { /* scopes are an extra; the app works for the REST API without them */ }
}

export async function provisionOAuthApp(
  instanceUrl: string,
  adminUser: string,
  adminPass: string,
  redirectUrl: string,
  opts: { publicPkce?: boolean } = {},
): Promise<{ clientId: string; clientSecret: string }> {
  const authz = 'Basic ' + Buffer.from(`${adminUser}:${adminPass}`).toString('base64');
  // On instances with modern OAuth (public client + PKCE), create a PUBLIC client with no secret. That
  // removes the masked-secret readback problem entirely and matches how CIMD/MCP clients authenticate.
  const body: Record<string, any> = {
    name: 'NowAIKit',
    type: 'client',
    active: 'true',
    default_grant_type: 'authorization_code',
    // Spare loopback ports so sign-in still works when 8765 is taken on the user's machine.
    redirect_url: loopbackRedirects(redirectUrl).join(','),
    // Shown on the instance's Allow screen. Without it ServiceNow prints a grey placeholder.
    logo_url: SIGN_IN_LOGO_URL,
    access_token_lifespan: '1800',
    refresh_token_lifespan: '8640000',
    // JWT tokens work for the REST API AND for ServiceNow's own MCP servers and A2A agents (opaque ones don't).
    token_format: 'jwt',
  };
  if (opts.publicPkce) {
    // The same id on every instance: once one admin has done this, setup offers colleagues the browser sign-in.
    body.client_id = NOWAIKIT_CLIENT_ID;
    body.public_client = 'true';
    body.use_pkce = 'true';
  }
  const create = () => fetch(
    `${instanceUrl}/api/now/table/oauth_entity?sysparm_fields=sys_id,client_id,client_secret`,
    {
      method: 'POST',
      headers: { Authorization: authz, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
    },
  );
  let resp = await create();
  if (resp.status === 403) {
    // ServiceNow also answers 403 when another app already has this name, and names must be unique.
    body.name = 'NowAIKit (browser sign-in)';
    resp = await create();
  }
  if (resp.status === 401) throw new Error('Admin sign-in failed (401). Check the username and password.');
  if (resp.status === 403) throw new Error('This account cannot create OAuth apps (403). It needs admin with security_admin elevation.');
  if (!resp.ok) throw new Error(`Could not create the OAuth app: ${resp.status} ${resp.statusText}`);

  const data = await resp.json() as { result?: { sys_id?: string; client_id?: string; client_secret?: string } };
  const clientId = data.result?.client_id || '';
  if (data.result?.sys_id) await mapActionFabricScopes(instanceUrl, authz, data.result.sys_id);
  let clientSecret = data.result?.client_secret || '';
  if (!clientId) throw new Error('The instance did not return a client id for the new app.');

  // Public + PKCE client: no secret needed, the CLI login uses PKCE.
  if (opts.publicPkce) return { clientId, clientSecret: '' };

  // Confidential client: some instances mask client_secret in the create response; re-read it by sys_id.
  if (!clientSecret && data.result?.sys_id) {
    const re = await fetch(
      `${instanceUrl}/api/now/table/oauth_entity/${data.result.sys_id}?sysparm_fields=client_secret`,
      { headers: { Authorization: authz, Accept: 'application/json' } },
    );
    if (re.ok) {
      const d = await re.json() as { result?: { client_secret?: string } };
      clientSecret = d.result?.client_secret || '';
    }
  }
  if (!clientSecret) throw new Error('Created the app but could not read its client secret. Open the record and copy it, then re-run and paste it.');
  return { clientId, clientSecret };
}

// ═══════════════════════════════════════════════════════════════════════════════
// MAIN SETUP FLOW
// ═══════════════════════════════════════════════════════════════════════════════

export async function runSetup(options: { add?: boolean } = {}): Promise<void> {
  banner();

  const existing = loadConfig();
  const isFirstRun = Object.keys(existing.instances).length === 0 && !options.add;

  if (isFirstRun) {
    box([
      white("Welcome! Let's connect your first ServiceNow instance."),
      dim('This wizard will configure everything in under 2 minutes.'),
    ]);
  } else if (options.add) {
    box([
      white('Adding a new ServiceNow instance.'),
      dim('Your existing instances will not be affected.'),
    ]);
  }

  // ─── Step 1: Instance ──────────────────────────────────────────────────────
  step(1, 'ServiceNow Instance');

  sectionLabel('Enter your instance name: just the subdomain, not the full URL');
  console.log(dim('  Example: if your URL is https://acme.service-now.com, enter ') + brand('acme'));
  console.log('');

  let instanceUrl: string;
  let trimmed: string;

  // eslint-disable-next-line no-constant-condition
  while (true) {
    const instanceId = await input({
      message: brand('?') + ' Instance name ' + dim('(e.g. acme, dev12345)') + brand(':'),
      validate: (v: string) => {
        if (!v.trim()) return 'Instance name is required';
        if (/\s/.test(v)) return 'No spaces allowed';
        return true;
      },
    });

    ({ url: instanceUrl, name: trimmed } = parseInstanceInput(instanceId));

    console.log(`  ${success('→')} ${dim('URL:')} ${accent(instanceUrl)}`);
    console.log('');

    // Auto-detect reachability before proceeding
    const reachSpinner = ora({ text: dim('  Checking if instance is reachable…'), color: 'cyan' }).start();
    const reachable = await isUrlReachable(instanceUrl);
    if (reachable) {
      reachSpinner.succeed(success('  Instance is reachable'));
      break;
    }

    // Not reachable: offer auto-fix options
    reachSpinner.warn(warn('  Instance not reachable: it may be offline or the name may be wrong'));
    console.log('');
    const next = await select<'retry' | 'continue' | 'reenter'>({
      message: warn('?') + ' What would you like to do' + brand('?'),
      choices: [
        { name: `${brand('↻')} Try again`,                                        value: 'retry' },
        { name: `${dim('✏')} Re-enter instance name`,                             value: 'reenter' },
        { name: `${subtle('→')} Continue anyway ${dim('(fix manually later)')}`,  value: 'continue' },
      ],
    });
    if (next === 'continue') {
      console.log(`  ${dim('→')} Continuing with unreachable instance: you can fix this in your config later.`);
      break;
    }
    if (next === 'retry') {
      if (await isUrlReachable(instanceUrl)) {
        console.log(`  ${success('✓')} Instance is now reachable`);
        break;
      }
      console.log(`  ${warn('→')} Still not reachable. Check the instance name.`);
    }
  }

  const instanceName = await input({
    message: brand('?') + ' Short name ' + dim('(e.g. prod, dev, acme)') + brand(':'),
    default: trimmed.replace(/\.service-now\.com$/, '').replace(/[^a-z0-9_-]/gi, '-'),
    validate: (v: string) => (/^[a-z0-9_-]+$/i.test(v) ? true : 'Letters, numbers, - and _ only'),
  });

  const environment = await select<string>({
    message: brand('?') + ' Environment' + brand(':'),
    choices: [
      { name: `${accent('●')} Production`,       value: 'production' },
      { name: `${brand('●')} Development`,       value: 'development' },
      { name: `${accent('●')} Demo`,             value: 'demo' },
      { name: `${warn('●')} Test / QA`,          value: 'test' },
      { name: `${subtle('●')} Staging / UAT`,    value: 'staging' },
      { name: `${dim('●')} Personal Dev (PDI)`,  value: 'pdi' },
    ],
  });

  const group = await input({
    message: brand('?') + ' Instance group ' + dim('(optional, Enter to skip)') + brand(':'),
    default: '',
  });

  // ─── Step 2: Authentication ────────────────────────────────────────────────
  step(2, 'Authentication');

  sectionLabel('Choose how to authenticate with ServiceNow');
  console.log('');

  const signIns = await detectSignIns(instanceUrl);
  if (!signIns.nowaikit) {
    console.log(dim('  A ServiceNow admin can switch on browser sign-in for everyone, once, in about two minutes:'));
    console.log(`  ${mint(adminSetupUrl(instanceUrl))}`);
    console.log('');
  }
  const chosenAuth = await select<'nowaikit' | 'sdk' | 'basic' | 'oauth'>({
    message: brand('?') + ' Auth method' + brand(':'),
    choices: [
      ...(signIns.nowaikit ? [{ name: `Browser sign-in ${dim('- choose Allow in your browser, nothing to type')}`, value: 'nowaikit' as const }] : []),
      ...(signIns.sdk ? [{ name: `ServiceNow SDK sign-in ${dim('- for admins: nothing to set up, copy one code from your browser')}`, value: 'sdk' as const }] : []),
      { name: `Basic ${dim('(username + password): good for dev/PDI')}`, value: 'basic' },
      { name: `OAuth 2.0 ${dim('- your own or a new OAuth app')}`,       value: 'oauth' },
    ],
  });
  let authMethod: 'basic' | 'oauth' = chosenAuth === 'basic' ? 'basic' : 'oauth';
  const browserClientId = chosenAuth === 'nowaikit' ? NOWAIKIT_CLIENT_ID : chosenAuth === 'sdk' ? SDK_CLIENT_ID : undefined;

  const authMode = browserClientId ? 'per-user' as const : await select<'service-account' | 'per-user'>({
    message: brand('?') + ' Execution context' + brand(':'),
    choices: [
      {
        name: `Service account ${dim('- one shared account (default)')}`,
        value: 'service-account',
      },
      {
        name: `Per-user ${dim('- each user authenticates individually (enterprise)')}`,
        value: 'per-user',
      },
    ],
  });

  // ─── Step 3: Credentials ──────────────────────────────────────────────────
  step(3, 'Sign-in');

  let username: string | undefined;
  let userPassword: string | undefined;
  let clientId: string | undefined;
  let clientSecret: string | undefined;
  // True once we've already made a successful authenticated call during OAuth setup (provisioning or
  // reading an existing app), so the separate "Testing Connection" step is redundant and can be skipped.
  let connectionVerified = false;

  if (authMode === 'per-user' && !browserClientId) {
    box([
      warn('Per-user mode selected'),
      dim('Run `nowaikit auth login` separately for each user.'),
      dim('Provide a fallback service account for setup testing.'),
    ], warn);
    console.log('');
  }

  if (browserClientId) {
    clientId = browserClientId;
    if (chosenAuth === 'sdk') {
      console.log('  ' + dim('ServiceNow calls this sign-in "ServiceNow SDK" and allows it for admins only. Your own roles apply.'));
      console.log('');
    }
    while (!(connectionVerified = await browserSignIn({ instanceUrl, clientId }))) {
      if (!(await confirm({ message: brand('?') + ' The sign-in did not finish. Try again' + brand('?'), default: true }))) break;
    }
    if (!connectionVerified) {
      console.log('  ' + dim('You can sign in later with ') + accent('nowaikit auth login') + dim('.'));
      console.log('');
    }
  } else if (authMethod === 'basic') {
    username = await input({ message: brand('?') + ' Username' + brand(':'), validate: filled });
    userPassword = await password({ message: brand('?') + ' Password' + brand(':'), mask: '•', validate: filled });
  } else {
    sectionLabel('OAuth 2.0 sign-in');
    console.log('  ' + dim('NowAIKit checks the instance for an OAuth app, so you do not have to know if one exists.'));
    console.log('');

    // Detection-first: sign in once, then look for an existing app. This sign-in doubles as the
    // setup connection-test account and, if the account is an admin, is used to create the app.
    let signInUser = await input({ message: brand('?') + ' ServiceNow username' + brand(':'), validate: filled });
    let signInPass = await password({ message: brand('?') + ' ServiceNow password' + brand(':'), mask: '•', validate: filled });

    let detect = ora('  Checking the instance for an OAuth app…').start();
    let found: { clientId: string; clientSecret: string } | 'forbidden' | null = null;
    let signedIn = true;
    for (;;) {
      try {
        found = await findExistingOAuthApp(instanceUrl, signInUser, signInPass);
        break;
      } catch (e) {
        detect.fail(err('  ' + extractFetchError(e)));
        console.log('');
        const next = await select<'retry' | 'continue'>({
          message: brand('?') + ' What would you like to do' + brand('?'),
          choices: [
            { name: 'Enter the username and password again', value: 'retry' },
            { name: `Continue without this sign-in ${dim('- for example when your company uses SSO')}`, value: 'continue' },
          ],
        });
        if (next === 'continue') { signedIn = false; break; }
        signInUser = await input({ message: brand('?') + ' ServiceNow username' + brand(':'), default: signInUser, validate: filled });
        signInPass = await password({ message: brand('?') + ' ServiceNow password' + brand(':'), mask: '•', validate: filled });
        detect = ora('  Checking the instance for an OAuth app…').start();
      }
    }

    // A release with public clients and PKCE needs no client secret.
    const publicPkce = signedIn && await detectModernOAuth(instanceUrl, signInUser, signInPass);

    if (found && found !== 'forbidden' && found.clientId) {
      clientId = found.clientId;
      clientSecret = found.clientSecret;
      username = signInUser;
      userPassword = signInPass;
      connectionVerified = true; // findExistingOAuthApp already made an authenticated call with these creds
      if (clientSecret) {
        detect.succeed(success('  Found an existing OAuth app: using it ') + dim(`(Client ID ${clientId})`));
      } else if (publicPkce) {
        detect.succeed(success('  Found a public OAuth app: using it with PKCE ') + dim(`(Client ID ${clientId})`));
      } else {
        detect.succeed(success('  Found an OAuth app ') + dim(`(Client ID ${clientId})`));
        console.log('  ' + dim('Could not read its secret over the API. Paste it, or leave blank to use PKCE.'));
        clientSecret = await password({ message: brand('?') + ' Client Secret (blank = PKCE)' + brand(':'), mask: '•' });
      }
    } else {
      if (!signedIn) {
        console.log('  ' + dim('Use the Client ID and Secret of an OAuth app on your instance. Your ServiceNow admin can give you them.'));
      } else if (found === 'forbidden') {
        detect.info(dim('  This account cannot list OAuth apps (not an admin), so auto-detection is off.'));
      } else {
        detect.info(dim('  No OAuth app found on the instance.'));
      }
      console.log('');
      const how = await select<'auto' | 'have' | 'manual' | 'basic'>({
        message: brand('?') + ' How do you want to set up OAuth' + brand('?'),
        choices: [
          ...(signedIn ? [{ name: `Create it for me ${dim('- needs the sign-in above to be an ADMIN')}`, value: 'auto' as const }] : []),
          { name: `I have the Client ID and Secret ${dim('- enter them')}`, value: 'have' },
          { name: `Show me the manual steps ${dim('(needs an admin)')}`, value: 'manual' },
          ...(signedIn ? [{ name: `Skip OAuth: username/password ${dim('(no app, any user)')}`, value: 'basic' as const }] : []),
        ],
      });

      if (how === 'auto') {
        const spin = ora('  Creating the OAuth app on the instance…').start();
        try {
          const app = await provisionOAuthApp(instanceUrl, signInUser, signInPass, 'http://localhost:8765/callback', { publicPkce });
          clientId = app.clientId;
          clientSecret = app.clientSecret;
          spin.succeed(success('  OAuth app created: Client ID ') + accent(clientId) + (publicPkce ? dim(' (public client, PKCE)') : ''));
          username = signInUser;
          userPassword = signInPass;
          connectionVerified = true; // the create call itself proved the instance + admin creds work
        } catch (e) {
          spin.fail(err('  ' + (e instanceof Error ? e.message : String(e))));
          console.log('');
          console.log('  ' + dim('Create it by hand with these steps, then enter the Client ID / Secret below:'));
          printOAuthAppSteps(instanceUrl);
        }
      } else if (how === 'manual') {
        printOAuthAppSteps(instanceUrl);
      } else if (how === 'basic') {
        console.log('');
        box([
          warn('Skipping OAuth, using username/password (works without an app).'),
          dim('If your company signs in with SSO, you will need the OAuth app instead.'),
        ], warn);
        console.log('');
        authMethod = 'basic';
        username = signInUser;
        userPassword = signInPass;
      }
      // 'have' falls through to the Client ID / Secret prompt below.
    }

    if (authMethod === 'oauth') {
      if (!clientId) {
        clientId = await input({ message: brand('?') + ' Client ID' + brand(':') });
        clientSecret = await password({ message: brand('?') + ' Client Secret' + brand(':'), mask: '•' });
      }
      // The sign-in above already serves as the setup-test / service account for per-user mode.
      if (!username && signedIn) {
        username = signInUser;
        userPassword = signInPass;
      }
    }
  }

  // ─── Step 4: Test Connection ──────────────────────────────────────────────
  step(4, 'Testing Connection');

  let connected = false;

  // Already proven during OAuth setup (we provisioned or read an app with these creds): no re-test.
  if (connectionVerified) {
    console.log('  ' + success('✓') + dim(' Connection already verified during sign-in.'));
    connected = true;
  }

  while (!connected) {
    if (authMethod === 'oauth') {
      // The per-user OAuth token is obtained later by `nowaikit auth login` (browser/SSO). A setup-time
      // password grant can't validate OAuth and would false-fail for SSO/federated users even when the
      // app is configured correctly, so we only confirm the instance is reachable and move on. The
      // saved config stays OAuth; `nowaikit auth login` does the real sign-in.
      const reachable = await isUrlReachable(instanceUrl);
      if (reachable) {
        console.log('  ' + success('✓') + ' OAuth configured. Finish per-user sign-in with ' + accent('nowaikit auth login') + '.');
        connected = true;
        break;
      }
      console.log('  ' + err('✗') + ` Instance not reachable at ${accent(instanceUrl)}.`);
    } else {
      const { ok } = await testConnection(instanceUrl, 'basic', { username, password: userPassword });
      if (ok) {
        connected = true;
        break;
      }
    }

    console.log('');
    const action = await select<'retry' | 'creds' | 'save' | 'cancel'>({
      message: warn('?') + ' Connection failed: what would you like to do?' + brand(':'),
      choices: [
        { name: `${brand('↻')} Retry connection`,                                                    value: 'retry' },
        { name: `${accent('✏')} Re-enter credentials`,                                               value: 'creds' },
        { name: `Save config anyway ${dim('(fix later)')}`,                          value: 'save' },
        { name: `${err('✕')} Cancel setup`,                                                          value: 'cancel' },
      ],
    });

    if (action === 'cancel') {
      console.log('');
      box([err('Setup cancelled.')], err);
      console.log('');
      return;
    }
    if (action === 'save') break;

    if (action === 'creds') {
      console.log('');
      if (authMethod === 'basic') {
        username = await input({ message: brand('?') + ' Username' + brand(':'), validate: filled });
        userPassword = await password({ message: brand('?') + ' Password' + brand(':'), mask: '•', validate: filled });
      } else {
        clientId = await input({ message: brand('?') + ' Client ID' + brand(':') });
        clientSecret = await password({ message: brand('?') + ' Client Secret' + brand(':'), mask: '•' });
        username = await input({ message: brand('?') + ' Username' + brand(':'), validate: filled });
        userPassword = await password({ message: brand('?') + ' Password' + brand(':'), mask: '•', validate: filled });
      }
    }
  }

  // ─── Step 5: Permissions & Role ───────────────────────────────────────────
  step(5, 'Permissions & Role');

  sectionLabel('Select which tools to expose to your AI client');
  console.log('');

  const toolPackage = await select<string>({
    message: brand('?') + ' Tool package' + brand(':'),
    choices: TOOL_PACKAGES,
  });

  const writeEnabled = await confirm({
    message: brand('?') + ' Enable write operations ' + dim('(create/update/delete records)') + brand('?'),
    default: false,
  });

  let scriptingEnabled = false;
  let cmdbWriteEnabled = false;
  let atfEnabled = false;

  if (writeEnabled) {
    console.log('');
    sectionLabel('Advanced write permissions');
    console.log(dim('  These unlock powerful features but should be used carefully in production.'));
    console.log('');

    scriptingEnabled = await confirm({
      message: brand('?') + ' Enable script execution ' + dim('(Background Scripts, server-side JS)') + brand('?'),
      default: false,
    });

    cmdbWriteEnabled = await confirm({
      message: brand('?') + ' Enable CMDB write operations ' + dim('(create/update CIs and relationships)') + brand('?'),
      default: false,
    });

    atfEnabled = await confirm({
      message: brand('?') + ' Enable ATF test execution ' + dim('(run Automated Test Framework suites)') + brand('?'),
      default: false,
    });
  }

  const nowAssistEnabled = await confirm({
    message: brand('?') + ' Enable Now Assist / AI features' + brand('?'),
    default: false,
  });

  // ─── Step 6: Component Selection (checkbox multi-select) ───────────────────
  step(6, 'Component Selection');

  sectionLabel('Choose which NowAIKit components to enable');
  console.log(dim('  Use Space to toggle, Enter to confirm. At least one must be selected.'));
  console.log('');

  let selectedComponents: string[] = [];
  while (true) {
    selectedComponents = await checkbox<string>({
      message: brand('?') + ' Enable components ' + dim('(space to toggle, enter to confirm)') + brand(':'),
      choices: [
        {
          name: `${brand('MCP Server')}      ${dim('- AI clients discover and call tools automatically')}`,
          value: 'mcp',
          checked: true,
        },
        {
          name: `${accent('TypeScript SDK')}  ${dim('- import NowAIKit directly in your code')}`,
          value: 'sdk',
          checked: false,
        },
        {
          name: `${teal('AI Skills (Apex)')} ${dim('- expert capabilities (scan, review, build, ops, docs)')}`,
          value: 'apex',
          checked: true,
        },
      ],
    });

    if (selectedComponents.length > 0) break;
    console.log(`  ${warn('!')} At least one component must be selected.`);
    console.log('');
  }

  const mcpEnabled  = selectedComponents.includes('mcp');
  const sdkEnabled  = selectedComponents.includes('sdk');
  const apexEnabled = selectedComponents.includes('apex');

  // Compute legacy integrationMode for backward compat
  let integrationMode: IntegrationMode;
  if (mcpEnabled && sdkEnabled) integrationMode = 'both';
  else if (sdkEnabled) integrationMode = 'sdk';
  else integrationMode = 'mcp';

  console.log('');
  if (mcpEnabled)  console.log(`  ${success('✓')} MCP Server: AI clients will auto-discover your 600+ tools`);
  if (sdkEnabled)  console.log(`  ${success('✓')} TypeScript SDK: import NowAIKit in your project`);
  if (apexEnabled) console.log(`  ${success('✓')} AI Skills (Apex) capabilities enabled`);
  if (!apexEnabled) console.log(`  ${dim('✗')} Apex AI Skills disabled: only MCP tools and ITSM prompts active`);
  console.log('');

  if (sdkEnabled) {
    box([
      white('SDK mode selected'),
      dim('Import NowAIKit in your TypeScript/JavaScript code:'),
      '',
      brand("  import { ServiceNowClient } from 'nowaikit/sdk';"),
      brand("  import { executeDirectly } from 'nowaikit/sdk';"),
      '',
      ...(mcpEnabled ? [] : [dim('MCP client configuration will be skipped.')]),
    ]);
    console.log('');
  }

  if (mcpEnabled && sdkEnabled) {
    console.log(`  ${success('→')} ${dim('Both MCP server and SDK imports will be available.')}`);
    console.log('');
  }

  // ─── Step 7: AI Provider (for Apex capabilities) ──────────────────────────
  let aiProvider: LlmProvider | undefined;
  let aiModel: string | undefined;
  let aiApiKey: string | undefined;
  let aiBaseUrl: string | undefined;

  if (apexEnabled) {
    step(7, 'AI Provider');

    sectionLabel('Configure the LLM for Apex AI capabilities (direct mode)');
    console.log(dim('  AI skills like scan-health need a model when you run them from the terminal.'));
    console.log(dim('  Inside your AI app its own model does this, with no key.'));
    console.log('');

    const detectSpinner = ora({ text: dim('  Detecting local AI providers…'), color: 'cyan' }).start();
    const localProviders = await detectLocalProviders();
    detectSpinner.stop();

    if (localProviders.ollama.running) {
      const modelList = localProviders.ollama.models.length > 0
        ? localProviders.ollama.models.slice(0, 5).join(', ')
        : 'no models pulled yet';
      console.log(`  ${success('✓')} Ollama detected at localhost:11434 (${dim(modelList)})`);
    } else {
      console.log(`  ${dim('✗')} Ollama not detected`);
    }
    if (localProviders.lmstudio.running) {
      const modelList = localProviders.lmstudio.models.length > 0
        ? localProviders.lmstudio.models.slice(0, 3).join(', ')
        : 'model loaded';
      console.log(`  ${success('✓')} LM Studio detected at localhost:1234 (${dim(modelList)})`);
    } else {
      console.log(`  ${dim('✗')} LM Studio not detected`);
    }
    console.log('');

    // Build choices: detected providers first
    type ProviderChoice = { name: string; value: LlmProvider | 'skip' };
    const providerChoices: ProviderChoice[] = [];

    if (localProviders.ollama.running) {
      providerChoices.push({
        name: `${brand('Ollama')} ${dim('(local, detected, running)')}`,
        value: 'ollama',
      });
    } else {
      providerChoices.push({
        name: `${dim('Ollama')} ${dim('(local, not detected)')}`,
        value: 'ollama',
      });
    }

    if (localProviders.lmstudio.running) {
      providerChoices.push({
        name: `${brand('LM Studio')} ${dim('(local, detected, running)')}`,
        value: 'lmstudio',
      });
    } else {
      providerChoices.push({
        name: `${dim('LM Studio')} ${dim('(local, not detected)')}`,
        value: 'lmstudio',
      });
    }

    providerChoices.push(
      { name: `${brand('Claude Code subscription')} ${dim('(your Claude Code CLI, no API key)')}`, value: 'claude-cli' },
      { name: `${brand('Codex subscription')} ${dim('(your Codex CLI, no API key)')}`, value: 'codex-cli' },
      { name: `${accent('Anthropic')} ${dim('(cloud, requires API key)')}`, value: 'anthropic' },
      { name: `${accent('OpenAI')} ${dim('(cloud, requires API key)')}`, value: 'openai' },
      { name: `${accent('Google Gemini')} ${dim('(cloud, requires API key)')}`, value: 'gemini' },
      { name: `${subtle('Skip')} ${dim('(configure later with --provider flag or env var)')}`, value: 'skip' as LlmProvider | 'skip' },
    );

    const selectedProvider = await select<LlmProvider | 'skip'>({
      message: brand('?') + ' Select AI provider' + brand(':'),
      choices: providerChoices,
      default: localProviders.ollama.running ? 'ollama'
        : localProviders.lmstudio.running ? 'lmstudio'
        : 'skip',
    });

    if (selectedProvider !== 'skip') {
      aiProvider = selectedProvider;

      // Model selection for local providers with detected models
      if (selectedProvider === 'ollama' && localProviders.ollama.models.length > 0) {
        const modelChoices = localProviders.ollama.models.map(m => ({
          name: brand(m),
          value: m,
        }));
        aiModel = await select<string>({
          message: brand('?') + ' Select Ollama model' + brand(':'),
          choices: modelChoices,
        });
        console.log(`  ${success('✓')} Ollama configured with ${accent(aiModel)}: no API key needed`);
      } else if (selectedProvider === 'lmstudio' && localProviders.lmstudio.models.length > 0) {
        const modelChoices = localProviders.lmstudio.models.map(m => ({
          name: brand(m),
          value: m,
        }));
        aiModel = await select<string>({
          message: brand('?') + ' Select LM Studio model' + brand(':'),
          choices: modelChoices,
        });
        console.log(`  ${success('✓')} LM Studio configured with ${accent(aiModel)}: no API key needed`);
      } else if (selectedProvider === 'ollama') {
        aiModel = await input({
          message: brand('?') + ' Ollama model name ' + dim('(e.g. qwen3.8, gemma4, gpt-oss:20b)') + brand(':'),
          default: 'qwen3.8',
        });
        console.log(`  ${success('✓')} Ollama configured with ${accent(aiModel)}: no API key needed`);
      } else if (selectedProvider === 'lmstudio') {
        console.log(`  ${success('✓')} LM Studio configured: uses whatever model is loaded`);
      } else if (selectedProvider === 'claude-cli') {
        console.log(`  ${success('✓')} Using your Claude Code subscription: no API key needed. Ensure ${accent('claude')} is on your PATH (or set NOWAIKIT_CLAUDE_BIN).`);
      } else if (selectedProvider === 'codex-cli') {
        console.log(`  ${success('✓')} Using your Codex subscription: no API key needed. Ensure ${accent('codex')} is on your PATH (or set NOWAIKIT_CODEX_BIN).`);
      } else if (selectedProvider === 'anthropic') {
        aiApiKey = await password({
          message: brand('?') + ' Anthropic API key ' + dim('(sk-ant-...)') + brand(':'),
          mask: '•',
        });
        // Fetch available models from Anthropic API
        const anthropicModels = await fetchAnthropicModels(aiApiKey);
        if (anthropicModels.length > 0) {
          aiModel = await select<string>({
            message: brand('?') + ' Select model' + brand(':'),
            choices: anthropicModels.map(m => ({ name: brand(m), value: m })),
            ...(anthropicModels.includes(DEFAULT_MODELS.anthropic) ? { default: DEFAULT_MODELS.anthropic } : {}),
          });
        } else {
          aiModel = await input({
            message: brand('?') + ' Model ' + dim('(API fetch failed, enter manually)') + brand(':'),
            default: DEFAULT_MODELS.anthropic,
          });
        }
        console.log(`  ${success('✓')} Anthropic configured with ${accent(aiModel)}`);
      } else if (selectedProvider === 'openai') {
        aiApiKey = await password({
          message: brand('?') + ' OpenAI API key ' + dim('(sk-...)') + brand(':'),
          mask: '•',
        });
        // Fetch available models from OpenAI API
        const openaiModels = await fetchOpenAIModels(aiApiKey);
        if (openaiModels.length > 0) {
          aiModel = await select<string>({
            message: brand('?') + ' Select model' + brand(':'),
            choices: openaiModels.map(m => ({ name: brand(m), value: m })),
            ...(openaiModels.includes(DEFAULT_MODELS.openai) ? { default: DEFAULT_MODELS.openai } : {}),
          });
        } else {
          aiModel = await input({
            message: brand('?') + ' Model ' + dim('(API fetch failed, enter manually)') + brand(':'),
            default: DEFAULT_MODELS.openai,
          });
        }
        console.log(`  ${success('✓')} OpenAI configured with ${accent(aiModel)}`);
      } else if (selectedProvider === 'gemini') {
        aiApiKey = await password({
          message: brand('?') + ' Google Gemini API key ' + dim('(AIza...)') + brand(':'),
          mask: '•',
        });
        aiModel = await input({
          message: brand('?') + ' Model ' + dim('(e.g. gemini-4-carbon, gemini-4-neon, gemini-helium, gemini-3.8-flash)') + brand(':'),
          default: DEFAULT_MODELS.gemini,
        });
        console.log(`  ${success('✓')} Google Gemini configured with ${accent(aiModel)}`);
      }

      // Advanced: a custom AI base URL (proxy / OpenAI-compatible endpoint) can be set via
      // NOWAIKIT_AI_BASE_URL. No prompt here: it keeps setup short for the common case.
      if (process.env.NOWAIKIT_AI_BASE_URL) aiBaseUrl = process.env.NOWAIKIT_AI_BASE_URL;
    } else {
      console.log(`  ${dim('→')} AI provider skipped: use --provider flag or environment variables when running capabilities.`);
    }
    console.log('');
  }

  // ─── Step 8: Power Tools & Capabilities ─────────────────────────────────────
  step(8, 'Power Tools & Capabilities');

  console.log(`  ${accent('▸')} ${white('Power Tools')} ${dim('advanced features included in NowAIKit')}`);
  console.log('');
  console.log(`    ${brand('fluent_query')}       ${dim('GlideQuery-style queries from your AI: structured,')}`);
  console.log(`                       ${dim('no scripts needed. Filter, aggregate, group, sort.')}`);
  console.log('');
  console.log(`    ${brand('batch_request')}      ${dim('Bundle up to 50 API calls in one request.')}`);
  console.log(`                       ${dim('Much faster when there are many records.')}`);
  console.log('');
  console.log(`    ${brand('execute_script')}     ${dim('Run server-side JavaScript directly on your instance.')}`);
  console.log(`                       ${dim('Requires scripting permission (Step 5).')}`);
  console.log('');
  divider();
  console.log('');

  if (apexEnabled) {
    const skills = skillGroups();
    const skillCount = skills.reduce((n, g) => n + g.names.length, 0);
    console.log(`  ${accent('▸')} ${white(`${skillCount} AI skills`)} ${dim('(run directly from the terminal, no MCP client needed)')}`);
    console.log('');
    for (const { label, names } of skills) {
      console.log(`    ${white(label)}: ${names.map((n) => brand('/' + n)).join(dim(', '))}`);
    }
    console.log('');
    console.log(dim('  Run any capability with: ') + brand('npx nowaikit run <capability>'));
    console.log(dim('  Supports: markdown, ') + accent('PDF (branded)') + dim(', ') + accent('PPTX (slide deck)') + dim(', ') + accent('DOCX (Word)') + dim(' output'));
    console.log(dim('  Generate reports:      ') + brand('npx nowaikit report scan-health --format pdf'));
    console.log(dim('  Works with: ') + accent('Anthropic') + dim(', ') + accent('OpenAI') + dim(', ') + accent('Gemini') + dim(', ') + accent('Ollama') + dim(', ') + accent('LM Studio'));
    console.log(dim('              or your own Claude Code or Codex plan'));
    console.log('');

    console.log(dim('  See them all in detail any time: ') + brand('npx nowaikit capabilities'));
    console.log('');
  } else {
    console.log(`  ${dim('▸')} ${dim('Apex AI Skills disabled, capabilities not loaded.')}`);
    console.log('');
  }

  // ─── Step 9: Prompts, Shortcuts & Resources ────────────────────────────────
  step(9, 'Prompts, Shortcuts & Resources');

  console.log(`  ${accent('▸')} ${white('Slash Commands')} ${dim('(type / in your AI client)')}`);
  console.log('');
  const commands = [
    ['/morning-standup',  'Daily briefing: P1s, SLA breaches, changes'],
    ['/my-tickets',       'All open work assigned to you'],
    ['/p1-alerts',        'Active Priority 1 incidents'],
    ['/my-changes',       'Pending change requests'],
    ['/knowledge-search', 'Search knowledge base'],
    ['/create-incident',  'Guided incident creation'],
    ['/sla-breaches',     'Records breaching SLA'],
    ['/ci-health',        'CMDB CI health check'],
    ['/run-atf',          'Trigger ATF test suite'],
    ['/switch-instance',  'Switch to different instance'],
    ['/deploy-updateset', 'Preview and commit update set'],
  ];
  for (const [cmd, desc] of commands) {
    console.log(`    ${brand(cmd.padEnd(22))} ${dim(desc)}`);
  }

  console.log('');
  console.log(`  ${accent('▸')} ${white('@ Mentions')} ${dim('(type @ to reference live data)')}`);
  console.log('');
  const resources = [
    ['@my-incidents',  'Open incidents assigned to you'],
    ['@open-changes',  'Change requests pending approval'],
    ['@sla-breaches',  'Records breaching SLA'],
    ['@instance:info', 'Current instance metadata'],
    ['@ci:{name}',     'CMDB CI lookup (e.g. @ci:web-prod-01)'],
    ['@kb:{title}',    'KB article search (e.g. @kb:VPN-setup)'],
  ];
  for (const [res, desc] of resources) {
    console.log(`    ${accent(res.padEnd(22))} ${dim(desc)}`);
  }

  console.log('');
  console.log(`  ${dim('Custom commands:')} create a ${brand('nowaikit.commands.json')} ${dim('in your project root.')}`);
  console.log('');

  // ─── Save instance ────────────────────────────────────────────────────────
  const instance: InstanceConfig = {
    name: instanceName.toLowerCase(),
    instanceUrl,
    authMethod,
    username,
    password: userPassword,
    clientId,
    clientSecret,
    authMode,
    writeEnabled,
    scriptingEnabled,
    cmdbWriteEnabled,
    atfEnabled,
    toolPackage,
    nowAssistEnabled,
    integrationMode,
    mcpEnabled,
    sdkEnabled,
    apexEnabled,
    aiProvider,
    aiModel,
    aiApiKey,
    aiBaseUrl,
    group: group || undefined,
    environment,
    addedAt: new Date().toISOString(),
  };

  addInstance(instance);

  box([
    success(`✓ Instance "${instance.name}" saved`),
    dim(`  ~/.config/nowaikit/instances.json`),
  ], success);

  // ─── Step 10: AI Client Installation ──────────────────────────────────────
  step(10, 'Install into AI Client(s)');

  // SDK-only mode: skip MCP client configuration
  if (!mcpEnabled) {
    console.log(`  ${dim('Skipping AI client installation: MCP Server not enabled.')}`);
    console.log('');
    box([
      white('SDK / Apex mode: no MCP client needed'),
      '',
      dim('  Use NowAIKit directly in your code:'),
      brand("    import { ServiceNowClient } from 'nowaikit/sdk';"),
      '',
      dim('  Or run capabilities from the terminal:'),
      brand('    npx nowaikit run scan-health'),
    ]);
    await ensureGlobalCommand();
    await runAutoConfiguration(instance, mcpEnabled, sdkEnabled, []);
    printSummary(instance);
    return;
  }

  const clients = detectClients();
  const detected = clients.filter(c => c.detected && c.id !== 'dotenv');
  const notDetected = clients.filter(c => !c.detected);

  sectionLabel('Detected AI clients on this machine');
  console.log('');
  detected.forEach(c => console.log(`    ${success('✓')} ${white(c.name)}`));
  if (notDetected.length > 0) {
    notDetected
      .filter(c => c.id !== 'dotenv')
      .forEach(c => console.log(`    ${dim('✗')} ${dim(c.name)} ${dim('(not auto-detected, you can still select it below)')}`));
  }
  console.log('');

  // Detection is a hint, not a gate: every client is selectable, so a user who knows they have one
  // (for example Claude Desktop that wasn't auto-detected) can still install into it. The config
  // file and its folder are created if missing.
  const selectable = clients.filter(c => c.id !== 'dotenv');
  const dotenvClient = clients.find(c => c.id === 'dotenv')!;
  const chosen = await checkbox<string>({
    message: brand('?') + ' Install into ' + dim('(space to select, enter to confirm)') + brand(':'),
    pageSize: 18,
    choices: [
      ...selectable.map(c => ({
        name: c.detected ? c.name : `${c.name} ${dim('(not detected)')}`,
        value: c.id,
        checked: c.detected,
      })),
      { name: dotenvClient.name, value: dotenvClient.id, checked: detected.length === 0 },
    ],
  });

  if (chosen.length === 0) {
    console.log(warn('\n  No clients selected. Nothing written.'));
    await ensureGlobalCommand();
    await runAutoConfiguration(instance, mcpEnabled, sdkEnabled, []);
    printSummary(instance);
    return;
  }

  console.log('');
  for (const id of chosen) {
    const client = clients.find(c => c.id === id);
    if (!client) continue;
    const result = writeClientConfig(client, instance);
    if (result.success) {
      console.log(`  ${success('✓')} ${white(client.name)}: ${dim(shortPath(result.message))}`);
      if (client.note) console.log(`    ${dim('→')} ${subtle(client.note)}`);
    } else {
      console.log(`  ${err('✗')} ${white(client.name)}: ${err(shortPath(result.message))}`);
    }
  }

  await ensureGlobalCommand();
  await runAutoConfiguration(instance, mcpEnabled, sdkEnabled, chosen);
  printSummary(instance);
}

// ─── Step 11: Auto-Configuration ──────────────────────────────────────────────
async function runAutoConfiguration(
  instance: InstanceConfig,
  mcpEnabled: boolean,
  sdkEnabled: boolean,
  chosenClientIds: string[]
): Promise<void> {
  step(11, 'Auto-Configuration');

  console.log(isCommandAvailable('nowaikit')
    ? `  ${success('✓')} The ${brand('nowaikit')} command is ready to use`
    : `  ${dim('→')} Use ${brand('npx nowaikit')} where the steps below say nowaikit`);
  console.log('');

  // MCP: detect ALL clients and offer to configure any that weren't already chosen
  if (mcpEnabled) {
    const clients = detectClients();
    const allDetected = clients.filter(c => c.detected && c.id !== 'dotenv');
    const unconfigured = allDetected.filter(c => !chosenClientIds.includes(c.id));

    if (unconfigured.length > 0) {
      console.log(`  ${accent('▸')} ${white('Additional AI clients found')}`);
      console.log('');
      unconfigured.forEach(c => console.log(`    ${warn('○')} ${white(c.name)} ${dim('- not yet configured')}`));
      console.log('');

      const configureAll = await confirm({
        message: brand('?') + ' Auto-configure these additional clients too' + brand('?'),
        default: false,
      });

      if (configureAll) {
        console.log('');
        for (const client of unconfigured) {
          const result = writeClientConfig(client, instance);
          console.log(result.success
            ? `  ${success('✓')} ${white(client.name)}: ${dim(shortPath(result.message))}`
            : `  ${err('✗')} ${white(client.name)}: ${err(shortPath(result.message))}`
          );
        }
      }
    } else {
      console.log(`  ${success('✓')} All detected AI clients are already configured`);
    }
    console.log('');
  }

  // SDK: create starter nowaikit-example.ts in cwd
  if (sdkEnabled) {
    const examplePath = path.join(process.cwd(), 'nowaikit-example.ts');

    if (existsSync(examplePath)) {
      console.log(`  ${dim('→')} ${dim('Starter file already exists:')} ${accent(examplePath)}`);
    } else {
      // Just create it (no prompt): it's harmless, never overwrites, and only runs when SDK is enabled.
      {
        const instanceUrl = instance.instanceUrl;
        const starter = [
          `/**`,
          ` * NowAIKit SDK: starter example`,
          ` * Generated by \`nowaikit setup\``,
          ` *`,
          ` * Docs: https://nowaikit.com/docs/sdk-quickstart`,
          ` */`,
          `import { ServiceNowClient } from 'nowaikit/sdk';`,
          ``,
          `const client = new ServiceNowClient({`,
          `  instanceUrl: '${instanceUrl}',`,
          `  authMethod: '${instance.authMethod}',`,
          instance.authMethod === 'basic'
            ? `  basic: { username: process.env.SN_USERNAME!, password: process.env.SN_PASSWORD! },`
            : `  oauth: { clientId: process.env.SN_CLIENT_ID!, clientSecret: process.env.SN_CLIENT_SECRET!, username: process.env.SN_USERNAME!, password: process.env.SN_PASSWORD! },`,
          `});`,
          ``,
          `// Query open P1 incidents`,
          `const incidents = await client.queryRecords({`,
          `  table: 'incident',`,
          `  query: 'priority=1^state!=6',`,
          `  fields: 'number,short_description,assigned_to,state',`,
          `  limit: 10,`,
          `});`,
          ``,
          `console.log('Open P1 incidents:', incidents.records);`,
          ``,
          `// Create an incident`,
          `const newIncident = await client.createRecord('incident', {`,
          `  short_description: 'Test incident from NowAIKit SDK',`,
          `  priority: '3',`,
          `  category: 'software',`,
          `});`,
          ``,
          `console.log('Created incident:', newIncident.sys_id);`,
        ].join('\n');

        writeFileSync(examplePath, starter, 'utf8');
        console.log(`  ${success('✓')} Created starter file: ${accent(examplePath)} ${dim('(delete if you do not need it)')}`);
      }
    }
    console.log('');
  }

  // Getting Started summary
  console.log(`  ${accent('▸')} ${white('Getting Started')}`);
  console.log('');
  if (mcpEnabled) {
    console.log(`    ${brand('1.')} Close your AI app and open it again`);
    console.log(`    ${brand('2.')} Ask: ${accent('"List my 5 most recent open incidents"')}`);
    console.log(`    ${brand('3.')} Try a slash command: ${accent('/morning-standup')}`);
  } else if (sdkEnabled) {
    console.log(`    ${brand('1.')} Install dependencies: ${accent('npm install nowaikit')}`);
    console.log(`    ${brand('2.')} Run the example: ${accent('npx tsx nowaikit-example.ts')}`);
    console.log(`    ${brand('3.')} Explore capabilities: ${accent('npx nowaikit caps')}`);
  } else {
    console.log(`    ${brand('1.')} Explore capabilities: ${accent('npx nowaikit caps')}`);
    console.log(`    ${brand('2.')} Run a capability: ${accent('npx nowaikit run scan-health')}`);
    console.log(`    ${brand('3.')} See all commands: ${accent('npx nowaikit shortcuts')}`);
  }
  console.log('');
}

// ─── Final summary ──────────────────────────────────────────────────────────
function printSummary(instance: InstanceConfig): void {
  console.log('');
  divider();
  console.log('');

  console.log(teal.bold('  ███╗  ██╗ ██████╗ ██╗    ██╗') + '   ' + gray(' █████╗ ██╗') + '   ' + teal.bold('██╗  ██╗██╗████████╗'));
  console.log(teal.bold('  ████╗ ██║██╔═══██╗██║    ██║') + '   ' + gray('██╔══██╗██║') + '   ' + teal.bold('██║ ██╔╝██║╚══██╔══╝'));
  console.log(teal.bold('  ██╔██╗██║██║   ██║██║ █╗ ██║') + '   ' + gray('███████║██║') + '   ' + teal.bold('█████╔╝ ██║   ██║'));
  console.log(teal.bold('  ██║╚████║██║   ██║██║███╗██║') + '   ' + gray('██╔══██║██║') + '   ' + teal.bold('██╔═██╗ ██║   ██║'));
  console.log(teal.bold('  ██║ ╚███║╚██████╔╝╚███╔███╔╝') + '   ' + gray('██║  ██║██║') + '   ' + teal.bold('██║  ██╗██║   ██║'));
  console.log(teal.bold('  ╚═╝  ╚══╝ ╚═════╝  ╚══╝╚══╝') + '   ' + gray('╚═╝  ╚═╝╚═╝') + '   ' + teal.bold('╚═╝  ╚═╝╚═╝   ╚═╝') + '  ' + teal('✦'));
  console.log('');

  box([
    success('  Setup Complete!'),
    '',
    `${dim('  Instance:')}   ${accent(instance.instanceUrl)}`,
    `${dim('  Name:')}       ${white(instance.name)}`,
    ...(instance.environment ? [`${dim('  Env:')}        ${white(instance.environment)}`] : []),
    ...(instance.group       ? [`${dim('  Group:')}      ${white(instance.group)}`] : []),
    `${dim('  Tools:')}      ${white(instance.toolPackage || 'full')}`,
    `${dim('  Write:')}      ${instance.writeEnabled ? success('enabled') : dim('disabled')}`,
    ...(instance.scriptingEnabled ? [`${dim('  Scripting:')}  ${success('enabled')}`] : []),
    ...(instance.cmdbWriteEnabled ? [`${dim('  CMDB Write:')} ${success('enabled')}`] : []),
    ...(instance.atfEnabled       ? [`${dim('  ATF:')}        ${success('enabled')}`] : []),
    `${dim('  NowAssist:')}  ${instance.nowAssistEnabled ? success('enabled') : dim('disabled')}`,
    `${dim('  MCP:')}        ${instance.mcpEnabled !== false ? success('enabled') : dim('disabled')}`,
    `${dim('  SDK:')}        ${instance.sdkEnabled ? success('enabled') : dim('disabled')}`,
    `${dim('  Apex:')}       ${instance.apexEnabled !== false ? success('enabled') : dim('disabled')}`,
    ...(instance.aiProvider ? [`${dim('  AI:')}         ${success(instance.aiProvider)}${instance.aiModel ? dim(' / ' + instance.aiModel) : ''}`] : []),
  ], brand);

  // ── What's Next ──────────────────────────────────────────────────────────
  console.log('');
  console.log(`  ${accent('▸')} ${white("What's Next")} ${dim('- 3 recommended first actions:')}`);
  console.log('');

  if (instance.mcpEnabled !== false) {
    console.log(`    ${brand('1.')} ${white('Restart your AI client')} ${dim('so it picks up the new MCP server config')}`);
    console.log(`    ${brand('2.')} ${white('Ask your AI')} ${dim('→')} ${accent('"Show me my open P1 incidents"')}`);
    console.log(`    ${brand('3.')} ${white('Try a slash command')} ${dim('→')} ${accent('/morning-standup')}`);
  } else if (instance.sdkEnabled) {
    console.log(`    ${brand('1.')} ${white('Install')} ${dim('→')} ${accent('npm install nowaikit')}`);
    console.log(`    ${brand('2.')} ${white('Run the starter')} ${dim('→')} ${accent('npx tsx nowaikit-example.ts')}`);
    console.log(`    ${brand('3.')} ${white('Explore capabilities')} ${dim('→')} ${accent('nowaikit caps')}`);
  } else {
    console.log(`    ${brand('1.')} ${white('Explore capabilities')} ${dim('→')} ${accent('nowaikit caps')}`);
    console.log(`    ${brand('2.')} ${white('Run a capability')} ${dim('→')} ${accent('nowaikit run scan-health')}`);
    console.log(`    ${brand('3.')} ${white('See all shortcuts')} ${dim('→')} ${accent('nowaikit shortcuts')}`);
  }

  console.log('');
  console.log(`  ${accent('▸')} ${white('Power Tools')} ${dim('(available to your AI automatically):')}`);
  console.log('');
  console.log(`    ${brand('fluent_query')}          ${dim('Structured queries: no scripts needed')}`);
  console.log(`    ${brand('batch_request')}         ${dim('Up to 50 API calls in one request')}`);
  if (instance.scriptingEnabled) {
    console.log(`    ${brand('execute_script')}        ${dim('Run server-side JS on your instance')}`);
  }
  console.log('');

  if (instance.sdkEnabled) {
    console.log(`  ${accent('▸')} ${white('SDK Mode')} ${dim('(import in your TypeScript/JavaScript code):')}`);
    console.log('');
    console.log(`    ${brand("import { ServiceNowClient } from 'nowaikit/sdk';")} `);
    console.log(`    ${brand("import { executeDirectly } from 'nowaikit/sdk';")} `);
    console.log(`    ${brand("import { ServiceNowClient } from 'nowaikit/client';")} ${dim('// just the client')}`);
    console.log('');
  }

  console.log(`  ${accent('▸')} ${white('Direct Mode')} ${dim('(run capabilities from terminal, no MCP client):')}`);
  console.log('');
  console.log(`    ${brand('npx nowaikit capabilities')}    ${dim('List all capabilities')}`);
  console.log(`    ${brand('npx nowaikit run scan-health')} ${dim('Run a capability directly')}`);
  console.log(`    ${brand('npx nowaikit report scan-health')} ${dim('Generate branded PDF report')}`);
  console.log(`    ${brand('nowaikit shortcuts')}           ${dim('Show all commands & keyboard shortcuts')}`);
  console.log('');

  console.log(`  ${accent('▸')} ${white('Manage from the terminal:')}`);
  console.log('');
  console.log(`    ${brand('nowaikit setup --add')}         ${dim('Add another instance')}`);
  console.log(`    ${brand('nowaikit instances list')}      ${dim('Show configured instances')}`);
  console.log(`    ${brand('nowaikit instances remove')}    ${dim('Remove an instance')}`);
  console.log(`    ${brand('nowaikit web')}                 ${dim('Open web dashboard')}`);
  if (instance.authMode === 'per-user') {
    console.log(`    ${brand('nowaikit auth login')}          ${dim('Authenticate as yourself')}`);
  }

  console.log('');
  divider();
  console.log('');
}
