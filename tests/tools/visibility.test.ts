import { describe, it, expect, vi, afterEach } from 'vitest';
import { executeVisibilityToolCall } from '../../src/tools/visibility.js';
import { ServiceNowClient } from '../../src/servicenow/client.js';
import { getTools } from '../../src/tools/index.js';

/** One table as the instance shows it: rows in the list, X-Total-Count, and the Stats API answer. */
interface T { status?: number; rows?: number; total?: number; stats?: number; statsStatus?: number; error?: string }
type Query = 'ignored' | 'empty' | 'rejected';

function instance(tables: Record<string, T>, opts: { unknownField?: Query; dates?: Query | 'works'; roles?: any[] } = {}) {
  const urls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: any, init: any = {}) => {
    const url = new URL(String(input));
    urls.push(`${init.method || 'GET'} ${url.pathname}`);
    const [, api, table = ''] = /\/api\/now\/(table|stats)\/([^/?]+)/.exec(url.pathname) ?? [];
    const send = (body: unknown, status = 200, total?: number) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...(total === undefined ? {} : { 'x-total-count': String(total) }) } });
    if (table === 'sys_security_acl_role') return send({ result: opts.roles ?? [] });
    if (table === 'sys_db_object') return send({ result: [] });
    const t = tables[table];
    if (!t) return send({ error: { message: `Invalid table ${table}` } }, 400);
    if (api === 'stats') return (t.statsStatus ?? 200) >= 400 ? send({ error: { message: 'No permission' } }, t.statsStatus) : send({ result: { stats: { count: String(t.stats ?? 0) } } });
    if ((t.status ?? 200) >= 400) return send({ error: { message: t.error ?? 'User Not Authorized' } }, t.status);
    const q = url.searchParams.get('sysparm_query') ?? '';
    const rows = (n: number) => send({ result: Array.from({ length: Math.min(n, Number(url.searchParams.get('sysparm_limit'))) }, () => ({ sys_id: 'x' })) }, 200, t.total ?? n);
    const behave = (b: Query) => (b === 'ignored' ? rows(t.rows ?? 0) : b === 'empty' ? rows(0) : send({ error: { message: 'Field(s) present in the query do not have permission' } }, 403));
    if (q.includes('nowaikit_no_such_field')) return behave(opts.unknownField ?? 'ignored');
    if (q.includes('javascript:')) return (opts.dates ?? 'works') === 'works' ? rows(q.includes('>') ? 0 : t.rows ?? 0) : behave(opts.dates as Query);
    return rows(t.rows ?? 0);
  }));
  const client = new ServiceNowClient({ instanceUrl: 'https://example.service-now.com', authMethod: 'basic', basic: { username: 'a', password: 'b' }, maxRetries: 0 });
  return { urls, check: (args: Record<string, unknown> = {}): Promise<any> => executeVisibilityToolCall(client, 'check_visibility', args) };
}

afterEach(() => { vi.unstubAllGlobals(); });
const USERS: Record<string, T> = { sys_user: { rows: 5, stats: 5 } };

describe('check_visibility', () => {
  it('is a registered tool and only ever reads', async () => {
    expect(getTools().some((t) => t.name === 'check_visibility')).toBe(true);
    const { urls, check } = instance(USERS);
    await check();
    expect(urls.every((u) => u.startsWith('GET '))).toBe(true);
  });

  it('tells empty, unreadable, partly hidden and missing tables apart', async () => {
    const { check } = instance({
      ...USERS, x_empty: { rows: 0, stats: 0 }, x_silent: { rows: 0, statsStatus: 403 }, x_refused: { status: 403 },
      x_part: { rows: 3, total: 40, stats: 40 }, x_hidden: { rows: 0, total: 12, stats: 12 }, x_broken: { rows: 0, statsStatus: 500 },
    });
    const r = await check({ tables: ['sys_user', 'x_empty', 'x_silent', 'x_refused', 'x_part', 'x_hidden', 'x_broken', 'x_missing'], instance_checks: false });
    expect(Object.fromEntries(r.tables.map((t: any) => [t.table, t.access]))).toEqual({
      sys_user: 'readable', x_empty: 'empty', x_silent: 'not_readable', x_refused: 'not_readable',
      x_part: 'readable_in_part', x_hidden: 'not_readable', x_broken: 'unknown', x_missing: 'not_found',
    });
    const by = (n: string) => r.tables.find((t: any) => t.table === n);
    expect(by('sys_user')).toMatchObject({ http_status: 200, rows: 5 });
    expect(by('x_empty').meaning).toMatch(/cannot be seen from here/);
    expect(by('x_silent')).toMatchObject({ http_status: 200, rows: null });
    expect(r.instance).toBeUndefined();
  });

  it('names the roles from the read rules, without deny rules and base roles', async () => {
    const role = (name: string, type = 'allow') => ({ 'sys_user_role.name': name, 'sys_security_acl.decision_type': type });
    const { check } = instance({ syslog: { status: 403 } }, { roles: [role('snc_internal'), role('ldap_admin'), role('syslog_viewer'), role('blocked', 'deny')] });
    const [t] = (await check({ tables: ['syslog'], instance_checks: false })).tables;
    expect(t.likely_roles).toEqual(['syslog_viewer', 'ldap_admin']);
    expect(t.roles_note).toMatch(/deny rules/);
  });

  it('says when the role is only the usual one, or not known', async () => {
    const { check } = instance({ syslog: { status: 403 }, x_a: { status: 403 } });
    const [a, b] = (await check({ tables: ['syslog', 'x_a'], instance_checks: false })).tables;
    expect(a).toMatchObject({ likely_roles: ['syslog_viewer'], roles_note: expect.stringMatching(/not confirmed/) });
    expect(b.likely_roles).toBeUndefined();
    expect(b.roles_note).toMatch(/could not be determined/);
  });

  it.each([['ignored', 'ignored'], ['empty', 'returns_nothing'], ['rejected', 'rejected']] as const)('measures an unknown field that is %s', async (unknownField, expected) => {
    const r = await instance(USERS, { unknownField }).check({ tables: ['sys_user'] });
    expect(r.instance).toMatchObject({ tested_on: 'sys_user', unknown_field: { behaviour: expected }, javascript_dates: { behaviour: 'works' } });
  });

  it.each([['ignored', 'ignored'], ['empty', 'returns_nothing'], ['rejected', 'rejected']] as const)('measures javascript: dates that are %s', async (dates, expected) => {
    expect((await instance(USERS, { dates }).check({ tables: ['sys_user'] })).instance.javascript_dates.behaviour).toBe(expected);
  });

  it('does not guess about the instance when no table has a readable row', async () => {
    const r = await instance({ sys_user: { rows: 0 } }).check({ tables: ['sys_user'] });
    expect(r.instance.unknown_field).toMatchObject({ behaviour: 'unknown', meaning: expect.stringMatching(/Could not be tested/) });
  });

  it('checks its input', async () => {
    const { check } = instance(USERS);
    await expect(check({ tables: ['bad table'] })).rejects.toThrow();
    await expect(check({ tables: [] })).rejects.toThrow(/at least one/);
    await expect(check({ tables: Array.from({ length: 26 }, (_, i) => `t${i}`) })).rejects.toThrow(/at most 25/);
  });
});
