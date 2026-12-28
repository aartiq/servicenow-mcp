import { afterEach, describe, expect, it, vi } from 'vitest';
import { ServiceNowClient } from '../../src/servicenow/client.js';
import { missingTable, productForTable } from '../../src/servicenow/products.js';
import { executeTool } from '../../src/tools/index.js';
import { isSecretProperty, withoutSecrets } from '../../src/utils/secrets.js';

const HASH = 'stored-hash-value';
const client = () => new ServiceNowClient({ instanceUrl: 'https://example.service-now.com', authMethod: 'basic', basic: { username: 'u', password: 'p' }, maxRetries: 0 } as never);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
/** ServiceNow without the given tables: it answers exactly this when a product is not installed. */
const instance = (missing: RegExp, rows: unknown[] = []) =>
  vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
    const table = /\/(?:table|stats)\/(\w+)/.exec(String(url))?.[1] ?? '';
    return missing.test(table) ? json({ error: { message: `Invalid table ${table}`, detail: null }, status: 'failure' }, 400) : json({ result: rows });
  }));
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const ID = 'a'.repeat(32);
describe('a product that is not installed is named', () => {
  it.each([
    ['get_vulnerability', { number_or_sysid: ID }, /^sn_vul/, 'Vulnerability Response'],
    ['list_security_incidents', {}, /^sn_si/, 'Security Incident Response'],
    ['list_hr_cases', {}, /^sn_hr/, 'HR Service Delivery'],
    ['check_hr_eligibility', { user: 'a', hr_service: 'b' }, /^sn_hr/, 'HR Service Delivery'],
    ['list_csm_cases', {}, /^sn_customerservice/, 'Customer Service Management'],
    ['list_grc_risks', {}, /^sn_risk/, 'GRC: Risk Management'],
    ['list_projects', {}, /^pm_/, 'Project Portfolio Management'],
    ['list_stories', {}, /^rm_/, 'Agile Development'],
    ['list_software_licenses', {}, /^alm_license/, 'Software Asset Management'],
    ['list_active_events', {}, /^em_/, 'Event Management'],
    ['get_on_call_now', { group: 'x' }, /^cmn_rota/, 'On-Call Scheduling'],
    ['query_records', { table: 'sn_vul_app_vulnerable_item' }, /^sn_vul/, 'Vulnerability Response'],
  ])('%s', async (tool, args, missing, product) => {
    instance(missing as RegExp, [{ sys_id: ID }]);
    const error = await executeTool(client(), tool, args).then(() => undefined, (e: Error & { code?: string }) => e);
    expect(error?.message).toContain(product);
    expect(error?.message).toContain("isn't active on this instance");
    expect(error?.message).not.toMatch(/invalid table/i);
    expect(error?.code).toBe('PLUGIN_NOT_ACTIVE');
  });

  it('nothing is created when the product is missing', async () => {
    vi.stubEnv('WRITE_ENABLED', 'true');
    instance(/^sn_si/);
    await expect(executeTool(client(), 'create_security_incident', { short_description: 'x', category: 'y' })).rejects.toThrow('Security Incident Response');
  });

  it('a table nobody knows is reported as a name to check, not as a product', async () => {
    instance(/^no_such/);
    await expect(executeTool(client(), 'query_records', { table: 'no_such_table' })).rejects.toThrow('The table "no_such_table" does not exist on this instance');
  });

  it('knows owners by table and by prefix, and leaves other errors alone', () => {
    expect(productForTable('sn_mcp_server')?.name).toBe('Model Context Protocol Client');
    expect(productForTable('sn_mcp_server_registry')?.name).toBe('Model Context Protocol Server');
    expect(productForTable('incident')).toBeUndefined();
    expect(missingTable(new Error('Invalid table name: "x y"'))).toBeUndefined();
    expect(missingTable(new Error('User Not Authorized'))).toBeUndefined();
  });
});

describe('stored secrets are taken out of every answer', () => {
  const user = { sys_id: ID, user_name: 'a', user_password: HASH, email: 'a@example.com' };
  it.each([
    ['get_user', { user_identifier: 'a' }],
    ['query_records', { table: 'sys_user' }],
    ['get_record', { table: 'sys_user', sys_id: ID }],
  ])('%s', async (tool, args) => {
    vi.stubGlobal('fetch', vi.fn(async (url: unknown) => json({ result: new RegExp(`sys_user/${ID}`).test(String(url)) ? { ...user } : [{ ...user }] })));
    const out = JSON.stringify(await executeTool(client(), tool, args));
    expect(out).toContain('a@example.com');
    expect(out).not.toContain(HASH);
    expect(out).not.toContain('user_password');
  });

  it('covers display values, references and grouped counts, and keeps column definitions', () => {
    expect(withoutSecrets({ result: [{ user_password: { value: HASH, display_value: HASH }, 'caller_id.user_password': HASH, name: 'n' }] })).toEqual({ result: [{ name: 'n' }] });
    expect(JSON.stringify(withoutSecrets({ result: [{ groupby_fields: [{ field: 'user_password', value: HASH }], stats: { count: '1' } }] }))).not.toContain(HASH);
    expect(withoutSecrets({ result: { columns: { user_password: { label: 'Password', type: 'password' } } } }).result.columns.user_password.label).toBe('Password');
  });

  it('leaves the value out of a secret property and never exports it as empty', async () => {
    expect(isSecretProperty('x.api_key')).toBe(true);
    expect(isSecretProperty('x.anything', 'password2')).toBe(true);
    expect(isSecretProperty('glide.enable.password_policy')).toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => json({ result: [{ name: 'x.api_key', value: HASH, type: 'string' }, { name: 'x.colour', value: 'blue', type: 'string' }] })));
    const out = await executeTool(client(), 'export_properties', {});
    expect(out.properties).toEqual({ 'x.colour': 'blue' });
    expect(out.secrets_left_out).toEqual(['x.api_key']);
  });
});
