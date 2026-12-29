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
import { spawn } from 'node:child_process';
import { listInstances } from './config-store.js';
import { codeFromPaste, loadTokens, saveTokens, startBrowserSignIn, tokenKey, type BrowserSignIn, type UserToken } from './sign-in.js';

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

async function askForAddress(message: string, state: string, stop?: AbortSignal): Promise<string> {
  const pasted = await input({
    message,
    validate: (v) => { const r = codeFromPaste(v, state); return 'problem' in r ? r.problem : true; },
  }, stop ? { signal: stop } : undefined);
  const r = codeFromPaste(pasted, state);
  return 'code' in r ? r.code : '';
}

/** Wait for the browser and accept a pasted address at the same time, whichever comes first. */
async function waitForCode(signIn: BrowserSignIn): Promise<string> {
  const stop = new AbortController();
  const fromBrowser = signIn.waitForBrowser(() => openBrowser(signIn.url), stop.signal);
  if (!process.stdin.isTTY) return fromBrowser;
  const typed = askForAddress('Waiting for your browser. If it cannot open the last page, paste its address here:', signIn.state, stop.signal);
  // The loser of the race ends with an error nobody waits for.
  fromBrowser.catch(() => {}); typed.catch(() => {});
  try { return await Promise.race([fromBrowser, typed]); } finally { stop.abort(); }
}

/**
 * Sign in through the browser and keep the token. With ServiceNow's SDK app the user copies a code from the
 * instance; with any other app the browser hands it over by itself. Returns whether the sign-in worked.
 */
export async function browserSignIn(instance: { instanceUrl: string; clientId: string; clientSecret?: string }): Promise<boolean> {
  const signIn = await startBrowserSignIn(instance);
  if (!signIn.needsCode && !signIn.redirectUri.includes(':8765/') && !process.env.NOWAIKIT_OAUTH_PORT) {
    console.log(chalk.dim('Port 8765 is in use on this machine, so sign-in uses another one. Apps created by `nowaikit setup` 5.0+ allow it;'));
    console.log(chalk.dim(`for an older OAuth app add ${signIn.redirectUri} to its Redirect URL, or free port 8765.`));
  }
  const finish = async (code: string): Promise<boolean> => {
    const spinner = ora('Finishing sign-in…').start();
    try {
      const user = await signIn.finish(code);
      spinner.succeed(chalk.green(`Authenticated as ${user} on ${instance.instanceUrl}`));
      return true;
    } catch (err) {
      spinner.fail(chalk.red(err instanceof Error ? err.message : String(err)));
      return false;
    }
  };

  console.log(chalk.cyan('Opening your browser to sign in…'));
  console.log(chalk.dim('If it does not open, use this URL:'));
  console.log(chalk.underline(signIn.url));
  console.log('');
  if (signIn.needsCode) {
    // ServiceNow's codes last about 90 seconds, so a late or wrong one gets a fresh page instead of an error.
    for (let attempt = 1; ; attempt++) {
      openBrowser(signIn.url);
      const code = await askForAddress('Choose Allow, copy the code ServiceNow shows and paste it here within a minute:', signIn.state);
      if (!code) return false;
      if (await finish(code)) return true;
      if (attempt === 3) return false;
      console.log(chalk.dim('The code may have run out. The page opens again with a new one.'));
      console.log('');
    }
  }
  // Pasting the address works at any time, for a browser on another computer or a page that can't reach this one.
  let code: string;
  try {
    code = await waitForCode(signIn);
  } catch (e) {
    if (e instanceof Error && e.name === 'ExitPromptError') throw e; // Ctrl+C
    console.log('');
    console.log(chalk.yellow('Could not capture the sign-in automatically.'));
    console.log(chalk.dim('If the browser showed a ServiceNow error, this instance may not have the NowAIKit OAuth app installed.'));
    console.log(chalk.cyan('Open the URL above in your browser to sign in, then paste the address it ends on.'));
    console.log('');
    code = await askForAddress('Paste the address (or leave blank to stop):', signIn.state);
  }
  return code ? finish(code) : false;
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
