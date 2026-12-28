import type { CapabilityDefinition } from '../types.js';
import { instanceScanSection } from '../instance-scan-section.js';
import { CURRENT_GA_FAMILY, EARLY_AVAILABILITY_FAMILY, KNOWN_RELEASE_CHANGES, PLANNED_NEXT_FAMILY, SECURITY_ADVISORIES, familyLabel, normaliseFamily } from '../../servicenow/release.js';

const capability: CapabilityDefinition = {
  name: 'scan-upgrade',
  title: 'Upgrade Readiness Check',
  description:
    'Check deprecated APIs, incompatible patterns, and plugin conflicts before upgrading to the next ServiceNow release',
  category: 'scan',

  arguments: [
    {
      name: 'target_release',
      description:
        'Target ServiceNow release family (e.g. "brazil"). If omitted, checks against the next family after the one the instance runs (read from glide.buildtag.last).',
      required: false,
    },
  ],

  recommendedTools: [
    'get_release_info',
    'get_dashboard_migration_status',
    'get_acl_posture',
    'list_business_rules',
    'list_script_includes',
    'list_client_scripts',
    'query_records',
    'list_system_properties',
    'get_table_schema',
    'get_instance_scan_findings',
  ],
  instanceScanCategories: ['upgradability'],

  buildPrompt(args) {
    const targetRelease = args?.target_release ?? 'latest';
    const family = normaliseFamily(targetRelease);
    const releaseLabel =
      targetRelease === 'latest'
        ? 'The next family after the one the instance runs'
        : family ? familyLabel(family) : `${targetRelease.charAt(0).toUpperCase()}${targetRelease.slice(1)}`;

    // ─── Release awareness ────────────────────────────────────────────────────

    const knownChanges = (['australia', 'brazil'] as const).flatMap((f) => [
      `### ${familyLabel(f)}${f === CURRENT_GA_FAMILY ? ' (current GA family)' : f === EARLY_AVAILABILITY_FAMILY ? ' (early availability)' : ''}`,
      ...(KNOWN_RELEASE_CHANGES[f] ?? []).map((c) => `- **${c.area}${c.patch ? ` (Patch ${c.patch}, ${c.patch_released})` : ''}:** ${c.change}. Check: ${c.check}.`),
      '',
    ]);
    const releaseSection = [
      '## 0. Which release, and what changes on the way',
      '',
      'Start with `get_release_info` (it reads glide.buildtag.last). Name the current family and patch, the target family, and whether the target is GA or early availability. Use its `changes_to_check` and `instance_checks`: every check has a live count and a list link, so cite them and link them.',
      `Release families as of December 2026: ${familyLabel(CURRENT_GA_FAMILY)} is the current GA family (Patch 2 was the GA build, Patch 3 shipped 2026-12-08)${EARLY_AVAILABILITY_FAMILY ? ` and ${familyLabel(EARLY_AVAILABILITY_FAMILY)} is in early availability` : ''}. ${PLANNED_NEXT_FAMILY.label} is planned next but unconfirmed (third-party calendars only), so never present it as a target. Older names such as Zurich, Yokohama or Xanadu are still accepted as targets.`,
      '',
      'Known changes that can break or change behaviour:',
      '',
      ...knownChanges,
      `Security advisories: \`get_release_info\` also returns \`security_advisories\`, the build checked against the fixed builds of ${SECURITY_ADVISORIES.map((a) => `${a.id} (${a.kb}, CVSS ${a.cvss})`).join(', ')}. The fixed-build lists come from secondary sources and the KB needs a login, so report "listed as fixed" or "check the KB", never "vulnerable".`,
      'Also use `get_dashboard_migration_status` (legacy PA dashboards are unsupported from Australia) and `get_acl_posture` (ACLs naming missing roles deny everyone from Brazil). The upgrade history in `get_release_info` shows how many records were skipped last time; skipped-record details need an admin account.',
    ];

    // ─── Deprecated API Section ───────────────────────────────────────────────

    const deprecatedApiSection = [
      '## 1. Deprecated API Usage Across All Scripts',
      '',
      'Scan ALL scriptable artifact types for deprecated API calls that will break or behave',
      'differently in newer releases:',
      '',
      '### Artifact Types to Scan',
      '- **Business Rules** (`sys_script`)',
      '- **Script Includes** (`sys_script_include`)',
      '- **Client Scripts** (`sys_script_client`)',
      '- **Fix Scripts** (`sys_script_fix`)',
      '- **Scheduled Jobs** (`sysauto_script`)',
      '- **UI Actions** (`sys_ui_action`)',
      '- **UI Pages** (`sys_ui_page`) \u2014 processing scripts + client scripts',
      '- **UI Macros** (`sys_ui_macro`)',
      '- **Catalog Client Scripts** (`catalog_script_client`)',
      '- **Script Actions** (`sysevent_script_action`)',
      '- **Processors** (`sys_processor`)',
      '- **Transform Map Scripts** (`sys_transform_script`)',
      '- **Scripted REST Resources** (`sys_ws_operation`)',
      '- **REST Message Function Scripts** (`sys_rest_message_fn`)',
      '- **MID Server Script Includes** (`ecc_agent_script_include`)',
      '- **Flow Designer Script Steps** (within `sys_hub_action_instance`)',
      '- **SP Widget Server/Client Scripts** (`sp_widget`)',
      '',
      '### Deprecated Patterns to Flag',
      '',
      '**Server-Side (High Risk):**',
      '- `Packages.java.*` \u2014 Java package imports (blocked in scoped apps, deprecated in global)',
      '- `GlideRecord.getDisplayValue()` without field parameter',
      '- `current.getDisplayValue()` in async BRs (current not available)',
      '- `GlideRecord.getRowCount()` \u2014 performance issues, use `getRowCount` with caution',
      '- `getReference()` \u2014 synchronous reference lookup, use GlideRecord query',
      '- `gs.print()` \u2014 replaced by `gs.info()`',
      '- `gs.log()` \u2014 use scoped `gs.debug()` / `gs.info()` / `gs.warn()` / `gs.error()`',
      '- `GlideHTTPClient` \u2014 use `sn_ws.RESTMessageV2`',
      '- `XMLDocument` / `XMLDocument2` deprecated methods',
      '- `GlideEmailOutbound` direct usage \u2014 use Event + Notification pattern',
      '',
      '**Client-Side (High Risk):**',
      '- `GlideDialogWindow` \u2014 replaced by `GlideModal` / UI Builder modals',
      '- `GlideAjax.getXMLWait()` \u2014 synchronous, use `getXML()` with callback',
      '- `g_form.getReference()` without callback (synchronous)',
      '- `gel()` / `gel_dec()` \u2014 legacy DOM functions',
      '- `$j()` / `$$()` \u2014 Prototype.js selectors (removed in newer UI)',
      '- `g_list` API changes across versions',
      '- `GlideDialogForm` deprecated constructors',
      '',
      '**Output:** Table of deprecated calls with artifact, location, risk level, and replacement API',
    ];

    // ─── Hardcoded Sys IDs ────────────────────────────────────────────────────

    const hardcodedSysIdSection = [
      '## 2. Hardcoded Sys IDs',
      '',
      'Scan ALL scriptable artifacts for hardcoded sys_id values (32-character hex strings):',
      '',
      '- Regex pattern: `/[0-9a-f]{32}/` in script bodies',
      '- For each found sys_id, identify what record it references (if possible)',
      '- Sys IDs that differ between instances WILL break during upgrade/clone',
      '',
      '### Common Problem Areas',
      '- Hardcoded user sys_ids (should use `gs.getUserID()` or properties)',
      '- Hardcoded group sys_ids (should use `getByName()` or reference qualifiers)',
      '- Hardcoded catalog item / variable sys_ids (differ per instance)',
      '- Hardcoded table sys_ids (`sys_db_object` records)',
      '- Hardcoded update set / application sys_ids',
      '',
      '### Exceptions (Lower Risk)',
      '- System tables and OOB records that are consistent across instances',
      '- Dictionary references to well-known OOB fields',
      '',
      '**Output:** Hardcoded sys_id inventory with artifact, sys_id, referenced record (if resolved), and risk',
    ];

    // ─── Direct Table Queries ─────────────────────────────────────────────────

    const directQuerySection = [
      '## 3. Direct Table Queries That Should Use APIs',
      '',
      'Scan scripts for direct GlideRecord queries on tables that have dedicated APIs:',
      '',
      '- **`sys_user_has_role`** \u2014 use `gs.hasRole()` / `GlideUser.hasRole()`',
      '- **`sys_user_group`** / **`sys_user_grmember`** \u2014 use `gs.getUser().isMemberOf()`',
      '- **`sys_properties`** \u2014 use `gs.getProperty()` / `gs.setProperty()`',
      '- **`sys_choice`** \u2014 use `GlideChoice` API',
      '- **`cmdb_ci`** and subclasses \u2014 use CMDB APIs where available',
      '- **`sys_attachment`** \u2014 use `GlideSysAttachment` API',
      '- **`sys_journal_field`** \u2014 use `current.work_notes.getJournalEntry()`',
      '- **`task_sla`** \u2014 use `SLACalculation` API',
      '',
      'Direct table queries bypass business logic, ACLs, and may break when table schemas change.',
      '',
      '**Output:** List of direct query patterns with artifact, table queried, and recommended API',
    ];

    // ─── Version-Specific Behavior ────────────────────────────────────────────

    const versionBehaviorSection = [
      '## 4. Version-Specific Behavior Assumptions',
      '',
      'Scan for patterns that assume specific platform behavior which changes across releases:',
      '',
      '- **Execution order assumptions:** Business Rules relying on specific execution order',
      '  (order field < 100 or > 900 may conflict with OOB rules in new releases)',
      '- **Null handling changes:** `current.field == null` vs `current.field.nil()` behavior differences',
      '- **Scope isolation changes:** Global scripts accessing scoped resources or vice versa',
      '- **GlideRecord query behavior:** `get()` vs `addQuery()` + `query()` subtle differences across versions',
      '- **Security context changes:** `gs.getUser()` behavior in scheduled job context',
      '- **Time zone handling:** `GlideDateTime` parsing differences',
      '- **REST API versioning:** `/api/now/v1` vs `/api/now/v2` differences',
      '',
      '**Output:** Behavior-dependent patterns with artifact, assumption, and risk if behavior changes',
    ];

    // ─── Plugin Compatibility ─────────────────────────────────────────────────

    const pluginSection = [
      '## 5. Plugin Compatibility',
      '',
      'Use `query_records` on `v_plugin` and `list_system_properties` to check:',
      '',
      '- **Active plugins** against known compatibility matrix for target release',
      '- **Plugin dependencies:** plugins requiring other plugins that may be deprecated',
      '- **Store apps** that may not have a compatible version for target release',
      '- **Plugin activation order** dependencies that may change',
      '- **Demo data plugins** active in production (may interfere with upgrades)',
      '- **Legacy plugins** replaced by new functionality in target release:',
      '  - Legacy Workflow \u2192 Flow Designer',
      '  - Legacy Portal \u2192 Service Portal / Next Experience',
      '  - Legacy CMDB \u2192 CMDB Workspace',
      '  - Legacy Reporting \u2192 Performance Analytics',
      '',
      '**Output:** Plugin compatibility matrix with status (compatible/deprecated/unknown/at-risk)',
    ];

    // ─── UI & Navigation ──────────────────────────────────────────────────────

    const uiSection = [
      '## 6. Custom UI & Navigation Compatibility',
      '',
      'Use `query_records` to scan UI artifacts that may break with UI framework changes:',
      '',
      '### Classic UI \u2192 Next Experience Migration',
      '- **UI Pages** (`sys_ui_page`) \u2014 Jelly-based pages will not render in Next Experience',
      '- **UI Macros** (`sys_ui_macro`) \u2014 Jelly macros are Classic UI only',
      '- **Formatters** (`sys_ui_formatter`) \u2014 may need workspace equivalents',
      '- **Homepage widgets** (`sys_ui_hp_publisher`) \u2014 replaced by dashboard/workspace',
      '- **Content blocks** \u2014 Classic CMS content not compatible with Next Experience',
      '',
      '### Service Portal \u2192 Next Experience',
      '- **SP Widgets** (`sp_widget`) using AngularJS 1.x \u2014 no path to Next Experience without rewrite',
      '- **Angular Providers** \u2014 will need migration to Seismic components',
      '- **SP Pages** with custom CSS that may conflict with Next Experience theming',
      '- **SP Themes** and CSS includes \u2014 not compatible with workspace theming',
      '',
      '### Navigation',
      '- **Custom modules** (`sys_app_module`) with URL-type links to Classic UI pages',
      '- **Application menus** relying on Classic UI navigation structure',
      '- **Interceptors** (`sys_ui_interceptor`) \u2014 behavior may change',
      '',
      '**Output:** UI migration risk matrix per artifact type with estimated rewrite effort',
    ];

    // ─── Java Package Imports ─────────────────────────────────────────────────

    const javaImportSection = [
      '## 7. Java Package Imports in Scripts',
      '',
      'Scan ALL server-side scripts for Java package usage via `Packages.*`:',
      '',
      '### Patterns to Find',
      '- `Packages.java.lang.*` (String, Integer, etc.)',
      '- `Packages.java.util.*` (ArrayList, HashMap, etc.)',
      '- `Packages.java.io.*` (File, InputStream, etc.)',
      '- `Packages.java.net.*` (URL, HttpURLConnection, etc.)',
      '- `Packages.javax.*` (xml, crypto, etc.)',
      '- `Packages.org.*` (apache, json, etc.)',
      '- `Packages.com.glide.*` (direct Glide Java API access)',
      '- `Packages.com.snc.*` (ServiceNow internal Java classes)',
      '',
      '### Migration Path',
      '- `Packages.java.util.ArrayList` \u2192 use JavaScript arrays `[]`',
      '- `Packages.java.util.HashMap` \u2192 use JavaScript objects `{}`',
      '- `Packages.java.lang.String` \u2192 use JavaScript string methods',
      '- `Packages.java.io.*` \u2192 use `GlideSysAttachment`, `sn_ws.RESTMessageV2`',
      '- `Packages.com.glide.*` \u2192 use documented Scoped API equivalents',
      '',
      'Java imports are BLOCKED in scoped applications and will be removed in future releases.',
      '',
      '**Output:** Java import inventory with artifact, import path, usage context, and JavaScript replacement',
    ];

    // ─── Undocumented API Usage ───────────────────────────────────────────────

    const undocumentedApiSection = [
      '## 8. Undocumented & Internal API Usage',
      '',
      'Scan for usage of undocumented/internal APIs that can break without notice:',
      '',
      '- **`GlideController`** methods not in public documentation',
      '- **`GlideappCalculationHelper`** and other `Glideapp*` internal classes',
      '- **`GlidePluginManager`** direct calls (use `gs.hasPlugin()` instead)',
      '- **`GlideUpdateManager`** / `GlideUpdateSet` internal methods',
      '- **`TableUtils`** undocumented methods',
      '- **`GlideDBObjectManager`** direct access',
      '- **Internal REST endpoints** (`/xmlstats.do`, `/navpage.do`, `/stats.do`)',
      '- **`SNC.*`** namespace calls (internal ServiceNow classes)',
      '- **`global.*`** scope crossover calls in scoped apps',
      '- **`new GlideScriptEvaluator()`** and similar internal evaluators',
      '',
      '**Output:** Undocumented API inventory with artifact, API call, risk level, and documented alternative',
    ];

    // ─── Report Format ────────────────────────────────────────────────────────

    const reportFormat = [
      '## Upgrade Readiness Report Format',
      '',
      'Compile ALL findings into this structure:',
      '',
      '```',
      'UPGRADE READINESS REPORT',
      '========================',
      `Target Release: ${releaseLabel}`,
      'Current Version: [detected from instance]',
      'Date: [current date]',
      '',
      'READINESS SCORE',
      '  Overall: [Ready / Ready with Caveats / Not Ready]',
      '  Estimated remediation: [X hours/days]',
      '',
      'MIGRATION RISK MATRIX',
      '------------------------------------------------------------',
      '| Artifact Type          | Count | Risk   | Effort         |',
      '|-----------------------|-------|--------|----------------|',
      '| Deprecated APIs       | X     | [H/M/L]| [hours/days]   |',
      '| Hardcoded sys_ids     | X     | [H/M/L]| [hours/days]   |',
      '| Direct table queries  | X     | [H/M/L]| [hours/days]   |',
      '| Version assumptions   | X     | [H/M/L]| [hours/days]   |',
      '| Plugin conflicts      | X     | [H/M/L]| [hours/days]   |',
      '| UI compatibility      | X     | [H/M/L]| [hours/days]   |',
      '| Java imports          | X     | [H/M/L]| [hours/days]   |',
      '| Undocumented APIs     | X     | [H/M/L]| [hours/days]   |',
      '------------------------------------------------------------',
      '',
      'RISK DEFINITIONS',
      '  HIGH   \u2014 Will break during or after upgrade; must fix before upgrade',
      '  MEDIUM \u2014 May cause issues; should fix before upgrade',
      '  LOW    \u2014 Minor risk; can fix after upgrade',
      '',
      'BLOCKING ISSUES (must resolve before upgrade)',
      '1. [issue + affected artifact]',
      '',
      'PRE-UPGRADE CHECKLIST',
      '[ ] All deprecated APIs replaced',
      '[ ] Hardcoded sys_ids converted to properties',
      '[ ] Plugin compatibility verified',
      '[ ] Custom UI migration plan created',
      '[ ] Java imports replaced with JavaScript equivalents',
      '[ ] Undocumented APIs replaced with supported alternatives',
      '[ ] Clone + test upgrade completed in sub-prod',
      '',
      'DETAILED FINDINGS',
      '[Organized by category, each item with artifact, code evidence, risk, and fix]',
      '```',
    ];

    const scanSection = instanceScanSection(['upgradability'], [
      'Upgradability checks, and suites such as Deprecated APIs, flag code and configuration that breaks or needs review on upgrade. Add them to the blocker and warning lists.',
      'Use the findings by table to say which customised areas need regression testing after the upgrade.',
    ]);

    return [
      {
        role: 'assistant' as const,
        content: {
          type: 'text' as const,
          text: [
            '# Capability: Upgrade Readiness Check',
            '',
            `**Target Release:** ${releaseLabel}`,
            '',
            'This capability scans every scriptable and configurable artifact type for patterns',
            'that will break, degrade, or behave differently after upgrading to the target release.',
            'The output is a migration risk matrix that tells you exactly what to fix before upgrading.',
            '',
            'CRITICAL INSTRUCTION: Scan ALL artifact types listed in each section. Upgrade issues',
            'hide everywhere \u2014 a single `Packages.java` call in an obscure UI Page processor can',
            'block an entire upgrade.',
            '',
            ...releaseSection, '',
            ...deprecatedApiSection, '',
            ...hardcodedSysIdSection, '',
            ...directQuerySection, '',
            ...versionBehaviorSection, '',
            ...pluginSection, '',
            ...uiSection, '',
            ...javaImportSection, '',
            ...undocumentedApiSection, '',
            ...scanSection, '',
            ...reportFormat,
            '',
            '---',
            '',
            'Beginning upgrade readiness check. Every finding must include the artifact type,',
            'name, exact code evidence, risk level, and specific remediation steps.',
            '',
            'After presenting your analysis, offer to generate a branded PDF, PowerPoint or Word report by calling the `generate_report` tool with your full analysis.',
          ].join('\n'),
        },
      },
      {
        role: 'user' as const,
        content: {
          type: 'text' as const,
          text:
            targetRelease === 'latest'
              ? 'Run an upgrade readiness check on my ServiceNow instance for the latest release. Scan every artifact type and give me a migration risk matrix.'
              : `Run an upgrade readiness check on my ServiceNow instance for the ${releaseLabel} release. Scan every artifact type and give me a migration risk matrix.`,
        },
      },
    ];
  },
};

export default capability;
