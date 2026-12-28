/**
 * The MCP `instructions` the server sends at initialize. Clients such as Claude Code put them in the
 * model's context, which is the only place a lean session can learn that most of the catalog sits
 * behind search_tools. Without this, an agent sees about 17 generic tools, hand-builds Table API
 * queries, and tells the user it cannot answer questions a dedicated tool answers (release and
 * advisory checks, record history, threat status).
 */
import { loadStandards } from './standards/index.js';
import { catalogSize, isLeanDiscovery } from './tools/index.js';

const EXAMPLES =
  'incidents, changes, problems, approvals, CMDB impact, record history (who changed what), release and ' +
  'security advisory checks, Vulnerability Response and KEV, HR, CSM, knowledge, flows, ATF, update sets and the ServiceNow SDK (Fluent)';

export function serverInstructions(): string {
  const size = catalogSize();
  const common =
    'Write, CMDB and scripting tools only run when the connection allows them. A refusal names the setting that is ' +
    'needed: report it to the user rather than working around it. Destructive tools ask the user to confirm first.' +
    (loadStandards()?.rules.length ? ' This team has its own naming and coding rules: call get_team_standards before you build or review anything, follow them and quote the rule ID.' : '');
  if (isLeanDiscovery()) {
    return (
      `NowAIKit connects you to ServiceNow. This connection lists only a small core of tools, but the full catalog has ${size} ` +
      `(${EXAMPLES}). Before you build queries by hand, or say something cannot be done, call search_tools with a few ` +
      'keywords. Then call the tool it finds: directly if it now appears in your tool list, otherwise through run_tool ' +
      'with the parameter names search_tools returns. ' + common
    );
  }
  return (
    `NowAIKit connects you to ServiceNow with ${size} tools (${EXAMPLES}). Prefer a dedicated tool over a hand-built ` +
    'query, for example get_record_history, get_release_info or get_threat_status. search_tools finds tools by keyword. ' + common
  );
}
