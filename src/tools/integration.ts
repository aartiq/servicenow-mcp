/**
 * Integration tools: REST Messages, Transform Maps, Import Sets, and Event Registry.
 * Read tools: Tier 0. Write tools: Tier 1 (WRITE_ENABLED=true).
 * Inspired by snow-flow's "Automation/Integration" category.
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { storedChoice } from '../utils/choices.js';
import { qv } from '../utils/query.js';
import { requireWrite, requireScripting } from '../utils/permissions.js';
import { softIn } from '../utils/counts.js';
import { named } from '../utils/columns.js';

export function getIntegrationToolDefinitions() {
  return [
    // ── Outbound REST Messages ───────────────────────────────────────────────
    {
      name: 'list_rest_messages',
      description: 'List outbound REST Message configurations (integrations with external APIs)',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search by name or description' },
          limit: { type: 'number', description: 'Max records to return (default 25)' },
        },
        required: [],
      },
    },
    {
      name: 'get_rest_message',
      description: 'Get full configuration of an outbound REST Message including its endpoints',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id_or_name: { type: 'string', description: 'REST Message sys_id or name' },
        },
        required: ['sys_id_or_name'],
      },
    },
    {
      name: 'list_rest_message_functions',
      description: 'List HTTP methods (functions) defined within a REST Message',
      inputSchema: {
        type: 'object',
        properties: {
          rest_message_sys_id: { type: 'string', description: 'Parent REST Message sys_id' },
          limit: { type: 'number', description: 'Max records to return (default 25)' },
        },
        required: ['rest_message_sys_id'],
      },
    },
    {
      name: 'create_rest_message',
      description: 'Create a new outbound REST Message definition (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Unique REST Message name' },
          endpoint: { type: 'string', description: 'Base URL endpoint (e.g. "https://api.example.com/v1")' },
          description: { type: 'string', description: 'Purpose/description of this integration' },
          use_mutual_auth: { type: 'boolean', description: 'Whether to use mutual TLS authentication' },
          authentication_type: {
            type: 'string',
            description: 'Auth type: "no_authentication", "basic", "oauth2"',
          },
        },
        required: ['name', 'endpoint'],
      },
    },
    // ── Transform Maps ──────────────────────────────────────────────────────
    {
      name: 'list_transform_maps',
      description: 'List transform maps (sys_transform_map), which map staging table rows to a target table. For one map with its field mappings use get_transform_map, to run one run_transform_map, and for the data loads list_import_sets. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Text to find in the map name or target table' },
          target_table: { type: 'string', description: 'Exact target table, e.g. incident' },
          limit: { type: 'number', description: 'Max maps to return (default 25)' },
        },
        required: [],
      },
    },
    {
      name: 'get_transform_map',
      description: 'Get details of a Transform Map including its field mappings',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id_or_name: { type: 'string', description: 'Transform Map sys_id or name' },
        },
        required: ['sys_id_or_name'],
      },
    },
    {
      name: 'run_transform_map',
      description: 'Execute a Transform Map on an Import Set to load data (runs GlideImportSetTransformer server-side; requires WRITE_ENABLED and SCRIPTING_ENABLED)',
      inputSchema: {
        type: 'object',
        properties: {
          transform_map_sys_id: { type: 'string', description: 'sys_id of the Transform Map to run' },
          import_set_sys_id: { type: 'string', description: 'sys_id of the Import Set containing source data' },
        },
        required: ['transform_map_sys_id', 'import_set_sys_id'],
      },
    },
    {
      name: 'list_transform_field_maps',
      description: 'List field-level mappings within a Transform Map',
      inputSchema: {
        type: 'object',
        properties: {
          transform_map_sys_id: { type: 'string', description: 'Parent Transform Map sys_id' },
          limit: { type: 'number', description: 'Max records to return (default 50)' },
        },
        required: ['transform_map_sys_id'],
      },
    },
    // ── Import Sets ─────────────────────────────────────────────────────────
    {
      name: 'list_import_sets',
      description: 'List import sets (sys_import_set), the loads of staged data, with state, staging table and the row and error counts of the last transform run. For one load use get_import_set, for the field mapping list_transform_maps, and for where the data comes from list_data_sources. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          state: { type: 'string', description: 'State value as stored, e.g. loaded' },
          query: { type: 'string', description: 'Extra encoded query, e.g. table_name=u_import_users for one staging table' },
          limit: { type: 'number', description: 'Max import sets to return (default 25)' },
        },
        required: [],
      },
    },
    {
      name: 'get_import_set',
      description: 'Get details of a specific Import Set including row count and transform status',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'Import Set sys_id' },
        },
        required: ['sys_id'],
      },
    },
    {
      name: 'create_import_set_row',
      description: 'Insert a row into an Import Set staging table for later transformation (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          staging_table: {
            type: 'string',
            description: 'Staging table name (e.g. "u_import_incident"). Must already exist.',
          },
          data: { type: 'object', description: 'Key-value pairs for the staging table row' },
        },
        required: ['staging_table', 'data'],
      },
    },
    {
      name: 'list_data_sources',
      description: 'List Import Set data source definitions (file/JDBC/REST loaders)',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search by name' },
          type: { type: 'string', description: 'Filter by type: File, JDBC, LDAP, REST or OIDC' },
          limit: { type: 'number', description: 'Max records to return (default 25)' },
        },
        required: [],
      },
    },
    // ── Event Registry & Management ─────────────────────────────────────────
    {
      name: 'list_event_registry',
      description: 'List registered event definitions in the ServiceNow event registry',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search events by name or description' },
          limit: { type: 'number', description: 'Max records to return (default 50)' },
        },
        required: [],
      },
    },
    {
      name: 'get_event_registry_entry',
      description: 'Get details of a specific registered event definition',
      inputSchema: {
        type: 'object',
        properties: {
          name_or_sysid: { type: 'string', description: 'Event name (e.g. "incident.created") or sys_id' },
        },
        required: ['name_or_sysid'],
      },
    },
    {
      name: 'register_event',
      description: 'Register a new custom event in the event registry (requires SCRIPTING_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Unique event name (e.g. "my_app.record_created")' },
          description: { type: 'string', description: 'Description of when this event fires' },
          table: { type: 'string', description: 'Table that fires this event (e.g. "incident")' },
          fired_by: { type: 'string', description: 'Optional note on what fires the event (e.g. a business rule name)' },
          queue: { type: 'string', description: 'Optional custom event queue name' },
        },
        required: ['name', 'table'],
      },
    },
    {
      name: 'fire_event',
      description: 'Fire a custom ServiceNow event for a specific record (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          event_name: { type: 'string', description: 'Event name to fire (must be registered)' },
          table: { type: 'string', description: 'Table name of the target record' },
          record_sys_id: { type: 'string', description: 'sys_id of the record to fire the event on' },
          parm1: { type: 'string', description: 'Optional first parameter passed to event handlers' },
          parm2: { type: 'string', description: 'Optional second parameter passed to event handlers' },
        },
        required: ['event_name', 'table', 'record_sys_id'],
      },
    },
    {
      name: 'list_event_log',
      description: 'List recent event log entries (fired events and their processing status)',
      inputSchema: {
        type: 'object',
        properties: {
          event_name: { type: 'string', description: 'Filter by event name' },
          state: {
            type: 'string',
            description: 'Filter by state: ready, processed, error or transferred',
          },
          limit: { type: 'number', description: 'Max records to return (default 50)' },
        },
        required: [],
      },
    },
    // ── OAuth & Credentials ─────────────────────────────────────────────────
    {
      name: 'list_oauth_applications',
      description: 'List OAuth application registry entries (client applications that can authenticate)',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search by name or client ID' },
          limit: { type: 'number', description: 'Max records to return (default 25)' },
        },
        required: [],
      },
    },
    {
      name: 'list_credential_aliases',
      description: 'List connection and credential aliases (sys_alias) used by integrations, with name, type and description. Secrets are never returned. For OAuth clients use list_oauth_applications, and for how integrations sign in get_integration_auth_posture. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Text to find in the alias name' },
          type: { type: 'string', description: 'Alias type value as stored, e.g. connection or credential' },
          limit: { type: 'number', description: 'Max aliases to return (default 25)' },
        },
        required: [],
      },
    },
  ];
}

export async function executeIntegrationToolCall(
  client: ServiceNowClient,
  name: string,
  args: Record<string, any>
): Promise<any> {
  switch (name) {
    // ── Outbound REST Messages ───────────────────────────────────────────────
    case 'list_rest_messages': {
      const parts: string[] = [];
      if (args.query) parts.push(`nameCONTAINS${qv(args.query)}^ORdescriptionCONTAINS${qv(args.query)}`);
      const resp = await client.queryRecords({
        table: 'sys_rest_message',
        query: parts.join('^') || undefined,
        limit: args.limit ?? 25,
        fields: 'sys_id,name,rest_endpoint,description,authentication_type,sys_updated_on',
      });
      return { ...resp, records: named(resp.records, { endpoint: 'rest_endpoint' }) };
    }
    case 'get_rest_message': {
      if (!args.sys_id_or_name) throw new ServiceNowError('sys_id_or_name is required', 'INVALID_REQUEST');
      if (/^[0-9a-f]{32}$/i.test(args.sys_id_or_name)) {
        return await client.getRecord('sys_rest_message', args.sys_id_or_name);
      }
      const resp = await client.queryRecords({
        table: 'sys_rest_message',
        query: `name=${qv(args.sys_id_or_name)}`,
        limit: 1,
      });
      if (resp.count === 0) throw new ServiceNowError(`REST Message not found: ${args.sys_id_or_name}`, 'NOT_FOUND');
      return resp.records[0];
    }
    case 'list_rest_message_functions': {
      if (!args.rest_message_sys_id) throw new ServiceNowError('rest_message_sys_id is required', 'INVALID_REQUEST');
      const resp = await client.queryRecords({
        table: 'sys_rest_message_fn',
        query: `rest_message=${qv(args.rest_message_sys_id)}`,
        limit: args.limit ?? 25,
        fields: 'sys_id,function_name,http_method,rest_endpoint,rest_message,sys_updated_on',
      });
      return { ...resp, records: named(resp.records, { name: 'function_name', relative_path: 'rest_endpoint' }) };
    }
    case 'create_rest_message': {
      requireWrite();
      if (!args.name || !args.endpoint) throw new ServiceNowError('name and endpoint are required', 'INVALID_REQUEST');
      const data: Record<string, any> = {
        name: args.name,
        rest_endpoint: args.endpoint,
        description: args.description || '',
        authentication_type: args.authentication_type || 'no_authentication',
      };
      if (args.use_mutual_auth !== undefined) data.use_mutual_auth = args.use_mutual_auth;
      const result = await client.createRecord('sys_rest_message', data);
      return { ...result, summary: `Created REST Message "${args.name}"` };
    }
    // ── Transform Maps ──────────────────────────────────────────────────────
    case 'list_transform_maps': {
      const parts: string[] = [];
      if (args.target_table) parts.push(`target_table=${qv(args.target_table)}`);
      if (args.query) parts.push(`nameCONTAINS${qv(args.query)}^ORtarget_tableCONTAINS${qv(args.query)}`);
      return await client.queryRecords({
        table: 'sys_transform_map',
        query: parts.join('^') || undefined,
        limit: args.limit ?? 25,
        fields: 'sys_id,name,target_table,source_table,active,sys_updated_on',
      });
    }
    case 'get_transform_map': {
      if (!args.sys_id_or_name) throw new ServiceNowError('sys_id_or_name is required', 'INVALID_REQUEST');
      if (/^[0-9a-f]{32}$/i.test(args.sys_id_or_name)) {
        return await client.getRecord('sys_transform_map', args.sys_id_or_name);
      }
      const resp = await client.queryRecords({
        table: 'sys_transform_map',
        query: `name=${qv(args.sys_id_or_name)}`,
        limit: 1,
      });
      if (resp.count === 0) throw new ServiceNowError(`Transform Map not found: ${args.sys_id_or_name}`, 'NOT_FOUND');
      return resp.records[0];
    }
    case 'list_transform_field_maps': {
      if (!args.transform_map_sys_id) throw new ServiceNowError('transform_map_sys_id is required', 'INVALID_REQUEST');
      return await client.queryRecords({
        table: 'sys_transform_entry',
        query: `map=${qv(args.transform_map_sys_id)}`,
        limit: args.limit ?? 50,
        fields: 'sys_id,map,source_field,target_field,coalesce,use_source_script,sys_updated_on',
      });
    }
    // ── Import Sets ─────────────────────────────────────────────────────────
    case 'list_import_sets': {
      const parts: string[] = [];
      if (args.state) parts.push(`state=${qv(args.state)}`);
      if (args.query) parts.push(args.query);
      const resp = await client.queryRecords({
        table: 'sys_import_set',
        query: parts.join('^') || undefined,
        limit: args.limit ?? 25,
        fields: 'sys_id,number,short_description,state,table_name,sys_created_on',
      });
      // The counts are kept per transform run. A set that was never transformed has none.
      const ids = resp.records.map((r: any) => String(r.sys_id));
      const runs = ids.length ? await softIn(client, { table: 'sys_import_set_run', fields: 'set,total,errors,sys_created_on' }, 'set', ids, 2000) : { records: [] as any[], note: undefined };
      const latest = new Map<string, any>();
      for (const run of runs.records) if (!latest.has(String(run.set)) || String(run.sys_created_on) > String(latest.get(String(run.set)).sys_created_on)) latest.set(String(run.set), run);
      return {
        ...resp,
        records: resp.records.map((r: any) => ({ ...r, label: r.short_description || r.number || null, import_count: latest.get(String(r.sys_id))?.total ?? null, error_count: latest.get(String(r.sys_id))?.errors ?? null })),
        ...(runs.note ? { note: `Row and error counts could not be read. ${runs.note}` } : {}),
      };
    }
    case 'get_import_set': {
      if (!args.sys_id) throw new ServiceNowError('sys_id is required', 'INVALID_REQUEST');
      return await client.getRecord('sys_import_set', args.sys_id);
    }
    case 'run_transform_map': {
      requireWrite();
      if (!args.transform_map_sys_id || !args.import_set_sys_id) {
        throw new ServiceNowError('transform_map_sys_id and import_set_sys_id are required', 'INVALID_REQUEST');
      }
      requireScripting();
      // Creating a sys_import_set_run record does not transform anything. The supported path is the
      // server-side GlideImportSetTransformer API, so this runs as a one-time server script.
      const setId = String(args.import_set_sys_id);
      const mapId = String(args.transform_map_sys_id);
      if (!/^[0-9a-f]{32}$/i.test(setId) || !/^[0-9a-f]{32}$/i.test(mapId)) {
        throw new ServiceNowError('transform_map_sys_id and import_set_sys_id must be sys_ids', 'INVALID_REQUEST');
      }
      const script =
        `var set = new GlideRecord('sys_import_set');\n` +
        `if (!set.get('${setId}')) return { error: 'Import set not found: ${setId}' };\n` +
        `var run = new GlideImportSetRun('${setId}');\n` +
        `var log = new GlideImportLog(run, 'NowAIKit transform');\n` +
        `var t = new GlideImportSetTransformer();\n` +
        `t.setLogger(log); t.setImportSetRun(run); t.setImportSetID('${setId}'); t.setMapID('${mapId}'); t.setSyncImport(true);\n` +
        `t.transformAllMaps(set);\n` +
        `var h = new GlideRecord('sys_import_set_run'); h.addQuery('set', '${setId}'); h.orderByDesc('sys_created_on'); h.setLimit(1); h.query();\n` +
        `var out = { state: '' + set.state };\n` +
        `if (h.next()) { out.run_sys_id = '' + h.sys_id; out.run_state = '' + h.state; out.total = '' + h.total; out.inserts = '' + h.inserts; out.updates = '' + h.updates; out.errors = '' + h.errors; out.ignored = '' + h.ignored; out.skipped = '' + h.skipped; }\n` +
        `return out;`;
      const exec = await client.executeScript(script);
      if (exec && exec.ok === false) throw new ServiceNowError(`Transform failed: ${exec.error}`, 'TRANSFORM_FAILED');
      const out = exec?.result ?? exec?.output ?? exec;
      if (out?.error) throw new ServiceNowError(out.error, 'NOT_FOUND');
      return {
        ...out,
        summary: `Ran Transform Map ${mapId} on Import Set ${setId}`,
      };
    }
    case 'create_import_set_row': {
      requireWrite();
      if (!args.staging_table || !args.data) {
        throw new ServiceNowError('staging_table and data are required', 'INVALID_REQUEST');
      }
      const result = await client.createRecord(args.staging_table, args.data);
      return { ...result, summary: `Inserted row into staging table "${args.staging_table}"` };
    }
    case 'list_data_sources': {
      const parts: string[] = [];
      if (args.type) parts.push(`type=${qv(await storedChoice(client, ['sys_data_source'], 'type', args.type))}`);
      if (args.query) parts.push(`nameCONTAINS${qv(args.query)}`);
      return await client.queryRecords({
        table: 'sys_data_source',
        query: parts.join('^') || undefined,
        limit: args.limit ?? 25,
        fields: 'sys_id,name,type,format,import_set_table_name,sys_updated_on',
      });
    }
    // ── Event Registry ──────────────────────────────────────────────────────
    case 'list_event_registry': {
      const parts: string[] = [];
      if (args.query) parts.push(`event_nameCONTAINS${qv(args.query)}^ORdescriptionCONTAINS${qv(args.query)}`);
      const resp = await client.queryRecords({
        table: 'sysevent_register',
        query: parts.join('^') || undefined,
        limit: args.limit ?? 50,
        fields: 'sys_id,event_name,table,description,sys_updated_on',
      });
      return { ...resp, records: named(resp.records, { name: 'event_name' }) };
    }
    case 'get_event_registry_entry': {
      if (!args.name_or_sysid) throw new ServiceNowError('name_or_sysid is required', 'INVALID_REQUEST');
      if (/^[0-9a-f]{32}$/i.test(args.name_or_sysid)) {
        return await client.getRecord('sysevent_register', args.name_or_sysid);
      }
      const resp = await client.queryRecords({
        table: 'sysevent_register',
        query: `name=${qv(args.name_or_sysid)}`,
        limit: 1,
      });
      if (resp.count === 0) {
        throw new ServiceNowError(`Event registry entry not found: ${args.name_or_sysid}`, 'NOT_FOUND');
      }
      return resp.records[0];
    }
    case 'register_event': {
      requireScripting();
      if (!args.name || !args.table) throw new ServiceNowError('name and table are required', 'INVALID_REQUEST');
      const data: Record<string, any> = {
        event_name: args.name,
        table: args.table,
        description: args.description || '',
      };
      if (args.fired_by) data.fired_by = args.fired_by;
      if (args.queue) data.queue = args.queue;
      const result = await client.createRecord('sysevent_register', data);
      return { ...result, summary: `Registered event "${args.name}" for table "${args.table}"` };
    }
    case 'fire_event': {
      requireWrite();
      if (!args.event_name || !args.table || !args.record_sys_id) {
        throw new ServiceNowError('event_name, table, and record_sys_id are required', 'INVALID_REQUEST');
      }
      // Fire via sys_event table insert
      const data: Record<string, any> = {
        name: args.event_name,
        table: args.table,
        instance: args.record_sys_id,
      };
      if (args.parm1) data.parm1 = args.parm1;
      if (args.parm2) data.parm2 = args.parm2;
      const result = await client.createRecord('sysevent', data);
      return {
        ...result,
        summary: `Fired event "${args.event_name}" on ${args.table}:${args.record_sys_id}`,
      };
    }
    case 'list_event_log': {
      const parts: string[] = [];
      if (args.event_name) parts.push(`nameCONTAINS${qv(args.event_name)}`);
      if (args.state) parts.push(`state=${qv(args.state)}`);
      return await client.queryRecords({
        table: 'sysevent',
        query: parts.join('^') || undefined,
        limit: args.limit ?? 50,
        orderBy: '-sys_created_on',
        fields: 'sys_id,name,table,instance,state,parm1,parm2,sys_created_on',
      });
    }
    // ── OAuth ────────────────────────────────────────────────────────────────
    case 'list_oauth_applications': {
      const parts: string[] = [];
      if (args.query) parts.push(`nameCONTAINS${qv(args.query)}^ORclient_idCONTAINS${qv(args.query)}`);
      return await client.queryRecords({
        table: 'oauth_entity',
        query: parts.join('^') || undefined,
        limit: args.limit ?? 25,
        fields: 'sys_id,name,client_id,type,active,sys_updated_on',
      });
    }
    case 'list_credential_aliases': {
      const parts: string[] = [];
      if (args.type) parts.push(`type=${qv(args.type)}`);
      if (args.query) parts.push(`nameCONTAINS${qv(args.query)}`);
      return await client.queryRecords({
        table: 'sys_alias',
        query: parts.join('^') || undefined,
        limit: args.limit ?? 25,
        fields: 'sys_id,name,type,description,sys_updated_on',
      });
    }
    default:
      return null;
  }
}
