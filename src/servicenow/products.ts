import { ServiceNowError } from '../utils/errors.js';

/**
 * Which ServiceNow product adds a table.
 *
 * ServiceNow answers "Invalid table sn_vul_entry" when the product behind a table is not installed.
 * That says nothing to the person asking, so the tool boundary turns it into the product and plugin
 * that are missing. Owners come from sys_db_object.sys_package on an instance that has them.
 */

interface Product {
  name: string;
  plugin: string;
}

const p = (name: string, plugin: string): Product => ({ name, plugin });

const FIELD_SERVICE = p('Field Service Management', 'com.snc.work_management');
const AGILE = p('Agile Development', 'com.snc.sdlc.scrum');
const PROJECTS = p('Project Portfolio Management', 'com.snc.project_management_v3');
const ON_CALL = p('On-Call Scheduling', 'com.snc.on_call_rotation');
const ASSESSMENTS = p('Assessments and Surveys', 'com.snc.assessment_core');
const CUSTOMER_SERVICE = p('Customer Service Management', 'sn_customerservice');
const PERFORMANCE_ANALYTICS = p('Performance Analytics', 'com.snc.pa');
const PLATFORM_ANALYTICS = p('Platform Analytics', 'com.snc.par.dashboards');
const DATA_FOUNDATION = p('CMDB Data Foundation Model', 'sn_cmdb_foundation');
const GEN_AI = p('Generative AI Controller', 'com.glide.one_extend');
const OTTO = p('Otto (Now Assist)', 'com.glide.cs.genai');
const GRAPH = p('Knowledge Graph', 'com.snc.db.graph');
const MCP_CLIENT = p('Model Context Protocol Client', 'sn_mcp_client');
const MCP_SERVER = p('Model Context Protocol Server', 'sn_mcp_server');

const TABLES: Record<string, Product> = {
  alm_license: p('Software Asset Management', 'com.snc.sams'),
  ast_contract: p('Contract Management', 'com.snc.contract_management'),
  customer_account: CUSTOMER_SERVICE,
  customer_contact: CUSTOMER_SERVICE,
  discovery_schedule: p('Discovery', 'com.snc.discovery.core'),
  dmn_demand: p('Demand Management', 'com.snc.demand_core'),
  em_event: p('Event Management', 'com.glideapp.itom.snac'),
  em_alert: p('Event Management', 'com.glideapp.itom.snac'),
  license_details: p('Subscription Management', 'com.snc.usage_admin.base'),
  subscription_entitlement: p('Subscription Management', 'sn_entitlement'),
  m2m_story_dependencies: AGILE,
  pm_program: p('Project Portfolio Management', 'com.snc.program_common'),
  service_offering: p('Service Portfolio Management', 'com.snc.service_portfolio_core'),
  sysauto_pa: PERFORMANCE_ANALYTICS,
  sys_agent_access_role_configuration: p('Identity Agent Security', 'com.glide.identity.agent.security'),
  sys_ai_record_activity: p('AI Record Activity', 'com.glide.ai_record_activity'),
  cmdb_ci_ai_model_deployment: DATA_FOUNDATION,
  cmdb_ci_appl_ai_application: DATA_FOUNDATION,
  cmdb_ci_function_ai: DATA_FOUNDATION,
  cmdb_ci_function_mcp: DATA_FOUNDATION,
  cmdb_mcp_product_model: DATA_FOUNDATION,
  sn_mcp_server: MCP_CLIENT,
  sn_mcp_execution_logs: MCP_CLIENT,
  sn_mcp_server_registry: MCP_SERVER,
  sn_mcp_tool_definition: MCP_SERVER,
  sn_mcp_usage_job_history: MCP_SERVER,
  wm_crew_member: p('Field Service Crew Operations', 'sn_fsm_crew'),
};

/** Tables of one product share a prefix. The longest match wins. */
const PREFIXES: Array<[string, Product]> = (
  [
    ['alm_ai_', DATA_FOUNDATION],
    ['alm_mcp_', DATA_FOUNDATION],
    ['asmt_', ASSESSMENTS],
    ['cmn_rota', ON_CALL],
    ['ml_', p('Predictive Intelligence', 'com.glide.platform_ml')],
    ['pa_', PERFORMANCE_ANALYTICS],
    ['par_', PLATFORM_ANALYTICS],
    ['pm_', PROJECTS],
    ['promin_', p('Process Mining', 'com.sn_process_optimization')],
    ['rm_', AGILE],
    ['sm_', p('Service Management Core', 'com.snc.service_management.core')],
    ['wm_', FIELD_SERVICE],
    ['sys_gen_ai_', GEN_AI],
    ['sys_generative_ai_', GEN_AI],
    ['sys_one_extend_', GEN_AI],
    ['sys_now_assist_', OTTO],
    ['sys_meta_graph', GRAPH],
    ['sn_ai_governance_', p('AI Control Tower', 'sn_ai_governance')],
    ['sn_aia_', p('Otto AI Agents', 'sn_aia')],
    ['sn_atf_tg_', p('ATF Test Generator and Cloud Runner', 'sn_atf_tg')],
    ['sn_audit_', p('GRC: Audit Management', 'com.sn_audit')],
    ['sn_awh_', p('AI Gateway', 'sn_awh_config')],
    ['sn_cmdb_ws_', p('CMDB Workspace', 'sn_cmdb_ws')],
    ['sn_compliance_', p('GRC: Policy and Compliance Management', 'sn_compliance')],
    ['sn_csm_pricing_', p('Price Management', 'sn_csm_pricing')],
    ['sn_customerservice_', CUSTOMER_SERVICE],
    ['sn_devops_', p('DevOps Change Velocity', 'sn_devops')],
    ['sn_doc_', p('Document Templates', 'sn_doc')],
    ['sn_getwell_', p('CMDB and CSDM Data Foundations Dashboards', 'sn_getwell')],
    ['sn_gf_', p('Goal Framework', 'sn_gf')],
    ['sn_grc_', p('GRC: Profiles', 'sn_grc')],
    ['sn_hr_core_', p('HR Service Delivery', 'sn_hr_core')],
    ['sn_hr_le_', p('HR Lifecycle Events', 'sn_hr_le')],
    ['sn_kg_', p('Knowledge Graph', 'sn_kg')],
    ['sn_nowassist_', p('AI Admin Hub (Now Assist)', 'sn_nowassist_admin')],
    ['sn_risk_', p('GRC: Risk Management', 'sn_risk')],
    ['sn_si_', p('Security Incident Response', 'sn_si')],
    ['sn_ti_', p('Threat Intelligence', 'sn_ti')],
    ['sn_vul_', p('Vulnerability Response', 'sn_vul')],
  ] as Array<[string, Product]>
).sort((a, b) => b[0].length - a[0].length);

/** The product that adds a table, or undefined for a platform table and for one we do not know. */
export function productForTable(table: string): Product | undefined {
  const t = table.toLowerCase();
  return TABLES[t] ?? PREFIXES.find(([prefix]) => t.startsWith(prefix))?.[1];
}

/** The table ServiceNow said does not exist, or undefined when the message is about something else. */
export function missingTable(error: unknown): string | undefined {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /\binvalid table:?\s+"?(?!name\b)([a-z][a-z0-9_]*)/i.exec(message)?.[1];
}

/** What to tell the person when a table is not there. */
export function missingTableMessage(table: string): string {
  const product = productForTable(table);
  return product
    ? `This needs the ${product.name} plugin (${product.plugin}), which isn't active on this instance. Nothing was read or changed in it. A ServiceNow admin can activate it, if your subscription includes it.`
    : `The table "${table}" does not exist on this instance. Check the name. If a ServiceNow product adds it, that product is not installed here.`;
}

/** Turn ServiceNow's bare "Invalid table x" into the product that is missing. Other errors pass through. */
export function explainMissingTable(error: unknown): unknown {
  const table = missingTable(error);
  if (!table) return error;
  // Our own check of a malformed name, and a tool that already named the product, stay as they are.
  if (error instanceof ServiceNowError && /^(PLUGIN_|VALIDATION_ERROR)/.test(error.code)) return error;
  return new ServiceNowError(missingTableMessage(table), productForTable(table) ? 'PLUGIN_NOT_ACTIVE' : 'TABLE_NOT_FOUND', { table });
}
