/**
 * Outbound proxy support.
 *
 * Node's fetch ignores HTTPS_PROXY / HTTP_PROXY / NO_PROXY unless it is told to use them, so behind
 * a mandatory corporate proxy every call failed with a bare "fetch failed". configureProxy() turns
 * the standard variables on for every request this process makes:
 *
 *   HTTPS_PROXY / https_proxy   proxy for https:// requests (the ServiceNow instance)
 *   HTTP_PROXY / http_proxy     proxy for http:// requests
 *   NO_PROXY / no_proxy         comma-separated hosts or suffixes that bypass the proxy
 *
 * It uses Node's own support where the running version has it, and undici's EnvHttpProxyAgent
 * otherwise (the same engine behind fetch). Nothing changes when no proxy variable is set.
 *
 * A private certificate authority (a TLS-inspecting proxy, an internal CA) is a Node setting, not
 * ours: start the process with NODE_EXTRA_CA_CERTS=/path/to/ca.pem. Node reads it once at startup.
 * TLS verification is never switched off here.
 */
import { existsSync } from 'node:fs';

export interface ProxyStatus {
  /** A proxy variable is set. */
  configured: boolean;
  /** Requests are actually being routed through it. */
  active: boolean;
  /** Which mechanism routes them. */
  via?: 'node' | 'undici' | 'NODE_USE_ENV_PROXY';
  /** Proxy for https requests, credentials removed. */
  httpsProxy?: string;
  httpProxy?: string;
  noProxy?: string;
  /** Why it is not active, when it should be. */
  problem?: string;
}

type Env = Record<string, string | undefined>;

function pick(env: Env, ...names: string[]): string | undefined {
  for (const n of names) {
    const v = env[n];
    if (v && v.trim()) return v.trim();
  }
  return undefined;
}

/** A proxy URL that is safe to print: user and password removed. */
export function redactProxyUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const u = new URL(value.includes('://') ? value : `http://${value}`);
    u.username = '';
    u.password = '';
    return u.toString().replace(/\/$/, '');
  } catch {
    return '(unparseable proxy URL)';
  }
}

/** The proxy settings in the environment, without acting on them. */
export function readProxyEnv(env: Env = process.env): { httpsProxy?: string; httpProxy?: string; noProxy?: string } {
  return {
    httpsProxy: pick(env, 'HTTPS_PROXY', 'https_proxy'),
    httpProxy: pick(env, 'HTTP_PROXY', 'http_proxy'),
    noProxy: pick(env, 'NO_PROXY', 'no_proxy'),
  };
}

let status: ProxyStatus | undefined;
/** Undoes the last configureProxy(), for tests. */
let undo: (() => void) | undefined;

/** Put the process back to direct connections. Tests only: a running server never needs this. */
export function resetProxy(): void {
  try { undo?.(); } catch { /* nothing to restore */ }
  undo = undefined;
  status = undefined;
}

/** The result of the last configureProxy() call (for `nowaikit doctor`). */
export function proxyStatus(): ProxyStatus {
  return status ?? { configured: false, active: false };
}

/**
 * Route this process's outbound requests through the proxy named in the environment. Idempotent.
 * Never throws: a proxy that cannot be set up is reported in the returned status and on stderr.
 */
export async function configureProxy(env: Env = process.env, opts: { force?: 'node' | 'undici' } = {}): Promise<ProxyStatus> {
  const { httpsProxy, httpProxy, noProxy } = readProxyEnv(env);
  const base: ProxyStatus = {
    configured: !!(httpsProxy || httpProxy),
    active: false,
    httpsProxy: redactProxyUrl(httpsProxy),
    httpProxy: redactProxyUrl(httpProxy),
    noProxy,
  };
  if (!base.configured) return (status = base);

  // Node was started with its own proxy support on: it already honours the variables.
  if (!opts.force && (env['NODE_USE_ENV_PROXY'] === '1' || process.execArgv.includes('--use-env-proxy'))) {
    return (status = { ...base, active: true, via: 'NODE_USE_ENV_PROXY' });
  }

  for (const value of [httpsProxy, httpProxy]) {
    if (value && !URL.canParse(value.includes('://') ? value : `http://${value}`)) {
      const problem = `The proxy URL "${redactProxyUrl(value)}" is not a valid URL. Use the form http://proxy.example.com:8080.`;
      process.stderr.write(`[nowaikit] ${problem}\n`);
      return (status = { ...base, problem });
    }
  }

  // Newer Node versions can switch this on at runtime for fetch and for http/https alike.
  if (opts.force !== 'undici') {
    try {
      const http = await import('node:http');
      const setGlobal = (http as unknown as { setGlobalProxyFromEnv?: (e?: Env) => unknown }).setGlobalProxyFromEnv;
      if (typeof setGlobal === 'function') {
        const restore = setGlobal({ ...env, HTTPS_PROXY: httpsProxy, HTTP_PROXY: httpProxy, NO_PROXY: noProxy } as Env);
        undo = typeof restore === 'function' ? (restore as () => void) : undefined;
        return (status = { ...base, active: true, via: 'node' });
      }
    } catch (err) {
      if (opts.force === 'node') {
        const problem = `Node could not apply the proxy settings: ${err instanceof Error ? err.message : String(err)}`;
        return (status = { ...base, problem });
      }
    }
    if (opts.force === 'node') return (status = { ...base, problem: 'This Node version has no runtime proxy switch.' });
  }

  // Everything else: undici's environment-aware agent as the dispatcher behind fetch.
  try {
    const undici = await import('undici');
    const previous = undici.getGlobalDispatcher();
    undici.setGlobalDispatcher(new undici.EnvHttpProxyAgent({ httpsProxy, httpProxy, noProxy }));
    undo = () => undici.setGlobalDispatcher(previous);
    return (status = { ...base, active: true, via: 'undici' });
  } catch (err) {
    const problem =
      `HTTPS_PROXY is set but could not be applied (${err instanceof Error ? err.message : String(err)}). ` +
      'Start Node with NODE_USE_ENV_PROXY=1 (Node 22.21+ or 24.5+), or upgrade Node.';
    process.stderr.write(`[nowaikit] ${problem}\n`);
    return (status = { ...base, problem });
  }
}

/** NODE_EXTRA_CA_CERTS as Node will see it: unset, a readable file, or a path that does not exist. */
export function extraCaStatus(env: Env = process.env): { set: boolean; path?: string; exists?: boolean } {
  const path = env['NODE_EXTRA_CA_CERTS'];
  if (!path) return { set: false };
  return { set: true, path, exists: existsSync(path) };
}
