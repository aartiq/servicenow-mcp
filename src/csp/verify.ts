/**
 * Craft revision verification (CSP 0.19.0, data-model.md#digest-and-verification).
 *
 * Order matters and follows the spec: manifest limit and shape, manifest digest against the expected
 * digest, file paths and set, each file's size, hash and executable state, then metadata.
 */
import { CspError, isPlainObject, parseJsonObjectBytes, sha256Hex } from './json.js';
import { parseCraftDocument } from './craft-document.js';
import { DIGEST_RE, validateCraftMetadata, validatePathSyntax } from './metadata.js';

const R = 'data-model.md#digest-and-verification';
const P = 'data-model.md#manifests-and-paths';
export const MANIFEST_FILE = 'craft_manifest.json';
export const DOCUMENT_FILE = 'CRAFT.md';
const FILE_LIMIT = 16777216;
const TOTAL_LIMIT = 33554432;
const MEDIA_TYPE_RE = /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}(?:\s*;\s*[A-Za-z0-9!#$&^_.+-]+=(?:[A-Za-z0-9!#$&^_.+-]+|"[^"]*"))*$/;

export interface AssetEntry { sha256: string; size: number; media_type: string; executable: boolean }
export interface CraftManifest { csp_spec: string; craft_document: { sha256: string; size: number }; assets?: Record<string, AssetEntry> }
export interface RevisionFile { bytes: Uint8Array; executable: boolean }

export interface VerifiedRevision {
  digest: string;
  manifest: CraftManifest;
  metadata: Record<string, unknown>;
  body: string;
  unknownKeys: number;
  /** Asset paths whose bytes were present and verified. Unlisted assets stay unfetched and unverified. */
  verifiedAssets: string[];
}

function fail(msg: string, rule = R): never { throw new CspError(msg, rule); }

/** Parse and validate the manifest's shape and path rules. Does not check the digest. */
export function parseManifest(bytes: Uint8Array): CraftManifest {
  const m = parseJsonObjectBytes(bytes, 65536, MANIFEST_FILE);
  for (const k of Object.keys(m)) if (!['csp_spec', 'craft_document', 'assets'].includes(k)) fail(`manifest has unknown member "${k}"`, P);
  if (typeof m.csp_spec !== 'string' || !/^\d+\.\d+\.\d+$/.test(m.csp_spec)) fail('manifest csp_spec must be a version such as 0.19.0', P);
  const doc = m.craft_document;
  if (!isPlainObject(doc)) fail('manifest needs craft_document', P);
  for (const k of Object.keys(doc)) if (!['sha256', 'size'].includes(k)) fail(`craft_document has unknown member "${k}"`, P);
  if (typeof doc.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(doc.sha256)) fail('craft_document.sha256 must be 64 lowercase hex characters', P);
  if (!Number.isInteger(doc.size) || (doc.size as number) < 0 || (doc.size as number) > FILE_LIMIT) fail('craft_document.size is not a valid size', P);
  let total = doc.size as number;
  const lowerSeen = new Map<string, string>([[DOCUMENT_FILE.toLowerCase(), DOCUMENT_FILE], [MANIFEST_FILE.toLowerCase(), MANIFEST_FILE]]);
  if (m.assets !== undefined) {
    if (!isPlainObject(m.assets) || Object.keys(m.assets).length < 1) fail('assets must be a non-empty map when present', P);
    const paths = Object.keys(m.assets);
    for (const p of paths) {
      const bad = validatePathSyntax(p);
      if (bad) fail(`asset path "${p}": ${bad}`, P);
      if (!p.includes('/')) fail(`asset "${p}" must be inside a folder; only CRAFT.md and craft_manifest.json may sit at the revision root`, 'data-model.md#revision-layout');
      const folded = p.normalize('NFC').toLowerCase();
      if (lowerSeen.has(folded)) fail(`asset path "${p}" collides with "${lowerSeen.get(folded)}" under case folding`, P);
      lowerSeen.set(folded, p);
      const e = (m.assets as Record<string, unknown>)[p];
      if (!isPlainObject(e)) fail(`asset "${p}" must be an object`, P);
      for (const k of Object.keys(e)) if (!['sha256', 'size', 'media_type', 'executable'].includes(k)) fail(`asset "${p}" has unknown member "${k}"`, P);
      if (typeof e.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(e.sha256)) fail(`asset "${p}" sha256 is invalid`, P);
      if (!Number.isInteger(e.size) || (e.size as number) < 0 || (e.size as number) > FILE_LIMIT) fail(`asset "${p}" size is invalid`, P);
      if (typeof e.media_type !== 'string' || !MEDIA_TYPE_RE.test(e.media_type)) fail(`asset "${p}" media_type is invalid`, P);
      if (typeof e.executable !== 'boolean') fail(`asset "${p}" executable must be true or false`, P);
      total += e.size as number;
    }
    for (const p of paths) {
      for (const q of paths) if (q !== p && q.startsWith(`${p}/`)) fail(`"${p}" is both a file and a folder`, P);
      if (p.startsWith(`${DOCUMENT_FILE}/`) || p.startsWith(`${MANIFEST_FILE}/`)) fail(`"${p}" uses a root file as a folder`, P);
    }
  }
  if (total > TOTAL_LIMIT) fail('listed files exceed 32 MiB in total', P);
  return m as unknown as CraftManifest;
}

/**
 * Verify a revision from its files. `complete` requires every listed asset; otherwise listed assets may be
 * missing (unfetched) but any file that is present must verify, and unlisted files are always rejected.
 */
export function verifyRevision(files: Map<string, RevisionFile>, expectedDigest: string, opts: { complete?: boolean; craftId?: string } = {}): VerifiedRevision {
  if (!DIGEST_RE.test(expectedDigest)) fail('expected digest must be sha256: followed by 64 lowercase hex characters', 'data-model.md#revisions');
  const manifestFile = files.get(MANIFEST_FILE);
  if (!manifestFile) fail('craft_manifest.json is missing', 'data-model.md#revision-layout');
  if (manifestFile.bytes.length > 65536) fail('craft_manifest.json is over 65,536 bytes', P);
  const manifest = parseManifest(manifestFile.bytes);
  const digest = `sha256:${sha256Hex(manifestFile.bytes)}`;
  if (digest !== expectedDigest) fail(`manifest digest ${digest} does not match the expected ${expectedDigest}`);
  if (manifestFile.executable) fail('craft_manifest.json must not be executable', P);

  const assets = manifest.assets ?? {};
  for (const p of files.keys()) {
    if (p === MANIFEST_FILE || p === DOCUMENT_FILE) continue;
    const bad = validatePathSyntax(p);
    if (bad) fail(`file "${p}": ${bad}`, P);
    if (!(p in assets)) fail(`file "${p}" is not listed in the manifest`, R);
  }

  const doc = files.get(DOCUMENT_FILE);
  if (!doc) fail('CRAFT.md is missing', 'data-model.md#revision-layout');
  if (doc.executable) fail('CRAFT.md must not be executable', 'data-model.md#markdown');
  if (doc.bytes.length !== manifest.craft_document.size) fail('CRAFT.md size does not match the manifest');
  if (sha256Hex(doc.bytes) !== manifest.craft_document.sha256) fail('CRAFT.md hash does not match the manifest');

  const verifiedAssets: string[] = [];
  for (const [p, e] of Object.entries(assets)) {
    const f = files.get(p);
    if (!f) {
      if (opts.complete) fail(`listed file "${p}" is missing`, R);
      continue;
    }
    if (f.bytes.length !== e.size) fail(`"${p}" size does not match the manifest`);
    if (sha256Hex(f.bytes) !== e.sha256) fail(`"${p}" hash does not match the manifest`);
    if (f.executable !== e.executable) fail(`"${p}" executable state does not match the manifest`);
    verifiedAssets.push(p);
  }

  const parsed = parseCraftDocument(doc.bytes);
  const { unknownKeys } = validateCraftMetadata(parsed.metadata, { assetPaths: new Set(Object.keys(assets)), body: parsed.body });
  if (opts.craftId && parsed.metadata.id !== opts.craftId) fail('CRAFT.md id does not match the craft index', 'data-model.md#craft-index');
  return { digest, manifest, metadata: parsed.metadata, body: parsed.body, unknownKeys, verifiedAssets };
}

/** Every path whose declaration differs between two manifests (client-requirements.md#adoption-and-updates). */
export function manifestDiff(previous: CraftManifest, current: CraftManifest): string[] {
  const changed = new Set<string>();
  const a = previous.craft_document;
  const b = current.craft_document;
  if (a.sha256 !== b.sha256 || a.size !== b.size) changed.add(DOCUMENT_FILE);
  const pa = previous.assets ?? {};
  const pb = current.assets ?? {};
  for (const p of new Set([...Object.keys(pa), ...Object.keys(pb)])) {
    const x = pa[p];
    const y = pb[p];
    if (!x || !y || x.sha256 !== y.sha256 || x.size !== y.size || x.media_type !== y.media_type || x.executable !== y.executable) changed.add(p);
  }
  return [...changed].sort();
}
