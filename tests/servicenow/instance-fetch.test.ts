import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchOnInstance } from '../../src/servicenow/instance-fetch.js';

const redirect = (to: string, status = 302) => new Response(null, { status, headers: { location: to } });
afterEach(() => vi.unstubAllGlobals());

describe('fetchOnInstance', () => {
  it('follows a redirect on the same host and keeps the sign-in', async () => {
    const f = vi.fn().mockResolvedValueOnce(redirect('/b')).mockResolvedValueOnce(new Response('ok'));
    vi.stubGlobal('fetch', f);
    expect(await (await fetchOnInstance('https://acme.service-now.com/a', { headers: { Authorization: 'x' } })).text()).toBe('ok');
    expect(f.mock.calls[1][0]).toBe('https://acme.service-now.com/b');
    expect(new Headers(f.mock.calls[1][1].headers).get('authorization')).toBe('x');
  });
  it('refuses any other address', async () => {
    for (const to of ['http://127.0.0.1:9/x', 'http://169.254.169.254/', 'https://example.com/', 'http://acme.service-now.com/']) {
      const f = vi.fn().mockResolvedValue(redirect(to));
      vi.stubGlobal('fetch', f);
      await expect(fetchOnInstance('https://acme.service-now.com/a')).rejects.toThrow(/not followed/);
      expect(f).toHaveBeenCalledTimes(1);
    }
  });
  it('drops the sign-in on another ServiceNow host', async () => {
    const f = vi.fn().mockResolvedValueOnce(redirect('https://other.service-now.com/a')).mockResolvedValueOnce(new Response('ok'));
    vi.stubGlobal('fetch', f);
    await fetchOnInstance('https://acme.service-now.com/a', { headers: { Authorization: 'x' } });
    expect(new Headers(f.mock.calls[1][1].headers).get('authorization')).toBeNull();
  });
});
