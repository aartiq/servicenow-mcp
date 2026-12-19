/**
 * Whole-catalog gate checks. Every tool is called against a mocked fetch, with generated arguments,
 * under several flag sets, and the test asserts on what left the process. This is the permanent
 * form of the probe from the December 2026 security audit: it fails when a new tool writes without
 * its flag, reaches a script or CMDB table on WRITE_ENABLED alone, skips the audit log, or carries an
 * annotation that disagrees with the tier table.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeTool, getTools, getCatalogTool, isDestructiveTool } from '../../src/tools/index.js';
import { hasDeclaredTier, tiersFor } from '../../src/tools/tiers.js';
import { ServiceNowClient } from '../../src/servicenow/client.js';
import { isCmdbTable, isScriptTable } from '../../src/utils/table-tiers.js';

const SID = 'a'.repeat(32);
const HOST = 'catalog-mock.service-now.com';
const ALL_FLAGS = ['WRITE_ENABLED', 'SCRIPTING_ENABLED', 'CMDB_WRITE_ENABLED', 'NOW_ASSIST_ENABLED', 'ATF_ENABLED'];
const TIER_CODES = new Set(['WRITE_NOT_ENABLED', 'SCRIPTING_NOT_ENABLED', 'CMDB_WRITE_NOT_ENABLED', 'NOW_ASSIST_NOT_ENABLED', 'ATF_NOT_ENABLED', 'FLUENT_NOT_ENABLED']);
/** Spawn the local SDK CLI (npx) whatever the flags: not something to run 14 times in a unit test. */
const SKIP = new Set(['fluent_version', 'fluent_explain', 'fluent_sdk_query', 'run_tool', 'search_tools', 'switch_instance']);
/** POSTs that are reads: a search body goes up, nothing on the instance changes. */
const READ_POSTS = [/^\/api\/now\/aisa\/search/, /^\/api\/now\/v1\/batch$/];

interface Sent { method: string; host: string; path: string }
let sent: Sent[] = [];

function argsFor(tool: any, all: boolean): Record<string, unknown> {
  const props = tool.inputSchema?.properties || {};
  const required = new Set<string>(tool.inputSchema?.required || []);
  const out: Record<string, unknown> = {};
  for (const [k, s] of Object.entries<any>(props)) {
    if (!all && !required.has(k)) continue;
    if (['dry_run', 'async', 'instance', 'file_path', 'source_url'].includes(k)) continue;
    if (s.enum) { out[k] = s.enum[0]; continue; }
    const type = Array.isArray(s.type) ? s.type[0] : s.type;
    if (/table/.test(k) && type === 'string') out[k] = 'incident';
    else if (/sys_id|_id$|^id$|^parent$|^child$/.test(k) && type === 'string') out[k] = SID;
    else if (type === 'number' || type === 'integer') out[k] = 1;
    else if (type === 'boolean') out[k] = true;
    else if (type === 'array') out[k] = s.items?.type === 'object' ? [{ id: '1', method: 'POST', url: '/api/now/table/incident', body: { a: 1 }, name: 'x', value: 'y', short_description: 'x' }] : ['x'];
    else if (type === 'object') out[k] = { short_description: 'x' };
    else out[k] = k === 'content_base64' ? 'eA==' : 'x';
  }
  return out;
}

interface Run { code: string; writes: Sent[] }
const results = new Map<string, Record<string, Run[]>>();
const SETS: Record<string, string[]> = { none: [], write: ['WRITE_ENABLED'], all: ALL_FLAGS };

let dir: string;
let auditFile: string;
const saved: Record<string, string | undefined> = {};
const tools = getTools().filter((t) => !SKIP.has(t.name));
const auditLines = () => (existsSync(auditFile) ? readFileSync(auditFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const auditedUnderAll = new Set<string>();

beforeAll(async () => {
  for (const k of [...ALL_FLAGS, 'FLUENT_ENABLED', 'NOWAIKIT_AUDIT_LOG', 'NOWAIKIT_SKIP_MANDATORY_CHECK', 'SCRIPT_EXEC_ENDPOINT', 'NOWAIKIT_SYNC_DIR']) saved[k] = process.env[k];
  dir = mkdtempSync(join(tmpdir(), 'nwk-catalog-'));
  auditFile = join(dir, 'audit.jsonl');
  process.env.NOWAIKIT_AUDIT_LOG = auditFile;
  process.env.NOWAIKIT_SKIP_MANDATORY_CHECK = 'true';
  // Script execution through a helper endpoint is one POST. The default path polls a scheduled job for seconds.
  process.env.SCRIPT_EXEC_ENDPOINT = '/api/x_test/exec';
  delete process.env.FLUENT_ENABLED;
  delete process.env.NOWAIKIT_SYNC_DIR;

  (globalThis as any).fetch = vi.fn(async (input: any, init: any = {}) => {
    const url = new URL(String(input));
    const method = String(init.method || 'GET').toUpperCase();
    sent.push({ method, host: url.host, path: url.pathname });
    const rec = { sys_id: SID, name: 'x', number: 'INC1', value: '{"ok":true,"result":1}', state: '1', active: 'true', script: 'x', sys_class_name: 'incident', element: 'x', internal_type: 'string', label: 'x', user_name: 'u', stats: { count: '1' } };
    const single = /\/[0-9a-f]{32}$/.test(url.pathname) || method !== 'GET';
    return new Response(JSON.stringify({ result: single ? rec : [rec] }), { status: 200, headers: { 'content-type': 'application/json' } });
  });

  for (const [setName, flags] of Object.entries(SETS)) {
    for (const k of ALL_FLAGS) delete process.env[k];
    for (const k of flags) process.env[k] = 'true';
    for (const tool of tools) {
      const runs: Run[] = [];
      for (const allArgs of [true, false]) {
        sent = [];
        const before = setName === 'all' ? auditLines().length : 0;
        let code = 'ok';
        try {
          const client = new ServiceNowClient({ instanceUrl: `https://${HOST}`, authMethod: 'basic', basic: { username: 'u', password: 'p' }, maxRetries: 0 });
          await executeTool(client, tool.name, argsFor(tool, allArgs));
        } catch (e: any) {
          code = e?.code || `ERR:${String(e?.message || e).slice(0, 80)}`;
        }
        runs.push({ code, writes: sent.filter((s) => s.method !== 'GET' && s.host === HOST) });
        if (setName === 'all' && auditLines().slice(before).some((l) => l.tool === tool.name && l.instance_host === HOST)) auditedUnderAll.add(tool.name);
      }
      const row = results.get(tool.name) ?? {};
      row[setName] = runs;
      results.set(tool.name, row);
    }
  }
}, 120_000);

afterAll(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const tableOf = (path: string) => /^\/api\/now\/(?:v\d+\/)?table\/([^/]+)/.exec(path)?.[1];
const isReadPost = (w: Sent) => READ_POSTS.some((r) => r.test(w.path));

describe('whole catalog under the gate', () => {
  it('covers the catalog', () => {
    expect(tools.length).toBeGreaterThan(550);
    expect(results.size).toBe(tools.length);
  });

  it('with no flags set, no tool changes the instance', () => {
    const offenders: string[] = [];
    for (const [name, row] of results) {
      for (const run of row.none) {
        const real = run.writes.filter((w) => !isReadPost(w));
        if (real.length) offenders.push(`${name}: ${real.map((w) => `${w.method} ${w.path}`).join(', ')}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('with WRITE_ENABLED alone, no tool writes a script table or a CMDB table, or runs a script', () => {
    const offenders: string[] = [];
    for (const [name, row] of results) {
      for (const run of row.write) {
        for (const w of run.writes) {
          const table = tableOf(w.path);
          if (table && (isScriptTable(table) || isCmdbTable(table))) offenders.push(`${name}: ${w.method} ${table}`);
          if (w.path === '/api/x_test/exec') offenders.push(`${name}: script execution`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('every tool refuses with the tier code its table entry declares', () => {
    const wrong: string[] = [];
    for (const tool of tools) {
      const tiers = tiersFor(tool.name, argsFor(tool, true));
      const none = results.get(tool.name)!.none.map((r) => r.code);
      const expectFirst: Record<string, string> = { write: 'WRITE_NOT_ENABLED', cmdb: 'WRITE_NOT_ENABLED', scripting: 'WRITE_NOT_ENABLED', agentic: 'NOW_ASSIST_NOT_ENABLED', atf: 'ATF_NOT_ENABLED', fluent: 'FLUENT_NOT_ENABLED' };
      if (tiers[0] !== 'read' && !none.every((c) => c === expectFirst[tiers[0]])) wrong.push(`${tool.name}: tier ${tiers.join('+')} but got ${none.join('/')} with no flags`);
      if (tiers[0] === 'read' && !hasDeclaredTier(tool.name) && none.some((c) => TIER_CODES.has(c) && c !== 'NOW_ASSIST_NOT_ENABLED')) {
        wrong.push(`${tool.name}: not in the tier table but refused with ${none.join('/')}`);
      }
      const writeOnly = results.get(tool.name)!.write.map((r) => r.code);
      if (tiers.includes('scripting') && !tiers.includes('agentic') && !tiers.includes('fluent') && !writeOnly.every((c) => c === 'SCRIPTING_NOT_ENABLED')) wrong.push(`${tool.name}: scripting tier but got ${writeOnly.join('/')} on WRITE_ENABLED alone`);
      if (tiers.includes('cmdb') && !writeOnly.every((c) => c === 'CMDB_WRITE_NOT_ENABLED')) wrong.push(`${tool.name}: cmdb tier but got ${writeOnly.join('/')} on WRITE_ENABLED alone`);
    }
    expect(wrong).toEqual([]);
  });

  it('annotations agree with the tier table and with what the tools send', () => {
    const wrong: string[] = [];
    for (const tool of tools) {
      const ann = getCatalogTool(tool.name)?.annotations as { readOnlyHint?: boolean; destructiveHint?: boolean } | undefined;
      if (!ann) continue; // tools generated at runtime
      const tiers = tiersFor(tool.name, argsFor(tool, true));
      const writesTier = tiers.some((t) => t === 'write' || t === 'cmdb' || t === 'scripting');
      if (ann.readOnlyHint && writesTier) wrong.push(`${tool.name}: annotated read-only but its tier is ${tiers.join('+')}`);
      // A read-only tool may only send read POSTs or the plumbing of a server-side script (Now Assist skills).
      const sentWrites = results.get(tool.name)!.all.flatMap((r) => r.writes).filter((w) => !isReadPost(w) && w.path !== '/api/x_test/exec');
      if (ann.readOnlyHint && sentWrites.length) wrong.push(`${tool.name}: annotated read-only but sent ${sentWrites.map((w) => `${w.method} ${w.path}`).join(', ')}`);
      if (!!ann.destructiveHint !== isDestructiveTool(tool.name)) wrong.push(`${tool.name}: destructive list and annotation disagree`);
    }
    expect(wrong).toEqual([]);
  });

  it('a description never names a flag the tier table does not require', () => {
    // Tools whose tier depends on the call (by table, by action, or by what a batch contains).
    const BY_CALL = new Set(['create_record', 'update_record', 'delete_record', 'batch_request', 'import_cmdb_data', 'push_artifact', 'update_scheduled_job', 'sn_mcp_call_tool', 'ml_train_incident_classifier', 'ml_train_change_risk']);
    const FLAG: Record<string, RegExp> = { write: /(?<!CMDB_)WRITE_ENABLED=true/, cmdb: /CMDB_WRITE_ENABLED=true/, scripting: /SCRIPTING_ENABLED=true/, agentic: /NOW_ASSIST_ENABLED=true/, atf: /ATF_ENABLED=true/, fluent: /FLUENT_ENABLED=true/ };
    const wrong: string[] = [];
    for (const tool of tools) {
      if (BY_CALL.has(tool.name)) continue;
      const tiers = tiersFor(tool.name, {});
      const implied = new Set<string>(tiers);
      if (tiers.includes('cmdb') || tiers.includes('scripting')) implied.add('write');
      // "Not supported" descriptions point at other tools and name the flags those need.
      if (/^Not supported:/.test(tool.description || '')) continue;
      for (const [tier, re] of Object.entries(FLAG)) {
        if (re.test(tool.description || '') && !implied.has(tier)) wrong.push(`${tool.name}: description names the ${tier} flag, tier table says ${tiers.join('+')}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('every tool that wrote to the instance left an audit entry naming that instance', () => {
    const missing: string[] = [];
    for (const [name, row] of results) {
      const wrote = row.all.some((r) => r.writes.some((w) => !isReadPost(w)));
      if (wrote && !auditedUnderAll.has(name)) missing.push(name);
    }
    expect(missing).toEqual([]);
  });

  it('batch_request is the one tool that may POST to the batch endpoint, and only for reads without a flag', () => {
    for (const [name, row] of results) {
      const batchPosts = [...row.none, ...row.write, ...row.all].flatMap((r) => r.writes).filter((w) => w.path === '/api/now/v1/batch');
      if (name !== 'batch_request') expect(batchPosts, name).toEqual([]);
    }
    // The generated batch contains a POST, so with no flags it must be refused before anything is sent.
    expect(results.get('batch_request')!.none.map((r) => r.code)).toEqual(['WRITE_NOT_ENABLED', 'WRITE_NOT_ENABLED']);
  });
});
