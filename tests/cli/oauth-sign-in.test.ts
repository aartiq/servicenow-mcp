import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NOWAIKIT_CLIENT_ID, SDK_CLIENT_ID, SIGN_IN_LOGO_URL, codeFromPaste, detectSignIns, freshToken, signInResultPage, startBrowserSignIn } from '../../src/cli/sign-in.js';
import { provisionOAuthApp } from '../../src/cli/setup.js';

afterEach(() => vi.unstubAllGlobals());

describe('browser sign-in', () => {
  it('creates the ServiceNow app with the NowAIKit logo', async () => {
    const bodies: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: any) => {
      if (String(url).includes('/oauth_entity?') && init?.method === 'POST') bodies.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ result: init?.method === 'POST' ? { client_id: 'cid', sys_id: '' } : [] }), { status: 201 });
    }));
    const app = await provisionOAuthApp('https://acme.service-now.com', 'u', 'p', 'http://localhost:8765/callback', { publicPkce: true });
    expect(app.clientId).toBe('cid');
    expect(bodies).toHaveLength(1);
    expect(bodies[0].logo_url).toBe(SIGN_IN_LOGO_URL);
    expect(SIGN_IN_LOGO_URL).toMatch(/^https:\/\/nowaikit\.com\/.+\.svg$/);
  });

  it('shows a branded page, never sends the address on, and keeps error text harmless', () => {
    const ok = signInResultPage();
    expect(ok).toContain('You are signed in');
    expect(ok).toContain(SIGN_IN_LOGO_URL);
    expect(ok).toContain('content="no-referrer"');
    const bad = signInResultPage('access_denied<script>alert(1)</script>.');
    expect(bad).toContain('Sign-in failed');
    expect(bad).not.toContain('<script>');
    expect(bad).not.toContain('..');
  });

  it('takes the whole address the browser ended on, or just the code', () => {
    expect(codeFromPaste(' http://localhost:8765/callback?code=ab-C_1&state=s1 ', 's1')).toEqual({ code: 'ab-C_1' });
    expect(codeFromPaste('code=ab%2BC&state=s1', 's1')).toEqual({ code: 'ab+C' });
    expect(codeFromPaste('ab-C_1', 's1')).toEqual({ code: 'ab-C_1' });
    expect(codeFromPaste('ab-C_1==', 's1')).toEqual({ code: 'ab-C_1==' });
    expect(codeFromPaste('', 's1')).toEqual({ code: '' });
  });

  it('says why an address cannot be used', () => {
    const why = (v: string) => (codeFromPaste(v, 's1') as { problem: string }).problem;
    expect(why('http://localhost:8765/callback?code=x&state=old')).toMatch(/earlier sign-in/);
    expect(why('http://localhost:8765/callback?error=access_denied&state=s1')).toMatch(/refused the sign-in \(access_denied\)/);
    expect(why('https://acme.service-now.com/oauth_auth.do?client_id=1')).toMatch(/no sign-in code/);
  });

  it('uses the same client id everywhere and a second name when the first one is taken', async () => {
    const bodies: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: any) => {
      if (String(url).includes('/oauth_entity?') && init?.method === 'POST') {
        bodies.push(JSON.parse(init.body));
        if (bodies.length === 1) return new Response('{}', { status: 403 });
      }
      return new Response(JSON.stringify({ result: init?.method === 'POST' ? { client_id: NOWAIKIT_CLIENT_ID, sys_id: '' } : [] }), { status: 201 });
    }));
    const app = await provisionOAuthApp('https://acme.service-now.com', 'u', 'p', 'http://localhost:8765/callback', { publicPkce: true });
    expect(app).toEqual({ clientId: NOWAIKIT_CLIENT_ID, clientSecret: '' });
    expect(bodies.map((b) => b.name)).toEqual(['NowAIKit', 'NowAIKit (browser sign-in)']);
    expect(bodies.every((b) => b.client_id === NOWAIKIT_CLIENT_ID)).toBe(true);
  });

  it('finds out which sign-ins an instance accepts without signing in', async () => {
    const answer = (known: string[]) => vi.stubGlobal('fetch', vi.fn(async (url: string, init?: any) => {
      expect(init?.headers).toBeUndefined();
      const id = new URL(url).searchParams.get('client_id')!;
      return known.includes(id) ? new Response(null, { status: 302 }) : new Response('unauthorized_client', { status: 401 });
    }));
    answer([SDK_CLIENT_ID]);
    expect(await detectSignIns('https://acme.service-now.com')).toEqual({ nowaikit: false, sdk: true });
    answer([NOWAIKIT_CLIENT_ID, SDK_CLIENT_ID]);
    expect(await detectSignIns('https://acme.service-now.com')).toEqual({ nowaikit: true, sdk: true });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    expect(await detectSignIns('https://acme.service-now.com')).toEqual({ nowaikit: false, sdk: false });
  });
});

describe('a whole sign-in', () => {
  const home = mkdtempSync(join(tmpdir(), 'nwk-signin-'));
  beforeEach(() => { vi.stubEnv('HOME', home); vi.stubEnv('USERPROFILE', home); });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  const url = 'https://acme.service-now.com';
  const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  it('takes a pasted SDK code, saves the token and renews it without a secret', async () => {
    const bodies: URLSearchParams[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string, init?: { body?: string }) => {
      if (!u.endsWith('/oauth_token.do')) return answer({ result: { user_name: 'abel' } });
      const b = new URLSearchParams(init?.body); bodies.push(b);
      if (b.get('code') === 'old') return answer({}, 401);
      return answer({ access_token: b.get('grant_type') === 'refresh_token' ? 'a2' : 'a1', refresh_token: 'r', expires_in: b.get('grant_type') === 'refresh_token' ? 1800 : 1 });
    }));
    const signIn = await startBrowserSignIn({ instanceUrl: url, clientId: SDK_CLIENT_ID });
    expect(signIn.needsCode).toBe(true);
    await expect(signIn.finish('old')).rejects.toThrow('did not accept the sign-in (401).');
    expect(await signIn.finish('new')).toBe('abel');
    expect(bodies[1].get('code_verifier')).toBeTruthy();
    expect((await freshToken(url, SDK_CLIENT_ID))?.accessToken).toBe('a2');
    expect(bodies[2].has('client_secret')).toBe(false);
  });

  it('starts the server on that sign-in from plain settings, and keeps asking for a secret without one', async () => {
    vi.resetModules();
    const { InstanceManager } = await import('../../src/servicenow/instances.js');
    vi.stubEnv('SERVICENOW_INSTANCE_URL', url); vi.stubEnv('SERVICENOW_AUTH_METHOD', 'oauth');
    vi.stubEnv('SERVICENOW_OAUTH_CLIENT_ID', SDK_CLIENT_ID);
    for (const k of ['SERVICENOW_OAUTH_CLIENT_SECRET', 'SERVICENOW_OAUTH_PASSWORD', 'SERVICENOW_CLIENT_SECRET', 'SERVICENOW_PASSWORD', 'SN_INSTANCES_CONFIG']) vi.stubEnv(k, '');
    const sent: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init?: { headers?: Record<string, string> }) => { sent.push(new Headers(init?.headers).get('authorization') ?? ''); return answer({ result: [] }); }));
    const read = () => new InstanceManager().getClient().queryRecords({ table: 'incident', limit: 1 });
    await read();
    expect(sent).toEqual(['Bearer a2']);
    // Nobody signed in to this one here.
    vi.stubEnv('SERVICENOW_INSTANCE_URL', 'https://other.service-now.com');
    await expect(read()).rejects.toThrow(/secret/);
  });
});
