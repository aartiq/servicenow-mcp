---
name: nowaikit-scan-upgrade
description: "Upgrade Readiness Check. Check deprecated APIs, incompatible patterns, and plugin conflicts before upgrading to the next ServiceNow release. Uses the NowAIKit MCP server for live ServiceNow data."
---

# Upgrade Readiness Check

This skill needs the NowAIKit MCP server connected to a ServiceNow instance (run `npx nowaikit setup` once). It works read-only unless the user has enabled writes.

## Inputs

Ask the user for these if they did not give them:

- **target_release**: Target ServiceNow release family (e.g. "brazil"). If omitted, checks against the next family after the one the instance runs (read from glide.buildtag.last).

## NowAIKit tools this skill uses

`get_release_info`, `get_dashboard_migration_status`, `get_acl_posture`, `list_business_rules`, `list_script_includes`, `list_client_scripts`, `query_records`, `list_system_properties`, `get_table_schema`, `get_instance_scan_findings`

## Instructions

**Target Release:** {target_release}

This capability scans every scriptable and configurable artifact type for patterns
that will break, degrade, or behave differently after upgrading to the target release.
The output is a migration risk matrix that tells you exactly what to fix before upgrading.

CRITICAL INSTRUCTION: Scan ALL artifact types listed in each section. Upgrade issues
hide everywhere, a single `Packages.java` call in an obscure UI Page processor can
block an entire upgrade.

## 0. Which release, and what changes on the way

Start with `get_release_info` (it reads glide.buildtag.last). Name the current family and patch, the target family, and whether the target is GA or early availability. Use its `changes_to_check` and `instance_checks`: every check has a live count and a list link, so cite them and link them.
Release families as of December 2026: Brazil is the current GA family (Patch 2 was the GA build, Patch 3 shipped 2026-12-08). Canada is planned next but unconfirmed (third-party calendars only), so never present it as a target. Older names such as Zurich, Yokohama or Xanadu are still accepted as targets.

Known changes that can break or change behaviour:

### Australia
- **REST API:** POST /now/attachment/file returns 403 (not 401) when an ACL denies the upload. Check: Integrations that treat 401 as "re-authenticate" and anything else as fatal.
- **Scripting:** GlideElementDynamicAttribute is removed. Check: Scripts that reference GlideElementDynamicAttribute.
- **Forms:** g_form.setValue and clearValue do nothing on strict read-only fields. Check: Client scripts and UI policies that set values on fields marked read-only.
- **Party Management and Service Order:** Some field names were renamed. Check: Scripts, reports and integrations that read Party Management or Service Order fields.
- **UI:** UI11 and UI15 are deprecated; Core UI homepages are legacy. Check: Users and homepages still on UI15 or UI11.
- **Analytics:** Legacy Performance Analytics (Core UI) dashboards are no longer supported; new Core UI content creation ends with 2027. Check: pa_dashboards still in use and not yet moved to Platform Analytics (par_dashboard).

### Brazil (current GA family)
- **Scripting:** GlideRecord.getRefRecord() enforces cross-scope access rules. Check: Scoped scripts that call getRefRecord() on records from other scopes.
- **Scripting:** glide.sys.fencing.restricted_caller_access.invalidation_mode defaults to SCRIPT_ENGINE from Patch 2. Check: Restricted caller access records and cross-scope calls that relied on the old invalidation.
- **UI:** TinyMCE is upgraded to 8.3. Check: HTML field customisations, TinyMCE plugins and toolbar properties.
- **Authentication:** Basic auth is being restricted through an allowlist (tracking and enforce modes) ahead of deprecation. Check: Integration users that call the API with Basic auth and lack snc_basic_auth_api_access or web service access only.
- **Access control:** ACLs that reference a role that does not exist deny everyone (glide.security.acl_with_invalid_roles_strict_deny). Check: sys_security_acl_role rows whose role is missing.
- **AI:** Access is deny-by-default for AI agent, agentic workflow, Now Assist skill, flow and flow action records. Check: AI agents, workflows, skills and flows without an execute ACL for the people who use them.
- **Performance (Patch 3, 2026-12-08):** glide.query_cache.enabled now defaults to false. Check: Instances that relied on the query cache; compare transaction times before and after the patch.
- **Instance Scan (Patch 3, 2026-12-08):** All eight Access Auditor Suite scan checks are switched off instance-wide. Check: Access Auditor checks you run on a schedule or in a pipeline; turn back on the ones you need.
- **Service Catalog (Patch 3, 2026-12-08):** Catalog reference variables whose value is not a valid sys_id are discarded during the upgrade, with no way back. Check: Reference variables (and their stored answers) that hold names or other text instead of a sys_id; export them before the upgrade.
- **GraphQL (Patch 3, 2026-12-08):** New property glide.graphql.require_snc_internal. Check: Custom GraphQL schemas called by users without the snc_internal role.
- **Developer sandboxes (Patch 3, 2026-12-08):** Developer sandboxes now survive upgrades. Check: Sandbox clean-up routines that expected the upgrade to remove sandboxes.

Security advisories: `get_release_info` also returns `security_advisories`, the build checked against the fixed builds of CVE-2026-138442 (KB3241765, CVSS 9.3). The fixed-build lists come from secondary sources and the KB needs a login, so report "listed as fixed" or "check the KB", never "vulnerable".
Also use `get_dashboard_migration_status` (legacy PA dashboards are unsupported from Australia) and `get_acl_posture` (ACLs naming missing roles deny everyone from Brazil). The upgrade history in `get_release_info` shows how many records were skipped last time; skipped-record details need an admin account.

## 1. Deprecated API Usage Across All Scripts

Scan ALL scriptable artifact types for deprecated API calls that will break or behave
differently in newer releases:

### Artifact Types to Scan
- **Business Rules** (`sys_script`)
- **Script Includes** (`sys_script_include`)
- **Client Scripts** (`sys_script_client`)
- **Fix Scripts** (`sys_script_fix`)
- **Scheduled Jobs** (`sysauto_script`)
- **UI Actions** (`sys_ui_action`)
- **UI Pages** (`sys_ui_page`), processing scripts + client scripts
- **UI Macros** (`sys_ui_macro`)
- **Catalog Client Scripts** (`catalog_script_client`)
- **Script Actions** (`sysevent_script_action`)
- **Processors** (`sys_processor`)
- **Transform Map Scripts** (`sys_transform_script`)
- **Scripted REST Resources** (`sys_ws_operation`)
- **REST Message Function Scripts** (`sys_rest_message_fn`)
- **MID Server Script Includes** (`ecc_agent_script_include`)
- **Flow Designer Script Steps** (within `sys_hub_action_instance`)
- **SP Widget Server/Client Scripts** (`sp_widget`)

### Deprecated Patterns to Flag

**Server-Side (High Risk):**
- `Packages.java.*`, Java package imports (blocked in scoped apps, deprecated in global)
- `GlideRecord.getDisplayValue()` without field parameter
- `current.getDisplayValue()` in async BRs (current not available)
- `GlideRecord.getRowCount()`, performance issues, use `getRowCount` with caution
- `getReference()`, synchronous reference lookup, use GlideRecord query
- `gs.print()`, replaced by `gs.info()`
- `gs.log()`, use scoped `gs.debug()` / `gs.info()` / `gs.warn()` / `gs.error()`
- `GlideHTTPClient`, use `sn_ws.RESTMessageV2`
- `XMLDocument` / `XMLDocument2` deprecated methods
- `GlideEmailOutbound` direct usage, use Event + Notification pattern

**Client-Side (High Risk):**
- `GlideDialogWindow`, replaced by `GlideModal` / UI Builder modals
- `GlideAjax.getXMLWait()`, synchronous, use `getXML()` with callback
- `g_form.getReference()` without callback (synchronous)
- `gel()` / `gel_dec()`, legacy DOM functions
- `$j()` / `$$()`, Prototype.js selectors (removed in newer UI)
- `g_list` API changes across versions
- `GlideDialogForm` deprecated constructors

**Output:** Table of deprecated calls with artifact, location, risk level, and replacement API

## 2. Hardcoded Sys IDs

Scan ALL scriptable artifacts for hardcoded sys_id values (32-character hex strings):

- Regex pattern: `/[0-9a-f]{32}/` in script bodies
- For each found sys_id, identify what record it references (if possible)
- Sys IDs that differ between instances WILL break during upgrade/clone

### Common Problem Areas
- Hardcoded user sys_ids (should use `gs.getUserID()` or properties)
- Hardcoded group sys_ids (should use `getByName()` or reference qualifiers)
- Hardcoded catalog item / variable sys_ids (differ per instance)
- Hardcoded table sys_ids (`sys_db_object` records)
- Hardcoded update set / application sys_ids

### Exceptions (Lower Risk)
- System tables and OOB records that are consistent across instances
- Dictionary references to well-known OOB fields

**Output:** Hardcoded sys_id inventory with artifact, sys_id, referenced record (if resolved), and risk

## 3. Direct Table Queries That Should Use APIs

Scan scripts for direct GlideRecord queries on tables that have dedicated APIs:

- **`sys_user_has_role`**, use `gs.hasRole()` / `GlideUser.hasRole()`
- **`sys_user_group`** / **`sys_user_grmember`**, use `gs.getUser().isMemberOf()`
- **`sys_properties`**, use `gs.getProperty()` / `gs.setProperty()`
- **`sys_choice`**, use `GlideChoice` API
- **`cmdb_ci`** and subclasses, use CMDB APIs where available
- **`sys_attachment`**, use `GlideSysAttachment` API
- **`sys_journal_field`**, use `current.work_notes.getJournalEntry()`
- **`task_sla`**, use `SLACalculation` API

Direct table queries bypass business logic, ACLs, and may break when table schemas change.

**Output:** List of direct query patterns with artifact, table queried, and recommended API

## 4. Version-Specific Behavior Assumptions

Scan for patterns that assume specific platform behavior which changes across releases:

- **Execution order assumptions:** Business Rules relying on specific execution order
  (order field < 100 or > 900 may conflict with OOB rules in new releases)
- **Null handling changes:** `current.field == null` vs `current.field.nil()` behavior differences
- **Scope isolation changes:** Global scripts accessing scoped resources or vice versa
- **GlideRecord query behavior:** `get()` vs `addQuery()` + `query()` subtle differences across versions
- **Security context changes:** `gs.getUser()` behavior in scheduled job context
- **Time zone handling:** `GlideDateTime` parsing differences
- **REST API versioning:** `/api/now/v1` vs `/api/now/v2` differences

**Output:** Behavior-dependent patterns with artifact, assumption, and risk if behavior changes

## 5. Plugin Compatibility

Use `query_records` on `v_plugin` and `list_system_properties` to check:

- **Active plugins** against known compatibility matrix for target release
- **Plugin dependencies:** plugins requiring other plugins that may be deprecated
- **Store apps** that may not have a compatible version for target release
- **Plugin activation order** dependencies that may change
- **Demo data plugins** active in production (may interfere with upgrades)
- **Legacy plugins** replaced by new functionality in target release:
  - Legacy Workflow → Flow Designer
  - Legacy Portal → Service Portal / Next Experience
  - Legacy CMDB → CMDB Workspace
  - Legacy Reporting → Performance Analytics

**Output:** Plugin compatibility matrix with status (compatible/deprecated/unknown/at-risk)

## 6. Custom UI & Navigation Compatibility

Use `query_records` to scan UI artifacts that may break with UI framework changes:

### Classic UI → Next Experience Migration
- **UI Pages** (`sys_ui_page`), Jelly-based pages will not render in Next Experience
- **UI Macros** (`sys_ui_macro`), Jelly macros are Classic UI only
- **Formatters** (`sys_ui_formatter`), may need workspace equivalents
- **Homepage widgets** (`sys_ui_hp_publisher`), replaced by dashboard/workspace
- **Content blocks**, Classic CMS content not compatible with Next Experience

### Service Portal → Next Experience
- **SP Widgets** (`sp_widget`) using AngularJS 1.x, no path to Next Experience without rewrite
- **Angular Providers**, will need migration to Seismic components
- **SP Pages** with custom CSS that may conflict with Next Experience theming
- **SP Themes** and CSS includes, not compatible with workspace theming

### Navigation
- **Custom modules** (`sys_app_module`) with URL-type links to Classic UI pages
- **Application menus** relying on Classic UI navigation structure
- **Interceptors** (`sys_ui_interceptor`), behavior may change

**Output:** UI migration risk matrix per artifact type with estimated rewrite effort

## 7. Java Package Imports in Scripts

Scan ALL server-side scripts for Java package usage via `Packages.*`:

### Patterns to Find
- `Packages.java.lang.*` (String, Integer, etc.)
- `Packages.java.util.*` (ArrayList, HashMap, etc.)
- `Packages.java.io.*` (File, InputStream, etc.)
- `Packages.java.net.*` (URL, HttpURLConnection, etc.)
- `Packages.javax.*` (xml, crypto, etc.)
- `Packages.org.*` (apache, json, etc.)
- `Packages.com.glide.*` (direct Glide Java API access)
- `Packages.com.snc.*` (ServiceNow internal Java classes)

### Migration Path
- `Packages.java.util.ArrayList` → use JavaScript arrays `[]`
- `Packages.java.util.HashMap` → use JavaScript objects `{}`
- `Packages.java.lang.String` → use JavaScript string methods
- `Packages.java.io.*` → use `GlideSysAttachment`, `sn_ws.RESTMessageV2`
- `Packages.com.glide.*` → use documented Scoped API equivalents

Java imports are BLOCKED in scoped applications and will be removed in future releases.

**Output:** Java import inventory with artifact, import path, usage context, and JavaScript replacement

## 8. Undocumented & Internal API Usage

Scan for usage of undocumented/internal APIs that can break without notice:

- **`GlideController`** methods not in public documentation
- **`GlideappCalculationHelper`** and other `Glideapp*` internal classes
- **`GlidePluginManager`** direct calls (use `gs.hasPlugin()` instead)
- **`GlideUpdateManager`** / `GlideUpdateSet` internal methods
- **`TableUtils`** undocumented methods
- **`GlideDBObjectManager`** direct access
- **Internal REST endpoints** (`/xmlstats.do`, `/navpage.do`, `/stats.do`)
- **`SNC.*`** namespace calls (internal ServiceNow classes)
- **`global.*`** scope crossover calls in scoped apps
- **`new GlideScriptEvaluator()`** and similar internal evaluators

**Output:** Undocumented API inventory with artifact, API call, risk level, and documented alternative

## Instance Scan findings

ServiceNow's own Instance Scan checks already flag many of these issues. Call `get_instance_scan_summary` with `categories: "upgradability"` (or `get_instance_scan_findings` filtered by category) and use the results as evidence alongside your own checks. In direct mode this data is in the `instance_scan_*` sections.

- Upgradability checks, and suites such as Deprecated APIs, flag code and configuration that breaks or needs review on upgrade. Add them to the blocker and warning lists.
- Use the findings by table to say which customised areas need regression testing after the upgrade.
- Quote the scan result number and run date you rely on, and the finding count per check. Give the trend against the previous run where the data has one.
- Use each check's resolution details as the starting point for the recommendation, and avoid listing the same issue twice when your own analysis and a scan check find it.
- If no saved scan covers these categories, or the latest run is old, say so and recommend running the relevant suite (for example with the scan-instance skill and `--run-scan`).

**Output:** Instance Scan evidence table: check, category, priority, findings, trend, recommendation

## Upgrade Readiness Report Format

Compile ALL findings into this structure:

```
UPGRADE READINESS REPORT
========================
Target Release: {target_release}
Current Version: [detected from instance]
Date: [current date]

READINESS SCORE
  Overall: [Ready / Ready with Caveats / Not Ready]
  Estimated remediation: [X hours/days]

MIGRATION RISK MATRIX
------------------------------------------------------------
| Artifact Type          | Count | Risk   | Effort         |
|-----------------------|-------|--------|----------------|
| Deprecated APIs       | X     | [H/M/L]| [hours/days]   |
| Hardcoded sys_ids     | X     | [H/M/L]| [hours/days]   |
| Direct table queries  | X     | [H/M/L]| [hours/days]   |
| Version assumptions   | X     | [H/M/L]| [hours/days]   |
| Plugin conflicts      | X     | [H/M/L]| [hours/days]   |
| UI compatibility      | X     | [H/M/L]| [hours/days]   |
| Java imports          | X     | [H/M/L]| [hours/days]   |
| Undocumented APIs     | X     | [H/M/L]| [hours/days]   |
------------------------------------------------------------

RISK DEFINITIONS
  HIGH, Will break during or after upgrade; must fix before upgrade
  MEDIUM, May cause issues; should fix before upgrade
  LOW, Minor risk; can fix after upgrade

BLOCKING ISSUES (must resolve before upgrade)
1. [issue + affected artifact]

PRE-UPGRADE CHECKLIST
[ ] All deprecated APIs replaced
[ ] Hardcoded sys_ids converted to properties
[ ] Plugin compatibility verified
[ ] Custom UI migration plan created
[ ] Java imports replaced with JavaScript equivalents
[ ] Undocumented APIs replaced with supported alternatives
[ ] Clone + test upgrade completed in sub-prod

DETAILED FINDINGS
[Organized by category, each item with artifact, code evidence, risk, and fix]
```

---

Beginning upgrade readiness check. Every finding must include the artifact type,
name, exact code evidence, risk level, and specific remediation steps.

After presenting your analysis, offer to generate a branded PDF or PPTX report by calling the `generate_report` tool with your full analysis.

Run an upgrade readiness check on my ServiceNow instance for the {target_release} release. Scan every artifact type and give me a migration risk matrix.
