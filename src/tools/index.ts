/**
 * Tool Router: aggregates all domain tool modules and implements the
 * MCP_TOOL_PACKAGE role-based packaging system.
 *
 * Tool packages (set via MCP_TOOL_PACKAGE env var):
 *   full (default), service_desk, change_coordinator, knowledge_author,
 *   catalog_builder, system_administrator, platform_developer, itom_engineer,
 *   agile_manager, ai_developer, portal_developer, integration_engineer
 */
import { withDescriptions } from './descriptions.js';
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { explainMissingTable } from '../servicenow/products.js';
import { NOT_SUPPORTED_TOOLS, confirmationPrompt, toolAnnotations, type ToolAnnotations } from './tiers.js';
import { runGated } from './gate.js';
import { instanceManager } from '../servicenow/instances.js';
import { getDelegatedAuth, strictDelegationViolation } from '../utils/request-context.js';

// Core (existing 15 tools)
import { getCoreToolDefinitions, executeCoreToolCall } from './core.js';
import { getVisibilityToolDefinitions, executeVisibilityToolCall } from './visibility.js';
import { getGovernanceToolDefinitions, executeGovernanceToolCall } from './governance.js';
// ITSM
import { getIncidentToolDefinitions, executeIncidentToolCall } from './incident.js';
import { getProblemToolDefinitions, executeProblemToolCall } from './problem.js';
import { getChangeToolDefinitions, executeChangeToolCall } from './change.js';
import { getTaskToolDefinitions, executeTaskToolCall } from './task.js';
// Service Management
import { getKnowledgeToolDefinitions, executeKnowledgeToolCall } from './knowledge.js';
import { getCatalogToolDefinitions, executeCatalogToolCall } from './catalog.js';
// User / Group
import { getUserToolDefinitions, executeUserToolCall } from './user.js';
// Reporting & Analytics
import { getReportingToolDefinitions, executeReportingToolCall } from './reporting.js';
// ATF
import { getAtfToolDefinitions, executeAtfToolCall } from './atf.js';
// Now Assist / AI
import { getNowAssistToolDefinitions, executeNowAssistToolCall } from './now-assist.js';
// Scripting
import { getScriptToolDefinitions, executeScriptToolCall } from './script.js';
// Agile
import { getAgileToolDefinitions, executeAgileToolCall } from './agile.js';
// HR Service Delivery
import { getHrsdToolDefinitions, executeHrsdToolCall } from './hrsd.js';
// Customer Service Management
import { getCsmToolDefinitions, executeCsmToolCall } from './csm.js';
// Security Operations & GRC
import { getSecurityToolDefinitions, executeSecurityToolCall } from './security.js';
// Flow Designer & Process Automation
import { getFlowToolDefinitions, executeFlowToolCall } from './flow.js';
import { getDecisionToolDefinitions, executeDecisionToolCall } from './decision.js';
// Strategic Portfolio Management (SPM, formerly PPM): portfolios, programs, demands, goals, project tasks
import { getSpmToolDefinitions, executeSpmToolCall } from './spm.js';
// Bundled outcome tools: one call assembles related context (e.g. investigate_incident)
import { getBundleToolDefinitions, executeBundleToolCall } from './bundles.js';
// SLA/OLA, On-Call, Catalog fulfillment, Access admin, Surveys, GRC depth, Service portfolio, Platform ops, AI Agent execution
import { getSlaToolDefinitions, executeSlaToolCall } from './sla.js';
import { getOnCallToolDefinitions, executeOnCallToolCall } from './oncall.js';
import { getCatalogFulfillmentToolDefinitions, executeCatalogFulfillmentToolCall } from './catalog-fulfillment.js';
import { getAccessAdminToolDefinitions, executeAccessAdminToolCall } from './access-admin.js';
import { getSurveyToolDefinitions, executeSurveyToolCall } from './survey.js';
import { getGrcExtraToolDefinitions, executeGrcExtraToolCall } from './grc-extra.js';
import { getServicePortfolioToolDefinitions, executeServicePortfolioToolCall } from './service-portfolio.js';
import { getPlatformOpsToolDefinitions, executePlatformOpsToolCall } from './platform-ops.js';
import { getAiAgentExecToolDefinitions, executeAiAgentExecToolCall } from './ai-agent-exec.js';
// Parity with ServiceNow first-party MCP servers (Service Mapping, approvals/CPQ, HRSD/CSM, Now Assist)
import { getServiceMappingToolDefinitions, executeServiceMappingToolCall } from './service-mapping.js';
import { getApprovalsExtraToolDefinitions, executeApprovalsExtraToolCall } from './approvals-extra.js';
import { getSnParityToolDefinitions, executeSnParityToolCall } from './sn-parity.js';
// Service Portal & UI Builder
import { getPortalToolDefinitions, executePortalToolCall } from './portal.js';
// Integration (REST Messages, Transform Maps, Events)
import { getIntegrationToolDefinitions, executeIntegrationToolCall } from './integration.js';
// Notifications, Email, Attachments
import { getNotificationToolDefinitions, executeNotificationToolCall } from './notification.js';
// Performance Analytics & Data Quality
import { getPerformanceToolDefinitions, executePerformanceToolCall } from './performance.js';
// System Properties
import { getSysPropertiesToolDefinitions, executeSysPropertiesToolCall } from './sys-properties.js';
// Update Set management
import { getAtfAuthorToolDefinitions, executeAtfAuthorToolCall } from './atf-author.js';
import { getInstanceAuditToolDefinitions, executeInstanceAuditToolCall } from './instance-audit.js';
import { getCatalogTestToolDefinitions, executeCatalogTestToolCall } from './catalog-test.js';
import { getStandardsToolDefinitions, executeStandardsToolCall } from './standards.js';
import { standardsForCall } from '../standards/index.js';
import { getPromoteToolDefinitions, executePromoteToolCall } from './promote.js';
import { getUpdateSetToolDefinitions, executeUpdateSetToolCall } from './updateset.js';
// Virtual Agent authoring
import { getVaToolDefinitions, executeVaToolCall } from './va.js';
// IT Asset Management
import { getItamToolDefinitions, executeItamToolCall } from './itam.js';
import { getFsmToolDefinitions, executeFsmToolCall } from './fsm.js';
import { getCpqToolDefinitions, executeCpqToolCall } from './cpq.js';
// DevOps & pipeline tracking
import { getDevopsToolDefinitions, executeDevopsToolCall } from './devops.js';
// Scoped Application (App Studio)
import { getAppStudioToolDefinitions, executeAppStudioToolCall } from './app-studio.js';
// Machine Learning & Predictive Intelligence
import { getMlToolDefinitions, executeMlToolCall } from './ml.js';
// Workspace & UI Builder
import { getWorkspaceToolDefinitions, executeWorkspaceToolCall } from './workspace.js';
// Mobile
import { getMobileToolDefinitions, executeMobileToolCall } from './mobile.js';
// Deployment & Artifacts
import { getDeploymentToolDefinitions, executeDeploymentToolCall } from './deployment.js';
// Fluent / GlideQuery / Batch API
import { getFluentToolDefinitions, executeFluentToolCall } from './fluent.js';
// Interactive forms (MCP Apps)
import { getAppsToolDefinitions, getAppOnlyToolDefinitions, executeAppsToolCall } from './apps.js';
// ServiceNow Action Fabric (instance MCP servers + A2A agents)
import { getActionFabricToolDefinitions, executeActionFabricToolCall } from './action-fabric.js';
import { getSnMcpServersToolDefinitions, executeSnMcpServersToolCall } from './sn-mcp-servers.js';
import { getAiGatewayToolDefinitions, executeAiGatewayToolCall } from './ai-gateway.js';
// Otto AI Agent Studio parity + AI Control Tower / Knowledge Graph / Otto status
import { getAgentStudioToolDefinitions, executeAgentStudioToolCall } from './agent-studio.js';
import { getAiGovernanceToolDefinitions, executeAiGovernanceToolCall } from './ai-governance.js';
import { getOttoToolDefinitions, executeOttoToolCall } from './otto.js';
// AI model providers, runtime metrics, AI/MCP CIs, agent teams and strategies
import { getAiPlatformToolDefinitions, executeAiPlatformToolCall } from './ai-platform.js';
// Release info, Process Mining, ATF coverage, table operation trace, integration auth, CSDM health, MCP exposure
import { getPlatformInsightsToolDefinitions, executePlatformInsightsToolCall } from './platform-insights.js';
import { getRecordHistoryToolDefinitions, executeRecordHistoryToolCall } from './record-history.js';
// Named threats and CISA KEV compliance (Vulnerability Response)
import { getVrInsightsToolDefinitions, executeVrInsightsToolCall } from './vr-insights.js';
import { getDocsToolDefinitions, executeDocsToolCall } from './docs.js';
// Now Assist Skills
import { getNowAssistSkillsToolDefinitions, executeNowAssistSkillsToolCall } from './now-assist-skills.js';
// AI Agents & Agentic Workflows
import { getAiAgentsToolDefinitions, executeAiAgentsToolCall } from './ai-agents.js';
// CMDB Reconciliation (duplicates, orphans, stale)
import { getCmdbReconciliationToolDefinitions, executeCmdbReconciliationToolCall } from './cmdb-reconciliation.js';
// Orchestration (playbooks)
import { getOrchestrationToolDefinitions, executeOrchestrationToolCall } from './orchestration.js';
// Dynamic Schema Discovery
import { getDiscoveryToolDefinitions, executeDiscoveryToolCall, executeDynamicToolCall } from './discovery.js';
import { getImpactAnalysisToolDefinitions, executeImpactAnalysisToolCall } from './impact-analysis.js';
import { getLocalSyncToolDefinitions, executeLocalSyncToolCall } from './local-sync.js';
import { getVisualizationToolDefinitions, executeVisualizationToolCall } from './visualization.js';
import { dynamicToolTable, schemaCache } from './schema-cache.js';
// Background jobs for long-running tools (get_job, list_jobs, cancel_job)
import { getJobToolDefinitions, executeJobToolCall, isLongRunningTool, ASYNC_ARG_SCHEMA } from './jobs.js';
// Craft Sharing Protocol (CSP): read verified crafts, draft new ones (off unless configured)
import { getCspToolDefinitions, executeCspToolCall } from './csp.js';

// ─── Package Definitions ──────────────────────────────────────────────────────

const PACKAGE_TOOL_NAMES: Record<string, string[]> = {
  devops_engineer: [
    'query_records', 'get_record', 'check_visibility', 'get_table_schema', 'create_record', 'update_record', 'delete_record',
    'list_devops_pipelines', 'get_devops_pipeline', 'list_deployments', 'get_deployment',
    'create_devops_change', 'track_deployment', 'get_devops_insights',
    'create_update_set', 'switch_update_set', 'get_current_update_set', 'list_update_sets',
    'complete_update_set', 'preview_update_set', 'export_update_set', 'ensure_active_update_set',
    'get_change_request', 'create_change_request', 'list_change_requests',
    'get_job', 'list_jobs', 'cancel_job',
    // Moving an update set between instances
    'list_retrieved_update_sets', 'get_update_set_preview', 'retrieve_update_set', 'preview_retrieved_update_set', 'commit_retrieved_update_set', 'back_out_update_set',
    // The team's own naming and coding rules
    'get_team_standards', 'check_team_standards',
  ],
  itam_analyst: [
    'query_records', 'get_record',
    'list_assets', 'get_asset', 'create_asset', 'update_asset', 'retire_asset',
    'list_software_licenses', 'get_license_compliance', 'list_asset_contracts',
    'track_asset_lifecycle', 'get_license_optimization',
  ],
  portal_developer: [
    'query_records', 'get_record', 'check_visibility', 'get_table_schema', 'create_record', 'update_record', 'delete_record',
    'list_portals', 'get_portal', 'create_portal', 'list_portal_pages', 'get_portal_page', 'create_portal_page',
    'list_portal_widgets', 'get_portal_widget', 'create_portal_widget', 'update_portal_widget',
    'list_widget_instances',
    'list_ux_apps', 'get_ux_app', 'list_ux_pages',
    'list_portal_themes', 'get_portal_theme',
    'list_ui_policies', 'get_ui_policy', 'create_ui_policy',
    'list_ui_actions', 'get_ui_action', 'create_ui_action', 'update_ui_action',
    'list_client_scripts', 'get_client_script', 'create_client_script', 'update_client_script',
    'list_changesets', 'get_changeset', 'commit_changeset', 'publish_changeset',
  ],
  integration_engineer: [
    'query_records', 'get_record', 'check_visibility', 'get_table_schema', 'create_record', 'update_record', 'delete_record',
    'get_integration_auth_posture', 'get_mcp_exposure',
    'list_rest_messages', 'get_rest_message', 'list_rest_message_functions', 'create_rest_message',
    'list_transform_maps', 'get_transform_map', 'run_transform_map', 'list_transform_field_maps',
    'list_import_sets', 'get_import_set', 'create_import_set_row', 'list_data_sources',
    'list_event_registry', 'get_event_registry_entry', 'register_event', 'fire_event', 'list_event_log',
    'list_oauth_applications', 'list_credential_aliases',
    'list_changesets', 'get_changeset', 'commit_changeset', 'publish_changeset',
    'get_job', 'list_jobs', 'cancel_job',
  ],
  service_desk: [
    // Interactive forms (MCP Apps)
    'open_catalog_form', 'open_record_form', 'open_approvals',
    // Core read
    'query_records', 'get_record', 'get_user', 'get_group',
    // Incident full lifecycle
    'create_incident', 'get_incident', 'update_incident', 'resolve_incident', 'close_incident', 'add_work_note', 'add_comment',
    // Approvals
    'get_my_approvals', 'approve_request', 'reject_request',
    // Knowledge read
    'search_knowledge', 'get_knowledge_article', 'list_knowledge_bases',
    // SLA
    'get_sla_details', 'list_active_slas',
    // Tasks
    'get_task', 'list_my_tasks', 'complete_task',
    // Natural language
    'natural_language_search',
  ],
  change_coordinator: [
    // Interactive forms (MCP Apps)
    'open_record_form', 'open_approvals',
    'query_records', 'get_record', 'get_user', 'get_group',
    'create_change_request', 'get_change_request', 'update_change_request', 'list_change_requests', 'submit_change_for_approval', 'close_change_request',
    'get_my_approvals', 'approve_request', 'reject_request',
    'get_problem', 'list_change_requests',
    'search_cmdb_ci', 'get_cmdb_ci', 'list_relationships',
    'schedule_cab_meeting',
  ],
  knowledge_author: [
    'query_records', 'get_record', 'get_user',
    'list_knowledge_bases', 'search_knowledge', 'get_knowledge_article', 'create_knowledge_article', 'update_knowledge_article', 'publish_knowledge_article',
    'list_catalog_items', 'search_catalog', 'get_catalog_item',
    'retire_knowledge_article',
  ],
  catalog_builder: [
    // Interactive forms (MCP Apps)
    'open_catalog_form', 'open_approvals',
    'query_records', 'get_record', 'get_user',
    'list_catalog_items', 'search_catalog', 'get_catalog_item', 'create_catalog_item', 'update_catalog_item', 'order_catalog_item',
    'create_approval_rule',
    'list_users', 'list_groups',
    'create_catalog_variable', 'create_catalog_ui_policy',
    'test_catalog_order',
  ],
  system_administrator: [
    'query_records', 'get_record', 'check_visibility', 'get_user', 'get_group', 'get_table_schema', 'create_record', 'update_record', 'delete_record',
    'list_users', 'create_user', 'update_user', 'list_groups', 'create_group', 'update_group', 'add_user_to_group', 'remove_user_from_group',
    'list_reports', 'get_report', 'create_report', 'update_report', 'run_aggregate_query', 'trend_query', 'export_report_data', 'get_sys_log',
    'list_scheduled_jobs', 'get_scheduled_job', 'create_scheduled_job', 'update_scheduled_job', 'trigger_scheduled_job', 'list_job_run_history',
    'list_acls', 'get_acl', 'create_acl', 'update_acl',
    'list_notifications', 'get_notification', 'create_notification', 'update_notification',
    'list_email_logs', 'get_email_log',
    'list_attachments', 'get_attachment_metadata', 'read_attachment', 'copy_attachment', 'upload_attachment', 'delete_attachment',
    'check_table_completeness', 'get_table_record_count', 'compare_record_counts',
    'list_pa_indicators', 'get_pa_indicator', 'get_pa_scorecard', 'get_pa_time_series',
    'list_pa_dashboards', 'get_pa_dashboard', 'create_dashboard', 'update_dashboard', 'get_dashboard_migration_status',
    'create_pa_indicator', 'create_pa_breakdown',
    // Access control posture, release awareness, integration auth
    'get_acl_posture', 'get_release_info', 'get_integration_auth_posture', 'trace_table_operation',
    'list_oauth_applications', 'list_credential_aliases',
    'get_system_property', 'set_system_property', 'list_system_properties', 'search_system_properties',
    'bulk_get_properties', 'bulk_set_properties', 'list_property_categories',
    'get_current_update_set', 'list_update_sets',
    'create_update_set', 'switch_update_set', 'complete_update_set', 'preview_update_set', 'ensure_active_update_set',
    'create_scheduled_report', 'create_kpi', 'generate_report',
    // v4.0 additions
    'cmdb_find_duplicates', 'cmdb_find_orphans', 'cmdb_find_stale', 'cmdb_reconcile',
    'discover_table',
    // Instance Scan
    'list_scan_suites', 'get_instance_scan_findings', 'get_instance_scan_summary', 'run_instance_scan',
    // Background jobs for long-running tools
    'get_job', 'list_jobs', 'cancel_job',
    // Moving an update set between instances
    'list_retrieved_update_sets', 'get_update_set_preview', 'retrieve_update_set', 'preview_retrieved_update_set', 'commit_retrieved_update_set', 'back_out_update_set',
    // A look at the whole instance, and what is used
    'get_instance_audit', 'get_product_usage',
  ],
  platform_developer: [
    'query_records', 'get_record', 'check_visibility', 'get_table_schema', 'create_record', 'update_record', 'delete_record',
    'list_scoped_apps', 'get_scoped_app', 'create_scoped_app', 'update_scoped_app',
    'list_business_rules', 'get_business_rule', 'create_business_rule', 'update_business_rule',
    'list_script_includes', 'get_script_include', 'create_script_include', 'update_script_include',
    'list_client_scripts', 'get_client_script', 'create_client_script', 'update_client_script',
    'list_ui_policies', 'get_ui_policy', 'create_ui_policy',
    'list_ui_actions', 'get_ui_action', 'create_ui_action', 'update_ui_action',
    'list_acls', 'get_acl', 'create_acl', 'update_acl', 'get_acl_posture',
    'list_changesets', 'get_changeset', 'commit_changeset', 'publish_changeset',
    // What runs when, ATF code coverage and release awareness
    'trace_table_operation', 'get_atf_code_coverage', 'get_release_info',
    'list_atf_suites', 'get_atf_suite', 'run_atf_suite', 'list_atf_tests', 'get_atf_test', 'run_atf_test', 'get_atf_suite_result', 'list_atf_test_results', 'get_atf_failure_insight',
    'fluent_query', 'batch_request', 'execute_script', 'generate_report',
    // v4.0 Fluent SDK + discovery
    'fluent_explain', 'fluent_init', 'fluent_build', 'fluent_validate',
    // @servicenow/sdk 4.14 CLI coverage
    'fluent_install', 'fluent_download', 'fluent_transform', 'fluent_dependencies', 'fluent_pack', 'fluent_exec', 'fluent_cicd',
    // @servicenow/sdk 4.15: claim global records into a global app
    'fluent_move',
    // @servicenow/sdk 4.8 parity
    'fluent_sdk_query', 'fluent_version',
    'discover_table',
    // ServiceNow product documentation
    'search_servicenow_docs', 'fetch_servicenow_doc',
    // Instance Scan (best-practice checks before promoting work)
    'list_scan_suites', 'get_instance_scan_findings', 'get_instance_scan_summary', 'run_instance_scan',
    // Background jobs for long-running tools (ATF runs, SDK builds and CI/CD)
    'get_job', 'list_jobs', 'cancel_job',
    // Moving an update set between instances
    'list_retrieved_update_sets', 'get_update_set_preview', 'retrieve_update_set', 'preview_retrieved_update_set', 'commit_retrieved_update_set', 'back_out_update_set',
    // The team's own naming and coding rules
    'get_team_standards', 'check_team_standards',
    // Writing ATF tests, and trying a catalog item
    'list_atf_step_types', 'create_atf_test', 'add_atf_steps', 'test_catalog_order',
  ],
  itom_engineer: [
    'query_records', 'get_record', 'check_visibility', 'get_table_schema',
    'search_cmdb_ci', 'get_cmdb_ci', 'list_relationships', 'cmdb_health_dashboard', 'service_mapping_summary',
    'list_discovery_schedules', 'list_mid_servers', 'list_active_events',
    'run_aggregate_query', 'trend_query',
    'create_ci_relationship', 'cmdb_impact_analysis', 'run_discovery_scan',
    // v4.0 CMDB reconciliation
    'cmdb_find_duplicates', 'cmdb_find_orphans', 'cmdb_find_stale', 'cmdb_reconcile',
    'discover_table',
    // CSDM health and AI / MCP CIs
    'get_csdm_health', 'get_cmdb_data_foundations', 'list_ai_inventory_cis',
    // Background jobs for long-running tools (discovery scans, reconcile)
    'get_job', 'list_jobs', 'cancel_job',
  ],
  agile_manager: [
    'query_records', 'get_record', 'get_user',
    'create_story', 'update_story', 'list_stories',
    'create_epic', 'update_epic', 'list_epics',
    'create_scrum_task', 'update_scrum_task', 'list_scrum_tasks',
    'list_users',
  ],
  ai_developer: [
    // Otto front door, AI containment and access checks
    'ask_otto', 'ai_kill_switch', 'test_agent_access', 'list_ai_policies',
    // ServiceNow Action Fabric: instance MCP servers + A2A agents
    'sn_mcp_status', 'sn_mcp_list_servers', 'sn_mcp_list_tools', 'sn_mcp_call_tool', 'sn_mcp_activate_server',
    'sn_a2a_list_agents', 'sn_a2a_get_agent_card', 'sn_a2a_send_message', 'sn_a2a_get_task', 'sn_a2a_expose_agent',
    'sn_mcp_create_server', 'sn_mcp_delete_server', 'sn_mcp_add_tool', 'sn_mcp_remove_tool',
    'sn_mcp_list_registry', 'sn_mcp_register_external_server', 'sn_mcp_unregister_external_server',
    // Providers, runtime metrics, inventory, Agent Studio teams and strategies, exposure
    'get_ai_model_providers', 'get_ai_runtime_metrics', 'list_ai_inventory_cis', 'get_mcp_exposure', 'get_agent_access_matrix',
    'list_agent_teams', 'list_agent_strategies', 'list_external_agent_runs',
    'sn_mcp_domain_servers', 'sn_mcp_route_request', 'ai_gateway_status', 'ai_gateway_activity',
    // AI Agent Studio: an agent's tools, triggers, versions, memory, runs, traces and evaluations
    'list_agent_tools', 'attach_agent_tool', 'detach_agent_tool', 'list_agent_triggers', 'get_agent_versions', 'list_agent_memory',
    'list_ai_agent_executions', 'get_ai_agent_execution', 'get_agent_execution_trace', 'list_agent_use_cases',
    'list_agent_evaluations', 'get_evaluation_results', 'list_external_agents',
    // AI Control Tower: assets, approvals, usage, changes made by AI, knowledge graph and Otto channels
    'list_ai_assets', 'get_ai_asset', 'list_ai_approval_requests', 'get_ai_usage', 'list_ai_modified_records',
    'list_kg_context_configs', 'describe_kg_schema', 'list_otto_channels', 'get_otto_status',
    'query_records', 'get_record', 'check_visibility', 'natural_language_search', 'create_record', 'update_record', 'delete_record',
    'nlq_query', 'ai_search', 'categorize_incident',
    'get_virtual_agent_topics', 'get_ms_copilot_topics', 'get_pi_models',
    'search_knowledge', 'get_knowledge_article',
    'fluent_query', 'batch_request', 'execute_script', 'generate_report',
    'fluent_sdk_query', 'fluent_version',
    // v4.0 additions
    'create_now_assist_skill', 'list_now_assist_skills', 'get_now_assist_skill', 'test_now_assist_skill',
    'create_ai_agent', 'list_ai_agents', 'get_ai_agent', 'create_agentic_workflow',
    'create_playbook', 'execute_playbook', 'list_playbooks',
    'ml_similar_incidents', 'ml_auto_categorize',
    'discover_table',
    // ServiceNow product documentation
    'search_servicenow_docs', 'fetch_servicenow_doc',
    // Background jobs for long-running tools (playbooks, skill tests)
    'get_job', 'list_jobs', 'cancel_job',
  ],
};

// ─── All Tool Definitions ─────────────────────────────────────────────────────

const ALL_TOOLS = withDescriptions([
  ...getCoreToolDefinitions(),
  ...getVisibilityToolDefinitions(),
  ...getGovernanceToolDefinitions(),
  ...getIncidentToolDefinitions(),
  ...getProblemToolDefinitions(),
  ...getChangeToolDefinitions(),
  ...getTaskToolDefinitions(),
  ...getKnowledgeToolDefinitions(),
  ...getCatalogToolDefinitions(),
  ...getUserToolDefinitions(),
  ...getReportingToolDefinitions(),
  ...getAtfToolDefinitions(),
  ...getNowAssistToolDefinitions(),
  ...getScriptToolDefinitions(),
  ...getAgileToolDefinitions(),
  ...getHrsdToolDefinitions(),
  ...getCsmToolDefinitions(),
  ...getSecurityToolDefinitions(),
  ...getFlowToolDefinitions(),
  ...getDecisionToolDefinitions(),
  ...getSpmToolDefinitions(),
  ...getBundleToolDefinitions(),
  ...getSlaToolDefinitions(),
  ...getOnCallToolDefinitions(),
  ...getCatalogFulfillmentToolDefinitions(),
  ...getAccessAdminToolDefinitions(),
  ...getSurveyToolDefinitions(),
  ...getGrcExtraToolDefinitions(),
  ...getServicePortfolioToolDefinitions(),
  ...getPlatformOpsToolDefinitions(),
  ...getAiAgentExecToolDefinitions(),
  ...getServiceMappingToolDefinitions(),
  ...getApprovalsExtraToolDefinitions(),
  ...getSnParityToolDefinitions(),
  ...getPortalToolDefinitions(),
  ...getIntegrationToolDefinitions(),
  ...getNotificationToolDefinitions(),
  ...getPerformanceToolDefinitions(),
  ...getSysPropertiesToolDefinitions(),
  ...getUpdateSetToolDefinitions(),
  ...getPromoteToolDefinitions(),
  ...getAtfAuthorToolDefinitions(),
  ...getInstanceAuditToolDefinitions(),
  ...getCatalogTestToolDefinitions(),
  ...getStandardsToolDefinitions(),
  ...getVaToolDefinitions(),
  ...getItamToolDefinitions(),
  ...getFsmToolDefinitions(),
  ...getCpqToolDefinitions(),
  ...getDevopsToolDefinitions(),
  ...getAppStudioToolDefinitions(),
  ...getMlToolDefinitions(),
  ...getWorkspaceToolDefinitions(),
  ...getMobileToolDefinitions(),
  ...getDeploymentToolDefinitions(),
  ...getFluentToolDefinitions(),
  ...getAppsToolDefinitions(),
  ...getActionFabricToolDefinitions(),
  ...getSnMcpServersToolDefinitions(),
  ...getAiGatewayToolDefinitions(),
  ...getAgentStudioToolDefinitions(),
  ...getAiGovernanceToolDefinitions(),
  ...getOttoToolDefinitions(),
  ...getAiPlatformToolDefinitions(),
  ...getPlatformInsightsToolDefinitions(),
  ...getRecordHistoryToolDefinitions(),
  ...getVrInsightsToolDefinitions(),
  ...getDocsToolDefinitions(),
  ...getNowAssistSkillsToolDefinitions(),
  ...getAiAgentsToolDefinitions(),
  ...getCmdbReconciliationToolDefinitions(),
  ...getOrchestrationToolDefinitions(),
  ...getDiscoveryToolDefinitions(),
  ...getImpactAnalysisToolDefinitions(),
  ...getLocalSyncToolDefinitions(),
  ...getVisualizationToolDefinitions(),
  ...getJobToolDefinitions(),
  ...getCspToolDefinitions(),
]);

// ─── Dynamic tool discovery (search_tools) ──────────────────────────────────────

/**
 * Claude Code defers MCP tools behind its own tool search. In lean mode these two are the way to every
 * other tool, so they ask to be loaded upfront. Other clients ignore the key.
 * https://code.claude.com/docs/en/mcp (Mark a tool to load upfront or stay deferred)
 */
const loadUpfront = <T extends object>(tool: T) => ({ ...tool, _meta: { 'anthropic/alwaysLoad': true } });

const SEARCH_TOOLS_DEF = {
  name: 'search_tools',
  description: 'Search the full NowAIKit tool catalog (500+ tools) by keyword to discover the right tool without loading every definition. Returns matching tool names + descriptions ranked by relevance. Use this FIRST when you are unsure which tool to call. Especially useful with MCP_TOOL_DISCOVERY=lean, which exposes only a small core set plus this search.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Keywords to match against tool names and descriptions, e.g. "create incident", "cmdb health", "run atf"' },
      limit: { type: 'number', description: 'Max results to return (default 25)' },
    },
    required: ['query'],
  },
};

/**
 * Executor meta-tool: run ANY catalog tool by name. Paired with search_tools, this lets a lean
 * connection reach the full 500+ catalog on demand without advertising every definition, so
 * discovery is not a dead-end (search finds it, run_tool calls it). Capability guards (write,
 * scripting, cmdb, atf, ...) still apply because the call routes through the same tool handler.
 */
const RUN_TOOL_DEF = {
  name: 'run_tool',
  description: 'Execute a NowAIKit tool by name that is not directly exposed (lean mode). Find the exact name and its parameters with search_tools first, then call it here. Read tools always work; write/scripting/cmdb/atf tools need the connection to have that mode enabled.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Exact tool name to run, e.g. "get_table_record_count" or "run_aggregate_query"' },
      arguments: { type: 'object', description: 'Arguments object for that tool (its own inputSchema)' },
    },
    required: ['name'],
  },
};

/** A minimal always-available core set used when MCP_TOOL_DISCOVERY=lean. */
const LEAN_CORE_TOOL_NAMES = new Set([
  'search_tools', 'query_records', 'get_record', 'get_table_schema', 'get_mandatory_fields', 'validate_query',
  'create_record', 'update_record', 'delete_record', 'get_current_instance',
  'list_instances', 'switch_instance', 'natural_language_search',
  // Counting/aggregation is a fundamental read that query_records (Table API, no GROUP BY) can't do
  // without paging a whole result set. Keep these in the core so a lean connection can count/aggregate
  // in one call instead of being told to search for a tool it then can't invoke.
  'get_table_record_count', 'run_aggregate_query',
  // A long-running tool reached through run_tool can return a job_id; get_job must be callable to follow it.
  'get_job',
]);

/** Everyday ServiceNow words → the terms tool names and descriptions actually use. */
const SEARCH_SYNONYMS: Record<string, string[]> = {
  ticket: ['incident', 'task', 'request'],
  remediation: ['vulnerability', 'remediation'],
  blast: ['impact'],
  radius: ['impact'],
  depends: ['impact', 'relationship'],
  how_many: ['count', 'aggregate'],
  vul: ['vulnerability'],
  vit: ['vulnerability'],
  promote: ['retrieved', 'preview', 'commit'],
  standards: ['standards', 'validate'],
  conventions: ['standards'],
  stalled: ['audit', 'flow'],
  certificate: ['audit'],
  certificates: ['audit'],
  subscription: ['usage', 'license'],
  subscriptions: ['usage', 'license'],
  licence: ['license', 'usage'],
  licences: ['license', 'usage'],
  'zero-day': ['threat', 'vulnerability'],
  zeroday: ['threat', 'vulnerability'],
  visible: ['visibility'],
  readable: ['visibility'],
  empty: ['visibility'],
  preflight: ['visibility'],
  exploit: ['vulnerability', 'security'],
  tickets: ['incident', 'task', 'request'],
  rfc: ['change'],
  cr: ['change'],
  kb: ['knowledge', 'article'],
  ci: ['cmdb'],
  cis: ['cmdb'],
  ritm: ['request_item', 'catalog'],
  req: ['request', 'catalog'],
  order: ['catalog', 'order'],
  form: ['open_catalog_form', 'open_record_form', 'form'],
  approve: ['approval', 'approve'],
  approvals: ['approval'],
  sla: ['sla'],
  script: ['script', 'business_rule'],
  br: ['business_rule'],
  acl: ['acl'],
  otto: ['now_assist', 'ai_agent', 'otto'],
  agent: ['ai_agent', 'agent'],
  agents: ['ai_agent', 'agent'],
  mcp: ['sn_mcp'],
  a2a: ['sn_a2a'],
  sdk: ['fluent'],
  fluent: ['fluent'],
  upload: ['attachment', 'upload'],
  file: ['attachment'],
  user: ['user'],
  users: ['user'],
  count: ['count', 'record_count', 'aggregate'],
  chart: ['visualize', 'chart'],
  graph: ['visualize', 'kg'],
  llm: ['provider', 'model'],
  model: ['provider', 'model'],
  providers: ['provider'],
  dashboard: ['dashboard'],
  dashboards: ['dashboard'],
  analytics: ['dashboard', 'pa'],
  deny: ['acl', 'deny'],
  lifecycle: ['life', 'cycle', 'cmdb'],
  csdm: ['csdm', 'cmdb'],
  upgrade: ['release', 'upgrade'],
  release: ['release'],
  mining: ['process', 'mining'],
  coverage: ['coverage', 'atf'],
  trace: ['trace', 'operation'],
  basic: ['auth', 'basic'],
  oauth: ['auth', 'oauth'],
  teams: ['team', 'agent'],
  metrics: ['metrics', 'runtime'],
  cve: ['vulnerability', 'threat', 'cve'],
  changed: ['history', 'audit'],
  who: ['history'],
  audit: ['audit', 'history'],
  history: ['history'],
  changes: ['history', 'change'],
  kev: ['kev', 'vulnerability'],
  vuln: ['vulnerability'],
  zero: ['threat', 'vulnerability'],
  sir: ['security_incident'],
};

function searchTerms(query: string): string[] {
  const base = query.toLowerCase().split(/[\s,]+/).filter(Boolean);
  const out = new Set<string>();
  for (const term of base) {
    out.add(term);
    if (term.length > 3 && term.endsWith('s')) out.add(term.slice(0, -1)); // incidents → incident
    for (const syn of SEARCH_SYNONYMS[term] || []) out.add(syn);
    // Record numbers (VUL0019001, INC0010062, CHG0030001): also search on their prefix.
    const prefix = /^([a-z]{2,4})\d{4,}$/.exec(term)?.[1];
    if (prefix) {
      out.add(prefix);
      for (const syn of SEARCH_SYNONYMS[prefix] || []) out.add(syn);
    }
  }
  return [...out];
}

/** Search the full catalog by keyword, returning ranked matches. */
export function searchTools(query: string, limit = 25): Array<{ name: string; description: string; score: number }> {
  const terms = searchTerms(query);
  const countIntent = /\b(count|how many|number of|total)\b/i.test(query);
  const scored = ALL_TOOLS.filter(isAdvertised).map((t) => {
    const name = t.name.toLowerCase();
    const parts = name.split('_');
    const desc = (t.description || '').toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (name === term) score += 10;
      if (parts.includes(term)) score += 6;
      else if (name.includes(term)) score += 4;
      if (desc.includes(term)) score += 2;
    }
    // Counting questions ("count incidents", "how many changes") want a counting tool, not one
    // that merely mentions the table.
    if (countIntent && /(^|_)(count|aggregate)(_|$)/.test(name)) score += 10;
    return { name: t.name, description: t.description || '', score };
  }).filter((t) => t.score > 0);
  scored.sort((x, y) => y.score - x.score || x.name.length - y.name.length);
  return scored.slice(0, limit);
}

/**
 * The argument names of a catalog tool, required first, so a lean client that reaches the tool through
 * run_tool does not have to guess them (it only sees the name and description in search results).
 */
export function parameterSummary(name: string): { required: string[]; optional: string[] } | undefined {
  const tool = ALL_TOOLS.find((t) => t.name === name) as { inputSchema?: { properties?: Record<string, unknown>; required?: string[] } } | undefined;
  const props = Object.keys(tool?.inputSchema?.properties ?? {});
  if (!tool) return undefined;
  const required = (tool.inputSchema?.required ?? []).filter((p) => props.includes(p));
  return { required, optional: props.filter((p) => !required.includes(p)) };
}

/** How many tools the catalog offers (for the server instructions). */
export function catalogSize(): number {
  return ALL_TOOLS.filter(isAdvertised).length;
}

/** Any catalog tool by name (lean sessions call tools that search_tools added to their list). */
export function getCatalogTool(name: string) {
  const t = ALL_TOOLS.find((x) => x.name === name);
  return t ? withAnnotations(t) : undefined;
}

/**
 * A tool discover_table generated for one instance, by name. Lists and lookups are always scoped to an
 * instance host: on a shared server one customer's table names must never reach another.
 */
export function getDiscoveredTool(name: string, instanceHost: string) {
  const t = schemaCache.getGeneratedTool(name, instanceHost);
  return t ? withAnnotations(t) : undefined;
}

/** True for a name that only discover_table can create (dynamic_query_<table> and friends). */
export function isDiscoveredToolName(name: string): boolean {
  return dynamicToolTable(name) !== undefined;
}

const UNSUPPORTED = new Set(NOT_SUPPORTED_TOOLS);

/**
 * Tools that only answer "not supported, use this instead" stay callable, so a saved prompt or script
 * that names one still gets its answer, but they are not offered: an assistant should pick the tool
 * that does the work. NOWAIKIT_LIST_UNSUPPORTED_TOOLS=true lists them again.
 */
function isAdvertised(tool: { name: string }): boolean {
  return !UNSUPPORTED.has(tool.name) || process.env.NOWAIKIT_LIST_UNSUPPORTED_TOOLS === 'true';
}

/** True when the server runs with a reduced tool list that search_tools can grow at runtime. */
export function isLeanDiscovery(): boolean {
  return (process.env.MCP_TOOL_DISCOVERY || '').toLowerCase() === 'lean';
}

// ─── Public API ───────────────────────────────────────────────────────────────

// ─── MCP tool annotations (read/write/destructive hints) ─────────────────────
// Lets clients (Claude, Cursor, …) auto-approve safe reads and prompt before
// writes/deletes: makes NowAIKit's "read-only by default" promise machine-readable.
// The name rules and the tier table live in tiers.ts; a tool definition may also carry its own
// annotations, which win. isDestructiveTool() below is the single answer the confirmation prompt uses.
function withAnnotations<T extends { name: string; annotations?: unknown }>(tool: T): T {
  return withAsyncOption(tool.annotations ? tool : { ...tool, annotations: toolAnnotations(tool.name) });
}

/**
 * Long-running tools take an optional `async` argument and declare task support for 2025-11-25
 * clients (`execution.taskSupport`, a field the 2026-07-28 encoder drops on its own).
 */
function withAsyncOption<T extends { name: string }>(tool: T): T {
  if (!isLongRunningTool(tool.name)) return tool;
  const t = tool as T & { inputSchema?: { type?: string; properties?: Record<string, unknown> } };
  const schema = t.inputSchema ?? { type: 'object', properties: {} as Record<string, unknown> };
  if (schema.properties?.['async']) return tool;
  return {
    ...tool,
    inputSchema: { ...schema, properties: { ...(schema.properties || {}), async: ASYNC_ARG_SCHEMA } },
    execution: { taskSupport: 'optional' },
  };
}

/**
 * Extra tools for clients that render MCP Apps: the open_* view tools (so lean/core/package modes still
 * get the forms) plus the app-only tools the views call. Never duplicates a tool already listed.
 */
export function getAppToolsFor(listed: Array<{ name: string }>) {
  const have = new Set(listed.map((t) => t.name));
  return [...getAppsToolDefinitions(), ...getAppOnlyToolDefinitions()]
    .filter((t) => !have.has(t.name))
    .map(withAnnotations);
}

/**
 * The tools a connection lists. With `instanceHost`, the tools discover_table generated for that
 * instance are included; an MCP session adds only the ones it discovered itself (server.ts).
 */
export function getTools(options: { instanceHost?: string } = {}) {
  const generated = options.instanceHost ? schemaCache.getGeneratedTools(options.instanceHost) : [];
  return [...selectTools().filter(isAdvertised), ...generated].map(withAnnotations);
}

/** The tools a connection may call by name: what it lists, plus the ones that are no longer advertised. */
export function getCallableTools() {
  return selectTools().map(withAnnotations);
}

/** Apply MCP_TOOL_PACKAGE and MCP_TOOL_DISCOVERY to the catalog. */
function selectTools() {
  const packageName = (process.env.MCP_TOOL_PACKAGE || 'full').toLowerCase();
  const discovery = (process.env.MCP_TOOL_DISCOVERY || '').toLowerCase();

  // Core discovery mode: expose ONLY the small core set (record CRUD, schema,
  // natural-language search) and NOT the search_tools meta-tool. This is for hosts
  // that want a fast, deterministic toolset where the model calls a query/CRUD tool
  // directly instead of first searching the catalog: no extra discovery round-trip.
  // The core tools work on any table, so they cover most read/write/troubleshoot work.
  if (discovery === 'core') {
    return ALL_TOOLS.filter((t) => LEAN_CORE_TOOL_NAMES.has(t.name));
  }

  // Lean discovery mode: expose only a small core set + search_tools to keep
  // the tool list small; the model uses search_tools to find the rest.
  if (discovery === 'lean') {
    return [loadUpfront(SEARCH_TOOLS_DEF), loadUpfront(RUN_TOOL_DEF), ...ALL_TOOLS.filter((t) => LEAN_CORE_TOOL_NAMES.has(t.name))];
  }

  if (packageName === 'full') {
    return [SEARCH_TOOLS_DEF, ...ALL_TOOLS];
  }

  const allowed = PACKAGE_TOOL_NAMES[packageName];
  if (!allowed) {
    console.error(`[WARN] Unknown MCP_TOOL_PACKAGE "${packageName}". Using "full".`);
    return [SEARCH_TOOLS_DEF, ...ALL_TOOLS];
  }

  const allowedSet = new Set(allowed);
  return [SEARCH_TOOLS_DEF, ...ALL_TOOLS.filter(t => allowedSet.has(t.name))];
}

/** The annotations a tool is listed with: its own when it declares them, else the name rules. */
export function effectiveAnnotations(name: string): ToolAnnotations {
  const own = (ALL_TOOLS.find((t) => t.name === name) as { annotations?: ToolAnnotations } | undefined)?.annotations;
  return own ?? toolAnnotations(name);
}

/** The one destructive list: whatever is annotated destructiveHint. Used for the confirmation prompt. */
export function isDestructiveTool(name: string): boolean {
  return effectiveAnnotations(name).destructiveHint === true;
}

/**
 * The tool a call really runs and the arguments it runs with: run_tool is unwrapped, so every
 * check (tier, confirmation, audit) sees the target tool, not the wrapper.
 */
export function resolveToolCall(name: string, args: Record<string, any> = {}): { tool: string; args: Record<string, any>; viaRunTool: boolean } {
  if (name !== 'run_tool') return { tool: name, args: args || {}, viaRunTool: false };
  const inner = args && args.arguments && typeof args.arguments === 'object' ? (args.arguments as Record<string, any>) : {};
  return { tool: String(args?.name || '').trim(), args: inner, viaRunTool: true };
}

/**
 * The `instance` argument selects a configured instance for one call. A few tools have a field of
 * their own with that name (a survey instance sys_id): for those it is not a selector.
 */
export function instanceSelector(tool: string, args: Record<string, any> | undefined): string | undefined {
  const v = args?.['instance'];
  if (typeof v !== 'string' || !v.trim()) return undefined;
  const def = (ALL_TOOLS.find((t) => t.name === tool) ?? (isDiscoveredToolName(tool) ? schemaCache.getGeneratedTools().find((t) => t.name === tool) : undefined)) as
    { inputSchema?: { properties?: Record<string, unknown> } } | undefined;
  if (def?.inputSchema?.properties && 'instance' in def.inputSchema.properties) return undefined;
  return v.trim();
}

/** Name of the configured instance a call selects through its `instance` argument, if any. */
export function selectedInstance(name: string, args: Record<string, any> | undefined): string | undefined {
  const call = resolveToolCall(name, args || {});
  return (call.viaRunTool ? instanceSelector(call.tool, call.args) : undefined) ?? instanceSelector(name, args);
}

/** A playbook that really runs asks once, naming its destructive steps. */
function playbookConfirmation(args: Record<string, any>, instanceName: string): string | null {
  if (args.dry_run !== false) return null;
  const steps: Array<{ tool_name?: unknown; args_template?: unknown }> = Array.isArray(args.playbook?.steps) ? args.playbook.steps : [];
  const destructive = steps
    .map((s) => resolveToolCall(String(s?.tool_name ?? ''), (s?.args_template && typeof s.args_template === 'object' ? s.args_template : {}) as Record<string, any>))
    .filter((c) => c.tool === 'execute_playbook' ? playbookConfirmation(c.args, instanceName) : confirmationPrompt(c.tool, c.args, instanceName, isDestructiveTool(c.tool)));
  if (!destructive.length) return null;
  const sample = destructive.slice(0, 5).map((c) => `${c.tool}${c.args.table ? ` on ${String(c.args.table)}` : ''}`).join('; ');
  return `Confirm execute_playbook on instance "${instanceName}": ${destructive.length} of its ${steps.length} step(s) are destructive: ${sample}${destructive.length > 5 ? '; ...' : ''}.`;
}

/**
 * Text of the confirmation to show before a destructive call, or null when none is needed. Works on
 * the real target of the call (run_tool unwrapped) and names the instance it will really hit.
 */
export function destructiveConfirmation(name: string, args: Record<string, any>, instanceName: string): string | null {
  const call = resolveToolCall(name, args);
  if (!call.tool) return null;
  if (call.tool === 'execute_playbook') return playbookConfirmation(call.args, instanceName);
  return confirmationPrompt(call.tool, call.args, instanceName, isDestructiveTool(call.tool));
}

/**
 * Rules that come from the request's delegated identity. They run here, not only at the MCP entry
 * point, so a tool reached through run_tool, a playbook, REST or A2A gets the same answer.
 */
function assertRequestMayRun(tool: string): void {
  const violation = strictDelegationViolation(tool);
  if (violation === 'DELEGATION_REQUIRED') {
    throw new ServiceNowError('Delegation required: strict delegated-auth mode is on, so every tool call must carry a valid delegated token.', 'DELEGATION_REQUIRED');
  }
  const delegated = getDelegatedAuth();
  // compare_instances reads two server-configured instances with their stored credentials, never as the caller.
  if (violation === 'DELEGATION_INCOMPATIBLE_TOOL' || (delegated?.bearerToken && tool === 'compare_instances')) {
    throw new ServiceNowError(`Tool "${tool}" is unavailable for a delegated request: it operates on server-configured instances, not the caller's own.`, 'DELEGATION_INCOMPATIBLE_TOOL');
  }
  const pkg = delegated?.toolPackage?.toLowerCase();
  if (!pkg || pkg === 'full' || tool === 'run_tool' || tool === 'search_tools') return;
  const allowed = PACKAGE_TOOL_NAMES[pkg];
  if (!allowed) throw new ServiceNowError(`Unknown tool package "${pkg}" in x-nowaikit-tool-package.`, 'INVALID_REQUEST');
  if (!allowed.includes(tool) && !getAppToolsFor([]).some((t) => t.name === tool)) {
    throw new ServiceNowError(`Tool "${tool}" is not in the "${pkg}" tool package this request is limited to.`, 'TOOL_NOT_IN_PACKAGE');
  }
}

export async function executeTool(
  client: ServiceNowClient,
  name: string,
  args: Record<string, any>
): Promise<any> {
  assertRequestMayRun(name);
  // Meta-tool: execute any catalog tool by name (lets lean connections reach the full catalog).
  if (name === 'run_tool') {
    const target = String(args.name || '').trim();
    if (!target) throw new ServiceNowError('run_tool requires a "name" (the tool to run). Use search_tools to find it.', 'INVALID_REQUEST');
    if (target === 'run_tool' || target === 'search_tools') throw new ServiceNowError(`run_tool cannot call the meta-tool "${target}".`, 'INVALID_REQUEST');
    // A generated tool that is not (or no longer) discovered on this instance is refused by its own handler.
    if (!ALL_TOOLS.some((t) => t.name === target) && !isDiscoveredToolName(target)) {
      const near = searchTools(target, 5).map((m) => m.name);
      throw new ServiceNowError(`Unknown tool "${target}".${near.length ? ` Did you mean: ${near.join(', ')}?` : ' Use search_tools to find the right name.'}`, 'INVALID_REQUEST');
    }
    assertRequestMayRun(target);
    const inner = (args.arguments && typeof args.arguments === 'object') ? args.arguments as Record<string, any> : {};
    // An `instance` inside the inner arguments selects the instance, exactly as it does on a direct
    // call. Without this the call would quietly run against whatever instance is current.
    const selected = instanceSelector(target, inner);
    let targetClient = client;
    if (selected && !getDelegatedAuth()?.bearerToken) {
      const wanted = instanceManager.info(selected);
      if (!wanted) throw new ServiceNowError(`Unknown instance "${selected}". Available: ${instanceManager.listNames().join(', ')}`, 'INVALID_REQUEST');
      if (wanted.name !== client.instanceName) targetClient = instanceManager.getClient(wanted.name);
    }
    return runGated(targetClient, target, inner, () => dispatchChecked(targetClient, target, inner), 'run_tool');
  }

  // Meta-tool: catalog search (operates on the registry, not the instance).
  if (name === 'search_tools') {
    const matches = searchTools(String(args.query || ''), typeof args.limit === 'number' ? args.limit : 25);
    return {
      query: args.query,
      count: matches.length,
      tools: matches.map(({ name, description }) => ({ name, description, parameters: parameterSummary(name) })),
      hint: matches.length === 0 ? 'No tools matched. Try broader keywords.' : 'Call the tool directly if it is exposed, otherwise run it via run_tool { name, arguments } (lean mode), using the parameter names listed.',
    };
  }

  // Every other tool goes through the central gate: per-instance tier check before dispatch, the
  // write gate on everything it sends, and one audit entry for anything that writes.
  return runGated(client, name, args || {}, () => dispatchChecked(client, name, args || {}));
}

/** Run a tool, and when it saved something that breaks a team standard, say which rule. */
async function dispatchChecked(client: ServiceNowClient, name: string, args: Record<string, any>): Promise<any> {
  const result = await dispatchTool(client, name, args).catch((error: unknown) => { throw explainMissingTable(error); });
  const broken = standardsForCall(name, args);
  return broken.length && result && typeof result === 'object' && !Array.isArray(result) ? { ...result, team_standards_broken: broken } : result;
}

/** Route a call to its domain handler. Only executeTool calls this, always inside the gate. */
async function dispatchTool(
  client: ServiceNowClient,
  name: string,
  args: Record<string, any>
): Promise<any> {
  // Try each domain handler in order; first non-null result wins
  const handlers = [
    () => executeJobToolCall(client, name, args),
    () => executeCoreToolCall(client, name, args),
    () => executeVisibilityToolCall(client, name, args),
    () => executeGovernanceToolCall(client, name, args),
    () => executeIncidentToolCall(client, name, args),
    () => executeProblemToolCall(client, name, args),
    () => executeChangeToolCall(client, name, args),
    () => executeTaskToolCall(client, name, args),
    () => executeKnowledgeToolCall(client, name, args),
    () => executeCatalogToolCall(client, name, args),
    () => executeUserToolCall(client, name, args),
    () => executeReportingToolCall(client, name, args),
    () => executeAtfToolCall(client, name, args),
    () => executeNowAssistToolCall(client, name, args),
    () => executeScriptToolCall(client, name, args),
    () => executeAgileToolCall(client, name, args),
    () => executeHrsdToolCall(client, name, args),
    () => executeCsmToolCall(client, name, args),
    () => executeSecurityToolCall(client, name, args),
    () => executeFlowToolCall(client, name, args),
    () => executeDecisionToolCall(client, name, args),
    () => executeSpmToolCall(client, name, args),
    () => executeBundleToolCall(client, name, args),
    () => executeSlaToolCall(client, name, args),
    () => executeOnCallToolCall(client, name, args),
    () => executeCatalogFulfillmentToolCall(client, name, args),
    () => executeAccessAdminToolCall(client, name, args),
    () => executeSurveyToolCall(client, name, args),
    () => executeGrcExtraToolCall(client, name, args),
    () => executeServicePortfolioToolCall(client, name, args),
    () => executePlatformOpsToolCall(client, name, args),
    () => executeAiAgentExecToolCall(client, name, args),
    () => executeServiceMappingToolCall(client, name, args),
    () => executeApprovalsExtraToolCall(client, name, args),
    () => executeSnParityToolCall(client, name, args),
    () => executePortalToolCall(client, name, args),
    () => executeIntegrationToolCall(client, name, args),
    () => executeNotificationToolCall(client, name, args),
    () => executePerformanceToolCall(client, name, args),
    () => executeSysPropertiesToolCall(client, name, args),
    () => executeUpdateSetToolCall(client, name, args),
    () => executePromoteToolCall(client, name, args),
    () => executeAtfAuthorToolCall(client, name, args),
    () => executeInstanceAuditToolCall(client, name, args),
    () => executeCatalogTestToolCall(client, name, args),
    () => executeStandardsToolCall(client, name, args),
    () => executeVaToolCall(client, name, args),
    () => executeItamToolCall(client, name, args),
    () => executeFsmToolCall(client, name, args),
    () => executeCpqToolCall(client, name, args),
    () => executeDevopsToolCall(client, name, args),
    () => executeAppStudioToolCall(client, name, args),
    () => executeMlToolCall(client, name, args),
    () => executeWorkspaceToolCall(client, name, args),
    () => executeMobileToolCall(client, name, args),
    () => executeDeploymentToolCall(client, name, args),
    () => executeFluentToolCall(client, name, args),
    () => executeAppsToolCall(client, name, args),
    () => executeActionFabricToolCall(client, name, args),
    () => executeSnMcpServersToolCall(client, name, args),
    () => executeAiGatewayToolCall(client, name, args),
    () => executeAgentStudioToolCall(client, name, args),
    () => executeAiGovernanceToolCall(client, name, args),
    () => executeOttoToolCall(client, name, args),
    () => executeAiPlatformToolCall(client, name, args),
    () => executePlatformInsightsToolCall(client, name, args),
    () => executeRecordHistoryToolCall(client, name, args),
    () => executeVrInsightsToolCall(client, name, args),
    () => executeDocsToolCall(name, args),
    () => executeCspToolCall(name, args),
    () => executeNowAssistSkillsToolCall(client, name, args),
    () => executeAiAgentsToolCall(client, name, args),
    () => executeCmdbReconciliationToolCall(client, name, args),
    () => executeOrchestrationToolCall(client, name, args),
    () => executeImpactAnalysisToolCall(client, name, args),
    () => executeLocalSyncToolCall(client, name, args),
    () => executeVisualizationToolCall(client, name, args),
    () => executeDiscoveryToolCall(client, name, args),
    () => executeDynamicToolCall(client, name, args),
  ];

  for (const handler of handlers) {
    const result = await handler();
    if (result !== null) return result;
  }

  throw new ServiceNowError(`Unknown tool: ${name}`, 'UNKNOWN_TOOL');
}
