/**
 * Platform AI runtime tools: model providers, runtime metrics, AI inventory CIs and the parts of
 * AI Agent Studio the other modules do not cover (teams, strategies, external agent runs).
 *
 * All read-only (Tier 0). Every section degrades to a note when its table is missing or the
 * account cannot read it, so one missing plugin never fails the whole call.
 *
 * Tables:
 *   sys_gen_ai_provider, sys_gen_ai_provider_routing, sys_gen_ai_provider_preference(_audit),
 *   sys_gen_ai_routing_selection, sys_gen_ai_model_availability, sys_gen_ai_model_version_mapping,
 *   sys_gen_ai_system_provider_mapping, sys_gen_ai_guardian_provider                   providers
 *   sys_one_extend_definition_config -> sys_one_extend_capability(_definition)          skill -> provider
 *   sn_aia_execution_plan, sn_aia_tools_execution, sn_aia_report_metric, sn_aia_perf_event,
 *   sn_mcp_execution_logs, sn_mcp_usage_job_history, sys_gen_ai_usage_log, sys_gen_ai_log_detail,
 *   sn_aia_external_agent_exec_history                                                 runtime
 *   cmdb_ci_function_ai, cmdb_ci_function_mcp, cmdb_ci_appl_ai_application,
 *   cmdb_ci_ai_model_deployment, alm_ai_digital_asset, alm_mcp_digital_asset            inventory
 *   sn_aia_team, sn_aia_team_member, sn_aia_strategy, sn_aia_agent                     Agent Studio
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { qv } from '../utils/query.js';
import { laneCount, more, softAll, softIn, inQueries, refused, totalBehind } from '../utils/counts.js';

const READ = { readOnlyHint: true, openWorldHint: true } as const;

const val = (v: any) => (v && typeof v === 'object' && 'value' in v ? v.value : v);
const disp = (v: any) => (v && typeof v === 'object' && 'display_value' in v ? v.display_value : v);

function errText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).split('\n')[0]!;
}

function lim(v: unknown, def: number, max = 500): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return def;
  return Math.min(Math.floor(n), max);
}

function safe(v: unknown, field: string): string {
  const s = String(v ?? '').trim();
  if (s.includes('^')) throw new ServiceNowError(`${field} must not contain "^"`, 'INVALID_REQUEST');
  return s;
}

function url(client: ServiceNowClient, table: string, id: unknown): string | undefined {
  const s = String(val(id) ?? '');
  return s && typeof (client as any).recordUrl === 'function' ? client.recordUrl(table, s) : undefined;
}

async function soft(client: ServiceNowClient, params: Parameters<ServiceNowClient['queryRecords']>[0]): Promise<{ records: any[]; has_more?: boolean; note?: string }> {
  try {
    const r = await client.queryRecords(params);
    return { records: r.records, has_more: r.has_more };
  } catch (err) {
    return { records: [], note: `${params.table}: ${/invalid table/i.test(errText(err)) ? 'not available on this instance' : errText(err)}` };
  }
}

async function stats(
  client: ServiceNowClient,
  table: string,
  opts: Parameters<ServiceNowClient['runStats']>[1],
): Promise<{ rows: Array<Record<string, any>>; note?: string }> {
  try {
    const rows = await client.runStats(table, { displayValue: true, ...opts });
    return {
      rows: rows.map((r: any) => {
        const out: Record<string, any> = {};
        for (const g of r.groupby_fields || []) out[g.field] = g.display_value ?? g.value ?? '';
        out.count = Number(r.stats?.count ?? 0);
        for (const [k, v] of Object.entries(r.stats?.avg || {})) if (v !== '' && v !== null && Number.isFinite(Number(v))) out[`avg_${k}`] = Math.round(Number(v)); // no value is not 0
        for (const [k, v] of Object.entries(r.stats?.sum || {})) out[`sum_${k}`] = Number(v) || 0;
        for (const [k, v] of Object.entries(r.stats?.max || {})) out[`max_${k}`] = Number(v) || 0;
        return out;
      }),
    };
  } catch (err) {
    return { rows: [], note: `${table}: ${/invalid table/i.test(errText(err)) ? 'not available on this instance' : errText(err)}` };
  }
}

async function countOf(client: ServiceNowClient, table: string, query = ''): Promise<number | string> {
  const s = await stats(client, table, { query });
  return s.note ? (/not available/.test(s.note) ? 'not available' : 'no access') : (s.rows[0]?.count ?? 'not counted');
}

/**
 * The provider a OneExtend capability definition calls. Definitions are named
 * "<skill> (<Provider> - <API>)" or "<skill> (<Provider>)"; filter_properties and the connection
 * alias are fallbacks.
 */
/** "Now LLM GenericNow LLM Generic" -> "Now LLM Generic" (some filter_properties repeat the name). */
function undouble(v: string): string {
  const t = v.trim();
  if (t.length % 2 === 0 && t.length >= 4 && t.slice(0, t.length / 2) === t.slice(t.length / 2)) return t.slice(0, t.length / 2).trim();
  return t;
}

export function providerFromDefinition(name: unknown, filterProps?: unknown, connection?: unknown): string {
  return undouble(providerFromDefinitionRaw(name, filterProps, connection));
}

function providerFromDefinitionRaw(name: unknown, filterProps?: unknown, connection?: unknown): string {
  const n = String(disp(name) ?? '');
  const m = /\(([^()]+)\)\s*$/.exec(n);
  if (m) {
    const inner = m[1]!.trim();
    const head = inner.split(/\s+-\s+/)[0]!.trim();
    const cleaned = head.replace(/\s+(Chat Completions|Responses|Converse)$/i, '').trim();
    if (cleaned) return cleaned;
  }
  try {
    const fp = typeof filterProps === 'string' && filterProps ? JSON.parse(filterProps) : filterProps;
    if (fp && typeof fp === 'object' && (fp as any).provider) return String((fp as any).provider).replace(/Chat Completions$/i, '').trim();
  } catch { /* not JSON */ }
  const conn = String(disp(connection) ?? '');
  if (conn) return conn.replace(/^sn_[a-z0-9_]+\./i, '').replace(/_/g, ' ');
  return 'No LLM (script or flow)';
}

/** Group provider labels into families: "Now LLM Generic" and "NOW LLM LARGE" are both Now LLM. */
const NOT_AN_LLM = /search api|retriever|\brag\b|scrap|executor|inference|strategy|autoeval|benchmark|\bapi$/i;

export function providerFamily(provider: string): string {
  const p = provider.toLowerCase();
  if (/no llm/.test(p)) return 'No LLM (script or flow)';
  if (NOT_AN_LLM.test(p) && !/now ?llm|azure|openai|claude|gemini|gpt/.test(p)) return 'Not an LLM (tool, search or internal service)';
  if (/now ?llm|servicenow/.test(p)) return 'Now LLM (ServiceNow)';
  if (/azure/.test(p)) return 'Azure OpenAI';
  if (/claude|anthropic|bedrock|aws|amazon/.test(p)) return 'Anthropic Claude (AWS)';
  if (/gemini|google|vertex/.test(p)) return 'Google Gemini';
  if (/openai|gpt/.test(p)) return 'OpenAI';
  if (/watson|ibm/.test(p)) return 'IBM watsonx';
  if (/mixtral|mistral/.test(p)) return 'Mistral';
  if (/perplexity/.test(p)) return 'Perplexity';
  return provider;
}

const THIRD_PARTY = /azure|openai|gpt|claude|anthropic|bedrock|amazon|aws|gemini|google|vertex|watson|perplexity|mistral|mixtral|llama|meta/i;

export function providerKind(provider: string): 'servicenow' | 'third_party' | 'custom' | 'none' | 'unknown' {
  if (/no llm/i.test(provider)) return 'none';
  if (NOT_AN_LLM.test(provider) && !/now ?llm|azure|openai|claude|gemini|gpt/i.test(provider)) return 'none';
  if (/now ?llm|servicenow/i.test(provider)) return 'servicenow';
  if (THIRD_PARTY.test(provider)) return 'third_party';
  if (/custom|byo|gaf/i.test(provider)) return 'custom';
  return 'unknown';
}

export function getAiPlatformToolDefinitions() {
  return [
    {
      name: 'get_ai_model_providers',
      description:
        'Which LLM provider each Otto (Now Assist) skill and AI agent capability uses: the default, active OneExtend definition per capability (sys_one_extend_definition_config), grouped by provider (Now LLM, Azure OpenAI, AWS Claude, Google Gemini and others). Also returns the configured providers (sys_gen_ai_provider, OEM or BYOK), provider routing and preferences, recent preference changes, model availability and version mappings, Guardian providers, and agents by strategy. From July 2026 out-of-box skills default to third-party providers, so use this for data residency and AI governance reviews. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          skill: { type: 'string', description: 'Only skills or capabilities whose name contains this text' },
          provider: { type: 'string', description: 'Only skills whose provider contains this text, e.g. "Azure", "Claude", "Now LLM"' },
          agents_only: { type: 'boolean', description: 'Only the AI Agents capabilities (scope sn_aia)' },
          summary_only: { type: 'boolean', description: 'Return the totals by provider and the configuration, without the per-skill list (much smaller)' },
          limit: { type: 'number', description: 'Max skills to list (default 50, max 500). Totals by provider always cover every skill' },
        },
        required: [],
      },
      annotations: READ,
    },
    {
      name: 'get_ai_runtime_metrics',
      description: 'Totals and latencies for AI usage across a time window, for health dashboards and reviews. Use list_ai_agent_executions or get_ai_agent_execution to inspect individual runs, and list_external_agent_runs for A2A message detail. AI runtime health over a time window: AI agent executions by agent and state with average duration, LLM tokens and p95 latencies (sn_aia_execution_plan), agent tool calls and failures (sn_aia_tools_execution), slowest agents from the p95 report metrics (sn_aia_report_metric), MCP server calls and errors (sn_mcp_execution_logs, sn_mcp_usage_job_history), Now Assist usage and assists (sys_gen_ai_usage_log, sys_gen_ai_log_detail), agent performance events (sn_aia_perf_event) and A2A traffic (sn_aia_external_agent_exec_history). Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          days: { type: 'number', description: 'Look back this many days (default 30, max 365)' },
          agent: { type: 'string', description: 'Only executions of agents whose name contains this text' },
          limit: { type: 'number', description: 'Max rows per list (default 15)' },
        },
        required: [],
      },
      annotations: READ,
    },
    {
      name: 'list_ai_inventory_cis',
      description: 'CMDB view of AI assets. Use list_ai_agents for AI Agent Studio definitions and get_ai_model_providers for which LLM each skill uses. AI and MCP configuration items in the CMDB: AI functions (cmdb_ci_function_ai), MCP servers (cmdb_ci_function_mcp, with mcp_url), AI applications (cmdb_ci_appl_ai_application) and AI model deployments (cmdb_ci_ai_model_deployment), with owner, life cycle and linked AI Control Tower asset. mode=gaps finds CIs with no asset and AI assets (alm_ai_digital_asset) with no CI. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          ci_type: { type: 'string', enum: ['all', 'ai_function', 'mcp_server', 'ai_application', 'ai_model_deployment'], description: 'Which CI class (default all)' },
          mode: { type: 'string', enum: ['list', 'gaps'], description: 'list (default) or gaps (CI without asset, asset without CI)' },
          name: { type: 'string', description: 'Name contains' },
          limit: { type: 'number', description: 'Max records per class (default 25)' },
        },
        required: [],
      },
      annotations: READ,
    },
    {
      name: 'get_agent_access_matrix',
      description: 'Access review for AI agents. Use list_ai_agents to simply list agents. Who can run each AI agent: its execute ACLs (type gen_ai_agent, falling back to the "*" wildcard rule), the roles on them (flagging roles that do not exist), whether the agent is active and exposed over A2A, its run-as user, and its role masking (sys_agent_access_role_configuration). Agents with no execute ACL of their own are flagged, because Brazil makes AI agent access deny-by-default. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Agent name contains' },
          active_only: { type: 'boolean', description: 'Only active agents (default false)' },
          gaps_only: { type: 'boolean', description: 'Only agents with a gap: wildcard or no execute ACL, open to any signed-in user, or missing roles' },
          limit: { type: 'number', description: 'Max agents (default 50, max 300)' },
        },
        required: [],
      },
      annotations: READ,
    },
    {
      name: 'list_agent_teams',
      description: 'Multi-agent teams. Use list_ai_agents for single agents. AI Agent Studio teams (sn_aia_team) with their member agents and memory scope (sn_aia_team_member), and how often each team ran (sn_aia_execution_plan). Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Team name contains' },
          limit: { type: 'number', description: 'Max teams (default 25)' },
        },
        required: [],
      },
      annotations: READ,
    },
    {
      name: 'list_agent_strategies',
      description: 'List AI agent reasoning strategies (sn_aia_strategy, e.g. ReAct) with how many agents use each, how many have none, and agent counts by type. Use list_ai_agents for the agents themselves. Needs the AI Agents plugin (sn_aia). Read-only.',
      inputSchema: { type: 'object', properties: {}, required: [] },
      annotations: READ,
    },
    {
      name: 'list_external_agent_runs',
      description: 'Message-level log of agent-to-agent (A2A) and external agent traffic. Use get_ai_runtime_metrics for totals across all AI usage. A2A and external agent traffic (sn_aia_external_agent_exec_history): inbound and outbound messages and tasks with protocol, method, state and the record they relate to, plus totals by direction and state. Payloads are left out unless include_payload is true. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          direction: { type: 'string', enum: ['inbound', 'outbound'], description: 'Only one direction' },
          days: { type: 'number', description: 'Look back this many days (default 30)' },
          include_payload: { type: 'boolean', description: 'Include the first 500 characters of each payload (default false)' },
          limit: { type: 'number', description: 'Max runs (default 25)' },
        },
        required: [],
      },
      annotations: READ,
    },
  ];
}

const AI_CI_CLASSES: Record<string, string> = {
  ai_function: 'cmdb_ci_function_ai',
  mcp_server: 'cmdb_ci_function_mcp',
  ai_application: 'cmdb_ci_appl_ai_application',
  ai_model_deployment: 'cmdb_ci_ai_model_deployment',
};

export async function getAiModelProviders(client: ServiceNowClient, args: Record<string, any>): Promise<Record<string, any>> {
  const max = lim(args.limit, 50);
  const skillFilter = args.skill ? safe(args.skill, 'skill') : '';
  const providerFilter = args.provider ? safe(args.provider, 'provider').toLowerCase() : '';
  const base = ['default=true', 'active=true'];
  if (args.agents_only) base.push('capability.sys_scope.scope=sn_aia');
  if (skillFilter) base.push(`capability.nameLIKE${qv(skillFilter)}`);
  base.push('ORDERBYcapability.name');

  const [providers, routing, selection, prefs, audit, avail, versions, sysMap, guardian, defs, props, agents] = await Promise.all([
    soft(client, { table: 'sys_gen_ai_provider', fields: 'sys_id,gen_ai_provider,integration_type,managed_integration', limit: 100 }),
    soft(client, { table: 'sys_gen_ai_provider_routing', fields: 'routing,region,supported_providers,default', limit: 20, displayValue: true }),
    soft(client, { table: 'sys_gen_ai_routing_selection', fields: 'selected_routing,selected_providers,fallback,sys_updated_on', limit: 20, displayValue: true }),
    soft(client, { table: 'sys_gen_ai_provider_preference', fields: 'scope,scope_id,provider,sys_updated_on,sys_updated_by', limit: 50, displayValue: true }),
    soft(client, { table: 'sys_gen_ai_provider_preference_audit', query: 'ORDERBYDESCsys_created_on', fields: 'source,status,trigger,definition_config,sys_created_on,sys_created_by', limit: 20, displayValue: true }),
    soft(client, { table: 'sys_gen_ai_model_availability', fields: 'model,available', limit: 100 }),
    soft(client, { table: 'sys_gen_ai_model_version_mapping', query: 'active=true', fields: 'gen_ai_provider,source_model_name,target_model_name,skill_type,model_type', limit: 50, displayValue: true }),
    soft(client, { table: 'sys_gen_ai_system_provider_mapping', query: 'active=true', fields: 'system_executor,gen_ai_provider,modes_supported', limit: 50, displayValue: true }),
    soft(client, { table: 'sys_gen_ai_guardian_provider', fields: 'name,gen_ai_provider,guardian_integration_type,active,default', limit: 20, displayValue: true }),
    softAll(client, {
      table: 'sys_one_extend_definition_config',
      query: base.join('^'),
      fields: 'sys_id,capability,capability.name,capability.sys_scope.scope,definition,definition.name,definition.filter_properties,definition.connection,definition.api_type',
      displayValue: 'all',
    }, 20_000),
    soft(client, { table: 'sys_properties', query: 'nameINcom.sn.generative.ai.provider,sn_generative_ai.com.glide.one_extend.use_gen_ai_provider_routing_config', fields: 'name,value', limit: 5 }),
    stats(client, 'sn_aia_agent', { groupBy: 'strategy' }),
  ]);

  const skills = defs.records
    .map((r: any) => {
      const provider = providerFromDefinition(r['definition.name'], val(r['definition.filter_properties']), r['definition.connection']);
      return {
        skill: String(disp(r['capability.name']) ?? disp(r.capability) ?? ''),
        provider,
        provider_family: providerFamily(provider),
        provider_kind: providerKind(provider),
        definition: String(disp(r['definition.name']) ?? ''),
        api_type: String(disp(r['definition.api_type']) ?? '') || null,
        scope: String(val(r['capability.sys_scope.scope']) ?? '') || null,
        record_url: url(client, 'sys_one_extend_capability', r.capability),
      };
    })
    .filter((s) => !providerFilter || `${s.provider} ${s.provider_family}`.toLowerCase().includes(providerFilter));

  const byProvider = new Map<string, { provider: string; kind: string; skills: number; labels: string[] }>();
  for (const s of skills) {
    const e = byProvider.get(s.provider_family) ?? { provider: s.provider_family, kind: s.provider_kind, skills: 0, labels: [] };
    e.skills += 1;
    if (!e.labels.includes(s.provider) && e.labels.length < 8) e.labels.push(s.provider);
    byProvider.set(s.provider_family, e);
  }
  const propMap = Object.fromEntries(props.records.map((p: any) => [p.name, p.value]));
  const thirdParty = skills.filter((s) => s.provider_kind === 'third_party').length;
  const notes = [providers, routing, selection, prefs, audit, avail, versions, sysMap, guardian, defs, props].map((x) => x.note).concat(agents.note).filter(Boolean);

  return {
    summary: {
      skills_with_a_default_definition: skills.length,
      llm_skills: skills.filter((s) => s.provider_kind !== 'none').length,
      third_party_provider_skills: thirdParty,
      servicenow_model_skills: skills.filter((s) => s.provider_kind === 'servicenow').length,
      no_llm_skills: skills.filter((s) => s.provider_kind === 'none').length,
      providers_configured: await laneCount(client, 'sys_gen_ai_provider', '', providers, 100),
      routing_config_in_use: propMap['sn_generative_ai.com.glide.one_extend.use_gen_ai_provider_routing_config'] ?? null,
      instance_default_provider_property: propMap['com.sn.generative.ai.provider'] || null,
    },
    by_provider: [...byProvider.values()].sort((a, b) => b.skills - a.skills),
    providers: providers.records.map((p: any) => ({
      name: String(val(p.gen_ai_provider) ?? ''),
      integration_type: String(val(p.integration_type) ?? '') || null,
      managed: String(val(p.managed_integration)) === 'true',
    })),
    routing: routing.records,
    routing_selection: selection.records,
    provider_preferences: prefs.records,
    recent_preference_changes: audit.records,
    model_availability: avail.records.map((m: any) => ({ model: m.model, available: String(m.available) === 'true' })),
    model_version_mappings: versions.records,
    system_executors: sysMap.records,
    guardian_providers: guardian.records,
    agents_by_strategy: agents.rows.map((r) => ({ strategy: r.strategy || '(none)', agents: r.count })),
    ...(args.summary_only ? {} : { skills: skills.slice(0, max) }),
    ...(!args.summary_only && skills.length > max ? { skills_truncated: `${skills.length - max} more; narrow with skill or provider` } : {}),
    note: 'Provider per skill comes from the default, active definition of each OneExtend capability. Admins can change it per skill in Now Assist Admin; agents run their planner and tools through the AI Agents capabilities (scope sn_aia).',
    ...(notes.length ? { notes } : {}),
  };
}

export async function getAiRuntimeMetrics(client: ServiceNowClient, args: Record<string, any>): Promise<Record<string, any>> {
  const days = lim(args.days, 30, 365);
  const max = lim(args.limit, 15, 100);
  const since = `sys_created_on>=javascript:gs.daysAgoStart(${days})`;
  const agentQ = args.agent ? `^agent.nameLIKE${safe(args.agent, 'agent')}` : '';

  const [plans, planTotals, tools, toolErrors, slowAgents, mcp, mcpErrors, mcpJobs, usage, usageByFeature, logDetail, perf, a2a] = await Promise.all([
    stats(client, 'sn_aia_execution_plan', { query: since + agentQ, groupBy: 'agent,state', avgFields: ['execution_time_ms', 'llm_token_avg', 'llm_p95_latency', 'tool_p95_latency'] }),
    stats(client, 'sn_aia_execution_plan', { query: since + agentQ, groupBy: 'state' }),
    stats(client, 'sn_aia_tools_execution', { query: since, groupBy: 'tool,execution_status', avgFields: ['execution_time_ms'] }),
    soft(client, { table: 'sn_aia_tools_execution', query: `${since}^error_messageISNOTEMPTY^ORDERBYDESCsys_created_on`, fields: 'sys_id,tool,execution_status,error_message,execution_time_ms,sys_created_on', limit: max, displayValue: 'all' }),
    soft(client, { table: 'sn_aia_report_metric', query: `metric=execplan_p95^target_document_table=sn_aia_agent^start_date>=javascript:gs.daysAgoStart(${days})^value>0^ORDERBYDESCvalue`, fields: 'target_document,value,start_date', limit: max, displayValue: 'all' }),
    stats(client, 'sn_mcp_execution_logs', { query: since, groupBy: 'mcp_server,execution_status' }),
    soft(client, { table: 'sn_mcp_execution_logs', query: `${since}^error_messageISNOTEMPTY^ORDERBYDESCsys_created_on`, fields: 'sys_id,mcp_server,method,execution_status,error_message,sys_created_on', limit: max, displayValue: 'all' }),
    stats(client, 'sn_mcp_usage_job_history', { query: since, groupBy: 'success' }),
    stats(client, 'sys_gen_ai_usage_log', { query: since, groupBy: 'status', sumFields: ['assists'] }),
    stats(client, 'sys_gen_ai_usage_log', { query: since, groupBy: 'feature', sumFields: ['assists'] }),
    countOf(client, 'sys_gen_ai_log_detail', since),
    stats(client, 'sn_aia_perf_event', { query: since, groupBy: 'event_category,status', avgFields: ['duration_ms'] }),
    stats(client, 'sn_aia_external_agent_exec_history', { query: since, groupBy: 'direction,state' }),
  ]);

  type AgentRow = { agent: string; runs: number; by_state: Record<string, number>; avg_execution_ms: number | null; avg_llm_tokens: number | null; avg_llm_p95_ms: number | null; avg_tool_p95_ms: number | null };
  const AVERAGES = [['avg_execution_ms', 'avg_execution_time_ms'], ['avg_llm_tokens', 'avg_llm_token_avg'], ['avg_llm_p95_ms', 'avg_llm_p95_latency'], ['avg_tool_p95_ms', 'avg_tool_p95_latency']] as const;
  const byAgent = new Map<string, AgentRow>();
  const weights = new Map<string, number>();
  for (const r of plans.rows) {
    const name = String(r.agent || '(no agent)');
    const e = byAgent.get(name) ?? { agent: name, runs: 0, by_state: {}, avg_execution_ms: null, avg_llm_tokens: null, avg_llm_p95_ms: null, avg_tool_p95_ms: null };
    e.runs += r.count;
    const st = String(r.state || '(empty)');
    e.by_state[st] = (e.by_state[st] ?? 0) + r.count;
    // Runs in a state without a measured value (still running, for example) are left out of the average.
    for (const [key, from] of AVERAGES) {
      if (r[from] === undefined || !r.count) continue;
      const had = weights.get(`${name}|${key}`) ?? 0;
      e[key] = Math.round(((e[key] ?? 0) * had + r[from] * r.count) / (had + r.count));
      weights.set(`${name}|${key}`, had + r.count);
    }
    byAgent.set(name, e);
  }
  const failed = (s: Record<string, number>) => Object.entries(s).filter(([k]) => /fail|error|cancel/i.test(k)).reduce((n, [, v]) => n + v, 0);
  const agents = [...byAgent.values()]
    .map((a) => ({ ...a, failed: failed(a.by_state), failure_rate: a.runs ? Math.round((failed(a.by_state) / a.runs) * 1000) / 10 : 0 }))
    .sort((a, b) => b.runs - a.runs)
    .slice(0, max);
  // A refused read is unknown (null), with the reason in notes.
  const sum = (lane: { rows: Array<Record<string, any>>; note?: string }, key = 'count') => (lane.note ? null : lane.rows.reduce((n, r) => n + (Number(r[key]) || 0), 0));
  const notes = [plans, planTotals, tools, toolErrors, slowAgents, mcp, mcpErrors, mcpJobs, usage, usageByFeature, perf, a2a].map((x: any) => x.note).filter(Boolean);

  return {
    window_days: days,
    summary: {
      agent_runs: sum(planTotals),
      agent_runs_by_state: Object.fromEntries(planTotals.rows.map((r) => [r.state || '(empty)', r.count])),
      agent_tool_calls: sum(tools),
      mcp_server_calls: sum(mcp),
      now_assist_requests: sum(usage),
      now_assist_assists: sum(usage, 'sum_assists'),
      gen_ai_log_details: logDetail,
      a2a_messages: sum(a2a),
    },
    agents,
    agent_tools: tools.rows.sort((a, b) => b.count - a.count).slice(0, max),
    agent_tool_errors: toolErrors.records.map((t: any) => ({
      tool: disp(t.tool), status: disp(t.execution_status), error: String(disp(t.error_message) ?? '').slice(0, 300), ms: Number(val(t.execution_time_ms)) || null, at: disp(t.sys_created_on), record_url: url(client, 'sn_aia_tools_execution', t.sys_id),
    })),
    slowest_agents_p95: slowAgents.records.map((m: any) => ({ agent: String(disp(m.target_document) ?? '').replace(/^AI Agent:\s*/, ''), p95_seconds: Number(val(m.value)) || 0, date: disp(m.start_date) })),
    mcp_servers: mcp.rows,
    mcp_errors: mcpErrors.records.map((m: any) => ({
      server: disp(m.mcp_server), method: disp(m.method), status: disp(m.execution_status), error: String(disp(m.error_message) ?? '').slice(0, 300), at: disp(m.sys_created_on), record_url: url(client, 'sn_mcp_execution_logs', m.sys_id),
    })),
    mcp_usage_jobs: mcpJobs.rows,
    now_assist_usage_by_status: usage.rows,
    now_assist_usage_by_feature: usageByFeature.rows.sort((a, b) => b.count - a.count).slice(0, max),
    agent_perf_events: perf.rows,
    a2a_by_direction_and_state: a2a.rows,
    ...(notes.length ? { notes } : {}),
  };
}

export async function listAiInventoryCis(client: ServiceNowClient, args: Record<string, any>): Promise<Record<string, any>> {
  const type = String(args.ci_type || 'all');
  if (type !== 'all' && !AI_CI_CLASSES[type]) throw new ServiceNowError(`ci_type must be all or one of ${Object.keys(AI_CI_CLASSES).join(', ')}`, 'INVALID_REQUEST');
  const mode = String(args.mode || 'list');
  if (!['list', 'gaps'].includes(mode)) throw new ServiceNowError('mode must be list or gaps', 'INVALID_REQUEST');
  const max = lim(args.limit, 25, 200);
  const classes = type === 'all' ? Object.entries(AI_CI_CLASSES) : [[type, AI_CI_CLASSES[type]!] as [string, string]];
  const nameQ = args.name ? `nameLIKE${safe(args.name, 'name')}` : '';
  const fields = 'sys_id,name,sys_class_name,short_description,owned_by,managed_by,support_group,asset,model_id,install_status,operational_status,life_cycle_stage,life_cycle_stage_status,sys_updated_on';

  const out: Record<string, any> = { mode, counts: {} as Record<string, any> };
  const notes: string[] = [];
  for (const [key, table] of classes) {
    // MCP functions extend cmdb_ci_function_ai; list them once, under mcp_server, when showing every class.
    const own = type === 'all' && table === 'cmdb_ci_function_ai' ? 'sys_class_name!=cmdb_ci_function_mcp' : '';
    const q = [own, nameQ, mode === 'gaps' ? 'assetISEMPTY' : ''].filter(Boolean).concat('ORDERBYname').join('^');
    const [total, recs] = await Promise.all([
      countOf(client, table, [own, nameQ].filter(Boolean).join('^')),
      soft(client, { table, query: q, fields: table === 'cmdb_ci_function_mcp' ? `${fields},mcp_url` : fields, limit: max, displayValue: 'all' }),
    ]);
    out.counts[key] = total;
    if (recs.note) notes.push(recs.note);
    out[mode === 'gaps' ? `${key}_without_asset` : key] = recs.records.map((r: any) => ({
      sys_id: val(r.sys_id),
      name: disp(r.name) || disp(r.model_id) || disp(r.short_description) || '(unnamed)',
      class: disp(r.sys_class_name),
      owner: disp(r.owned_by) || disp(r.managed_by) || null,
      support_group: disp(r.support_group) || null,
      asset: disp(r.asset) || null,
      model: disp(r.model_id) || null,
      install_status: disp(r.install_status) || null,
      life_cycle: [disp(r.life_cycle_stage), disp(r.life_cycle_stage_status)].filter(Boolean).join(' / ') || null,
      ...(r.mcp_url ? { mcp_url: val(r.mcp_url) } : {}),
      record_url: url(client, String(val(r.sys_class_name) || table), r.sys_id),
    }));
  }
  if (mode === 'gaps') {
    const [assetsNoCi, assetTotal] = await Promise.all([
      soft(client, { table: 'alm_ai_digital_asset', query: `ciISEMPTY${args.name ? `^display_nameLIKE${safe(args.name, 'name')}` : ''}^ORDERBYdisplay_name`, fields: 'sys_id,display_name,sys_class_name,model_category,install_status,owned_by', limit: max, displayValue: 'all' }),
      countOf(client, 'alm_ai_digital_asset', 'ciISEMPTY'),
    ]);
    if (assetsNoCi.note) notes.push(assetsNoCi.note);
    out.ai_assets_without_ci_count = assetTotal;
    out.ai_assets_without_ci = assetsNoCi.records.map((a: any) => ({
      sys_id: val(a.sys_id), name: disp(a.display_name), class: disp(a.sys_class_name), category: disp(a.model_category) || null, install_status: disp(a.install_status) || null, owner: disp(a.owned_by) || null, record_url: url(client, 'alm_ai_digital_asset', a.sys_id),
    }));
  }
  if (notes.length) out.notes = notes;
  return out;
}

export async function getAgentAccessMatrix(client: ServiceNowClient, args: Record<string, any>): Promise<Record<string, any>> {
  const max = lim(args.limit, 50, 300);
  const nameQ = args.name ? `nameLIKE${safe(args.name, 'name')}^` : '';
  let agents;
  try {
    agents = await client.queryRecords({ table: 'sn_aia_agent', query: `${nameQ}ORDERBYname`, fields: 'sys_id,name,agent_type,sys_scope.scope', limit: max });
  } catch (err) {
    if (/invalid table/i.test(errText(err))) throw new ServiceNowError('sn_aia_agent is not available on this instance. It needs ServiceNow Otto AI Agents (sn_aia).', 'PLUGIN_NOT_INSTALLED');
    throw err;
  }
  const ids = agents.records.map((a: any) => String(val(a.sys_id)));
  const [acls, configs, masking] = await Promise.all([
    softAll(client, { table: 'sys_security_acl', query: 'type.name=gen_ai_agent^operation=execute^active=true', fields: 'sys_id,name,decision_type,condition,advanced,security_attribute' }, 20_000),
    ids.length ? softIn(client, { table: 'sn_aia_agent_config', fields: 'agent,active,public,run_as_user', displayValue: 'all' }, 'agent', ids, 5000) : Promise.resolve({ records: [] as any[] }),
    ids.length ? softIn(client, { table: 'sys_agent_access_role_configuration', query: 'agent_table=sn_aia_agent', fields: 'agent,action,role_list,allow_all_session_roles', displayValue: 'all' }, 'agent', ids, 5000) : Promise.resolve({ records: [] as any[] }),
  ]);
  const aclIds = acls.records.map((a: any) => String(val(a.sys_id)));
  const roleRead = await softIn(client, { table: 'sys_security_acl_role', fields: 'sys_security_acl,sys_user_role,sys_user_role.name' }, 'sys_security_acl', aclIds, 50_000);
  const roleLinks = roleRead.records;
  // Without the role links an ACL looks open to everyone, so that finding is withheld.
  const rolesKnown = !roleRead.note;
  const rolesByAcl = new Map<string, Array<{ name: string; exists: boolean }>>();
  for (const l of roleLinks) {
    const acl = String(val(l.sys_security_acl));
    const name = String(val(l['sys_user_role.name']) ?? '');
    const list = rolesByAcl.get(acl) ?? [];
    list.push({ name: name || String(val(l.sys_user_role) ?? '').trim(), exists: !!name });
    rolesByAcl.set(acl, list);
  }
  const wildcard = acls.records.filter((a: any) => val(a.name) === '*');
  const cfgBy = new Map(configs.records.map((c: any) => [String(val(c.agent)), c]));
  const maskBy = new Map(masking.records.map((m: any) => [String(val(m.agent)), m]));
  const rows = agents.records.map((a: any) => {
    const id = String(val(a.sys_id));
    const suffix = `.${val(a['sys_scope.scope'])}.${val(a.name)}`;
    const own = acls.records.filter((x: any) => {
      const n = String(val(x.name));
      return n !== '*' && n === `${n.split('.')[0]}${suffix}`;
    });
    const used = own.length ? own : wildcard;
    const roles = used.flatMap((x: any) => rolesByAcl.get(String(val(x.sys_id))) ?? []);
    const cfg = cfgBy.get(id);
    const mask = maskBy.get(id);
    const missing = roles.filter((r) => !r.exists).map((r) => r.name);
    const unconditioned = rolesKnown && used.some((x: any) => !(rolesByAcl.get(String(val(x.sys_id))) ?? []).length && !String(val(x.condition) ?? '') && String(val(x.advanced)) !== 'true' && !String(val(x.security_attribute) ?? ''));
    return {
      agent: String(val(a.name)),
      type: val(a.agent_type) || null,
      active: cfg ? val(cfg.active) === 'true' : null,
      a2a_exposed: cfg ? val(cfg.public) === 'true' : refused(configs) ? null : false,
      run_as: cfg ? disp(cfg.run_as_user) || 'the calling user' : null,
      execute_acl: refused(acls) ? 'unknown' : own.length ? 'own' : wildcard.length ? 'wildcard only' : 'none',
      execute_roles: [...new Set(roles.filter((r) => r.exists).map((r) => r.name))],
      execute_acl_uses_security_attribute: used.some((x: any) => !!String(val(x.security_attribute) ?? '')),
      ...(missing.length ? { missing_roles: missing } : {}),
      ...(unconditioned ? { open_to_any_signed_in_user: true } : {}),
      role_masking: mask ? { action: disp(mask.action) || null, roles: String(disp(mask.role_list) ?? '').split(',').map((x) => x.trim()).filter(Boolean), allow_all_session_roles: val(mask.allow_all_session_roles) === 'true' } : null,
      acl_urls: used.slice(0, 3).map((x: any) => url(client, 'sys_security_acl', x.sys_id)),
      record_url: url(client, 'sn_aia_agent', id),
    };
  }).filter((r) => !args.active_only || r.active === true);
  const listed = args.gaps_only
    ? rows.filter((r) => (r.execute_acl !== 'own' && r.execute_acl !== 'unknown') || (r as any).open_to_any_signed_in_user || (r as any).missing_roles)
    : rows;
  const total = await totalBehind(client, 'sn_aia_agent', nameQ.replace(/\^$/, ''), agents, max);
  const notes = [
    acls.note, roleRead.note, (configs as { note?: string }).note, (masking as { note?: string }).note,
    total !== agents.records.length && `The figures cover the first ${agents.records.length} of ${total} agents by name. Raise limit (up to 300) or narrow with name.`,
  ].filter(Boolean);
  // A list that could not be read makes its figures unknown, not zero.
  const known = <T>(value: T, ...reads: Array<{ records: any[]; note?: string }>): T | null => (reads.some(refused) ? null : value);
  return {
    summary: {
      agents: rows.length,
      agents_total: total,
      with_own_execute_acl: known(rows.filter((r) => r.execute_acl === 'own').length, acls),
      wildcard_only: known(rows.filter((r) => r.execute_acl === 'wildcard only').length, acls),
      without_execute_acl: known(rows.filter((r) => r.execute_acl === 'none').length, acls),
      open_to_any_signed_in_user: known(rows.filter((r) => (r as any).open_to_any_signed_in_user).length, acls, roleRead),
      with_missing_roles: known(rows.filter((r) => (r as any).missing_roles).length, acls, roleRead),
      a2a_exposed: known(rows.filter((r) => r.a2a_exposed).length, configs),
      with_role_masking: known(rows.filter((r) => r.role_masking).length, masking),
    },
    agents: listed,
    note: 'Agents without their own execute ACL fall back to the "*" gen_ai_agent rule. From Brazil, AI agent access is deny-by-default, so agents without a matching ACL stop working for their users.',
    ...(notes.length ? { notes } : {}),
  };
}

export async function executeAiPlatformToolCall(client: ServiceNowClient, name: string, args: Record<string, any>): Promise<any> {
  switch (name) {
    case 'get_ai_model_providers':
      return getAiModelProviders(client, args);
    case 'get_ai_runtime_metrics':
      return getAiRuntimeMetrics(client, args);
    case 'list_ai_inventory_cis':
      return listAiInventoryCis(client, args);
    case 'get_agent_access_matrix':
      return getAgentAccessMatrix(client, args);
    case 'list_agent_teams': {
      const max = lim(args.limit, 25, 200);
      const q = [args.name ? `nameLIKE${safe(args.name, 'name')}` : '', 'ORDERBYname'].filter(Boolean).join('^');
      let teams;
      try {
        teams = await client.queryRecords({ table: 'sn_aia_team', query: q, fields: 'sys_id,name,description', limit: max });
      } catch (err) {
        if (/invalid table/i.test(errText(err))) throw new ServiceNowError('sn_aia_team is not available on this instance. It needs ServiceNow Otto AI Agents (sn_aia).', 'PLUGIN_NOT_INSTALLED');
        throw err;
      }
      const ids = teams.records.map((t: any) => String(val(t.sys_id)));
      const [members, runs] = ids.length
        ? await Promise.all([
            softIn(client, { table: 'sn_aia_team_member', fields: 'team,agent,memory_scope', displayValue: 'all' }, 'team', ids, 10_000),
            Promise.all(inQueries('team', ids).map((query) => stats(client, 'sn_aia_execution_plan', { query, groupBy: 'team' })))
              .then((parts) => ({ rows: parts.flatMap((p) => p.rows), note: parts.map((p) => p.note).find(Boolean) })),
          ])
        : [{ records: [] as any[] }, { rows: [] as any[] }];
      const runsBy = new Map(runs.rows.map((r: any) => [String(r.team), r.count]));
      const out = teams.records.map((t: any) => {
        const id = String(val(t.sys_id));
        const m = members.records.filter((x: any) => val(x.team) === id);
        const name = String(disp(t.name) ?? '');
        return {
          sys_id: id,
          name,
          description: String(disp(t.description) ?? '').slice(0, 240),
          members: m.map((x: any) => ({ agent: disp(x.agent), memory_scope: disp(x.memory_scope) || null })),
          runs: (runs as any).note ? null : runsBy.get(name) ?? 0,
          record_url: url(client, 'sn_aia_team', id),
        };
      });
      const notes = [(members as any).note, (runs as any).note].filter(Boolean);
      return { count: out.length, ...more(teams), teams: out, ...(notes.length ? { notes } : {}) };
    }
    case 'list_agent_strategies': {
      const [strategies, byStrategy, byType] = await Promise.all([
        soft(client, { table: 'sn_aia_strategy', query: 'ORDERBYname', fields: 'sys_id,name,type,publish,topic', limit: 100, displayValue: 'all' }),
        stats(client, 'sn_aia_agent', { groupBy: 'strategy' }),
        stats(client, 'sn_aia_agent', { groupBy: 'agent_type' }),
      ]);
      if (strategies.note && /not available/.test(strategies.note)) throw new ServiceNowError('sn_aia_strategy is not available on this instance. It needs ServiceNow Otto AI Agents (sn_aia).', 'PLUGIN_NOT_INSTALLED');
      const used = new Map(byStrategy.rows.map((r: any) => [String(r.strategy), r.count]));
      return {
        strategies: strategies.records.map((s: any) => ({
          sys_id: val(s.sys_id), name: disp(s.name), type: disp(s.type), published: val(s.publish) === 'true', topic: disp(s.topic) || null, agents: byStrategy.note ? null : used.get(String(disp(s.name))) ?? 0, record_url: url(client, 'sn_aia_strategy', s.sys_id),
        })),
        agents_without_strategy: byStrategy.note ? null : used.get('') ?? 0,
        agents_by_type: byType.rows.map((r: any) => ({ agent_type: r.agent_type || '(empty)', agents: r.count })),
        ...more(strategies),
        ...(byStrategy.note || byType.note || strategies.note ? { notes: [...new Set([strategies.note, byStrategy.note, byType.note].filter(Boolean))] } : {}),
      };
    }
    case 'list_external_agent_runs': {
      const days = lim(args.days, 30, 365);
      const max = lim(args.limit, 25, 200);
      const parts = [`sys_created_on>=javascript:gs.daysAgoStart(${days})`];
      if (args.direction) {
        if (!['inbound', 'outbound'].includes(String(args.direction))) throw new ServiceNowError('direction must be inbound or outbound', 'INVALID_REQUEST');
        parts.push(`direction=${qv(args.direction)}`);
      }
      const fields = `sys_id,direction,protocol,method,type,mode,state,associated_table,associated_record,context_id,task_id,sys_created_on${args.include_payload ? ',payload' : ''}`;
      let runs;
      try {
        runs = await client.queryRecords({ table: 'sn_aia_external_agent_exec_history', query: `${parts.join('^')}^ORDERBYDESCsys_created_on`, fields, limit: max, displayValue: 'all' });
      } catch (err) {
        if (/invalid table/i.test(errText(err))) throw new ServiceNowError('sn_aia_external_agent_exec_history is not available. It needs ServiceNow Otto AI Agents with external agent (A2A) support.', 'PLUGIN_NOT_INSTALLED');
        throw err;
      }
      const totals = await stats(client, 'sn_aia_external_agent_exec_history', { query: parts.join('^'), groupBy: 'direction,state' });
      return {
        window_days: days,
        totals: totals.rows,
        ...(totals.note ? { totals_note: totals.note } : {}),
        count: runs.records.length, ...more(runs),
        runs: runs.records.map((r: any) => ({
          direction: disp(r.direction), protocol: disp(r.protocol) || null, method: disp(r.method) || null, type: disp(r.type) || null, mode: disp(r.mode) || null, state: disp(r.state) || null,
          related: r.associated_table && val(r.associated_record) ? { table: val(r.associated_table), sys_id: val(r.associated_record), record_url: url(client, String(val(r.associated_table)), r.associated_record) } : null,
          context_id: val(r.context_id) || null, task_id: val(r.task_id) || null, at: disp(r.sys_created_on),
          ...(args.include_payload ? { payload: String(val(r.payload) ?? '').slice(0, 500) } : {}),
          record_url: url(client, 'sn_aia_external_agent_exec_history', r.sys_id),
        })),
      };
    }
    default:
      return null;
  }
}
