/**
 * fetch() for calls to a ServiceNow instance. A redirect is followed only when it stays on the same
 * host, or goes to another https ServiceNow host (then without the sign-in header). An instance
 * cannot send this process to any other address.
 */
import { ServiceNowError } from '../utils/errors.js';

const MAX_REDIRECTS = 5;
const SERVICENOW_HOST = /\.(service-now\.com|servicenowservices\.com)$/i;

export async function fetchOnInstance(url: string | URL, init: RequestInit = {}): Promise<Response> {
  let current = String(url);
  let options: RequestInit = { ...init, redirect: 'manual' };
  for (let hop = 0; ; hop++) {
    const res = await fetch(current, options);
    const location = res.status >= 300 && res.status < 400 ? res.headers?.get?.('location') : null;
    if (!location) return res;
    await res.body?.cancel().catch(() => undefined);
    const from = new URL(current);
    const to = new URL(location, from);
    const sameHost = to.host === from.host && (to.protocol === from.protocol || to.protocol === 'https:');
    if (hop >= MAX_REDIRECTS || (!sameHost && !(to.protocol === 'https:' && SERVICENOW_HOST.test(to.hostname)))) {
      throw new ServiceNowError(`The instance redirected this request to ${to.host}, which is not followed. Check the instance URL.`, 'REDIRECT_REFUSED');
    }
    if (!sameHost) {
      const headers = new Headers(options.headers);
      for (const h of ['authorization', 'cookie', 'x-sn-impersonate']) headers.delete(h);
      options = { ...options, headers };
    }
    const method = (options.method || 'GET').toUpperCase();
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
      options = { ...options, method: 'GET', body: undefined };
    }
    current = to.href;
  }
}
