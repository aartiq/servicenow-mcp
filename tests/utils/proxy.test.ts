/**
 * M4: HTTPS_PROXY / HTTP_PROXY / NO_PROXY are honoured. A loopback proxy and a loopback origin
 * stand in for the corporate proxy and the instance: nothing leaves the machine.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { createServer, request as httpRequest, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { configureProxy, extraCaStatus, proxyStatus, readProxyEnv, redactProxyUrl, resetProxy } from '../../src/utils/proxy.js';
import { networkCheck } from '../../src/cli/doctor.js';

let origin: Server;
let proxy: Server;
let originUrl: string;
let proxyUrl: string;
let viaProxy = 0;
let direct = 0;
const realFetch = globalThis.fetch;

const listen = (s: Server) => new Promise<number>((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)));

beforeAll(async () => {
  origin = createServer((req, res) => {
    if (!req.headers['x-through-proxy']) direct++;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ result: [{ number: 'INC0010001' }] }));
  });
  // A minimal forward proxy: absolute-URI requests and CONNECT tunnels, each counted.
  proxy = createServer((req, res) => {
    viaProxy++;
    const target = new URL(req.url || '');
    const upstream = httpRequest({ host: target.hostname, port: target.port, path: target.pathname + target.search, method: req.method, headers: { ...req.headers, 'x-through-proxy': '1' } }, (up) => {
      res.writeHead(up.statusCode || 502, up.headers);
      up.pipe(res);
    });
    req.pipe(upstream);
  });
  proxy.on('connect', (req, clientSocket, head) => {
    viaProxy++;
    const [host, port] = String(req.url).split(':');
    const upstream = connect(Number(port), host, () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head?.length) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on('error', () => clientSocket.destroy());
    clientSocket.on('error', () => upstream.destroy());
  });
  originUrl = `http://127.0.0.1:${await listen(origin)}`;
  proxyUrl = `http://127.0.0.1:${await listen(proxy)}`;
});

afterEach(() => { resetProxy(); globalThis.fetch = realFetch; viaProxy = 0; direct = 0; });
afterAll(async () => {
  await new Promise((r) => { origin.closeAllConnections?.(); origin.close(() => r(null)); });
  await new Promise((r) => { proxy.closeAllConnections?.(); proxy.close(() => r(null)); });
});

const get = async () => (await (await realFetch(`${originUrl}/api/now/table/incident?sysparm_limit=1`)).json()) as { result: unknown[] };

describe('configureProxy', () => {
  it('does nothing when no proxy variable is set', async () => {
    const s = await configureProxy({});
    expect(s).toMatchObject({ configured: false, active: false });
    await get();
    expect(viaProxy).toBe(0);
  });

  // Both mechanisms must route the request: Node's own switch (where this Node has it) and undici.
  for (const impl of ['undici', 'node'] as const) {
    it(`routes requests through HTTP_PROXY (${impl})`, async () => {
      const s = await configureProxy({ HTTP_PROXY: proxyUrl, HTTPS_PROXY: proxyUrl }, { force: impl });
      if (impl === 'node' && !s.active) return; // this Node version has no runtime switch: undici covers it
      expect(s).toMatchObject({ configured: true, active: true, via: impl });
      const body = await get();
      expect(body.result).toHaveLength(1);
      expect(viaProxy).toBeGreaterThan(0);
    });

    it(`NO_PROXY bypasses the proxy (${impl})`, async () => {
      const s = await configureProxy({ HTTP_PROXY: proxyUrl, HTTPS_PROXY: proxyUrl, NO_PROXY: '127.0.0.1,localhost' }, { force: impl });
      if (impl === 'node' && !s.active) return;
      await get();
      expect(viaProxy).toBe(0);
      expect(direct).toBe(1);
    });
  }

  it('reads the lower-case variable names too', () => {
    expect(readProxyEnv({ https_proxy: 'http://p:8080', no_proxy: '.corp.example' })).toEqual({ httpsProxy: 'http://p:8080', httpProxy: undefined, noProxy: '.corp.example' });
  });

  it('reports an unusable proxy URL instead of throwing, and never prints credentials', async () => {
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const s = await configureProxy({ HTTPS_PROXY: 'http://user:secret@[bad' });
    expect(s.active).toBe(false);
    expect(s.problem).toMatch(/not a valid URL/);
    expect(String(err.mock.calls.join(''))).not.toContain('secret');
    err.mockRestore();
    expect(redactProxyUrl('http://svc:hunter2@proxy.corp.example:8080')).toBe('http://proxy.corp.example:8080');
    const ok = await configureProxy({ HTTPS_PROXY: 'http://svc:hunter2@127.0.0.1:9' }, { force: 'undici' });
    expect(JSON.stringify(ok)).not.toContain('hunter2');
    expect(proxyStatus().httpsProxy).toBe('http://127.0.0.1:9');
  });

  it('leaves it to Node when NODE_USE_ENV_PROXY=1 is already on', async () => {
    const s = await configureProxy({ HTTPS_PROXY: proxyUrl, NODE_USE_ENV_PROXY: '1' });
    expect(s).toMatchObject({ active: true, via: 'NODE_USE_ENV_PROXY' });
  });
});

describe('doctor: proxy and certificates', () => {
  it('says what is in use', () => {
    expect(networkCheck({ configured: false, active: false }, { set: false })).toMatchObject({ status: 'info', detail: expect.stringMatching(/no proxy/) });
    expect(networkCheck({ configured: true, active: true, via: 'undici', httpsProxy: 'http://proxy:8080', noProxy: '.corp' }, { set: false }))
      .toMatchObject({ status: 'ok', detail: expect.stringMatching(/proxy http:\/\/proxy:8080 .*NO_PROXY \.corp/) });
  });

  it('fails on a proxy that is set but not applied, and on a missing CA file', () => {
    expect(networkCheck({ configured: true, active: false, httpsProxy: 'http://proxy:8080', problem: 'nope' }, { set: false })).toMatchObject({ status: 'fail', fix: 'nope' });
    const ca = extraCaStatus({ NODE_EXTRA_CA_CERTS: '/nonexistent/ca.pem' });
    expect(ca).toEqual({ set: true, path: '/nonexistent/ca.pem', exists: false });
    expect(networkCheck({ configured: false, active: false }, ca)).toMatchObject({ status: 'fail', fix: expect.stringMatching(/NODE_EXTRA_CA_CERTS/) });
    expect(extraCaStatus({})).toEqual({ set: false });
  });
});
