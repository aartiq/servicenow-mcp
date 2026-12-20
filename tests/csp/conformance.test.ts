/**
 * Runs the official CSP 0.19.0 conformance cases (copied in tests/csp/conformance) against NowAIKit's
 * read-only consumer. Suites for writable backends and full JSON Schema validation are listed as not run.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { canonicalJson, canonicalDigest, parseJsonObjectBytes, decodeUtf8 } from '../../src/csp/json.js';
import { parseFrontmatterYaml } from '../../src/csp/yaml.js';
import { encodeCraftDocument } from '../../src/csp/craft-document.js';
import { validateCraftMetadata, checkRevisionAncestry } from '../../src/csp/metadata.js';
import { verifyRevision, manifestDiff, type RevisionFile } from '../../src/csp/verify.js';
import { IndexState } from '../../src/csp/index-state.js';
import { isPlainObject } from '../../src/csp/json.js';

const ROOT = join(__dirname, 'conformance');
const NOT_RUN = new Set(['schema', 'publish_pinned_asset', 'retry_update', 'fetch_unpinned_asset', 'deprecate_with_stale_digest']);

type Bytes = { source?: string; hex?: string };
function bytesOf(b: Bytes): Uint8Array {
  if (b.source) return new Uint8Array(readFileSync(join(ROOT, b.source)));
  return new Uint8Array((b.hex ?? '').split(' ').filter(Boolean).map((h) => parseInt(h, 16)));
}
function filesOf(list: Array<{ path: string; bytes: Bytes; executable: boolean }>): Map<string, RevisionFile> {
  return new Map(list.map((f) => [f.path, { bytes: bytesOf(f.bytes), executable: f.executable }]));
}
const text = (b: Bytes) => Buffer.from(bytesOf(b)).toString('utf8');

/** Returns true when the operation accepted the input. */
function run(op: string, input: any): boolean {
  try {
    switch (op) {
      case 'canonical_json':
        return canonicalJson(input.value) === text(input.expected_serialization);
      case 'index_digest':
        return canonicalJson(input.index) === text(input.expected_serialization) && canonicalDigest(input.index) === input.expected_digest;
      case 'canonical_craft_document':
        return encodeCraftDocument(input.metadata, input.body) === text(input.expected_serialization);
      case 'revision':
        verifyRevision(filesOf(input.files), input.expected_digest, { complete: true });
        return true;
      case 'content':
        verifyRevision(filesOf(input.files), input.expected_digest, { complete: false });
        return true;
      case 'metadata': {
        const parsed = parseFrontmatterYaml(decodeUtf8(bytesOf(input.bytes)));
        if (!isPlainObject(parsed)) return false;
        validateCraftMetadata(parsed);
        return true;
      }
      case 'parse_object': {
        const b = bytesOf(input.bytes);
        if (input.encoding === 'json') { parseJsonObjectBytes(b, input.limit); return true; }
        if (b.length > input.limit) return false;
        return isPlainObject(parseFrontmatterYaml(decodeUtf8(b)));
      }
      case 'index_history': {
        const state = new IndexState();
        for (const e of input.entries) state.accept(input.store, input.id, e);
        return true;
      }
      case 'metadata_history':
        checkRevisionAncestry(input.parent, input.child, input.parent_digest);
        return true;
      case 'manifest_diff':
        return JSON.stringify(manifestDiff(input.previous, input.current)) === JSON.stringify([...input.expected_paths].sort());
      default:
        throw new Error(`unsupported operation ${op}`);
    }
  } catch (e) {
    if ((e as Error).message.startsWith('unsupported operation')) throw e;
    return false;
  }
}

const suites: Array<{ file: string; operation: string; tests: any[] }> = [];
for (const dir of readdirSync(join(ROOT, 'cases'))) {
  for (const f of readdirSync(join(ROOT, 'cases', dir)).filter((x) => x.endsWith('.json'))) {
    const s = JSON.parse(readFileSync(join(ROOT, 'cases', dir, f), 'utf8'));
    expect(s.format_version).toBe(1);
    suites.push({ file: `${dir}/${f}`, operation: s.operation, tests: s.tests });
  }
}

describe('CSP 0.19.0 conformance', () => {
  for (const s of suites) {
    if (NOT_RUN.has(s.operation)) {
      it.skip(`${s.file} (${s.operation}): not run, needs a writable backend or a full JSON Schema validator`, () => {});
      continue;
    }
    describe(s.file, () => {
      for (const t of s.tests) {
        it(`${t.id} (expect ${t.valid ? 'valid' : 'invalid'})`, () => {
          // manifest_diff cases are all "valid": the check is that the diff matches.
          expect(run(s.operation, t.input)).toBe(t.valid);
        });
      }
    });
  }
});
