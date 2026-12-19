/**
 * H3: upload_attachment source_url must not be usable to reach the server's own network.
 * DNS and fetch are mocked: nothing here touches the network.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const dns = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock('node:dns/promises', () => ({ lookup: dns.lookup, default: { lookup: dns.lookup } }));

import { assertPublicHttpsUrl, isPrivateAddress, safeFetch } from '../../src/utils/safe-fetch.js';
import { ServiceNowClient } from '../../src/servicenow/client.js';

const PUBLIC = [{ address: '93.184.216.34', family: 4 }];
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  dns.lookup.mockReset();
  dns.lookup.mockResolvedValue(PUBLIC);
  fetchMock = vi.fn();
  (globalThis as any).fetch = fetchMock;
  delete process.env.NOWAIKIT_UPLOAD_ALLOW_PRIVATE;
  delete process.env.NOWAIKIT_UPLOAD_MAX_MB;
  delete process.env.NOWAIKIT_SOURCE_URL_TIMEOUT_MS;
});
afterEach(() => vi.restoreAllMocks());

const code = async (p: Promise<unknown>) => p.then(() => 'ok', (e) => e?.code ?? String(e));
const pdf = () => new TextEncoder().encode('%PDF-1.4' + ' body'.repeat(60));

describe('isPrivateAddress', () => {
  it.each([
    '127.0.0.1', '127.8.8.8', '10.0.0.5', '172.16.0.1', '172.31.255.255', '192.168.1.10', '169.254.169.254',
    '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1',
    '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:7f00:1', '64:ff9b::7f00:1', 'not-an-ip',
  ])('%s is not public', (ip) => expect(isPrivateAddress(ip)).toBe(true));

  it.each(['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8'])(
    '%s is public', (ip) => expect(isPrivateAddress(ip)).toBe(false));
});

describe('assertPublicHttpsUrl', () => {
  it('allows https to a public host', async () => {
    await expect(assertPublicHttpsUrl(new URL('https://files.example.com/a.pdf'))).resolves.toBeUndefined();
    expect(dns.lookup).toHaveBeenCalledWith('files.example.com', expect.objectContaining({ all: true }));
  });

  it('refuses plain http and other schemes', async () => {
    expect(await code(assertPublicHttpsUrl(new URL('http://files.example.com/a.pdf')))).toBe('INVALID_REQUEST');
    expect(await code(assertPublicHttpsUrl(new URL('file:///etc/passwd')))).toBe('INVALID_REQUEST');
    expect(await code(assertPublicHttpsUrl(new URL('ftp://files.example.com/a')))).toBe('INVALID_REQUEST');
  });

  it.each([
    'https://127.0.0.1/secret', 'https://localhost.example/x', 'https://169.254.169.254/latest/meta-data/',
    'https://10.1.2.3/x', 'https://192.168.0.1/x', 'https://[::1]/x', 'https://[fe80::1]/x', 'https://[::ffff:127.0.0.1]/x',
    'https://2130706433/x', 'https://0x7f.1/x',
  ])('refuses %s', async (url) => {
    // Names resolve to loopback here: the address decides, not how the URL is spelled.
    dns.lookup.mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
    expect(await code(assertPublicHttpsUrl(new URL(url)))).toBe('SOURCE_URL_BLOCKED');
  });

  it('refuses a host when any of its addresses is private', async () => {
    dns.lookup.mockResolvedValue([...PUBLIC, { address: '10.0.0.7', family: 4 }]);
    expect(await code(assertPublicHttpsUrl(new URL('https://mixed.example.com/x')))).toBe('SOURCE_URL_BLOCKED');
  });

  it('refuses credentials in the URL and reports DNS failures', async () => {
    expect(await code(assertPublicHttpsUrl(new URL('https://user:pw@files.example.com/x')))).toBe('INVALID_REQUEST');
    dns.lookup.mockRejectedValue(new Error('ENOTFOUND nope.example'));
    expect(await code(assertPublicHttpsUrl(new URL('https://nope.example/x')))).toBe('ATTACHMENT_SOURCE_FETCH_FAILED');
  });

  it('NOWAIKIT_UPLOAD_ALLOW_PRIVATE=true lifts the rule for deliberate intranet use', async () => {
    process.env.NOWAIKIT_UPLOAD_ALLOW_PRIVATE = 'true';
    await expect(assertPublicHttpsUrl(new URL('http://10.0.0.5/file.pdf'))).resolves.toBeUndefined();
    expect(await code(assertPublicHttpsUrl(new URL('file:///etc/passwd')))).toBe('INVALID_REQUEST');
  });
});

describe('safeFetch', () => {
  const opts = { timeoutMs: 5000, maxBytes: 1024 };

  it('re-checks every redirect hop and refuses one that lands on a private address', async () => {
    dns.lookup.mockImplementation(async (host: string) => (host === 'internal.example.com' ? [{ address: '10.0.0.9', family: 4 }] : PUBLIC));
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://internal.example.com/secret-metadata' } }));
    expect(await code(safeFetch(new URL('https://files.example.com/a'), opts))).toBe('SOURCE_URL_BLOCKED');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: 'manual' });
  });

  it('refuses a redirect that downgrades to http', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 301, headers: { location: 'http://files.example.com/a' } }));
    expect(await code(safeFetch(new URL('https://files.example.com/a'), opts))).toBe('INVALID_REQUEST');
  });

  it('follows a public redirect but does not forward the caller credentials to another origin', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://cdn.example.net/a' } }))
      .mockResolvedValueOnce(new Response('hello', { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } }));
    const out = await safeFetch(new URL('https://files.example.com/a'), { ...opts, headers: { Authorization: 'Bearer XYZ' } });
    expect(out.bytes.toString()).toBe('hello');
    expect(out.contentType).toBe('text/plain');
    expect(fetchMock.mock.calls[0][1].headers).toEqual({ Authorization: 'Bearer XYZ' });
    expect(fetchMock.mock.calls[1][1].headers).toEqual({});
  });

  it('stops after too many redirects', async () => {
    fetchMock.mockImplementation(async () => new Response(null, { status: 302, headers: { location: 'https://files.example.com/loop' } }));
    expect(await code(safeFetch(new URL('https://files.example.com/a'), { ...opts, maxRedirects: 2 }))).toBe('ATTACHMENT_SOURCE_FETCH_FAILED');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('refuses a body over the cap from Content-Length, before reading it', async () => {
    fetchMock.mockResolvedValueOnce(new Response('x', { status: 200, headers: { 'content-length': '999999' } }));
    expect(await code(safeFetch(new URL('https://files.example.com/a'), opts))).toBe('ATTACHMENT_TOO_LARGE');
  });

  it('cuts off a streamed body that runs past the cap', async () => {
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) { pulled++; controller.enqueue(new Uint8Array(400)); if (pulled > 50) controller.close(); },
    });
    fetchMock.mockResolvedValueOnce(new Response(stream, { status: 200 }));
    expect(await code(safeFetch(new URL('https://files.example.com/a'), opts))).toBe('ATTACHMENT_TOO_LARGE');
    expect(pulled).toBeLessThan(10); // stopped reading, did not buffer the lot
  });

  it('times out a download that stalls', async () => {
    fetchMock.mockImplementation((_u: unknown, init: any) => new Promise((_res, rej) => {
      init.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    }));
    expect(await code(safeFetch(new URL('https://files.example.com/a'), { timeoutMs: 30, maxBytes: 1024 }))).toBe('ATTACHMENT_SOURCE_TIMEOUT');
  });
});

describe('uploadAttachmentFromUrl', () => {
  const client = () => new ServiceNowClient({ instanceUrl: 'https://x.service-now.com', authMethod: 'basic', basic: { username: 'a', password: 'b' } });

  it('never fetches a loopback or metadata URL, and attaches nothing', async () => {
    for (const url of ['http://127.0.0.1:8080/secret-metadata', 'https://127.0.0.1/secret-metadata', 'https://169.254.169.254/latest/meta-data/iam/', 'https://[::1]/x']) {
      const c = await code(client().uploadAttachmentFromUrl('incident', 'a'.repeat(32), 'x.txt', url));
      expect(['SOURCE_URL_BLOCKED', 'INVALID_REQUEST']).toContain(c);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a hostname that resolves to a private address is refused before any request', async () => {
    dns.lookup.mockResolvedValue([{ address: '192.168.1.20', family: 4 }]);
    expect(await code(client().uploadAttachmentFromUrl('incident', 'a'.repeat(32), 'x.pdf', 'https://intranet.example.com/x.pdf'))).toBe('SOURCE_URL_BLOCKED');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('honours NOWAIKIT_UPLOAD_MAX_MB as the download cap', async () => {
    process.env.NOWAIKIT_UPLOAD_MAX_MB = '1';
    fetchMock.mockResolvedValueOnce(new Response(pdf(), { status: 200, headers: { 'content-length': String(3 * 1024 * 1024), 'content-type': 'application/pdf' } }));
    expect(await code(client().uploadAttachmentFromUrl('incident', 'a'.repeat(32), 'x.pdf', 'https://files.example.com/x.pdf'))).toBe('ATTACHMENT_TOO_LARGE');
    expect(fetchMock).toHaveBeenCalledTimes(1); // the source only: nothing was posted to the instance
  });

  it('still uploads a public https file', async () => {
    fetchMock.mockImplementation(async (url: any) => (String(url).includes('/api/now/attachment/file')
      ? new Response(JSON.stringify({ result: { sys_id: 'ATT1', file_name: 'x.pdf' } }), { status: 201 })
      : new Response(pdf(), { status: 200, headers: { 'content-type': 'application/pdf' } })));
    const out = await client().uploadAttachmentFromUrl('incident', 'a'.repeat(32), 'x.pdf', 'https://files.example.com/x.pdf');
    expect(out.sys_id).toBe('ATT1');
  });
});
