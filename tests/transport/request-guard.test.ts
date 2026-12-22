import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { corsHeaderFor, crossSiteRefusal } from '../../src/transport/request-guard.js';

const KEYS = ['NOWAIKIT_API_KEY', 'CORS_ORIGIN', 'NOWAIKIT_ALLOWED_HOSTS', 'DELEGATED_AUTH', 'NOWAIKIT_DELEGATED_SECRET'];
const saved: Record<string, string | undefined> = {};
beforeEach(() => { for (const k of KEYS) { saved[k] = process.env[k]; delete process.env[k]; } });
afterEach(() => { for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });
const req = (host?: string, origin?: string) => ({ headers: { host, origin } }) as any;

describe('request guard without an API key', () => {
  it('lets local and non-browser clients through', () => {
    for (const h of ['localhost:3000', '127.0.0.1:3000', '[::1]:3000', '192.168.1.5:3000', 'nowaikit:3000', 'host.docker.internal:3000']) {
      expect(crossSiteRefusal(req(h))).toBeNull();
    }
    expect(crossSiteRefusal(req('localhost:3000', 'http://localhost:6274'))).toBeNull();
    expect(crossSiteRefusal(req('192.168.1.5:3000', 'http://192.168.1.5:3000'))).toBeNull();
  });
  it('refuses other websites, opaque origins and unknown host names', () => {
    expect(crossSiteRefusal(req('localhost:3000', 'https://example.com'))).toMatch(/not allowed/);
    expect(crossSiteRefusal(req('localhost:3000', 'null'))).toMatch(/not allowed/);
    expect(crossSiteRefusal(req('localhost:3000', 'http://localhost.example.com'))).toMatch(/not allowed/);
    expect(crossSiteRefusal(req('rebind.example.com:3000'))).toMatch(/not allowed/);
    expect(crossSiteRefusal(req('rebind.example.com:3000', 'http://rebind.example.com:3000'))).toMatch(/not allowed/);
    expect(corsHeaderFor(req('localhost:3000', 'https://example.com'), '*')).toBeUndefined();
  });
  it('honours the settings', () => {
    process.env.CORS_ORIGIN = 'https://app.example.com';
    expect(crossSiteRefusal(req('localhost:3000', 'https://app.example.com'))).toBeNull();
    delete process.env.CORS_ORIGIN;
    process.env.NOWAIKIT_ALLOWED_HOSTS = 'mcp.example.com';
    expect(crossSiteRefusal(req('mcp.example.com'))).toBeNull();
    delete process.env.NOWAIKIT_ALLOWED_HOSTS;
    process.env.NOWAIKIT_API_KEY = 'k';
    expect(crossSiteRefusal(req('mcp.example.com', 'https://example.com'))).toBeNull();
    expect(corsHeaderFor(req('mcp.example.com', 'https://example.com'), '*')).toBe('*');
  });
});
