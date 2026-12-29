/**
 * Read-only access to CSP stores in the standard file representation (data-model.md#storage-layout):
 * a local directory, or a GitHub repository read at one commit so a search or fetch sees one snapshot.
 */
import { constants, promises as fsp } from 'fs';
import { join } from 'path';
import { CspError } from './json.js';
import type { StoreLocation } from './store-uri.js';

export const STORE_ROOT = '.csp_store';
const FILE_LIMIT = 16777216 + 65536;

/** `executable` is missing where the system keeps no such flag (a folder on Windows). */
export interface ListedFile { path: string; executable?: boolean; size: number }

export interface StoreReader {
  readonly location: StoreLocation;
  /** Read a file relative to `.csp_store/`, or null when it does not exist. */
  read(rel: string, limit?: number): Promise<Uint8Array | null>;
  /** Craft ids that have a directory under `crafts/`. */
  listCraftIds(): Promise<string[]>;
  /** Every file under one revision directory, with its executable state. Rejects links and special files. */
  listRevision(craftId: string, hex: string): Promise<ListedFile[]>;
}

// --- Local directory ----------------------------------------------------------

export class FileStoreReader implements StoreReader {
  private rootPromise: Promise<string> | null = null;
  constructor(readonly location: StoreLocation) {}

  /** The registered path is trusted as configured; nothing beneath it may be a symbolic link. */
  private root(): Promise<string> {
    if (!this.rootPromise) {
      this.rootPromise = (async () => {
        const base = await fsp.realpath(this.location.path!).catch(() => {
          throw new CspError(`store directory ${this.location.path} does not exist`);
        });
        const root = join(base, STORE_ROOT);
        const st = await fsp.lstat(root).catch(() => null);
        if (!st || !st.isDirectory()) throw new CspError(`${this.location.uri} has no ${STORE_ROOT} directory`, 'data-model.md#storage-layout');
        return root;
      })();
    }
    return this.rootPromise;
  }

  /** Walk each component with lstat, then open the final file with O_NOFOLLOW and read from that handle. */
  private async resolve(rel: string): Promise<string | null> {
    const root = await this.root();
    const parts = rel.split('/');
    let cur = root;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      if (!part || part === '.' || part === '..') throw new CspError(`unsafe store path "${rel}"`, 'data-model.md#safe-file-access');
      cur = join(cur, part);
      const st = await fsp.lstat(cur).catch(() => null);
      if (!st) return null;
      if (st.isSymbolicLink()) throw new CspError(`store path "${rel}" goes through a symbolic link`, 'data-model.md#safe-file-access');
      if (i < parts.length - 1 && !st.isDirectory()) return null;
    }
    return cur;
  }

  async read(rel: string, limit = FILE_LIMIT): Promise<Uint8Array | null> {
    const p = await this.resolve(rel);
    if (!p) return null;
    const fh = await fsp.open(p, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const st = await fh.stat();
      if (!st.isFile()) throw new CspError(`store path "${rel}" is not a regular file`, 'data-model.md#safe-file-access');
      if (st.size > limit) throw new CspError(`store file "${rel}" is over its size limit`);
      const buf = Buffer.alloc(st.size);
      const { bytesRead } = await fh.read(buf, 0, st.size, 0);
      return new Uint8Array(buf.subarray(0, bytesRead));
    } finally {
      await fh.close();
    }
  }

  async listCraftIds(): Promise<string[]> {
    const dir = await this.resolve('crafts');
    if (!dir) return [];
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory() && e.name.startsWith('craft_')).map((e) => e.name).sort();
  }

  async listRevision(craftId: string, hex: string): Promise<ListedFile[]> {
    const base = await this.resolve(`crafts/${craftId}/revisions/${hex}`);
    if (!base) throw new CspError(`revision ${hex} of ${craftId} is missing from the store`, 'data-model.md#craft-index');
    const out: ListedFile[] = [];
    const walk = async (dir: string, prefix: string): Promise<void> => {
      const entries = await fsp.readdir(dir);
      if (entries.length === 0 && prefix) throw new CspError(`empty directory "${prefix}" in a revision`, 'data-model.md#manifests-and-paths');
      for (const name of entries.sort()) {
        const full = join(dir, name);
        const rel = prefix ? `${prefix}/${name}` : name;
        const st = await fsp.lstat(full);
        if (st.isSymbolicLink()) throw new CspError(`"${rel}" is a symbolic link`, 'data-model.md#manifests-and-paths');
        if (st.isDirectory()) await walk(full, rel);
        else if (st.isFile()) out.push({ path: rel, executable: process.platform === 'win32' ? undefined : (st.mode & 0o111) !== 0, size: st.size });
        else throw new CspError(`"${rel}" is not a regular file`, 'data-model.md#manifests-and-paths');
      }
    };
    await walk(base, '');
    return out;
  }
}

// --- GitHub repository --------------------------------------------------------

interface TreeEntry { path: string; mode: string; type: string; sha: string; size?: number }
type FetchLike = (url: string, init?: { headers?: Record<string, string> }) => Promise<{ ok: boolean; status: number; json(): Promise<any>; arrayBuffer(): Promise<ArrayBuffer> }>;

export class GitHubStoreReader implements StoreReader {
  private snapshot: Promise<{ commit: string; files: Map<string, TreeEntry> }> | null = null;
  constructor(readonly location: StoreLocation, private readonly token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '', private readonly fetchImpl: FetchLike = globalThis.fetch as unknown as FetchLike) {}

  private headers(): Record<string, string> {
    const h: Record<string, string> = { Accept: 'application/vnd.github+json', 'User-Agent': 'nowaikit-csp', 'X-GitHub-Api-Version': '2022-11-28' };
    if (this.token) h.Authorization = `Bearer ${this.token}`;
    return h;
  }

  private async api(path: string): Promise<any> {
    const res = await this.fetchImpl(`https://api.github.com/repos/${this.location.owner}/${this.location.repo}${path}`, { headers: this.headers() });
    if (res.status === 404) throw new CspError(`${this.location.uri} was not found, or this token cannot read it`);
    if (!res.ok) throw new CspError(`GitHub returned ${res.status} for ${this.location.uri}${res.status === 403 ? ' (rate limit or access; set GITHUB_TOKEN)' : ''}`);
    return res.json();
  }

  /** Default branch head, read once per reader so every file comes from one commit. */
  private snap() {
    if (!this.snapshot) {
      this.snapshot = (async () => {
        const repo = await this.api('');
        const head = await this.api(`/commits/${encodeURIComponent(repo.default_branch)}`);
        const tree = await this.api(`/git/trees/${head.sha}?recursive=1`);
        if (tree.truncated) throw new CspError(`${this.location.uri} is too large to list in one GitHub tree request`);
        const files = new Map<string, TreeEntry>();
        for (const e of tree.tree as TreeEntry[]) {
          if (e.path === STORE_ROOT || e.path.startsWith(`${STORE_ROOT}/`)) files.set(e.path.slice(STORE_ROOT.length + 1), e);
        }
        if (!files.size) throw new CspError(`${this.location.uri} has no ${STORE_ROOT} directory on its default branch`, 'data-model.md#storage-layout');
        return { commit: head.sha as string, files };
      })();
    }
    return this.snapshot;
  }

  async read(rel: string, limit = FILE_LIMIT): Promise<Uint8Array | null> {
    const { commit, files } = await this.snap();
    const e = files.get(rel);
    if (!e) return null;
    if (e.type !== 'blob' || e.mode === '120000') throw new CspError(`store path "${rel}" is not a regular file`, 'data-model.md#safe-file-access');
    if ((e.size ?? 0) > limit) throw new CspError(`store file "${rel}" is over its size limit`);
    let bytes: Uint8Array;
    if (this.token) {
      const blob = await this.api(`/git/blobs/${e.sha}`);
      bytes = new Uint8Array(Buffer.from(String(blob.content), 'base64'));
    } else {
      const url = `https://raw.githubusercontent.com/${this.location.owner}/${this.location.repo}/${commit}/${STORE_ROOT}/${rel.split('/').map(encodeURIComponent).join('/')}`;
      const res = await this.fetchImpl(url, { headers: { 'User-Agent': 'nowaikit-csp' } });
      if (!res.ok) throw new CspError(`could not read ${rel} from ${this.location.uri} (${res.status})`);
      bytes = new Uint8Array(await res.arrayBuffer());
    }
    if (bytes.length > limit) throw new CspError(`store file "${rel}" is over its size limit`);
    return bytes;
  }

  async listCraftIds(): Promise<string[]> {
    const { files } = await this.snap();
    const ids = new Set<string>();
    for (const p of files.keys()) {
      const m = /^crafts\/(craft_[0-9a-z]+)\//.exec(p);
      if (m) ids.add(m[1]!);
    }
    return [...ids].sort();
  }

  async listRevision(craftId: string, hex: string): Promise<ListedFile[]> {
    const { files } = await this.snap();
    const prefix = `crafts/${craftId}/revisions/${hex}/`;
    const out: ListedFile[] = [];
    for (const [p, e] of files) {
      if (!p.startsWith(prefix)) continue;
      if (e.type === 'tree') continue;
      if (e.type !== 'blob' || e.mode === '120000') throw new CspError(`"${p.slice(prefix.length)}" is not a regular file`, 'data-model.md#manifests-and-paths');
      out.push({ path: p.slice(prefix.length), executable: e.mode === '100755', size: e.size ?? 0 });
    }
    if (!out.length) throw new CspError(`revision ${hex} of ${craftId} is missing from the store`, 'data-model.md#craft-index');
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }
}

export function readerFor(location: StoreLocation): StoreReader {
  return location.kind === 'file' ? new FileStoreReader(location) : new GitHubStoreReader(location);
}
