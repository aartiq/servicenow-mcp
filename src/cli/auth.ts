/**
 * `nowaikit auth` subcommands: per-user OAuth / login management.
 *
 * login: opens browser to ServiceNow OAuth consent, stores token
 * logout: removes stored token
 * whoami: show which ServiceNow user is currently authenticated
 */
import { confirm, input, password, select } from '@inquirer/prompts';
import chalk from 'chalk';
import ora from 'ora';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { createHash, randomBytes } from 'crypto';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { listInstances } from './config-store.js';

const b64url = (b: Buffer): string => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Open a URL in the user's default browser (best-effort, cross-platform). */
function openBrowser(url: string): void {
  // --no-browser / NOWAIKIT_NO_BROWSER=1: SSH sessions and headless machines just get the printed link.
  if (process.env.NOWAIKIT_NO_BROWSER === '1') return;
  try {
    if (process.platform === 'darwin') {
      spawn('open', [url], { stdio: 'ignore', detached: true }).unref();
    } else if (process.platform === 'win32') {
      // NOT `cmd /c start` - cmd treats the `&` in an OAuth URL as a command separator and breaks it.
      // rundll32 gets the full URL as a single argument, so query strings survive intact.
      spawn('rundll32', ['url.dll,FileProtocolHandler', url], { stdio: 'ignore', detached: true }).unref();
    } else {
      spawn('xdg-open', [url], { stdio: 'ignore', detached: true }).unref();
    }
  } catch { /* best effort; the URL is also printed for manual open */ }
}

/**
 * The wide NowAIKit logo. ServiceNow stretches the logo on its Allow screen to a wide strip, so a square
 * picture comes out squashed and a wide vector one doesn't.
 */
export const SIGN_IN_LOGO_URL = 'https://nowaikit.com/assets/nowaikit-wordmark-light.svg';

/** The page the browser lands on after ServiceNow sends it back. Pass the reason when sign-in failed. */
export function signInResultPage(failure?: string): string {
  const title = failure ? 'Sign-in failed' : 'You are signed in';
  const text = failure
    ? `${failure.replace(/[^\w .,:-]/g, ' ').slice(0, 200).replace(/[.\s]+$/, '')}. Go back to your terminal and try again.`
    : 'You can close this tab and go back to your terminal.';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>${title} | NowAIKit</title></head>`
    + '<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#F4F7FA;color:#0A1628;font-family:system-ui,-apple-system,\'Segoe UI\',sans-serif">'
    + '<main style="background:#fff;border-radius:16px;padding:48px 40px;margin:16px;max-width:440px;text-align:center;box-shadow:0 8px 32px rgba(10,22,40,.08)">'
    + `<img src="${SIGN_IN_LOGO_URL}" alt="NowAIKit" width="221" height="50" style="max-width:100%">`
    + `<h1 style="font-size:24px;margin:32px 0 8px;color:${failure ? '#B42318' : '#007A62'}">${title}</h1><p style="font-size:16px;line-height:1.5;margin:0">${text}</p></main></body></html>`;
}

/** Long enough for single sign-on with a second factor. The user can paste the address at any time instead. */
const SIGN_IN_WAIT_MS = 600_000;

/**
 * Loopback OAuth capture (RFC 8252): run a tiny local server on the redirect port, open the browser,
 * and capture the ?code= automatically so the user never pastes anything. Rejects if the port can't
 * bind or the flow times out, so the caller can fall back to the manual paste prompt.
 */
function captureCodeViaLoopback(authUrl: string, port: number, expectedState?: string, stop?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      try {
        const u = new URL(req.url || '/', `http://127.0.0.1:${port}`);
        if (u.pathname !== '/callback') { res.writeHead(404); res.end('Not found'); return; }
        const code = u.searchParams.get('code');
        const err = u.searchParams.get('error');
        const returnedState = u.searchParams.get('state');
        // CSRF guard: the state returned must match the one we sent.
        const stateOk = !expectedState || returnedState === expectedState;
        const ok = !!code && stateOk;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' });
        res.end(signInResultPage(ok ? undefined : err || (!stateOk ? 'state mismatch' : 'no authorization code returned')));
        // Drop the browser's keep-alive connection too, or the CLI waits for the tab to close before exiting.
        server.close();
        server.closeAllConnections?.();
        if (!stateOk) { reject(new Error('state mismatch (possible CSRF)')); return; }
        if (code) resolve(code); else reject(new Error(err || 'no code in callback'));
      } catch (e) { try { res.writeHead(500); res.end(); } catch { /* noop */ } server.close(); reject(e as Error); }
    });
    server.on('error', (e) => reject(e));
    server.listen(port, '127.0.0.1', () => openBrowser(authUrl));
    // Cleared once the server closes, so a finished sign-in doesn't keep the CLI alive.
    const timer = setTimeout(() => { try { server.close(); } catch { /* noop */ } reject(new Error('timed out waiting for browser sign-in')); }, SIGN_IN_WAIT_MS);
    server.on('close', () => clearTimeout(timer));
    stop?.addEventListener('abort', () => { server.close(); server.closeAllConnections?.(); clearTimeout(timer); }, { once: true });
  });
}

/**
 * The sign-in code from what the user pasted: the whole address the browser ended on, or just the code.
 * Returns a message instead when the address can't be used.
 */
export function codeFromPaste(pasted: string, expectedState: string): { code: string } | { problem: string } {
  const text = pasted.trim();
  if (!/[?&=]/.test(text)) return { code: text };
  const params = new URLSearchParams(text.slice(text.indexOf('?') + 1).replace(/#.*$/, ''));
  const refused = params.get('error');
  if (refused) return { problem: `ServiceNow refused the sign-in (${refused.replace(/[^\w .-]/g, ' ').slice(0, 80)}).` };
  const code = params.get('code');
  if (!code) return { problem: 'There is no sign-in code in that address. Copy the address after you chose Allow.' };
  const state = params.get('state');
  if (state && state !== expectedState) return { problem: 'That address is from an earlier sign-in. Use the link above and copy the new address.' };
  return { code };
}

/** The id NowAIKit's own sign-in app has on every instance, so nobody has to look one up or type it. */
export const NOWAIKIT_CLIENT_ID = 'nowaikit-cli';
/** The sign-in app ServiceNow ships with its SDK, the default in the open source `now-sdk`. */
export const SDK_CLIENT_ID = '543e5655f77746a28228c6009a599dfb';
/** ServiceNow's page that shows the SDK sign-in code. ServiceNow opens it to admins only. */
const SDK_REDIRECT = '/sdk-oauth.do';

const pkcePair = () => {
  const verifier = b64url(randomBytes(32));
  return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) };
};

function authorizeUrl(instanceUrl: string, clientId: string, redirectUri: string, state: string, challenge?: string): string {
  return `${instanceUrl}/oauth_auth.do?response_type=code&client_id=${encodeURIComponent(clientId)}`
    + `&redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}`
    + (challenge ? `&code_challenge=${challenge}&code_challenge_method=S256` : '');
}

/**
 * Which browser sign-ins this instance accepts, asked without signing in: ServiceNow sends a known app on
 * to its login page and answers 401 for one it doesn't know.
 */
export async function detectSignIns(instanceUrl: string): Promise<{ nowaikit: boolean; sdk: boolean }> {
  const accepts = async (clientId: string, redirectUri: string): Promise<boolean> => {
    try {
      const r = await fetch(authorizeUrl(instanceUrl, clientId, redirectUri, 'check', pkcePair().challenge), { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
      await r.body?.cancel();
      return r.status >= 300 && r.status < 400;
    } catch { return false; }
  };
  const [nowaikit, sdk] = await Promise.all([accepts(NOWAIKIT_CLIENT_ID, 'http://localhost:8765/callback'), accepts(SDK_CLIENT_ID, SDK_REDIRECT)]);
  return { nowaikit, sdk };
}

async function askForAddress(message: string, state: string, stop?: AbortSignal): Promise<string> {
  const pasted = await input({
    message,
    validate: (v) => { const r = codeFromPaste(v, state); return 'problem' in r ? r.problem : true; },
  }, stop ? { signal: stop } : undefined);
  const r = codeFromPaste(pasted, state);
  return 'code' in r ? r.code : '';
}

/** Wait for the browser and accept a pasted address at the same time, whichever comes first. */
async function waitForCode(authUrl: string, port: number, state: string): Promise<string> {
  const stop = new AbortController();
  const fromBrowser = captureCodeViaLoopback(authUrl, port, state, stop.signal);
  if (!process.stdin.isTTY) return fromBrowser;
  const typed = askForAddress('Waiting for your browser. If it cannot open the last page, paste its address here:', state, stop.signal);
  // The loser of the race ends with an error nobody waits for.
  fromBrowser.catch(() => {}); typed.catch(() => {});
  try { return await Promise.race([fromBrowser, typed]); } finally { stop.abort(); }
}

/** First port in the list nothing else is listening on (the OAuth callback listener needs it free). */
export async function pickLoopbackPort(ports: number[]): Promise<number> {
  const { connect } = await import('node:net');
  // Something already answering on localhost (IPv4 or IPv6) would catch the browser's callback, so a
  // port only counts as free when nothing accepts a connection on either loopback address.
  const answers = (port: number, host: string) => new Promise<boolean>((resolve) => {
    const sock = connect({ port, host });
    const done = (v: boolean) => { sock.destroy(); resolve(v); };
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
    sock.setTimeout(500, () => done(false));
  });
  for (const p of ports) {
    if (!(await answers(p, '127.0.0.1')) && !(await answers(p, '::1'))) return p;
  }
  return ports[0]!;
}

interface UserToken {
  instanceUrl: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  snUser: string;
  snUserSysId: string;
}

interface TokenStore {
  tokens: Record<string, UserToken>;
}

function tokenPath(): string {
  const dir = join(homedir(), '.config', 'nowaikit');
  // mode is honored on POSIX (owner-only) and harmlessly ignored on Windows,
  // where the file is already scoped to the user profile.
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  return join(dir, 'tokens.json');
}

function loadTokens(): TokenStore {
  const p = tokenPath();
  if (!existsSync(p)) return { tokens: {} };
  try {
    return JSON.parse(readFileSync(p, 'utf8')) as TokenStore;
  } catch {
    return { tokens: {} };
  }
}

function saveTokens(store: TokenStore): void {
  const p = tokenPath();
  // tokens.json holds OAuth access + refresh tokens: keep it owner-only.
  // `mode` only applies when the file is created, so also chmod an existing file.
  // Both are POSIX-effective and safely ignored/no-op on Windows (user-profile scoped).
  writeFileSync(p, JSON.stringify(store, null, 2), { encoding: 'utf8', mode: 0o600 });
  try { chmodSync(p, 0o600); } catch { /* Windows / restricted FS: ignore */ }
}

function tokenKey(instanceUrl: string): string {
  return instanceUrl.replace(/https?:\/\//, '').replace(/[^a-z0-9]/gi, '_');
}

/**
 * Sign in through the browser and keep the token. With ServiceNow's SDK app the user copies a code from the
 * instance; with any other app the browser hands it over by itself. Returns whether the sign-in worked.
 */
export async function browserSignIn(instance: { instanceUrl: string; clientId: string; clientSecret?: string }): Promise<boolean> {
  const { instanceUrl, clientId, clientSecret } = instance;
  const sdk = clientId === SDK_CLIENT_ID;
  // PKCE only without a client secret, so apps set up with a secret keep the request they have today.
  const pkce = clientSecret ? undefined : pkcePair();
  const state = b64url(randomBytes(16));
  let redirectUri = SDK_REDIRECT;
  let port = 0;
  if (!sdk) {
    // 8765 is what the docs tell people to register. With NOWAIKIT_OAUTH_PORT the app's redirect URL must match.
    port = Number(process.env.NOWAIKIT_OAUTH_PORT) || (await pickLoopbackPort([8765, 8766, 8767]));
    redirectUri = `http://localhost:${port}/callback`;
    if (port !== 8765 && !process.env.NOWAIKIT_OAUTH_PORT) {
      console.log(chalk.dim(`Port 8765 is in use on this machine, so sign-in uses ${port}. Apps created by \`nowaikit setup\` 5.0+ allow it;`));
      console.log(chalk.dim(`for an older OAuth app add ${redirectUri} to its Redirect URL, or free port 8765.`));
    }
  }
  const authUrl = authorizeUrl(instanceUrl, clientId, redirectUri, state, pkce?.challenge);

  console.log(chalk.cyan('Opening your browser to sign in…'));
  console.log(chalk.dim('If it does not open, use this URL:'));
  console.log(chalk.underline(authUrl));
  console.log('');
  let code: string;
  if (sdk) {
    openBrowser(authUrl);
    code = await askForAddress('Choose Allow, copy the code ServiceNow shows and paste it here:', state);
  } else {
    // The browser hands the code over by itself (RFC 8252). Pasting the address works at any time, for a
    // browser on another computer or a page that can't reach this one.
    try {
      code = await waitForCode(authUrl, port, state);
    } catch (e) {
      if (e instanceof Error && e.name === 'ExitPromptError') throw e; // Ctrl+C
      console.log('');
      console.log(chalk.yellow('Could not capture the sign-in automatically.'));
      console.log(chalk.dim('If the browser showed a ServiceNow error, this instance may not have the NowAIKit OAuth app installed.'));
      console.log(chalk.cyan('Open the URL above in your browser to sign in, then paste the address it ends on.'));
      console.log('');
      code = await askForAddress('Paste the address (or leave blank to stop):', state);
    }
  }
  if (!code) return false;

  const spinner = ora('Finishing sign-in…').start();
  try {
    const body = new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, code, redirect_uri: redirectUri });
    if (clientSecret) body.set('client_secret', clientSecret);
    if (pkce) body.set('code_verifier', pkce.verifier);
    const resp = await fetch(`${instanceUrl}/oauth_token.do`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!resp.ok) {
      spinner.fail(chalk.red(`ServiceNow did not accept the sign-in: ${resp.status} ${resp.statusText}`));
      return false;
    }
    const data = await resp.json() as { access_token: string; refresh_token: string; expires_in: number };

    // Which ServiceNow user this sign-in belongs to.
    const meResp = await fetch(`${instanceUrl}/api/now/ui/user/current_user`, {
      headers: { Authorization: `Bearer ${data.access_token}`, Accept: 'application/json' },
    });
    const me = (await meResp.json() as { result?: { user_name?: string; name?: string; user_sys_id?: string; sys_id?: string } }).result;
    const snUser = me?.user_name || me?.name || 'unknown';

    const store = loadTokens();
    store.tokens[tokenKey(instanceUrl)] = {
      instanceUrl,
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: Date.now() + data.expires_in * 1000 * 0.9,
      snUser,
      snUserSysId: me?.user_sys_id || me?.sys_id || '',
    };
    saveTokens(store);
    spinner.succeed(chalk.green(`Authenticated as ${snUser} on ${instanceUrl}`));
    return true;
  } catch (err) {
    spinner.fail(chalk.red(`Error: ${err instanceof Error ? err.message : String(err)}`));
    return false;
  }
}

export async function authLogin(opts: { instance?: string; browser?: boolean } = {}): Promise<void> {
  if (opts.browser === false) process.env.NOWAIKIT_NO_BROWSER = '1';
  const instances = listInstances();
  if (instances.length === 0) {
    console.log(chalk.yellow('No instances configured. Run `nowaikit setup` first.'));
    return;
  }
  if (opts.instance && !instances.some(i => i.name.toLowerCase() === opts.instance!.toLowerCase())) {
    console.log(chalk.red(`No instance named "${opts.instance}". Configured: ${instances.map(i => i.name).join(', ')}`));
    process.exitCode = 1;
    return;
  }

  // Pick by the unique instance NAME, not the URL: several instances can share one instanceUrl
  // (e.g. a basic and an OAuth config for the same box), and keying on the URL would resolve to the
  // wrong one (the first match), silently using the wrong auth method.
  const instanceName = opts.instance
    ? instances.find(i => i.name.toLowerCase() === opts.instance!.toLowerCase())!.name
    : instances.length === 1
    ? instances[0]!.name
    : await select<string>({
        message: 'Choose instance to authenticate against:',
        choices: instances.map(i => ({
          name: `${i.name} (${i.instanceUrl}) [${i.authMethod === 'oauth' && i.clientId ? 'OAuth' : 'basic'}]`,
          value: i.name,
        })),
      });

  const instance = instances.find(i => i.name === instanceName);
  if (!instance) return;
  const instanceUrl = instance.instanceUrl;
  console.log('');
  console.log(chalk.bold('Per-user OAuth login'));
  console.log(chalk.dim('Your queries will run in your own ServiceNow permission context.'));
  console.log('');

  if (instance.authMethod === 'oauth' && instance.clientId) {
    const signedIn = await browserSignIn({ instanceUrl, clientId: instance.clientId, clientSecret: instance.clientSecret });
    if (!signedIn && await confirm({ message: 'The browser sign-in did not finish. Sign in with your ServiceNow username and password instead?', default: false })) {
      await basicAuthLogin(instanceUrl);
    }
  } else {
    console.log(chalk.dim('This instance is configured for basic auth. For an SSO or MFA instance, set up OAuth with `nowaikit setup` instead.'));
    await basicAuthLogin(instanceUrl);
  }
}

/**
 * Validate a connection end-to-end without any AI client: stored token, a live authenticated API
 * call, and (for OAuth) a refresh_token exchange to confirm the client id/secret still mint tokens.
 * Prints a clear pass/fail per check with an actionable hint on failure.
 */
export async function authTest(opts: { instance?: string } = {}): Promise<void> {
  const instances = listInstances();
  if (instances.length === 0) {
    console.log(chalk.yellow('No instances configured. Run `nowaikit setup` first.'));
    return;
  }
  const named = opts.instance ? instances.find(i => i.name.toLowerCase() === opts.instance!.toLowerCase()) : undefined;
  if (opts.instance && !named) {
    console.log(chalk.red(`No instance named "${opts.instance}".`));
    process.exitCode = 1;
    return;
  }
  const instanceName = named ? named.name : instances.length === 1
    ? instances[0]!.name
    : await select<string>({
        message: 'Test which instance?',
        choices: instances.map(i => ({ name: `${i.name} (${i.instanceUrl})`, value: i.name })),
      });
  const instance = instances.find(i => i.name === instanceName);
  if (!instance) return;
  const url = instance.instanceUrl;
  console.log('');
  console.log(chalk.bold(`Testing ${instance.name} → ${url}`));
  console.log('');

  // 1. stored token
  const stored = getStoredToken(url);
  if (!stored) {
    console.log(chalk.red('  ✗ No stored token.') + chalk.dim('  Run `nowaikit auth login`.'));
    return;
  }
  const expiredNote = Date.now() > stored.expiresAt ? chalk.yellow(' (expired, will try to refresh)') : '';
  console.log(chalk.green(`  ✓ Stored token for ${chalk.bold(stored.snUser)}`) + expiredNote);

  // 2. obtain a valid token (refreshes OAuth if needed)
  const tok = await getValidUserToken(url);
  if (!tok) {
    console.log(chalk.red('  ✗ Could not obtain a valid token.') + chalk.dim('  Run `nowaikit auth login`.'));
    return;
  }
  const isBasic = instance.authMethod === 'basic' || !tok.refreshToken;
  const authHeader = isBasic ? `Basic ${tok.accessToken}` : `Bearer ${tok.accessToken}`;

  // 3. live authenticated call
  try {
    const resp = await fetch(`${url}/api/now/table/incident?sysparm_limit=1&sysparm_fields=number`, {
      headers: { Authorization: authHeader, Accept: 'application/json' },
    });
    if (resp.ok) {
      console.log(chalk.green('  ✓ Live authenticated API call succeeded (read the incident table)'));
    } else if (resp.status === 401) {
      console.log(chalk.red('  ✗ Live call returned 401 Unauthorized.'));
      console.log(chalk.dim(isBasic
        ? '    Basic credentials rejected: likely an SSO/federated account (no local password) or the basic-auth restriction. Switch this connection to OAuth.'
        : '    Token rejected: run `nowaikit auth login` to re-authenticate.'));
    } else if (resp.status === 403) {
      console.log(chalk.red('  ✗ Live call returned 403 Forbidden.'));
      console.log(chalk.dim('    Authenticated but not authorized. For OAuth, uncheck "Enforce Token Restriction" on the OAuth app; otherwise check the user\'s roles/ACLs.'));
    } else {
      console.log(chalk.red(`  ✗ Live call returned ${resp.status} ${resp.statusText}.`));
    }
  } catch (e) {
    console.log(chalk.red(`  ✗ Live call error: ${e instanceof Error ? e.message : String(e)}`));
  }

  // 4. OAuth refresh check (confirms client id + secret)
  if (!isBasic && instance.clientId && stored.refreshToken) {
    try {
      const body = new URLSearchParams({ grant_type: 'refresh_token', client_id: instance.clientId, refresh_token: stored.refreshToken });
      if (instance.clientSecret) body.set('client_secret', instance.clientSecret);
      const resp = await fetch(`${url}/oauth_token.do`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      if (resp.ok) {
        console.log(chalk.green(`  ✓ OAuth refresh works (${instance.clientSecret ? 'Client ID + Secret are valid' : 'public PKCE client, no secret needed'})`));
      } else {
        const txt = await resp.text();
        console.log(chalk.red(`  ✗ OAuth refresh failed: ${resp.status}`));
        if (/invalid_client/.test(txt)) console.log(chalk.dim('    invalid_client → wrong Client ID or Secret. Re-check against the OAuth app.'));
        else if (/invalid_grant/.test(txt)) console.log(chalk.dim('    invalid_grant → refresh token expired or revoked. Run `nowaikit auth login`.'));
      }
    } catch (e) {
      console.log(chalk.dim(`  (refresh check skipped: ${e instanceof Error ? e.message : String(e)})`));
    }
  }
  console.log('');
}

/**
 * Per-user basic-auth login: the fallback that needs NO OAuth app on the instance. The user enters
 * their own ServiceNow username and password, so queries still run in their own permission context.
 * Works only where the instance permits basic REST auth and the user has a local password; on
 * SSO-only / MFA-enforced instances this is not available and the OAuth app (or Entra) is required.
 */
async function basicAuthLogin(instanceUrl: string): Promise<void> {
  const username = await input({ message: 'Your ServiceNow username:' });
  const pass = await password({ message: 'Your ServiceNow password:', mask: '•' });

  const spinner = ora('Verifying credentials…').start();
  try {
    const creds = Buffer.from(`${username}:${pass}`).toString('base64');
    const resp = await fetch(
      `${instanceUrl}/api/now/table/sys_user?sysparm_query=user_name=${encodeURIComponent(username)}&sysparm_limit=1`,
      { headers: { Authorization: `Basic ${creds}`, Accept: 'application/json' } }
    );
    if (!resp.ok) {
      spinner.fail(chalk.red(`Auth failed: ${resp.status} ${resp.statusText}`));
      if (resp.status === 401) console.log(chalk.dim('If this instance is SSO-only or blocks basic REST auth, use the OAuth app path instead.'));
      return;
    }
    const data = await resp.json() as { result?: Array<{ sys_id?: { value: string }; user_name?: { value: string } }> };
    const snUserSysId = data.result?.[0]?.sys_id?.value || '';

    const store = loadTokens();
    store.tokens[tokenKey(instanceUrl)] = {
      instanceUrl,
      accessToken: creds,
      refreshToken: '',
      expiresAt: Date.now() + 365 * 24 * 60 * 60 * 1000, // basic auth doesn't expire
      snUser: username,
      snUserSysId,
    };
    saveTokens(store);

    spinner.succeed(chalk.green(`Saved credentials for ${username} on ${instanceUrl}`));
  } catch (err) {
    spinner.fail(chalk.red(`Error: ${err instanceof Error ? err.message : String(err)}`));
  }
}

export function authLogout(instanceUrl?: string): void {
  const store = loadTokens();
  if (instanceUrl) {
    const key = tokenKey(instanceUrl);
    if (store.tokens[key]) {
      delete store.tokens[key];
      saveTokens(store);
      console.log(chalk.green(`Logged out from ${instanceUrl}`));
    } else {
      console.log(chalk.yellow(`No token found for ${instanceUrl}`));
    }
  } else {
    store.tokens = {};
    saveTokens(store);
    console.log(chalk.green('Logged out from all instances'));
  }
}

export function authWhoami(): void {
  const store = loadTokens();
  const tokens = Object.values(store.tokens);
  if (tokens.length === 0) {
    console.log(chalk.dim('Not authenticated. Run `nowaikit auth login`'));
    return;
  }
  for (const t of tokens) {
    const expired = Date.now() > t.expiresAt;
    const status = expired ? chalk.red('(expired)') : chalk.green('(active)');
    console.log(`  ${t.instanceUrl} → ${chalk.bold(t.snUser)} ${status}`);
  }
}

export function getStoredToken(instanceUrl: string): UserToken | undefined {
  const store = loadTokens();
  return store.tokens[tokenKey(instanceUrl)];
}

/**
 * Return a currently-valid stored token for an instance, refreshing it first if it is expired (or
 * within 60s of expiry) and a refresh token + OAuth client are available. Persists the rotated
 * token. Returns undefined if there is no stored token. Never throws (falls back to the stale token
 * so the caller can still try, and the client will refresh reactively on a 401).
 */
export async function getValidUserToken(instanceUrl: string): Promise<UserToken | undefined> {
  const store = loadTokens();
  const key = tokenKey(instanceUrl);
  const t = store.tokens[key];
  if (!t) return undefined;
  // Basic-auth stored creds (no refresh token) or a token that is still fresh: use as-is.
  if (!t.refreshToken || Date.now() < t.expiresAt - 60_000) return t;
  const inst = listInstances().find(i => i.instanceUrl === instanceUrl);
  if (!inst?.clientId) return t; // cannot refresh without the OAuth client id
  try {
    const body = new URLSearchParams({ grant_type: 'refresh_token', client_id: inst.clientId, refresh_token: t.refreshToken });
    if (inst.clientSecret) body.set('client_secret', inst.clientSecret);
    const resp = await fetch(`${instanceUrl}/oauth_token.do`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!resp.ok) return t;
    const data = await resp.json() as { access_token: string; refresh_token?: string; expires_in?: number };
    t.accessToken = data.access_token;
    if (data.refresh_token) t.refreshToken = data.refresh_token;
    t.expiresAt = Date.now() + (data.expires_in ? data.expires_in * 1000 * 0.9 : 25 * 60 * 1000);
    store.tokens[key] = t;
    saveTokens(store);
    return t;
  } catch {
    return t;
  }
}

/** Persist a refreshed per-user token (used as the client's onTokenRefreshed callback). */
export function persistRefreshedToken(instanceUrl: string, t: { accessToken: string; refreshToken: string; expiresAt: number }): void {
  const store = loadTokens();
  const key = tokenKey(instanceUrl);
  const existing = store.tokens[key];
  store.tokens[key] = {
    instanceUrl,
    accessToken: t.accessToken,
    refreshToken: t.refreshToken,
    expiresAt: t.expiresAt,
    snUser: existing?.snUser || 'unknown',
    snUserSysId: existing?.snUserSysId || '',
  };
  saveTokens(store);
}
