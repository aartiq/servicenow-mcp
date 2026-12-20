# Changelog

All notable changes to this project will be documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

## [5.3.0] - 2026-12-20

NowAIKit 5.3 brings field service and CPQ price book tools, a records workspace in the chat, Craft
Sharing Protocol support, MCP events and opt-in write confirmation. It also ships as a plugin for Claude
Code, Codex, Cursor, VS Code, Gemini CLI, Antigravity and other AI tools. Nothing you rely on stops
working. Read [docs/RELEASE-5.3.md](docs/RELEASE-5.3.md) for the two changes worth knowing about
before you update.

### Added
- **ServiceNow's domain MCP servers and AI Gateway.** `sn_mcp_domain_servers` finds the ITSM, CMDB,
  ITOM and SPM MCP server apps on an instance and checks each one is usable, with a fix for every gap.
  `sn_mcp_route_request` sends a request to the right ServiceNow server and tool. `ai_gateway_status`
  and `ai_gateway_activity` show AI Gateway settings, governed servers, policies and traffic. See
  [docs/NOW_ASSIST.md](docs/NOW_ASSIST.md).
- **Field service and price books.** Eight `fsm_*` tools for dispatchers and FSM admins: work at risk
  of breaching, technician capacity, visit prep with asset history, parts, mobile sync diagnostics, and
  safe dispatch and status changes. Five `cpq_*` tools preview a price list change with every
  dependent record and apply it with a rollback list. New `/fsm-triage` and `/cpq-price-book-change`
  capabilities and two matching skills. See [docs/FIELD_SERVICE.md](docs/FIELD_SERVICE.md).
- **Records workspace.** `open_workspace` shows a records list in the chat (or the Antigravity side
  panel) with a table picker, presets, search, sorting and paging, and opens rows in the record form.
  Third-party views can build on the new `nowaikit/apps` entry point, which goes through the same
  permission checks and audit log.
- **Craft Sharing Protocol.** `find_crafts` and `get_craft` read verified crafts from file or GitHub
  stores, and `propose_craft` drafts a new one from a fix with instance names, sys_ids and secrets
  stripped. It never publishes. Off until you configure a store. See [docs/CSP.md](docs/CSP.md).
- **Events.** Clients that support the MCP Events extension can watch for incident and change updates
  and new approvals (`events/list`, `events/poll`), each read with the user's own access. See
  [docs/EVENTS.md](docs/EVENTS.md).
- **Opt-in write confirmation.** `NOWAIKIT_CONFIRM_WRITES=production` (or `always`) and
  `NOWAIKIT_PROTECTED_TABLES` make risky writes wait for a yes: a prompt in clients that support it,
  or a one-time `confirm_token` bound to the exact call. Off by default.
- **Plugins for your AI tool.** NowAIKit now ships as a plugin, with its skills, for Claude Code,
  Codex, Cursor, VS Code and the GitHub Copilot CLI, Gemini CLI, Antigravity, Kiro, Cline and
  Continue. Add the marketplace straight from this repo (for example
  `/plugin marketplace add aartiq/servicenow-mcp` in Claude Code). Every package runs in lean mode.
  See "Install as a plugin" in the README.
- **ServiceNow SDK 4.15 settings.** `connect_timeout` on `fluent_init`, `fluent_transform` and
  `fluent_download`, `timeout` on `fluent_init`, proxy support through `HTTPS_PROXY`, and credential
  keys from the environment for headless hosts (`fluent_version` reports which is in use).

### Changed
- **Newer default models.** The desktop app, the setup wizard and direct mode now default to
  `claude-opus-5-5`, `gpt-6.3-astra` and `gemini-4-carbon`. A saved model the provider has retired
  falls back to the new default instead of failing.
- **VS Code setup.** `nowaikit setup` writes VS Code's current Copilot config,
  `~/.copilot/mcp-config.json`, as well as the older profile `mcp.json`.
- **Clearer tool descriptions.** Tools that are easy to confuse (list, get and search versions, incident
  and problem, HR and customer cases) now say which sibling to use instead. Tool names are unchanged.

## [5.2.0] - 2026-12-20

NowAIKit 5.2 adds record history, ServiceNow SDK 4.15.0 with `fluent_move`, release and advisory
awareness, and skills served over MCP. It also puts every tool call through one security gate. Some of
that changes behaviour you may rely on, so read "Upgrading from 5.1" in the README before you update.

### Added
- **Record history.** `get_record_history` shows who changed which field on a record, when, and from
  what to what, with work notes and comments. Look a record up by sys_id or number and narrow it by
  field, user or date.
- **ServiceNow SDK 4.15.0 and `fluent_move`.** `fluent_move` claims existing global records (business
  rules, script includes, ACLs and other metadata) into a global Fluent app with `now-sdk move`. It
  checks the sys_ids and the project before it asks for confirmation, and runs as a background job.
  4.15.0 is now the recommended SDK. Older versions keep working, with a warning.
- **Release and advisory awareness.** `get_release_info` and `nowaikit doctor` treat Brazil as the
  current family, list the Brazil Patch 3 behaviour changes with a live count of what they touch on your
  instance, read the patch letter and week from the build tag, and check your build against the fixed
  builds for CVE-2026-138442 (KB3241765).
- **Skills over MCP.** The NowAIKit skills (incident triage, change risk review, ACL audit, upgrade
  readiness and the rest) are served through the MCP Skills extension, so clients that support it list
  them with no extra install. `NOWAIKIT_MCP_SKILLS=false` turns this off and `NOWAIKIT_SKILLS_DIR` serves
  your own folder.
- **Server instructions.** The server now tells the client what it can do. In lean mode that includes
  the fact that most of the catalog is reached through `search_tools`, which now lists each tool's
  parameter names as well.
- **Corporate proxies.** `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY` are honoured, and `nowaikit doctor`
  shows whether a proxy was applied.
- **Newer models** in the desktop app and setup pickers: `gpt-6.3-astra` and `gemini-helium`. Defaults
  are unchanged.

### Changed
- **Interactive forms follow MCP Apps 2.2.0.** They declare their display modes, the catalog form keeps
  what you typed if the host reloads it (never password fields), and hosts can open My approvals from
  their own UI.
- **The server starts without an instance**, so directories and registries can list its tools before
  anything is configured.
- **Tools that ServiceNow has no API for** now return `status: "not_supported"` with what to use
  instead, and change nothing.
- **Long results are trimmed** at `NOWAIKIT_MAX_OUTPUT_CHARS` (100,000 characters by default) and say
  how to page.

### Security
- **One gate for every tool call.** Each call is checked against the permission tier of the instance it
  really targets, from every entry point (MCP, `run_tool`, REST, A2A, jobs, embed and direct mode). The
  write guardrails apply to every write path, batches and imports included, and each write call leaves
  one audit entry that names the instance it hit.
- **Separate tiers for code and the CMDB.** Running or changing code needs `SCRIPTING_ENABLED`, and any
  write to a CMDB table needs `CMDB_WRITE_ENABLED`, on top of `WRITE_ENABLED`.
- **Permissions follow the instance.** An instance stored as read-only stays read-only after
  `switch_instance`, even when `WRITE_ENABLED=true` is set for the client. Environment flags are now a
  ceiling.
- **More confirmation, in the right place.** Destructive tools, `run_tool` and batches with a write ask
  first and name the instance. A call the gate would refuse anyway is not confirmed, so you see the
  setting it needs instead.
- **Safer inputs.** Values from tool arguments are checked before they go into a ServiceNow query, so
  a value cannot add conditions of its own. Table names, field names and sys_ids are validated too.
- **Safer connections and files.** `http://` instances are refused unless
  `NOWAIKIT_ALLOW_INSECURE_HTTP=true`, `source_url` downloads must come from a public https address, and
  setup writes credential files readable by the owner only.

## [5.1.0] - 2026-11-21

### Added
- **Platform Analytics dashboards.** `list_pa_dashboards` and `get_pa_dashboard` read Platform Analytics
  dashboards (`par_dashboard`) as well as the legacy Core UI ones, with a `source` field on each result
  and a `source` argument. Platform dashboards include tabs, widgets, permissions and workspace
  visibility. New `get_dashboard_migration_status` shows the move from Core UI to Platform Analytics.
- **Deny Unless ACLs.** `create_acl` and `update_acl` take `decision_type` (allow or deny), conditions,
  security attributes and required roles, and refuse roles that do not exist (from Brazil an ACL that
  names a missing role denies everyone). `list_acls` filters by decision type, `get_acl` lists the
  required roles, and new `get_acl_posture` counts allow and deny ACLs and lists ACLs with missing roles.
- **CSDM life cycle.** `cmdb_reconcile` takes `retire_using` (`install_status` by default, `life_cycle`,
  `both` or `auto`). `cmdb_find_stale` can judge "operational" by the life cycle stage, and the CMDB find
  tools return both field sets.
- **AI platform tools.** `get_ai_model_providers` (the LLM provider behind each Otto skill and agent
  capability), `get_ai_runtime_metrics`, `get_agent_access_matrix` (who can run each AI agent),
  `list_ai_inventory_cis`, `list_agent_teams`, `list_agent_strategies` and `list_external_agent_runs`.
  `list_ai_agents` takes an `agent_type` filter, for example voice.
- **Platform insight tools.** `get_release_info` (current and next family, known Australia and Brazil
  changes with live counts), `trace_table_operation` (everything that runs for one table operation, in
  order, with a Mermaid diagram), `get_atf_code_coverage`, `list_process_mining_projects`,
  `get_process_mining_findings`, `get_integration_auth_posture`, `get_csdm_health`,
  `get_cmdb_data_foundations` and `get_mcp_exposure`.
- **Ten new Apex skills:** `ai-governance-audit`, `csdm-data-foundations`, `integration-auth-audit`,
  `mcp-exposure-review`, `atf-coverage`, `table-execution-order`, `process-insights`, and for security
  teams `zero-day-response`, `kev-compliance-report` and `vuln-exposure-brief`.
- **Security tools.** `get_threat_status` (one named threat across CVEs, vulnerable items, services,
  remediation tasks, changes, exceptions and security incidents), `get_kev_compliance` (KEV items against
  their CISA due dates) and `create_change_from_remediation_task` (Vulnerability Response's own Create
  Change, so the change and its links stay in sync).
- **Grounded direct mode.** `nowaikit run` and `nowaikit report` gather each skill's data with read-only
  tool calls before the model runs, link every record, and list anything they could not gather. New
  `--arg key=value` passes skill arguments such as an incident or change number.
- **Reports.** A 0 to 100 score with area scores, stable finding IDs, effort per finding, clickable record
  links, and a findings register (CSV and JSON) next to every PDF and PPTX.
- **`nowaikit doctor`** warns when a Basic auth connection will break under ServiceNow's Basic auth
  restriction, accepts the CMDB roles `sn_cmdb_admin` and `sn_cmdb_editor`, and names the release.
- **Claude skills.** Eight more skills in `skills/` (change risk review, update set review, flow
  debugger, ACL auditor, AI governance, upgrade readiness, what runs when, ATF coverage).

### Changed
- `scan-upgrade` reads the release from `glide.buildtag.last` and checks the known Australia and Brazil
  changes. `review-acls` and `scan-security` cover Deny Unless ACLs and missing roles, and `scan-cmdb`
  uses Data Foundations and the CSDM life cycle fields.

### Fixed
- `query_records` now says when a query names a field the table doesn't have. ServiceNow answers that
  with the same 403 it uses for an unreadable field, so agents used to tell users they lacked access.
- A refused read of `sn_vul_remediation_task` points at `sn_vul_vulnerability`, where Vulnerability
  Response keeps remediation tasks (VUL numbers) on current releases.

## [5.0.0] - 2026-11-19

NowAIKit 5.0 adds interactive forms inside the chat, works alongside ServiceNow's own MCP servers and
AI agents, and fixes the tools that pointed at the wrong tables. Every documented v4 setting keeps
working, see Compatibility below.

### Added
- **Interactive forms (MCP Apps).** In clients that render MCP Apps (Claude, ChatGPT, VS Code):
  - `open_catalog_form` opens a catalog item as a real request form, with its variables, variable sets,
    reference lookups and catalog UI policies.
  - `open_record_form` opens a create or edit form for any table, following the table's form layout,
    with choice lists and dependent choices.
  - `open_approvals` lists your pending approvals with Approve and Reject buttons.
  Clients without MCP Apps get the same data as text. `NOWAIKIT_MCP_APPS=false` turns the forms off.
  The form tools are available in every discovery mode and package.
- **ServiceNow Action Fabric.** Use the instance's own MCP servers (MCP Server Console and the
  out-of-box ITSM, ITOM, CMDB and SPM servers) with `sn_mcp_status`, `sn_mcp_list_servers`,
  `sn_mcp_list_tools`, `sn_mcp_call_tool` and `sn_mcp_activate_server`, and ServiceNow AI agents over
  A2A with `sn_a2a_list_agents`, `sn_a2a_get_agent_card`, `sn_a2a_send_message`, `sn_a2a_get_task` and
  `sn_a2a_expose_agent`. These need an OAuth sign-in with JWT tokens. A2A works whether the instance runs external agents
  synchronously or asynchronously (the default): for async, NowAIKit registers a callback address that
  never resolves, so no data leaves the instance, and polls for the answer. `NOWAIKIT_SN_MCP_TOKEN`
  overrides the token if you need to.
- **AI Agent Studio tools:** `list_agent_tools`, `attach_agent_tool`, `detach_agent_tool`,
  `list_agent_triggers`, `get_agent_versions`, `list_agent_memory`, `get_agent_execution_trace`,
  `list_agent_evaluations`, `get_evaluation_results` and `list_external_agents`.
- **AI Control Tower, Knowledge Graph and Otto status tools (read-only):** `list_ai_assets`,
  `get_ai_asset`, `list_ai_approval_requests`, `get_ai_usage`, `list_ai_modified_records`,
  `list_kg_context_configs`, `describe_kg_schema`, `list_otto_channels` and `get_otto_status`.
- **ServiceNow SDK 4.14.2 coverage:** new `fluent_install`, `fluent_download`, `fluent_transform`,
  `fluent_dependencies`, `fluent_pack` and `fluent_exec`, and `fluent_cicd` gains rollback and test.
- **`nowaikit doctor`** checks Node, your NowAIKit version, instance reachability (it spots hibernating
  developer instances), login, roles, ServiceNow release, permission tiers, configured AI clients and
  the ServiceNow SDK, with a fix for each problem. `--instance <name>` and `--json` are supported.
- **`nowaikit serve`** runs the HTTP server (Streamable HTTP MCP at `/mcp`, REST API at `/api`,
  dashboard at `/`), and **`nowaikit mcp`** runs the stdio server explicitly.
- **Launch flags** for MCP client configs: `--allow-write`, `--allow-cmdb`, `--allow-scripting`,
  `--allow-atf`, `--allow-agentic`, `--allow-fluent`, `--allow-all`, `--read-only`, `--lean`,
  `--persona`, `--package`, `--discovery`, `--instance`, `--transport` and `--port`.
- **`SN_PERSONA`** picks a role package by short name: `developer`, `admin`, `itsm`, `change`,
  `knowledge`, `catalog`, `itom`, `agile`, `ai`, `portal`, `integration`, `devops`, `itam` or `full`.
- `upload_attachment` accepts a local `file_path`, so large files never pass through the model. On by
  default for the local stdio server and off in HTTP mode (`NOWAIKIT_LOCAL_FILES`,
  `NOWAIKIT_UPLOAD_DIRS`, `NOWAIKIT_UPLOAD_MAX_MB`). Secrets and credential folders are always blocked.
- Resource templates `servicenow://ci:{name}` and `servicenow://kb:{title}` are listed through
  `resources/templates/list`.
- `/api/health` answers alongside `/health`.
- `scripts/gen-tool-docs.mjs` generates `docs/TOOLS.md` from the built manifest, so the tool reference
  always matches the code (547 tools).

- **MCP specification 2026-07-28.** NowAIKit now runs on the v2 MCP SDK and serves both protocol
  generations from one server: clients on the July 2026 spec (stateless requests, `server/discover`)
  and every client still on the 2025 versions (VS Code, Cursor, Claude Desktop, Copilot Studio). This is
  negotiated automatically over stdio, Streamable HTTP and SSE, so no client or config change is needed.
- **Long-running operations run as background jobs.** ATF runs, discovery scans, CMDB
  reconcile, transform maps, bulk imports, scheduled and PA job triggers, flows, ServiceNow SDK builds and
  CI/CD runs (41 tools) accept `async: true` and return a `job_id` straight away. A call that is still
  running after 20 seconds turns into a job by itself, so slow calls don't run into client tool timeouts. New tools
  `get_job`, `list_jobs` and `cancel_job` follow and stop jobs, and where ServiceNow runs the work in the
  background (ATF through CI/CD, discovery, flows, scheduled jobs) the job follows ServiceNow's own
  status to the end. Jobs belong to the user who started them. Clients that support MCP tasks get the
  same jobs as tasks: the 2026-07-28 `io.modelcontextprotocol/tasks` extension (Claude Code) and the
  2025-11-25 tasks (VS Code). Calls that finish in time return exactly what they did before.
- `nowaikit auth login --instance <name> --no-browser` and `nowaikit auth test --instance <name>`.
- OAuth with only a client id and secret now uses the client credentials grant.

- **Forms, more of ServiceNow's own behaviour.** Record forms apply the table's UI policies and
  client-side data policies. Catalog forms support multi-row variable sets (add and remove rows, per-row
  mandatory checks) and translate simple catalog client scripts (show, hide, mandatory, read-only, set
  value) into form rules without running any script. Anything not translated is listed in the form.
- **Build on ServiceNow's MCP Server Console:** `sn_mcp_create_server`, `sn_mcp_delete_server`,
  `sn_mcp_add_tool` (from a Now Assist skill or a Scripted REST operation), `sn_mcp_remove_tool`, and the
  external MCP registry for AI agents: `sn_mcp_list_registry`, `sn_mcp_register_external_server`,
  `sn_mcp_unregister_external_server` (for example, to give ServiceNow AI agents the NowAIKit gateway).
- **Otto tools:** `ask_otto` (through an exposed AI agent over A2A, or the Moveworks Conversations API when
  configured), `ai_kill_switch` (contain and restore an AI agent, workflow or skill, with a reason recorded
  on the AI Control Tower asset), `test_agent_access` (can this user use this agent or skill, and why) and
  `list_ai_policies` (sensitive-topic filters, Guardian and guardrail settings).
- **The desktop app renders the forms in its chat** and shows the `doctor` health check in Settings.
- **Token-efficient output.** What the model reads is compact JSON with identical value/display pairs
  merged and reference link URLs removed. Every field and value is still there, empty ones included.
  Typical results use 40 to 65 percent fewer tokens (10 incidents with all fields: about 32,700 tokens
  before, about 11,800 now). When a client shows a form itself, the model gets a one-line summary instead
  of the form definition. `NOWAIKIT_COMPACT_OUTPUT=false` restores the previous output, and
  `NOWAIKIT_STRUCTURED_CONTENT=false` drops the duplicate structured copy for clients that send both to
  the model. `nowaikit doctor` points out AI clients that load the full tool list.

### Changed
- `nowaikit setup` creates the OAuth app with the JWT token format and, where the instance has them, the
  `useraccount` and `a2aauthscope` scopes. One sign-in now covers the REST API, ServiceNow's MCP servers
  and A2A agents.
- Browser sign-in falls back to loopback ports 8766 and 8767 when 8765 is busy, and apps created by the
  wizard register all three redirect URLs.
- HTTP and SSE mode create one MCP server per session, so many clients can share one server.
- Lean discovery: `search_tools` adds the tools it finds to the session's tool list and sends
  `tools/list_changed`, and search understands everyday words such as ticket, rfc, kb, ci, ritm and otto.
- Reading scripts (business rules, script includes, client scripts, UI policies and actions, ACLs,
  changesets) no longer needs `SCRIPTING_ENABLED`. Only changes do.
- Tools that write but were labelled read-only now carry the right MCP annotations, including
  `grant_role`, `revoke_role`, `deactivate_user`, `recall_approval_request`, `push_artifact` and
  `test_flow`, so clients ask before running them.
- The query allowlist accepts every `gs.beginningOf*` and `gs.endOf*` date helper (for example
  `beginningOfThisWeek`) and the `*Ago` family.
- Docs: new tool reference, configuration reference with every variable, rewritten Now Assist guide,
  corrected client setup, installation and role package counts.

- Default models follow the current lineup: Claude Sonnet 5.5, GPT-6.2 Sol, Gemini 4 Hydrogen and
  Qwen 3.8 for local use, in setup, direct mode, the desktop app and the samples.
- `send_push_notification` now really sends: it sets up a NowAIKit push notification once, then fires its
  event for the users and groups you pick.

### Fixed
- AI agent tools read `sn_aia_agent` and `sn_aia_usecase`, the tables AI Agent Studio actually uses.
- About 40 tools pointed at the wrong tables and now use the right ones, across subflows, ATF results,
  workspaces, mobile, Now Assist skills, Performance Analytics jobs, Virtual Agent, DevOps and more.
- The `fluent_*` tools pass the right flags to the ServiceNow SDK for init, build and validate.
- `.env` files now apply to instance loading. They were read too late before, so instance settings in
  `.env` could be missed.
- `SN_DEFAULT_INSTANCE` is honoured for instances loaded from a config file.
- `@my-incidents` returns only the incidents assigned to the signed-in user.
- Resource reads honour per-user delegated auth.

- A live create, update and delete run of every write tool found and fixed 69 more of them, including
  UI Builder pages, routes and experiences, workspaces, mobile apps, Flow Designer triggers and
  publishing, playbooks, scheduled reports, KPIs, Performance Analytics, decision tables, Virtual Agent
  topics, on-call overrides, asset lifecycle, GRC issues and control tests, and Predictive
  Intelligence training. State changes on incidents, problems, changes, tasks, knowledge, CSM and HR
  cases now follow each table's own state model.
- `create_scoped_app` no longer leaves your current update set switched.
- `send_push_notification`, `schedule_notification`, `run_security_playbook` and
  `scan_vulnerabilities` now say clearly that ServiceNow has no REST route for them, instead of writing
  to tables that do nothing.
- `nowaikit auth login` no longer keeps the terminal open after signing in.
- `@modelcontextprotocol/sdk` stays installed alongside the v2 SDK, so code that imported it through
  NowAIKit keeps working.

- A write that got a server error (HTTP 500) is no longer retried, so it can't create a duplicate
  record or order. Writes are only retried when ServiceNow says it did not process them (429 or 503).
- The Gemini sample client uses the current Google GenAI SDK with the MCP Python client.

### Compatibility
- Every documented v4 configuration keeps working. Canonical `SERVICENOW_*` variables, `MCP_TOOL_PACKAGE`,
  `MCP_TOOL_DISCOVERY`, `SN_INSTANCES_CONFIG` and `SN_INSTANCE_<NAME>_*` behave as before.
- The names some older docs used now work too: `SN_INSTANCE_URL`, `SN_USERNAME`, `SN_PASSWORD`,
  `SN_OAUTH_CLIENT_ID`, `SN_OAUTH_CLIENT_SECRET`, `SN_AUTH_METHOD`, `SN_PERSONA` and `HTTP_PORT`. When
  both an old and a canonical name are set, the canonical name wins.
- No tools were removed or renamed.
- Existing OAuth apps with opaque tokens keep working for every NowAIKit tool. Only the Action Fabric
  tools need JWT; switch the app's Token Format to JWT and run `nowaikit auth login` again.
- Requires Node.js 20 or newer, as before.


---

## [4.21.0] - 2026-09-23

### Added
- Lean discovery is no longer a dead-end. `MCP_TOOL_DISCOVERY=lean` now exposes a `run_tool`
  executor alongside `search_tools`, so a lean connection can reach the full 500+ catalog on demand:
  find a tool with `search_tools`, then run it with `run_tool { name, arguments }`. Calls route through
  the same handlers, so write/scripting/cmdb/atf capability guards still apply. `run_tool` refuses to
  call the meta-tools and rejects unknown names with a "did you mean" suggestion. This fixes fresh
  `nowaikit setup` installs (which default to lean for the full package), where `search_tools` could
  previously surface tools the connection had no way to call.
- `get_table_record_count` and `run_aggregate_query` are now in the lean core set, so counting and
  grouped aggregation work in one direct call instead of paging a whole result set through the Table API.
- Create/update tool results now include a `record_url` deep-link, a direct clickable link to open the
  created or updated record.

### Fixed
- `create_script_include` now honours the `scope` argument. ServiceNow stamps application-file records
  with the caller's current application and ignores any `sys_scope` in the request body, so the tool now
  switches the current application (`apps.current_app`) around the create and restores it afterwards. If
  the record still lands in a different scope it returns an explicit warning instead of silently
  reporting success in the wrong scope.
- A successful DELETE (HTTP 204 No Content, empty body) is no longer surfaced as a false
  "No Record found" error. Empty 2xx responses are handled as clean, result-less successes; a genuine
  404 still errors correctly.
- Business-rule and data-policy aborts are labelled `OPERATION_ABORTED` rather than a privilege error,
  with a checklist that fits the actual cause.

### Docs
- Added the delegated-auth contract, a configuration reference, and tool-discovery documentation, and
  reorganised the docs index. Corrected stale "400+" tool counts to "500+" throughout.

---

## [4.20.0] - 2026-09-15

### Added
- Strict delegated-auth mode for backend-managed per-user OAuth. Set `DELEGATED_AUTH=strict` (or
  `NOWAIKIT_REQUIRE_DELEGATION=true`) and every tool call must carry a valid gateway secret and a
  delegated token. Missing or invalid delegation is rejected before any tool executes
  (`DELEGATION_REQUIRED`), the server never falls back to base credentials, and the instance-manager
  tools (`compare_instances`, `switch_instance`, `get_current_instance`, `list_instances`) are refused
  (`DELEGATION_INCOMPATIBLE_TOOL`). Run the subprocess with no base credentials for a hard boundary.
- Web dashboard: a "Claude Code subscription" option for the Anthropic provider. The local server runs
  the `claude` CLI with the NowAIKit MCP loaded (ServiceNow tools only; filesystem and shell tools
  disabled; neutral working dir), so the chat answers with live data using your subscription instead
  of an API key.

### Fixed
- Retry safety. An explicit `MAX_RETRIES=0` (and `max_retries: 0`) is now honored instead of being
  turned back into 3. Non-idempotent writes are never auto-retried when the response was lost to a
  network error or timeout, so a create can't be silently duplicated. Reads still retry as before.

## [4.19.0] - 2026-09-14

### Added
- `nowaikit auth test` validates a connection end-to-end without an AI client: stored token, a live
  authenticated API call, and (for OAuth) a `refresh_token` exchange, with a clear pass/fail and an
  actionable hint per check (`invalid_client` -> wrong secret, `invalid_grant` -> re-login, 403 ->
  token restriction).

### Changed / Fixed (auth robustness)
- OAuth setup no longer shows a misleading "Connection failed". The setup-time password grant cannot
  validate OAuth for SSO/federated users, so setup now confirms the instance is reachable and points
  to `nowaikit auth login` for the real per-user sign-in.
- `nowaikit auth login` marks each instance as `[OAuth]` or `[basic]` in the picker and hints toward
  OAuth when a basic-auth instance is chosen (for SSO/MFA instances).
- The OAuth loopback port is configurable via `NOWAIKIT_OAUTH_PORT` (default 8765) for port conflicts.
- Richer 401 basic-auth diagnostics: a populated **Federated ID** means the account is SSO (use OAuth,
  even a role won't help without a local password), the restriction property name
  (`glide.authenticate.basic_auth.restriction.default_decision`), and a note to use `curl.exe` on
  Windows (PowerShell's `curl` is Invoke-WebRequest). 403 diagnostics now call out **Enforce Token
  Restriction** on the OAuth app.

## [4.18.0] - 2026-09-14

### Fixed: setup defaults to lean tool exposure (works with every client)
- `nowaikit setup` now writes `MCP_TOOL_DISCOVERY=lean` for the `full` package, so a fresh install
  advertises a small core plus `search_tools` (~13 tools) instead of all 500+. Clients that cap the
  tool list (Claude cloud tasks limit an MCP server to 500 tools) now work out of the box. The full
  catalog stays reachable on demand via `search_tools` and dynamic execution, so nothing is lost.
- Role packages are unchanged (already small, still eager).

### Fixed
- Windows self-update no longer silently fails: the `npm install -g` and re-run spawns use a shell on
  Windows so `npm`/`nowaikit` resolve to their `.cmd` shims.
- Suppressed the Node `ExperimentalWarning` about JSON module imports (pulled in transitively by
  `ora` -> `cli-spinners`) so it no longer prints on every CLI run.
- Tool-count copy corrected from "400+" to "500+" in the setup wizard, `search_tools` description,
  and the A2A agent card.

## [4.17.0] - 2026-09-14

### Added: more bundled outcome tools
- `change_readiness` returns a change with its conflict status, approvals, affected CIs, and other active
  changes that overlap the same CI, in one call.
- `service_health` returns a business service or CI with its open incidents, related CIs, and recent
  changes, in one call.
- Both are read-only and degrade gracefully if a section is unavailable. With `investigate_incident`,
  that is three bundled tools that cut the read-query-reason-retry loop.
- Added `scripts/benchmark-bundles.mjs` to measure a bundled call against the equivalent chain of
  `query_records` (round trips, bytes, latency).

### Changed
- The public tool figure is now 500+; the build genuinely extracts 506 tools. Documented that tools load
  on demand via `search_tools`, so a large catalog does not mean a heavy context or high token cost.
- SPM (formerly PPM) naming in the project tool descriptions.

## [4.16.0] - 2026-09-11

### Added: first-class Strategic Portfolio Management (SPM) tools
- `list_portfolios`, `get_portfolio` (with its linked projects), `list_programs`, `list_demands`,
  `create_demand`, `list_goals`, and `list_project_tasks`, on the verified SPM tables (`pm_portfolio`,
  `pm_program`, `dmn_demand`, `sn_gf_goal`, `pm_project_task`). SPM is the evolution of PPM. These make
  the portfolio layer discoverable as named tools rather than reaching it through generic table access.

### Added: bundled outcome tool `investigate_incident`
- One call returns the incident, similar recent incidents, the affected CI with its relationships, and
  related knowledge articles, instead of the assistant chaining several queries. Cuts round trips and
  tokens for a common investigation. Each sub-lookup degrades gracefully if a section is unavailable.

## [4.15.1] - 2026-09-03

### Fixed
- `nowaikit auth login` now sends the OAuth `state` parameter, which ServiceNow requires, and verifies it
  on the callback as a CSRF guard. Browser sign-in previously failed with "Missing state parameter" on
  instances that enforce it.
- The login instance picker selects by the unique instance name instead of the URL, so multiple configs
  pointing at the same instance (for example a basic profile and an OAuth profile) resolve to the right
  one rather than the first match, which had silently used the wrong auth method.
- `nowaikit setup` no longer fails the connection test for a public OAuth client (PKCE, no secret): it
  verifies the instance with the sign-in credentials, and skips the test entirely when provisioning or
  reading an existing app already proved the connection.

### Added
- `publish_decision_table` publishes a Decision Builder decision table (sets `sys_decision.status` to
  published), verified against a live instance.

### Changed
- Shorter setup wizard: the SDK starter file is created without a prompt, the AI provider step defaults
  to Skip, and the "list all 26 capabilities" prompt is now a one-line pointer. On modern ServiceNow
  releases the auto-provisioned OAuth app is a public client with PKCE and no secret.

## [4.15.0] - 2026-09-03

### Added: file attachments that work from conversational AI clients
- `upload_attachment` accepts `source_url` (the gateway fetches the file server-side) or
  `content_base64`, not just a local path, so clients that only have a link or pasted bytes (Copilot,
  Claude, ChatGPT) can attach files. A phantom-file guard rejects tiny error pages masquerading as PDFs.
- New `read_attachment` (fetch an existing attachment's bytes/text) and `copy_attachment` (copy an
  attachment from one record to another).

### Added: `get_mandatory_fields`
- Reads a table's data policies (`sys_data_policy2` / `sys_data_policy_rule`) so an agent can see which
  fields are mandatory, including conditional ones, before a create fails.

### Changed: reads return display names by default
- `query_records`, `get_record`, and `get_incident` default to `sysparm_display_value=all`, so reference
  fields come back as human names plus their sys_id and link, instead of bare sys_ids.

### Added: friendly record URLs on create
- `create_incident`, `create_change_request`, `create_problem`, `create_knowledge_article`, and
  `create_record` now include a direct record URL (and a portal view URL for KB) in the result.

### Changed: CLI per-user OAuth sign-in is fully browser-based
- `nowaikit auth login` captures the authorization code on a local loopback (RFC 8252) and opens the
  browser automatically, so there is no copy/paste step. Falls back to manual paste if the local port
  cannot bind, and to username/password if the browser flow cannot complete.
- Windows browser-open no longer breaks on OAuth URLs (switched from `cmd /c start`, which treats `&` as
  a command separator, to `rundll32 url.dll,FileProtocolHandler`).
- `nowaikit setup` signs in once, detects an existing OAuth app, and can auto-provision one via the
  Table API. On instances with modern OAuth it creates a public client with PKCE (no client secret) and
  flags CIMD support; otherwise it falls back to manual steps or username/password.

### Fixed: remaining update set tools switch the caller's own current update set
- Completes the issue #11 fix. `switch_update_set` already moved to the per-user `sys_user_preference`
  in 4.12.1; now `create_update_set` (with `switch_to`) and `ensure_active_update_set` also stop writing
  `sys_update_set.is_default` (the shared per-scope "Default" bucket, which never switched the caller's
  session and could reassign the scope default as a side effect). Both now write the caller's
  `sys_user_preference` (name `sys_update_set`) via `gs.getUserID()`, so they work across basic, OAuth,
  per-user token, and impersonation modes.
- `get_current_update_set` now returns the caller's actual current update set (from their preference)
  instead of an arbitrary in-progress set. Falls back to listing in-progress sets when none is set.
- Added `tests/tools/updateset.test.ts` with a regression guard that `is_default` is never written.
- Reported in issue #11. Thanks to the reporter for the detailed root-cause analysis.

### Also included since 4.12.1
- Per-user OAuth lifecycle completed in the CLI (token refresh + PKCE wiring), gateway-safe.
- `tokens.json` is written owner-only (0600).
- `nowaikit setup` detects and auto-configures Antigravity, Cline, and Gemini CLI, and writes VS Code
  global MCP config; cross-platform config paths covered by tests (Windows / macOS / Linux).
- Server-side script execution runs via a self-terminating scheduled job (works with no install);
  `execute_script` returns an honest error with an optional helper endpoint instead of failing silently.
- App Studio scoped-app creation uses the instance's registered vendor prefix.

## [4.12.1] - 2026-08-18

### Fixed
- On a 403, surface ServiceNow's actual reason (data policy, ACL, mandatory or read-only field) instead
  of a generic "Operation Failed", with an actionable diagnostic. Tuned the npm package description.

## [4.11.1] - 2026-08-12

### Fixed
- Corrected the Windows MCP config paths written by setup for the Microsoft Store (MSIX) build of Claude
  Desktop, plus Cursor and Windsurf. Refreshed the referenced model IDs.

## [4.11.0] - 2026-08-12

### Added
- Decision Builder authoring tools (create and publish decision tables).
- Least-privilege connection test that verifies with the current user instead of requiring elevated rights.

## [4.10.0] - 2026-08-12

### Added
- ATF CI/CD API for running test suites from pipelines, plus more Flow Designer, Agile and SPM tools.

### Changed
- Write-safety and broader security hardening; desktop setup brought to parity with the CLI.

## [4.9.1] - 2026-08-11

### Added: one-step self-update
- When a newer version exists, the CLI now asks a single "Update now?" (default yes). Say yes and it
  runs the install for you and re-runs your command on the new version. No more copying commands.
- New `nowaikit update` command to update on demand.
- Non-interactive shells (pipes, CI) just print a one-line notice and are never blocked. Suppress the
  whole thing with `NOWAIKIT_NO_UPDATE_CHECK=1`.

## [4.9.0] - 2026-08-11

### Added: run capabilities with your own Claude Code or Codex subscription
- New keyless providers `claude-cli` and `codex-cli` for direct mode. If you already pay for Claude Code or
  Codex, run capabilities and reports with `--provider claude-cli` (or `codex-cli`) and no API key. NowAIKit
  pre-fetches the ServiceNow data and makes a single text-in/text-out call to your local CLI.
- Override the binary path with `NOWAIKIT_CLAUDE_BIN` / `NOWAIKIT_CODEX_BIN` if it is not on `PATH`.

### Added: white-label branded reports
- PDF and PPTX reports now carry customer branding. Set a company name, accent colour, and logo per run:
  `--brand-company "Acme" --brand-color "#2563EB" --brand-logo ./logo.png`, on both `run` and `report`.
- Same controls via environment: `NOWAIKIT_REPORT_COMPANY`, `NOWAIKIT_REPORT_ACCENT`, `NOWAIKIT_REPORT_LOGO`,
  `NOWAIKIT_REPORT_FOOTER`. Defaults stay NowAIKit, so nothing changes unless you opt in. White-labelled
  reports keep a small "Powered by NowAIKit" attribution.

### Added: Demo instance type
- Setup now offers Demo alongside Production, Development, and Test/QA (both CLI and the web setup form).

## [4.8.0] - 2026-08-05

### Added: create_script_include controls
- `client_callable` parameter, so a script include can be created client callable (for GlideAjax) in one step
  instead of a follow-up update.
- `scope` parameter to target an application scope (a `sys_scope` sys_id, or `"global"`), for callers with
  cross-scope create rights. Default stays the caller's current application.
- The create response now reports which scope the record landed in, so it is clear where it was created.

### Changed: licensing
- Moved to the Elastic License 2.0 (source available). Free to use and fork, no reselling or hosting as a
  service without a commercial agreement. See LICENSE and NOTICE. Commercial licensing: enterprise@nowaikit.com.

---

## [4.7.3] - 2026-08-05

### Added: field-level mandatory checking on record create
- Create tools now check a table's genuinely-required fields before creating, and ask for any that are
  missing instead of creating with system defaults. The check is matched to what the ServiceNow Table API
  actually enforces: active **data policies**. Dictionary `mandatory` and UI policies are UI-layer and are
  not enforced by REST (verified against a live instance), so they are intentionally not checked, to avoid
  rejecting records ServiceNow itself would accept. Inherited data policies are respected via the table
  hierarchy. Bypass with `NOWAIKIT_SKIP_MANDATORY_CHECK=true`.

### Fixed: AI client detection and selection during `setup`
- Setup no longer hides AI clients that weren't auto-detected. Every client (Claude Desktop, Cursor, and so
  on) is now selectable even when detection missed it, and its config file and folder are created if absent.
  Previously an installed-but-undetected Claude Desktop showed as a greyed-out entry you couldn't pick.
- Improved Claude Desktop detection on Windows: it now also checks the config folder (created on first
  launch, before any MCP config exists) and the several places Claude Desktop actually installs, including
  the Squirrel versioned `app-*` directory.

---

## [4.7.2] - 2026-08-03

### Fixed: per-instance isolation of the schema-discovery cache
- The dynamic schema cache used by `discover_table` was keyed by table name only. In a multi-tenant
  host (one process serving several ServiceNow instances), a cached schema for a table like `incident`
  could be returned to a request against a different instance within the cache TTL. This exposed table
  structure (custom field names and types), not record data. The cache is now scoped per ServiceNow
  instance, so one tenant never sees another tenant's discovered schema. `getGeneratedTools` and
  `getCachedTables` accept an optional instance filter; single-tenant behaviour is unchanged.
- Added `ServiceNowClient.instanceHost` and a dedicated multi-tenant isolation test suite.

---

## [4.7.1] — 2026-07-28

### Fixed — `npx nowaikit` works directly as an MCP server
- When `nowaikit` is launched with no subcommand and piped stdio (how an MCP client like Claude Desktop runs it), it now starts the MCP server instead of printing the CLI banner and help to stdout. Previously that banner/help text corrupted the JSON-RPC stream (`Unexpected token, is not valid JSON` / `process exiting early`) and you had to use the separate `nowaikit-mcp` bin. The interactive CLI in a terminal is unchanged. Force server mode with `NOWAIKIT_MCP=1`.

## [4.7.0] — 2026-07-22

### Changed (breaking) — friendlier impact-analysis tool names
- The Blast Radius tools are renamed to plain-language names (the behaviour is unchanged):
  - `blast_radius_table_configs` → **`list_table_config`**
  - `blast_radius_field_references` → **`find_field_references`**
  - `blast_radius_script_dependents` → **`find_script_references`**
  - `blast_radius_update_sets` → **`find_update_sets`**
  - `blast_radius_property_usage` → **`find_property_usage`**
- These are static dependency-search tools (what depends on a table/field/script before you change it). Renamed while the feature is new so callers do not have to relearn "blast radius" jargon.

## [4.6.3] — 2026-07-22

### Changed
- **Report/chart tools now steer clean presentation.** aggregate_report / visualize_aggregate / visualize_trend return a `presentation` hint telling the model to show a Markdown table + summary (not an ASCII chart) and to point users to Power BI / Performance Analytics for interactive charts, since Copilot Studio + Teams does not render Adaptive Cards returned by MCP tools.

## [4.6.2] — 2026-07-22

### Changed
- **Readable group labels in reports/charts.** `aggregate_report` and `visualize_aggregate` now request display values, so groups show as "Closed" / "In Progress" / "Critical" instead of raw codes like 7 / 1. `visualize_trend` keeps raw dates for correct time bucketing.

## [4.6.1] — 2026-07-22

### Changed
- **`aggregate_report` now includes average resolution time by default** for task-derived tables (incident, problem, change_request, sc_task, cases, etc.) when `avg_fields` is omitted, so "volume by category" also answers "average resolution time by category" without the caller naming a duration field. Pass `avg_fields:["calendar_duration"]` for wall-clock elapsed time instead of business hours.

## [4.6.0] — 2026-07-22

### Added — Server-side aggregate reports (no truncation)
- **`aggregate_report`** — group a table by a field and get per-group statistics in a single Stats API query: record **count plus averages / sums / mins / maxes** of numeric or duration fields. This is the right tool for a periodic summary like "incident volume by category with average resolution time", where listing raw records would truncate at 1,000 rows and can't compute averages. Duration fields come back pre-formatted (e.g. "21 14:03:10"). Returns a markdown stats table, the rows, a count-chart Adaptive Card, and a summary.
- New client method `runStats(table, {groupBy, query, count, avgFields, sumFields, minFields, maxFields})` backing it.

## [4.5.0] — 2026-07-22

### Added — Visualization / reporting (charts for Copilot & Teams)
- **`visualize_aggregate`** — group a table by a field (incidents by priority, cases by state, etc.) and get back chart-ready data, a markdown table, a summary, and a ready-to-render **Adaptive Card** with a native Teams `Chart.*` element (column / bar / pie / donut).
- **`visualize_trend`** — count records over time (day / week / month) and get a line-chart Adaptive Card plus the series data.
- Why a card: Microsoft Copilot Studio passes an MCP tool result to the model as text/JSON and does not render images an MCP server returns. A native Adaptive Card chart renders client-side in Teams, so the numbers stay inside the tenant (no third-party chart service). Drop the returned `adaptive_card` into a Copilot Studio "Send an adaptive card" step. The `table_markdown` is an always-renders fallback.

## [4.4.1] — 2026-07-21

### Security
- **Delegated permission tiers now narrow, never widen.** A delegated-auth context can only reduce the server's env-configured capability ceiling; a forged `x-nowaikit-*-enabled` header can never enable a tier (`write`/`scripting`/`cmdbWrite`/`nowAssist`/`atf`) the operator left disabled. Effective capability is `env AND delegated`.
- **Optional gateway secret for delegated auth.** When `NOWAIKIT_DELEGATED_SECRET` is set, delegated-auth headers are only trusted if the request carries a matching `x-nowaikit-gateway-secret` (constant-time compared); otherwise the token and all flags are dropped (fail closed).
- **Encoded-query injection hardening.** `blast_radius_*` tools validate table/field identifiers and reject the `^ = ,` operator characters in name inputs, so a crafted value can't inject `^OR`/`^NQ` clauses. `get_user` / `get_group` now build lookups with `URLSearchParams` and reject `^ = & # ?` in the identifier.

### Changed — usability
- `blast_radius_*` descriptions state the LIKE-match limitation (candidates to review, not definitive) and clarify this is config/metadata impact (distinct from `cmdb_impact_analysis`). `field_references` and `property_usage` return a top-level total.
- `pull_artifact` / `push_artifact` / `sync_status` accept a name or a sys_id. `push_artifact` warns it overwrites without merging and takes an optional `expected_updated_on` to abort on a conflict; it also reports `ignored_fields`. `sync_status` returns `sys_updated_on` for that conflict check.

## [4.4.0] — 2026-07-21

### Added — Blast Radius (static impact analysis)
- **`blast_radius_table_configs`** — every config artifact scoped to a table (business rules, client scripts, UI policies, ACLs, UI actions, data policies, dictionary fields), with per-type counts. Run before altering or removing a table.
- **`blast_radius_field_references`** — a field's dictionary entry plus any scripts that mention the field name. Run before renaming or removing a field.
- **`blast_radius_script_dependents`** — what references a Script Include / artifact by name, across script-bearing config tables.
- **`blast_radius_update_sets`** — which update sets already capture changes to an artifact, so you know what is in-flight before you touch it.
- **`blast_radius_property_usage`** — scripts that read a system property, plus the property record. All read-only; each lane degrades independently if a plugin/table is absent.

### Added — Local Sync (pull/push artifacts to files)
- **`pull_artifact`** / **`push_artifact`** — fetch an artifact's editable fields (e.g. a Service Portal widget's template/css/script) to local files, edit, and write them back. Keeps large bodies out of the model context and gives a git-style edit loop. File writes are confined to `NOWAIKIT_SYNC_DIR`; with it unset, content is returned inline and nothing touches disk.
- **`sync_status`** — field-by-field diff of instance content vs your local/edited content.
- **`list_supported_artifacts`** — the artifact tables and fields that support sync.

## [4.3.0] — 2026-07-21

### Added — Multi-tenant / delegated auth
- Delegated-auth mode binds a per-request user identity and capability policy from context headers, so one shared server can serve many users, each governed by their own ServiceNow access.
- `withUser()` can route a request to the caller's own instance (SSRF-guarded to ServiceNow hosts), and the permission tiers honour the delegated policy over environment flags.
- Added a `core` tool-discovery mode, an `./embed` entry point, a `nowaikit-mcp` bin, and a fix so the HTTP/SSE transport reuses the already-parsed request body (no more `-32700` on the streamable transport).

### Fixed — ServiceNow REST endpoint audit
- **`get_catalog_item`** now returns an item's variables and a `mandatory_variables` list via the Service Catalog API, so callers know which fields an order requires.
- **`get_performance_analytics`** uses the PA Scorecards API (`/api/now/pa/scorecards`) instead of the widget renderer; accepts an indicator or a widget sys_id.
- **`search_knowledge`** uses Zing full-text search and no longer lets an OR clause leak unpublished articles.
- **`categorize_incident`** and **`get_ms_copilot_topics`** read real tables instead of calling endpoints that do not exist.
- Removed tools that pointed at the non-existent `sn_assist` REST namespace (`generate_summary`, `suggest_resolution`, `generate_work_notes`, `trigger_agentic_playbook`).

---

## [4.1.6] — 2026-06-24

### Added — ServiceNow product-documentation search
- **`search_servicenow_docs`** — full-text search over the official ServiceNow documentation (servicenow.com/docs): API references (GlideRecord, GlideSystem…), admin/developer guides, encoded-query operators, release notes. Returns ranked results with title, breadcrumb, URL, snippet, and a `ref`.
- **`fetch_servicenow_doc`** — fetch the full readable text of a docs page (by `ref` from search, or by URL). Lets an AI ground answers in current docs instead of training-data guesses.
- Backed by the public Fluid Topics REST API that powers servicenow.com/docs. Read-only, no instance credentials required, SSRF-guarded to ServiceNow domains. Complements the existing `fluent_explain` (live SDK docs) and `search_knowledge` (instance KB).

### Added — Progress notifications for long-running tools
- Long operations (discovery scans, ATF suites/tests, CMDB reconcile/impact, bulk creates, imports, transform maps, vulnerability scans, instance compares, ML training) now emit MCP **progress notifications** when the client supplies a `progressToken`, so UIs show live activity instead of a silent hang. Fully backward-compatible — clients that don't request progress see no change.

---

## [4.1.5] — 2026-06-24

### Added — MCP tool annotations
- Every tool now ships MCP **annotations** (`readOnlyHint` / `destructiveHint` / `idempotentHint` / `openWorldHint`), derived from the read/write/destructive tier system. Clients (Claude, Cursor, …) can auto-approve safe reads and prompt before writes/deletes — making "read-only by default" machine-readable. (Most MCP servers don't implement these.)

---

## [4.1.4] — 2026-06-24

### Added — Performance Analytics authoring
- **`create_pa_indicator`** — create a PA indicator/KPI on `pa_indicators` (source facts table, aggregation, conditions, unit, direction). Write-gated.
- **`create_pa_breakdown`** — create a PA breakdown on `pa_breakdowns` to slice indicators by a dimension. Write-gated.

(Completes the PA write tools alongside the existing `create_dashboard`. Thanks to @b4rk13 for the idea.)

---

## [4.1.3] — 2026-06-24

### Fixed
- **`query_records` descending sort** — `orderBy: "-field"` now correctly sorts descending (`ORDERBYDESC<field>`) instead of returning the oldest record. Fixes the "can't get the latest record" bug. ([#8](https://github.com/aartiq/servicenow-mcp/issues/8))
- **Docker build** — the image now installs build dependencies (TypeScript) and copies `scripts/`, so `npm run build` succeeds; production deps are pruned afterward. ([#4](https://github.com/aartiq/servicenow-mcp/issues/4))

### Changed
- Repository is now `aartiq/servicenow-mcp` (canonical); homepage → nowaikit.com.

---

## [4.1.2] - 2026-06-24

### Changed
- Maintenance release. Adopted as the canonical ServiceNow MCP server core.

## [4.1.1] — 2026-06-23

### Added — `@servicenow/sdk` 4.8 parity for the Fluent tooling
- **`fluent_sdk_query`** — wraps the new `now-sdk query <table>` CLI command (ServiceNow SDK 4.8): a read-only Table API query run directly against your authenticated instance, ideal for resolving sys_ids, inspecting schemas, and checking records while authoring Fluent code.
- **`fluent_version`** — reports the installed `@servicenow/sdk` version, compares it to the version NowAIKit tracks features against (4.8.0), and returns an upgrade hint when out of date. `fluent_build` now surfaces the same version warning in its output.
- **`fluent_explain`** — curated known-topic list covering the APIs introduced in SDK 4.8 (Playbook, RestMessage, Alias, AliasTemplate, RetryPolicy, DataLookup) plus AIAF `roleMap`, NASK, and Flow `TryCatch`/`DoInParallel`.

### Changed
- ServiceNow release support refreshed to the **Australia** GA (May 2026) as current, with Zurich (n-1) and Yokohama (n-2).

---

## [4.0.0] — 2026-04-25

### Added

#### Multi-Transport Support
- **SSE Transport** (`TRANSPORT=sse`) — Server-Sent Events over HTTP, enabling remote MCP connections
- **Streamable HTTP Transport** (`TRANSPORT=http`) — MCP 2025-03-26 spec compliant streaming
- **Bearer token auth** via `NOWAIKIT_API_KEY` env var for HTTP transports
- **CORS configuration** via `CORS_ORIGIN` env var
- **Health endpoint** at `GET /health` with server status, tool count, transport type

#### A2A (Agent-to-Agent) Protocol
- **Agent Card** at `GET /.well-known/agent.json` — automatic discovery by A2A-compatible agents
- **Task execution** — `POST /a2a/tasks/send` for synchronous tool invocation via A2A
- **SSE streaming** — `POST /a2a/tasks/sendSubscribe` for streaming task updates
- **Task management** — `GET /a2a/tasks/:id`, `POST /a2a/tasks/:id/cancel`
- Tools mapped to A2A skills by domain (Incident Management, CMDB, Security, etc.)

#### HTTP REST API
- `GET /api/tools` — List all tools with schemas
- `POST /api/tool` — Execute any tool via REST
- `GET /api/resources`, `GET /api/resource?uri=...` — Read MCP resources
- `GET /api/prompts` — List slash commands
- `GET /api/instances`, `POST /api/instances/switch` — Instance management

#### Web Dashboard
- Dark-theme dashboard at `GET /` when HTTP transport is active
- Tool explorer with search, tool executor, instance status

#### Dynamic Schema Discovery
- **`discover_table`** — Reads table schema from `sys_dictionary` at runtime
- Generates dynamic CRUD tools: `dynamic_query_<table>`, `dynamic_get_<table>`, `dynamic_create_<table>`, `dynamic_update_<table>`, `dynamic_delete_<table>`
- 30-minute TTL cache, schema fallback via record probing

#### Now Assist Skill Management
- `create_now_assist_skill` — Create Now Assist skills with input/output schemas
- `list_now_assist_skills` — Query available skills
- `get_now_assist_skill` — Get skill details
- `test_now_assist_skill` — Test skill execution via Now Assist API

#### AI Agent Framework
- `create_ai_agent` — Create AI agents with automatic ACL generation
- `list_ai_agents`, `get_ai_agent` — Query and inspect agents
- `create_agentic_workflow` — Create agent workflow definitions

#### CMDB Reconciliation Engine
- `cmdb_find_duplicates` — Detect duplicate CIs by configurable matching fields
- `cmdb_find_orphans` — Find CIs with no relationships
- `cmdb_find_stale` — Find CIs not updated in N days
- `cmdb_reconcile` — Merge, retire, or remove with dry-run support

#### Multi-Agent Orchestration
- `create_playbook` — Define reusable multi-step tool chains
- `execute_playbook` — Execute playbooks with context passing between steps
- `list_playbooks` — Query playbook definitions

#### Fluent / now-sdk Integration
- `fluent_explain` — Look up ServiceNow platform conventions via now-sdk
- `fluent_init` — Scaffold new Fluent applications
- `fluent_build` — Build Fluent projects
- `fluent_validate` — Validate Fluent code
- New `FLUENT_ENABLED` permission tier

#### ML Enhancements
- `ml_similar_incidents` — Find similar past incidents by keyword analysis
- `ml_auto_categorize` — Auto-categorize records based on description analysis

#### Encoded Query Reference
- `@query-syntax` MCP resource — comprehensive ServiceNow query syntax documentation
- Includes operators, date functions, dot-walking, common patterns, anti-patterns
- Prevents LLM hallucination on encoded query syntax

#### ATF Suite Generation Capability
- `build-atf-suite` Apex capability — generates runnable ATF test suites from any artifact
- Supports basic, standard, and comprehensive coverage levels

### Changed
- Server version bumped to 4.0.0
- `server.ts` refactored with `createServer()` factory for transport flexibility
- `getTools()` now includes dynamically discovered tables
- Tool router extended with discovery and dynamic tool handlers

### Stats
- Total static tools: **394** (up from 371 in v3.1)
- Dynamic tools: **unlimited** (via discover_table)
- New test coverage: **195 tests** (up from 88)
- New capabilities: **27** (up from 26)

---

## [2.6.0] — 2026-03-28

### Added
- **Generic CRUD tools** — `create_record`, `update_record`, `delete_record` for any ServiceNow table (requires `WRITE_ENABLED=true`)
- **Fluent Query** — `fluent_query` tool with GlideQuery-style chained queries (where, select, aggregate, groupBy, orderBy)
- **Batch API** — `batch_request` tool for multi-operation batching (50-70% fewer round-trips, up to 50 operations per batch)
- **Server-side scripting** — `execute_script` tool for GlideRecord/GlideQuery execution on the instance
- Added new tools to `platform_developer`, `ai_developer`, `system_administrator`, `devops_engineer`, `portal_developer`, and `integration_engineer` packages

### Fixed
- **Permission gating defect** — `executeNowAssistToolCall()` and `executeScriptToolCall()` called permission checks before checking tool name, blocking unrelated tools from executing. Now returns `null` for unrelated tools before checking permissions.
- `execute_background_script` no longer incorrectly requires `NOW_ASSIST_ENABLED`

### Stats
- Total tools: **400+** (371 actual, up from 368 in v2.5)

---

## [2.4.0] — 2026-02-22

### Added

#### Zero-Config Setup Wizard
- **`npx nowaikit setup`** — interactive CLI wizard replaces all manual config file editing
  - Auto-detects installed AI clients: Claude Desktop, Cursor, VS Code, Windsurf, Continue.dev, Claude Code, Codex, Gemini
  - Tests ServiceNow connection before writing any config
  - Writes directly to each client's config file — no copy-paste required
  - `--add` flag to add additional instances to existing config
- **`nowaikit auth login/logout/whoami`** — per-user OAuth Authorization Code flow
  - Tokens stored in `~/.config/nowaikit/tokens.json`
  - Queries run in each user's own ServiceNow ACL context (no shared admin account)
- **`nowaikit instances list/remove`** — manage configured instances

#### Slash Commands (`/` — MCP Prompts)
Built-in prompt templates that appear in Claude Desktop, Cursor, and any MCP-aware client:
- `/morning-standup` — P1/P2 incidents, today's changes, SLA breaches
- `/my-tickets` — open tasks/incidents assigned to current user
- `/p1-alerts` — active P1 incidents with time-open and assignee
- `/my-changes` — pending change requests and approval status
- `/knowledge-search` — search KB with freetext query
- `/create-incident` — guided incident creation form
- `/sla-breaches` — records currently breaching SLA
- `/ci-health` — CMDB CI health check
- `/run-atf` — trigger ATF test suite
- `/switch-instance` — interactive instance picker
- `/deploy-updateset` — guided update set commit flow
- Custom commands via `nowaikit.commands.json`

#### @ Mentions (`@` — MCP Resources)
Named data references users can pull into AI context with `@`:
- `@my-incidents` — open incidents assigned to current user
- `@open-changes` — open change requests pending approval
- `@sla-breaches` — records breaching SLA
- `@instance:info` — current instance metadata
- `@ci:<name>` — CMDB record by name
- `@kb:<title>` — Knowledge article by title

#### HTTP API Server (`nowaikit serve`)
- `node dist/http-server.js` / `npm run serve` — REST wrapper around all MCP tools
- `POST /api/tool` — call any tool by name with params
- `GET /api/tools` — list all 400+ tools
- `GET /api/health` — health check + instance info
- `GET /api/resources` — list @ resources
- `GET /api/resource?uri=...` — read a resource
- `GET /api/prompts` — list slash commands
- Bearer token auth via `NOWAIKIT_API_KEY`
- CORS headers configurable via `CORS_ORIGIN`
- Enables Lovable, Bolt, v0, Replit apps to call ServiceNow without credentials in the browser

#### Web Dashboard
- Served at `GET /` and `GET /dashboard` by the HTTP server
- Dark-theme UI with sidebar navigation
- Pages: health overview, instance list, tool browser (search), slash commands, @ resources, audit log viewer
- No build step — fully self-contained HTML/CSS/JS

#### SSO / OIDC Authentication
- `GET /auth/login` — redirects browser to IdP (Okta, Entra, etc.)
- `GET /auth/callback` — OIDC Authorization Code exchange + ServiceNow token exchange (JWT Bearer grant, RFC 7523)
- Config: `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_REDIRECT_URI`
- `orgConfig.require_sso` enforcement for enterprise deployments

#### Audit Logging
- Every tool call, resource read, and prompt resolve is logged as JSONL
- Destinations: file (`~/.config/nowaikit/audit.jsonl`), webhook (`AUDIT_WEBHOOK_URL`), stdout
- Wired into both MCP server (`server.ts`) and HTTP API server (`http-server.ts`)
- Log fields: timestamp, event type, tool/resource/prompt name, instance, authMode, user, success, durationMs, error

#### Org / Team Policy (`nowaikit.org.json`)
- Admin-deployable config for enterprise teams (MDM/GPO)
- Enforces: allowed instance URLs, locked tool package, max permission tier, SSO requirement, allowed AI clients, write/record limits
- Load order: `NOWAIKIT_ORG_CONFIG` env → `/etc/nowaikit/org.json` → `./nowaikit.org.json`
- Org name and logo shown in health API response

#### Per-User Execution Context
- Three auth modes: `service-account` (default), `per-user` (OAuth per user), `impersonation` (`X-Sn-Impersonate` header)
- `withUser()` method on ServiceNow client to inject user context
- All queries can run in the individual user's ServiceNow ACL context — no shared admin account bypassing data controls

#### Electron Desktop App (`desktop/`)
- Full cross-platform desktop application: Electron 33 + React 18 + TypeScript + Vite
- 8-step first-run setup wizard (same flow as CLI, but visual)
- Pages: Dashboard (health cards), Instances, Tools (searchable grid), Logs
- System tray integration and auto-updates via `electron-updater` + GitHub Releases
- Packages to `.dmg` (macOS, notarized), `.exe` NSIS (Windows), `.AppImage` + `.deb` (Linux)
- Bundles nowaikit HTTP server — no separate installation required
- See `desktop/BUILDING.md` for build and code-signing instructions

#### Smithery Registry (`smithery.yaml`)
- One-command install: `smithery install nowaikit`
- GUI config schema mapping all env vars to form fields

### Changed
- `src/server.ts` registers `prompts` capability alongside tools and resources
- `src/servicenow/types.ts` — added `AuthMode` type and new `ServiceNowConfig` fields
- `src/servicenow/client.ts` — added `withUser()`, `getImpersonateHeader()`, `X-Sn-Impersonate` support
- `package.json` — added `bin: { nowaikit }`, `serve` and `setup` scripts; new deps: `@inquirer/prompts`, `chalk`, `commander`, `ora`
- Total tools: 400+; all tools now fully audit-logged

---

## [2.3.0] — 2026-02-22

### Added

#### New Tool Capabilities
- **Scoped Applications (App Studio)** (4 tools): `list_scoped_apps`, `get_scoped_app`, `create_scoped_app`, `update_scoped_app`
- **Report Creation** (2 tools): `create_report`, `update_report`
- **Dashboard Creation** (2 tools): `create_dashboard`, `update_dashboard`
- **Portal & Page Creation** (2 tools): `create_portal`, `create_portal_page`
- **Catalog Item Management** (2 tools): `create_catalog_item`, `update_catalog_item`
- **Approval Rules** (1 tool): `create_approval_rule`

#### Role-Based Packages Extended
- `platform_developer` — now includes scoped application tools
- `portal_developer` — now includes portal and page creation
- `catalog_builder` — now includes catalog item creation and approval rule tools
- `system_administrator` — now includes report and dashboard creation

### Changed
- MCP server version bumped to 2.3.0
- Total tools: 270+ → 400+

---

## [2.2.0] — 2026-02-22

### Added

#### New Tool Modules (42 new tools)
- **System Properties** (12 tools): `get_system_property`, `set_system_property`, `list_system_properties`, `delete_system_property`, `search_system_properties`, `bulk_get_properties`, `bulk_set_properties`, `export_properties`, `import_properties`, `validate_property`, `list_property_categories`, `get_property_history`
- **Update Set Management** (8 tools): `get_current_update_set`, `list_update_sets`, `create_update_set`, `switch_update_set`, `complete_update_set`, `preview_update_set`, `export_update_set`, `ensure_active_update_set`
- **Virtual Agent Authoring** (7 tools): `create_va_topic`, `update_va_topic`, `get_va_topic`, `list_va_topics_full`, `get_va_conversation`, `list_va_conversations`, `list_va_categories`
- **IT Asset Management** (8 tools): `list_assets`, `get_asset`, `create_asset`, `update_asset`, `retire_asset`, `list_software_licenses`, `get_license_compliance`, `list_asset_contracts`
- **DevOps & Pipeline Tracking** (7 tools): `list_devops_pipelines`, `get_devops_pipeline`, `list_deployments`, `get_deployment`, `create_devops_change`, `track_deployment`, `get_devops_insights`

#### New Role-Based Tool Packages
- `devops_engineer` — DevOps, pipelines, update sets, change management (~25 tools)
- `itam_analyst` — Asset CRUD, license compliance, contracts (~15 tools)

#### Documentation & Banner
- Replaced stale stats in `docs/assets/banner.svg` (270+ tools, 15+ AI clients, 120+ examples)
- Added Google AI Studio step-by-step setup guide
- Added VS Code native MCP (1.99+) setup guide (no subscription required)
- Updated all tool counts across README, TOOLS.md, TOOL_PACKAGES.md, EXAMPLES.md to 270+
- Replaced all "21 modules" references with "all ServiceNow modules"
- Removed "Free, Forever" emphasis; replaced with accurate MIT license note

---

## [2.1.0] — 2026-02-21

### Added

#### New Tool Modules (102 new tools)
- **HR Service Delivery** (12 tools): `create_hr_case`, `get_hr_case`, `update_hr_case`, `list_hr_cases`, `close_hr_case`, `list_hr_services`, `get_hr_service`, `get_hr_profile`, `update_hr_profile`, `list_hr_tasks`, `create_hr_task`, `get_hr_case_activity`
- **Customer Service Management** (11 tools): `create_csm_case`, `get_csm_case`, `update_csm_case`, `list_csm_cases`, `close_csm_case`, `get_csm_account`, `list_csm_accounts`, `get_csm_contact`, `list_csm_contacts`, `get_csm_case_sla`, `list_csm_products`
- **Security Operations & GRC** (11 tools): `create_security_incident`, `get_security_incident`, `update_security_incident`, `list_security_incidents`, `list_vulnerabilities`, `get_vulnerability`, `update_vulnerability`, `list_grc_risks`, `get_grc_risk`, `list_grc_controls`, `get_threat_intelligence`
- **Flow Designer & Process Automation** (10 tools): `list_flows`, `get_flow`, `trigger_flow`, `get_flow_execution`, `list_flow_executions`, `list_subflows`, `get_subflow`, `list_action_instances`, `get_process_automation`, `list_process_automations`
- **Service Portal & UI Builder** (14 tools): `list_portals`, `get_portal`, `list_portal_pages`, `get_portal_page`, `list_portal_widgets`, `get_portal_widget`, `create_portal_widget`, `update_portal_widget`, `list_widget_instances`, `list_ux_apps`, `get_ux_app`, `list_ux_pages`, `list_portal_themes`, `get_portal_theme`
- **Integration & Middleware** (19 tools): REST Messages, Transform Maps, Import Sets, Event Registry, OAuth/Credentials
- **Notifications & Attachments** (12 tools): `list_notifications`, `get_notification`, `create_notification`, `update_notification`, `list_email_logs`, `get_email_log`, `list_attachments`, `get_attachment_metadata`, `delete_attachment`, `upload_attachment`, `list_email_templates`, `list_notification_subscriptions`
- **Performance Analytics & Data Quality** (13 tools): PA indicators, scorecards, time-series, dashboards, data completeness checks

#### Enhancements to Existing Modules (16 tools)
- **Scripting** (+11 tools): `list_ui_policies`, `get_ui_policy`, `create_ui_policy`, `list_ui_actions`, `get_ui_action`, `create_ui_action`, `update_ui_action`, `list_acls`, `get_acl`, `create_acl`, `update_acl`
- **Reporting** (+5 tools): `get_scheduled_job`, `create_scheduled_job`, `update_scheduled_job`, `trigger_scheduled_job`, `list_job_run_history`
- **Now Assist** (+1 tool): `generate_work_notes` — AI-drafted work notes for any record

#### New Role-Based Tool Packages
- `portal_developer` — Service Portal / UI Builder focused (~35 tools)
- `integration_engineer` — REST Messages, Transform Maps, Events (~30 tools)

#### ServiceNow Client Enhancements
- `uploadAttachment(table, recordSysId, fileName, contentType, contentBase64)` — Binary upload to Attachment API (`/api/now/attachment/file`)

#### Documentation
- Expanded `README.md` with beginner and advanced setup guides for 12 AI clients (Claude Desktop, Claude Code, Cursor, VS Code, Windsurf, ChatGPT, Gemini, Codex, Cline, Amazon Q, JetBrains AI, Docker)
- Updated `docs/TOOLS.md` — full 230-tool reference
- Updated `docs/TOOL_PACKAGES.md` — 12-package documentation
- Updated `docs/SCRIPTING.md` — UI Policies, UI Actions, ACL management guide
- Updated `docs/REPORTING.md` — Scheduled job CRUD and execution history
- Updated `EXAMPLES.md` — 120+ usage examples with new module examples

### Changed
- `src/server.ts` MCP server version bumped to `2.1.0`
- `src/tools/index.ts` expanded with 4 new module imports and 2 new packages
- Total tools: 112 → 230 (+118 net, includes HRSD/CSM/Security/Flow from imported modules)
- Total modules: 17 → 21

---

## [2.0.0] — 2025-02-20

### Added

#### Core Architecture
- Modular domain-based tool architecture — each domain has its own `src/tools/domain.ts` file
- Role-based tool packaging via `MCP_TOOL_PACKAGE` environment variable (10 packages)
- Four-tier permission system (`WRITE_ENABLED`, `CMDB_WRITE_ENABLED`, `SCRIPTING_ENABLED`, `NOW_ASSIST_ENABLED`)
- `src/utils/permissions.ts` — centralized permission gate functions
- ATF execution gating via `ATF_ENABLED` environment variable

#### New Tool Domains (97 new tools, 112 total)
- **Incident Management** (7 tools): `create_incident`, `get_incident`, `update_incident`, `resolve_incident`, `close_incident`, `add_work_note`, `add_comment`
- **Problem Management** (4 tools): `create_problem`, `get_problem`, `update_problem`, `resolve_problem`
- **Change Management** (5 tools): `get_change_request`, `list_change_requests`, `update_change_request`, `submit_change_for_approval`, `close_change_request`
- **Task Management** (4 tools): `get_task`, `list_my_tasks`, `update_task`, `complete_task`
- **Knowledge Base** (6 tools): `list_knowledge_bases`, `search_knowledge`, `get_knowledge_article`, `create_knowledge_article`, `update_knowledge_article`, `publish_knowledge_article`
- **Service Catalog** (4 tools): `list_catalog_items`, `search_catalog`, `get_catalog_item`, `order_catalog_item`
- **Approvals** (4 tools): `get_my_approvals`, `list_approvals`, `approve_request`, `reject_request`
- **SLA** (2 tools): `get_sla_details`, `list_active_slas`
- **User & Group Management** (8 tools): `list_users`, `create_user`, `update_user`, `list_groups`, `create_group`, `update_group`, `add_user_to_group`, `remove_user_from_group`
- **Reporting & Analytics** (8 tools): `list_reports`, `get_report`, `run_aggregate_query`, `trend_query`, `get_performance_analytics`, `export_report_data`, `get_sys_log`, `list_scheduled_jobs`
- **ATF Testing** (9 tools): `list_atf_suites`, `get_atf_suite`, `run_atf_suite`, `list_atf_tests`, `get_atf_test`, `run_atf_test`, `get_atf_suite_result`, `list_atf_test_results`, `get_atf_failure_insight`
- **Now Assist / AI** (10 tools): `nlq_query`, `ai_search`, `generate_summary`, `suggest_resolution`, `categorize_incident`, `get_pi_models`, `get_virtual_agent_topics`, `trigger_agentic_playbook`, `get_ms_copilot_topics`, `get_virtual_agent_stream`
- **Scripting** (16 tools): Business rules, script includes, client scripts, changesets (full CRUD)
- **Agile / Scrum** (9 tools): Stories, epics, scrum tasks (full CRUD)

#### Latest Release API Support
- Now Assist Agentic Playbooks (`POST /api/sn_assist/playbook/trigger`)
- ATF Failure Insight (`GET /api/now/table/sys_atf_failure_insight`)
- AI Search (`GET /api/now/ai_search/search`)
- Predictive Intelligence with LightGBM (`POST /api/sn_ml/solution/{id}/predict`)
- Performance Analytics API (`GET /api/now/pa/widget/{sys_id}`)
- Stats/Aggregate API (`GET /api/now/stats/{table}`)
- Microsoft Copilot 365 topic bridge (`/api/sn_assist/copilot/topics`)
- Virtual Agent streaming API

#### Client Integration Support
- **Claude Desktop**: Basic Auth and OAuth config templates (`clients/claude-desktop/`)
- **Claude Code**: Setup guide with `claude mcp add` commands
- **OpenAI Codex / GPT-4.1**: Python function-calling client (`clients/codex/servicenow_openai_client.py`)
- **Google Gemini / Vertex AI**: Python function-calling client (`clients/gemini/servicenow_gemini_client.py`)
- **Cursor**: MCP config files for basic and OAuth (`clients/cursor/.cursor/`)
- **VS Code**: MCP config files with extensions recommendations (`clients/vscode/.vscode/`)
- All clients include both `.env.basic.example` and `.env.oauth.example` files

#### ServiceNow Client Enhancements
- `createRecord(table, data)` — POST to Table API
- `updateRecord(table, sysId, data)` — PATCH to Table API
- `deleteRecord(table, sysId)` — DELETE from Table API
- `callNowAssist(endpoint, payload)` — POST to Now Assist / AI endpoints
- `runAggregateQuery(table, groupBy, aggregate, query)` — GET Stats API

#### Documentation
- Comprehensive `README.md` with beginner and advanced developer guides
- `docs/TOOLS.md` — full 112-tool reference with parameters and permissions
- `docs/TOOL_PACKAGES.md` — role-based package documentation
- `docs/CLIENT_SETUP.md` — unified setup guide for all 6 AI clients
- `docs/NOW_ASSIST.md` — Now Assist / AI integration guide
- `docs/ATF.md` — ATF testing guide with Failure Insight walkthrough
- `docs/SCRIPTING.md` — scripting management guide with latest release notes
- `docs/REPORTING.md` — reporting and analytics guide
- `docs/MULTI_INSTANCE.md` — multi-instance setup guide
- Per-client `SETUP.md` in each `clients/*/` directory
- `instances.example.json` — multi-instance config template

#### Configuration
- Updated `.env.example` with all new environment variables

### Changed
- `src/tools/index.ts` refactored into a domain router with package filtering
- Original 15 tools migrated to `src/tools/core.ts` (unchanged behavior)
- `src/servicenow/types.ts` expanded with 100+ new interfaces
- Version bumped from 1.0.0 to 2.0.0

---

## [1.0.0] — 2025-02-12

### Added
- Initial release with 15 tools
- Core platform tools: query records, get record, get table schema, get user, get group
- CMDB tools: search CI, get CI, list relationships
- ITOM tools: list discovery schedules, list MID servers, list active events, CMDB health dashboard, service mapping summary
- ITSM: create change request
- Experimental: natural language search, natural language update
- Basic Auth and OAuth 2.0 support
- Read-only by default with `WRITE_ENABLED` flag
- Vitest test suite
