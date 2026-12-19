/**
 * Outbound fetch for URLs that come from a tool argument (upload_attachment source_url).
 *
 * A URL chosen by a model, or by text a model read in a record, must not be able to reach the
 * machine's own network: loopback, private ranges, link-local and cloud metadata addresses are
 * refused. The host is resolved first and every address it resolves to is checked, each redirect
 * hop is checked again, only https is allowed, and the download has a deadline and a byte cap.
 *
 * NOWAIKIT_UPLOAD_ALLOW_PRIVATE=true lifts the address and https rules for deployments that
 * deliberately fetch from an intranet file server.
 */
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { ServiceNowError } from './errors.js';

const blocked = new BlockList();
// IPv4: this network, private, carrier-grade NAT, loopback, link-local (incl. 169.254.169.254
// metadata), protocol assignments, documentation, benchmarking, multicast, reserved, broadcast.
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as Array<[string, number]>) blocked.addSubnet(net, bits, 'ipv4');
// IPv6: unspecified, loopback, unique local, link-local, site-local, multicast, documentation, NAT64.
for (const [net, bits] of [
  ['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
  ['2001:db8::', 32], ['64:ff9b::', 96],
] as Array<[string, number]>) blocked.addSubnet(net, bits, 'ipv6');

/** True for an address that is not a public, routable unicast address. */
export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return blocked.check(address, 'ipv4');
  if (family === 6) {
    // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible forms are judged as the IPv4 address inside.
    const mapped = /^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    if (mapped) return blocked.check(mapped[1], 'ipv4');
    const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(address);
    if (hex) {
      const a = parseInt(hex[1], 16), b = parseInt(hex[2], 16);
      return blocked.check(`${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`, 'ipv4');
    }
    return blocked.check(address, 'ipv6');
  }
  return true; // not an IP address at all
}

export function privateFetchAllowed(): boolean {
  return process.env.NOWAIKIT_UPLOAD_ALLOW_PRIVATE === 'true';
}

/**
 * Throw unless `url` is https and every address its host resolves to is public.
 * `what` names the argument in error messages.
 */
export async function assertPublicHttpsUrl(url: URL, what = 'source_url'): Promise<void> {
  if (privateFetchAllowed()) {
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw new ServiceNowError(`${what} must be http(s), got ${url.protocol}`, 'INVALID_REQUEST');
    }
    return;
  }
  if (url.protocol !== 'https:') {
    throw new ServiceNowError(
      `${what} must be an https URL, got ${url.protocol}//. Plain http and other schemes are refused. ` +
        'Set NOWAIKIT_UPLOAD_ALLOW_PRIVATE=true only if this server is meant to fetch from an internal file server.',
      'INVALID_REQUEST',
    );
  }
  if (url.username || url.password) {
    throw new ServiceNowError(`${what} must not carry credentials in the URL. Use source_auth_header instead.`, 'INVALID_REQUEST');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let addresses: string[];
  if (isIP(host)) {
    addresses = [host];
  } else {
    try {
      addresses = (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);
    } catch (error) {
      throw new ServiceNowError(
        `Failed to fetch ${what}: could not resolve ${host} (${error instanceof Error ? error.message : 'DNS error'})`,
        'ATTACHMENT_SOURCE_FETCH_FAILED',
      );
    }
  }
  if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
    throw new ServiceNowError(
      `${what} points at ${host}, which is a loopback, private, link-local or otherwise non-public address. ` +
        'The server will not fetch it. Set NOWAIKIT_UPLOAD_ALLOW_PRIVATE=true only if this server is meant to fetch from an internal file server.',
      'SOURCE_URL_BLOCKED',
    );
  }
}

/** Read a response body with a running byte cap, so an oversized download is cut off, not buffered. */
export async function readBodyCapped(res: Response, maxBytes: number): Promise<Buffer> {
  const tooLarge = (size: number) =>
    new ServiceNowError(
      `Fetched file is over the ${(maxBytes / 1024 / 1024).toFixed(0)}MB limit${size ? ` (${(size / 1024 / 1024).toFixed(1)}MB)` : ''}`,
      'ATTACHMENT_TOO_LARGE',
    );
  const declared = Number(res.headers?.get?.('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLarge(declared);

  const body = (res as { body?: ReadableStream<Uint8Array> | null }).body;
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => { /* already closed */ });
        throw tooLarge(0);
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) throw tooLarge(buf.length);
  return buf;
}

export interface SafeFetchResult { bytes: Buffer; contentType: string; finalUrl: string }

/**
 * GET a caller-supplied URL: https only, public addresses only, redirects followed by hand and
 * re-checked at every hop, one deadline for the whole download, and a byte cap.
 */
export async function safeFetch(
  source: URL,
  opts: { headers?: Record<string, string>; timeoutMs: number; maxBytes: number; maxRedirects?: number; what?: string },
): Promise<SafeFetchResult> {
  const what = opts.what ?? 'source_url';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  try {
    let current = source;
    let headers = opts.headers ?? {};
    for (let hop = 0; hop <= (opts.maxRedirects ?? 5); hop++) {
      await assertPublicHttpsUrl(current, what);
      let res: Response;
      try {
        res = await fetch(current, { headers, redirect: 'manual', signal: controller.signal });
      } catch (error) {
        if (controller.signal.aborted) throw error;
        throw new ServiceNowError(`Failed to fetch ${what}: ${error instanceof Error ? error.message : 'Unknown error'}`, 'ATTACHMENT_SOURCE_FETCH_FAILED');
      }
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers?.get?.('location');
        if (!location) throw new ServiceNowError(`${what} returned HTTP ${res.status} with no Location header`, 'ATTACHMENT_SOURCE_FETCH_FAILED');
        const next = new URL(location, current);
        // Credentials the caller supplied for the first host are not passed to another origin.
        if (next.origin !== current.origin) headers = {};
        current = next;
        continue;
      }
      if (!res.ok) {
        throw new ServiceNowError(`${what} returned HTTP ${res.status} ${res.statusText}`, 'ATTACHMENT_SOURCE_FETCH_FAILED');
      }
      const bytes = await readBodyCapped(res, opts.maxBytes);
      const contentType = res.headers?.get?.('content-type')?.split(';')[0]?.trim().toLowerCase() || '';
      return { bytes, contentType, finalUrl: current.toString() };
    }
    throw new ServiceNowError(`${what} redirected too many times`, 'ATTACHMENT_SOURCE_FETCH_FAILED');
  } catch (error) {
    if (controller.signal.aborted && !(error instanceof ServiceNowError)) {
      throw new ServiceNowError(
        `${what} did not finish downloading within ${Math.round(opts.timeoutMs / 1000)}s. Nothing was attached.`,
        'ATTACHMENT_SOURCE_TIMEOUT',
      );
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
