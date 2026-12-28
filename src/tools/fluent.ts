/**
 * Fluent / GlideQuery-style tools: modern query interface for ServiceNow.
 *
 * Provides:
 *   - fluent_query: GlideQuery-style chained query builder (select, where, aggregate)
 *   - batch_request: Execute multiple API operations in a single HTTP call
 *   - execute_script: Run server-side GlideQuery/GlideRecord scripts via Background Script
 *
 * These tools give AI agents a modern, expressive way to interact with ServiceNow
 * that mirrors the GlideQuery API developers use in the platform.
 */
import { execFile as execFileCb } from 'child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'fs';
import { join, resolve } from 'path';
import { promisify } from 'util';
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { fld, qv } from '../utils/query.js';
import { requireWrite, requireFluent, requireScripting } from '../utils/permissions.js';
import { batchHasWrites } from '../servicenow/batch.js';
import { registerPrecheck } from './gate.js';
import { getDelegatedAuth } from '../utils/request-context.js';
import { more } from '../utils/counts.js';

const execFileAsync = promisify(execFileCb);

/**
 * Minimum `@servicenow/sdk` version we track features against. Bump this when we
 * adopt a newer SDK release so the tooling stays on the latest-and-greatest.
 * 4.14.2 (Nov 2026): fuzzy `explain --range`, `exec`, encrypted credential store
 * (4.14.0 cannot read keys written by 4.14.2, so every project should be on 4.14.2+).
 * 4.15.0 (Dec 2026): `move` claims existing global records into a global app, published flows
 * round-trip through transform, and `--connect-timeout` (4.14.3+). Older SDKs still work with every
 * other tool: an older version only produces a warning, never a refusal.
 */
export const MIN_RECOMMENDED_SDK = '4.15.0';
/** The first SDK with `now-sdk move`. */
export const MOVE_MIN_SDK = '4.15.0';

/** now-sdk `explain` topics worth surfacing. `explain --list` returns the full (~300) set. */
const KNOWN_EXPLAIN_TOPICS = [
  // Core / project
  'GlideQuery', 'table API', 'scoped app', 'now.config.json', 'keys.ts', 'metadata',
  'Table', 'Record', 'List', 'ChoiceSet', 'Property', 'Role', 'Acl', 'CrossScopePrivilege', 'ApplicationMenu',
  'Now.del', 'Now.attach', 'DataLookup', 'DatabaseView',
  // Scripts & UI
  'BusinessRule', 'ClientScript', 'ScriptInclude', 'ScriptAction', 'UiAction', 'UiPolicy', 'UiPage', 'UiMacro',
  'DataPolicy', 'Form', 'StateModel', 'override',
  // Service Catalog (4.3+)
  'CatalogItem', 'CatalogItemRecordProducer', 'VariableSet', 'CatalogClientScript', 'CatalogUiPolicy', 'UserCriteria',
  // Integration
  'RestApi', 'GraphQLApi', 'RestMessage', 'Alias', 'AliasTemplate', 'RetryPolicy', 'ImportSet', 'InboundEmailAction',
  // Automation
  'Flow', 'Subflow', 'Action', 'CustomAction', 'TryCatch', 'DoInParallel', 'FlowStages', 'Playbook',
  'ScheduledScript', 'Sla', 'EmailNotification',
  // AI (AIAF / NASK)
  'AiAgent', 'AiAgenticWorkflow', 'roleMap', 'NowAssistSkillConfig',
  // Experience
  'ServicePortal', 'SPWidget', 'SPPage', 'SPTheme', 'SPMenu', 'SPHeaderFooter', 'Workspace', 'Dashboard',
  // Quality & governance
  'Test', 'TestSuite', 'InstanceScan', 'Assessment', 'RiskAssessment',
  // CI/CD
  'cicd',
];

/**
 * Environment for a now-sdk run.
 * - NO_COLOR keeps ANSI codes out of the output the model reads.
 * - SN_SDK_NO_UPDATE_CHECK=1 (4.15): no daily update check or notice in tool output, unless the
 *   operator set it.
 * - NODE_USE_ENV_PROXY=1 (4.15): when HTTPS_PROXY or HTTP_PROXY is set, the SDK only uses it with this
 *   flag, so it is turned on for them unless the operator set it either way.
 * - SN_SDK_KEY_SOURCE=env and SN_SDK_ENCRYPTION_KEY (4.15) pass straight through: containers and
 *   headless hosts without an OS keyring supply the credential key that way.
 */
export function sdkEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, NO_COLOR: '1', FORCE_COLOR: '0' };
  if (env.SN_SDK_NO_UPDATE_CHECK === undefined) env.SN_SDK_NO_UPDATE_CHECK = '1';
  const proxy = env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy;
  if (proxy && env.NODE_USE_ENV_PROXY === undefined) env.NODE_USE_ENV_PROXY = '1';
  return env;
}

/** The first SDK with --connect-timeout on init, transform and download, and --timeout on init. */
export const TIMEOUT_FLAGS_MIN_SDK = '4.15.0';

/** A positive number of seconds (1 to 86400), or undefined when not given. */
function seconds(v: unknown, name: string): number | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0 || n > 86400) throw new ServiceNowError(`${name} must be a number of seconds between 1 and 86400`, 'INVALID_REQUEST');
  return Math.ceil(n);
}

/**
 * Add the 4.15 timeout flags when the installed SDK has them. On an older SDK the flags are left off
 * (the command would fail on an unknown option) and a note says why, so older SDKs keep working.
 */
async function pushTimeoutFlags(cmdArgs: string[], args: Record<string, any>, opts: { allowTimeout?: boolean; cwd?: string } = {}): Promise<string | undefined> {
  const connect = seconds(args.connect_timeout, 'connect_timeout');
  const timeout = opts.allowTimeout ? seconds(args.timeout, 'timeout') : undefined;
  if (connect === undefined && timeout === undefined) return undefined;
  const installed = await runNowSdk(['--version'], 15000, opts.cwd).then((r) => (r.stdout.match(/\d+\.\d+\.\d+/) || [''])[0]).catch(() => '');
  if (!installed || compareSemver(installed, TIMEOUT_FLAGS_MIN_SDK) < 0) {
    return `connect_timeout and timeout need @servicenow/sdk ${TIMEOUT_FLAGS_MIN_SDK} or later (found ${installed || 'none'}), so they were not passed. Upgrade with: npm i -g @servicenow/sdk@latest`;
  }
  if (timeout !== undefined) cmdArgs.push('--timeout', String(timeout));
  if (connect !== undefined) cmdArgs.push('--connect-timeout', String(connect));
  return undefined;
}

/** The ServiceNow SDK runs on this machine with this machine's sign-ins, so a hosted caller may not use it. */
function assertLocalSdkUse(): void {
  if (getDelegatedAuth()?.bearerToken) {
    throw new ServiceNowError('Fluent SDK tools run on your own machine. They are not available on a hosted connection.', 'DELEGATION_INCOMPATIBLE_TOOL');
  }
}

async function runNowSdk(args: string[], timeoutMs = 30000, cwd?: string): Promise<{ stdout: string; stderr: string }> {
  assertLocalSdkUse();
  // A missing working directory also surfaces as ENOENT from spawn, which would read as "SDK not installed".
  if (cwd && !existsSync(cwd)) {
    throw new ServiceNowError(`Directory not found: ${cwd}. Create it first, or pass an existing project directory.`, 'INVALID_REQUEST');
  }
  try {
    const pending = execFileAsync('npx', ['@servicenow/sdk', ...args], {
      timeout: timeoutMs,
      maxBuffer: 10 * 1024 * 1024,
      cwd: cwd || undefined,
      // NO_COLOR keeps ANSI codes out of the output the model reads. See sdkEnv for the 4.15 settings.
      env: sdkEnv(),
    });
    // Nobody can answer an interactive prompt here: close stdin so one fails at once instead of hanging.
    (pending as any).child?.stdin?.end();
    const result = await pending;
    // Node deprecation notices (e.g. punycode) land on stderr; they're noise to the model.
    const stderr = String(result.stderr || '').split('\n').filter((l: string) => l && !/DeprecationWarning|--trace-deprecation/.test(l)).join('\n');
    return { stdout: result.stdout, stderr };
  } catch (error: any) {
    if (error.code === 'ENOENT') {
      throw new ServiceNowError('now-sdk not found. Install with: npm i -g @servicenow/sdk', 'FLUENT_NOT_INSTALLED');
    }
    // Node deprecation warnings land on stderr too; drop them so the real CLI error shows.
    const stderr = String(error.stderr || '').split('\n').filter((l: string) => l && !/DeprecationWarning|--trace-deprecation/.test(l)).join('\n');
    const detail = [stderr, String(error.stdout || '').trim()].filter(Boolean).join('\n') || error.message;
    throw new ServiceNowError(`now-sdk error: ${detail.slice(0, 4000)}`, 'FLUENT_ERROR');
  }
}

/** Compare two semver-ish strings. Returns -1 / 0 / 1 (a<b / a==b / a>b). */
function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** Detect the installed `@servicenow/sdk` version and how it compares to MIN_RECOMMENDED_SDK. */
async function getSdkVersionInfo(): Promise<{
  installed: string | null;
  recommended: string;
  upToDate: boolean;
  warning?: string;
}> {
  let installed: string | null = null;
  try {
    const { stdout } = await runNowSdk(['--version'], 15000);
    const match = stdout.match(/\d+\.\d+\.\d+/);
    installed = match ? match[0] : stdout.trim() || null;
  } catch {
    installed = null;
  }
  const upToDate = installed !== null && compareSemver(installed, MIN_RECOMMENDED_SDK) >= 0;
  let warning: string | undefined;
  if (installed === null) {
    warning = `@servicenow/sdk not detected. Install the latest with: npm i -g @servicenow/sdk (>= ${MIN_RECOMMENDED_SDK}).`;
  } else if (!upToDate) {
    warning = `@servicenow/sdk ${installed} is older than the recommended ${MIN_RECOMMENDED_SDK}. ` +
      `Newer features (move for global apps in 4.15, exec, UiMacro and reusable ATF tests in 4.14, DatabaseView in 4.13, Assessment in 4.12, ` +
      `TestSuite and GraphQLApi in 4.11, cicd and StateModel in 4.10) need a current SDK, and 4.14.0 cannot read credentials written by 4.14.2. ` +
      `Upgrade with: npm i -g @servicenow/sdk@latest`;
  }
  return { installed, recommended: MIN_RECOMMENDED_SDK, upToDate, warning, ...sdkHostNotes(installed) };
}

/** How the SDK will find its credential key and proxy on this host (4.15 settings). */
export function sdkHostNotes(installed: string | null, env: NodeJS.ProcessEnv = process.env): { credentialKey: string; proxy: string; hostWarning?: string } {
  const fromEnv = String(env.SN_SDK_KEY_SOURCE || '').toLowerCase() === 'env';
  const credentialKey = fromEnv ? 'environment (SN_SDK_KEY_SOURCE=env)' : 'OS keyring';
  const run = sdkEnv(env);
  const proxy = run.NODE_USE_ENV_PROXY === '1' ? 'HTTPS_PROXY / HTTP_PROXY (NODE_USE_ENV_PROXY=1)' : 'none';
  let hostWarning: string | undefined;
  if (fromEnv && !env.SN_SDK_ENCRYPTION_KEY) {
    hostWarning = 'SN_SDK_KEY_SOURCE=env is set but SN_SDK_ENCRYPTION_KEY is not: the SDK cannot read saved credentials. Set it to a base64-encoded 32-byte key.';
  } else if (fromEnv && installed && compareSemver(installed, '4.15.0') < 0) {
    hostWarning = `SN_SDK_KEY_SOURCE=env needs @servicenow/sdk 4.15.0 or later; ${installed} ignores it.`;
  } else if (!fromEnv && process.platform === 'linux' && !env.DBUS_SESSION_BUS_ADDRESS) {
    hostWarning = 'This looks like a headless Linux host with no keyring session. If the SDK cannot store credentials, set SN_SDK_KEY_SOURCE=env and SN_SDK_ENCRYPTION_KEY (SDK 4.15+).';
  }
  return { credentialKey, proxy, ...(hostWarning ? { hostWarning } : {}) };
}

export function getFluentToolDefinitions() {
  return [
    {
      name: 'fluent_query',
      description: 'Query a table with structured conditions instead of an encoded query string: where and orWhere arrays of [field, operator, value], select, orderBy, limit (max 200), and optional COUNT, AVG, SUM, MIN or MAX aggregates with groupBy. Runs through this server\'s REST connection and returns records or aggregate results. Use query_records when you already have an encoded query, and fluent_sdk_query only inside a ServiceNow SDK (Fluent) project, where it goes through the now-sdk CLI. Read-only. Example: { table: "incident", where: [["active","=",true],["priority","<",3]], select: ["number","short_description"], limit: 10 }',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Table name (e.g., "incident")' },
          where: {
            type: 'array',
            description: 'Array of conditions: [field, operator, value]. Operators: =, !=, >, >=, <, <=, LIKE, STARTSWITH, CONTAINS, IN, NOT IN, ISEMPTY, ISNOTEMPTY',
            items: {
              type: 'array',
              items: {},
              minItems: 2,
              maxItems: 3,
            },
          },
          orWhere: {
            type: 'array',
            description: 'Array of OR conditions (same format as where)',
            items: {
              type: 'array',
              items: {},
              minItems: 2,
              maxItems: 3,
            },
          },
          select: {
            type: 'array',
            description: 'Fields to return. Supports dot-walking (e.g., "caller_id.email"). If omitted, returns all fields.',
            items: { type: 'string' },
          },
          aggregate: {
            type: 'string',
            description: 'Aggregate operation: COUNT, AVG, SUM, MIN, MAX',
            enum: ['COUNT', 'AVG', 'SUM', 'MIN', 'MAX'],
          },
          aggregateField: {
            type: 'string',
            description: 'Field to aggregate on (required for AVG, SUM, MIN, MAX)',
          },
          groupBy: {
            type: 'string',
            description: 'Field to group results by (for aggregate queries)',
          },
          orderBy: {
            type: 'string',
            description: 'Field to sort by. Prefix with "-" for descending.',
          },
          limit: {
            type: 'number',
            description: 'Max records to return (default: 20, max: 200)',
          },
          displayValue: {
            type: 'boolean',
            description: 'Return display values instead of internal values (default: false)',
          },
        },
        required: ['table'],
      },
    },
    {
      name: 'batch_request',
      description:
        'Execute multiple ServiceNow REST API operations in a single HTTP call. ' +
        'Reduces round-trips by 50-70%. Each operation specifies method, URL path, and optional body. ' +
        'Max 50 operations per batch. A batch of GET operations is a read. Any other method needs WRITE_ENABLED=true, ' +
        'and each operation is checked on its own exactly as the matching tool would be: script tables need SCRIPTING_ENABLED=true, ' +
        'cmdb_* tables need CMDB_WRITE_ENABLED=true, the table and field guardrails apply, and a write to any path that is not a record, import, attachment, CMDB or catalog API needs SCRIPTING_ENABLED=true. A batch that contains a write is confirmed first ' +
        'in clients that support it, and is recorded in the audit log.',
      inputSchema: {
        type: 'object',
        properties: {
          operations: {
            type: 'array',
            description: 'Array of REST operations to execute',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', description: 'Unique operation ID for correlating responses' },
                method: { type: 'string', description: 'HTTP method: GET, POST, PUT, PATCH, DELETE', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] },
                url: { type: 'string', description: 'API URL path (e.g., "/api/now/table/incident?sysparm_limit=5")' },
                body: { type: 'object', description: 'Request body for POST/PATCH operations' },
              },
              required: ['id', 'method', 'url'],
            },
            minItems: 1,
            maxItems: 50,
          },
        },
        required: ['operations'],
      },
    },
    {
      name: 'execute_script',
      description: 'Run server-side JavaScript on the instance and return the raw execution result, for logic the REST API can\'t express (GlideRecord, GlideAggregate, GlideQuery and other server APIs). The value the script returns is the output, so end with a return statement; gs.print() and gs.info() only write to the system log. It runs through the configured script endpoint or a one-time scheduled job, and there is no rollback. Use fluent_exec when the run should be recorded in Script Execution History with rollback, run_fix_script for a saved fix script, and execute_background_script for a compact action and output result. Requires WRITE_ENABLED=true and SCRIPTING_ENABLED=true.',
      inputSchema: {
        type: 'object',
        properties: {
          script: {
            type: 'string',
            description: 'Server-side JavaScript to execute. Finish with return <value>, for example return gr.getRowCount(); objects and arrays come back as JSON.',
          },
          scope: {
            type: 'string',
            description: 'Application scope to run in (default: global)',
          },
        },
        required: ['script'],
      },
    },
    {
      name: 'fluent_sdk_query',
      description: 'Query a table through the ServiceNow SDK CLI (`now-sdk query <table>`) using the SDK\'s saved credentials, not this server\'s connection. Use it while authoring Fluent code to resolve sys_ids, inspect schemas, check existing records and read choice values. Use query_records for normal reads through this server\'s connection, and fluent_query for structured conditions over REST. Read-only. Example: { table: "sys_user_role", query: "name=admin", fields: ["sys_id","name"], limit: 1 }',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Table to query (e.g., "incident", "sys_dictionary")' },
          query: { type: 'string', description: 'Encoded query (e.g., "name=admin^active=true"). Defaults to all records.' },
          fields: { type: 'array', items: { type: 'string' }, description: 'Fields to return (e.g., ["sys_id","name"])' },
          limit: { type: 'number', description: 'Max rows per page (default 100)' },
          offset: { type: 'number', description: 'Starting offset for paging' },
          display_value: { type: 'string', enum: ['true', 'false', 'all'], description: 'Return display values, raw values, or both' },
          auth: { type: 'string', description: 'now-sdk credential alias (optional, defaults to the SDK default)' },
        },
        required: ['table'],
      },
    },
    {
      name: 'fluent_version',
      description:
        'Report the installed `@servicenow/sdk` (now-sdk) version and whether it meets the version NowAIKit ' +
        `tracks features against (currently ${MIN_RECOMMENDED_SDK}). Returns an upgrade hint when out of date.`,
      inputSchema: { type: 'object', properties: {}, required: [] },
    },
    {
      name: 'fluent_explain',
      description:
        'Live ServiceNow SDK documentation from `now-sdk explain`: current Fluent API signatures, guides and examples ' +
        '(about 300 topics), not training-data guesses. Fuzzy search is supported, so a keyword like "catalog variable" works. ' +
        'Use list=true to list topics, peek=true for a short summary. Known topics include: ' + KNOWN_EXPLAIN_TOPICS.join(', ') + '.',
      inputSchema: {
        type: 'object',
        properties: {
          topic: { type: 'string', description: 'Topic name or keyword. Optional when list=true.' },
          list: { type: 'boolean', description: 'List matching topic names instead of showing a document' },
          peek: { type: 'boolean', description: 'Show a brief summary instead of the full document' },
          range: { type: 'string', description: 'Ranked results to show for a fuzzy search, e.g. "5" or "3-7"' },
        },
        required: [],
      },
    },
    {
      name: 'fluent_init',
      description:
        'Create a new Fluent (now-sdk) application, apply a template to an existing one, or convert a legacy scoped app ' +
        'into Fluent source (from = app sys_id on the instance, or a local folder). Runs `now-sdk init` in the given directory. ' +
        'REQUIRES FLUENT_ENABLED=true and WRITE_ENABLED=true.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Application name (--appName)' },
          package_name: { type: 'string', description: 'npm package name (--packageName). Defaults to a slug of name.' },
          scope: { type: 'string', description: 'Scope name, e.g. x_acme_app (max 18 chars, vendor prefix if applicable)' },
          template: {
            type: 'string',
            enum: ['base', 'javascript.basic', 'javascript.react', 'typescript.basic', 'typescript.react', 'typescript.vue', 'javascript.aiux', 'javascript.aiux-extension'],
            description: 'Project template',
          },
          from: { type: 'string', description: 'Convert a legacy app: its sys_app sys_id on the instance, or a local folder path' },
          directory: { type: 'string', description: 'Directory to create the project in (defaults to the server working directory)' },
          install: { type: 'boolean', description: 'Run npm install in the new project so it builds straight away (default true)' },
          timeout: { type: 'number', description: 'Seconds allowed for a large conversion (--timeout, SDK 4.15+, default 3600)' },
          connect_timeout: { type: 'number', description: 'Seconds to wait when connecting to the instance (--connect-timeout, SDK 4.15+, default 10)' },
          auth: { type: 'string', description: 'now-sdk credential alias (optional)' },
        },
        required: [],
      },
    },
    {
      name: 'fluent_build',
      description:
        'Compile a Fluent (now-sdk) project into installable app files. Runs `now-sdk build`. ' +
        'Set frozen_keys=true in CI to fail when keys/sys_ids are out of date. REQUIRES FLUENT_ENABLED=true and WRITE_ENABLED=true.',
      inputSchema: {
        type: 'object',
        properties: {
          directory: { type: 'string', description: 'Project directory (contains package.json). Defaults to the working directory.' },
          frozen_keys: { type: 'boolean', description: 'Fail if keys/sys_ids are not up to date (CI builds)' },
          source_map: { type: 'boolean', description: 'Write source-manifest.json mapping build output back to source' },
          error_on_conflict: { type: 'boolean', description: 'Treat Fluent vs XML sys_id conflicts as errors' },
        },
        required: [],
      },
    },
    {
      name: 'fluent_validate',
      description:
        'Check that a Fluent (now-sdk) project compiles cleanly without installing it: runs `now-sdk build --frozenKeys ' +
        '--errorOnConflict`, so type errors, unknown properties, stale keys and sys_id conflicts all fail. REQUIRES FLUENT_ENABLED=true.',
      inputSchema: {
        type: 'object',
        properties: {
          directory: { type: 'string', description: 'Project directory (contains package.json). Defaults to the working directory.' },
        },
        required: [],
      },
    },
    {
      name: 'fluent_install',
      description:
        'Install or update a built Fluent app on the instance (`now-sdk install`). info=true only reports the most recent ' +
        'install. reinstall=true uninstalls first and DISCARDS on-instance metadata not present locally. ' +
        'REQUIRES FLUENT_ENABLED=true and WRITE_ENABLED=true.',
      inputSchema: {
        type: 'object',
        properties: {
          directory: { type: 'string', description: 'Project directory (contains package.json). Defaults to the working directory.' },
          info: { type: 'boolean', description: 'Only show information about the most recent install of this app' },
          reinstall: { type: 'boolean', description: 'Uninstall and reinstall (on-instance-only metadata is lost)' },
          skip_flow_activation: { type: 'boolean', description: 'Do not publish flows after install' },
          demo_data: { type: 'boolean', description: 'Install demo data (default true)' },
          auth: { type: 'string', description: 'now-sdk credential alias (optional)' },
        },
        required: [],
      },
    },
    {
      name: 'fluent_download',
      description:
        'Download an application\'s metadata from the instance into a local folder (`now-sdk download`). ' +
        'Uses the SDK\'s default credential (the download command has no alias flag; switch with `now-sdk auth --use <alias>`). ' +
        'REQUIRES FLUENT_ENABLED=true and WRITE_ENABLED=true (writes local files).',
      inputSchema: {
        type: 'object',
        properties: {
          target: { type: 'string', description: 'Folder to download the metadata into' },
          directory: { type: 'string', description: 'Project directory (contains package.json). Defaults to the working directory.' },
          incremental: { type: 'boolean', description: 'Only download changes since the last download' },
          connect_timeout: { type: 'number', description: 'Seconds to wait when connecting to the instance (--connect-timeout, SDK 4.15+, default 10)' },
        },
        required: ['target'],
      },
    },
    {
      name: 'fluent_transform',
      description:
        'Convert XML records from the instance (by table) or from local XML files into Fluent source code ' +
        '(`now-sdk transform`). REQUIRES FLUENT_ENABLED=true and WRITE_ENABLED=true (writes local files).',
      inputSchema: {
        type: 'object',
        properties: {
          tables: { type: 'array', items: { type: 'string' }, description: 'Tables to transform by hierarchy, e.g. ["sys_script_include"]' },
          from: { type: 'string', description: 'Local XML file or folder to transform instead of the instance' },
          force: { type: 'boolean', description: 'Allow descendant tables without their parent hierarchy' },
          connect_timeout: { type: 'number', description: 'Seconds to wait when connecting to the instance (--connect-timeout, SDK 4.15+, default 10)' },
          directory: { type: 'string', description: 'Project directory (contains package.json). Defaults to the working directory.' },
          auth: { type: 'string', description: 'now-sdk credential alias (optional)' },
        },
        required: [],
      },
    },
    {
      name: 'fluent_dependencies',
      description:
        'Download the dependencies declared in now.config.json plus TypeScript type definitions (Script Include types, ' +
        'glide.*.d.ts, ChoiceSets). Use add + scope to register new dependency records. Runs `now-sdk dependencies`. ' +
        'REQUIRES FLUENT_ENABLED=true and WRITE_ENABLED=true (writes local files).',
      inputSchema: {
        type: 'object',
        properties: {
          directory: { type: 'string', description: 'Project directory (contains package.json). Defaults to the working directory.' },
          add: { type: 'string', description: 'Table of dependency items to add, e.g. sys_security_acl, actions, triggers' },
          sys_ids: { type: 'array', items: { type: 'string' }, description: 'sys_ids to add (with add)' },
          scope: { type: 'string', description: 'Scope of the added dependencies (required with add), e.g. global' },
          type_defs_only: { type: 'boolean', description: 'Only download script type definitions' },
          fluent_only: { type: 'boolean', description: 'Only download Fluent types from now.config.json dependencies' },
          auth: { type: 'string', description: 'now-sdk credential alias (optional)' },
        },
        required: [],
      },
    },
    {
      name: 'fluent_pack',
      description: 'Zip a built Fluent app into an installable artifact (`now-sdk pack`). REQUIRES FLUENT_ENABLED=true.',
      inputSchema: {
        type: 'object',
        properties: {
          directory: { type: 'string', description: 'Project directory (contains package.json). Defaults to the working directory.' },
          skip_package_inventory: { type: 'boolean', description: 'Do not generate package_inventory.csv' },
        },
        required: [],
      },
    },
    {
      name: 'fluent_exec',
      description: 'Run server-side JavaScript through the ServiceNow SDK (`now-sdk exec`, 4.14+) so the run is recorded on a Script Execution History record with your reason, and record changes can be rolled back from there. Use execute_script or execute_background_script for a quick run without the SDK, and run_fix_script for a saved fix script. REQUIRES FLUENT_ENABLED=true and SCRIPTING_ENABLED=true.',
      inputSchema: {
        type: 'object',
        properties: {
          script: { type: 'string', description: 'Server-side JavaScript to run' },
          reason: { type: 'string', description: 'Why the script is being run (stored on the execution history record)' },
          scope: { type: 'string', description: 'Scope to run in: app sys_id, scope name or "global"' },
          record_for_rollback: { type: 'boolean', description: 'Create a rollback context (default true)' },
          server_logs: { type: 'boolean', description: 'Include the instance session log, with stack traces' },
          directory: { type: 'string', description: 'Fluent project directory, used for the default scope (optional)' },
          auth: { type: 'string', description: 'now-sdk credential alias (optional)' },
        },
        required: ['script', 'reason'],
      },
    },
    {
      name: 'fluent_move',
      description:
        'Claim existing global-scope records on the instance (business rules, script includes, ACLs and other metadata) into a ' +
        'global Fluent app: the SDK writes them as Fluent source in the project and records the claims in .claims.json and ' +
        'sys_claim (`now-sdk move --ids`, SDK 4.15.0+, Australia or later). Only for global apps: a scoped project is refused. ' +
        'Returns which sys_ids were claimed and which were not. Use fluent_transform to copy records into code without claiming them. ' +
        'REQUIRES FLUENT_ENABLED=true and WRITE_ENABLED=true.',
      inputSchema: {
        type: 'object',
        properties: {
          ids: { type: 'array', items: { type: 'string' }, description: 'sys_ids of the global records to move into the app (max 200)' },
          directory: { type: 'string', description: 'Global app project directory (contains package.json and now.config.json). Defaults to the working directory.' },
          auth: { type: 'string', description: 'now-sdk credential alias (optional). Default: the saved login for the connected instance' },
          timeout: { type: 'number', description: 'Seconds to wait for the instance to respond (SDK default 3600)' },
          connect_timeout: { type: 'number', description: 'Seconds to wait when connecting to the instance (SDK default 10)' },
        },
        required: ['ids'],
      },
    },
    {
      name: 'fluent_cicd',
      description:
        'Run a ServiceNow CI/CD action through the SDK (now-sdk cicd): install, publish or roll back an app in the app repository, or run an ATF test or suite. App actions change the instance, and there is no dry run. To deploy local Fluent source use fluent_install, and for a suite without the SDK run_atf_suite. (requires FLUENT_ENABLED=true and WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['install', 'publish', 'rollback', 'testsuite', 'test'],
            description: 'install, publish or rollback an app, testsuite for an ATF suite, test for one ATF test',
          },
          appSysId: { type: 'string', description: 'App sys_id (install, publish, rollback). Use this or scope.' },
          scope: { type: 'string', description: 'App scope, e.g. x_acme_app (install, publish, rollback). Use this or appSysId.' },
          appVersion: { type: 'string', description: 'App version, e.g. 1.0.0 (install, publish, rollback)' },
          testSuiteName: { type: 'string', description: 'ATF test suite name (testsuite). Use this or testSuiteSysId.' },
          testSuiteSysId: { type: 'string', description: 'ATF test suite sys_id (testsuite). Wins over testSuiteName' },
          testName: { type: 'string', description: 'ATF test name (test). Use this or testSysId.' },
          testSysId: { type: 'string', description: 'ATF test sys_id (test). Wins over testName' },
          runInCloud: { type: 'boolean', description: 'Run UI steps on the ATF Cloud Runner (testsuite, test)' },
          browserName: { type: 'string', description: 'Browser for UI tests, e.g. chrome (testsuite, test)' },
          directory: { type: 'string', description: 'Fluent project directory, used for default app sys_id/version (optional)' },
          auth: { type: 'string', description: 'now-sdk credential alias to use, optional' },
        },
        required: ['action'],
      },
    },
  ];
}

// ─── Fluent Query Builder ────────────────────────────────────────────────────

interface FluentCondition {
  field: string;
  operator: string;
  value: string | number | boolean;
}

const UNARY_OPERATORS = new Set(['ISEMPTY', 'ISNOTEMPTY']);

function parseConditions(conditions: any[], what: string): FluentCondition[] {
  if (!Array.isArray(conditions)) {
    throw new ServiceNowError(`${what} must be an array of [field, operator, value] conditions, e.g. [["active","=",true]].`, 'INVALID_REQUEST');
  }
  return conditions.map((c, i) => {
    if (!Array.isArray(c) || c.length < 2 || c.length > 3) {
      throw new ServiceNowError(`${what}[${i}] must be [field, operator, value] or [field, value].`, 'INVALID_REQUEST');
    }
    if (c.length === 2) {
      // [field, "ISEMPTY"] is a unary test, anything else is [field, value] with "=".
      if (typeof c[1] === 'string' && UNARY_OPERATORS.has(c[1].toUpperCase())) return { field: c[0], operator: c[1], value: '' };
      return { field: c[0], operator: '=', value: c[1] };
    }
    return { field: c[0], operator: String(c[1]), value: c[2] };
  });
}

/** One condition as encoded-query text. Field names and values are checked, so neither can add a condition. */
function encodeCondition(c: FluentCondition): string {
  const field = fld(c.field, 'field');
  const op = mapOperator(String(c.operator));
  if (UNARY_OPERATORS.has(op)) return `${field}${op}`;
  if (op === 'IN' || op === 'NOT IN') {
    const list = Array.isArray(c.value) ? c.value : String(c.value ?? '').split(',');
    return `${field}${op}${list.map((v: unknown) => qv(String(v).trim(), field)).join(',')}`;
  }
  return `${field}${op}${qv(c.value, field)}`;
}

function buildEncodedQuery(where?: any[], orWhere?: any[]): string {
  const parts = where && where.length > 0 ? parseConditions(where, 'where').map(encodeCondition) : [];
  let query = parts.join('^');
  if (orWhere && orWhere.length > 0) {
    for (const c of parseConditions(orWhere, 'orWhere')) query += `^OR${encodeCondition(c)}`;
  }
  return query.replace(/^\^OR/, '');
}

function mapOperator(op: string): string {
  const operatorMap: Record<string, string> = {
    '=': '=',
    '!=': '!=',
    '>': '>',
    '>=': '>=',
    '<': '<',
    '<=': '<=',
    'LIKE': 'LIKE',
    'NOT LIKE': 'NOT LIKE',
    'STARTSWITH': 'STARTSWITH',
    'ENDSWITH': 'ENDSWITH',
    'CONTAINS': 'LIKE',
    'DOESNOTCONTAIN': 'NOT LIKE',
    'IN': 'IN',
    'NOT IN': 'NOT IN',
    'ISEMPTY': 'ISEMPTY',
    'ISNOTEMPTY': 'ISNOTEMPTY',
  };
  const mapped = operatorMap[String(op).trim().toUpperCase()];
  // An operator this tool does not know used to be treated as "=", which silently changed the question.
  if (!mapped) {
    throw new ServiceNowError(`Unknown operator "${op}". Use one of: ${Object.keys(operatorMap).join(', ')}.`, 'INVALID_REQUEST');
  }
  return mapped;
}

// ─── Execution ──────────────────────────────────────────────────────────────

export async function executeFluentToolCall(
  client: ServiceNowClient,
  name: string,
  args: Record<string, any>
): Promise<any> {
  switch (name) {
    case 'fluent_query': {
      const table = args.table;
      if (!table) throw new ServiceNowError('table is required', 'INVALID_REQUEST');

      const query = buildEncodedQuery(args.where, args.orWhere);
      const limit = Math.min(Number(args.limit) > 0 ? Number(args.limit) : 20, 200);

      // Aggregate query path: the Stats API computes the aggregate on the server, over every
      // matching row. COUNT needs no field; AVG, SUM, MIN and MAX need the field to aggregate.
      if (args.aggregate) {
        const aggType = String(args.aggregate).toUpperCase();
        if (!['COUNT', 'AVG', 'SUM', 'MIN', 'MAX'].includes(aggType)) {
          throw new ServiceNowError(`aggregate must be COUNT, AVG, SUM, MIN or MAX, not "${args.aggregate}"`, 'INVALID_REQUEST');
        }
        if (aggType !== 'COUNT' && !args.aggregateField) {
          throw new ServiceNowError(`aggregateField is required for ${aggType}: name the numeric or duration field to aggregate.`, 'INVALID_REQUEST');
        }
        const field = aggType === 'COUNT' ? undefined : fld(args.aggregateField, 'aggregateField');
        const rows = await client.runStats(table, {
          groupBy: args.groupBy || undefined,
          query: query || undefined,
          count: true,
          avgFields: aggType === 'AVG' ? [field!] : undefined,
          sumFields: aggType === 'SUM' ? [field!] : undefined,
          minFields: aggType === 'MIN' ? [field!] : undefined,
          maxFields: aggType === 'MAX' ? [field!] : undefined,
          displayValue: !!args.displayValue,
        });
        const key = aggType.toLowerCase();
        const valueOf = (row: any) => (aggType === 'COUNT' ? Number(row?.stats?.count ?? 0) : row?.stats?.[key]?.[field!] ?? null);
        const result = args.groupBy
          ? rows.map((row: any) => ({
              group: Object.fromEntries(((row?.groupby_fields ?? []) as Array<{ field: string; value: unknown }>).map((g) => [g.field, g.value])),
              value: valueOf(row),
              count: Number(row?.stats?.count ?? 0),
            }))
          : { value: rows[0] ? valueOf(rows[0]) : aggType === 'COUNT' ? 0 : null, count: Number(rows[0]?.stats?.count ?? 0) };
        return {
          type: 'aggregate',
          operation: aggType,
          field: field || null,
          groupBy: args.groupBy || null,
          query: query || null,
          result,
        };
      }

      // Select query path
      const fields = args.select ? args.select.join(',') : undefined;
      const result = await client.queryRecords({
        table,
        query: query || undefined,
        fields,
        limit,
        orderBy: args.orderBy || undefined,
        // Display values (reference names, choice labels) when asked for; raw values otherwise.
        ...(args.displayValue ? { displayValue: true as const } : {}),
      });

      return {
        type: 'select',
        table,
        count: result.count, ...more(result),
        records: result.records,
        query: query || null,
        fields: args.select || 'all',
        display_values: !!args.displayValue,
        ...(result.count >= limit ? { truncated: true, note: `Showing the first ${limit} rows. More may match: raise limit (max 200) or use query_records with limit and offset to page.` } : {}),
      };
    }

    case 'batch_request': {
      const operations = args.operations;
      if (!operations || !Array.isArray(operations) || operations.length === 0) {
        throw new ServiceNowError('operations array is required', 'INVALID_REQUEST');
      }
      if (operations.length > 50) {
        throw new ServiceNowError('Maximum 50 operations per batch', 'INVALID_REQUEST');
      }

      // Any method other than GET (in any case) changes data.
      if (batchHasWrites(operations)) {
        requireWrite();
      }

      const result = await client.batchRequest(operations);
      return result;
    }

    case 'execute_script': {
      requireScripting();
      const script = args.script;
      if (!script) throw new ServiceNowError('script is required', 'INVALID_REQUEST');

      const result = await client.executeScript(script, args.scope);
      return result;
    }

    case 'fluent_version': {
      return await getSdkVersionInfo();
    }

    case 'fluent_sdk_query': {
      const table = args.table;
      if (!table) throw new ServiceNowError('table is required', 'INVALID_REQUEST');
      // `-q` is required by the CLI; default to every record.
      const queryArgs = ['query', String(table), '--query', String(args.query || 'sys_idISNOTEMPTY')];
      if (Array.isArray(args.fields) && args.fields.length > 0) queryArgs.push('--fields', args.fields.join(','));
      if (args.limit !== undefined) queryArgs.push('--limit', String(args.limit));
      if (args.offset !== undefined) queryArgs.push('--offset', String(args.offset));
      if (args.display_value) queryArgs.push('--display-value', String(args.display_value));
      await pushAuth(queryArgs, args, client);
      queryArgs.push('-o', 'json');
      const result = await runNowSdk(queryArgs, 60000);
      let records: unknown = undefined;
      try { records = JSON.parse(result.stdout); } catch { /* leave raw */ }
      return { table, records: records ?? undefined, output: records ? undefined : result.stdout, stderr: result.stderr || undefined };
    }

    case 'fluent_explain': {
      if (!args.topic && !args.list) throw new ServiceNowError('topic is required (or set list=true)', 'INVALID_REQUEST');
      const explainArgs = ['explain'];
      if (args.topic) explainArgs.push(String(args.topic));
      if (args.list) explainArgs.push('--list');
      if (args.peek) explainArgs.push('--peek');
      if (args.range) explainArgs.push('--range', String(args.range));
      explainArgs.push('--format', 'raw');
      const result = await runNowSdk(explainArgs, 60000);
      return { topic: args.topic || null, output: result.stdout, stderr: result.stderr || undefined };
    }

    case 'fluent_init': {
      requireFluent();
      requireWrite();
      assertLocalSdkUse();
      if (!args.name && !args.from) throw new ServiceNowError('name is required (or from, to convert a legacy app)', 'INVALID_REQUEST');
      const initArgs = ['init'];
      if (args.name) initArgs.push('--appName', String(args.name));
      const pkg = args.package_name || (args.name ? String(args.name).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') : '');
      if (pkg && !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(String(pkg))) {
        throw new ServiceNowError('package_name must be a plain npm package name, for example my-app or @company/my-app', 'INVALID_REQUEST');
      }
      if (pkg) initArgs.push('--packageName', String(pkg));
      if (args.scope) initArgs.push('--scopeName', String(args.scope));
      // Without --template the CLI stops to ask which one to use. Converting a legacy app needs no template.
      if (args.template || !args.from) initArgs.push('--template', String(args.template || 'typescript.basic'));
      if (args.from) initArgs.push('--from', String(args.from));
      await pushAuth(initArgs, args, client, false);
      // A new project usually goes in a folder that doesn't exist yet.
      if (args.directory) mkdirSync(String(args.directory), { recursive: true });
      const flagNote = await pushTimeoutFlags(initArgs, args, { allowTimeout: true, cwd: args.directory });
      const initSecs = seconds(args.timeout, 'timeout');
      const result = await runNowSdk(initArgs, Math.max(600000, ((initSecs ?? 0) + 60) * 1000), args.directory);
      // Install the project's packages so it can build straight away (the SDK leaves that to you).
      const dir = String(args.directory || process.cwd());
      let installed: string | undefined;
      if (args.install !== false && existsSync(join(dir, 'package.json')) && !existsSync(join(dir, 'node_modules'))) {
        try {
          await execFileAsync('npm', ['install', '--no-audit', '--no-fund'], { cwd: dir, timeout: 600000, maxBuffer: 10 * 1024 * 1024 });
          installed = 'npm install done';
        } catch (e: any) {
          installed = `npm install failed, run it yourself in ${dir}: ${String(e?.stderr || e?.message || '').slice(0, 300)}`;
        }
      }
      return { action: 'project_initialized', ...(flagNote ? { note: flagNote } : {}), ...(installed ? { install: installed } : {}), name: args.name || null, directory: args.directory || process.cwd(), output: result.stdout, stderr: result.stderr || undefined };
    }

    case 'fluent_build': {
      requireFluent();
      requireWrite();
      const buildArgs = ['build'];
      if (args.directory) buildArgs.push(String(args.directory));
      if (args.frozen_keys) buildArgs.push('--frozenKeys');
      if (args.source_map) buildArgs.push('--sourceMap');
      if (args.error_on_conflict) buildArgs.push('--errorOnConflict');
      const result = await runNowSdk(buildArgs, 300000);
      const sdk = await getSdkVersionInfo();
      return { action: 'build_completed', output: result.stdout, stderr: result.stderr || undefined, sdkVersion: sdk.installed, sdkVersionWarning: sdk.warning };
    }

    case 'fluent_validate': {
      requireFluent();
      // The CLI has no separate validate command: a strict build is the check.
      const validateArgs = ['build'];
      if (args.directory) validateArgs.push(String(args.directory));
      validateArgs.push('--frozenKeys', '--errorOnConflict');
      let result;
      try {
        result = await runNowSdk(validateArgs, 300000);
      } catch (e) {
        // A project that has never been built has no keys file yet, so the frozen-keys check fails on it.
        // Build once to generate the keys, then run the strict check again.
        if (!/keys file is out-of-date/i.test((e as Error).message)) throw e;
        const buildArgs = ['build'];
        if (args.directory) buildArgs.push(String(args.directory));
        await runNowSdk(buildArgs, 300000);
        result = await runNowSdk(validateArgs, 300000);
      }
      return { action: 'validation_completed', valid: true, output: result.stdout, stderr: result.stderr || undefined };
    }

    case 'fluent_install': {
      requireFluent();
      requireWrite();
      const installArgs = ['install'];
      if (args.directory) installArgs.push('--source', String(args.directory));
      if (args.info) installArgs.push('--info');
      if (args.reinstall) installArgs.push('--reinstall');
      if (args.skip_flow_activation) installArgs.push('--skip-flow-activation');
      if (args.demo_data === false) installArgs.push('--demoData=false');
      await pushAuth(installArgs, args, client);
      const result = await runNowSdk(installArgs, 900000);
      const none = args.info && !result.stdout.trim() && !result.stderr.trim();
      return { action: args.info ? 'install_info' : 'install_completed', output: result.stdout, ...(none ? { note: 'The SDK reported no install of this app on the instance.' } : {}), stderr: result.stderr || undefined };
    }

    case 'fluent_download': {
      requireFluent();
      requireWrite();
      if (!args.target) throw new ServiceNowError('target is required', 'INVALID_REQUEST');
      const dlArgs = ['download', String(args.target)];
      if (args.directory) dlArgs.push('--source', String(args.directory));
      if (args.incremental) dlArgs.push('--incremental');
      const flagNote = await pushTimeoutFlags(dlArgs, args);
      const result = await runNowSdk(dlArgs, 900000);
      return { action: 'download_completed', target: args.target, ...(flagNote ? { note: flagNote } : {}), output: result.stdout, stderr: result.stderr || undefined };
    }

    case 'fluent_transform': {
      requireFluent();
      requireWrite();
      const tables = Array.isArray(args.tables) ? args.tables.map(String).filter(Boolean) : [];
      if (!tables.length && !args.from) throw new ServiceNowError('tables or from is required', 'INVALID_REQUEST');
      const tArgs = ['transform'];
      if (tables.length) tArgs.push('--table', tables.join(','));
      if (args.from) tArgs.push('--from', String(args.from));
      if (args.force) tArgs.push('--force');
      if (args.directory) tArgs.push('--directory', String(args.directory));
      const flagNote = await pushTimeoutFlags(tArgs, args);
      await pushAuth(tArgs, args, client);
      const result = await runNowSdk(tArgs, 900000);
      return { action: 'transform_completed', ...(flagNote ? { note: flagNote } : {}), output: result.stdout, stderr: result.stderr || undefined };
    }

    case 'fluent_dependencies': {
      requireFluent();
      requireWrite();
      if (args.add && !args.scope) throw new ServiceNowError('scope is required with add', 'INVALID_REQUEST');
      const dArgs = ['dependencies'];
      if (Array.isArray(args.sys_ids)) dArgs.push(...args.sys_ids.map(String));
      if (args.directory) dArgs.push('--directory', String(args.directory));
      if (args.add) dArgs.push('--add', String(args.add), '--scope', String(args.scope));
      if (args.type_defs_only) dArgs.push('--type-defs-only');
      if (args.fluent_only) dArgs.push('--fluent-only');
      await pushAuth(dArgs, args, client);
      const result = await runNowSdk(dArgs, 600000);
      return { action: 'dependencies_downloaded', output: result.stdout, stderr: result.stderr || undefined };
    }

    case 'fluent_pack': {
      requireFluent();
      const pArgs = ['pack'];
      if (args.directory) pArgs.push(String(args.directory));
      if (args.skip_package_inventory) pArgs.push('--skip-package-inventory');
      const result = await runNowSdk(pArgs, 300000);
      return { action: 'pack_completed', output: result.stdout, stderr: result.stderr || undefined };
    }

    case 'fluent_exec': {
      requireFluent();
      requireScripting();
      if (!args.script) throw new ServiceNowError('script is required', 'INVALID_REQUEST');
      if (!args.reason) throw new ServiceNowError('reason is required: it is recorded on the Script Execution History record', 'INVALID_REQUEST');
      const eArgs = ['exec', String(args.script), '--reason', String(args.reason)];
      if (args.scope) eArgs.push('--scope', String(args.scope));
      if (args.record_for_rollback === false) eArgs.push('--record-for-rollback=false');
      if (args.server_logs) eArgs.push('--server-logs');
      await pushAuth(eArgs, args, client);
      eArgs.push('-o', 'json');
      const result = await runNowSdk(eArgs, 330000, args.directory);
      let parsed: unknown = undefined;
      try { parsed = JSON.parse(result.stdout); } catch { /* leave raw */ }
      return { action: 'script_executed', result: parsed ?? undefined, output: parsed ? undefined : result.stdout, stderr: result.stderr || undefined };
    }

    case 'fluent_move': {
      requireFluent();
      requireWrite();
      const { ids, dir } = checkMoveArgs(args);
      const mArgs = ['move', '--ids', ...ids, '--source', dir];
      const timeout = seconds(args.timeout, 'timeout');
      const connect = seconds(args.connect_timeout, 'connect_timeout');
      if (timeout) mArgs.push('--timeout', String(timeout));
      if (connect) mArgs.push('--connect-timeout', String(connect));
      await pushAuth(mArgs, args, client);
      const before = readClaims(dir);
      let result;
      try {
        result = await runNowSdk(mArgs, Math.max(600000, ((timeout ?? 600) + 60) * 1000), dir);
      } catch (e) {
        // An SDK older than 4.15.0 has no move command. Say so plainly instead of passing on a yargs error.
        const v = await runNowSdk(['--version'], 15000, dir).then((r) => (r.stdout.match(/\d+\.\d+\.\d+/) || [''])[0]).catch(() => '');
        if (v && compareSemver(v, MOVE_MIN_SDK) < 0) {
          throw new ServiceNowError(`now-sdk move needs @servicenow/sdk ${MOVE_MIN_SDK} or later; this project runs ${v}. Upgrade with: npm i -D @servicenow/sdk@latest (in ${dir}).`, 'FLUENT_SDK_TOO_OLD');
        }
        throw e;
      }
      const after = readClaims(dir);
      const claimed = ids.filter((id: string) => after.includes(id.toLowerCase()));
      const notClaimed = ids.filter((id: string) => !after.includes(id.toLowerCase()));
      return {
        action: 'move_completed',
        directory: dir,
        requested: ids.length,
        claimed,
        not_claimed: notClaimed,
        newly_claimed: claimed.filter((id: string) => !before.includes(id.toLowerCase())).length,
        moved_reported: movedCount(result.stdout),
        claims_file: findClaimsFile(dir),
        note: notClaimed.length ? 'Records not in .claims.json were not moved. Check the SDK output ("Failed to move"): only records owned by the true global scope can be claimed, not records of another scope, records already claimed by another global app or read-only platform files. The app must be installed first (fluent_install), and the instance must be on Australia or later.' : undefined,
        output: result.stdout,
        stderr: result.stderr || undefined,
      };
    }

    case 'fluent_cicd': {
      requireFluent();
      requireWrite();
      const action = args.action;
      const cicdArgs = ['cicd'];
      const pushApp = () => {
        if (args.appSysId) cicdArgs.push('--app-sys-id', String(args.appSysId));
        else if (args.scope) cicdArgs.push('--scope', String(args.scope));
        if (args.appVersion) cicdArgs.push('--app-version', String(args.appVersion));
      };
      const pushRunner = () => {
        if (args.runInCloud) cicdArgs.push('--run-in-cloud');
        if (args.browserName) cicdArgs.push('--browser-name', String(args.browserName));
      };
      if (action === 'install' || action === 'publish' || action === 'rollback') {
        if (!args.appSysId && !args.scope && !args.directory) {
          throw new ServiceNowError(`appSysId or scope is required for action=${action} (or directory of a Fluent project)`, 'INVALID_REQUEST');
        }
        cicdArgs.push(action);
        pushApp();
      } else if (action === 'testsuite') {
        if (!args.testSuiteName && !args.testSuiteSysId) throw new ServiceNowError('testSuiteName or testSuiteSysId is required for action=testsuite', 'INVALID_REQUEST');
        cicdArgs.push('testsuite', 'run');
        if (args.testSuiteSysId) cicdArgs.push('--test-suite-sys-id', String(args.testSuiteSysId));
        else cicdArgs.push('--test-suite-name', String(args.testSuiteName));
        pushRunner();
      } else if (action === 'test') {
        if (!args.testName && !args.testSysId) throw new ServiceNowError('testName or testSysId is required for action=test', 'INVALID_REQUEST');
        cicdArgs.push('test', 'run');
        if (args.testSysId) cicdArgs.push('--test-sys-id', String(args.testSysId));
        else cicdArgs.push('--test-name', String(args.testName));
        pushRunner();
      } else {
        throw new ServiceNowError('action must be one of: install, publish, rollback, testsuite, test', 'INVALID_REQUEST');
      }
      await pushAuth(cicdArgs, args, client);
      const result = await runNowSdk(cicdArgs, 960000, args.directory);
      return { action: `cicd_${action}`, output: result.stdout, stderr: result.stderr || undefined };
    }

    default:
      return null;
  }
}

/** "Moved N files" from the move output, when the SDK prints it. */
function movedCount(stdout: string): number | undefined {
  const m = /Moved\s+(\d+)\s+file/i.exec(stdout);
  return m ? Number(m[1]) : undefined;
}

/** The scope a Fluent project builds into, from now.config.json. */
/**
 * The argument checks for fluent_move, shared by the handler and the gate's pre-confirmation check:
 * sys_ids well formed and at most 200, and the directory a global SDK project.
 */
export function checkMoveArgs(args: Record<string, unknown>): { ids: string[]; dir: string } {
  const ids = Array.isArray(args.ids) ? args.ids.map((v: unknown) => String(v).trim()).filter(Boolean) : [];
  if (!ids.length) throw new ServiceNowError('ids is required: the sys_ids of the global records to move', 'INVALID_REQUEST');
  if (ids.length > 200) throw new ServiceNowError('At most 200 sys_ids per move. Split the list into smaller calls.', 'INVALID_REQUEST');
  const bad = ids.filter((id: string) => !/^[0-9a-f]{32}$/i.test(id));
  if (bad.length) throw new ServiceNowError(`Not a sys_id (32 hex characters): ${bad.slice(0, 5).join(', ')}`, 'INVALID_REQUEST');
  const dir = resolve(args.directory ? String(args.directory) : process.cwd());
  const scope = projectScope(dir);
  if (scope.error) throw new ServiceNowError(scope.error, 'INVALID_REQUEST');
  if (scope.scope !== 'global') {
    throw new ServiceNowError(`fluent_move only works in a global app, and ${dir} is the scoped app "${scope.scope}". Use fluent_transform to bring records into a scoped app as code.`, 'INVALID_REQUEST');
  }
  return { ids, dir };
}
registerPrecheck('fluent_move', (args) => { checkMoveArgs(args); });

export function projectScope(dir: string): { scope?: string; error?: string } {
  const file = join(dir, 'now.config.json');
  if (!existsSync(file)) return { error: `No now.config.json in ${dir}. Point directory at a ServiceNow SDK project (create one with fluent_init).` };
  try {
    const cfg = JSON.parse(readFileSync(file, 'utf8')) as { scope?: unknown };
    const scope = typeof cfg.scope === 'string' && cfg.scope.trim() ? cfg.scope.trim() : '';
    if (!scope) return { error: `now.config.json in ${dir} has no scope.` };
    return { scope: scope.toLowerCase() === 'global' ? 'global' : scope };
  } catch (e) {
    return { error: `Could not read now.config.json in ${dir}: ${(e as Error).message}` };
  }
}

/**
 * Where the SDK keeps .claims.json: in the generated directory (src/fluent/generated by default),
 * or the project root. Searches a few levels down, skipping node_modules and dist.
 */
export function findClaimsFile(dir: string, depth = 4): string | null {
  const direct = [join(dir, 'src', 'fluent', 'generated', '.claims.json'), join(dir, '.claims.json')];
  for (const f of direct) if (existsSync(f)) return f;
  const walk = (d: string, left: number): string | null => {
    if (left < 0) return null;
    let entries: import('fs').Dirent[] = [];
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return null; }
    if (entries.some((e) => e.isFile() && e.name === '.claims.json')) return join(d, '.claims.json');
    for (const e of entries) {
      if (!e.isDirectory() || e.name === 'node_modules' || e.name === 'dist' || e.name.startsWith('.')) continue;
      const hit = walk(join(d, e.name), left - 1);
      if (hit) return hit;
    }
    return null;
  };
  return walk(dir, depth);
}

/**
 * sys_ids recorded in a project's .claims.json (lower case). Keys are update names such as
 * sys_script_<sys_id>, so match 32-hex ids anywhere in the file.
 */
export function readClaims(dir: string): string[] {
  const file = findClaimsFile(dir);
  if (!file) return [];
  try {
    return [...new Set((readFileSync(file, 'utf8').match(/[0-9a-f]{32}/gi) ?? []).map((m) => m.toLowerCase()))];
  } catch {
    return [];
  }
}

/** Pass a now-sdk credential alias through when one is given. */
const hostOf = (url: string): string => String(url || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '');

/** Saved now-sdk logins, parsed from `now-sdk auth --list`. */
async function listSdkAuth(): Promise<Array<{ alias: string; host: string; isDefault: boolean }>> {
  let out = '';
  try { out = (await runNowSdk(['auth', '--list'], 30000)).stdout; } catch { return []; }
  const entries: Array<{ alias: string; host: string; isDefault: boolean }> = [];
  for (const block of out.split(/\n(?=\[)/)) {
    const alias = block.match(/^\[([^\]]+)\]/m)?.[1];
    const host = block.match(/host\s*=\s*(\S+)/)?.[1];
    if (alias && host) entries.push({ alias, host: hostOf(host), isDefault: /default\s*=\s*yes/i.test(block) });
  }
  return entries;
}

/**
 * Point the SDK at the same instance NowAIKit is connected to. Without --auth the CLI uses its own
 * default login, which can be a different instance from the one the user is working with. When no
 * saved login matches and `required` is set, stop rather than act on another instance.
 */
async function pushAuth(cliArgs: string[], args: Record<string, any>, client?: ServiceNowClient, required = true): Promise<void> {
  if (args.auth) { cliArgs.push('--auth', String(args.auth)); return; }
  const target = hostOf((client as any)?.instanceUrl || '');
  if (!target) return;
  const logins = await listSdkAuth();
  const match = logins.find((l) => l.host === target);
  if (match) { cliArgs.push('--auth', match.alias); return; }
  if (required && logins.length > 0) {
    const fallback = logins.find((l) => l.isDefault)?.host || logins[0].host;
    throw new ServiceNowError(
      `The ServiceNow SDK has no saved login for ${target}, and its default points at ${fallback}, a different instance. ` +
        `Add one with: now-sdk auth --add https://${target} --type basic --alias <name>, or pass auth=<alias>.`,
      'SDK_AUTH_MISMATCH',
    );
  }
}
