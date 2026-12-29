/**
 * StoreUri and CraftUri parsing (CSP 0.19.0, data-model.md#store-uri and #craft-uri).
 * NowAIKit reads two kinds of store: local `csp+file` directories and `csp+https://github.com/<owner>/<repo>`.
 */
import { CspError } from './json.js';
import { CRAFT_ID_RE } from './metadata.js';

export type StoreKind = 'file' | 'github';
export interface StoreLocation { uri: string; kind: StoreKind; path?: string; owner?: string; repo?: string }
export interface CraftRef { store: StoreLocation; craftId: string; digest?: string }

const R = 'data-model.md#store-uri-normalization';

function checkSegments(path: string): string[] {
  if (!path.startsWith('/')) throw new CspError('store path must be absolute', R);
  if (path !== '/' && path.endsWith('/')) throw new CspError('store URI must not end with "/"', R);
  const segs = path.split('/').slice(1);
  for (const raw of segs) {
    if (path === '/') break;
    if (raw === '') throw new CspError('store URI has an empty path segment', R);
    if (/%2f|%5c|%00/i.test(raw)) throw new CspError('store URI has an encoded "/", "\\" or NUL', R);
    let seg: string;
    try { seg = decodeURIComponent(raw); } catch { throw new CspError('store URI has a bad percent escape', R); }
    if (seg === '.' || seg === '..') throw new CspError('store URI has a dot segment', R);
  }
  return segs.map((s) => decodeURIComponent(s));
}

/** Parse and normalize a store URI. Only csp+file and csp+https on github.com are supported. */
export function parseStoreUri(input: string): StoreLocation {
  const s = input.trim();
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):(.*)$/.exec(s);
  if (!m) throw new CspError(`"${input}" is not a store URI`, 'data-model.md#store-uri');
  const scheme = m[1]!.toLowerCase();
  const rest = m[2]!;
  if (scheme === 'csp+file') {
    let path: string;
    if (rest.startsWith('///')) path = rest.slice(2);
    else if (rest.startsWith('//localhost/')) path = rest.slice('//localhost'.length);
    else if (rest.startsWith('/') && !rest.startsWith('//')) path = rest;
    else throw new CspError('csp+file URIs must name a local absolute path', R);
    const segs = checkSegments(path);
    const encoded = '/' + segs.map((x) => encodeURIComponent(x).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)).join('/');
    const local = segs.join('/');
    // On Windows csp+file:///C:/crafts is the folder C:/crafts.
    return { uri: `csp+file://${encoded}`, kind: 'file', path: process.platform === 'win32' && /^[A-Za-z]:(\/|$)/.test(local) ? local : `/${local}` };
  }
  if (scheme === 'csp+https') {
    const h = /^\/\/([^/?#@]+)(\/[^?#]*)$/.exec(rest);
    if (!h) throw new CspError('csp+https URIs need a host and a path, without userinfo, query or fragment', R);
    let host = h[1]!.toLowerCase();
    if (host.endsWith(':443')) host = host.slice(0, -4);
    if (host !== 'github.com') throw new CspError(`NowAIKit reads csp+https stores on github.com only, not "${host}"`, R);
    const segs = checkSegments(h[2]!);
    if (segs.length !== 2) throw new CspError('GitHub store URIs look like csp+https://github.com/<owner>/<repo>', R);
    const [owner, repo] = segs as [string, string];
    if (!/^[A-Za-z0-9-]+$/.test(owner) || !/^[A-Za-z0-9._-]+$/.test(repo)) throw new CspError('GitHub owner or repository name is not valid', R);
    return { uri: `csp+https://github.com/${owner}/${repo}`, kind: 'github', owner, repo };
  }
  throw new CspError(`unsupported store scheme "${scheme}" (use csp+file or csp+https://github.com)`, R);
}

/** Parse `<store_uri>#<craft_id>[@sha256:<hex>]`. */
export function parseCraftUri(input: string): CraftRef {
  const hash = input.indexOf('#');
  if (hash === -1) throw new CspError('a craft URI needs "#<craft_id>"', 'data-model.md#craft-uri');
  const store = parseStoreUri(input.slice(0, hash));
  const frag = input.slice(hash + 1);
  const m = /^(craft_[0-9a-z]{26})(?:@(sha256:[0-9a-f]{64}))?$/.exec(frag);
  if (!m || !CRAFT_ID_RE.test(m[1]!)) throw new CspError('craft URI fragment must be a craft id with an optional @sha256 digest', 'data-model.md#craft-uri');
  return { store, craftId: m[1]!, digest: m[2] };
}

export function craftUri(store: string, craftId: string, digest?: string): string {
  return `${store}#${craftId}${digest ? `@${digest}` : ''}`;
}
