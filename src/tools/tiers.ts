/**
 * The one table of tool permission tiers, and the one list of destructive tools.
 *
 * executeTool() looks every call up here and enforces the tier before the tool's handler runs, so a
 * handler that forgets its own check (or is reached through run_tool) cannot widen what a flag
 * allows. The write gate in the HTTP client then checks what the call actually sends, table by
 * table (utils/write-gate.ts).
 *
 *   read       no flag
 *   write      WRITE_ENABLED=true
 *   cmdb       WRITE_ENABLED=true and CMDB_WRITE_ENABLED=true
 *   scripting  WRITE_ENABLED=true and SCRIPTING_ENABLED=true
 *   agentic    NOW_ASSIST_ENABLED=true (Now Assist, AI agents, AI search)
 *   atf        ATF_ENABLED=true
 *   fluent     FLUENT_ENABLED=true (the local ServiceNow SDK CLI)
 *
 * A tool can need more than one tier (an AI Agent Studio write needs agentic and write). Any tool
 * not listed is a read tool. tests/tools/gate-catalog.test.ts fails when a catalog tool that is not
 * annotated read-only is missing from this table.
 */
import { batchHasWrites } from '../servicenow/batch.js';
import { isCmdbTable } from '../utils/table-tiers.js';

export type Tier = 'read' | 'write' | 'cmdb' | 'scripting' | 'agentic' | 'atf' | 'fluent';

/** Ordinary record writes: WRITE_ENABLED=true. */
const WRITE_TOOLS = [
  'test_catalog_order',
  'create_record', 'update_record', 'delete_record', 'natural_language_update', 'run_discovery_scan',
  'bulk_create_records', 'rollback_changes', 'create_incident', 'update_incident', 'resolve_incident',
  'close_incident', 'add_work_note', 'add_comment', 'create_problem', 'update_problem', 'resolve_problem',
  'create_change_request', 'update_change_request', 'submit_change_for_approval', 'close_change_request',
  'schedule_cab_meeting', 'update_task', 'complete_task', 'create_knowledge_article', 'update_knowledge_article',
  'publish_knowledge_article', 'retire_knowledge_article', 'create_catalog_item', 'update_catalog_item',
  'order_catalog_item', 'create_approval_rule', 'approve_request', 'reject_request', 'create_catalog_variable',
  'create_catalog_ui_policy', 'create_user', 'update_user', 'create_group', 'update_group', 'add_user_to_group',
  'remove_user_from_group', 'update_scheduled_job', 'create_report', 'update_report', 'create_scheduled_report',
  'create_kpi', 'create_story', 'update_story', 'create_epic', 'update_epic', 'create_scrum_task',
  'update_scrum_task', 'create_story_dependency', 'delete_story_dependency', 'create_project', 'update_project',
  'create_hr_case', 'update_hr_case', 'close_hr_case', 'update_hr_profile', 'create_hr_task',
  'create_onboarding_case', 'create_offboarding_case', 'create_csm_case', 'update_csm_case', 'close_csm_case',
  'create_security_incident', 'update_security_incident', 'update_vulnerability',
  'create_change_from_remediation_task', 'create_grc_risk', 'create_flow', 'create_subflow',
  'fsm_dispatch_task', 'fsm_update_task_status', 'cpq_apply_price_change',
  'update_flow', 'create_decision_table', 'create_decision_input', 'add_decision_result', 'set_decision_row', 'publish_decision_table', 'create_demand',
  'create_sla_definition', 'update_sla_definition', 'create_rota_schedule', 'add_roster_member',
  'create_on_call_override', 'update_request_item', 'complete_catalog_task', 'create_catalog_category',
  'create_user_criteria', 'assign_user_criteria', 'grant_role', 'revoke_role', 'create_role', 'deactivate_user',
  'create_delegation', 'create_survey', 'send_survey', 'create_grc_issue', 'create_grc_control', 'run_control_test',
  'create_service_offering', 'run_instance_scan', 'resubmit_ecc_probe', 'add_adhoc_approver',
  'recall_approval_request', 'submit_for_approval', 'advance_hr_case', 'create_portal', 'create_portal_page',
  'create_rest_message', 'create_import_set_row', 'fire_event', 'create_notification', 'update_notification',
  'copy_attachment', 'delete_attachment', 'upload_attachment', 'send_emergency_broadcast', 
  'create_dashboard', 'update_dashboard', 'create_pa_indicator', 'create_pa_breakdown', 'set_system_property',
  'delete_system_property', 'bulk_set_properties', 'import_properties', 'create_va_topic', 'update_va_topic',
  'create_asset', 'update_asset', 'retire_asset', 'track_asset_lifecycle', 'create_devops_change',
  'track_deployment', 'create_scoped_app', 'update_scoped_app', 'ml_train_incident_classifier',
  'ml_train_change_risk', 'create_uib_page', 'update_uib_page', 'delete_uib_page',
  'create_workspace', 'configure_workspace_list', 'create_ux_app_route', 'create_ux_experience',
  'create_mobile_app_config', 'create_mobile_applet', 'create_mobile_layout', 'configure_offline_sync',
  'send_push_notification', 'sn_mcp_activate_server',
  'sn_a2a_send_message', 'sn_a2a_expose_agent', 'sn_mcp_create_server', 'sn_mcp_delete_server', 'sn_mcp_add_tool',
  'sn_mcp_remove_tool', 'sn_mcp_register_external_server', 'sn_mcp_unregister_external_server', 'attach_agent_tool',
  'detach_agent_tool', 'ask_otto', 'push_artifact',
  // Writes a local CSP craft draft only; still gated so a read-only connection cannot write files.
  'propose_craft',
];

/** Tools that create, change or run code on the instance: WRITE_ENABLED=true and SCRIPTING_ENABLED=true. */
const SCRIPTING_TOOLS = [
  'create_scheduled_job', 'trigger_scheduled_job', 'create_business_rule', 'update_business_rule',
  'create_script_include', 'update_script_include', 'commit_changeset', 'publish_changeset', 'create_client_script',
  'update_client_script', 'create_ui_policy', 'create_ui_action', 'update_ui_action', 'create_acl', 'update_acl',
  'trigger_flow', 'create_flow_action', 'publish_flow', 'test_flow', 'run_fix_script', 'create_portal_widget',
  'update_portal_widget', 'run_transform_map', 'register_event', 'create_update_set', 'switch_update_set',
  'complete_update_set', 'export_update_set', 'ensure_active_update_set', 'create_uib_component',
  'update_uib_component', 'create_uib_data_broker', 'clone_artifact', 'execute_background_script', 'execute_script',
  'retrieve_update_set', 'preview_retrieved_update_set', 'commit_retrieved_update_set', 'back_out_update_set',
];

/** Tools that write configuration items or relationships: WRITE_ENABLED=true and CMDB_WRITE_ENABLED=true. */
const CMDB_TOOLS = [
  'create_ci_relationship', 'create_business_service', 'cmdb_reconcile',
];

/** Test execution: ATF_ENABLED=true. */
const ATF_TOOLS = [
  'run_atf_suite',
];

/** Now Assist and AI reads: NOW_ASSIST_ENABLED=true. */
const AGENTIC_TOOLS = [
  'nlq_query', 'ai_search', 'categorize_incident', 'get_virtual_agent_topics', 'get_ms_copilot_topics',
  'get_pi_models', 'list_now_assist_skills', 'get_now_assist_skill', 'execute_playbook',
];

/** AI Agent Studio and Now Assist authoring: NOW_ASSIST_ENABLED=true and WRITE_ENABLED=true. */
const AGENTIC_WRITE_TOOLS = [
  'create_now_assist_skill', 'create_ai_agent', 'create_agentic_workflow', 'create_playbook',
];

/** Local ServiceNow SDK CLI, read-only commands: FLUENT_ENABLED=true. */
const FLUENT_TOOLS = ['fluent_validate', 'fluent_pack'];

/** SDK commands that change the local project or the instance: FLUENT_ENABLED=true and WRITE_ENABLED=true. */
const FLUENT_WRITE_TOOLS = [
  'fluent_init', 'fluent_build', 'fluent_install', 'fluent_download', 'fluent_transform', 'fluent_dependencies', 'fluent_cicd',
  // Claims global records into a global app (sys_claim) and rewrites them as local source.
  'fluent_move',
];

type TierRule = Tier[] | ((args: Record<string, unknown>) => Tier[]);

const TOOL_TIERS = new Map<string, TierRule>();
for (const n of WRITE_TOOLS) TOOL_TIERS.set(n, ['write']);
for (const n of SCRIPTING_TOOLS) TOOL_TIERS.set(n, ['scripting']);
for (const n of CMDB_TOOLS) TOOL_TIERS.set(n, ['cmdb']);
for (const n of ATF_TOOLS) TOOL_TIERS.set(n, ['atf']);
for (const n of AGENTIC_TOOLS) TOOL_TIERS.set(n, ['agentic']);
for (const n of AGENTIC_WRITE_TOOLS) TOOL_TIERS.set(n, ['agentic', 'write']);
for (const n of FLUENT_TOOLS) TOOL_TIERS.set(n, ['fluent']);
for (const n of FLUENT_WRITE_TOOLS) TOOL_TIERS.set(n, ['fluent', 'write']);
// Runs a script on the instance through the SDK.
TOOL_TIERS.set('fluent_exec', ['fluent', 'scripting']);

// Tests can carry server scripts.
TOOL_TIERS.set('create_atf_test', ['scripting', 'atf']);
TOOL_TIERS.set('add_atf_steps', ['scripting', 'atf']);

// Tools whose tier depends on what the call asks for.
TOOL_TIERS.set('test_now_assist_skill', ['agentic', 'scripting']);
// A batch of GETs is a read. Anything else is a write, and each sub-request is then checked on the wire.
TOOL_TIERS.set('batch_request', (args) => (Array.isArray(args['operations']) && batchHasWrites(args['operations'] as Array<{ method?: unknown }>) ? ['write'] : ['read']));
// Importing into a CMDB class is a CMDB write. Any other table is an ordinary write.
TOOL_TIERS.set('import_cmdb_data', (args) => (typeof args['table'] === 'string' && isCmdbTable(args['table']) ? ['cmdb'] : ['write']));
// status is a read, contain and restore change a live AI asset.
TOOL_TIERS.set('ai_kill_switch', (args) => (String(args['action'] ?? '') === 'status' ? ['read'] : ['write']));

/** Tiers a call to `name` needs. Tools generated by discover_table follow their verb. */
export function tiersFor(name: string, args: Record<string, unknown> = {}): Tier[] {
  const rule = TOOL_TIERS.get(name);
  if (rule) return typeof rule === 'function' ? rule(args) : rule;
  if (/^dynamic_(create|update|delete)_/.test(name)) return ['write'];
  return ['read'];
}

/** Tools whose fixed tier implies a write to the instance. */
const STATIC_WRITERS = new Set<string>([...WRITE_TOOLS, ...SCRIPTING_TOOLS, ...CMDB_TOOLS, ...AGENTIC_WRITE_TOOLS, ...FLUENT_WRITE_TOOLS, 'fluent_exec', 'test_now_assist_skill', 'import_cmdb_data']);

/** True when the tool is in the tier table at all (static or argument-dependent). */
export function hasDeclaredTier(name: string): boolean {
  return TOOL_TIERS.has(name);
}

// ─── Annotations and the destructive list ────────────────────────────────────
// One source for both the MCP tool annotations and the confirmation prompt in server.ts.

/** Tools that exist to say "not supported, use this instead". Read tier, read-only annotation, never confirmed. */
export const NOT_SUPPORTED_TOOLS = ['scan_vulnerabilities', 'ml_train_anomaly_detector', 'schedule_notification', 'rollback_deployment', 'create_solution_package', 'run_atf_test', 'run_security_playbook'];

const DESTRUCTIVE_PREFIX = /^(delete_|retire_|remove_|close_|cancel_|reject_|rollback_|revoke_|deactivate_|detach_)/;
const DESTRUCTIVE_NAMED = new Set([
  'commit_retrieved_update_set', 'back_out_update_set',
  'delete_record', 'delete_attachment', 'delete_system_property', 'delete_uib_page',
  'retire_asset', 'retire_knowledge_article', 'execute_background_script',
  'execute_script', 'send_emergency_broadcast', 'send_push_notification',
  // Run or overwrite at scale, or change who can do what.
  'run_fix_script', 'fluent_exec', 'fluent_move', 'bulk_set_properties', 'import_properties', 'grant_role',
  // Carries arbitrary sub-requests, DELETE included.
  'batch_request',
  'sn_mcp_delete_server', 'sn_mcp_remove_tool', 'sn_mcp_unregister_external_server', 'ai_kill_switch',
]);
/** Destructive by prefix, but only touch this server's own in-memory job list. */
const NOT_DESTRUCTIVE = new Set(['cancel_job']);
const WRITE_PREFIX = /^(create_|update_|add_|set_|order_|submit_|publish_|commit_|trigger_|fire_|run_|execute_|bulk_|import_|upload_|assign_|approve_|resolve_|complete_|move_|switch_|configure_|register_|clone_|schedule_|send_|track_|ensure_|provision_|preview_|reconcile_|scan_|train_|ml_train|grant_|recall_|advance_|copy_|resubmit_|push_|test_|attach_|cancel_|cmdb_reconcile|natural_language_update|export_update_set|dynamic_(create|update)_|fluent_(init|build|install|download|transform|dependencies|exec|cicd|move))/;
const IDEMPOTENT_PREFIX = /^(update_|set_|configure_|switch_|ensure_)/;
/** Reads that a write prefix would otherwise mislabel. */
const READ_ONLY_NAMED = new Set([
  'run_aggregate_query', 'preview_approval_routing', 'bulk_get_properties', 'preview_update_set',
  // Tools that only answer "not supported" (ServiceNow has no API for what the name says). They change nothing.
  ...NOT_SUPPORTED_TOOLS,
]);
/** Not read-only although no write prefix matches: they write local files, call a tool on the instance, or post a message. */
const WRITE_NAMED = new Set(['retrieve_update_set', 'pull_artifact', 'sn_mcp_call_tool', 'ask_otto', 'sn_a2a_send_message', 'sn_a2a_expose_agent', 'sn_mcp_activate_server', 'sn_mcp_create_server', 'sn_mcp_add_tool', 'sn_mcp_register_external_server']);

export interface ToolAnnotations { readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint: boolean }

/** Name-based default: tools whose real (non-dry-run) execution destroys data, runs code, or cannot be taken back. */
export function isDestructiveByName(name: string): boolean {
  if (NOT_DESTRUCTIVE.has(name) || READ_ONLY_NAMED.has(name)) return false;
  return DESTRUCTIVE_PREFIX.test(name) || DESTRUCTIVE_NAMED.has(name) || /^dynamic_delete_/.test(name);
}

export function toolAnnotations(name: string): ToolAnnotations {
  if (READ_ONLY_NAMED.has(name)) return { readOnlyHint: true, openWorldHint: true };
  if (isDestructiveByName(name)) {
    return { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };
  }
  if (WRITE_PREFIX.test(name) || WRITE_NAMED.has(name) || STATIC_WRITERS.has(name)) {
    return { readOnlyHint: false, destructiveHint: false, idempotentHint: IDEMPOTENT_PREFIX.test(name), openWorldHint: true };
  }
  return { readOnlyHint: true, openWorldHint: true };
}

/** Tools that implement dry_run. Everywhere else the argument has no effect, so a write that carries it is refused. */
export const DRY_RUN_TOOLS = new Set([
  'create_record', 'update_record', 'delete_record', 'natural_language_update', 'bulk_create_records',
  'import_properties', 'ml_train_incident_classifier', 'ml_train_change_risk', 'cmdb_reconcile', 'execute_playbook',
]);

/**
 * What to ask before a destructive call, or null when no confirmation is needed (a read, a dry run,
 * a batch with no writes). `instance` is the instance the call will really hit.
 */
export function confirmationPrompt(name: string, args: Record<string, unknown>, instance: string, destructive: boolean): string | null {
  if (!destructive || (args['dry_run'] && DRY_RUN_TOOLS.has(name))) return null;
  if (name === 'batch_request') {
    const ops = Array.isArray(args['operations']) ? (args['operations'] as Array<{ method?: unknown; url?: unknown }>) : [];
    const writes = ops.filter((o) => String(o?.method ?? 'GET').toUpperCase() !== 'GET');
    if (writes.length === 0) return null;
    const sample = writes.slice(0, 5).map((o) => `${String(o.method).toUpperCase()} ${String(o.url ?? '').slice(0, 80)}`).join('; ');
    return `Confirm batch_request with ${writes.length} write operation(s) on instance "${instance}": ${sample}${writes.length > 5 ? '; ...' : ''}. Writes in a batch cannot be undone.`;
  }
  if (name === 'ai_kill_switch' && String(args['action'] ?? '') === 'status') return null;
  const table = args['table'] !== undefined ? ` on table "${String(args['table'])}"` : '';
  // Name the record: sys_id, or whichever *_sys_id argument the tool uses for it.
  const idKey = args['sys_id'] ? 'sys_id' : Object.keys(args).find((k) => /(^|_)sys_id$/.test(k) && typeof args[k] === 'string' && args[k]);
  const id = idKey ? ` (${idKey} ${String(args[idKey]).slice(0, 64)})` : '';
  return `Confirm ${name}${table}${id} on instance "${instance}". This is a destructive write.`;
}
