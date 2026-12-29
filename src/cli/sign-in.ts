/**
 * Browser sign-in without any screens of its own, shared by `nowaikit setup`, `nowaikit auth login` and the
 * desktop app: which sign-ins an instance accepts, the ServiceNow address to open, and the saved token.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { createHash, randomBytes } from 'crypto';
import { createServer } from 'node:http';

const b64url = (b: Buffer): string => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');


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

/** The id NowAIKit's own sign-in app has on every instance, so nobody has to look one up or type it. */
export const NOWAIKIT_CLIENT_ID = 'nowaikit-cli';
/** The sign-in app ServiceNow ships with its SDK, the default in the open source `now-sdk`. */
/** Where an admin switches the browser sign-in on for everyone at their company. */
export const adminSetupUrl = (instanceUrl: string): string => `https://mcp.nowaikit.com/enable?instance=${new URL(instanceUrl).hostname}`;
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

/**
 * The sign-in code from what the user pasted: the whole address the browser ended on, or just the code.
 * Returns a message instead when the address can't be used.
 */
export function codeFromPaste(pasted: string, expectedState: string): { code: string } | { problem: string } {
  const text = pasted.trim();
  if (!/^https?:|[?&]|\b(code|error)=/i.test(text)) return { code: text };
  const params = new URLSearchParams(text.slice(text.indexOf('?') + 1).replace(/#.*$/, ''));
  const refused = params.get('error');
  if (refused) return { problem: `ServiceNow refused the sign-in (${refused.replace(/[^\w .-]/g, ' ').slice(0, 80)}).` };
  const code = params.get('code');
  if (!code) return { problem: 'There is no sign-in code in that address. Copy the address after you chose Allow.' };
  const state = params.get('state');
  if (state && state !== expectedState) return { problem: 'That address is from an earlier sign-in. Use the link above and copy the new address.' };
  return { code };
}

/** Long enough for single sign-on with a second factor. The user can paste the address at any time instead. */
const SIGN_IN_WAIT_MS = 600_000;

/**
 * Loopback OAuth capture (RFC 8252): run a tiny local server on the redirect port, open the browser,
 * and capture the ?code= automatically so the user never pastes anything. Rejects if the port can't
 * bind or the flow times out, so the caller can fall back to the manual paste prompt.
 */
function captureCodeViaLoopback(open: () => void, port: number, expectedState: string, stop?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      try {
        const u = new URL(req.url || '/', `http://127.0.0.1:${port}`);
        if (u.pathname !== '/callback') { res.writeHead(404); res.end('Not found'); return; }
        const code = u.searchParams.get('code');
        const err = u.searchParams.get('error');
        const returnedState = u.searchParams.get('state');
        // CSRF guard: the state returned must match the one we sent.
        const stateOk = returnedState === expectedState;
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
    server.listen(port, '127.0.0.1', open);
    // Cleared once the server closes, so a finished sign-in doesn't keep the CLI alive.
    const timer = setTimeout(() => { try { server.close(); } catch { /* noop */ } reject(new Error('timed out waiting for browser sign-in')); }, SIGN_IN_WAIT_MS);
    server.on('close', () => clearTimeout(timer));
    stop?.addEventListener('abort', () => { server.close(); server.closeAllConnections?.(); clearTimeout(timer); }, { once: true });
  });
}

/** First port in the list nothing else is listening on (the OAuth callback listener needs it free). */
async function pickLoopbackPort(ports: number[]): Promise<number> {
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

export interface UserToken {
  instanceUrl: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  snUser: string;
  snUserSysId: string;
}

export interface TokenStore {
  tokens: Record<string, UserToken>;
}

function tokenPath(): string {
  const dir = join(homedir(), '.config', 'nowaikit');
  // mode is honored on POSIX (owner-only) and harmlessly ignored on Windows,
  // where the file is already scoped to the user profile.
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  return join(dir, 'tokens.json');
}

export function loadTokens(): TokenStore {
  const p = tokenPath();
  if (!existsSync(p)) return { tokens: {} };
  try {
    return JSON.parse(readFileSync(p, 'utf8')) as TokenStore;
  } catch {
    return { tokens: {} };
  }
}

export function saveTokens(store: TokenStore): void {
  const p = tokenPath();
  // tokens.json holds OAuth access + refresh tokens: keep it owner-only.
  // `mode` only applies when the file is created, so also chmod an existing file.
  // Both are POSIX-effective and safely ignored/no-op on Windows (user-profile scoped).
  writeFileSync(p, JSON.stringify(store, null, 2), { encoding: 'utf8', mode: 0o600 });
  try { chmodSync(p, 0o600); } catch { /* Windows / restricted FS: ignore */ }
}

export function tokenKey(instanceUrl: string): string {
  return instanceUrl.replace(/https?:\/\//, '').replace(/[^a-z0-9]/gi, '_');
}

/** The saved token for an instance, renewed first when it is about to run out. Never throws. */
export async function freshToken(instanceUrl: string, clientId?: string, clientSecret?: string): Promise<UserToken | undefined> {
  const store = loadTokens();
  const key = tokenKey(instanceUrl);
  const t = store.tokens[key];
  if (!t) return undefined;
  // Basic-auth stored creds (no refresh token) or a token that is still fresh: use as-is.
  if (!t.refreshToken || Date.now() < t.expiresAt - 60_000) return t;
  if (!clientId) return t; // cannot refresh without the OAuth client id
  try {
    const body = new URLSearchParams({ grant_type: 'refresh_token', client_id: clientId, refresh_token: t.refreshToken });
    if (clientSecret) body.set('client_secret', clientSecret);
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

export interface BrowserSignIn {
  /** The ServiceNow address to open in the browser. */
  url: string;
  redirectUri: string;
  state: string;
  /** True when ServiceNow shows a code the user has to paste. Otherwise the browser hands it over. */
  needsCode: boolean;
  /** Open the page with `open` and wait for the browser to come back with the code. */
  waitForBrowser(open: () => void, stop?: AbortSignal): Promise<string>;
  /** Swap the code for a token, save it, and return the ServiceNow user it belongs to. */
  finish(code: string): Promise<string>;
}

export async function startBrowserSignIn(instance: { instanceUrl: string; clientId: string; clientSecret?: string }): Promise<BrowserSignIn> {
  const { instanceUrl, clientId, clientSecret } = instance;
  const needsCode = clientId === SDK_CLIENT_ID;
  // PKCE only without a client secret, so apps set up with a secret keep the request they have today.
  const pkce = clientSecret ? undefined : pkcePair();
  const state = b64url(randomBytes(16));
  // 8765 is what the docs tell people to register. With NOWAIKIT_OAUTH_PORT the app's redirect URL must match.
  const port = needsCode ? 0 : Number(process.env.NOWAIKIT_OAUTH_PORT) || (await pickLoopbackPort([8765, 8766, 8767]));
  const redirectUri = needsCode ? SDK_REDIRECT : `http://localhost:${port}/callback`;

  return {
    url: authorizeUrl(instanceUrl, clientId, redirectUri, state, pkce?.challenge),
    redirectUri,
    state,
    needsCode,
    waitForBrowser: (open, stop) => captureCodeViaLoopback(open, port, state, stop),
    async finish(code) {
      const body = new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, code, redirect_uri: redirectUri });
      if (clientSecret) body.set('client_secret', clientSecret);
      if (pkce) body.set('code_verifier', pkce.verifier);
      const resp = await fetch(`${instanceUrl}/oauth_token.do`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      if (!resp.ok) throw new Error(`ServiceNow did not accept the sign-in (${resp.status}).`);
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
      return snUser;
    },
  };
}
