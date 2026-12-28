/**
 * Table classifier for the write gate.
 *
 * A write is judged by the table it lands on, not by the name of the tool that sent it, so the
 * generic record tools, batch_request, import tools and push_artifact cannot be used to reach a
 * table that a dedicated tool would have refused.
 */

/**
 * Tables whose records are server-side or client-side code, or whose records decide what code may
 * do (ACLs). Any write to them needs the scripting tier.
 */
const SCRIPT_TABLES = new Set<string>([
  'sys_script', 'sys_script_include', 'sys_script_client', 'sys_script_fix', 'sys_script_email',
  'sys_script_validator', 'sys_script_ajax', 'sysauto_script', 'sys_ui_action', 'sys_ui_script',
  'sys_ui_page', 'sys_ui_macro', 'sys_ui_policy', 'sys_ui_context_menu', 'sys_processor',
  'sys_ws_operation', 'sys_ws_definition', 'sys_web_service', 'sys_transform_script',
  'sys_transform_entry', 'sysevent_script_action', 'sys_security_acl', 'sys_security_acl_role', 'sys_installation_exit',
  'sys_relationship', 'sp_widget', 'sp_angular_provider', 'sp_header_footer', 'sp_css', 'sp_js_include',
  'sys_ux_client_script', 'sys_ux_macroponent', 'sys_ux_data_broker_transform',
  'sys_hub_action_type_definition', 'catalog_script_client', 'ecc_agent_script_include',
  'sys_rest_message_fn_script', 'sys_data_policy_script', 'sys_flow_script', 'sys_variable_script',
  // Values of ATF and flow step inputs, test scripts included.
  'sys_variable_value',
]);

/** Field names that hold code on tables that are not code-only (notifications, catalog policies, ...). */
const SCRIPT_FIELD = /^(script|.*_script|script_.*|advanced_condition|condition_script|client_script_v2|processing_script|operation_script|calculation)$/i;

export function isScriptTable(table: string): boolean {
  return SCRIPT_TABLES.has(table.toLowerCase());
}

/** The first field in a write payload that carries code, if any. */
export function scriptFieldIn(fields: Record<string, unknown> | undefined, table = ''): string | undefined {
  if (!fields) return undefined;
  for (const [k, v] of Object.entries(fields)) {
    if (SCRIPT_FIELD.test(k) && v !== undefined && v !== null && String(v).trim() !== '') return k;
    // Values that run as code although the field is a plain one: scripted defaults, mail scripts.
    if (/^sys_dictionary/i.test(table) && k.toLowerCase() === 'default_value' && /^\s*javascript:/i.test(String(v ?? ''))) return k;
    if (/^sysevent_email/i.test(table) && /<\s*mail_script/i.test(String(v ?? ''))) return k;
  }
  return undefined;
}

/** CMDB classes and relationships: cmdb, cmdb_ci, cmdb_ci_*, cmdb_rel_*. */
export function isCmdbTable(table: string): boolean {
  const t = table.toLowerCase();
  return t === 'cmdb' || t.startsWith('cmdb_');
}

/** One strict rule for table names everywhere: a letter, then letters, digits and underscores, 80 chars at most. */
export const TABLE_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,79}$/;

export function isValidTableName(table: unknown): boolean {
  return typeof table === 'string' && TABLE_NAME_PATTERN.test(table);
}
