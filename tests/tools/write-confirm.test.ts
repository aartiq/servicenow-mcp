/**
 * Opt-in write confirmation in the central gate (NOWAIKIT_CONFIRM_WRITES, NOWAIKIT_PROTECTED_TABLES).
 *
 * Off by default: nothing changes until it is configured. When on, a write that needs a confirmation
 * comes back unrun with CONFIRMATION_REQUIRED and a one-time token bound to the exact call.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { instanceManager } from '../../src/servicenow/instances.js';
import { executeTool } from '../../src/tools/index.js';
import { writeConfirmationReason, confirmTokenFor } from '../../src/tools/gate.js';
import { checkConfirmToken, confirmMode, mintConfirmToken, protectedTables, DEFAULT_PROTECTED_TABLES } from '../../src/utils/write-confirm.js';

const SID = 'a'.repeat(32);
const ENV = ['WRITE_ENABLED', 'NOWAIKIT_CONFIRM_WRITES', 'NOWAIKIT_PROTECTED_TABLES', 'SN_INSTANCES_CONFIG', 'NOWAIKIT_SKIP_MANDATORY_CHECK'];
const saved: Record<string, string | undefined> = {};
let dir: string;
let sent: Array<{ method: string; host: string; path: string }> = [];
const writes = () => sent.filter((s) => s.method !== 'GET');

beforeAll(() => {
  for (const k of ENV) saved[k] = process.env[k];
  dir = mkdtempSync(join(tmpdir(), 'nwk-confirm-'));
  const file = join(dir, 'instances.json');
  writeFileSync(file, JSON.stringify({
    default_instance: 'dev',
    instances: {
      dev: { instance_url: 'https://dev-confirm.service-now.com', username: 'u', password: 'p', environment: 'development', write_enabled: true },
      prod: { instance_url: 'https://prod-confirm.service-now.com', username: 'u', password: 'p', environment: 'production', write_enabled: true },
    },
  }));
  process.env.SN_INSTANCES_CONFIG = file;
  process.env.NOWAIKIT_SKIP_MANDATORY_CHECK = 'true';
  instanceManager.reload();
});

beforeEach(() => {
  delete process.env.NOWAIKIT_CONFIRM_WRITES;
  delete process.env.NOWAIKIT_PROTECTED_TABLES;
  sent = [];
  (globalThis as any).fetch = vi.fn(async (input: any, init: any = {}) => {
    const url = new URL(String(input));
    sent.push({ method: String(init.method || 'GET').toUpperCase(), host: url.host, path: url.pathname });
    const rec = { sys_id: SID, number: 'INC0010001' };
    return new Response(JSON.stringify({ result: init.method && init.method !== 'GET' ? rec : [rec] }), { status: 200, headers: { 'content-type': 'application/json' } });
  });
});

afterAll(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  instanceManager.reload();
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const update = (instance: string, extra: Record<string, unknown> = {}) =>
  executeTool(instanceManager.getClient(instance), 'update_record', { table: 'incident', sys_id: SID, fields: { short_description: 'x' }, ...extra });

describe('write confirmation is off by default', () => {
  it('changes nothing until configured, even on production', async () => {
    expect(confirmMode()).toBe('off');
    expect(protectedTables()).toEqual([]);
    await update('prod');
    expect(writes().map((w) => w.host)).toEqual(['prod-confirm.service-now.com']);
    await executeTool(instanceManager.getClient('dev'), 'add_user_to_group', { user_sys_id: SID, group_sys_id: SID });
    expect(writes()).toHaveLength(2);
  });
});

describe('NOWAIKIT_CONFIRM_WRITES=production', () => {
  beforeEach(() => { process.env.NOWAIKIT_CONFIRM_WRITES = 'production'; });

  it('refuses an unconfirmed write to production with a plan and a token, and runs it with the token', async () => {
    const err: any = await update('prod').catch((e) => e);
    expect(err.code).toBe('CONFIRMATION_REQUIRED');
    expect(err.message).toMatch(/production instance/);
    expect(writes()).toHaveLength(0);
    const token = /confirm_token: "([^"]+)"/.exec(err.message)![1]!;

    await update('prod', { confirm_token: token });
    expect(writes()).toHaveLength(1);
    // The token never reaches ServiceNow and works once.
    const again: any = await update('prod', { confirm_token: token }).catch((e) => e);
    expect(again.code).toBe('CONFIRMATION_REQUIRED');
    expect(again.message).toMatch(/already used/);
  });

  it('a token for one call does not confirm a different one', async () => {
    const err: any = await update('prod').catch((e) => e);
    const token = /confirm_token: "([^"]+)"/.exec(err.message)![1]!;
    const other: any = await executeTool(instanceManager.getClient('prod'), 'update_record', { table: 'incident', sys_id: SID, fields: { short_description: 'different' }, confirm_token: token }).catch((e) => e);
    expect(other.code).toBe('CONFIRMATION_REQUIRED');
    expect(other.message).toMatch(/does not match/);
    expect(writes()).toHaveLength(0);
  });

  it('leaves development instances, reads and dry runs alone', async () => {
    await update('dev');
    expect(writes()).toHaveLength(1);
    await executeTool(instanceManager.getClient('prod'), 'query_records', { table: 'incident', limit: 1 });
    expect(writeConfirmationReason(instanceManager.getClient('prod'), 'update_record', { table: 'incident', dry_run: true })).toBeNull();
  });

  it('protects role and group membership tables by default, on any instance, including writes found on the wire', async () => {
    expect(protectedTables()).toEqual(DEFAULT_PROTECTED_TABLES);
    const direct: any = await executeTool(instanceManager.getClient('dev'), 'create_record', { table: 'sys_user_has_role', fields: { user: SID, role: SID } }).catch((e) => e);
    expect(direct.code).toBe('CONFIRMATION_REQUIRED');
    expect(direct.message).toMatch(/protected table "sys_user_has_role"/);
    // add_user_to_group names no table: the wire-level check catches the sys_user_grmember insert.
    const wire: any = await executeTool(instanceManager.getClient('dev'), 'add_user_to_group', { user_sys_id: SID, group_sys_id: SID }).catch((e) => e);
    expect(wire.code).toBe('CONFIRMATION_REQUIRED');
    expect(wire.message).toMatch(/sys_user_grmember/);
    expect(writes()).toHaveLength(0);
    const token = /confirm_token: "([^"]+)"/.exec(wire.message)![1]!;
    await executeTool(instanceManager.getClient('dev'), 'add_user_to_group', { user_sys_id: SID, group_sys_id: SID, confirm_token: token });
    expect(writes().map((w) => w.path)).toEqual(['/api/now/table/sys_user_grmember']);
  });

  it('a token minted after an elicitation yes confirms that exact call', async () => {
    const args = { table: 'incident', sys_id: SID, fields: { short_description: 'x' } };
    const client = instanceManager.getClient('prod');
    expect(writeConfirmationReason(client, 'update_record', args)).toMatch(/production/);
    await executeTool(client, 'update_record', { ...args, confirm_token: confirmTokenFor(client, 'update_record', args) });
    expect(writes()).toHaveLength(1);
  });
});

describe('NOWAIKIT_PROTECTED_TABLES on its own', () => {
  it('protects only the listed tables, and "none" turns the list off', async () => {
    process.env.NOWAIKIT_PROTECTED_TABLES = 'sys_properties';
    expect(await executeTool(instanceManager.getClient('prod'), 'create_record', { table: 'sys_properties', fields: { name: 'x' } }).catch((e) => e.code)).toBe('CONFIRMATION_REQUIRED');
    await update('prod');
    expect(writes()).toHaveLength(1);
    process.env.NOWAIKIT_CONFIRM_WRITES = 'always';
    process.env.NOWAIKIT_PROTECTED_TABLES = 'none';
    expect(protectedTables()).toEqual([]);
  });
});

describe('tokens', () => {
  it('expire after 10 minutes and reject tampering', () => {
    const args = { a: 1, b: { c: [1, 2] } };
    const now = Date.now();
    const t = mintConfirmToken('update_record', 'prod', args, now);
    expect(checkConfirmToken('update_record', 'prod', { b: { c: [1, 2] }, a: 1, confirm_token: t }, now)).toBe('ok');
    const t2 = mintConfirmToken('update_record', 'prod', args, now);
    expect(checkConfirmToken('update_record', 'prod', { ...args, confirm_token: t2 }, now + 11 * 60_000)).toBe('expired');
    expect(checkConfirmToken('update_record', 'dev', { ...args, confirm_token: mintConfirmToken('update_record', 'prod', args, now) }, now)).toBe('invalid');
    expect(checkConfirmToken('update_record', 'prod', { ...args, confirm_token: 'nkc1.1.x.y' }, now)).toBe('invalid');
  });
});
