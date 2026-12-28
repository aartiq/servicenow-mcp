/**
 * Deployment & Artifact lifecycle tools: artifact validation, push/pull,
 * deployment tracking, rollback, and solution packaging.
 *
 * NOTE: Does NOT duplicate existing devops.ts (pipelines, deployments) or
 * updateset.ts (update set CRUD). These tools add artifact-level management
 * and deployment orchestration.
 *
 * ServiceNow tables: sys_update_xml, sys_remote_update_set, sys_app,
 *   sys_store_app, sn_devops_artifact
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { isCmdbTable } from '../utils/table-tiers.js';
import { assertTableWrite } from '../utils/write-gate.js';
import { notSupported } from '../utils/not-supported.js';
import { fld, qv, tbl } from '../utils/query.js';
import { requireCmdbWrite, requireScripting, requireWrite } from '../utils/permissions.js';
import { countRecords, more, totalBehind, tryCount } from '../utils/counts.js';

export function getDeploymentToolDefinitions() {
  return [
    {
      name: 'find_artifact',
      description: 'Find platform configuration by name: business rules, script includes, client scripts, UI policies, UI actions, widgets, flows and system properties (name LIKE match, optional scope). Without a type it searches all application files (sys_metadata). Returns sys_id, name, class, scope, last update and, where the type has one, the active flag. Use find_script_references to search inside script bodies, and get_business_rule, get_script_include and similar tools to read one artifact. Read-only.',
      inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'Artifact name or pattern' }, type: { type: 'string', description: 'Artifact type: business_rule, script_include, client_script, ui_policy, ui_action, widget, flow, sys_properties' }, scope: { type: 'string', description: 'Application scope name' }, limit: { type: 'number', description: 'Max results (default 25)' } }, required: ['name'] },
    },
    {
      name: 'validate_artifact',
      description: 'Quick text check of one script record. It looks for current.update(), eval(), GlideRecord without addQuery, gs.sleep and an inactive flag, and returns PASS or REVIEW with the issues found. It reads the script field, or the condition when there is no script, and does not run the code. For ServiceNow\'s own full checks use run_instance_scan. Read-only.',
      inputSchema: { type: 'object', properties: { table: { type: 'string', description: 'Table of the artifact, e.g. sys_script or sys_script_include' }, sys_id: { type: 'string', description: 'Artifact 32-character sys_id' } }, required: ['table', 'sys_id'] },
    },
    {
      name: 'clone_artifact',
      description: 'Clone a platform artifact to a new name/scope. **[Scripting]**',
      inputSchema: { type: 'object', properties: { table: { type: 'string', description: 'Source artifact table' }, sys_id: { type: 'string', description: 'Source artifact sys_id' }, new_name: { type: 'string', description: 'Name for the cloned artifact' }, target_scope: { type: 'string', description: 'Target application scope (optional)' } }, required: ['table', 'sys_id', 'new_name'] },
    },
    {
      name: 'validate_deployment',
      description: 'Check an update set or app before deployment: whether the set is complete, how many changes it has and what they are, or the version and scope of an app. For conflicts, preview the set on the target instance with retrieve_update_set.',
      inputSchema: { type: 'object', properties: { update_set_sys_id: { type: 'string', description: 'Update set sys_id to validate' }, app_sys_id: { type: 'string', description: 'Scoped app sys_id (alternative to update set)' } }, required: [] },
    },
    {
      name: 'rollback_deployment',
      description: 'Not supported: this does not roll back or back out an update set and changes nothing. back_out_update_set does that. The result is status "not_supported" with the update set name and state and what to use instead: back_out_update_set for a committed update set, or fluent_cicd with action "rollback" for an application installed from the repository.',
      inputSchema: { type: 'object', properties: { update_set_sys_id: { type: 'string', description: 'Committed update set sys_id to rollback' }, reason: { type: 'string', description: 'Reason for rollback' } }, required: ['update_set_sys_id'] },
    },
    {
      name: 'list_deployment_history',
      description: 'List completed update sets (sys_update_set, state complete) updated in the last N days, with name, application, creator and date, plus store apps installed or updated in that time (sys_store_app). Use find_update_sets to see which sets touch one artifact, list_update_sets for sets still in progress, and list_deployments for DevOps pipeline deployments. Read-only.',
      inputSchema: { type: 'object', properties: { days: { type: 'number', description: 'Look-back period in days (default 30)' }, limit: { type: 'number', description: 'Max update sets, and max apps, to return (default 50)' } }, required: [] },
    },
    {
      name: 'create_solution_package',
      description: 'Not supported: this does not create a package and changes nothing. ServiceNow has no solution package object. The result is status "not_supported" with what to use instead: batching update sets on the instance, retrieve_update_set on the target instance to move them, or fluent_cicd with action "publish" for a scoped application.',
      inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'Package name' }, description: { type: 'string' }, update_sets: { type: 'array', items: { type: 'string' }, description: 'Array of update set sys_ids to include' } }, required: ['name', 'update_sets'] },
    },
    {
      name: 'execute_background_script',
      description: 'Run server-side JavaScript as a background script and return a compact result: action (executed or failed), output and how it ran. There is no REST endpoint for background scripts, so it runs through the configured script endpoint or a one-time, self-deleting scheduled job, and a "return" value in the script becomes the output. Use execute_script for the raw execution result, fluent_exec when you need rollback and an execution history record, and run_fix_script for a saved fix script. Requires WRITE_ENABLED=true and SCRIPTING_ENABLED=true.',
      inputSchema: { type: 'object', properties: { script: { type: 'string', description: 'Server-side JavaScript to run. A "return" value is captured as the output.' }, scope: { type: 'string', description: 'Application scope (default global)' } }, required: ['script'] },
    },
    {
      name: 'import_cmdb_data',
      description: 'Load configuration items into a CMDB class, one per item in data, up to 50 per call. For a CMDB class (cmdb_*) the rows go through ServiceNow Identification and Reconciliation (IRE): each row is matched against the class identification rules, so an existing CI is updated instead of duplicated, and the result reports created, updated, unchanged or failed per row. If IRE is not available to the account the rows are inserted directly and the result carries reconciliation: "skipped" with a warning that duplicates are possible (pass use_ire: true to fail instead). A table that is not a CMDB class is inserted directly with a warning. Use search_cmdb_ci to look at existing CIs, cmdb_find_duplicates to check afterwards and bulk_create_records for ordinary tables. Requires WRITE_ENABLED=true, and CMDB_WRITE_ENABLED=true for CMDB classes.',
      inputSchema: { type: 'object', properties: { table: { type: 'string', description: 'Target CMDB class (e.g. cmdb_ci_server)' }, data: { type: 'array', items: { type: 'object' }, description: 'Records to load, as objects of field values, for example [{ "name": "web01", "serial_number": "SN123", "ip_address": "10.0.0.5" }]. Include the identifying fields of the class (often name and serial_number). Only the first 50 are processed.' }, data_source: { type: 'string', description: 'Discovery source to record for reconciliation (default "ServiceNow"). Must be a value of the discovery_source choice list.' }, use_ire: { type: 'boolean', description: 'true: fail if Identification and Reconciliation cannot be used. false: skip it and insert directly. Default: use it, and fall back to direct inserts with a warning.' } }, required: ['table', 'data'] },
    },
    {
      name: 'analyze_data_quality',
      description: 'Check the data quality of one table: total records, records not updated for N days, empty values in the fields you name, and values that occur more than once in one field. All figures are counted over the whole table. quality_score is the share of records that are not stale. Use check_table_completeness for fill rates and cmdb_find_duplicates for CIs. Read-only.',
      inputSchema: { type: 'object', properties: { table: { type: 'string', description: 'Table to check, e.g. incident' }, required_fields: { type: 'string', description: 'Comma-separated fields to test for empty values, e.g. category,assignment_group' }, days_stale: { type: 'number', description: 'A record is stale after this many days without an update (default 180)' }, duplicate_field: { type: 'string', description: 'Field whose repeated values count as duplicates (default the display field)' } }, required: ['table'] },
    },
  ];
}

/** Store and repository apps installed or updated since a date (sys_store_app). */
async function appInstalls(client: ServiceNowClient, since: string, limit: number): Promise<Record<string, any>> {
  try {
    const resp = await client.queryRecords({
      table: 'sys_store_app',
      query: `install_date>=${since}^ORupdate_date>=${since}^ORDERBYDESCupdate_date`,
      limit,
      fields: 'sys_id,name,scope,version,install_date,update_date',
    });
    // ServiceNow ignores a condition on a column a release does not have, so check the dates here too.
    const recent = (v: unknown) => String(v ?? '').slice(0, 19) >= since;
    const rows = resp.records.filter((r: any) => recent(r.install_date) || recent(r.update_date));
    if (resp.records.length && !rows.length) return { app_installs: null, app_installs_note: 'sys_store_app returned no install or update dates, so app installs could not be listed.' };
    return { app_install_count: rows.length, ...(resp.has_more ? { app_installs_has_more: true } : {}), app_installs: rows };
  } catch (err) {
    return { app_installs: null, app_installs_note: `App installs could not be read (sys_store_app): ${(err instanceof Error ? err.message : String(err)).split('\n')[0]}` };
  }
}

/** Insert rows one by one with the Table API, reporting each outcome. A refusal by the write gate stops the batch. */
async function tableInserts(client: ServiceNowClient, table: string, rows: Array<Record<string, any>>): Promise<Array<Record<string, any>>> {
  const results: Array<Record<string, any>> = [];
  for (const record of rows) {
    try {
      const result = await client.createRecord(table, record);
      results.push({ status: 'created', ...result });
    } catch (err) {
      if (err instanceof ServiceNowError && /NOT_ENABLED|WRITE_GUARDRAIL/.test(err.code)) throw err;
      results.push({ status: 'failed', error: err instanceof Error ? err.message : String(err) });
    }
  }
  return results;
}

export async function executeDeploymentToolCall(
  client: ServiceNowClient,
  name: string,
  args: Record<string, any>
): Promise<any> {
  switch (name) {
    case 'find_artifact': {
      if (!args.name) throw new ServiceNowError('name is required', 'INVALID_REQUEST');
      const tableMap: Record<string, string> = { business_rule: 'sys_script', script_include: 'sys_script_include', client_script: 'sys_script_client', ui_policy: 'sys_ui_policy', ui_action: 'sys_ui_action', widget: 'sp_widget', flow: 'sys_hub_flow', sys_properties: 'sys_properties' };
      const table = args.type ? (tableMap[args.type] || args.type) : 'sys_metadata';
      // sys_metadata has no `name` column (an unknown column in a query is ignored, so it would match everything).
      const field = table === 'sys_metadata' ? 'sys_name' : table === 'sys_ui_policy' ? 'short_description' : 'name';
      const rest = `${table === 'sys_metadata' ? '^sys_class_name!=sys_metadata_delete' : ''}${args.scope ? `^sys_scope.name=${qv(args.scope)}^ORsys_scope.scope=${qv(args.scope)}` : ''}`;
      const limit = Math.min(Math.max(Number(args.limit) || 25, 1), 200);
      const fields = `sys_id,${field},sys_class_name,sys_scope,${['sys_metadata', 'sp_widget', 'sys_properties'].includes(table) ? '' : 'active,'}sys_updated_on`;
      // Exact names first, then names that contain the text.
      const exact = await client.queryRecords({ table, query: `${field}=${qv(args.name)}${rest}^ORDERBYDESCsys_updated_on`, limit, fields });
      const records: any[] = [...exact.records];
      // With the list already full, names that only contain the text were not looked up.
      let moreMatches: boolean | undefined = records.length >= limit ? true : undefined;
      if (records.length < limit) {
        const near = await client.queryRecords({ table, query: `${field}LIKE${qv(args.name)}^${field}!=${qv(args.name)}${rest}^ORDERBY${field}`, limit: limit - records.length, fields });
        records.push(...near.records);
        moreMatches = near.has_more;
      }
      return { count: records.length, ...more({ has_more: moreMatches }), exact_matches: exact.records.length, artifacts: records.map((r) => (field === 'name' ? r : { ...r, name: r[field] })) };
    }

    case 'validate_artifact': {
      if (!args.table || !args.sys_id) throw new ServiceNowError('table and sys_id are required', 'INVALID_REQUEST');
      const record = await client.getRecord(args.table, args.sys_id);
      const issues: string[] = [];
      const script = String(record.script || record.condition || '');
      if (script.includes('current.update()')) issues.push('WARN: current.update() in script can cause infinite loops');
      if (script.includes('eval(')) issues.push('SECURITY: eval() usage detected');
      if (script.includes('GlideRecord') && !script.includes('addQuery')) issues.push('PERF: GlideRecord without query filter may scan entire table');
      if (script.includes('gs.sleep')) issues.push('PERF: gs.sleep() blocks thread');
      if (record.active === 'false') issues.push('INFO: Artifact is inactive');
      return { name: record.name, table: args.table, sys_id: args.sys_id, issues_found: issues.length, issues, status: issues.length === 0 ? 'PASS' : 'REVIEW' };
    }

    case 'clone_artifact': {
      requireScripting();
      if (!args.table || !args.sys_id || !args.new_name) throw new ServiceNowError('table, sys_id, and new_name are required', 'INVALID_REQUEST');
      const source = await client.getRecord(args.table, args.sys_id);
      // Copy field values only: flatten reference objects ({link,value}) to their sys_id and drop every
      // system field (sys_id, sys_update_name, sys_mod_count, sys_package, sys_scope, ...), which would
      // otherwise collide with the source's update-set identity or be rejected.
      const cloneData: Record<string, any> = {};
      for (const [k, v] of Object.entries(source as Record<string, any>)) {
        if (k.startsWith('sys_')) continue;
        cloneData[k] = v && typeof v === 'object' && 'value' in v ? (v as any).value : v;
      }
      cloneData.name = args.new_name;
      if (args.target_scope) cloneData.sys_scope = args.target_scope;
      const result = await client.createRecord(args.table, cloneData);
      return { action: 'cloned', source_sys_id: args.sys_id, new_name: args.new_name, ...result };
    }

    case 'validate_deployment': {
      if (!args.update_set_sys_id && !args.app_sys_id) throw new ServiceNowError('update_set_sys_id or app_sys_id required', 'INVALID_REQUEST');
      if (args.update_set_sys_id) {
        const us = await client.getRecord('sys_update_set', args.update_set_sys_id);
        const changes = await client.queryRecords({ table: 'sys_update_xml', query: `update_set=${qv(args.update_set_sys_id)}`, limit: 500, fields: 'sys_id,name,type,action' });
        return { update_set: us.name, state: us.state, total_changes: await totalBehind(client, 'sys_update_xml', `update_set=${qv(args.update_set_sys_id)}`, changes, 500), changes_summary: changes.records.slice(0, 20), changes_shown: Math.min(changes.records.length, 20), validation: us.state === 'complete' ? 'READY' : 'NOT_COMPLETE' };
      }
      const app = await client.getRecord('sys_app', args.app_sys_id);
      return { app: app.name, version: app.version, scope: app.scope, validation: 'OK' };
    }

    case 'rollback_deployment': {
      if (!args.update_set_sys_id) throw new ServiceNowError('update_set_sys_id is required', 'INVALID_REQUEST');
      // Best effort: the answer is the same whether or not the update set can be read.
      const us: any = await client.getRecord('sys_update_set', args.update_set_sys_id, 'sys_id,name,state,application').catch(() => ({}));
      // back_out_update_set does the work, behind the scripting tier and a confirmation. This older name only
      // points there, so a saved prompt never backs anything out by surprise.
      return notSupported(
        'rollback_deployment',
        'back_out_update_set undoes a committed update set, this tool only points to it',
        [
`back_out_update_set { update_set_id: "${args.update_set_sys_id}" } to undo "${String((us as any).name ?? args.update_set_sys_id)}" (needs WRITE_ENABLED=true and SCRIPTING_ENABLED=true). Ask the user first.`,
          'fluent_cicd { action: "rollback" } for an application installed from the application repository.',
          'validate_deployment to see what the update set contains before backing it out.',
        ],
        { update_set: { sys_id: args.update_set_sys_id, name: (us as any).name, state: (us as any).state }, reason: args.reason || '' },
      );
    }

    case 'list_deployment_history': {
      const days = args.days || 30;
      const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 19).replace('T', ' ');
      const resp = await client.queryRecords({ table: 'sys_update_set', query: `state=complete^sys_updated_on>=${since}`, limit: args.limit || 50, fields: 'sys_id,name,state,application,sys_created_by,sys_updated_on' });
      const apps = await appInstalls(client, since, args.limit || 50);
      return { period_days: days, count: resp.count, ...more(resp), deployments: resp.records, ...apps };
    }

    case 'create_solution_package': {
      if (!args.name || !args.update_sets?.length) throw new ServiceNowError('name and update_sets are required', 'INVALID_REQUEST');
      // There is no "solution package" record on the platform. Distribution is an XML export per
      // update set, an update set batch, or an application published to the repository.
      return notSupported(
        'create_solution_package',
        'ServiceNow has no solution package object, so nothing can be created for one',
        [
          'Batch the update sets on the instance (set a parent update set) so they preview and commit together.',
          'retrieve_update_set on the target instance, to move and preview each one there. export_update_set lists what a set contains.',
          'fluent_cicd { action: "publish" } to publish a scoped application to the application repository.',
        ],
        { name: args.name, update_sets: args.update_sets },
      );
    }

    case 'execute_background_script': {
      requireScripting();
      if (!args.script) throw new ServiceNowError('script is required', 'INVALID_REQUEST');
      // There is no REST endpoint for background scripts (/api/now/sp/background_script does not exist).
      // client.executeScript runs it through SCRIPT_EXEC_ENDPOINT if configured, otherwise as a
      // one-time, self-deleting scheduled job. A "return" in the script is captured as the result.
      const exec = await client.executeScript(String(args.script), args.scope || undefined);
      if (exec && exec.ok === false) {
        return { action: 'failed', error: exec.error, via: exec.via };
      }
      return { action: 'executed', output: exec?.result ?? exec?.output ?? null, via: exec?.via ?? 'endpoint' };
    }

    case 'import_cmdb_data': {
      requireWrite();
      if (!args.table || !args.data?.length) throw new ServiceNowError('table and data are required', 'INVALID_REQUEST');
      const table = tbl(args.table, 'table');
      const rows: Array<Record<string, any>> = args.data.slice(0, 50).filter((r: unknown) => r && typeof r === 'object' && !Array.isArray(r));
      if (!rows.length) throw new ServiceNowError('data must be an array of objects, one per record.', 'INVALID_REQUEST');
      const skipped = args.data.length - rows.length;

      // A table that is not a CMDB class has no identification rules: plain inserts, with a warning.
      if (!isCmdbTable(table)) {
        const results = await tableInserts(client, table, rows);
        return {
          action: 'imported', table, total: args.data.length, processed: results.length,
          created: results.filter((r) => r.status === 'created').length,
          failed: results.filter((r) => r.status === 'failed').length,
          reconciliation: 'not_applicable',
          warning: `"${table}" is not a CMDB class (cmdb_*), so there is nothing to identify or reconcile against: every row was inserted as a new record and duplicates are possible. Use bulk_create_records for ordinary tables (it supports dry_run and rollback).`,
          ...(skipped ? { skipped_rows: skipped } : {}),
          results,
        };
      }

      requireCmdbWrite(`Importing into "${table}" writes configuration items.`);
      // Guardrails and tier for every row before anything is sent, so a batch is refused whole.
      for (const row of rows) assertTableWrite(table, row);

      // CMDB class: go through Identification and Reconciliation (IRE), the supported way to load
      // CIs. IRE matches each row against the class's identification rules, so an existing CI is
      // updated instead of duplicated, and reconciliation rules decide which source may set a field.
      const dataSource = String(args.data_source || 'ServiceNow');
      if (args.use_ire !== false) {
        try {
          const resp = await client.apiRequest(
            'POST',
            `/api/now/identifyreconcile?sysparm_data_source=${encodeURIComponent(qv(dataSource, 'data_source'))}`,
            { items: rows.map((values) => ({ className: table, values })) },
          );
          const items: any[] = resp?.result?.items ?? [];
          const results = rows.map((row, i) => {
            const item = items[i] ?? {};
            const errors = [...(item.errors ?? []), ...(item.identificationAttempts ?? []).filter((a: any) => a?.attemptResult === 'ERROR').map((a: any) => ({ message: a?.info ?? 'identification error' }))];
            const op = String(item.operation ?? '').toUpperCase();
            // IRE answers "Unknown" for the sys_id of a row it could not identify or commit.
            const hasId = !!item.sysId && item.sysId !== 'Unknown';
            const status = errors.length && !hasId ? 'failed' : op === 'INSERT' ? 'created' : op === 'UPDATE' || op === 'UPDATE_WITH_UPGRADE' || op === 'UPDATE_WITH_DOWNGRADE' || op === 'UPDATE_WITH_SWITCH' ? 'updated' : op === 'NO_CHANGE' ? 'unchanged' : hasId ? 'processed' : 'failed';
            return {
              status,
              operation: item.operation ?? null,
              sys_id: hasId ? item.sysId : null,
              name: row.name ?? null,
              ...(item.identifierEntrySysId && item.identifierEntrySysId !== 'Unknown' ? { identifier_entry: item.identifierEntrySysId } : {}),
              ...(errors.length ? { errors: errors.map((e: any) => e?.message ?? e?.error ?? String(e)).slice(0, 5) } : {}),
              ...(item.warnings?.length ? { warnings: item.warnings.map((w: any) => w?.message ?? String(w)).slice(0, 5) } : {}),
            };
          });
          const count = (st: string) => results.filter((r) => r.status === st).length;
          return {
            action: 'imported', table, total: args.data.length, processed: results.length,
            created: count('created'), updated: count('updated'), unchanged: count('unchanged'), failed: count('failed'),
            reconciliation: 'identification_and_reconciliation',
            data_source: dataSource,
            ...(skipped ? { skipped_rows: skipped } : {}),
            results,
            summary: `Loaded ${results.length} row(s) into ${table} through Identification and Reconciliation: ${count('created')} created, ${count('updated')} updated, ${count('unchanged')} unchanged, ${count('failed')} failed.`,
          };
        } catch (err) {
          // A refusal by our own gate is final. Anything else (the API is not available to this
          // account, or the instance rejected the payload) falls back to plain inserts, loudly.
          if (err instanceof ServiceNowError && /NOT_ENABLED|WRITE_GUARDRAIL|VALIDATION_ERROR/.test(err.code)) throw err;
          const why = err instanceof Error ? err.message.split('\n')[0] : String(err);
          if (args.use_ire === true) {
            throw new ServiceNowError(`Identification and Reconciliation refused the import: ${why}. Nothing was created. Check that this account may use the Identification and Reconciliation API and that each row carries the identifying fields of the class.`, 'IRE_FAILED');
          }
          const results = await tableInserts(client, table, rows);
          return {
            action: 'imported', table, total: args.data.length, processed: results.length,
            created: results.filter((r) => r.status === 'created').length,
            failed: results.filter((r) => r.status === 'failed').length,
            reconciliation: 'skipped',
            warning: `Identification and Reconciliation was not used (${why}), so the rows were inserted directly with the Table API. Existing CIs were NOT matched: check for duplicates with cmdb_find_duplicates, and merge them with cmdb_reconcile. Pass use_ire: true to fail instead of falling back.`,
            ...(skipped ? { skipped_rows: skipped } : {}),
            results,
          };
        }
      }

      const results = await tableInserts(client, table, rows);
      return {
        action: 'imported', table, total: args.data.length, processed: results.length,
        created: results.filter((r) => r.status === 'created').length,
        failed: results.filter((r) => r.status === 'failed').length,
        reconciliation: 'skipped',
        warning: 'use_ire was false, so the rows were inserted directly with the Table API. Existing CIs were NOT matched and duplicates are possible: check with cmdb_find_duplicates.',
        ...(skipped ? { skipped_rows: skipped } : {}),
        results,
      };
    }

    case 'analyze_data_quality': {
      if (!args.table) throw new ServiceNowError('table is required', 'INVALID_REQUEST');
      const table = tbl(args.table);
      const notes: string[] = [];
      const total = await countRecords(client, table);
      const daysStale = args.days_stale || 180;
      const staleSince = new Date(Date.now() - daysStale * 86400000).toISOString().slice(0, 19).replace('T', ' ');
      const stale = await countRecords(client, table, `sys_updated_on<${staleSince}`);
      const share = (n: number) => (total > 0 ? `${Math.round((n / total) * 100)}%` : 'N/A');

      // The dictionary catches misspelt fields (ServiceNow ignores a condition on an unknown column, which
      // would make every record look empty) and names the display field for the duplicate check.
      const fields = await client.tableFields(table).then((d) => d.fields)
        .catch((err: unknown) => { notes.push(`Field names could not be checked (sys_dictionary): ${(err instanceof Error ? err.message : String(err)).split('\n')[0]}`); return []; });
      const unknown = (f: string) => fields.length > 0 && !f.includes('.') && !fields.some((x) => x.element === f);

      const issues: string[] = [];
      const emptyCounts: Record<string, number | null> = {};
      for (const field of String(args.required_fields ?? '').split(',').map((f: string) => f.trim()).filter(Boolean)) {
        if (unknown(field)) { emptyCounts[field] = null; notes.push(`${field} is not a field on ${table}, so it was not checked.`); continue; }
        const empty = await tryCount(client, table, `${fld(field, 'required_fields')}ISEMPTY`);
        emptyCounts[field] = empty.count;
        if (empty.error) notes.push(`${field}: ${empty.error}`);
        else if (empty.count) issues.push(`${field}: ${empty.count} empty records`);
      }

      // Records that share the same value in one field: the field you name, else the table's display field.
      const dupField = args.duplicate_field ? String(args.duplicate_field).trim() : fields.find((f) => f.display)?.element ?? ['number', 'name'].find((f) => fields.some((x) => x.element === f));
      let duplicates: Record<string, any> | null = null;
      if (!dupField) notes.push('Duplicates were not checked: no display field was found. Pass duplicate_field.');
      else if (unknown(dupField)) notes.push(`${dupField} is not a field on ${table}, so duplicates were not checked.`);
      else {
        try {
          const rows = await client.runStats(table, { query: `${fld(dupField, 'duplicate_field')}ISNOTEMPTY`, groupBy: dupField, minCount: 2 });
          const groups = rows.map((r: any) => ({ value: String(r.groupby_fields?.[0]?.value ?? ''), count: Number(r.stats?.count ?? 0) }))
            .filter((g) => g.value && g.count > 1).sort((a, b) => b.count - a.count);
          duplicates = { field: dupField, duplicate_values: groups.length, records_involved: groups.reduce((n, g) => n + g.count, 0), top: groups.slice(0, 10) };
        } catch (err) {
          notes.push(`Duplicates in ${dupField} could not be counted: ${(err instanceof Error ? err.message : String(err)).split('\n')[0]}`);
        }
      }
      return {
        table, total_records: total, stale_records: stale, stale_threshold_days: daysStale,
        completeness_issues: issues, ...(Object.keys(emptyCounts).length ? { empty_records: emptyCounts } : {}),
        duplicates,
        quality_score: share(total - stale), quality_score_basis: `Share of records updated in the last ${daysStale} days. Empty fields and duplicates are listed, not scored.`,
        ...(notes.length ? { notes } : {}),
      };
    }

    default:
      return null;
  }
}
