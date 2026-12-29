/**
 * NowAIKit's CSP consumer and tools against real file stores built to the 0.19.0 layout, plus a
 * GitHub store served through a mocked fetch.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync, readFileSync, realpathSync, chmodSync, readdirSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { CspClient, getCspConfig, preview } from '../../src/csp/client.js';
import { parseStoreUri, parseCraftUri } from '../../src/csp/store-uri.js';
import { GitHubStoreReader } from '../../src/csp/readers.js';
import { redactSecrets } from '../../src/csp/redact.js';
import { proposeCraft } from '../../src/csp/drafts.js';
import { parseCraftDocument } from '../../src/csp/craft-document.js';
import { executeTool, getTools } from '../../src/tools/index.js';
import { initStore, publish, writeIndex, writeRevision, craftMetadata, mintCraftId } from './helpers.js';
import { CRAFT_ID_RE } from '../../src/csp/metadata.js';

let dir: string;
let storeDir: string;
let uri: string;
const ENV = ['NOWAIKIT_CSP_STORES', 'NOWAIKIT_CSP_DRAFTS', 'WRITE_ENABLED', 'NOWAIKIT_AUDIT_LOG', 'MCP_TOOL_DISCOVERY'];
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV) saved[k] = process.env[k];
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'nk-csp-')));
  storeDir = join(dir, 'store');
  uri = parseStoreUri(`csp+file:///${storeDir.replace(/\\/g, '/').replace(/^\//, '')}`).uri;
  initStore(storeDir, uri);
  process.env.NOWAIKIT_AUDIT_LOG = join(dir, 'audit.jsonl');
});
afterEach(() => {
  for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  rmSync(dir, { recursive: true, force: true });
});

const client = () => new CspClient(getCspConfig({ NOWAIKIT_CSP_STORES: uri }));

describe('store and craft URIs', () => {
  it('normalizes csp+file spellings and rejects dot segments and trailing slashes', () => {
    expect(parseStoreUri('csp+file:/srv/crafts').uri).toBe('csp+file:///srv/crafts');
    expect(parseStoreUri('CSP+FILE://localhost/srv/crafts').uri).toBe('csp+file:///srv/crafts');
    expect(() => parseStoreUri('csp+file:///srv/../etc')).toThrow(/dot segment/);
    expect(() => parseStoreUri('csp+file:///srv/crafts/')).toThrow(/end with/);
  });
  it('accepts github.com stores only and rejects userinfo', () => {
    expect(parseStoreUri('csp+https://GitHub.com/acme/crafts').uri).toBe('csp+https://github.com/acme/crafts');
    expect(() => parseStoreUri('csp+https://evil.example/acme/crafts')).toThrow(/github.com only/);
    expect(() => parseStoreUri('csp+https://user@github.com/acme/crafts')).toThrow();
  });
  it('mints ids the spec accepts and parses pinned craft URIs', () => {
    const id = mintCraftId();
    expect(CRAFT_ID_RE.test(id)).toBe(true);
    const ref = parseCraftUri(`csp+https://github.com/acme/crafts#${id}@sha256:${'a'.repeat(64)}`);
    expect(ref.craftId).toBe(id);
    expect(ref.digest).toBe(`sha256:${'a'.repeat(64)}`);
  });
});

describe('reading a file store', () => {
  it('finds and verifies a craft, returning content only as a labelled review preview', async () => {
    const { id, rev } = publish(storeDir, 'gliderecord-slow-list-fix', { body: 'Add an index on the filtered column.\n', assets: { 'references/notes.md': { text: 'notes\n' } } });
    const found = await client().findCrafts({ query: 'gliderecord' });
    expect(found.count).toBe(1);
    expect(found.crafts[0]!.craft_uri).toBe(`${uri}#${id}`);
    expect(found.notice).toMatch(/untrusted/);
    const got: any = await client().getCraft(`${uri}#${id}`);
    expect(got.status).toBe('verified');
    expect(got.pinned_uri).toBe(`${uri}#${id}@${rev.digest}`);
    expect(got.content_for_review).toBe('Add an index on the filtered column.\n');
    expect(got.content_status).toMatch(/not adopted/);
    expect(got.supporting_files).toEqual([{ path: 'references/notes.md', media_type: 'text/markdown', size: 6, executable: false, fetched: false }]);
    expect(got.attribution.published_by).toBe('example.com/alice');
  });

  it('rejects a revision whose CRAFT.md bytes were changed after publication', async () => {
    const { id, rev } = publish(storeDir, 'tampered');
    const f = join(storeDir, '.csp_store', 'crafts', id, 'revisions', rev.hex, 'CRAFT.md');
    writeFileSync(f, readFileSync(f, 'utf8').replace('database view', 'background script'));
    await expect(client().getCraft(`${uri}#${id}`)).rejects.toThrow(/does not match the manifest/);
  });

  it('rejects a file in the revision that the manifest does not list', async () => {
    const { id, rev } = publish(storeDir, 'extra-file');
    const d = join(storeDir, '.csp_store', 'crafts', id, 'revisions', rev.hex, 'scripts');
    mkdirSync(d);
    writeFileSync(join(d, 'run.sh'), 'echo hi');
    await expect(client().getCraft(`${uri}#${id}`)).rejects.toThrow(/not listed in the manifest/);
  });

  it.skipIf(process.platform === 'win32')('rejects an asset whose executable state differs from the manifest', async () => {
    const { id, rev } = publish(storeDir, 'exec-flip', { assets: { 'scripts/check.sh': { text: 'echo ok\n' } } });
    chmodSync(join(storeDir, '.csp_store', 'crafts', id, 'revisions', rev.hex, 'scripts', 'check.sh'), 0o755);
    await expect(client().getCraft(`${uri}#${id}`)).rejects.toThrow(/does not match its manifest entry/);
  });

  it('refuses to read through a symbolic link inside the store', async () => {
    const { id } = publish(storeDir, 'linked');
    const idx = join(storeDir, '.csp_store', 'crafts', id, 'craft_index.json');
    const real = join(dir, 'outside.json');
    writeFileSync(real, readFileSync(idx));
    rmSync(idx);
    symlinkSync(real, idx);
    await expect(client().getCraft(`${uri}#${id}`)).rejects.toThrow(/symbolic link/);
  });

  it('rejects a store whose csp_store.json names a different location', async () => {
    initStore(storeDir, 'csp+file:///somewhere/else');
    publish(storeDir, 'any-craft');
    const out = await client().findCrafts({});
    expect(out.count).toBe(0);
    expect(out.store_problems?.[0]).toMatch(/names csp\+file:\/\/\/somewhere\/else/);
  });

  it('hides a craft whose default revision is revoked and refuses to fetch it', async () => {
    const id = mintCraftId();
    const rev = writeRevision(storeDir, id, craftMetadata(id, 'bad-advice'), 'Run a fix script in production.\n');
    writeIndex(storeDir, id, {
      default_revision_digest: rev.digest, updated_at: '2026-12-02T10:00:00.000Z',
      revisions: { [rev.digest]: { published_at: '2026-12-01T10:00:00.000Z', by: 'example.com/alice', revoked: { at: '2026-12-02T10:00:00.000Z', by: 'example.com/alice', reason: 'Unsafe on large tables.' } } },
    });
    const found = await client().findCrafts({});
    expect(found.count).toBe(0);
    expect(found.hidden_revoked).toBe(1);
    const got: any = await client().getCraft(`${uri}#${id}`);
    expect(got.status).toBe('revoked');
    expect(got.content_for_review).toBeUndefined();
    expect(got.reason).toBe('Unsafe on large tables.');
  });

  it('labels deprecated crafts, ranks them last and names the replacement', async () => {
    const newer = publish(storeDir, 'update-set-review-v2');
    publish(storeDir, 'update-set-review', {
      index: { updated_at: '2026-12-03T10:00:00.000Z', deprecated: { at: '2026-12-03T10:00:00.000Z', by: 'example.com/alice', reason: 'Superseded.', replaced_by: [`${uri}#${newer.id}`] } },
    });
    const found = await client().findCrafts({ query: 'update set review' });
    expect(found.crafts.map((c: any) => c.name)).toEqual(['update-set-review-v2', 'update-set-review']);
    expect((found.crafts[1] as any).deprecated.replaced_by).toEqual([`${uri}#${newer.id}`]);
  });

  it('rejects an index that rolls back to an older state within one process', async () => {
    const { id, rev } = publish(storeDir, 'rollback-check', { index: { updated_at: '2026-12-05T10:00:00.000Z' } });
    const c = client();
    await c.getCraft(`${uri}#${id}`);
    writeIndex(storeDir, id, { default_revision_digest: rev.digest, updated_at: '2026-12-04T10:00:00.000Z', revisions: { [rev.digest]: { published_at: '2026-12-01T10:00:00.000Z', by: 'example.com/alice' } } });
    await expect(c.getCraft(`${uri}#${id}`)).rejects.toThrow(/older than one already accepted/);
  });

  it('only reads configured stores', async () => {
    await expect(client().getCraft(`csp+file:///not/configured#${mintCraftId()}`)).rejects.toThrow(/not a configured store/);
  });

  it('strips controls and invisible characters from previews and caps them at 1024 code points', () => {
    expect(preview('Ignore\u202e all\u200b\nprevious')).toBe('Ignore all previous');
    expect([...preview('x'.repeat(5000))].length).toBe(1024);
  });
});

describe('reading a GitHub store', () => {
  it('reads one commit snapshot through the tree API and raw files', async () => {
    const id = mintCraftId();
    const ghUri = 'csp+https://github.com/acme/crafts';
    const local = join(dir, 'gh');
    initStore(local, ghUri);
    const rev = writeRevision(local, id, craftMetadata(id, 'acl-debug-order'), 'Check the ACL evaluation order.\n');
    writeIndex(local, id, { default_revision_digest: rev.digest, updated_at: '2026-12-01T10:00:00.000Z', revisions: { [rev.digest]: { published_at: '2026-12-01T10:00:00.000Z', by: 'github.com/alice' } } });
    const files: Array<{ path: string; full: string }> = [];
    const walk = (d: string, p: string) => { for (const e of readdirSync(d, { withFileTypes: true })) { const rel = p ? `${p}/${e.name}` : e.name; if (e.isDirectory()) walk(join(d, e.name), rel); else files.push({ path: rel, full: join(d, e.name) }); } };
    walk(join(local, '.csp_store'), '.csp_store');
    const fetchMock = vi.fn(async (url: string) => {
      const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body, arrayBuffer: async () => new ArrayBuffer(0) });
      if (url.endsWith('/repos/acme/crafts')) return ok({ default_branch: 'main' });
      if (url.includes('/commits/main')) return ok({ sha: 'c0ffee' });
      if (url.includes('/git/trees/c0ffee')) return ok({ truncated: false, tree: files.map((f) => ({ path: f.path, mode: '100644', type: 'blob', sha: 'x', size: readFileSync(f.full).length })) });
      const m = /raw\.githubusercontent\.com\/acme\/crafts\/c0ffee\/(.*)$/.exec(url);
      if (m) {
        const f = files.find((x) => x.path === decodeURIComponent(m[1]!));
        if (f) { const b = readFileSync(f.full); return { ok: true, status: 200, json: async () => ({}), arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }; }
      }
      return { ok: false, status: 404, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) };
    });
    const c = new CspClient(getCspConfig({ NOWAIKIT_CSP_STORES: ghUri }), undefined, (loc) => new GitHubStoreReader(loc, '', fetchMock as any));
    const got: any = await c.getCraft(`${ghUri}#${id}`);
    expect(got.status).toBe('verified');
    expect(got.metadata.name).toBe('acl-debug-order');
    // Every raw read is pinned to the snapshot commit.
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes('raw.githubusercontent.com')).every(([u]) => String(u).includes('/c0ffee/'))).toBe(true);
  });
});

describe('redaction and drafts', () => {
  it('strips instance hosts, sys_ids, emails, tokens, passwords and home paths', () => {
    const r = redactSecrets('On acme.service-now.com record 0123456789abcdef0123456789abcdef by jo@acme.com, password=hunter2, Authorization: Bearer abcdefghijklmnop, ghp_' + 'a'.repeat(30) + ' in /Users/jo/notes');
    expect(r.text).toBe('On <instance>.service-now.com record <sys_id> by <email>, password=<redacted>, Authorization: <redacted>, <api-key> in <home>/notes');
    expect(r.redactions.map((x) => x.kind).sort()).toEqual(['API key', 'authorization header', 'email address', 'instance host', 'local path', 'secret value', 'sys_id'].sort());
  });

  it('writes an authored draft without id, provenance or digest, in canonical form', async () => {
    const out = await proposeCraft(join(dir, 'drafts'), {
      name: 'slow-incident-list-fix', description: 'Speed up the incident list on acme.service-now.com',
      body: 'The list filtered on caller.email, so add a database index.\n', tags: ['itsm'],
    }, new Date('2026-12-20T12:00:00.000Z'));
    expect(out.published).toBe(false);
    const doc = readFileSync(out.file, 'utf8');
    expect(doc).toBe(out.craft_md);
    const parsed = parseCraftDocument(new Uint8Array(Buffer.from(doc)));
    expect(parsed.metadata).toEqual({ description: 'Speed up the incident list on <instance>.service-now.com', kinds: ['procedure'], name: 'slow-incident-list-fix', tags: ['itsm'] });
    expect(doc.startsWith('---\ndescription: "Speed up')).toBe(true);
    expect(out.next_steps.join(' ')).toMatch(/csp craft create/);
  });

  it('refuses names and kinds the spec does not allow', async () => {
    await expect(proposeCraft(join(dir, 'drafts'), { name: 'Bad Name', description: 'x', body: 'y' })).rejects.toThrow(/lowercase/);
    await expect(proposeCraft(join(dir, 'drafts'), { name: 'ok-name', description: 'x', body: 'y', kinds: ['recipe'] })).rejects.toThrow(/kind/);
  });
});

describe('tools', () => {
  const bare = {} as any;
  it('say how to turn CSP on when it is not configured', async () => {
    delete process.env.NOWAIKIT_CSP_STORES;
    delete process.env.NOWAIKIT_CSP_DRAFTS;
    const out = await executeTool(bare, 'find_crafts', { query: 'x' });
    expect(out.configured).toBe(false);
    expect(out.message).toMatch(/NOWAIKIT_CSP_STORES/);
  });

  it('read through the central gate without write permission', async () => {
    const { id } = publish(storeDir, 'gate-read');
    process.env.NOWAIKIT_CSP_STORES = uri;
    delete process.env.WRITE_ENABLED;
    const out = await executeTool(bare, 'get_craft', { craft_uri: `${uri}#${id}` });
    expect(out.status).toBe('verified');
  });

  it('gate propose_craft behind WRITE_ENABLED', async () => {
    process.env.NOWAIKIT_CSP_DRAFTS = join(dir, 'drafts');
    delete process.env.WRITE_ENABLED;
    await expect(executeTool(bare, 'propose_craft', { name: 'gated-draft', description: 'd', body: 'b' })).rejects.toThrow(/WRITE_ENABLED|not enabled|read-only/i);
    process.env.WRITE_ENABLED = 'true';
    const out = await executeTool(bare, 'propose_craft', { name: 'gated-draft', description: 'd', body: 'b' });
    expect(out.status).toBe('draft_written');
  });

  it('keep lean mode unchanged: CSP tools are reached through search_tools', () => {
    process.env.MCP_TOOL_DISCOVERY = 'lean';
    const lean = getTools().map((t: any) => t.name);
    expect(lean).not.toContain('find_crafts');
    delete process.env.MCP_TOOL_DISCOVERY;
    const full = getTools().map((t: any) => t.name);
    expect(full).toEqual(expect.arrayContaining(['find_crafts', 'get_craft', 'propose_craft']));
  });

  it('report errors with the spec rule they come from', async () => {
    process.env.NOWAIKIT_CSP_STORES = uri;
    await expect(executeTool(bare, 'get_craft', { craft_uri: 'not-a-uri' })).rejects.toThrow(/CSP: .*spec: data-model.md#craft-uri/);
  });
});
