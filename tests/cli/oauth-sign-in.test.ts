import { afterEach, describe, expect, it, vi } from 'vitest';
import { SIGN_IN_LOGO_URL, codeFromPaste, signInResultPage } from '../../src/cli/auth.js';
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
    expect(codeFromPaste('', 's1')).toEqual({ code: '' });
  });

  it('says why an address cannot be used', () => {
    const why = (v: string) => (codeFromPaste(v, 's1') as { problem: string }).problem;
    expect(why('http://localhost:8765/callback?code=x&state=old')).toMatch(/earlier sign-in/);
    expect(why('http://localhost:8765/callback?error=access_denied&state=s1')).toMatch(/refused the sign-in \(access_denied\)/);
    expect(why('https://acme.service-now.com/oauth_auth.do?client_id=1')).toMatch(/no sign-in code/);
  });
});
