import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  classifyRequest, rankTools, releaseSupported, executeSnMcpServersToolCall, getSnMcpServersToolDefinitions, DOMAIN_SCOPE,
} from '../../src/tools/sn-mcp-servers.js';
import { executeAiGatewayToolCall, getAiGatewayToolDefinitions } from '../../src/tools/ai-gateway.js';
import { getCatalogTool, getTools } from '../../src/tools/index.js';
import { tiersFor } from '../../src/tools/tiers.js';
import { ServiceNowError } from '../../src/utils/errors.js';
import type { ServiceNowClient } from '../../src/servicenow/client.js';

type Q = { table: string; query?: string; fields?: string; limit?: number };

function fake(rows: (p: Q) => any[] | Error, auth = 'Basic abc') {
  const queryRecords = vi.fn(async (p: Q) => {
    const r = rows(p);
    if (r instanceof Error) throw r;
    return { count: r.length, records: r };
  });
  const client = {
    instanceUrl: 'https://acme.service-now.com',
    queryRecords,
    authorizationHeader: vi.fn(async () => auth),
  } as unknown as ServiceNowClient;
  return { client, queryRecords };
}

afterEach(() => vi.unstubAllGlobals());

describe('release check', () => {
  it('accepts Zurich Patch 9, Australia Patch 2 and later families', () => {
    expect(releaseSupported('glide-zurich-07-01-2025__patch9-hotfix1').ok).toBe(true);
    expect(releaseSupported('glide-zurich-07-01-2025__patch8').ok).toBe(false);
    expect(releaseSupported('glide-australia-02-11-2026__patch2').ok).toBe(true);
    expect(releaseSupported('glide-australia-02-11-2026__patch1').ok).toBe(false);
    expect(releaseSupported('glide-australia-02-11-2026__patch5cw51-12-11-2026').ok).toBe(true);
    expect(releaseSupported('glide-brazil-08-01-2026__patch0').ok).toBe(true);
    expect(releaseSupported('glide-yokohama-01-01-2025__patch12').ok).toBe(false);
    expect(releaseSupported('').ok).toBeUndefined();
  });
});

describe('routing', () => {
  it('detects the domain from the request', () => {
    expect(classifyRequest('find incidents similar to INC0010045')[0]?.domain).toBe('itsm');
    expect(classifyRequest('who is on call for the network team')[0]?.domain).toBe('itsm');
    expect(classifyRequest('what depends on the server acme-web-01 in the CMDB')[0]?.domain).toBe('cmdb');
    expect(classifyRequest('show open alerts from event management')[0]?.domain).toBe('itom');
    expect(classifyRequest('list the demands in the portfolio')[0]?.domain).toBe('spm');
    expect(classifyRequest('hello there')).toEqual([]);
  });
  it('ranks tools by name before long descriptions', () => {
    const tools = [
      { name: 'x.itsm_knowledge_graph', label: 'Knowledge Graph', description: 'incidents changes similar records articles knowledge and more' },
      { name: 'x.incident.search_similar', label: 'Search Similar Records', description: 'Find similar incidents' },
      { name: 'x.oncall.on_call_lookup', label: 'On-Call Lookup', description: 'who is on call' },
    ];
    expect(rankTools('find incidents similar to INC1', tools)[0]!.name).toBe('x.incident.search_similar');
  });
  it('only treats sn_<domain>_mcp_server scopes as domain servers', () => {
    expect(DOMAIN_SCOPE.test('sn_itsm_mcp_server')).toBe(true);
    expect(DOMAIN_SCOPE.test('sn_mcp_server')).toBe(false);
    expect(DOMAIN_SCOPE.test('x_acme_mcp_server_tools')).toBe(false);
  });
});

const ITSM_SCOPE = { sys_id: 's1', scope: 'sn_itsm_mcp_server', name: 'ITSM MCP Server', version: '3.3.2' };

function instanceRows(opts: { active: boolean; tools: string }) {
  return (p: Q): any[] => {
    if (p.table === 'sys_scope') return [ITSM_SCOPE, { sys_id: 's2', scope: 'sn_mcp_server', name: 'MCP Server', version: '1.7' }];
    if (p.table === 'sys_properties') return [{ name: 'glide.buildtag.last', value: 'glide-australia-02-11-2026__patch5' }];
    if (p.table === 'sn_mcp_server_registry') return [{ sys_id: 'r1', name: 'sn_itsm_mcp_server.itsm_default', label: 'ITSM MCP Server', status: opts.active ? 'active' : 'draft', tools: opts.tools }];
    if (p.table === 'sn_mcp_tool_definition') {
      if (p.query?.startsWith('sys_idIN')) return [{ name: 'sn_itsm_mcp_server.incident.search_similar', label: 'Search Similar Records', description: 'similar incidents' }];
      return [
        { sys_id: 't1', name: 'sn_itsm_mcp_server.incident.search_similar', label: 'Search Similar Records', description: 'similar incidents' },
        { sys_id: 't2', name: 'sn_itsm_mcp_server.change.query', label: 'Change Query', description: 'query changes' },
      ];
    }
    return [];
  };
}

describe('sn_mcp_domain_servers', () => {
  it('reports a draft server with no tools as not ready, with fixes', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })));
    const { client } = fake(instanceRows({ active: false, tools: '' }));
    const out = await executeSnMcpServersToolCall(client, 'sn_mcp_domain_servers', {});
    expect(out.domains).toHaveLength(1);
    const d = out.domains[0];
    expect(d.domain).toBe('itsm');
    expect(d.ready).toBe(false);
    const failed = d.checks.filter((c: any) => !c.ok).map((c: any) => c.check);
    expect(failed).toEqual(expect.arrayContaining(['Server active', 'Tools attached', 'OAuth (JWT) sign-in']));
    expect(d.checks.find((c: any) => c.check === 'Server active').fix).toMatch(/MCP Server Console/);
    expect(out.not_installed.map((x: any) => x.domain)).toEqual(['cmdb', 'itom', 'spm']);
  });
  it('is ready when active, tools attached and signed in with a JWT', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })));
    const jwt = 'Bearer aaa.bbb.ccc';
    const { client } = fake(instanceRows({ active: true, tools: 't1,t2' }), jwt);
    const out = await executeSnMcpServersToolCall(client, 'sn_mcp_domain_servers', {});
    expect(out.domains[0].ready).toBe(true);
  });
  it('degrades cleanly when the scope table is not readable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404 })));
    const { client } = fake((p) => (p.table === 'sys_scope' ? new ServiceNowError('denied', 'INSUFFICIENT_PRIVILEGES') : []));
    const out = await executeSnMcpServersToolCall(client, 'sn_mcp_domain_servers', {});
    expect(out.domains).toEqual([]);
    expect(out.notes[0]).toMatch(/no read access to sys_scope/);
  });
});

describe('sn_mcp_route_request', () => {
  it('suggests attached tools and the call to make when ready', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })));
    const { client } = fake(instanceRows({ active: true, tools: 't1' }), 'Bearer aaa.bbb.ccc');
    const out = await executeSnMcpServersToolCall(client, 'sn_mcp_route_request', { request: 'find incidents similar to INC1' });
    expect(out.domain).toBe('itsm');
    expect(out.ready).toBe(true);
    expect(out.suggested_tools[0].name).toBe('sn_itsm_mcp_server.incident.search_similar');
    expect(out.next_step).toMatch(/sn_mcp_call_tool/);
  });
  it('falls back to NowAIKit tools when the domain app is missing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })));
    const { client } = fake((p) => (p.table === 'sys_scope' ? [] : []));
    const out = await executeSnMcpServersToolCall(client, 'sn_mcp_route_request', { request: 'what depends on this CI in the cmdb' });
    expect(out.domain).toBe('cmdb');
    expect(out.ready).toBe(false);
    expect(out.use_instead).toContain('cmdb_impact_analysis');
  });
  it('rejects an empty request', async () => {
    const { client } = fake(() => []);
    await expect(executeSnMcpServersToolCall(client, 'sn_mcp_route_request', { request: ' ' })).rejects.toThrow(/request is required/);
  });
});

describe('AI Gateway', () => {
  it('reads settings and inventory, and explains missing steward access', async () => {
    const { client, queryRecords } = fake((p) => {
      if (p.table === 'sys_properties') return [{ name: 'sn_awh_config.awh_enabled', value: 'true' }];
      if (p.table === 'cmdb_ci_function_mcp') return [{ sys_id: 'c1', name: '', mcp_url: 'https://acme.service-now.com/sncapps/mcp-server/mcp/sn_mcp_server_default', operational_status: 'Operational' }];
      return new ServiceNowError('Forbidden', 'INSUFFICIENT_PRIVILEGES');
    });
    const out = await executeAiGatewayToolCall(client, 'ai_gateway_status', {});
    expect(out.installed).toBe(true);
    expect(out.mcp_servers[0].name).toBe('sn_mcp_server_default');
    expect(out.settings.find((s: any) => s.property === 'sn_awh_config.awh_enabled').value).toBe('true');
    expect(out.notes.join(' ')).toMatch(/sn_ai_governance\.ai_steward/);
    expect(queryRecords.mock.calls.every(([p]) => !/^(create|update|delete)/i.test((p as Q).table))).toBe(true);
  });
  it('says AI Gateway is not installed when its tables are missing', async () => {
    const { client } = fake((p) => (p.table === 'sys_properties' ? [] : new ServiceNowError('Invalid table', 'INVALID_REQUEST')));
    const out = await executeAiGatewayToolCall(client, 'ai_gateway_status', {});
    expect(out.installed).toBe(false);
    expect(out.notes.join(' ')).toMatch(/not on this instance/);
  });
  it('totals gateway requests per day and MCP client calls by server and status', async () => {
    const { client } = fake((p) => {
      if (p.table === 'sn_awh_mcp_otel_gaic_log') return [
        { start_time: '2026-12-19 10:00:00', count: '3' }, { start_time: '2026-12-19 11:00:00', count: '2' }, { start_time: '2026-12-20 09:00:00', count: '4' },
      ];
      if (p.table === 'sn_mcp_execution_logs') return [
        { mcp_server: 'jira', method: 'tools/call', execution_status: 'success', error_message: '', sys_created_on: '2026-12-20' },
        { mcp_server: 'jira', method: 'tools/call', execution_status: 'error', error_message: 'timeout', sys_created_on: '2026-12-20' },
      ];
      return [];
    });
    const call = (status: string, count: string) => ({ stats: { count }, groupby_fields: [{ field: 'execution_status', value: status }, { field: 'mcp_server', value: 'x', display_value: 'jira' }] });
    (client as any).runStats = vi.fn(async () => [call('success', '4000'), call('error', '12')]);
    const out = await executeAiGatewayToolCall(client, 'ai_gateway_activity', { days: 500 });
    expect(out.days).toBe(90);
    expect(out.gateway_requests.per_day).toEqual({ '2026-12-19': 5, '2026-12-20': 4 });
    expect(out.gateway_requests.total).toBe(9);
    expect(out.mcp_client_calls.by_server.jira).toEqual({ success: 4000, error: 12 });
    expect(out.mcp_client_calls.total).toBe(4012);
    expect(out.mcp_client_calls.recent_errors[0].error).toBe('timeout');
  });
});

describe('registration', () => {
  it('lists all four tools as read-only, read tier, outside lean mode', () => {
    const names = [...getSnMcpServersToolDefinitions(), ...getAiGatewayToolDefinitions()].map((d) => d.name);
    expect(names).toEqual(['sn_mcp_domain_servers', 'sn_mcp_route_request', 'ai_gateway_status', 'ai_gateway_activity']);
    for (const n of names) {
      expect((getCatalogTool(n)?.annotations as any).readOnlyHint, n).toBe(true);
      expect(tiersFor(n), n).toEqual(['read']);
    }
    const prev = process.env.MCP_TOOL_DISCOVERY;
    process.env.MCP_TOOL_DISCOVERY = 'lean';
    try {
      const lean = getTools().map((t) => t.name);
      for (const n of names) expect(lean).not.toContain(n);
    } finally {
      if (prev === undefined) delete process.env.MCP_TOOL_DISCOVERY; else process.env.MCP_TOOL_DISCOVERY = prev;
    }
  });
});
