/**
 * Public entry point for building MCP App views on top of NowAIKit: `import ... from 'nowaikit/apps'`.
 *
 * This is the stable surface for third-party views. Everything else under dist/ is internal and can
 * change in any release. Tool calls made through executeAppsToolCall go through the same central gate
 * as any NowAIKit tool call (per-instance permission tiers, the write gate and the audit log), so a
 * custom view cannot do more than the connection it runs on is allowed to do.
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { executeTool } from '../tools/index.js';
import { getAppsToolDefinitions, getAppOnlyToolDefinitions } from '../tools/apps.js';

export {
  UI_EXTENSION, APP_MIME_TYPE, CATALOG_FORM_URI, RECORD_FORM_URI, APPROVALS_URI, WORKSPACE_URI,
  ANTIGRAVITY_UI_KEY, OPEN_FROM_HOST_ENTRYPOINTS, APP_ONLY_TOOL_META,
  getAppResources, readAppResource, isAppResourceUri, clientSupportsApps, viewToolMeta, antigravityEntrypoints,
} from './index.js';
export { BRIDGE_JS, BASE_CSS } from './bridge.js';
export { getAppsToolDefinitions, getAppOnlyToolDefinitions } from '../tools/apps.js';
export { isWriteEnabled } from '../utils/permissions.js';
export { instanceManager } from '../servicenow/instances.js';
export {
  CURATED_TABLES, WS_PRESET_LABELS, presetQuery, presetsFor, sanitizeSearch, isValidTable, isValidSysId,
} from './workspace-model.js';
export type { ServiceNowClient } from '../servicenow/client.js';

/** Names of the NowAIKit view tools (open_*) and the app-only tools their views call (app_*). */
export function appToolNames(): string[] {
  return [...getAppsToolDefinitions(), ...getAppOnlyToolDefinitions()].map((t) => t.name);
}

/**
 * Run one of the NowAIKit view or app-only tools (open_workspace, app_query_records, app_save_record, ...)
 * through the central gate. Rejects any other tool name. Get a client with instanceManager.getClient().
 */
export async function executeAppsToolCall(client: ServiceNowClient, name: string, args: Record<string, any> = {}): Promise<any> {
  if (!appToolNames().includes(name)) {
    throw new ServiceNowError(`"${name}" is not a NowAIKit app tool. Use one of: ${appToolNames().join(', ')}`, 'INVALID_REQUEST');
  }
  return executeTool(client, name, args);
}
