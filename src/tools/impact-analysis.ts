/**
 * Impact analysis — static dependency search over ServiceNow metadata.
 *
 * Answers "what depends on this, and what could break if I change it?" BEFORE a delete,
 * rename or refactor, by tracing references across the platform's config tables (business
 * rules, client scripts, UI policies, ACLs, UI actions, script includes, scheduled jobs,
 * widgets) and update sets.
 *
 * All tools are read-only (they only query metadata tables), so no write tier is required.
 * Every sub-query is guarded individually — a missing plugin/table degrades that one lane
 * to an { error } note instead of failing the whole call.
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { qv } from '../utils/query.js';

/** A table/column identifier: letters, digits, underscore, dot (for dot-walk). No query operators. */
function assertIdentifier(value: string, label: string): string {
  if (!/^[a-z0-9_.]+$/i.test(value)) {
    throw new ServiceNowError(`Invalid ${label} "${value}": only letters, digits, "_" and "." are allowed.`, 'VALIDATION_ERROR');
  }
  return value;
}

/**
 * A free-text search term (artifact/property name). Reject the ServiceNow encoded-query
 * operator characters so a crafted value cannot inject `^OR`/`^NQ`/extra clauses and
 * broaden or re-scope the query beyond the named artifact.
 */
function assertSearchTerm(value: string, label: string): string {
  if (/[\^=,]/.test(value)) {
    throw new ServiceNowError(`Invalid ${label} "${value}": the characters ^ = , are not allowed.`, 'VALIDATION_ERROR');
  }
  return value;
}

const IMPACT_TOOL_NAMES = new Set([
  'list_table_config',
  'find_field_references',
  'find_script_references',
  'find_update_sets',
  'find_property_usage',
]);

// Script-bearing config tables searched for textual references to an artifact/field.
const SCRIPT_TABLES: { table: string; field: string; label: string }[] = [
  { table: 'sys_script', field: 'script', label: 'business_rules' },
  { table: 'sys_script_include', field: 'script', label: 'script_includes' },
  { table: 'sys_script_client', field: 'script', label: 'client_scripts' },
  { table: 'sys_ui_action', field: 'script', label: 'ui_actions' },
  { table: 'sysauto_script', field: 'script', label: 'scheduled_jobs' },
  { table: 'sys_script_fix', field: 'script', label: 'fix_scripts' },
  { table: 'sp_widget', field: 'script', label: 'widgets' },
];

async function safeQuery(
  client: ServiceNowClient,
  table: string,
  query: string,
  fields: string,
  limit = 50,
): Promise<{ count: number; records: any[] } | { error: string }> {
  try {
    const resp = await client.queryRecords({ table, query, fields, limit });
    return { count: resp.count, records: resp.records };
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'query failed' };
  }
}

export function getImpactAnalysisToolDefinitions() {
  return [
    {
      name: 'list_table_config',
      description: 'List every configuration artifact on a table — business rules, client scripts, UI policies, ACLs, UI actions, data policies, and dictionary fields — with per-type counts. Use it to see what depends on a table before changing or removing it. This is config/metadata impact, not CMDB CI impact. Each lane returns {count, records} or {error} if that table/plugin is unavailable.',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Table name, e.g. "incident"' },
          limit: { type: 'number', description: 'Max records per artifact type (default 50)' },
        },
        required: ['table'],
      },
    },
    {
      name: 'find_field_references',
      description: 'Find where a table field is used — its dictionary entry plus any scripts (business rules, script includes, client scripts, UI actions, widgets) that mention the field name. Use it before renaming or removing a field. Script matches are substring (LIKE) hits, so expect false positives (comments, similarly-named symbols) and misses for dynamically-built references; treat results as candidates to review, not a definitive list.',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Table name, e.g. "incident"' },
          field: { type: 'string', description: 'Field (column) name, e.g. "u_custom_field"' },
          limit: { type: 'number', description: 'Max matches per source (default 50)' },
        },
        required: ['table', 'field'],
      },
    },
    {
      name: 'find_script_references',
      description: 'Find what references a Script Include or named artifact — scans script-bearing config tables for textual use of the name. Use it before renaming or deleting a Script Include, Script Action, etc. Matches are substring (LIKE) hits, so treat them as candidates to review (false positives from comments/similar names; misses for dynamic references).',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Artifact name to search for, e.g. a Script Include class name' },
          limit: { type: 'number', description: 'Max matches per source (default 50)' },
        },
        required: ['name'],
      },
    },
    {
      name: 'find_update_sets',
      description: 'List the update sets that contain changes to an artifact (by name), so you know what is in-flight or already captured for promotion before you touch it.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Artifact name (or partial) to match against captured updates' },
          limit: { type: 'number', description: 'Max update records to scan (default 100)' },
        },
        required: ['name'],
      },
    },
    {
      name: 'find_property_usage',
      description: 'Find scripts that read a system property (sys_properties) by name, plus the property record itself. Use it before changing or removing a property. Matches are substring (LIKE) hits — candidates to review, not definitive.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'System property name, e.g. "glide.ui.incident_reassignment_action"' },
          limit: { type: 'number', description: 'Max matches per source (default 50)' },
        },
        required: ['name'],
      },
    },
  ];
}

export async function executeImpactAnalysisToolCall(
  client: ServiceNowClient,
  name: string,
  args: Record<string, any>,
): Promise<any> {
  if (!IMPACT_TOOL_NAMES.has(name)) return null;

  switch (name) {
    case 'list_table_config': {
      if (!args.table) throw new ServiceNowError('table is required', 'INVALID_REQUEST');
      const t = assertIdentifier(String(args.table), 'table');
      const limit = args.limit || 50;
      const [business_rules, client_scripts, ui_policies, acls, ui_actions, data_policies, dictionary_fields] = await Promise.all([
        safeQuery(client, 'sys_script', `collection=${qv(t)}`, 'sys_id,name,when,active', limit),
        safeQuery(client, 'sys_script_client', `table=${qv(t)}`, 'sys_id,name,type,active', limit),
        safeQuery(client, 'sys_ui_policy', `table=${qv(t)}`, 'sys_id,short_description,active', limit),
        safeQuery(client, 'sys_security_acl', `name=${qv(t)}^ORnameSTARTSWITH${qv(t)}.`, 'sys_id,name,operation,active', limit),
        safeQuery(client, 'sys_ui_action', `table=${qv(t)}`, 'sys_id,name,action_name,active', limit),
        safeQuery(client, 'sys_data_policy2', `table=${qv(t)}`, 'sys_id,short_description,active', limit),
        safeQuery(client, 'sys_dictionary', `name=${qv(t)}^elementISNOTEMPTY`, 'element,column_label,internal_type', limit),
      ]);
      const countOf = (r: any) => (r && typeof r.count === 'number' ? r.count : 0);
      return {
        table: t,
        summary: {
          business_rules: countOf(business_rules),
          client_scripts: countOf(client_scripts),
          ui_policies: countOf(ui_policies),
          acls: countOf(acls),
          ui_actions: countOf(ui_actions),
          data_policies: countOf(data_policies),
          dictionary_fields: countOf(dictionary_fields),
        },
        business_rules, client_scripts, ui_policies, acls, ui_actions, data_policies, dictionary_fields,
      };
    }

    case 'find_field_references': {
      if (!args.table || !args.field) throw new ServiceNowError('table and field are required', 'INVALID_REQUEST');
      const t = assertIdentifier(String(args.table), 'table');
      const f = assertIdentifier(String(args.field), 'field');
      const limit = args.limit || 50;
      const dictionary = await safeQuery(client, 'sys_dictionary', `name=${qv(t)}^element=${qv(f)}`, 'sys_id,element,column_label,internal_type,reference', 5);
      const references: Record<string, any> = {};
      await Promise.all(SCRIPT_TABLES.map(async (s) => {
        references[s.label] = await safeQuery(client, s.table, `${s.field}LIKE${f}`, 'sys_id,name', limit);
      }));
      const totalRefs = Object.values(references).reduce((a, r: any) => a + (r && typeof r.count === 'number' ? r.count : 0), 0);
      return { table: t, field: f, total_references: totalRefs, dictionary, references };
    }

    case 'find_script_references': {
      if (!args.name) throw new ServiceNowError('name is required', 'INVALID_REQUEST');
      const n = assertSearchTerm(String(args.name), 'name');
      const limit = args.limit || 50;
      const references: Record<string, any> = {};
      await Promise.all(SCRIPT_TABLES.map(async (s) => {
        references[s.label] = await safeQuery(client, s.table, `${s.field}LIKE${n}`, 'sys_id,name', limit);
      }));
      const total = Object.values(references).reduce((a, r: any) => a + (r && typeof r.count === 'number' ? r.count : 0), 0);
      return { name: n, total_references: total, references };
    }

    case 'find_update_sets': {
      if (!args.name) throw new ServiceNowError('name is required', 'INVALID_REQUEST');
      const n = assertSearchTerm(String(args.name), 'name');
      const limit = args.limit || 100;
      const updates = await safeQuery(
        client,
        'sys_update_xml',
        `target_nameLIKE${qv(n)}^ORnameLIKE${qv(n)}`,
        'sys_id,name,target_name,type,action,update_set',
        limit,
      );
      const sets = new Map<string, { update_set: string; changes: number }>();
      if ('records' in updates) {
        for (const r of updates.records as any[]) {
          const us = r.update_set;
          const key = (us && typeof us === 'object' ? us.display_value || us.value : us) || 'unknown';
          const cur = sets.get(key) || { update_set: key, changes: 0 };
          cur.changes += 1;
          sets.set(key, cur);
        }
      }
      return { name: n, update_sets: Array.from(sets.values()), changes: updates };
    }

    case 'find_property_usage': {
      if (!args.name) throw new ServiceNowError('name is required', 'INVALID_REQUEST');
      const n = assertSearchTerm(String(args.name), 'name');
      const limit = args.limit || 50;
      const property = await safeQuery(client, 'sys_properties', `name=${qv(n)}`, 'sys_id,name,value,description', 3);
      const usage: Record<string, any> = {};
      await Promise.all(SCRIPT_TABLES.map(async (s) => {
        usage[s.label] = await safeQuery(client, s.table, `${s.field}LIKE${n}`, 'sys_id,name', limit);
      }));
      const totalUsage = Object.values(usage).reduce((a, r: any) => a + (r && typeof r.count === 'number' ? r.count : 0), 0);
      return { name: n, total_usage: totalUsage, property, usage };
    }

    default:
      return null;
  }
}
