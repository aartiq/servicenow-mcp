/**
 * ServiceNow AI Gateway (Super Intelligence Control Tower, app scope sn_awh_config).
 *
 * AI Gateway sits between AI agents and the MCP servers they call: agents connect to an AI Gateway URL,
 * and the gateway authenticates the client, checks each call against policies (tool access, the Data
 * Sensitivity Check) and logs it. These tools read that setup so an admin can see, from an AI client,
 * whether governance is on, which servers and clients are covered, which policies apply and how busy it is.
 *
 * Read-only. Most AI Gateway tables need the sn_ai_governance.ai_steward role; without it each section says so.
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import type { ServiceNowError } from '../utils/errors.js';

const READ = { readOnlyHint: true, openWorldHint: true };

/** AI Gateway system properties and what each one means. */
export const AIG_PROPERTIES: Record<string, string> = {
  'sn_awh_config.awh_enabled': 'Governance policies are included in what AI Gateway enforces',
  'sn_awh_config.pii_enabled': 'Data Sensitivity Check is on for all servers',
  'sn_awh_config.auto_enable_new_tools': 'New tools found after a server is approved are activated automatically',
  'sn_awh_config.auto_update_tools_on_scan': 'Tools the security scan finds vulnerable are deactivated automatically',
  'sn_awh_config.gateway_access_control_enabled': 'Client access control is on for the instance',
};

const STEWARD = 'This needs the sn_ai_governance.ai_steward role (admin alone is not enough for the AI Gateway tables).';

function val(r: any, f: string): string {
  const v = r?.[f];
  if (v && typeof v === 'object') return String(v.display_value ?? v.value ?? '');
  return v === undefined || v === null ? '' : String(v);
}

type Section<T> = { available: boolean; rows: T[]; note?: string };

async function section<T>(client: ServiceNowClient, table: string, query: string, fields: string, map: (r: any) => T, limit = 100): Promise<Section<T>> {
  try {
    const r = await client.queryRecords({ table, query, fields, limit, displayValue: 'all' });
    return { available: true, rows: (r.records as any[]).map(map) };
  } catch (e) {
    const code = (e as ServiceNowError).code;
    if (code === 'INSUFFICIENT_PRIVILEGES') return { available: false, rows: [], note: `${table}: ${STEWARD}` };
    return { available: false, rows: [], note: `${table} is not on this instance (AI Gateway may not be installed).` };
  }
}

export function getAiGatewayToolDefinitions() {
  return [
    {
      name: 'ai_gateway_status',
      description:
        "Show how ServiceNow AI Gateway (Super Intelligence Control Tower) governs MCP traffic on the instance: whether it's installed, " +
        'its settings (policy enforcement, Data Sensitivity Check, auto-activating new tools, deactivating vulnerable tools, client access control), ' +
        'the MCP servers in the AI inventory with their URLs, registered clients, policies and their assignments, and allowed connections. ' +
        'For the instance\'s own MCP Server Console use sn_mcp_status. Read-only.',
      inputSchema: { type: 'object', properties: {}, required: [] },
      annotations: READ,
    },
    {
      name: 'ai_gateway_activity',
      description:
        'Summarise MCP traffic: AI Gateway request counts per day from its telemetry log, and the instance\'s outbound MCP client calls ' +
        '(sn_mcp_execution_logs) by server and status, with recent errors. Read-only.',
      inputSchema: {
        type: 'object',
        properties: { days: { type: 'number', description: 'How many days back to look (default 7, max 90)' } },
        required: [],
      },
      annotations: READ,
    },
  ];
}

export async function executeAiGatewayToolCall(client: ServiceNowClient, name: string, args: Record<string, any>): Promise<any> {
  if (!name.startsWith('ai_gateway_')) return null;
  switch (name) {
    case 'ai_gateway_status': {
      const props = await section(client, 'sys_properties', `nameIN${Object.keys(AIG_PROPERTIES).join(',')}`, 'name,value', (r) => ({ name: val(r, 'name'), value: val(r, 'value') }), 20);
      const installed = props.rows.length > 0;
      const servers = await section(client, 'cmdb_ci_function_mcp', '', 'sys_id,name,mcp_url,operational_status,install_status,life_cycle_stage', (r) => ({
        sys_id: val(r, 'sys_id'), name: val(r, 'name') || val(r, 'mcp_url').split('/').filter(Boolean).pop() || '', url: val(r, 'mcp_url'), operational_status: val(r, 'operational_status'),
        install_status: val(r, 'install_status'), life_cycle_stage: val(r, 'life_cycle_stage'),
      }));
      const clients = await section(client, 'sn_awh_mcp_client_integration', '', 'sys_id,name', (r) => ({ sys_id: val(r, 'sys_id'), name: val(r, 'name') }));
      const policies = await section(client, 'sn_awh_mcp_policy', '', 'sys_id,name,policy_type,description', (r) => ({
        sys_id: val(r, 'sys_id'), name: val(r, 'name'), type: val(r, 'policy_type'), description: val(r, 'description'),
      }));
      const mappings = await section(client, 'sn_awh_mcp_policy_mapping', '', 'sys_id,target_table,target,policies', (r) => ({
        target_table: val(r, 'target_table'), target: val(r, 'target'), policies: val(r, 'policies'),
      }));
      const connections = await section(client, 'sn_awh_st_ai_connections_view', '', 'name,resource,allowed,last_updated_on,last_updated_by', (r) => ({
        name: val(r, 'name'), resource: val(r, 'resource'), allowed: val(r, 'allowed'), updated: val(r, 'last_updated_on'),
      }));
      const settings = Object.entries(AIG_PROPERTIES).map(([p, meaning]) => {
        const row = props.rows.find((x) => x.name === p);
        return { property: p, meaning, value: row ? row.value : 'not set (product default applies)' };
      });
      const notes = [props, servers, clients, policies, mappings, connections].map((s) => s.note).filter(Boolean) as string[];
      return {
        instance: client.instanceUrl,
        installed,
        summary: installed
          ? `AI Gateway is installed. ${servers.available ? `${servers.rows.length} MCP server(s) in the AI inventory` : 'MCP server inventory not readable'}, ` +
            `${clients.available ? `${clients.rows.length} registered client(s)` : 'clients not readable'}, ${policies.available ? `${policies.rows.length} polic${policies.rows.length === 1 ? 'y' : 'ies'}` : 'policies not readable'}.`
          : 'AI Gateway (sn_awh_config) is not installed or its settings are not readable here. It comes with Super Intelligence Control Tower.',
        settings,
        mcp_servers: servers.rows,
        clients: clients.rows,
        policies: policies.rows,
        policy_assignments: mappings.rows,
        connections: connections.rows,
        ...(notes.length ? { notes } : {}),
        manage: `${client.instanceUrl}/now/ai-control-tower`,
      };
    }

    case 'ai_gateway_activity': {
      const days = Math.min(Math.max(Number(args.days) || 7, 1), 90);
      const since = `javascript:gs.daysAgoStart(${days})`;
      const gw = await section(client, 'sn_awh_mcp_otel_gaic_log', `start_time>=${since}^ORDERBYstart_time`, 'start_time,end_time,count', (r) => ({
        day: val(r, 'start_time').slice(0, 10), count: Number(val(r, 'count')) || 0,
      }), 2000);
      const perDay: Record<string, number> = {};
      for (const r of gw.rows) perDay[r.day] = (perDay[r.day] ?? 0) + r.count;
      const calls = await section(client, 'sn_mcp_execution_logs', `sys_created_on>=${since}^ORDERBYDESCsys_created_on`, 'mcp_server,method,execution_status,error_message,sys_created_on', (r) => ({
        server: val(r, 'mcp_server'), method: val(r, 'method'), status: val(r, 'execution_status'), error: val(r, 'error_message'), at: val(r, 'sys_created_on'),
      }), 1000);
      const byServer: Record<string, Record<string, number>> = {};
      for (const c of calls.rows) {
        const s = (byServer[c.server || '(unknown)'] ??= {});
        s[c.status || '(none)'] = (s[c.status || '(none)'] ?? 0) + 1;
      }
      const errors = calls.rows.filter((c) => c.error).slice(0, 10).map((c) => ({ at: c.at, server: c.server, method: c.method, error: c.error.slice(0, 300) }));
      const notes = [gw.note, calls.note].filter(Boolean) as string[];
      return {
        instance: client.instanceUrl,
        days,
        gateway_requests: { available: gw.available, total: Object.values(perDay).reduce((a, b) => a + b, 0), per_day: perDay },
        mcp_client_calls: { available: calls.available, total: calls.rows.length, by_server: byServer, recent_errors: errors, ...(calls.rows.length >= 1000 ? { capped: 'showing the latest 1000 calls' } : {}) },
        ...(notes.length ? { notes } : {}),
      };
    }

    default:
      return null;
  }
}
