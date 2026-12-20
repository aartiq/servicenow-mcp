import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  CURATED_TABLES, clampPaging, defaultColumns, isValidSysId, isValidTable, joinQuery, parseOrder, parsePreset,
  presetQuery, presetsFor, sanitizeBaseQuery, sanitizeFields, sanitizeSearch, searchQuery, WS_MAX_LIMIT, WS_MAX_OFFSET,
} from '../../src/apps/workspace-model.js';
import { getAppsToolDefinitions, getAppOnlyToolDefinitions, executeAppsToolCall } from '../../src/tools/apps.js';
import { getAppResources, readAppResource, WORKSPACE_URI } from '../../src/apps/index.js';
import { WORKSPACE_HTML, RECORD_FORM_HTML } from '../../src/apps/views.js';
import { getAppToolsFor, getTools } from '../../src/tools/index.js';
import type { ServiceNowClient } from '../../src/servicenow/client.js';

const SID = 'b'.repeat(32);

describe('workspace model', () => {
  it('validates table names and sys_ids strictly', () => {
    expect(isValidTable('incident')).toBe(true);
    expect(isValidTable('x_acme_app_table')).toBe(true);
    for (const bad of ['', 'incident^active=true', 'inc ident', 'a.b', '../etc', 'x'.repeat(81), 42]) expect(isValidTable(bad)).toBe(false);
    expect(isValidSysId(SID)).toBe(true);
    for (const bad of ['b'.repeat(31), 'g'.repeat(32), `${SID}^ORsys_id!=x`]) expect(isValidSysId(bad)).toBe(false);
  });

  it('strips encoded-query operators from search text', () => {
    expect(sanitizeSearch('vpn^ORactive=false')).toBe('vpn ORactive=false');
    expect(sanitizeSearch('a\nb\rc')).toBe('a b c');
    expect(sanitizeSearch('x'.repeat(300))).toHaveLength(100);
    expect(sanitizeSearch(undefined)).toBe('');
    // The sanitised term can no longer start a new condition.
    expect(searchQuery(sanitizeSearch('vpn^NQsys_idISNOTEMPTY'), true, 'number')).not.toMatch(/\^NQ/);
  });

  it('keeps the base query on one line and bounded', () => {
    expect(sanitizeBaseQuery('active=true\n^priority=1')).toBe('active=true^priority=1');
    expect(sanitizeBaseQuery('x'.repeat(2000))).toHaveLength(1000);
  });

  it('maps presets to encoded queries', () => {
    expect(presetQuery('all')).toBe('');
    expect(presetQuery('active')).toBe('active=true');
    expect(presetQuery('p1p2')).toBe('active=true^priorityIN1,2');
    expect(presetQuery('unassigned')).toBe('active=true^assigned_toISEMPTY');
    expect(presetQuery('mine')).toBe('active=true^assigned_to=javascript:gs.getUserID()');
    expect(presetQuery('breaching', [SID, 'bad'])).toBe(`sys_idIN${SID}`);
    expect(presetQuery('breaching', [])).toBe('sys_id=-1');
    expect(parsePreset('P1P2')).toBe('p1p2');
    expect(parsePreset('drop table')).toBe('all');
  });

  it('offers task presets only on task tables', () => {
    expect(presetsFor(true, true)).toEqual(['all', 'active', 'p1p2', 'unassigned', 'mine', 'breaching']);
    expect(presetsFor(false, true)).toEqual(['all', 'active']);
    expect(presetsFor(false, false)).toEqual(['all']);
  });

  it('clamps paging', () => {
    expect(clampPaging(undefined, undefined)).toEqual({ limit: 25, offset: 0 });
    expect(clampPaging(5000, -3)).toEqual({ limit: WS_MAX_LIMIT, offset: 0 });
    expect(clampPaging('10', '20')).toEqual({ limit: 10, offset: 20 });
    expect(clampPaging(10, 1e9).offset).toBe(WS_MAX_OFFSET);
  });

  it('accepts only field names for columns and sort', () => {
    expect(sanitizeFields(['number', 'assigned_to.name', 'x^y', 'a b', 'number'])).toEqual(['number', 'assigned_to.name']);
    expect(sanitizeFields('number,state')).toEqual(['number', 'state']);
    expect(parseOrder('-priority')).toBe('-priority');
    expect(parseOrder('priority^ORDERBYsys_id')).toBe('-sys_updated_on');
    expect(parseOrder('')).toBe('-sys_updated_on');
  });

  it('builds searches and columns per table', () => {
    expect(searchQuery('vpn', true, 'number')).toBe('numberLIKEvpn^ORshort_descriptionLIKEvpn');
    expect(searchQuery('laptop', false, 'display_name')).toBe('display_nameLIKElaptop');
    expect(searchQuery(SID, true, 'number')).toBe(`sys_id=${SID}`);
    expect(joinQuery('', 'active=true', '')).toBe('active=true');
    expect(defaultColumns('incident', true, 'number')).toContain('assigned_to');
    expect(defaultColumns('wm_order', true, 'number')).toContain('location');
    expect(defaultColumns('u_custom', false, 'u_name')).toEqual(['u_name', 'sys_updated_on']);
  });

  it('curates the field service and asset tables', () => {
    const names = CURATED_TABLES.map((t) => t.name);
    for (const t of ['incident', 'change_request', 'problem', 'sc_req_item', 'sc_task', 'wm_order', 'wm_task', 'alm_asset', 'cmdb_ci', 'kb_knowledge', 'sys_user']) {
      expect(names).toContain(t);
    }
  });
});

describe('workspace tools and view', () => {
  it('registers open_workspace as a view tool that works with {} and has host and Antigravity entrypoints', () => {
    const t = getAppsToolDefinitions().find((x) => x.name === 'open_workspace')!;
    expect(t.inputSchema.required).toEqual([]);
    const meta = t._meta as any;
    expect(meta.ui.resourceUri).toBe(WORKSPACE_URI);
    expect(meta.ui.entrypoints).toEqual([{ type: 'global' }, { type: 'thread' }]);
    expect(meta['com.google.antigravity/ui'].entrypoints.map((e: any) => e.type)).toEqual(['aux_pane', 'global']);
    // Only the workspace opens outside the chat in Antigravity; the forms stay inline.
    for (const other of getAppsToolDefinitions().filter((x) => x.name !== 'open_workspace')) {
      expect((other._meta as any)['com.google.antigravity/ui']).toBeUndefined();
    }
  });

  it('hides the workspace helpers from the model and marks them read-only', () => {
    const byName = Object.fromEntries(getAppOnlyToolDefinitions().map((t) => [t.name, t]));
    for (const n of ['app_query_records', 'app_list_tables']) {
      expect((byName[n]._meta as any).ui.visibility).toEqual(['app']);
      expect(byName[n].annotations.readOnlyHint).toBe(true);
    }
    expect(byName.app_save_record.annotations.readOnlyHint).toBe(false);
  });

  it('lists the helpers only for MCP Apps clients, and adds nothing to a plain lean listing', () => {
    const saved = process.env.MCP_TOOL_DISCOVERY;
    process.env.MCP_TOOL_DISCOVERY = 'lean';
    try {
      const lean = getTools().map((t) => t.name);
      expect(lean).not.toContain('open_workspace');
      expect(lean).not.toContain('app_query_records');
      const extra = getAppToolsFor(getTools()).map((t) => t.name);
      expect(extra).toEqual(expect.arrayContaining(['open_workspace', 'app_query_records', 'app_list_tables']));
    } finally {
      if (saved === undefined) delete process.env.MCP_TOOL_DISCOVERY; else process.env.MCP_TOOL_DISCOVERY = saved;
    }
  });

  it('serves the workspace view, self-contained, reusing the record form renderer', () => {
    expect(getAppResources().map((r) => r.uri)).toContain(WORKSPACE_URI);
    expect(readAppResource(WORKSPACE_URI)!.contents[0].text).toBe(WORKSPACE_HTML);
    expect(WORKSPACE_HTML).not.toMatch(/<script[^>]+src=|<link[^>]+href=|\beval\(|new Function\(/);
    const scripts = [...WORKSPACE_HTML.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    expect(scripts).toHaveLength(3);
    for (const code of scripts) expect(() => new Function(code)).not.toThrow();
    expect(WORKSPACE_HTML).toContain('NK.renderRecord = function');
    expect(RECORD_FORM_HTML).toContain('NK.renderRecord = function');
    expect(WORKSPACE_HTML).toContain("NK.callTool('open_record_form'");
    expect(WORKSPACE_HTML).toContain('NK.saveViewState({ table: d.table');
  });
});

describe('workspace execution', () => {
  const queryRecords = vi.fn();
  const updateRecord = vi.fn();
  const createRecord = vi.fn();
  const client = { queryRecords, updateRecord, createRecord, instanceUrl: 'https://demo.service-now.com', instanceName: 'mock' } as unknown as ServiceNowClient;
  const savedWrite = process.env.WRITE_ENABLED;

  beforeEach(() => {
    queryRecords.mockReset().mockImplementation(async (p: any) => {
      if (p.table === 'sys_db_object' && p.query.startsWith('name=')) {
        const name = p.query.slice(5);
        const parent = name === 'incident' || name === 'wm_order' ? 'task' : '';
        return { count: 1, records: [{ name, label: name === 'incident' ? 'Incident' : name, 'super_class.name': parent }] };
      }
      if (p.table === 'sys_db_object') return { count: 1, records: [{ name: 'wm_order', label: 'Work Order' }, { name: 'bad name', label: 'x' }] };
      if (p.table === 'sys_dictionary' && /display=true/.test(p.query)) return { count: 1, records: [{ name: 'task', element: 'number' }] };
      if (p.table === 'sys_dictionary') return { count: 1, records: [{ name: 'task', element: 'priority', column_label: 'Priority' }] };
      if (p.table === 'task_sla') return { count: 2, records: [{ task: SID }, { task: SID }] };
      const rows = Array.from({ length: Math.min(p.limit, 3) }, (_, i) => ({
        sys_id: { value: String(i).repeat(32), display_value: String(i).repeat(32) },
        number: { value: `INC00${i}`, display_value: `INC00${i}` },
        priority: { value: '1', display_value: '1 - Critical' },
      }));
      return { count: rows.length, records: rows };
    });
  });
  afterEach(() => { if (savedWrite === undefined) delete process.env.WRITE_ENABLED; else process.env.WRITE_ENABLED = savedWrite; });

  const listCall = () => queryRecords.mock.calls.map((c) => c[0]).find((p) => p.table === 'incident')!;

  it('defaults to active incidents, newest first, with display values', async () => {
    const r = await executeAppsToolCall(client, 'open_workspace', {});
    expect(r.table).toBe('incident');
    expect(r.preset).toBe('active');
    expect(r.presets.map((p: any) => p.id)).toContain('breaching');
    expect(r.tables.length).toBe(CURATED_TABLES.length);
    expect(r.columns.find((c: any) => c.name === 'priority').label).toBe('Priority');
    expect(r.rows[0].cells.priority).toBe('1 - Critical');
    expect(r.summary).toMatch(/Incident record/);
    const p = listCall();
    expect(p.query).toBe('active=true');
    expect(p.orderBy).toBe('-sys_updated_on');
    expect(p.displayValue).toBe('all');
  });

  it('combines query, preset and sanitised search, and pages with limit + 1', async () => {
    const r = await executeAppsToolCall(client, 'app_query_records', {
      table: 'incident', preset: 'p1p2', query: 'assignment_group.name=Service Desk', search: 'vpn^NQactive=false', limit: 2, offset: 4,
    });
    const p = listCall();
    expect(p.query).toBe('assignment_group.name=Service Desk^active=true^priorityIN1,2^numberLIKEvpn NQactive=false^ORshort_descriptionLIKEvpn NQactive=false');
    expect(p.limit).toBe(3);
    expect(p.offset).toBe(4);
    expect(r.rows).toHaveLength(2);
    expect(r.more).toBe(true);
  });

  it('turns breaching soon into a task_sla lookup', async () => {
    await executeAppsToolCall(client, 'app_query_records', { table: 'wm_order', preset: 'breaching' });
    const sla = queryRecords.mock.calls.map((c) => c[0]).find((p) => p.table === 'task_sla')!;
    expect(sla.query).toContain('percentage>=75');
    expect(sla.query).toContain('task.sys_class_name=wm_order');
    const list = queryRecords.mock.calls.map((c) => c[0]).find((p) => p.table === 'wm_order')!;
    expect(list.query).toBe(`sys_idIN${SID}`);
  });

  it('rejects bad table names and ORDERBY smuggled into the query', async () => {
    await expect(executeAppsToolCall(client, 'app_query_records', { table: 'incident^active=true' })).rejects.toThrow(/table/);
    await expect(executeAppsToolCall(client, 'app_query_records', { table: 'incident', query: 'active=true^ORDERBYnumber' })).rejects.toThrow(/order/);
  });

  it('searches all tables by name or label and drops invalid names', async () => {
    const curated = await executeAppsToolCall(client, 'app_list_tables', {});
    expect(curated.tables).toHaveLength(CURATED_TABLES.length);
    const found = await executeAppsToolCall(client, 'app_list_tables', { term: 'work^order' });
    expect(found.tables).toEqual([{ name: 'wm_order', label: 'Work Order' }]);
    const p = queryRecords.mock.calls.map((c) => c[0]).filter((x) => x.table === 'sys_db_object').pop()!;
    expect(p.query).toBe('nameLIKEwork order^ORlabelLIKEwork order');
  });

  it('never writes while listing, and record edits still need WRITE_ENABLED', async () => {
    await executeAppsToolCall(client, 'app_query_records', { table: 'incident' });
    expect(updateRecord).not.toHaveBeenCalled();
    expect(createRecord).not.toHaveBeenCalled();
    process.env.WRITE_ENABLED = 'false';
    await expect(executeAppsToolCall(client, 'app_save_record', { table: 'incident', sys_id: SID, values: { short_description: 'x' } })).rejects.toThrow();
    expect(updateRecord).not.toHaveBeenCalled();
  });
});

describe('nowaikit/apps public entry', () => {
  it('exposes the stable surface and only runs app tools, through the gate', async () => {
    const pub = await import('../../src/apps/public.js');
    for (const k of ['getAppResources', 'readAppResource', 'executeAppsToolCall', 'isWriteEnabled', 'instanceManager', 'clientSupportsApps', 'BRIDGE_JS']) {
      expect(pub).toHaveProperty(k);
    }
    expect(pub.appToolNames()).toEqual(expect.arrayContaining(['open_workspace', 'app_query_records', 'app_save_record']));
    const fake = {} as ServiceNowClient;
    await expect(pub.executeAppsToolCall(fake, 'delete_record', { table: 'incident', sys_id: SID })).rejects.toThrow(/not a NowAIKit app tool/);
  });
});
