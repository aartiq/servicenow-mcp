import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { destructiveConfirmation, executeTool, getCallableTools } from '../../src/tools/index.js';
import { DRY_RUN_TOOLS } from '../../src/tools/tiers.js';
import { runWithDelegatedAuth } from '../../src/utils/request-context.js';
import { assertTableWrite } from '../../src/utils/write-gate.js';
import { blockedReason } from '../../src/utils/local-files.js';

const KEYS = ['DELEGATED_AUTH', 'WRITE_ENABLED', 'SCRIPTING_ENABLED', 'FLUENT_ENABLED', 'NOW_ASSIST_ENABLED'];
const saved: Record<string, string | undefined> = {};
beforeEach(() => { for (const k of KEYS) saved[k] = process.env[k]; process.env.WRITE_ENABLED = 'true'; });
afterEach(() => { for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });
const client = () => ({ updateRecord: vi.fn(), deleteRecord: vi.fn(), queryRecords: vi.fn(async () => ({ count: 0, records: [] })) }) as any;

describe('dry_run', () => {
  it('the list matches the tools that declare it', () => {
    const declared = getCallableTools().filter((t: any) => t.inputSchema?.properties?.dry_run).map((t) => t.name).sort();
    expect([...DRY_RUN_TOOLS].sort()).toEqual(declared);
  });
  it('is refused on a write that has no dry-run mode', async () => {
    const c = client();
    await expect(executeTool(c, 'close_incident', { sys_id: 'a'.repeat(32), dry_run: true })).rejects.toThrow(/no dry-run mode/);
    await expect(executeTool(c, 'run_tool', { name: 'delete_attachment', arguments: { sys_id: 'a'.repeat(32), dry_run: true } })).rejects.toThrow(/no dry-run mode/);
    expect(c.updateRecord).not.toHaveBeenCalled();
    expect(destructiveConfirmation('delete_attachment', { dry_run: true }, 'x')).toMatch(/Confirm/);
    expect(destructiveConfirmation('delete_record', { table: 'incident', dry_run: true }, 'x')).toBeNull();
  });
});

describe('playbook confirmation', () => {
  const pb = (tool_name: string) => ({ dry_run: false, playbook: { steps: [{ tool_name, args_template: { table: 'incident' } }] } });
  it('asks when a step is destructive', () => {
    expect(destructiveConfirmation('execute_playbook', pb('delete_record'), 'x')).toMatch(/1 of its 1 step/);
    expect(destructiveConfirmation('run_tool', { name: 'execute_playbook', arguments: pb('delete_record') }, 'x')).toMatch(/Confirm execute_playbook/);
    expect(destructiveConfirmation('execute_playbook', pb('query_records'), 'x')).toBeNull();
    expect(destructiveConfirmation('execute_playbook', { ...pb('delete_record'), dry_run: true }, 'x')).toBeNull();
  });
});

describe('delegated requests', () => {
  it('strict mode applies to every way in', async () => {
    process.env.DELEGATED_AUTH = 'strict';
    await expect(executeTool(client(), 'query_records', { table: 'incident' })).rejects.toThrow(/Delegation required/);
    await runWithDelegatedAuth({ bearerToken: 't' }, async () => {
      await expect(executeTool(client(), 'run_tool', { name: 'compare_instances', arguments: {} })).rejects.toThrow(/unavailable/);
      await expect(executeTool(client(), 'list_instances', {})).rejects.toThrow(/unavailable/);
    });
  });
  it('compare_instances and the local SDK are never run for a hosted caller', async () => {
    process.env.FLUENT_ENABLED = 'true';
    await runWithDelegatedAuth({ bearerToken: 't', flags: { write: true } }, async () => {
      await expect(executeTool(client(), 'compare_instances', { instance_a: 'a', instance_b: 'b' })).rejects.toThrow(/unavailable/);
      for (const t of ['fluent_explain', 'fluent_sdk_query']) {
        await expect(executeTool(client(), t, { topic: 'x', table: 'incident' })).rejects.toThrow(/hosted/);
      }
    });
  });
  it('a tool package limits the request', async () => {
    await runWithDelegatedAuth({ bearerToken: 't', toolPackage: 'service_desk' }, async () => {
      await expect(executeTool(client(), 'run_tool', { name: 'create_business_rule', arguments: {} })).rejects.toThrow(/service_desk/);
      await expect(executeTool(client(), 'query_records', { table: 'incident' })).resolves.toBeTruthy();
    });
  });
});

describe('values that run as code', () => {
  it('need the scripting tier', () => {
    delete process.env.SCRIPTING_ENABLED;
    expect(() => assertTableWrite('sys_dictionary', { calculation: 'x' })).toThrow(/scripting/i);
    expect(() => assertTableWrite('sys_dictionary', { default_value: 'javascript:gs.now()' })).toThrow(/scripting/i);
    expect(() => assertTableWrite('sysevent_email_action', { message_html: '<mail_script>x</mail_script>' })).toThrow(/scripting/i);
    expect(() => assertTableWrite('sys_security_acl_role', {})).toThrow(/scripting/i);
    expect(() => assertTableWrite('sys_dictionary', { default_value: 'new', element: 'u_x' })).not.toThrow();
    expect(() => assertTableWrite('incident', { description: 'see <mail_script>' })).not.toThrow();
  });
});

describe('package names and files', () => {
  it('fluent_init takes only a plain package name', async () => {
    process.env.FLUENT_ENABLED = 'true';
    await expect(executeTool(client(), 'fluent_init', { name: 'a', package_name: 'a","dependencies":{"b":"1"},"x":"' })).rejects.toThrow(/plain npm package name/);
  });
  it('client configs are never uploaded', () => {
    for (const p of ['/w/app/.mcp.json', '/Users/x/.copilot/mcp-config.json', '/Users/x/.gemini/settings.json', '/Users/x/y/cline_mcp_settings.json', '/Users/x/.continue/config.yaml']) {
      expect(blockedReason(p), p).toBeTruthy();
    }
    expect(blockedReason('/w/app/settings.json')).toBeNull();
  });
});
