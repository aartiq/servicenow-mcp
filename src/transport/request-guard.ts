/**
 * Which browser pages may call this server.
 *
 * With NOWAIKIT_API_KEY set, the key decides. Without one the server is meant for local use, so a
 * request that comes from another website is refused: its Origin must be this machine, this server's
 * own address, or one named in CORS_ORIGIN. Clients that are not browsers send no Origin and are
 * unaffected.
 */
import type { IncomingMessage } from 'http';
import { isIP } from 'node:net';

function hostName(host: string): string {
  try { return new URL(`http://${host}`).hostname.replace(/^\[|\]$/g, '').toLowerCase(); } catch { return ''; }
}

export function isLoopbackName(name: string): boolean {
  return name === 'localhost' || name.endsWith('.localhost') || name === '::1' || /^127\.\d+\.\d+\.\d+$/.test(name);
}

/** Origins and hosts the operator named: CORS_ORIGIN and NOWAIKIT_ALLOWED_HOSTS, comma-separated. */
function listed(name: 'CORS_ORIGIN' | 'NOWAIKIT_ALLOWED_HOSTS'): string[] {
  return (process.env[name] || '').split(',').map((s) => s.trim().toLowerCase().replace(/\/$/, '')).filter(Boolean);
}

/** A name a public website can never have pointed at us: this machine, an IP address, or a private network name. */
function isLocalName(name: string): boolean {
  return isLoopbackName(name) || isIP(name) !== 0 || !name.includes('.') || /\.(local|internal|lan|home\.arpa)$/.test(name);
}

export function originAllowed(origin: string | undefined, host: string | undefined): boolean {
  if (!origin) return true;
  const allowed = listed('CORS_ORIGIN');
  if (allowed.includes('*') || allowed.includes(origin.toLowerCase())) return true;
  let url: URL;
  try { url = new URL(origin); } catch { return false; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  const name = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (isLoopbackName(name)) return true;
  return !!host && url.host.toLowerCase() === host.toLowerCase() && hostAllowed(host);
}

export function hostAllowed(host: string | undefined): boolean {
  if (!host) return true;
  const name = hostName(host);
  if (!name) return false;
  if (isLocalName(name)) return true;
  if (listed('CORS_ORIGIN').some((o) => o === '*' || hostName(o.replace(/^https?:\/\//, '')) === name)) return true;
  return listed('NOWAIKIT_ALLOWED_HOSTS').some((h) => h === '*' || hostName(h) === name);
}

/** Why a request must be refused, or null. Only applies when neither an API key nor a gateway secret protects the server. */
export function crossSiteRefusal(req: Pick<IncomingMessage, 'headers'>): string | null {
  const keyed = (process.env.NOWAIKIT_API_KEY || '').split(',').some((k) => k.trim());
  if (keyed) return null;
  const { origin, host } = req.headers;
  if (!originAllowed(origin, host)) {
    return `Requests from ${String(origin).slice(0, 100)} are not allowed. Set CORS_ORIGIN to that origin, or set NOWAIKIT_API_KEY.`;
  }
  const delegated = (process.env.DELEGATED_AUTH === 'true' || process.env.DELEGATED_AUTH === 'strict') && !!process.env.NOWAIKIT_DELEGATED_SECRET;
  if (!delegated && !hostAllowed(host)) {
    return `Host ${String(host).slice(0, 100)} is not allowed. Set NOWAIKIT_ALLOWED_HOSTS to that host name, or set NOWAIKIT_API_KEY.`;
  }
  return null;
}

/** The Access-Control-Allow-Origin value for a request, or undefined to send none. */
export function corsHeaderFor(req: Pick<IncomingMessage, 'headers'>, configured: string): string | undefined {
  const { origin, host } = req.headers;
  if (process.env.CORS_ORIGIN) {
    if (!configured.includes(',')) return configured;
    return origin && originAllowed(origin, host) ? origin : undefined;
  }
  if ((process.env.NOWAIKIT_API_KEY || '').trim()) return configured;
  return origin && originAllowed(origin, host) ? origin : undefined;
}
