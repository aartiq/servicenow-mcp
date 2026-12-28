/**
 * Strategic Portfolio Management (SPM, formerly PPM) tools.
 *
 * These make the SPM layer first-class rather than requiring generic table access. Every table below
 * was verified on a live instance:
 *   pm_portfolio: Portfolio
 *   pm_program: Program (extends planned_task)
 *   pm_project: Project (handled in agile.ts: create/list/update_project)
 *   pm_project_task: Project Task (extends planned_task)
 *   dmn_demand: Demand (extends task)
 *   sn_gf_goal: Goal
 *   pm_m2m_portfolio_project: Portfolio to Project relationships
 *
 * Reads are Tier 0. Writes (create_demand) require WRITE_ENABLED=true.
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { qv } from '../utils/query.js';
import { requireWrite } from '../utils/permissions.js';
import { more, totalBehind } from '../utils/counts.js';

// planned_task / task descendants share these fields.
const TASK_FIELDS = 'sys_id,number,short_description,state,priority,percent_complete,start_date,end_date,assigned_to';
/** A demand has no progress and no end date of its own, only approved dates. */
const DEMAND_FIELDS = 'sys_id,number,short_description,state,priority,start_date,due_date,approved_start_date,approved_end_date,assigned_to';

export function getSpmToolDefinitions() {
  return [
    {
      name: 'list_portfolios',
      description: 'List project portfolios (pm_portfolio). For one portfolio with its projects use get_portfolio, and for programs, projects or goals list_programs, list_projects or list_goals. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Encoded query, e.g. active=true' },
          limit: { type: 'number', description: 'Max portfolios to return (default 20)' },
          fields: { type: 'string', description: 'Comma-separated fields to return (default all)' },
        },
      },
    },
    {
      name: 'get_portfolio',
      description: 'Get one portfolio (pm_portfolio) and the projects linked to it, up to 200, with the full count. If the links cannot be read, the count is empty and a note says why. To find the sys_id use list_portfolios, and to search projects list_projects. Read-only.',
      inputSchema: {
        type: 'object',
        properties: { sys_id: { type: 'string', description: 'Portfolio 32-character sys_id' } },
        required: ['sys_id'],
      },
    },
    {
      name: 'list_programs',
      description: 'List Strategic Portfolio Management programs (pm_program), the groups of related projects, with an optional encoded query. Returns the programs and a count. Use list_portfolios for the level above, list_projects for projects, and list_demands for incoming requests. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Optional encoded query' },
          limit: { type: 'number', description: 'Max records (default 20)' },
          fields: { type: 'string', description: 'Comma-separated fields to return' },
        },
      },
    },
    {
      name: 'list_demands',
      description: 'List demands (dmn_demand), the ideas and requests that may become projects. For approved work use list_projects, and to add a demand create_demand. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Encoded query, e.g. active=true^priority=1' },
          limit: { type: 'number', description: 'Max demands to return (default 20)' },
          fields: { type: 'string', description: 'Comma-separated fields (default number, short_description, state, priority, start, due and approved dates and assigned_to)' },
        },
      },
    },
    {
      name: 'create_demand',
      description: 'Create an SPM demand (dmn_demand). Requires WRITE_ENABLED=true.',
      inputSchema: {
        type: 'object',
        properties: {
          short_description: { type: 'string', description: 'Demand title' },
          description: { type: 'string', description: 'Detailed description' },
          fields: { type: 'object', description: 'Additional dmn_demand field values' },
        },
        required: ['short_description'],
      },
    },
    {
      name: 'list_goals',
      description: 'List strategic goals (sn_gf_goal) that portfolios and programs align to. For the work itself use list_portfolios, list_programs or list_projects. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Encoded query, e.g. active=true' },
          limit: { type: 'number', description: 'Max goals to return (default 20)' },
          fields: { type: 'string', description: 'Comma-separated fields to return (default all)' },
        },
      },
    },
    {
      name: 'list_project_tasks',
      description: 'List project tasks (pm_project_task), optionally scoped to a parent project.',
      inputSchema: {
        type: 'object',
        properties: {
          project_sys_id: { type: 'string', description: 'sys_id of the parent project to scope to' },
          query: { type: 'string', description: 'Optional encoded query (combined with project scope)' },
          limit: { type: 'number', description: 'Max records (default 50)' },
        },
      },
    },
  ];
}

export async function executeSpmToolCall(
  client: ServiceNowClient,
  name: string,
  args: Record<string, any>,
): Promise<any> {
  switch (name) {
    case 'list_portfolios': {
      const resp = await client.queryRecords({ table: 'pm_portfolio', query: args.query || undefined, limit: args.limit || 20, fields: args.fields || undefined });
      return { count: resp.count, ...more(resp), portfolios: resp.records };
    }
    case 'get_portfolio': {
      if (!args.sys_id) throw new ServiceNowError('sys_id is required', 'INVALID_REQUEST');
      const portfolio = await client.getRecord('pm_portfolio', args.sys_id);
      // Linked projects via the m2m table (best-effort, absent on some releases).
      let projects: any[] = [];
      let linked: number | string | null = null;
      let note: string | undefined;
      try {
        const m2m = await client.queryRecords({ table: 'pm_m2m_portfolio_project', query: `portfolio=${qv(args.sys_id)}`, limit: 200, fields: 'project' });
        projects = m2m.records || [];
        linked = await totalBehind(client, 'pm_m2m_portfolio_project', `portfolio=${qv(args.sys_id)}`, m2m, 200);
      } catch (err) {
        const why = (err instanceof Error ? err.message : String(err)).split('\n')[0];
        note = `Linked projects could not be read (pm_m2m_portfolio_project): ${why}`;
      }
      return { portfolio, linked_project_count: linked, linked_projects: projects, ...(note ? { note } : {}) };
    }
    case 'list_programs': {
      const resp = await client.queryRecords({ table: 'pm_program', query: args.query || undefined, limit: args.limit || 20, fields: args.fields || TASK_FIELDS });
      return { count: resp.count, ...more(resp), programs: resp.records };
    }
    case 'list_demands': {
      const resp = await client.queryRecords({ table: 'dmn_demand', query: args.query || undefined, limit: args.limit || 20, fields: args.fields || DEMAND_FIELDS });
      return { count: resp.count, ...more(resp), demands: resp.records };
    }
    case 'create_demand': {
      requireWrite();
      if (!args.short_description) throw new ServiceNowError('short_description is required', 'INVALID_REQUEST');
      const data: Record<string, unknown> = { short_description: args.short_description, ...(args.fields || {}) };
      if (args.description) data.description = args.description;
      const result = await client.createRecord('dmn_demand', data);
      return { action: 'created', ...result, summary: `Created demand "${args.short_description}"` };
    }
    case 'list_goals': {
      const resp = await client.queryRecords({ table: 'sn_gf_goal', query: args.query || undefined, limit: args.limit || 20, fields: args.fields || undefined });
      return { count: resp.count, ...more(resp), goals: resp.records };
    }
    case 'list_project_tasks': {
      const parts: string[] = [];
      if (args.project_sys_id) parts.push(`project=${qv(args.project_sys_id)}`);
      if (args.query) parts.push(args.query);
      const resp = await client.queryRecords({ table: 'pm_project_task', query: parts.join('^') || undefined, limit: args.limit || 50, fields: TASK_FIELDS });
      return { count: resp.count, ...more(resp), project_tasks: resp.records };
    }
    default:
      return null;
  }
}
