/**
 * Update Set management tools: full lifecycle for ServiceNow Update Sets.
 *
 * Goes beyond the basic changeset tools in script.ts to provide:
 * - Create / switch / preview / complete / export
 * - Auto-creation guard (ensure active update set exists)
 * - Batch artifact registration
 *
 * Tier 0 (Read):  get_current_update_set, list_update_sets, preview_update_set
 * Tier 3 (Script): create_update_set, switch_update_set, complete_update_set,
 *                   export_update_set (moving a set between instances: promote.ts)
 *
 * ServiceNow tables: sys_update_set, sys_update_xml
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { qv } from '../utils/query.js';
import { requireScripting } from '../utils/permissions.js';
import { bindUpdateSet, isDefaultUpdateSet, releaseUpdateSet, updateSetGuardOn } from '../utils/update-set-guard.js';
import { more, totalBehind } from '../utils/counts.js';

// The caller's current update set is a per-USER preference (sys_user_preference name=sys_update_set),
// NOT the per-scope `is_default` flag. Writing is_default flips a shared, instance-wide default for an
// application scope and does not switch the caller's session. These helpers read/write that preference
// so every tool switches the caller the same way the ServiceNow UI's "make this my current" link does.
// gs.getUserID() resolves the caller across every auth mode (basic, OAuth, per-user token, impersonation).

/** The sys_id of the caller's current update set (from their user preference), or undefined. */
async function readCurrentUpdateSetId(client: ServiceNowClient): Promise<string | undefined> {
  const pref = await client.queryRecords({
    table: 'sys_user_preference',
    query: 'name=sys_update_set^user=javascript:gs.getUserID()',
    fields: 'sys_id,value',
    limit: 1,
  });
  const v = pref.records?.[0]?.value;
  return v ? String(v) : undefined;
}

/** Point the caller's session at an update set, and remember it for the update set guard. */
async function setCurrentUpdateSet(client: ServiceNowClient, updateSetId: string): Promise<Record<string, any>> {
  const result = await writeCurrentUpdateSet(client, updateSetId);
  await bindUpdateSet(client, updateSetId);
  return result;
}

/** Write the caller's sys_user_preference (upsert). */
async function writeCurrentUpdateSet(client: ServiceNowClient, updateSetId: string): Promise<Record<string, any>> {
  const existing = await client.queryRecords({
    table: 'sys_user_preference',
    query: 'name=sys_update_set^user=javascript:gs.getUserID()',
    fields: 'sys_id',
    limit: 1,
  });
  const prefId = existing.records?.[0]?.sys_id as string | undefined;
  if (prefId) {
    const result = await client.updateRecord('sys_user_preference', prefId, { value: updateSetId });
    return { preference: prefId, ...result };
  }
  const me = await client.queryRecords({ table: 'sys_user', query: 'sys_id=javascript:gs.getUserID()', fields: 'sys_id', limit: 1 });
  const userId = me.records?.[0]?.sys_id as string | undefined;
  if (!userId) throw new ServiceNowError('Could not resolve the current user to set the update set', 'NOT_FOUND');
  const result = await client.createRecord('sys_user_preference', { name: 'sys_update_set', user: userId, value: updateSetId, type: 'string' });
  return { ...result };
}

export function getUpdateSetToolDefinitions() {
  return [
    {
      name: 'get_current_update_set',
      description: 'Show the update set your changes are being captured in right now, read from your current update set user preference. If no preference is set, it returns up to 5 in-progress update sets to choose from. Use switch_update_set or ensure_active_update_set to change it, list_update_sets to browse update sets, and get_changeset to look up a specific one. Read-only.',
      inputSchema: { type: 'object', properties: {}, required: [] },
    },
    {
      name: 'list_update_sets',
      description: 'List update sets (sys_update_set) filtered by state (in progress, complete, ignore) and an optional encoded query. Returns sys_id, name, state, description, release date and last update for each. Use get_current_update_set to see which update set your changes are captured in now, preview_update_set to see what one contains, and get_changeset to look one up by name. list_changesets returns the same records with fewer filters. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          state: { type: 'string', description: 'State filter: "in progress", "complete", "ignore"' },
          query: { type: 'string', description: 'Additional encoded query filter' },
          limit: { type: 'number', description: 'Max records (default 25)' },
        },
        required: [],
      },
    },
    {
      name: 'create_update_set',
      description: 'Create an update set (sys_update_set, in progress) and, unless switch_to is false, make it your current one so later configuration changes are captured in it. Use ensure_active_update_set to reuse one that is already active, switch_update_set to change to another, and complete_update_set when done. (requires WRITE_ENABLED=true and SCRIPTING_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Update set name' },
          description: { type: 'string', description: 'What the changes are for' },
          release: { type: 'string', description: 'Target release. An update set has no release field, so it is added to the description' },
          scope: { type: 'string', description: 'Application the set belongs to: a scope name such as x_acme_app, or a sys_id (default: your current application)' },
          switch_to: { type: 'boolean', description: 'Make it your current update set (default true)' },
        },
        required: ['name'],
      },
    },
    {
      name: 'switch_update_set',
      description: 'Switch the active Update Set context to a specified Update Set. **[Scripting]**',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'sys_id of the target Update Set' },
        },
        required: ['sys_id'],
      },
    },
    {
      name: 'complete_update_set',
      description: 'Mark an Update Set as complete (ready for migration). **[Scripting]**',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'Update Set sys_id' },
        },
        required: ['sys_id'],
      },
    },
    {
      name: 'preview_update_set',
      description: 'List the changes inside an update set (sys_update_xml): each customer update\'s name, type, action and payload, plus the update set record and the change count. Use it to review an update set before completing or moving it. Use get_changeset for the update set record alone and export_update_set for the XML file. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'sys_id of the update set (see list_update_sets)' },
          limit: { type: 'number', description: 'Max customer updates to list (default 100)' },
        },
        required: ['sys_id'],
      },
    },
    {
      name: 'export_update_set',
      description: 'List what an Update Set contains (name, type and action of each change) before you export or move it. The XML file itself is downloaded from the update set form in ServiceNow. **[Scripting]**',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'Update Set sys_id' },
        },
        required: ['sys_id'],
      },
    },
    {
      name: 'ensure_active_update_set',
      description: 'Ensure an active Update Set exists; create one automatically if none is in progress. **[Scripting]**',
      inputSchema: {
        type: 'object',
        properties: {
          default_name: { type: 'string', description: 'Name to use when auto-creating (default: "AI Session Update Set")' },
        },
        required: [],
      },
    },
  ];
}

export async function executeUpdateSetToolCall(
  client: ServiceNowClient,
  name: string,
  args: Record<string, any>
): Promise<any> {
  switch (name) {
    case 'get_current_update_set': {
      // The caller's actual current update set is their user preference, not "some in-progress set".
      const fields = 'sys_id,name,description,state,is_default,release_date,sys_updated_on,sys_updated_by';
      const curId = await readCurrentUpdateSetId(client);
      if (curId) {
        const current = await client.getRecord('sys_update_set', curId, fields);
        return { source: 'user_preference', current_update_set: current };
      }
      // No per-user preference set yet: fall back to listing in-progress sets so the caller can pick one.
      const resp = await client.queryRecords({ table: 'sys_update_set', query: 'state=in progress', limit: 5, fields });
      return { source: 'fallback_in_progress', current_update_set: null, active_update_sets: resp.records, note: 'No per-user current update set is set; showing in-progress sets to choose from.' };
    }

    case 'list_update_sets': {
      let query = '';
      if (args.state) query = `state=${qv(args.state)}`;
      if (args.query) query = query ? `${query}^${args.query}` : args.query;
      const resp = await client.queryRecords({
        table: 'sys_update_set',
        query: query || undefined,
        limit: args.limit || 25,
        fields: 'sys_id,name,state,description,application.name,release_date,sys_updated_on,sys_updated_by',
      });
      return { count: resp.count, ...more(resp), update_sets: resp.records };
    }

    case 'create_update_set': {
      if (!args.name) throw new ServiceNowError('name is required', 'INVALID_REQUEST');
      requireScripting();
      const payload: Record<string, any> = { name: args.name, state: 'in progress' };
      const about = [args.description, args.release ? `Release: ${args.release}` : ''].filter(Boolean).join('\n');
      if (about) payload.description = about;
      if (args.scope) payload.application = await client.resolveScopeSysId(String(args.scope));
      const result = await client.createRecord('sys_update_set', payload);
      const newId = String((result as any).sys_id || (result as any).result?.sys_id || '');
      if (newId && args.switch_to !== false) {
        await setCurrentUpdateSet(client, newId);
        return { action: 'created_and_switched', name: args.name, sys_id: newId, ...result };
      }
      return { action: 'created', name: args.name, sys_id: newId, ...result };
    }

    case 'switch_update_set': {
      if (!args.sys_id) throw new ServiceNowError('sys_id is required', 'INVALID_REQUEST');
      requireScripting();
      const result = await setCurrentUpdateSet(client, String(args.sys_id));
      return { action: 'switched', sys_id: args.sys_id, ...result };
    }

    case 'complete_update_set': {
      if (!args.sys_id) throw new ServiceNowError('sys_id is required', 'INVALID_REQUEST');
      requireScripting();
      const result = await client.updateRecord('sys_update_set', args.sys_id, { state: 'complete' });
      await releaseUpdateSet(client, String(args.sys_id));
      return { action: 'completed', sys_id: args.sys_id, ...result };
    }

    case 'preview_update_set': {
      if (!args.sys_id) throw new ServiceNowError('sys_id is required', 'INVALID_REQUEST');
      // List all update XML records for this update set
      const resp = await client.queryRecords({
        table: 'sys_update_xml',
        query: `update_set=${qv(args.sys_id)}`,
        limit: args.limit || 100,
        fields: 'sys_id,name,type,action,payload,sys_updated_on',
      });
      const updateSet = await client.getRecord('sys_update_set', args.sys_id);
      const total = await totalBehind(client, 'sys_update_xml', `update_set=${qv(args.sys_id)}`, resp, args.limit || 100);
      return {
        update_set: updateSet,
        change_count: total,
        ...(total !== resp.count ? { changes_returned: resp.count } : {}),
        changes: resp.records.map((r: any) => ({
          sys_id: r.sys_id,
          name: r.name,
          type: r.type,
          action: r.action,
          updated: r.sys_updated_on,
        })),
      };
    }

    case 'export_update_set': {
      if (!args.sys_id) throw new ServiceNowError('sys_id is required', 'INVALID_REQUEST');
      requireScripting();
      const updateSet = await client.getRecord('sys_update_set', args.sys_id);
      const xmlRecords = await client.queryRecords({
        table: 'sys_update_xml',
        query: `update_set=${qv(args.sys_id)}`,
        limit: 500,
        fields: 'sys_id,name,type,action,payload',
      });
      const total = await totalBehind(client, 'sys_update_xml', `update_set=${qv(args.sys_id)}`, xmlRecords, 500);
      return {
        update_set_name: (updateSet as any).name,
        sys_id: args.sys_id,
        change_count: total,
        ...(total !== xmlRecords.count ? { changes_returned: xmlRecords.count, partial: true } : {}),
        note: 'Use the ServiceNow Update Set XML Export UI (/sys_update_set.do) to download the actual XML file for import into another instance.',
        changes_summary: xmlRecords.records.map((r: any) => ({ name: r.name, type: r.type, action: r.action })),
      };
    }

    case 'ensure_active_update_set': {
      requireScripting();
      // Prefer the caller's own current update set if it exists and is still in progress.
      const curId = await readCurrentUpdateSetId(client);
      if (curId) {
        const guard = updateSetGuardOn();
        const current = await client.getRecord('sys_update_set', curId, guard ? 'sys_id,name,state,is_default' : 'sys_id,name,state');
        // With the update set guard on, a Default set does not count: configuration writes would be refused.
        if (current && String((current as any).state).toLowerCase() === 'in progress' && !(guard && isDefaultUpdateSet(current as any))) {
          await bindUpdateSet(client, curId);
          return { action: 'existing_found', update_set: current };
        }
      }
      // Otherwise create a fresh set and point the caller at it via their preference (not is_default,
      // which would reassign the shared per-scope default without switching the caller's session).
      const defaultName = args.default_name || `AI Session Update Set ${new Date().toISOString().slice(0, 10)}`;
      const created = await client.createRecord('sys_update_set', { name: defaultName, state: 'in progress' });
      const newId = String((created as any).sys_id || (created as any).result?.sys_id || '');
      if (newId) await setCurrentUpdateSet(client, newId);
      return { action: 'auto_created', name: defaultName, sys_id: newId, update_set: created };
    }

    default:
      return null;
  }
}
