/**
 * ServiceNow's own domain MCP servers (ITSM, CMDB, ITOM, SPM and any later `sn_<domain>_mcp_server` app).
 *
 * NowAIKit builds on top of these: it finds which domain servers the instance has, checks whether each one
 * can actually be used from an MCP client (app installed, server record active, tools attached, release new
 * enough, OAuth JWT sign-in), and helps route a request to the right server and tool. Calls themselves go
 * through sn_mcp_call_tool in action-fabric.ts, so the same sign-in and error handling apply.
 *
 * Everything here is read-only.
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { qv } from '../utils/query.js';
import { RELEASE_FAMILIES, parseBuildTag, readBuildTag } from '../servicenow/release.js';
import { actionFabricBearer, mcpEndpointName } from './action-fabric.js';
import { laneCount } from '../utils/counts.js';

const READ = { readOnlyHint: true, openWorldHint: true };

/** Scopes of ServiceNow's domain MCP server apps: sn_itsm_mcp_server, sn_cmdb_mcp_server, ... */
export const DOMAIN_SCOPE = /^sn_([a-z0-9]+)_mcp_server$/;

interface DomainInfo { label: string; covers: string; keywords: string[] }

/** What each known domain server is for. Unknown domains found on the instance are still listed. */
export const KNOWN_DOMAINS: Record<string, DomainInfo> = {
  itsm: {
    label: 'ITSM MCP Server',
    covers: 'incidents, change requests, knowledge articles, requested items, approvals and on-call schedules',
    keywords: ['incident', 'incidents', 'change', 'changes', 'ticket', 'tickets', 'knowledge', 'kb', 'article', 'request', 'requests', 'ritm', 'approval', 'approve', 'on-call', 'oncall', 'call', 'roster', 'rota', 'shift', 'escalate', 'outage', 'similar', 'assignment', 'p1', 'p2', 'priority', 'cab', 'risk'],
  },
  cmdb: {
    label: 'CMDB MCP Server',
    covers: 'configuration items, relationships, dependencies and CMDB data quality',
    keywords: ['ci', 'cis', 'cmdb', 'configuration', 'item', 'relationship', 'relationships', 'dependency', 'dependencies', 'depends', 'upstream', 'downstream', 'server', 'servers', 'host', 'application', 'service', 'csdm', 'duplicate', 'stale', 'orphan'],
  },
  itom: {
    label: 'ITOM MCP Server',
    covers: 'alerts, events, discovery and service health',
    keywords: ['alert', 'alerts', 'event', 'events', 'discovery', 'discover', 'aiops', 'metric', 'metrics', 'health', 'monitoring', 'anomaly', 'mid'],
  },
  spm: {
    label: 'SPM MCP Server',
    covers: 'projects, demands, portfolios and agile work',
    keywords: ['project', 'projects', 'demand', 'demands', 'portfolio', 'portfolios', 'epic', 'epics', 'story', 'stories', 'sprint', 'roadmap', 'program', 'resource', 'investment'],
  },
};

/** Lowest builds the MCP Server Console supports: Zurich Patch 9 or Australia Patch 2. Later families are fine. */
export const MIN_RELEASE = { zurich: 9, australia: 2 } as const;

function val(r: any, f: string): string {
  const v = r?.[f];
  if (v && typeof v === 'object') return String(v.value ?? v.display_value ?? '');
  return v === undefined || v === null ? '' : String(v);
}

/** Whether a build tag meets the MCP Server Console minimum. `undefined` when the tag can't be read. */
export function releaseSupported(tag: string): { ok: boolean | undefined; detail: string } {
  const b = parseBuildTag(tag);
  if (!b.family) return { ok: undefined, detail: tag ? `unrecognised build tag "${tag}"` : 'build tag not readable' };
  const order = RELEASE_FAMILIES as readonly string[];
  const idx = order.indexOf(b.family);
  const label = `${b.family_label} Patch ${b.patch ?? 0}${b.patch_letter ?? ''}`;
  if (idx > order.indexOf('australia')) return { ok: true, detail: label };
  if (b.family === 'australia') return { ok: (b.patch ?? 0) >= MIN_RELEASE.australia, detail: label };
  if (b.family === 'zurich') return { ok: (b.patch ?? 0) >= MIN_RELEASE.zurich, detail: label };
  return { ok: false, detail: label };
}

function words(s: string): string[] {
  return s.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/).filter((w) => w.length > 1);
}

/** Score each known domain against a request. Highest first; zero-score domains dropped. */
export function classifyRequest(request: string): Array<{ domain: string; score: number }> {
  const w = new Set(words(request));
  return Object.entries(KNOWN_DOMAINS)
    .map(([domain, d]) => ({ domain, score: d.keywords.filter((k) => w.has(k)).length }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
}

/** Rank a server's tools for a request by word overlap with name, label and description. */
export function rankTools<T extends { name: string; label?: string; description?: string }>(request: string, tools: T[], max = 5): Array<T & { score: number }> {
  const w = new Set(words(request).filter((x) => x.length > 2));
  return tools
    .map((t) => {
      const hit = (h: string) => w.has(h) || [...w].some((q) => q.length > 4 && h.startsWith(q.slice(0, -1)));
      // Name and label say what a tool is for; long descriptions mention many things, so they count less and are capped.
      const head = new Set(words(`${t.name.replace(/[._]/g, ' ')} ${t.label ?? ''}`).filter(hit)).size;
      const body = Math.min(new Set(words(t.description ?? '').filter(hit)).size, 3);
      const score = head * 3 + body;
      return { ...t, score };
    })
    .filter((t) => t.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, max);
}

/** Query that returns empty instead of throwing when the table is missing or access is denied. */
async function soft(client: ServiceNowClient, table: string, query: string, fields: string, limit = 100): Promise<{ rows: any[]; has_more?: boolean; note?: string }> {
  try {
    const r = await client.queryRecords({ table, query, fields, limit });
    return { rows: r.records as any[], has_more: r.has_more };
  } catch (e) {
    const code = (e as ServiceNowError).code;
    if (code === 'INSUFFICIENT_PRIVILEGES') return { rows: [], note: `no read access to ${table}` };
    return { rows: [], note: `${table} not available (${code || 'error'})` };
  }
}

export interface DomainServer {
  domain: string;
  label: string;
  scope: string;
  app_version: string;
  covers?: string;
  servers: Array<{ name: string; label: string; status: string; tools_attached: number; endpoint: string }>;
  tool_definitions: number | string;
  ready: boolean;
  checks: Array<{ check: string; ok: boolean; detail: string; fix?: string }>;
}

/** Find every domain MCP server app on the instance and check whether each one is usable. */
export async function discoverDomainServers(client: ServiceNowClient): Promise<{ instance: string; release: any; auth: any; endpoint: any; domains: DomainServer[]; notes: string[] }> {
  const notes: string[] = [];
  const scopes = await soft(client, 'sys_scope', 'scopeLIKE_mcp_server^active=true', 'sys_id,scope,name,version', 50);
  if (scopes.note) notes.push(scopes.note);
  const domainScopes = scopes.rows.filter((r) => DOMAIN_SCOPE.test(val(r, 'scope')));

  const tag = await readBuildTag(client).catch(() => '');
  const rel = releaseSupported(tag);
  let auth: { ok: boolean; detail: string; fix?: string };
  try {
    await actionFabricBearer(client);
    auth = { ok: true, detail: 'this connection has a JWT access token' };
  } catch (e) {
    const m = (e as Error).message;
    auth = { ok: false, detail: m.split('. Fix:')[0]!, fix: m.split('Fix: ')[1] };
  }
  let endpoint: { ok: boolean; detail: string };
  try {
    const h = await fetch(`${client.instanceUrl}/sncapps/mcp-server/health`, { headers: { Accept: 'application/json' } });
    endpoint = { ok: h.ok, detail: h.ok ? 'healthy' : `HTTP ${h.status}` };
  } catch (e) {
    endpoint = { ok: false, detail: e instanceof Error ? e.message : String(e) };
  }

  const domains: DomainServer[] = [];
  for (const s of domainScopes) {
    const scope = val(s, 'scope');
    const domain = DOMAIN_SCOPE.exec(scope)![1]!;
    const known = KNOWN_DOMAINS[domain];
    const reg = await soft(client, 'sn_mcp_server_registry', `sys_scope.scope=${qv(scope)}`, 'sys_id,name,label,status,tools', 20);
    const defs = await soft(client, 'sn_mcp_tool_definition', `sys_scope.scope=${qv(scope)}^active=true`, 'sys_id', 500);
    const defQuery = `sys_scope.scope=${qv(scope)}^active=true`;
    const defCount = await laneCount(client, 'sn_mcp_tool_definition', defQuery, { ...defs, records: defs.rows }, 500);
    for (const n of [reg.note, defs.note]) if (n && !notes.includes(n)) notes.push(n);
    const servers = reg.rows.map((r) => ({
      name: val(r, 'name'), label: val(r, 'label'), status: val(r, 'status').toLowerCase(),
      tools_attached: val(r, 'tools') ? val(r, 'tools').split(',').filter(Boolean).length : 0,
      endpoint: `${client.instanceUrl}/sncapps/mcp-server/mcp/${mcpEndpointName(val(r, 'name'))}`,
    }));
    const checks: DomainServer['checks'] = [];
    const add = (check: string, ok: boolean, detail: string, fix?: string) => checks.push({ check, ok, detail, ...(fix && !ok ? { fix } : {}) });
    add('App installed', true, `${val(s, 'name')} ${val(s, 'version')}`);
    add('Server record', servers.length > 0, servers.length ? servers.map((x) => `${x.name} (${x.status})`).join(', ') : reg.note ?? 'no server record in MCP Server Console', 'Open MCP Server Console and create the server from this app, or reinstall the app.');
    const active = servers.filter((x) => x.status === 'active');
    add('Server active', active.length > 0, active.length ? `${active.length} active` : 'server is not active', 'Activate it in MCP Server Console, or with sn_mcp_activate_server (needs WRITE_ENABLED and sn_mcp_server.admin).');
    const withTools = active.filter((x) => x.tools_attached > 0);
    add('Tools attached', withTools.length > 0, withTools.length ? withTools.map((x) => `${x.name}: ${x.tools_attached}`).join(', ') : `${defCount} tool definitions ship with the app but none are attached to an active server`, 'Attach the tools in MCP Server Console, or with sn_mcp_activate_server add_tools.');
    if (rel.ok !== undefined) add('Release', rel.ok, rel.detail, 'MCP Server Console needs Zurich Patch 9, Australia Patch 2 or a later family. Upgrade the instance.');
    add('OAuth (JWT) sign-in', auth.ok, auth.detail, auth.fix);
    add('MCP endpoint', endpoint.ok, endpoint.detail, 'Install or activate the MCP Server Console app (sn_mcp_server).');
    domains.push({
      domain, label: known?.label ?? val(s, 'name'), scope, app_version: val(s, 'version'), covers: known?.covers,
      servers, tool_definitions: defCount, ready: checks.every((c) => c.ok), checks,
    });
  }
  return {
    instance: client.instanceUrl,
    release: { build: tag || undefined, supported: rel.ok, detail: rel.detail, minimum: 'Zurich Patch 9 or Australia Patch 2' },
    auth, endpoint, domains, notes,
  };
}

export function getSnMcpServersToolDefinitions() {
  return [
    {
      name: 'sn_mcp_domain_servers',
      description:
        "Find ServiceNow's own domain MCP servers on the instance (ITSM, CMDB, ITOM, SPM and any other sn_<domain>_mcp_server app) " +
        'and check, per domain, whether an AI client can use it: app installed, server record active, tools attached, release at least ' +
        'Zurich Patch 9 or Australia Patch 2, OAuth (JWT) sign-in and MCP endpoint health, with a fix for each failed check. ' +
        'Use sn_mcp_status for the MCP Server Console as a whole and sn_mcp_list_servers for every server record. Read-only.',
      inputSchema: { type: 'object', properties: {}, required: [] },
      annotations: READ,
    },
    {
      name: 'sn_mcp_route_request',
      description:
        "Work out which of ServiceNow's own domain MCP servers should handle a request (for example ITSM for incidents and changes, " +
        'CMDB for configuration items), check it is ready, and suggest the server tools that fit, ready to call with sn_mcp_call_tool. ' +
        'When the domain server is missing or not ready it says why and names the NowAIKit tools that can do the same job. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          request: { type: 'string', description: 'What the user wants, in plain language, e.g. "find incidents similar to INC0010045"' },
          domain: { type: 'string', description: 'Force a domain (itsm, cmdb, itom, spm) instead of detecting it' },
        },
        required: ['request'],
      },
      annotations: READ,
    },
  ];
}

/** NowAIKit tools that cover the same ground when a domain server is not available. */
const FALLBACKS: Record<string, string[]> = {
  itsm: ['get_incident', 'query_records', 'ml_similar_incidents', 'search_knowledge', 'list_change_requests', 'get_on_call_now', 'get_my_approvals'],
  cmdb: ['search_cmdb_ci', 'cmdb_impact_analysis', 'list_relationships', 'cmdb_health_dashboard', 'cmdb_find_duplicates'],
  itom: ['list_active_events', 'list_discovery_schedules', 'service_health', 'list_mid_servers'],
  spm: ['list_projects', 'list_demands', 'list_portfolios', 'list_epics', 'list_stories'],
};

export async function executeSnMcpServersToolCall(client: ServiceNowClient, name: string, args: Record<string, any>): Promise<any> {
  switch (name) {
    case 'sn_mcp_domain_servers': {
      const out = await discoverDomainServers(client);
      const missing = Object.keys(KNOWN_DOMAINS).filter((d) => !out.domains.some((x) => x.domain === d));
      return {
        ...out,
        summary: out.domains.length
          ? `${out.domains.filter((d) => d.ready).length} of ${out.domains.length} domain MCP servers are ready (${out.domains.map((d) => `${d.domain}: ${d.ready ? 'ready' : 'not ready'}`).join(', ')}).`
          : 'No ServiceNow domain MCP server apps are installed on this instance.',
        not_installed: missing.map((d) => ({ domain: d, label: KNOWN_DOMAINS[d]!.label, note: 'Install it from the ServiceNow Store. It usually needs the Now Assist or AI Native SKU for that domain.' })),
      };
    }

    case 'sn_mcp_route_request': {
      const request = String(args.request ?? '').trim();
      if (!request) throw new ServiceNowError('request is required', 'INVALID_REQUEST');
      const forced = args.domain ? String(args.domain).toLowerCase().replace(/[^a-z0-9]/g, '') : '';
      const ranked = forced ? [{ domain: forced, score: 1 }] : classifyRequest(request);
      if (!ranked.length) {
        return { request, domain: null, note: 'The request does not clearly match ITSM, CMDB, ITOM or SPM. Pass domain to choose one, or use NowAIKit tools directly (search_tools).' };
      }
      const domain = ranked[0]!.domain;
      const found = await discoverDomainServers(client);
      const d = found.domains.find((x) => x.domain === domain);
      const base = { request, domain, label: KNOWN_DOMAINS[domain]?.label ?? domain, other_matches: ranked.slice(1).map((r) => r.domain) };
      if (!d) {
        return { ...base, ready: false, reason: `The ${base.label} app is not installed on this instance.`, use_instead: FALLBACKS[domain] ?? ['search_tools'] };
      }
      // Prefer tools attached to an active server; otherwise show what the app ships, so the admin knows what to attach.
      const active = d.servers.find((s) => s.status === 'active' && s.tools_attached > 0) ?? d.servers[0];
      let tools: Array<{ name: string; label: string; description: string }> = [];
      let source = 'app tool definitions (not yet attached to an active server)';
      if (active && active.tools_attached > 0) {
        const reg = await client.queryRecords({ table: 'sn_mcp_server_registry', query: `name=${qv(active.name)}`, fields: 'tools', limit: 1 });
        const ids = val((reg.records as any[])[0], 'tools').split(',').filter(Boolean);
        if (ids.length) {
          const defs = await client.queryRecords({ table: 'sn_mcp_tool_definition', query: `sys_idIN${ids.join(',')}`, fields: 'name,label,description', limit: ids.length });
          tools = (defs.records as any[]).map((t) => ({ name: val(t, 'name'), label: val(t, 'label'), description: val(t, 'description') }));
          source = `tools attached to ${active.name}`;
        }
      }
      if (!tools.length) {
        const defs = await client.queryRecords({ table: 'sn_mcp_tool_definition', query: `sys_scope.scope=${qv(d.scope)}^active=true`, fields: 'name,label,description', limit: 200 });
        tools = (defs.records as any[]).map((t) => ({ name: val(t, 'name'), label: val(t, 'label'), description: val(t, 'description') }));
      }
      const suggested = rankTools(request, tools).map(({ score: _s, ...t }) => t);
      return {
        ...base,
        ready: d.ready,
        server: active ? { name: active.name, status: active.status, endpoint: active.endpoint } : null,
        failed_checks: d.checks.filter((c) => !c.ok),
        suggested_tools: suggested,
        tool_source: source,
        next_step: d.ready && active
          ? `Call sn_mcp_call_tool with server "${active.name}" and one of the suggested tools. Run sn_mcp_list_tools first if you need its input schema.`
          : `Fix the failed checks first. Until then, NowAIKit can do this with: ${(FALLBACKS[domain] ?? ['search_tools']).join(', ')}.`,
        ...(d.ready ? {} : { use_instead: FALLBACKS[domain] ?? ['search_tools'] }),
      };
    }

    default:
      return null;
  }
}
