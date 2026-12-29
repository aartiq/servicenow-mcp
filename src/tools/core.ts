/**
 * Core platform tools: the original 15 tools migrated from tools/index.ts.
 * These are always available (Tier 0).
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { validateQuery } from '../servicenow/client.js';
import type {
  QueryRecordsParams,
  GetRecordParams,
  SearchCmdbCiParams,
  GetCmdbCiParams,
  ListRelationshipsParams,
  ListDiscoverySchedulesParams,
  ListMidServersParams,
  ListActiveEventsParams,
  ServiceMappingSummaryParams,
} from '../servicenow/types.js';
import { ServiceNowError } from '../utils/errors.js';
import { qv } from '../utils/query.js';
import { tableHierarchy } from './platform-insights.js';
import { requireWrite, isWriteEnabled, isCmdbWriteEnabled, isScriptingEnabled, isNowAssistEnabled, isAtfEnabled } from '../utils/permissions.js';
import { instanceManager } from '../servicenow/instances.js';
import { assertTableWrite } from '../utils/write-gate.js';
import { runWithToolCall } from '../utils/call-context.js';
import { getDelegatedAuth } from '../utils/request-context.js';
import { interpretSearch } from './nl-search.js';
import { contextFor } from './gate.js';
import { hasMore, more, queryAll, totalBehind } from '../utils/counts.js';

/** Compute a before→after diff for the fields being changed. */
function computeDiff(before: Record<string, any>, fields: Record<string, any>) {
  const diff: Record<string, { from: unknown; to: unknown }> = {};
  for (const [key, to] of Object.entries(fields)) {
    const from = before ? before[key] : undefined;
    const fromVal = from && typeof from === 'object' && 'value' in from ? (from as any).value : from;
    if (String(fromVal ?? '') !== String(to ?? '')) diff[key] = { from: fromVal, to };
  }
  return diff;
}

export function getCoreToolDefinitions() {
  return [
    {
      name: 'query_records',
      description: 'Read records from one ServiceNow table with an encoded query, chosen fields, sort order and a row limit (Table API). Returns the matching records and a count. This is the default way to read data when you know the table. Use get_record for one record by sys_id, aggregate_report or run_aggregate_query for counts and averages instead of listing rows, ai_search for free-text search across knowledge, catalog and incidents, and fluent_query when you prefer [field, operator, value] conditions to an encoded query string. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Table name (e.g., "incident", "change_request")' },
          query: { type: 'string', description: 'Encoded query string (e.g., "active=true^priority=1")' },
          fields: { type: 'string', description: 'Comma-separated fields to return' },
          limit: { type: 'number', description: 'Max records (default: 10, max: 1000)' },
          offset: { type: 'number', description: 'Rows to skip, for paging: pass the next_offset from the previous page. Sort with orderBy so pages are stable.' },
          orderBy: { type: 'string', description: 'Field to sort by. Prefix with "-" for descending' },
        },
        required: ['table'],
      },
    },
    {
      name: 'get_table_schema',
      description: 'List a table\'s fields from sys_dictionary, including those inherited from parent tables: name, label, type, length, mandatory flag, reference table and one sample value. If the dictionary cannot be read, the names come from one sample record and a note says so. Use get_mandatory_fields for what a form requires, and list_table_config for scripts and rules on the table. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Table name, e.g. incident' },
        },
        required: ['table'],
      },
    },
    {
      name: 'get_mandatory_fields',
      description:
        'List the fields that ServiceNow Data Policies make mandatory on a table (and when they apply). ' +
        'Call this before creating or updating a record so you can collect the required fields up front ' +
        'and avoid a "Data Policy Exception: the following fields are mandatory" error.',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Table name (e.g. "incident")' },
        },
        required: ['table'],
      },
    },
    {
      name: 'get_record',
      description: 'Retrieve complete details of a specific record by sys_id',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Table name' },
          sys_id: { type: 'string', description: '32-character system ID' },
          fields: { type: 'string', description: 'Optional comma-separated fields' },
        },
        required: ['table', 'sys_id'],
      },
    },
    {
      name: 'create_record',
      description: 'Create a new record in any ServiceNow table (requires WRITE_ENABLED=true). Tables that hold code or access rules (business rules, script includes, ACLs, scheduled script jobs and similar) also need SCRIPTING_ENABLED=true, and cmdb_* tables also need CMDB_WRITE_ENABLED=true. Pass dry_run=true to preview the resolved payload without writing.',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Table name (e.g., "incident", "sys_user_preference")' },
          fields: { type: 'object', description: 'Key-value pairs for the new record fields' },
          dry_run: { type: 'boolean', description: 'Preview only: return the resolved payload without creating the record' },
        },
        required: ['table', 'fields'],
      },
    },
    {
      name: 'update_record',
      description: 'Update an existing record in any ServiceNow table (requires WRITE_ENABLED=true). Tables that hold code or access rules (business rules, script includes, ACLs, scheduled script jobs and similar) also need SCRIPTING_ENABLED=true, and cmdb_* tables also need CMDB_WRITE_ENABLED=true. Pass dry_run=true to preview a before→after field diff without writing.',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Table name (e.g., "incident", "sys_user_preference")' },
          sys_id: { type: 'string', description: '32-character system ID of the record to update' },
          fields: { type: 'object', description: 'Key-value pairs of fields to update' },
          dry_run: { type: 'boolean', description: 'Preview only: return a before→after diff without updating the record' },
        },
        required: ['table', 'sys_id', 'fields'],
      },
    },
    {
      name: 'delete_record',
      description: 'Delete a record from any ServiceNow table (requires WRITE_ENABLED=true). Tables that hold code or access rules (business rules, script includes, ACLs, scheduled script jobs and similar) also need SCRIPTING_ENABLED=true, and cmdb_* tables also need CMDB_WRITE_ENABLED=true. Pass dry_run=true to preview the record that would be deleted without deleting it.',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Table name' },
          sys_id: { type: 'string', description: '32-character system ID of the record to delete' },
          dry_run: { type: 'boolean', description: 'Preview only: return the record that would be deleted without deleting it' },
        },
        required: ['table', 'sys_id'],
      },
    },
    {
      name: 'validate_query',
      description: 'Lint-check a ServiceNow encoded query BEFORE running it: validates javascript: expressions against the safe function allowlist, length limits, and common mistakes (e.g. using = instead of ^, raw spaces). It does not look up field names: query tools do that when the query runs, and refuse a field the table does not have. Returns { valid, issues, suggestions }.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'The encoded query to validate, e.g. "active=true^priority=1^ORDERBYDESCsys_created_on"' },
        },
        required: ['query'],
      },
    },
    {
      name: 'get_user',
      description: 'Look up user details by email or username',
      inputSchema: {
        type: 'object',
        properties: {
          user_identifier: { type: 'string', description: 'Email address or username' },
        },
        required: ['user_identifier'],
      },
    },
    {
      name: 'get_group',
      description: 'Find assignment group details by name or sys_id',
      inputSchema: {
        type: 'object',
        properties: {
          group_identifier: { type: 'string', description: 'Group name or sys_id' },
        },
        required: ['group_identifier'],
      },
    },
    {
      name: 'search_cmdb_ci',
      description: 'Search configuration items in the base CMDB table (cmdb_ci) with an encoded query, for example sys_class_name=cmdb_ci_server^operational_status=1. Returns up to 100 CIs and a count. Use get_cmdb_ci for one CI in detail, list_relationships for its relationships and cmdb_impact_analysis for what depends on it. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Encoded query (e.g., "sys_class_name=cmdb_ci_server")' },
          limit: { type: 'number', description: 'Max CIs (default: 10, max: 100)' },
        },
        required: [],
      },
    },
    {
      name: 'get_cmdb_ci',
      description: 'Get one configuration item by sys_id from the base table cmdb_ci. Fields that exist only on a class, such as OS on a server, are not returned: use get_record on the class table for those. To find a CI by name use search_cmdb_ci, and for its links list_relationships. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          ci_sys_id: { type: 'string', description: 'CI 32-character sys_id' },
          fields: { type: 'string', description: 'Comma-separated cmdb_ci fields, e.g. name,sys_class_name,operational_status (default all)' },
        },
        required: ['ci_sys_id'],
      },
    },
    {
      name: 'list_relationships',
      description: 'Show parent and child relationships for a CI',
      inputSchema: {
        type: 'object',
        properties: {
          ci_sys_id: { type: 'string', description: 'System ID of the CI' },
        },
        required: ['ci_sys_id'],
      },
    },
    {
      name: 'list_discovery_schedules',
      description: 'List discovery schedules and their run status',
      inputSchema: {
        type: 'object',
        properties: {
          active_only: { type: 'boolean', description: 'Only show active schedules' },
        },
        required: [],
      },
    },
    {
      name: 'list_mid_servers',
      description: 'List MID servers and verify they are healthy',
      inputSchema: {
        type: 'object',
        properties: {
          active_only: { type: 'boolean', description: 'Only show servers with status "Up"' },
        },
        required: [],
      },
    },
    {
      name: 'list_active_events',
      description: 'List Event Management events (em_event) with an optional encoded query, for example severity=1 for critical events. Returns the events and a count. Use list_event_log for the platform event log and get_record to read one event in full. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Filter events (e.g., "severity=1")' },
          limit: { type: 'number', description: 'Max events (default: 10)' },
        },
        required: [],
      },
    },
    {
      name: 'cmdb_health_dashboard',
      description: 'Measure how many servers (cmdb_ci_server) have an IP address, OS and serial number, and how many network adapters have an IP and MAC address. Every CI of both classes is counted. For CSDM maturity use get_csdm_health, for other tables check_table_completeness, and for duplicates cmdb_find_duplicates. Read-only.',
      inputSchema: { type: 'object', properties: {}, required: [] },
    },
    {
      name: 'service_mapping_summary',
      description: 'View service dependencies and related CIs for impact analysis',
      inputSchema: {
        type: 'object',
        properties: {
          service_sys_id: { type: 'string', description: 'System ID of the business service' },
        },
        required: ['service_sys_id'],
      },
    },
    {
      name: 'natural_language_search',
      description: 'Search records from a plain-language request such as "open p1 incidents about email", "changes for the payroll server in the last 7 days" or "knowledge articles on vpn". Keyword parsing, not a language model: it picks the table from the nouns (incidents, problems, changes, requests, requested items, catalog tasks, knowledge articles, catalog items, cases, users, groups, configuration items; incidents when none is named), applies common filters (open, closed, priority, unassigned, "assigned to me", today, this week, "last N days") and requires every remaining word to appear in the table\'s text fields. Returns the records, a count, and the interpreted table and encoded query so you can see what was searched. Use ai_search for semantic search and query_records for an exact encoded query. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'What to look for, in plain words, for example "open incidents about the email server" or "users named garcia". Put a phrase in quotes to match it whole.' },
          limit: { type: 'number', description: 'Max results (default: 10, max: 100)' },
        },
        required: ['query'],
      },
    },
    {
      name: 'natural_language_update',
      description: 'Update one record from a short instruction such as "set priority to 2 on INC0010001". It uses pattern matching, not a language model. Fields that do not exist are skipped and listed in ignored_fields. dry_run=true returns the parsed change without saving. Prefer update_record or update_incident when you already know the fields. (requires WRITE_ENABLED=true, also for a dry run)',
      inputSchema: {
        type: 'object',
        properties: {
          instruction: { type: 'string', description: 'The record (number or sys_id) and the changes, e.g. "set priority to 2 and state to 2 on INC0010001". Put values that contain "and" or commas in quotes' },
          table: { type: 'string', description: 'Table the record is in, e.g. incident' },
          dry_run: { type: 'boolean', description: 'Show the parsed update without applying it (default false)' },
        },
        required: ['instruction', 'table'],
      },
    },
    {
      name: 'list_instances',
      description: 'List all configured ServiceNow instances (multi-instance / multi-customer support)',
      inputSchema: { type: 'object', properties: {}, required: [] },
    },
    {
      name: 'switch_instance',
      description: 'Switch the active ServiceNow instance for this session',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Instance name as configured (e.g. "prod", "dev", "customer_a")' },
        },
        required: ['name'],
      },
    },
    {
      name: 'get_current_instance',
      description: 'Get the currently active ServiceNow instance name and URL',
      inputSchema: { type: 'object', properties: {}, required: [] },
    },
    {
      name: 'create_ci_relationship',
      description: 'Link two existing CIs by creating one cmdb_rel_ci record. The parent depends on the child. It does not check for an existing link, so call list_relationships first to avoid a duplicate. To undo it, delete the cmdb_rel_ci record with delete_record. (requires WRITE_ENABLED=true and CMDB_WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          parent: { type: 'string', description: 'Parent CI 32-character sys_id, the one that depends on the other' },
          child: { type: 'string', description: 'Child CI 32-character sys_id, the one it relies on' },
          type: { type: 'string', description: 'Relationship type, sent unchanged: the sys_id from cmdb_rel_type is safest, or its name, e.g. "Runs on::Runs"' },
        },
        required: ['parent', 'child', 'type'],
      },
    },
    {
      name: 'cmdb_impact_analysis',
      description: 'Show the impact of a CI (such as a server) failing or changing: what depends on it and what it relies on, as two trees with names, classes and counts, from cmdb_rel_ci. It reads up to 100 links per CI. For direct links only use list_relationships, for the services a CI supports cmdb_services_for_ci, and for configuration on a table list_table_config. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          ci_sys_id: { type: 'string', description: 'CI 32-character sys_id, from search_cmdb_ci' },
          depth: { type: 'number', description: 'Levels to follow (default 2). Higher values make many more calls' },
          direction: { type: 'string', enum: ['both', 'impacted', 'dependencies'], description: 'impacted = CIs that depend on this one, dependencies = CIs it depends on, both (default)' },
        },
        required: ['ci_sys_id'],
      },
    },
    {
      name: 'run_discovery_scan',
      description: 'Ask for a Discovery run of an existing schedule by creating its discovery_status record. Returns the record: check with get_record that its started count goes up, and if not use Discover now on the schedule in ServiceNow. The MID server is set on the schedule. Find the schedule with list_discovery_schedules. Requires WRITE_ENABLED=true.',
      inputSchema: {
        type: 'object',
        properties: {
          schedule_id: { type: 'string', description: 'Discovery schedule sys_id to run' },
          mid_server: { type: 'string', description: 'Not supported per run: the MID server is set on the schedule. Passing it stops the call before anything is written' },
        },
        required: ['schedule_id'],
      },
    },
  ];
}

/**
 * Parse "set priority to 2 and short description to "x" on INC0010001" style instructions.
 * Supports "field to value", "field = value" and "field: value", separated by commas, semicolons or "and".
 */
export function parseNaturalLanguageUpdate(instruction: string): { identifier?: string; fields: Record<string, string> } {
  let text = instruction.trim();
  const idMatch = text.match(/\b([0-9a-f]{32})\b/i) || text.match(/\b([A-Z]{2,8}\d{4,})\b/);
  const identifier = idMatch?.[1];
  if (identifier) {
    text = text.replace(new RegExp(`\\s*\\b(?:on|for|of|in|record)?\\s*${identifier}\\b[:,]?`, 'i'), ' ');
  }
  text = text.replace(/^\s*(?:please\s+)?(?:update|change|set|modify|edit)\b\s*/i, '').replace(/^\s*(?:set|so that)\b\s*/i, '');
  const fields: Record<string, string> = {};
  // Protect quoted values so separators inside them are kept.
  const quoted: string[] = [];
  text = text.replace(/"([^"]*)"|'([^']*)'/g, (_m, a, b) => { quoted.push(a ?? b); return `\u0000${quoted.length - 1}\u0000`; });
  for (const part of text.split(/\s*(?:,|;|\band\b|\bset\b)\s*/i)) {
    const m = part.match(/^\s*([A-Za-z_][\w .-]*?)\s*(?:=|:|\bto\b|\bas\b)\s*(.+?)\s*$/i);
    if (!m) continue;
    const value = m[2].replace(/\u0000(\d+)\u0000/g, (_x, i) => quoted[Number(i)]);
    fields[m[1].trim()] = value;
  }
  return { identifier, fields };
}

/** What the current instance allows, resolved from that instance's own flags and the environment ceiling. */
function instancePermissions(): Record<string, boolean> | undefined {
  try {
    const ctx = contextFor(instanceManager.getClient(), 'get_current_instance');
    return runWithToolCall(ctx, () => ({
      write: isWriteEnabled(),
      cmdb_write: isCmdbWriteEnabled(),
      scripting: isScriptingEnabled(),
      now_assist: isNowAssistEnabled(),
      atf: isAtfEnabled(),
    }));
  } catch {
    return undefined;
  }
}

// A connection can be bound to one instance chosen at sign-in, outside this process's instance list: a
// shared server hands each call a client signed in to that user's own instance. The instance tools then
// describe that connection, never the server's own list. Locally every client comes from the list
// (including one picked with the `instance` argument), so nothing changes there.
const ONE_INSTANCE_NOTE = 'This connection works with one ServiceNow instance, the one chosen when you signed in. To work with another instance, connect to it separately (its own connector URL) or sign in again and choose it.';

function connectionInstance(client: ServiceNowClient): { name: string; url: string; host: string } | null {
  const host = client?.instanceHost || '';
  if (!host.includes('.')) return null;
  const signedIn = !!getDelegatedAuth()?.bearerToken;
  const managed = instanceManager.listNames().some((n) => instanceManager.info(n)?.host === host);
  if (managed && !signedIn) return null;
  return { name: host.split('.')[0]!, url: client.instanceUrl, host };
}

export async function executeCoreToolCall(
  client: ServiceNowClient,
  name: string,
  args: Record<string, any>
): Promise<any> {
  switch (name) {
    case 'query_records': {
      const params = args as QueryRecordsParams;
      if (!params.table) throw new ServiceNowError('Table name is required', 'INVALID_REQUEST');
      // Default to display values so reference fields (caller, assignment group, CI, ...) come back
      // as readable names, not raw sys_ids. 'all' keeps the sys_id too so the agent can still act.
      // Callers can pass display_value: false (raw) or 'true' (names only) to override.
      if (params.displayValue === undefined) {
        params.displayValue = (args.display_value === undefined ? 'all' : args.display_value) as any;
      }
      let response;
      try {
        response = await client.queryRecords(params);
      } catch (err) {
        // ServiceNow answers a query on a field that doesn't exist with the same 403 it uses for a
        // field you can't read. Say which fields are unknown so the caller fixes the query instead
        // of reporting a permissions problem.
        throw await explainUnknownFields(client, params, err);
      }
      // A full page means there may be more. Say so, and say where the next page starts.
      const pageSize = Math.min(Number(params.limit) > 0 ? Number(params.limit) : 10, 1000);
      const offset = Number(params.offset) > 0 ? Number(params.offset) : 0;
      const morePages = hasMore(response, pageSize);
      return {
        count: response.count,
        has_more: morePages,
        records: response.records,
        ...(morePages ? { next_offset: offset + pageSize } : {}),
        summary: `Found ${response.count} record(s) in "${params.table}"` +
          (morePages ? `. More records match than this page of ${pageSize}: call again with offset ${offset + pageSize}, or use get_table_record_count for the total.` : ''),
      };
    }
    case 'get_table_schema':
      if (!args.table) throw new ServiceNowError('Table name is required', 'INVALID_REQUEST');
      return await client.getTableSchema(args.table);

    case 'get_mandatory_fields':
      if (!args.table) throw new ServiceNowError('Table name is required', 'INVALID_REQUEST');
      return await client.getMandatoryFields(args.table);

    case 'validate_query': {
      if (typeof args.query !== 'string') throw new ServiceNowError('query is required', 'INVALID_REQUEST');
      const issues: string[] = [];
      const suggestions: string[] = [];
      let valid = true;
      try {
        validateQuery(args.query);
      } catch (err) {
        valid = false;
        issues.push(err instanceof Error ? err.message : String(err));
      }
      // Heuristic lint for common encoded-query mistakes.
      if (/\s(AND|OR)\s/i.test(args.query)) {
        issues.push('Uses SQL-style AND/OR. ServiceNow encoded queries join conditions with "^" (AND) and "^OR" (OR).');
        suggestions.push('Replace " AND " with "^" and " OR " with "^OR".');
      }
      if (args.query.includes(' ') && !/LIKE|ORDERBY|javascript:/i.test(args.query)) {
        suggestions.push('Raw spaces are usually unintended in encoded queries (except inside values). Verify field/operator spacing.');
      }
      if (/ORDER BY/i.test(args.query)) {
        issues.push('Uses "ORDER BY". The encoded-query form is "^ORDERBYfield" / "^ORDERBYDESCfield".');
      }
      if (valid && issues.length === 0) suggestions.push('Query looks syntactically valid.');
      return { valid: valid && issues.length === 0, query: args.query, issues, suggestions };
    }

    case 'get_record': {
      const p = args as GetRecordParams;
      if (!p.table || !p.sys_id) throw new ServiceNowError('table and sys_id are required', 'INVALID_REQUEST');
      const dv = (args.display_value === undefined ? 'all' : args.display_value) as boolean | 'all';
      return await client.getRecord(p.table, p.sys_id, p.fields, dv);
    }
    case 'create_record': {
      requireWrite();
      if (!args.table || !args.fields) throw new ServiceNowError('table and fields are required', 'INVALID_REQUEST');
      // Tier by table (script tables, cmdb_*) and the guardrails. The client repeats this on the
      // wire; checking here as well means a dry run reports the same refusal a real run would.
      assertTableWrite(args.table, args.fields);
      if (args.dry_run) {
        return { action: 'dry_run', would: 'create', table: args.table, payload: args.fields, note: 'No record was created. Re-run without dry_run to apply.' };
      }
      // The audit entry is written by the gate in executeTool, with the instance actually targeted.
      const created = await client.createRecord(args.table, args.fields);
      const cSysId = typeof (created as any)?.sys_id === 'object' ? (created as any).sys_id?.value : (created as any)?.sys_id;
      const cUrl = cSysId && typeof (client as any).recordUrl === 'function' ? (client as any).recordUrl(args.table, cSysId) : undefined;
      return { action: 'created', table: args.table, ...created, url: cUrl };
    }

    case 'update_record': {
      requireWrite();
      if (!args.table || !args.sys_id || !args.fields) throw new ServiceNowError('table, sys_id, and fields are required', 'INVALID_REQUEST');
      assertTableWrite(args.table, args.fields);
      if (args.dry_run) {
        let before: Record<string, any> = {};
        try { before = await client.getRecord(args.table, args.sys_id, Object.keys(args.fields).join(',')); } catch { /* record may not be readable */ }
        return { action: 'dry_run', would: 'update', table: args.table, sys_id: args.sys_id, diff: computeDiff(before, args.fields), note: 'No record was updated. Re-run without dry_run to apply.' };
      }
      const updated = await client.updateRecord(args.table, args.sys_id, args.fields);
      return { action: 'updated', table: args.table, sys_id: args.sys_id, ...updated };
    }

    case 'delete_record': {
      requireWrite();
      if (!args.table || !args.sys_id) throw new ServiceNowError('table and sys_id are required', 'INVALID_REQUEST');
      assertTableWrite(args.table);
      if (args.dry_run) {
        let current: Record<string, any> | undefined;
        try { current = await client.getRecord(args.table, args.sys_id); } catch { /* not readable */ }
        return { action: 'dry_run', would: 'delete', table: args.table, sys_id: args.sys_id, current_record: current, note: 'No record was deleted. Re-run without dry_run to apply.' };
      }
      await client.deleteRecord(args.table, args.sys_id);
      return { action: 'deleted', table: args.table, sys_id: args.sys_id };
    }

    case 'get_user':
      if (!args.user_identifier) throw new ServiceNowError('user_identifier is required', 'INVALID_REQUEST');
      return await client.getUser(args.user_identifier);

    case 'get_group':
      if (!args.group_identifier) throw new ServiceNowError('group_identifier is required', 'INVALID_REQUEST');
      return await client.getGroup(args.group_identifier);

    case 'search_cmdb_ci':
      return await client.searchCmdbCi((args as SearchCmdbCiParams).query, (args as SearchCmdbCiParams).limit);

    case 'get_cmdb_ci': {
      const p = args as GetCmdbCiParams;
      if (!p.ci_sys_id) throw new ServiceNowError('ci_sys_id is required', 'INVALID_REQUEST');
      return await client.getCmdbCi(p.ci_sys_id, p.fields);
    }
    case 'list_relationships': {
      const p = args as ListRelationshipsParams;
      if (!p.ci_sys_id) throw new ServiceNowError('ci_sys_id is required', 'INVALID_REQUEST');
      return await client.listRelationships(p.ci_sys_id);
    }
    case 'list_discovery_schedules':
      return await client.listDiscoverySchedules((args as ListDiscoverySchedulesParams).active_only);

    case 'list_mid_servers':
      return await client.listMidServers((args as ListMidServersParams).active_only);

    case 'list_active_events':
      return await client.listActiveEvents((args as ListActiveEventsParams).query, (args as ListActiveEventsParams).limit);

    case 'cmdb_health_dashboard':
      return await client.cmdbHealthDashboard();

    case 'service_mapping_summary': {
      const p = args as ServiceMappingSummaryParams;
      if (!p.service_sys_id) throw new ServiceNowError('service_sys_id is required', 'INVALID_REQUEST');
      return await client.serviceMappingSummary(p.service_sys_id);
    }
    case 'natural_language_search': {
      // Keyword parsing into a table and an encoded query (see nl-search.ts). The interpretation is
      // returned with the records, so nothing about what was searched is hidden.
      const interpreted = interpretSearch(args.query);
      const limit = Math.min(Number(args.limit) > 0 ? Number(args.limit) : 10, 100);
      const found = await client.queryRecords({ table: interpreted.table, query: `${interpreted.query}^ORDERBYDESCsys_updated_on`, limit, displayValue: 'all' });
      const total = await totalBehind(client, interpreted.table, interpreted.query, found, limit);
      return {
        count: found.count, ...more(found),
        records: found.records,
        interpreted,
        total_matching: total,
        summary: `Found ${total} of ${interpreted.table_label} (${interpreted.table})` +
          `${interpreted.filters.length ? `, ${interpreted.filters.join(', ')}` : ''}` +
          `${interpreted.keywords.length ? `, matching ${interpreted.keywords.map((k) => `"${k}"`).join(' and ')}` : ''}.` +
          `${total !== found.count ? ` Showing the first ${found.count}: raise limit or narrow the request.` : ''}`,
        note: 'Keyword search: the table and filters were picked from the words in the request, and every keyword must appear in a text field. ' +
          'It is not semantic. Use ai_search for meaning-based search, or query_records with the query above to refine.',
      };
    }

    case 'natural_language_update': {
      requireWrite();
      if (!args.instruction || !args.table) throw new ServiceNowError('instruction and table are required', 'INVALID_REQUEST');
      const parsed = parseNaturalLanguageUpdate(String(args.instruction));
      if (!parsed.identifier) {
        throw new ServiceNowError('Could not find the record in the instruction. Include its number (e.g. INC0010001) or sys_id.', 'INVALID_REQUEST');
      }
      if (!Object.keys(parsed.fields).length) {
        throw new ServiceNowError('Could not find any field changes. Use phrases like "set priority to 2" or "state=6".', 'INVALID_REQUEST');
      }
      const lookup = /^[0-9a-f]{32}$/i.test(parsed.identifier) ? `sys_id=${qv(parsed.identifier)}` : `number=${qv(parsed.identifier)}`;
      const found = await client.queryRecords({ table: args.table, query: lookup, limit: 1 });
      if (!found.count) throw new ServiceNowError(`Record ${parsed.identifier} not found in ${args.table}`, 'NOT_FOUND');
      const target = found.records[0] as Record<string, any>;
      // Map phrases to real columns: exact name, or the label-ish form ("short description" -> short_description).
      const columns = new Set(Object.keys(target));
      const fields: Record<string, any> = {};
      const unknown: string[] = [];
      for (const [k, v] of Object.entries(parsed.fields)) {
        const col = k.toLowerCase().trim().replace(/[\s-]+/g, '_');
        if (columns.has(col)) fields[col] = v; else unknown.push(k);
      }
      if (!Object.keys(fields).length) {
        throw new ServiceNowError(`None of the fields (${unknown.join(', ')}) exist on ${args.table}.`, 'INVALID_REQUEST');
      }
      assertTableWrite(args.table, fields);
      const sysId = String(target.sys_id);
      if (args.dry_run) {
        return { action: 'dry_run', would: 'update', table: args.table, sys_id: sysId, applied: fields, ignored_fields: unknown };
      }
      const updated = await client.updateRecord(args.table, sysId, fields);
      return { action: 'updated', table: args.table, sys_id: sysId, applied: fields, ...(unknown.length ? { ignored_fields: unknown } : {}), record: updated };
    }

    case 'list_instances': {
      const bound = connectionInstance(client);
      if (bound) return { current: bound.name, instances: [{ ...bound, active: true }], total: 1, note: ONE_INSTANCE_NOTE };
      return {
        current: instanceManager.getCurrentName(),
        instances: instanceManager.listAll(),
        total: instanceManager.listNames().length,
      };
    }

    case 'switch_instance': {
      const bound = connectionInstance(client);
      if (bound) return { action: 'not_switched', current: bound.name, url: bound.url, requested: args.name || null, note: ONE_INSTANCE_NOTE };
      if (!args.name) throw new ServiceNowError('name is required', 'INVALID_REQUEST');
      instanceManager.switch(args.name);
      return {
        action: 'switched',
        active_instance: instanceManager.getCurrentName(),
        url: instanceManager.getCurrentUrl(),
        // Each instance has its own permission flags. Say what this one allows, so nobody assumes
        // the flags of the instance they just left.
        permissions: instancePermissions(),
      };
    }

    case 'get_current_instance': {
      const bound = connectionInstance(client);
      if (bound) return { name: bound.name, url: bound.url, other_instances: 0, note: ONE_INSTANCE_NOTE };
      // Only the current instance: other instance names (often other clients) stay out of the conversation
      // unless someone asks for them with list_instances.
      return {
        name: instanceManager.getCurrentName(),
        url: instanceManager.getCurrentUrl(),
        permissions: instancePermissions(),
        other_instances: Math.max(instanceManager.listNames().length - 1, 0),
        note: 'Use list_instances to see the other configured instances, and switch_instance to change.',
      };
    }

    case 'create_ci_relationship': {
      requireWrite();
      if (!args.parent || !args.child || !args.type)
        throw new ServiceNowError('parent, child, and type are required', 'INVALID_REQUEST');
      const result = await client.createRecord('cmdb_rel_ci', {
        parent: args.parent,
        child: args.child,
        type: args.type,
      });
      return { ...result, summary: `Created CI relationship: ${args.parent} -> ${args.child} (${args.type})` };
    }

    case 'cmdb_impact_analysis': {
      if (!args.ci_sys_id) throw new ServiceNowError('ci_sys_id is required', 'INVALID_REQUEST');
      const maxDepth = args.depth || 2;
      // In cmdb_rel_ci the parent depends on the child ("Depends on::Used by"). Walking to children gives
      // what this CI relies on; walking to parents gives what breaks when it fails. Default: both.
      if (args.direction !== undefined && !['impacted', 'dependencies', 'both'].includes(args.direction)) {
        throw new ServiceNowError(`direction must be impacted, dependencies or both, not "${args.direction}"`, 'INVALID_REQUEST');
      }
      const direction = args.direction || 'both';
      const ref = (v: any) => (v && typeof v === 'object' ? v.value : v) as string;
      const seen = new Set<string>([String(args.ci_sys_id)]);

      async function traverse(ciSysId: string, currentDepth: number, from: 'parent' | 'child', visited: Set<string>): Promise<any[]> {
        if (currentDepth > maxDepth) return [];
        const other = from === 'parent' ? 'child' : 'parent';
        const resp = await client.queryRecords({
          table: 'cmdb_rel_ci',
          query: `${from}=${qv(ciSysId, 'ci_sys_id')}`,
          fields: 'sys_id,child,type,parent,parent.name,parent.sys_class_name,child.name,child.sys_class_name,type.name',
          limit: 100,
        });
        const out: any[] = [];
        for (const rel of resp.records) {
          const nextId = ref((rel as any)[other]);
          if (!nextId || visited.has(nextId)) continue;
          visited.add(nextId); seen.add(nextId);
          const deeper = await traverse(nextId, currentDepth + 1, from, visited);
          // Names and classes travel with each hop, so the result reads without a second lookup.
          const r = rel as any;
          const ci = { sys_id: nextId, name: ref(r[`${other}.name`]) || null, class: ref(r[`${other}.sys_class_name`]) || null, relationship_type: ref(r['type.name']) || null };
          out.push(from === 'parent' ? { relationship: rel, ci, downstream: deeper } : { relationship: rel, ci, impacted: deeper });
        }
        return out;
      }

      const root = String(args.ci_sys_id);
      const downstream = direction === 'impacted' ? [] : await traverse(root, 1, 'parent', new Set([root]));
      const impacted = direction === 'dependencies' ? [] : await traverse(root, 1, 'child', new Set([root]));
      const count = (tree: any[], key: string): number => tree.reduce((n, t) => n + 1 + count(t[key] || [], key), 0);
      return {
        impact_analysis: [{ ci_sys_id: root, depth: maxDepth, direction, downstream, impacted }],
        impacted_count: count(impacted, 'impacted'),
        dependency_count: count(downstream, 'downstream'),
        total_impacted: seen.size - 1,
        summary: `${count(impacted, 'impacted')} CI(s) depend on this CI (affected if it fails); it depends on ${count(downstream, 'downstream')} CI(s).`,
      };
    }

    case 'run_discovery_scan': {
      requireWrite();
      if (!args.schedule_id) throw new ServiceNowError('schedule_id is required', 'INVALID_REQUEST');
      if (args.mid_server) throw new ServiceNowError('A Discovery run has no MID server of its own: ServiceNow takes it from the schedule. Set mid_server on the discovery_schedule record, or leave it out here. Nothing was started.', 'INVALID_REQUEST');
      const data: Record<string, any> = {
        dscheduler: args.schedule_id,
        state: 'Active',
      };
      const result = await client.createRecord('discovery_status', data);
      return { ...result, summary: `Created a Discovery status record for schedule ${args.schedule_id}. Check that its started count goes up: if it stays at 0, use Discover now on the schedule in ServiceNow.` };
    }

    default:
      return null; // not handled here
  }
}


/** Field names an encoded query filters or sorts on (dot-walks keep their first segment). */
export function queryFieldNames(query: string | undefined): string[] {
  if (!query) return [];
  const names = new Set<string>();
  for (const raw of query.split('^')) {
    const term = raw.trim().replace(/^(ORDERBYDESC|ORDERBY|GROUPBY)/, '').replace(/^(OR|NQ)(?=[a-z_])/, '');
    const m = /^([a-z_][a-z0-9_]*)/.exec(term); // field names are lower case, operators upper case
    if (m && m[1] !== 'javascript') names.add(m[1]);
  }
  return [...names];
}

/** Turn a "Field(s) present in the query do not have permission" 403 into an unknown-field error when that's what it is. */
export async function explainUnknownFields(client: ServiceNowClient, params: QueryRecordsParams, err: unknown): Promise<unknown> {
  const msg = err instanceof Error ? err.message : String(err);
  if (!/Field\(s\) present in the query do not have permission/i.test(msg)) return err;
  const wanted = [...new Set([...queryFieldNames(params.query), ...String(params.fields || '').split(',').map((f) => f.trim().split('.')[0].toLowerCase()).filter(Boolean)])];
  if (!wanted.length) return err;
  try {
    const tables = await tableHierarchy(client, params.table);
    const dict = await queryAll(client, {
      table: 'sys_dictionary', query: `nameIN${tables.join(',')}^elementISNOTEMPTY`, fields: 'element',
    }, 10_000);
    const known = new Set((dict.records as any[]).map((r) => String(r.element?.value ?? r.element ?? '').toLowerCase()));
    if (known.size === 0) return err;
    known.add('sys_id');
    const unknown = wanted.filter((f) => !known.has(f));
    if (!unknown.length) return err;
    const sample = ['number', 'short_description', 'description', 'state', 'assignment_group', 'assigned_to', 'cmdb_ci', 'priority', 'sys_created_on']
      .filter((f) => known.has(f));
    return new ServiceNowError(
      `${params.table} has no field named ${unknown.join(', ')}. This is a query mistake, not a permissions problem. ` +
      `Fix the query and try again${sample.length ? ` (fields on this table include ${sample.join(', ')})` : ''}, ` +
      `or call get_table_schema for the full list.`,
      'INVALID_REQUEST',
    );
  } catch {
    return err;
  }
}
