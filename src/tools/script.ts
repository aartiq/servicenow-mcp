/**
 * Scripting Management tools: latest release (ES2021/ES12 support).
 * All tools require SCRIPTING_ENABLED=true (Tier 3).
 * Note: ServiceNow supports Promises, async/await, optional chaining.
 * GlideEncrypter is deprecated in recent releases.
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { and, qv } from '../utils/query.js';
import { requireScripting } from '../utils/permissions.js';
import { releaseUpdateSet } from '../utils/update-set-guard.js';
import { aclPosture, aclRoleLinks, normaliseDecisionType, parseRoleList, resolveRoles, resolveSecurityAttribute, supportsDecisionType } from './acl-helpers.js';
import { more } from '../utils/counts.js';

export function getScriptToolDefinitions() {
  return [
    {
      name: 'list_business_rules',
      description: 'List business rules',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Filter by table name' },
          active: { type: 'boolean', description: 'Filter to active rules only' },
          limit: { type: 'number', description: 'Max results (default: 20)' },
        },
        required: [],
      },
    },
    {
      name: 'get_business_rule',
      description: 'Get full details and script body of a business rule',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'System ID of the business rule' },
        },
        required: ['sys_id'],
      },
    },
    {
      name: 'create_business_rule',
      description: 'Create a new business rule (requires SCRIPTING_ENABLED=true). ServiceNow supports ES2021 async/await in scripts.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Rule name' },
          table: { type: 'string', description: 'Table this rule applies to' },
          when: { type: 'string', description: '"before" | "after" | "async" | "display"' },
          script: { type: 'string', description: 'Server-side JavaScript. ServiceNow supports ES2021 (async/await, ?., ??).' },
          condition: { type: 'string', description: 'Optional condition script' },
          active: { type: 'boolean', description: 'Whether to activate the rule (default: true)' },
          order: { type: 'number', description: 'Execution order (default: 100)' },
        },
        required: ['name', 'table', 'when', 'script'],
      },
    },
    {
      name: 'update_business_rule',
      description: 'Update a business rule (requires SCRIPTING_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'System ID of the rule' },
          fields: { type: 'object', description: 'Key-value pairs to update (name, script, active, condition, etc.)' },
        },
        required: ['sys_id', 'fields'],
      },
    },
    {
      name: 'list_script_includes',
      description: 'List script includes',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Filter (e.g., "nameLIKEUtil")' },
          active: { type: 'boolean', description: 'Filter to active includes' },
          limit: { type: 'number', description: 'Max results (default: 20)' },
        },
        required: [],
      },
    },
    {
      name: 'get_script_include',
      description: 'Get full script body of a script include',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id_or_name: { type: 'string', description: 'Script include sys_id or api_name' },
        },
        required: ['sys_id_or_name'],
      },
    },
    {
      name: 'create_script_include',
      description: 'Create a new script include (requires SCRIPTING_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Script include name' },
          script: { type: 'string', description: 'Script body (class definition). ServiceNow supports ES2021.' },
          api_name: { type: 'string', description: 'API name used to call this from other scripts' },
          access: { type: 'string', description: '"public" or "package_private" (default: "public")' },
          active: { type: 'boolean', description: 'Whether to activate (default: true)' },
          client_callable: { type: 'boolean', description: 'Client callable, for GlideAjax use (default: false)' },
          scope: { type: 'string', description: 'Target application scope: a sys_scope sys_id, or "global" for the global scope. Default: your current application. Overriding scope needs cross-scope create rights.' },
        },
        required: ['name', 'script'],
      },
    },
    {
      name: 'update_script_include',
      description: 'Update a script include (requires SCRIPTING_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'System ID of the script include' },
          fields: { type: 'object', description: 'Key-value pairs to update' },
        },
        required: ['sys_id', 'fields'],
      },
    },
    {
      name: 'list_client_scripts',
      description: 'List client scripts',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Filter by table name' },
          type: { type: 'string', description: '"onLoad" | "onChange" | "onSubmit" | "onCellEdit"' },
          active: { type: 'boolean', description: 'Filter to active scripts' },
          limit: { type: 'number', description: 'Max results (default: 20)' },
        },
        required: [],
      },
    },
    {
      name: 'get_client_script',
      description: 'Get full details and script body of a client script',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'System ID of the client script' },
        },
        required: ['sys_id'],
      },
    },
    {
      name: 'list_changesets',
      description: 'List update sets (sys_update_set) by state, with name, state, description and application. It returns the same records as list_update_sets, which also accepts an encoded query and is usually the better choice. Use get_changeset for one update set. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          state: { type: 'string', description: 'Filter by state: "in progress", "complete", "ignore"' },
          limit: { type: 'number', description: 'Max results (default: 20)' },
        },
        required: [],
      },
    },
    {
      name: 'get_changeset',
      description: 'Get one update set record (sys_update_set) by sys_id or exact name: state, description, application, release and dates. Use get_current_update_set to find the update set your session is writing to, and preview_update_set to list the changes inside it. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id_or_name: { type: 'string', description: 'Update set sys_id or name' },
        },
        required: ['sys_id_or_name'],
      },
    },
    {
      name: 'commit_changeset',
      description: 'Mark an update set complete by setting its state to complete on sys_update_set, the same change complete_update_set makes. It does not move the update set to another instance or commit a retrieved update set. Returns the updated record. Use preview_update_set to review it first, and retrieve_update_set on the target instance to move it there. Requires WRITE_ENABLED=true and SCRIPTING_ENABLED=true.',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'sys_id of the update set to mark complete (see list_update_sets)' },
        },
        required: ['sys_id'],
      },
    },
    {
      name: 'publish_changeset',
      description: 'Mark an update set complete, so another instance can retrieve it or it can be exported from its form in ServiceNow. It creates no XML file. Use preview_update_set first to check for problems, and export_update_set to list what the set contains (requires SCRIPTING_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'System ID of the update set' },
        },
        required: ['sys_id'],
      },
    },
    // ── Client Script CRUD ───────────────────────────────────────────────────
    {
      name: 'create_client_script',
      description: 'Create a new client script (onLoad, onChange, onSubmit, onCellEdit) (requires SCRIPTING_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Script name' },
          table: { type: 'string', description: 'Table this client script applies to' },
          type: { type: 'string', description: '"onLoad" | "onChange" | "onSubmit" | "onCellEdit"' },
          script: { type: 'string', description: 'Client-side JavaScript. Use g_form, g_user, etc.' },
          field_name: { type: 'string', description: 'Field name (required for onChange/onCellEdit)' },
          active: { type: 'boolean', description: 'Whether to activate the script (default: true)' },
          global: { type: 'boolean', description: 'Run script globally (default: false)' },
        },
        required: ['name', 'table', 'type', 'script'],
      },
    },
    {
      name: 'update_client_script',
      description: 'Update an existing client script (requires SCRIPTING_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'Client script sys_id' },
          fields: { type: 'object', description: 'Fields to update (script, active, name, type, etc.)' },
        },
        required: ['sys_id', 'fields'],
      },
    },
    // ── UI Policies ──────────────────────────────────────────────────────────
    {
      name: 'list_ui_policies',
      description: 'List UI policies (sys_ui_policy), including catalog ones, that show, hide, lock or require fields on a form, with their conditions. For the full definition of one use get_ui_policy, for scripted form logic list_client_scripts, and for buttons list_ui_actions. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Exact table name, e.g. incident' },
          active: { type: 'boolean', description: 'true for active only, false for inactive only (default both)' },
          limit: { type: 'number', description: 'Max UI policies to return (default 25)' },
        },
        required: [],
      },
    },
    {
      name: 'get_ui_policy',
      description: 'Get full details and conditions of a UI Policy',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'UI Policy sys_id' },
        },
        required: ['sys_id'],
      },
    },
    {
      name: 'create_ui_policy',
      description: 'Create a new UI Policy to control field behavior dynamically (requires SCRIPTING_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          short_description: { type: 'string', description: 'Policy description' },
          table: { type: 'string', description: 'Table to apply this policy on' },
          conditions: { type: 'string', description: 'Encoded query conditions that trigger the policy' },
          script: { type: 'string', description: 'Optional script to run when conditions are met' },
          active: { type: 'boolean', description: 'Whether to activate immediately (default: true)' },
          run_scripts: { type: 'boolean', description: 'Run script in addition to UI actions (default: false)' },
        },
        required: ['short_description', 'table'],
      },
    },
    // ── UI Actions ───────────────────────────────────────────────────────────
    {
      name: 'list_ui_actions',
      description: 'List UI actions (sys_ui_action): buttons, links and context menu items, with where they show. Scripts are not included, so use get_ui_action for one. With table set, only actions defined on exactly that table are listed, not global or inherited ones. For form rules use list_ui_policies. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Exact table name, e.g. incident' },
          type: { type: 'string', description: 'button, context_menu, related_link, list_button, list_link or list_context_menu. Any other value is ignored' },
          active: { type: 'boolean', description: 'true for active only, false for inactive only (default both)' },
          limit: { type: 'number', description: 'Max UI actions to return (default 25)' },
        },
        required: [],
      },
    },
    {
      name: 'get_ui_action',
      description: 'Get full details and script of a UI Action',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'UI Action sys_id' },
        },
        required: ['sys_id'],
      },
    },
    {
      name: 'create_ui_action',
      description: 'Create a new UI Action (button or link) on a form (requires SCRIPTING_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Button/link label visible to users' },
          table: { type: 'string', description: 'Table to add this action on' },
          action_name: { type: 'string', description: 'Internal action name (no spaces)' },
          script: { type: 'string', description: 'Server-side script to execute when clicked' },
          type: { type: 'string', description: '"button" | "context_menu" | "related_link" | "list_button"' },
          condition: { type: 'string', description: 'Condition to show/hide the action' },
          active: { type: 'boolean', description: 'Whether to activate immediately (default: true)' },
          form_button: { type: 'boolean', description: 'Show on form (default: true)' },
          list_button: { type: 'boolean', description: 'Show on list (default: false)' },
        },
        required: ['name', 'table', 'action_name'],
      },
    },
    {
      name: 'update_ui_action',
      description: 'Update an existing UI Action (requires SCRIPTING_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'UI Action sys_id' },
          fields: { type: 'object', description: 'Fields to update (name, script, active, condition, etc.)' },
        },
        required: ['sys_id', 'fields'],
      },
    },
    // ── ACL Management ───────────────────────────────────────────────────────
    {
      name: 'list_acls',
      description: 'List access control rules (sys_security_acl) with operation, active flag and decision type. With table you get the rules on the table itself, on <table>.* and on its fields, but not those of parent tables. For the script and roles of one use get_acl, and for a review get_acl_posture. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Table name, e.g. incident' },
          operation: { type: 'string', description: 'read, write, create, delete or execute' },
          active: { type: 'boolean', description: 'true for active only, false for inactive only (default both)' },
          decision_type: { type: 'string', enum: ['allow', 'deny'], description: 'Filter by decision type: allow (Allow If) or deny (Deny Unless)' },
          limit: { type: 'number', description: 'Max ACLs to return (default 25)' },
        },
        required: [],
      },
    },
    {
      name: 'get_acl',
      description: 'Get full details of an ACL rule including its script, decision type and required roles (required_roles flags any role that no longer exists)',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'ACL sys_id' },
        },
        required: ['sys_id'],
      },
    },
    {
      name: 'create_acl',
      description: 'Create a new ACL rule to control access to a table or field (requires SCRIPTING_ENABLED=true). Supports Deny Unless ACLs (decision_type "deny"), conditions, security attributes and required roles. Every role must exist: an ACL that names a missing role grants nothing, and from Brazil it denies everyone',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'ACL name (typically "table.field" or "table.*")' },
          type: { type: 'string', description: '"record" | "field" | "rest_endpoint" | "soap_endpoint" | "query_match" | "query_range" and other sys_security_type names' },
          operation: { type: 'string', description: '"read" | "write" | "create" | "delete" | "execute"' },
          decision_type: { type: 'string', enum: ['allow', 'deny'], description: 'allow (Allow If, default) or deny (Deny Unless: evaluated first, denies access unless its roles, condition and script all pass; it never grants access on its own)' },
          admin_overrides: { type: 'boolean', description: 'Allow admin to override (default: true)' },
          active: { type: 'boolean', description: 'Whether to activate immediately (default: true)' },
          script: { type: 'string', description: 'Optional condition script (set answer = true to allow). Sets advanced=true so the script runs' },
          condition: { type: 'string', description: 'Optional encoded query the record must match, e.g. "active=true^assignment_group=javascript:gs.getUser().getMyGroups()"' },
          security_attribute: { type: 'string', description: 'Optional security attribute (sys_security_attribute sys_id or name)' },
          roles: { type: 'string', description: 'Comma-separated roles required (e.g. "admin,itil"). Each role must exist' },
          allow_missing_roles: { type: 'boolean', description: 'Create the ACL even if a role does not exist yet (default false). Not recommended: it denies everyone from Brazil' },
          description: { type: 'string', description: 'Description of this access rule' },
        },
        required: ['name', 'operation'],
      },
    },
    {
      name: 'update_acl',
      description: 'Update an existing ACL rule (requires SCRIPTING_ENABLED=true). Can switch between Allow If and Deny Unless, and replace the required roles (each role must exist)',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'ACL sys_id' },
          fields: { type: 'object', description: 'Fields to update (active, script, condition, decision_type, security_attribute, etc.)' },
          decision_type: { type: 'string', enum: ['allow', 'deny'], description: 'Set the decision type: allow (Allow If) or deny (Deny Unless)' },
          roles: { type: 'string', description: 'Comma-separated roles that replace the ACL\'s current required roles. Each role must exist' },
          allow_missing_roles: { type: 'boolean', description: 'Apply even if a role does not exist (default false)' },
        },
        required: ['sys_id'],
      },
    },
    {
      name: 'get_acl_posture',
      description: 'Access control posture for the instance or one table: active ACLs by decision type (Allow If vs Deny Unless), operation and type, ACLs whose required role does not exist (these deny everyone from Brazil when glide.security.acl_with_invalid_roles_strict_deny is on), ACLs that use security attributes, AI agent / workflow / skill / flow ACL types, and a sample of deny ACLs with links. Read-only',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Limit to one table (its table and field ACLs). Omit for the whole instance' },
          limit: { type: 'number', description: 'Max rows in each list (default 25, max 200)' },
        },
        required: [],
      },
    },
  ];
}

const SCRIPT_TOOL_NAMES = new Set([
  'list_business_rules', 'get_business_rule', 'create_business_rule', 'update_business_rule',
  'list_script_includes', 'get_script_include', 'create_script_include', 'update_script_include',
  'list_client_scripts', 'get_client_script', 'create_client_script', 'update_client_script',
  'list_changesets', 'get_changeset', 'commit_changeset', 'publish_changeset',
  'list_ui_policies', 'get_ui_policy', 'create_ui_policy',
  'list_ui_actions', 'get_ui_action', 'create_ui_action', 'update_ui_action',
  'list_acls', 'get_acl', 'create_acl', 'update_acl', 'get_acl_posture',
]);

export async function executeScriptToolCall(
  client: ServiceNowClient,
  name: string,
  args: Record<string, any>
): Promise<any> {
  // Only gate scripting tools: return null for unrelated tools so dispatch continues
  if (!SCRIPT_TOOL_NAMES.has(name)) return null;
  // Reading scripts, ACLs and update sets is a read (ServiceNow ACLs still apply); only changes need
  // WRITE_ENABLED + SCRIPTING_ENABLED.
  if (!/^(list|get)_/.test(name)) requireScripting();

  switch (name) {
    case 'list_business_rules': {
      let query = '';
      if (args.active !== undefined) query = `active=${qv(args.active)}`;
      if (args.table) query = query ? `${query}^collection=${qv(args.table)}` : `collection=${qv(args.table)}`;
      const resp = await client.queryRecords({ table: 'sys_script', query: query || undefined, limit: args.limit || 20, fields: 'sys_id,name,collection,when,active,order,sys_updated_on' });
      return { count: resp.count, ...more(resp), business_rules: resp.records, note: 'ServiceNow supports ES2021 (async/await, ?., ??) in script bodies' };
    }
    case 'get_business_rule': {
      if (!args.sys_id) throw new ServiceNowError('sys_id is required', 'INVALID_REQUEST');
      return await client.getRecord('sys_script', args.sys_id);
    }
    case 'create_business_rule': {
      if (!args.name || !args.table || !args.when || !args.script)
        throw new ServiceNowError('name, table, when, and script are required', 'INVALID_REQUEST');
      const data = { name: args.name, collection: args.table, when: args.when, script: args.script, condition: args.condition, active: args.active !== false, order: args.order || 100 };
      const result = await client.createRecord('sys_script', data);
      return { ...result, summary: `Created business rule ${args.name}`, note: 'GlideEncrypter is deprecated in recent releases; use new sn_si.Vault or keystore APIs instead' };
    }
    case 'update_business_rule': {
      if (!args.sys_id || !args.fields) throw new ServiceNowError('sys_id and fields are required', 'INVALID_REQUEST');
      const result = await client.updateRecord('sys_script', args.sys_id, args.fields);
      return { ...result, summary: `Updated business rule ${args.sys_id}` };
    }
    case 'list_script_includes': {
      let query = '';
      if (args.active !== undefined) query = `active=${qv(args.active)}`;
      if (args.query) query = query ? `${query}^${args.query}` : args.query;
      const resp = await client.queryRecords({ table: 'sys_script_include', query: query || undefined, limit: args.limit || 20, fields: 'sys_id,name,api_name,active,access,sys_updated_on' });
      return { count: resp.count, ...more(resp), script_includes: resp.records };
    }
    case 'get_script_include': {
      if (!args.sys_id_or_name) throw new ServiceNowError('sys_id_or_name is required', 'INVALID_REQUEST');
      if (/^[0-9a-f]{32}$/i.test(args.sys_id_or_name)) {
        return await client.getRecord('sys_script_include', args.sys_id_or_name);
      }
      const resp = await client.queryRecords({ table: 'sys_script_include', query: `api_name=${qv(args.sys_id_or_name)}^ORname=${qv(args.sys_id_or_name)}`, limit: 1 });
      if (resp.count === 0) throw new ServiceNowError(`Script include not found: ${args.sys_id_or_name}`, 'NOT_FOUND');
      return resp.records[0];
    }
    case 'create_script_include': {
      if (!args.name || !args.script) throw new ServiceNowError('name and script are required', 'INVALID_REQUEST');
      // NOTE: ServiceNow stamps application-file records (script includes) with the CALLER'S current
      // application, NOT any sys_scope in the payload. So we do not send sys_scope (it is silently
      // ignored). To honour `scope` we temporarily switch apps.current_app around the create.
      const data: Record<string, any> = { name: args.name, script: args.script, ...(args.api_name ? { api_name: args.api_name } : {}), access: args.access || 'public', active: args.active !== false, client_callable: args.client_callable === true };
      const doCreate = () => client.createRecord('sys_script_include', data);
      let requestedScopeId: string | undefined;
      let result: any;
      if (args.scope) {
        requestedScopeId = await client.resolveScopeSysId(String(args.scope));
        result = await client.withCurrentApp(String(args.scope), doCreate);
      } else {
        result = await doCreate();
      }
      const sc = result && (result.sys_scope ?? (result.record && result.record.sys_scope));
      const landedId = sc && typeof sc === 'object' ? sc.value : sc;
      const landedScope = (sc && typeof sc === 'object' ? (sc.display_value || sc.value) : sc) || (landedId === 'global' ? 'global' : undefined);
      const mismatch = requestedScopeId && landedId && String(landedId) !== String(requestedScopeId);
      return {
        ...result,
        summary: `Created script include ${args.name}${args.client_callable === true ? ' (client callable)' : ''}`,
        scope: landedScope || args.scope || 'current application',
        ...(mismatch ? { warning: `Requested scope "${args.scope}" but the record landed in "${landedScope || landedId}". ServiceNow stamps script includes with the caller's current application; if this user cannot switch into the target scope (e.g. it is protected or does not exist), the create falls back to the current app. Confirm the scope exists and is writable by this user.` } : {}),
        note: args.scope
          ? `Scope targeted by switching the app picker (apps.current_app) around the create, then restoring it. ServiceNow ignores any sys_scope sent in the body for application files; scope always follows the caller's current application. ES2021 (async/await, ?., ??) supported.`
          : `Landed in scope: ${landedScope || 'your current application'}. Pass scope ("global", a scope name like x_myco_app, or a sys_scope sys_id) to target a different one. ES2021 (async/await, ?., ??) supported.`,
      };
    }
    case 'update_script_include': {
      if (!args.sys_id || !args.fields) throw new ServiceNowError('sys_id and fields are required', 'INVALID_REQUEST');
      return await client.updateRecord('sys_script_include', args.sys_id, args.fields);
    }
    case 'list_client_scripts': {
      let query = '';
      if (args.active !== undefined) query = `active=${qv(args.active)}`;
      if (args.table) query = query ? `${query}^table=${qv(args.table)}` : `table=${qv(args.table)}`;
      if (args.type) query = query ? `${query}^type=${qv(args.type)}` : `type=${qv(args.type)}`;
      const resp = await client.queryRecords({ table: 'sys_script_client', query: query || undefined, limit: args.limit || 20, fields: 'sys_id,name,table,type,active,sys_updated_on' });
      return { count: resp.count, ...more(resp), client_scripts: resp.records };
    }
    case 'get_client_script': {
      if (!args.sys_id) throw new ServiceNowError('sys_id is required', 'INVALID_REQUEST');
      return await client.getRecord('sys_script_client', args.sys_id);
    }
    case 'list_changesets': {
      let query = '';
      if (args.state) query = `state=${qv(args.state)}`;
      const resp = await client.queryRecords({ table: 'sys_update_set', query: query || undefined, limit: args.limit || 20, fields: 'sys_id,name,state,description,application,sys_updated_on' });
      return { count: resp.count, ...more(resp), changesets: resp.records, note: 'Latest ReleaseOps provides automated deployment pipelines for changesets' };
    }
    case 'get_changeset': {
      if (!args.sys_id_or_name) throw new ServiceNowError('sys_id_or_name is required', 'INVALID_REQUEST');
      if (/^[0-9a-f]{32}$/i.test(args.sys_id_or_name)) {
        return await client.getRecord('sys_update_set', args.sys_id_or_name);
      }
      const resp = await client.queryRecords({ table: 'sys_update_set', query: `name=${qv(args.sys_id_or_name)}^ORsys_id=${qv(args.sys_id_or_name)}`, limit: 1 });
      if (resp.count === 0) throw new ServiceNowError(`Changeset not found: ${args.sys_id_or_name}`, 'NOT_FOUND');
      return resp.records[0];
    }
    case 'commit_changeset': {
      if (!args.sys_id) throw new ServiceNowError('sys_id is required', 'INVALID_REQUEST');
      const result = await client.updateRecord('sys_update_set', args.sys_id, { state: 'complete' });
      await releaseUpdateSet(client, String(args.sys_id));
      return { ...result, summary: `Committed changeset ${args.sys_id}` };
    }
    case 'publish_changeset': {
      if (!args.sys_id) throw new ServiceNowError('sys_id is required', 'INVALID_REQUEST');
      const result = await client.updateRecord('sys_update_set', args.sys_id, { state: 'complete' });
      await releaseUpdateSet(client, String(args.sys_id));
      return {
        ...result,
        summary: `Marked update set ${args.sys_id} complete`,
        next_step: 'Retrieve it from the target instance (Retrieved Update Sets), or open it in ServiceNow and use Export to XML.',
      };
    }
    // ── Client Script CRUD ───────────────────────────────────────────────────
    case 'create_client_script': {
      if (!args.name || !args.table || !args.type || !args.script)
        throw new ServiceNowError('name, table, type, and script are required', 'INVALID_REQUEST');
      const data: Record<string, any> = {
        name: args.name,
        table: args.table,
        type: args.type,
        script: args.script,
        active: args.active !== false,
        global: args.global ?? false,
      };
      // The field column on sys_script_client is "field" (onChange target).
      if (args.field_name) data.field = args.field_name;
      const result = await client.createRecord('sys_script_client', data);
      return { ...result, summary: `Created client script "${args.name}" (${args.type}) on table "${args.table}"` };
    }
    case 'update_client_script': {
      if (!args.sys_id || !args.fields) throw new ServiceNowError('sys_id and fields are required', 'INVALID_REQUEST');
      const result = await client.updateRecord('sys_script_client', args.sys_id, args.fields);
      return { ...result, summary: `Updated client script ${args.sys_id}` };
    }
    // ── UI Policies ──────────────────────────────────────────────────────────
    case 'list_ui_policies': {
      let query = '';
      if (args.active !== undefined) query = `active=${qv(args.active)}`;
      // UI policies use "table"; catalog UI policies (a subclass) use model_table.
      if (args.table) query = query ? `${query}^table=${qv(args.table)}^ORmodel_table=${qv(args.table)}` : `table=${qv(args.table)}^ORmodel_table=${qv(args.table)}`;
      const resp = await client.queryRecords({
        table: 'sys_ui_policy',
        query: query || undefined,
        limit: args.limit || 25,
        fields: 'sys_id,short_description,table,model_table,active,conditions,sys_updated_on',
      });
      return { count: resp.count, ...more(resp), ui_policies: resp.records };
    }
    case 'get_ui_policy': {
      if (!args.sys_id) throw new ServiceNowError('sys_id is required', 'INVALID_REQUEST');
      return await client.getRecord('sys_ui_policy', args.sys_id);
    }
    case 'create_ui_policy': {
      if (!args.short_description || !args.table)
        throw new ServiceNowError('short_description and table are required', 'INVALID_REQUEST');
      const data: Record<string, any> = {
        short_description: args.short_description,
        table: args.table,
        active: args.active !== false,
        run_scripts: args.run_scripts ?? false,
      };
      if (args.conditions) data.conditions = args.conditions;
      // sys_ui_policy has no "script" column: scripts run from script_true / script_false.
      if (args.script) { data.script_true = args.script; data.run_scripts = args.run_scripts ?? true; }
      const result = await client.createRecord('sys_ui_policy', data);
      return { ...result, summary: `Created UI policy "${args.short_description}" on table "${args.table}"` };
    }
    // ── UI Actions ───────────────────────────────────────────────────────────
    case 'list_ui_actions': {
      let query = '';
      if (args.active !== undefined) query = `active=${qv(args.active)}`;
      if (args.table) query = query ? `${query}^table=${qv(args.table)}` : `table=${qv(args.table)}`;
      if (args.type) {
        const placement: Record<string, string> = { button: 'form_button', form_button: 'form_button', context_menu: 'form_context_menu', related_link: 'form_link', link: 'form_link', list_button: 'list_button', list_link: 'list_link', list_context_menu: 'list_context_menu' };
        const flag = placement[String(args.type).toLowerCase()];
        if (flag) query = query ? `${query}^${flag}=true` : `${flag}=true`;
      }
      const resp = await client.queryRecords({
        table: 'sys_ui_action',
        query: query || undefined,
        limit: args.limit || 25,
        fields: 'sys_id,name,table,active,form_button,form_link,form_context_menu,list_button,sys_updated_on',
      });
      return { count: resp.count, ...more(resp), ui_actions: resp.records };
    }
    case 'get_ui_action': {
      if (!args.sys_id) throw new ServiceNowError('sys_id is required', 'INVALID_REQUEST');
      return await client.getRecord('sys_ui_action', args.sys_id);
    }
    case 'create_ui_action': {
      if (!args.name || !args.table || !args.action_name)
        throw new ServiceNowError('name, table, and action_name are required', 'INVALID_REQUEST');
      const data: Record<string, any> = {
        name: args.name,
        table: args.table,
        action_name: args.action_name,
        active: args.active !== false,
        form_button: args.form_button !== false,
        list_button: args.list_button ?? false,
      };
      if (args.script) data.script = args.script;
      if (args.condition) data.condition = args.condition;
      // sys_ui_action has no action_type column: the placement is a set of booleans.
      const placement: Record<string, string> = { button: 'form_button', form_button: 'form_button', context_menu: 'form_context_menu', related_link: 'form_link', link: 'form_link', list_button: 'list_button', list_link: 'list_link', list_context_menu: 'list_context_menu' };
      if (args.type) {
        const flag = placement[String(args.type).toLowerCase()];
        if (!flag) throw new ServiceNowError(`Unknown UI action type "${args.type}". Use button, context_menu, related_link or list_button.`, 'INVALID_REQUEST');
        if (flag !== 'form_button' && args.form_button === undefined) data.form_button = false;
        data[flag] = true;
      }
      const result = await client.createRecord('sys_ui_action', data);
      return { ...result, summary: `Created UI action "${args.name}" on table "${args.table}"` };
    }
    case 'update_ui_action': {
      if (!args.sys_id || !args.fields) throw new ServiceNowError('sys_id and fields are required', 'INVALID_REQUEST');
      const result = await client.updateRecord('sys_ui_action', args.sys_id, args.fields);
      return { ...result, summary: `Updated UI action ${args.sys_id}` };
    }
    // ── ACL Management ───────────────────────────────────────────────────────
    case 'list_acls': {
      const decision = normaliseDecisionType(args.decision_type);
      const query = and(
        args.active !== undefined && `active=${qv(args.active)}`,
        // The table's own rule, its <table>.* rule and its field rules.
        args.table && `name=${qv(args.table)}^ORnameSTARTSWITH${qv(args.table)}.`,
        args.operation && `operation=${qv(args.operation)}`,
        decision && `decision_type=${qv(decision)}`,
      );
      const resp = await client.queryRecords({
        table: 'sys_security_acl',
        query: query || undefined,
        limit: args.limit || 25,
        fields: 'sys_id,name,type,operation,active,admin_overrides,decision_type,sys_updated_on',
      });
      return { count: resp.count, ...more(resp), acls: resp.records };
    }
    case 'get_acl': {
      if (!args.sys_id) throw new ServiceNowError('sys_id is required', 'INVALID_REQUEST');
      const acl = await client.getRecord('sys_security_acl', args.sys_id);
      try {
        const links = await aclRoleLinks(client, String(args.sys_id));
        const out: Record<string, any> = { ...acl, required_roles: links.map((l) => ({ name: l.name ?? l.role_id, exists: l.exists })) };
        if (links.some((l) => !l.exists)) {
          out.role_warning = 'One or more required roles do not exist. The missing role grants nothing, and from Brazil (glide.security.acl_with_invalid_roles_strict_deny) the ACL denies everyone.';
        }
        return out;
      } catch {
        return acl;
      }
    }
    case 'create_acl': {
      if (!args.name || !args.operation) throw new ServiceNowError('name and operation are required', 'INVALID_REQUEST');
      const decision = normaliseDecisionType(args.decision_type);
      const roles = parseRoleList(args.roles);
      const { found, missing } = await resolveRoles(client, roles);
      if (missing.length && args.allow_missing_roles !== true) {
        throw new ServiceNowError(`Role(s) not found: ${missing.join(', ')}. An ACL that names a missing role grants nothing, and from Brazil it denies everyone. Fix the name or create the role first (or pass allow_missing_roles: true).`, 'INVALID_REQUEST');
      }
      if (decision === 'deny' && !(await supportsDecisionType(client))) {
        throw new ServiceNowError('This instance has no decision_type on sys_security_acl, so Deny Unless ACLs are not available (they need Washington DC or later).', 'INVALID_REQUEST');
      }
      const data: Record<string, any> = {
        name: args.name,
        operation: args.operation,
        type: args.type || 'record',
        active: args.active !== false,
        admin_overrides: args.admin_overrides !== false,
      };
      if (decision) data.decision_type = decision;
      if (args.script) {
        data.script = args.script;
        data.advanced = true;
      }
      if (args.condition) data.condition = args.condition;
      if (args.security_attribute) data.security_attribute = await resolveSecurityAttribute(client, String(args.security_attribute));
      if (args.description) data.description = args.description;
      // ServiceNow opens an ACL without a role to every internal user (it adds snc_internal). So an ACL that
      // should have roles is created inactive, and only switched on once its roles are really linked.
      const holdBack = roles.length > 0 && data.active === true;
      let result: any;
      try {
        result = await client.createRecord('sys_security_acl', holdBack ? { ...data, active: false } : data);
      } catch (e) {
        const why = (e instanceof Error ? e.message : String(e)).split('\n')[0];
        if (!/ACL Exception|security constraints|403|not authorized/i.test(why)) throw e;
        throw new ServiceNowError(
          `Nothing was created. ServiceNow only takes a new ACL from a session with the elevated security_admin role, and an API session cannot elevate itself (${why}). ` +
          'Create it in ServiceNow after elevating (profile menu > Elevate role), or bring it over in an update set.', 'SECURITY_ADMIN_REQUIRED');
      }
      const aclId = String((result as any).sys_id ?? '');
      const wanted = roles.filter((r) => found.has(r));
      let problem = '';
      for (const r of wanted) {
        try {
          await client.createRecord('sys_security_acl_role', { sys_security_acl: aclId, sys_user_role: found.get(r) });
        } catch (e) {
          problem = `role ${r} could not be linked: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}`;
          break;
        }
      }
      let links: Awaited<ReturnType<typeof aclRoleLinks>> | undefined;
      try { links = await aclRoleLinks(client, aclId); } catch { /* the ACL role table may not be readable */ }
      const linked = links ? links.filter((l) => l.name).map((l) => l.name as string) : problem ? [] : wanted;
      const notLinked = wanted.filter((r) => !linked.includes(r));
      if (!problem && notLinked.length) problem = `ServiceNow did not keep the link to ${notLinked.join(', ')}`;
      let active = data.active === true;
      if (holdBack) {
        active = false;
        if (!problem) {
          try {
            await client.updateRecord('sys_security_acl', aclId, { active: true });
            active = true;
          } catch (e) {
            problem = `it could not be activated: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}`;
          }
        }
      }
      if (problem) {
        throw new ServiceNowError(
          `The ACL "${args.name}" was created but ${problem}. ${active ? 'It is active, so check it now' : 'It was left inactive, so it opens nothing'}: ${client.recordUrl('sys_security_acl', aclId)}. ` +
          'Writing ACLs needs the elevated security_admin role, which an API session often cannot take. Finish it in ServiceNow after elevating.', 'ACL_INCOMPLETE');
      }
      const openToAll = linked.includes('snc_internal') && !roles.includes('snc_internal');
      return {
        ...result,
        active: active ? 'true' : 'false',
        ...(roles.length || linked.length ? { roles_linked: linked } : {}),
        ...(missing.length ? { roles_missing: missing } : {}),
        ...(openToAll ? { warning: 'ServiceNow added the snc_internal role, so this ACL applies to every internal user. Name the roles it should require, or use a script.' } : {}),
        summary: `Created ${decision === 'deny' ? 'Deny Unless' : 'Allow If'} ACL "${args.name}" for operation "${args.operation}"${linked.length ? ` with roles ${linked.join(', ')}` : ''}`,
      };
    }
    case 'update_acl': {
      if (!args.sys_id) throw new ServiceNowError('sys_id is required', 'INVALID_REQUEST');
      const fields: Record<string, any> = { ...(args.fields && typeof args.fields === 'object' ? args.fields : {}) };
      const decision = normaliseDecisionType(args.decision_type ?? fields.decision_type);
      if (decision) fields.decision_type = decision;
      if (fields.security_attribute) fields.security_attribute = await resolveSecurityAttribute(client, String(fields.security_attribute));
      if (typeof fields.script === 'string' && fields.script && fields.advanced === undefined) fields.advanced = true;
      const roleArg = args.roles !== undefined ? parseRoleList(args.roles) : undefined;
      if (!Object.keys(fields).length && roleArg === undefined) throw new ServiceNowError('sys_id and fields (or decision_type / roles) are required', 'INVALID_REQUEST');
      let resolved: Awaited<ReturnType<typeof resolveRoles>> | undefined;
      if (roleArg) {
        resolved = await resolveRoles(client, roleArg);
        if (resolved.missing.length && args.allow_missing_roles !== true) {
          throw new ServiceNowError(`Role(s) not found: ${resolved.missing.join(', ')}. An ACL that names a missing role grants nothing, and from Brazil it denies everyone. Nothing was changed.`, 'INVALID_REQUEST');
        }
      }
      if (decision === 'deny' && !(await supportsDecisionType(client))) {
        throw new ServiceNowError('This instance has no decision_type on sys_security_acl, so Deny Unless ACLs are not available.', 'INVALID_REQUEST');
      }
      const result = Object.keys(fields).length
        ? await client.updateRecord('sys_security_acl', args.sys_id, fields)
        : await client.getRecord('sys_security_acl', args.sys_id);
      const out: Record<string, any> = { ...result, summary: `Updated ACL ${args.sys_id}` };
      if (roleArg && resolved) {
        const links = await aclRoleLinks(client, String(args.sys_id));
        const want = new Set(roleArg.filter((r) => resolved!.found.has(r)));
        const have = new Set(links.filter((l) => l.name).map((l) => l.name as string));
        const added: string[] = [];
        const removed: string[] = [];
        // New roles first: an ACL that loses its last role is opened to every internal user.
        for (const r of want) {
          if (!have.has(r)) {
            await client.createRecord('sys_security_acl_role', { sys_security_acl: args.sys_id, sys_user_role: resolved.found.get(r) });
            added.push(r);
          }
        }
        for (const l of links) {
          if (!l.name || !want.has(l.name)) {
            await client.deleteRecord('sys_security_acl_role', l.link_id);
            removed.push(l.name ?? `${l.role_id} (missing role)`);
          }
        }
        out.roles_added = added;
        out.roles_removed = removed;
        if (resolved.missing.length) out.roles_missing = resolved.missing;
      }
      return out;
    }
    case 'get_acl_posture':
      return await aclPosture(client, { table: args.table, limit: args.limit });
    default:
      return null;
  }
}
