/**
 * System Properties tools: read and manage ServiceNow sys_properties records.
 *
 * Tier 0 (Read): list, get, search, bulk_get, categories
 * Tier 1 (Write): set, delete, bulk_set, import
 * Tier 0 (Audit): history (read-only)
 *
 * ServiceNow tables: sys_properties, sys_audit, and for categories sys_properties_category with the
 * link table sys_properties_category_m2m (a property has no category column of its own).
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { inList, qv } from '../utils/query.js';
import { requireWrite } from '../utils/permissions.js';
import { countIn, more, queryAll, queryIn, softIn, totalBehind, tryCount } from '../utils/counts.js';
import { named } from '../utils/columns.js';

const CATEGORY_LINKS = 'sys_properties_category_m2m';
const MAX_LINKS = 20_000;

/** The sys_ids of the properties in a category, given by its name or title. */
async function propertiesIn(client: ServiceNowClient, category: string): Promise<string[]> {
  const links = await queryAll(client, {
    table: CATEGORY_LINKS, query: `category.name=${qv(category)}^ORcategory.title=${qv(category)}`, fields: 'property',
  }, MAX_LINKS);
  return [...new Set(links.records.map((r) => String(r.property || '')).filter(Boolean))];
}

/** Adds the category names to property records. Null when a property has none, or when they cannot be read. */
async function withCategories(client: ServiceNowClient, records: any[]): Promise<{ records: any[]; note?: string }> {
  const ids = records.map((r) => String(r.sys_id || '')).filter(Boolean);
  if (!ids.length) return { records };
  const links = await softIn(client, { table: CATEGORY_LINKS, fields: 'property,category.name' }, 'property', ids, MAX_LINKS);
  const names = new Map<string, string[]>();
  for (const l of links.records) if (l['category.name']) names.set(String(l.property), [...(names.get(String(l.property)) ?? []), String(l['category.name'])]);
  return {
    records: records.map((r) => ({ ...r, category: names.get(String(r.sys_id))?.join(', ') ?? null })),
    ...(links.note ? { note: `Categories could not be read. ${links.note}` } : {}),
  };
}

/** Properties for a list or export: by category when one is given, together with the caller's own query. */
async function findProperties(client: ServiceNowClient, args: Record<string, any>, fields: string, limit: number): Promise<{ count: number; records: any[]; has_more?: boolean; query: string; ids?: string[] }> {
  const query = [args.type ? `type=${qv(args.type)}` : '', args.query || ''].filter(Boolean).join('^');
  if (!args.category) {
    const resp = await client.queryRecords({ table: 'sys_properties', query: query || undefined, limit, fields });
    return { count: resp.count, ...more(resp), records: resp.records, query };
  }
  const ids = await propertiesIn(client, args.category);
  if (!ids.length) return { count: 0, has_more: false, records: [], query, ids };
  const found = await queryIn(client, { table: 'sys_properties', query, fields }, 'sys_id', ids, limit);
  return { count: found.records.length, has_more: found.truncated, records: found.records, query, ids };
}

const noCategory = (found: { ids?: string[] }, category: string): { note?: string } =>
  (found.ids && !found.ids.length ? { note: `No property is linked to a category named "${category}". See list_property_categories for the names.` } : {});

export function getSysPropertiesToolDefinitions() {
  return [
    {
      name: 'get_system_property',
      description: 'Get a ServiceNow system property value and metadata by name',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Property name (e.g. "glide.smtp.host")' },
        },
        required: ['name'],
      },
    },
    {
      name: 'set_system_property',
      description: 'Set one system property (sys_properties), creating it if the exact name does not exist, so check spelling with get_system_property first. Returns the previous value, which you can set again to undo. For several at once use bulk_set_properties or import_properties, which has a dry run. (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Exact property name, e.g. glide.ui.session_timeout' },
          value: { type: 'string', description: 'New value, as text' },
          description: { type: 'string', description: 'Property description. Left as it is when omitted' },
          type: { type: 'string', description: 'Property type, e.g. string, integer, boolean, choice, password2. Left as it is when omitted' },
        },
        required: ['name', 'value'],
      },
    },
    {
      name: 'list_system_properties',
      description: 'List system properties (sys_properties) filtered by category, type or an encoded query. Returns name, value, description, type and category. Use get_system_property to read one by name, search_system_properties to search by text, and find_property_usage to see where a property is used. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Encoded query to filter properties' },
          category: { type: 'string', description: 'Category name or title, from list_property_categories' },
          type: { type: 'string', description: 'Filter by type (e.g. "boolean", "string")' },
          limit: { type: 'number', description: 'Max records (default 50)' },
        },
        required: [],
      },
    },
    {
      name: 'delete_system_property',
      description: 'Delete a system property by name. **[Write]**',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Property name to delete' },
        },
        required: ['name'],
      },
    },
    {
      name: 'search_system_properties',
      description: 'Search system properties by name, value, or description',
      inputSchema: {
        type: 'object',
        properties: {
          search: { type: 'string', description: 'Search text matched against name, value, and description' },
          limit: { type: 'number', description: 'Max results (default 20)' },
        },
        required: ['search'],
      },
    },
    {
      name: 'bulk_get_properties',
      description: 'Retrieve multiple system property values in a single call',
      inputSchema: {
        type: 'object',
        properties: {
          names: { type: 'array', items: { type: 'string' }, description: 'Array of property names to retrieve' },
        },
        required: ['names'],
      },
    },
    {
      name: 'bulk_set_properties',
      description: 'Set several system properties in one call, creating any whose name does not exist. Returns the previous value of each updated one. There is no dry run, and a failure part way does not undo earlier changes: use import_properties with dry_run=true to preview first, or set_system_property for one. (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          properties: {
            type: 'array',
            description: 'Properties to set, e.g. [{"name": "x.limit", "value": "50"}]',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', description: 'Exact property name' },
                value: { type: 'string', description: 'New value, as text' },
                description: { type: 'string', description: 'Property description, optional' },
              },
              required: ['name', 'value'],
            },
          },
        },
        required: ['properties'],
      },
    },
    {
      name: 'export_properties',
      description: 'Export system properties matching a query to a JSON object (useful for environment snapshots)',
      inputSchema: {
        type: 'object',
        properties: {
          category: { type: 'string', description: 'Category name or title, from list_property_categories' },
          query: { type: 'string', description: 'Encoded query filter' },
        },
        required: [],
      },
    },
    {
      name: 'import_properties',
      description: 'Create or update system properties from a {name: value} object, for example one from export_properties. dry_run=true lists every create and update with the old value and changes nothing. Without it changes are saved one by one, and a failure does not undo earlier ones. Use set_system_property for one property. (requires WRITE_ENABLED=true, also for a dry run)',
      inputSchema: {
        type: 'object',
        properties: {
          properties: {
            type: 'object',
            description: 'Property names and values, e.g. {"glide.smtp.host": "smtp.example.com"}. Values are saved as text',
          },
          dry_run: { type: 'boolean', description: 'Show the changes without saving (default false)' },
        },
        required: ['properties'],
      },
    },
    {
      name: 'validate_property',
      description: 'Validate a property value against its declared type constraints without saving',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Property name' },
          value: { type: 'string', description: 'Value to validate' },
        },
        required: ['name', 'value'],
      },
    },
    {
      name: 'list_property_categories',
      description: 'List the system property categories (sys_properties_category) with how many properties each one holds, plus how many have no category. Use a name from here as the category filter of list_system_properties or export_properties. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {},
        required: [],
      },
    },
    {
      name: 'get_property_history',
      description: 'Get audit history of changes to a system property',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Property name' },
          limit: { type: 'number', description: 'Max audit records (default 20)' },
        },
        required: ['name'],
      },
    },
  ];
}

export async function executeSysPropertiesToolCall(
  client: ServiceNowClient,
  name: string,
  args: Record<string, any>
): Promise<any> {
  switch (name) {
    case 'get_system_property': {
      if (!args.name) throw new ServiceNowError('name is required', 'INVALID_REQUEST');
      const resp = await client.queryRecords({
        table: 'sys_properties',
        query: `name=${qv(args.name)}`,
        limit: 1,
        fields: 'sys_id,name,value,description,type,is_private,read_roles,write_roles,sys_updated_on,sys_updated_by',
      });
      if (resp.count === 0) return { found: false, name: args.name };
      const [property] = named(resp.records, { private: 'is_private' });
      const { records, note } = await withCategories(client, [property]);
      return { found: true, ...records[0], ...(note ? { note } : {}) };
    }

    case 'set_system_property': {
      if (!args.name || args.value === undefined) throw new ServiceNowError('name and value are required', 'INVALID_REQUEST');
      requireWrite();
      // Check if exists
      const existing = await client.queryRecords({ table: 'sys_properties', query: `name=${qv(args.name)}`, limit: 1, fields: 'sys_id,value' });
      if (existing.count > 0) {
        const sysId = String(existing.records[0].sys_id);
        const payload: Record<string, any> = { value: args.value };
        if (args.description) payload.description = args.description;
        if (args.type) payload.type = args.type;
        const result = await client.updateRecord('sys_properties', sysId, payload);
        return { action: 'updated', name: args.name, previous_value: existing.records[0].value, new_value: args.value, ...result };
      } else {
        const payload: Record<string, any> = { name: args.name, value: args.value };
        if (args.description) payload.description = args.description;
        if (args.type) payload.type = args.type;
        const result = await client.createRecord('sys_properties', payload);
        return { action: 'created', name: args.name, value: args.value, ...result };
      }
    }

    case 'list_system_properties': {
      const found = await findProperties(client, args, 'sys_id,name,value,description,type,sys_updated_on', args.limit || 50);
      const { records, note } = await withCategories(client, found.records);
      return { count: found.count, ...more(found), properties: records, ...(note ? { note } : {}), ...noCategory(found, args.category) };
    }

    case 'delete_system_property': {
      if (!args.name) throw new ServiceNowError('name is required', 'INVALID_REQUEST');
      requireWrite();
      const existing = await client.queryRecords({ table: 'sys_properties', query: `name=${qv(args.name)}`, limit: 1, fields: 'sys_id,value' });
      if (existing.count === 0) return { deleted: false, name: args.name, message: 'Property not found' };
      const sysId = String(existing.records[0].sys_id);
      await client.deleteRecord('sys_properties', sysId);
      return { deleted: true, name: args.name, previous_value: existing.records[0].value };
    }

    case 'search_system_properties': {
      if (!args.search) throw new ServiceNowError('search is required', 'INVALID_REQUEST');
      const q = `nameLIKE${qv(args.search)}^ORvalueLIKE${qv(args.search)}^ORdescriptionLIKE${qv(args.search)}`;
      const resp = await client.queryRecords({
        table: 'sys_properties',
        query: q,
        limit: args.limit || 20,
        fields: 'sys_id,name,value,description,type',
      });
      const { records, note } = await withCategories(client, resp.records);
      return { count: resp.count, ...more(resp), results: records, ...(note ? { note } : {}) };
    }

    case 'bulk_get_properties': {
      if (!args.names || !Array.isArray(args.names) || args.names.length === 0) {
        throw new ServiceNowError('names array is required', 'INVALID_REQUEST');
      }
      const resp = await client.queryRecords({
        table: 'sys_properties',
        query: inList('name', args.names),
        limit: args.names.length + 10,
        fields: 'name,value,type',
      });
      const result: Record<string, string> = {};
      for (const rec of resp.records) {
        result[String(rec.name)] = String(rec.value ?? '');
      }
      // Mark requested names that were not found
      const notFound = args.names.filter((n: string) => !(n in result));
      return { properties: result, not_found: notFound, found_count: resp.count };
    }

    case 'bulk_set_properties': {
      if (!args.properties || !Array.isArray(args.properties)) {
        throw new ServiceNowError('properties array is required', 'INVALID_REQUEST');
      }
      requireWrite();
      const results: any[] = [];
      for (const prop of args.properties) {
        const existing = await client.queryRecords({ table: 'sys_properties', query: `name=${qv(prop.name)}`, limit: 1, fields: 'sys_id,value' });
        if (existing.count > 0) {
          const sysId = String(existing.records[0].sys_id);
          await client.updateRecord('sys_properties', sysId, { value: prop.value, ...(prop.description ? { description: prop.description } : {}) });
          results.push({ name: prop.name, action: 'updated', previous_value: existing.records[0].value });
        } else {
          await client.createRecord('sys_properties', { name: prop.name, value: prop.value, ...(prop.description ? { description: prop.description } : {}) });
          results.push({ name: prop.name, action: 'created' });
        }
      }
      return { processed: results.length, results };
    }

    case 'export_properties': {
      const resp = await findProperties(client, { category: args.category, query: args.query }, 'name,value', 500);
      const exported: Record<string, string> = {};
      // Stored secrets have no value here. Exporting them as empty would blank them on an import.
      const secrets = resp.records.filter((rec) => rec.value === undefined).map((rec) => String(rec.name));
      for (const rec of resp.records) {
        if (rec.value !== undefined) exported[String(rec.name)] = String(rec.value ?? '');
      }
      const total = !resp.ids ? await totalBehind(client, 'sys_properties', resp.query, resp, 500)
        : resp.has_more ? await countIn(client, 'sys_properties', 'sys_id', resp.ids, resp.query) : resp.count;
      return {
        count: resp.count, ...more(resp), properties: exported,
        ...(secrets.length ? { secrets_left_out: secrets } : {}),
        ...(total !== resp.count ? { total_matching: total, note: `Only the first ${resp.count} matching properties were exported. Narrow with category or query to export the rest.` } : {}),
        ...noCategory(resp, args.category),
      };
    }

    case 'import_properties': {
      if (!args.properties || typeof args.properties !== 'object') {
        throw new ServiceNowError('properties object is required', 'INVALID_REQUEST');
      }
      if (!args.dry_run) requireWrite();
      const entries = Object.entries(args.properties);
      const changes: any[] = [];
      for (const [propName, propValue] of entries) {
        const existing = await client.queryRecords({ table: 'sys_properties', query: `name=${qv(propName)}`, limit: 1, fields: 'sys_id,value' });
        if (existing.count > 0) {
          if (!args.dry_run) {
            await client.updateRecord('sys_properties', String(existing.records[0].sys_id), { value: String(propValue) });
          }
          changes.push({ name: propName, action: 'update', previous_value: existing.records[0].value, new_value: propValue });
        } else {
          if (!args.dry_run) {
            await client.createRecord('sys_properties', { name: propName, value: String(propValue) });
          }
          changes.push({ name: propName, action: 'create', value: propValue });
        }
      }
      return { dry_run: !!args.dry_run, count: changes.length, changes };
    }

    case 'validate_property': {
      if (!args.name || args.value === undefined) throw new ServiceNowError('name and value are required', 'INVALID_REQUEST');
      const resp = await client.queryRecords({ table: 'sys_properties', query: `name=${qv(args.name)}`, limit: 1, fields: 'name,type,value' });
      if (resp.count === 0) return { name: args.name, exists: false, validation: 'Property does not exist (would be created as new)' };
      const prop = resp.records[0];
      const propType = String(prop.type || 'string');
      let valid = true;
      let message = 'Valid';
      if (propType === 'integer' && isNaN(Number(args.value))) { valid = false; message = `Expected integer, got "${args.value}"`; }
      if (propType === 'boolean' && !['true', 'false'].includes(String(args.value).toLowerCase())) { valid = false; message = `Expected boolean (true/false), got "${args.value}"`; }
      return { name: args.name, type: propType, current_value: prop.value, proposed_value: args.value, valid, message };
    }

    case 'list_property_categories': {
      const [links, total] = await Promise.all([
        queryAll(client, { table: CATEGORY_LINKS, fields: 'property,category.name,category.title' }, MAX_LINKS),
        tryCount(client, 'sys_properties'),
      ]);
      const groups = new Map<string, { title: string | null; properties: Set<string> }>();
      const linked = new Set<string>();
      for (const l of links.records) {
        const [category, property] = [String(l['category.name'] || ''), String(l.property || '')];
        if (!category || !property) continue;
        if (!groups.has(category)) groups.set(category, { title: l['category.title'] || null, properties: new Set() });
        groups.get(category)!.properties.add(property);
        linked.add(property);
      }
      return {
        total_categories: groups.size,
        categories: [...groups].map(([category, g]) => ({ category, title: g.title, count: g.properties.size })).sort((a, b) => b.count - a.count),
        uncategorised: total.count === null || links.truncated ? null : Math.max(0, total.count - linked.size),
        note: links.truncated
          ? `Only the first ${links.records.length} category links were read, so the counts are too low.`
          : `A property can be in several categories, and most are in none.${total.error ? ` ${total.error}` : ''}`,
      };
    }

    case 'get_property_history': {
      if (!args.name) throw new ServiceNowError('name is required', 'INVALID_REQUEST');
      // The audit row holds the record's sys_id as text, so it cannot be searched by property name.
      const property = await client.queryRecords({ table: 'sys_properties', query: `name=${qv(args.name)}`, limit: 1, fields: 'sys_id' });
      if (!property.records.length) return { name: args.name, count: 0, history: [], note: 'No property with this exact name exists, or you cannot read it. Search with search_system_properties.' };
      const resp = await client.queryRecords({
        table: 'sys_audit',
        query: `tablename=sys_properties^fieldname=value^documentkey=${qv(property.records[0].sys_id)}^ORDERBYDESCsys_created_on`,
        limit: args.limit || 20,
        fields: 'sys_created_on,sys_created_by,oldvalue,newvalue,reason',
      });
      return { name: args.name, count: resp.count, ...more(resp), history: resp.records };
    }

    default:
      return null;
  }
}
