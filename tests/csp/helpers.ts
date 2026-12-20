/** Builds spec-valid CSP 0.19.0 file stores for tests (publisher side). */
import { mkdirSync, writeFileSync, chmodSync } from 'fs';
import { join } from 'path';
import { randomBytes } from 'crypto';
import { canonicalJson, sha256Hex } from '../../src/csp/json.js';
import { encodeCraftDocument } from '../../src/csp/craft-document.js';

const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';

/** TypeID "craft_" + base32 of a random UUIDv4. */
export function mintCraftId(): string {
  const b = randomBytes(16);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  let n = 0n;
  for (const x of b) n = (n << 8n) | BigInt(x);
  let s = '';
  for (let i = 0; i < 26; i++) { s = ALPHABET[Number(n & 31n)] + s; n >>= 5n; }
  return `craft_${s}`;
}

export interface BuiltRevision { digest: string; hex: string; doc: string; manifest: string }

export function craftMetadata(id: string, name: string, extra: Record<string, unknown> = {}) {
  return {
    csp_spec: '0.19.0', id, name, description: `About ${name}`, kinds: ['procedure'],
    applicability_contexts: ['A ServiceNow list loads slowly'], tags: ['servicenow', 'performance'],
    provenance: [{ action: 'created', at: '2026-12-01T10:00:00.000Z', by: 'example.com/alice', environment: { 'csp.client.name': 'test', 'csp.client.version': '1.0.0' } }],
    ...extra,
  };
}

export function writeRevision(storeDir: string, id: string, metadata: Record<string, unknown>, body: string, assets: Record<string, { text: string; executable?: boolean }> = {}): BuiltRevision {
  const doc = encodeCraftDocument(metadata, body);
  const manifestObj: Record<string, unknown> = { csp_spec: '0.19.0', craft_document: { sha256: sha256Hex(Buffer.from(doc)), size: Buffer.byteLength(doc) } };
  if (Object.keys(assets).length) {
    manifestObj.assets = Object.fromEntries(Object.entries(assets).map(([p, a]) => [p, { sha256: sha256Hex(Buffer.from(a.text)), size: Buffer.byteLength(a.text), media_type: 'text/markdown', executable: !!a.executable }]));
  }
  const manifest = canonicalJson(manifestObj);
  const hex = sha256Hex(Buffer.from(manifest));
  const dir = join(storeDir, '.csp_store', 'crafts', id, 'revisions', hex);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'CRAFT.md'), doc);
  writeFileSync(join(dir, 'craft_manifest.json'), manifest);
  for (const [p, a] of Object.entries(assets)) {
    mkdirSync(join(dir, p, '..'), { recursive: true });
    writeFileSync(join(dir, p), a.text);
    if (a.executable) chmodSync(join(dir, p), 0o755);
  }
  return { digest: `sha256:${hex}`, hex, doc, manifest };
}

export function writeIndex(storeDir: string, id: string, index: Record<string, unknown>): void {
  const dir = join(storeDir, '.csp_store', 'crafts', id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'craft_index.json'), JSON.stringify({ csp_spec: '0.19.0', id, ...index }, null, 2));
}

export function initStore(storeDir: string, uri: string): void {
  mkdirSync(join(storeDir, '.csp_store', 'crafts'), { recursive: true });
  writeFileSync(join(storeDir, '.csp_store', 'csp_store.json'), JSON.stringify({
    csp_spec: '0.19.0', uri, name: 'acme-platform', description: 'ServiceNow platform know-how for the Acme team.',
    guidelines: 'Only verified fixes with a way to check them.', tags: ['servicenow'], curator: { uri: 'example.com/alice' },
  }));
}

/** One published revision with a matching index. */
export function publish(storeDir: string, name: string, opts: { body?: string; index?: Record<string, unknown>; extra?: Record<string, unknown>; assets?: Record<string, { text: string; executable?: boolean }> } = {}) {
  const id = mintCraftId();
  const rev = writeRevision(storeDir, id, craftMetadata(id, name, opts.extra), opts.body ?? `Use a database view.\n`, opts.assets);
  writeIndex(storeDir, id, {
    default_revision_digest: rev.digest, updated_at: '2026-12-01T10:00:00.000Z',
    revisions: { [rev.digest]: { published_at: '2026-12-01T10:00:00.000Z', by: 'example.com/alice' } },
    ...opts.index,
  });
  return { id, rev };
}
