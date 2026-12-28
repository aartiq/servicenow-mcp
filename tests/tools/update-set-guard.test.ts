/**
 * Opt-in update set guard (NOWAIKIT_UPDATE_SET_GUARD): configuration writes never land in a Default
 * update set unnoticed. Runs real tools against a small in-memory instance.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { instanceManager } from '../../src/servicenow/instances.js';
import { executeTool } from '../../src/tools/index.js';
import { resetUpdateSetGuard } from '../../src/utils/update-set-guard.js';

const id = (c: string) => c.repeat(32);
const [DEFAULT, NAMED, OTHER, RENAMED, APP, APP_SET] = [id('d'), id('a'), id('b'), id('e'), id('1'), id('2')];
const ENV = ['WRITE_ENABLED', 'NOWAIKIT_UPDATE_SET_GUARD', 'NOWAIKIT_CONFIRM_WRITES', 'NOWAIKIT_PROTECTED_TABLES', 'SN_INSTANCES_CONFIG', 'NOWAIKIT_SKIP_MANDATORY_CHECK'];
const saved: Record<string, string | undefined> = {};
let dir: string;

type Row = Record<string, string>;
/** Per user name (basic auth), as on a real instance. */
let prefs: Record<string, Record<string, string>>;
let sets: Record<string, Row>;
let dictionaryReadable: boolean;
let setsReadable: boolean;
let sent: Array<{ user: string; method: string; path: string; body: any }>;
const ATTRS: Record<string, string> = { sys_script_include: 'update_synch=true', incident: '', task: '', sys_metadata: '', x_child: '', x_parent: 'update_synch=true', wf_element_activity: 'update_synch=false,update_synch_custom=true', sysauto_script: 'update_synch=false' };
const PARENT: Record<string, string> = { incident: 'task', x_child: 'x_parent', sysauto_script: 'sys_metadata' };

const reply = (result: unknown, status = 200) => new Response(JSON.stringify(status < 400 ? { result } : { error: { message: 'User Not Authorized' } }), { status, headers: { 'content-type': 'application/json' } });

function answer(user: string, method: string, url: URL, body: any): Response {
  const q = url.searchParams.get('sysparm_query') ?? '';
  const [, table = '', sysId] = /\/table\/([^/]+)(?:\/([^/]+))?/.exec(url.pathname) ?? [];
  const mine = (prefs[user] ??= {});
  if (method === 'GET') {
    if (table === 'sys_dictionary') {
      const name = /name=([^^]+)/.exec(q)?.[1] ?? '';
      return dictionaryReadable && name in ATTRS ? reply([{ attributes: ATTRS[name] }]) : reply([]);
    }
    if (table === 'sys_db_object') return reply([{ 'super_class.name': PARENT[/name=([^^]+)/.exec(q)?.[1] ?? ''] ?? '' }]);
    if (table === 'sys_user_preference') {
      const names = /name(?:IN|=)([^^]+)/.exec(q)?.[1]?.split(',') ?? [];
      return reply(names.filter((n) => n in mine).map((n) => ({ sys_id: Buffer.from(n).toString('hex').padEnd(32, '0').slice(0, 32), name: n, value: mine[n], user: { value: `uid-${user}` } })));
    }
    if (table === 'sys_update_set') {
      if (!setsReadable) return reply(null, 403);
      const set = sets[sysId ?? /sys_id=([^^]+)/.exec(q)?.[1] ?? ''];
      return sysId ? reply(set ?? {}) : reply(set ? [set] : []);
    }
    return reply([]);
  }
  if (table === 'sys_user_preference') {
    const name = body.name ?? Object.keys(mine).find((n) => Buffer.from(n).toString('hex').padEnd(32, '0').slice(0, 32) === sysId);
    mine[name] = body.value;
    return reply({ sys_id: id('9'), value: body.value });
  }
  if (table === 'sys_update_set') {
    const setId = sysId ?? NAMED;
    sets[setId] = { ...(sets[setId] ?? { sys_id: setId, state: 'in progress', is_default: 'false', application: 'global' }), ...body };
    return reply(sets[setId]);
  }
  return reply({ sys_id: id('c'), ...body });
}

beforeAll(() => {
  for (const k of ENV) saved[k] = process.env[k];
  dir = mkdtempSync(join(tmpdir(), 'nwk-usguard-'));
  const file = join(dir, 'instances.json');
  const inst = (username: string) => ({ instance_url: 'https://dev-usguard.service-now.com', username, password: 'p', environment: 'development', write_enabled: true, scripting_enabled: true });
  writeFileSync(file, JSON.stringify({ default_instance: 'ann', instances: { ann: inst('ann'), bob: inst('bob') } }));
  process.env.SN_INSTANCES_CONFIG = file;
  process.env.NOWAIKIT_SKIP_MANDATORY_CHECK = 'true';
  instanceManager.reload();
});

beforeEach(() => {
  process.env.NOWAIKIT_UPDATE_SET_GUARD = 'on';
  delete process.env.NOWAIKIT_CONFIRM_WRITES;
  delete process.env.NOWAIKIT_PROTECTED_TABLES;
  resetUpdateSetGuard();
  dictionaryReadable = setsReadable = true;
  sent = [];
  const set = (sys_id: string, name: string, extra: Row = {}): Row => ({ sys_id, name, state: 'in progress', is_default: 'false', application: 'global', ...extra });
  sets = {
    [DEFAULT]: set(DEFAULT, 'Default', { is_default: 'true' }), [OTHER]: set(OTHER, 'Other work'),
    [RENAMED]: set(RENAMED, 'Team bucket', { is_default: 'true' }), [APP_SET]: set(APP_SET, 'App work', { application: APP, 'application.scope': 'x_acme_app' }),
  };
  prefs = { ann: { sys_update_set: DEFAULT, 'apps.current_app': 'global' }, bob: { sys_update_set: DEFAULT, 'apps.current_app': 'global' } };
  (globalThis as any).fetch = vi.fn(async (input: any, init: any = {}) => {
    const url = new URL(String(input));
    const method = String(init.method || 'GET').toUpperCase();
    const user = Buffer.from(String(new Headers(init.headers).get('authorization')).replace('Basic ', ''), 'base64').toString().split(':')[0]!;
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    sent.push({ user, method, path: url.pathname, body });
    return answer(user, method, url, body);
  });
});

afterAll(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  instanceManager.reload();
  resetUpdateSetGuard();
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const run = (tool: string, args: Record<string, unknown>, who = 'ann'): Promise<any> => executeTool(instanceManager.getClient(who), tool, args);
const fails = (tool: string, args: Record<string, unknown>, who = 'ann'): Promise<any> => run(tool, args, who).then(() => { throw new Error('expected a refusal'); }, (e) => e);
const writesTo = (part: string) => sent.filter((s) => s.method !== 'GET' && s.path.includes(part));
const include = (extra: Record<string, unknown> = {}) => ({ table: 'sys_script_include', fields: { name: 'Util' }, ...extra });

describe('when it applies', () => {
  it('is off by default: the write goes out without a single extra read', async () => {
    delete process.env.NOWAIKIT_UPDATE_SET_GUARD;
    await run('create_record', include());
    expect(sent.map((s) => s.method)).toEqual(['POST']);
  });

  it('refuses a configuration write in a Default set and names the ways out', async () => {
    const err = await fails('create_record', include());
    expect(err.code).toBe('UPDATE_SET_REQUIRED');
    for (const word of ['ensure_active_update_set', 'switch_update_set', 'create_update_set', 'skip_update_set: true', '"Default"']) expect(err.message).toContain(word);
    expect(writesTo('sys_script_include')).toHaveLength(0);
  });

  it('covers updates, deletes, dedicated tools, bulk and batch', async () => {
    const calls: Array<[string, Record<string, unknown>]> = [
      ['update_record', { table: 'sys_script_include', sys_id: id('c'), fields: { name: 'x' } }],
      ['delete_record', { table: 'sys_script_include', sys_id: id('c'), confirm: true }],
      ['create_script_include', { name: 'Util', script: 'var Util = 1;' }],
      ['bulk_create_records', { table: 'sys_script_include', records: [{ name: 'a' }, { name: 'b' }] }],
      ['batch_request', { operations: [{ id: '1', method: 'POST', url: '/api/now/table/incident', body: {} }, { id: '2', method: 'POST', url: '/api/now/table/sys_script_include', body: { name: 'x' } }] }],
    ];
    for (const [tool, args] of calls) expect((await fails(tool, args)).code, tool).toBe('UPDATE_SET_REQUIRED');
    expect(sent.filter((s) => s.method !== 'GET')).toHaveLength(0);
  });

  it('leaves process data alone, and never reads the update set for it', async () => {
    await run('create_record', { table: 'incident', fields: { short_description: 'x' } });
    expect(writesTo('incident')).toHaveLength(1);
    expect(sent.some((s) => s.path.includes('sys_update_set'))).toBe(false);
  });

  it('reads capture from the instance: parent tables, update_synch=false and custom handlers', async () => {
    expect((await fails('create_record', { table: 'x_child', fields: { name: 'x' } })).code).toBe('UPDATE_SET_REQUIRED');
    expect((await fails('create_record', { table: 'wf_element_activity', fields: { name: 'x' } })).code).toBe('UPDATE_SET_REQUIRED');
    expect((await fails('create_record', { table: 'sys_choice', fields: { label: 'x' } })).code).toBe('UPDATE_SET_REQUIRED');
    await run('create_record', { table: 'sysauto_script', fields: { name: 'x' } });
    expect(writesTo('sysauto_script')).toHaveLength(1);
  });

  it('falls back to the built-in list when the dictionary cannot be read', async () => {
    dictionaryReadable = false;
    expect((await fails('create_record', include())).code).toBe('UPDATE_SET_REQUIRED');
    await run('create_record', { table: 'incident', fields: { short_description: 'x' } });
    expect(writesTo('incident')).toHaveLength(1);
  });

  it('says so when the current set cannot be read, instead of guessing', async () => {
    setsReadable = false;
    const err = await fails('create_record', include());
    expect(err.code).toBe('UPDATE_SET_REQUIRED');
    expect(err.message).toMatch(/could not be read/);
  });
});

describe('getting past it', () => {
  it('lets one call through with skip_update_set, which never reaches ServiceNow', async () => {
    await run('create_record', include({ skip_update_set: true }));
    expect(writesTo('sys_script_include')[0]!.body).toEqual({ name: 'Util' });
    expect((await fails('create_record', include())).code).toBe('UPDATE_SET_REQUIRED');
  });

  it('keeps skip_update_set part of what a confirmation covers', async () => {
    process.env.NOWAIKIT_CONFIRM_WRITES = 'always';
    const token = /confirm_token: "([^"]+)"/.exec((await fails('create_record', include())).message)![1]!;
    expect((await fails('create_record', include({ skip_update_set: true, confirm_token: token }))).code).toBe('CONFIRMATION_REQUIRED');
    expect(writesTo('sys_script_include')).toHaveLength(0);
  });

  it('works in a named set, closed sets are refused', async () => {
    prefs.ann!.sys_update_set = OTHER;
    await run('create_record', include());
    sets[OTHER]!.state = 'complete';
    expect((await fails('create_record', include())).message).toMatch(/"Other work" is complete/);
  });

  it('refuses a renamed default set until the session chooses it', async () => {
    prefs.ann!.sys_update_set = RENAMED;
    expect((await fails('create_record', include())).message).toMatch(/default set of its application/);
    await run('switch_update_set', { sys_id: RENAMED });
    await run('create_record', include());
    expect(writesTo('sys_script_include')).toHaveLength(1);
  });

  it('ensure_active_update_set does not accept a Default set', async () => {
    const r = await run('ensure_active_update_set', { name: 'My work' });
    expect(r.action).not.toBe('existing_found');
    await run('create_record', include());
    expect(writesTo('sys_script_include')).toHaveLength(1);
  });
});

describe('the set chosen in this session', () => {
  it('is made current again when the preference has moved, and the reply says so', async () => {
    await run('switch_update_set', { sys_id: OTHER });
    prefs.ann!.sys_update_set = DEFAULT;
    const r = await run('create_record', include());
    expect(prefs.ann!.sys_update_set).toBe(OTHER);
    expect(r._update_set_note).toMatch(/moved to "Default".*set back to "Other work"/);
  });

  it('is refused, not replaced, once it is closed', async () => {
    await run('switch_update_set', { sys_id: OTHER });
    sets[OTHER]!.state = 'complete';
    prefs.ann!.sys_update_set = DEFAULT;
    const err = await fails('create_record', include());
    expect(err.message).toMatch(/"Other work".*no longer in progress/);
    expect(prefs.ann!.sys_update_set).toBe(DEFAULT);
  });

  it('belongs to one user: another user on the same instance is not affected', async () => {
    await run('switch_update_set', { sys_id: OTHER });
    prefs.ann!.sys_update_set = DEFAULT;
    expect((await fails('create_record', include(), 'bob')).code).toBe('UPDATE_SET_REQUIRED');
    expect(prefs.bob!.sys_update_set).toBe(DEFAULT);
    await run('create_record', include());
    expect(writesTo('sys_script_include').map((w) => w.user)).toEqual(['ann']);
  });

  it('follows the application the user is in', async () => {
    await run('switch_update_set', { sys_id: OTHER });
    prefs.ann!['apps.current_app'] = APP;
    expect((await fails('create_record', include())).message).toMatch(/pass scope/);
    prefs.ann![`updateSetForScope${APP}`] = APP_SET;
    await run('create_record', include());
    expect(prefs.ann!.sys_update_set).toBe(OTHER);
  });
});
