/**
 * DevOps integration tools: CI/CD pipelines, deployment tracking, and velocity metrics.
 *
 * Tier 0 (Read):  list_devops_pipelines, get_devops_pipeline, list_deployments,
 *                  get_deployment, get_devops_insights
 * Tier 1 (Write): create_devops_change, track_deployment
 *
 * ServiceNow tables: sn_devops_pipeline, sn_devops_artifact, sn_devops_task_execution,
 *                    sn_devops_change_request
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { qv } from '../utils/query.js';
import { requireWrite } from '../utils/permissions.js';
import { countBy, more } from '../utils/counts.js';
import { named } from '../utils/columns.js';

export function getDevopsToolDefinitions() {
  return [
    {
      name: 'list_devops_pipelines',
      description: 'List DevOps pipeline configurations registered in ServiceNow',
      inputSchema: {
        type: 'object',
        properties: {
          active: { type: 'boolean', description: 'true for the pipelines ServiceNow tracks (the Track flag), false for the others. Default: all pipelines' },
          limit: { type: 'number', description: 'Max records (default 25)' },
        },
        required: [],
      },
    },
    {
      name: 'get_devops_pipeline',
      description: 'Get details of a specific DevOps pipeline',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'Pipeline sys_id' },
        },
        required: ['sys_id'],
      },
    },
    {
      name: 'list_deployments',
      description: 'List recent application deployments tracked in ServiceNow',
      inputSchema: {
        type: 'object',
        properties: {
          pipeline_sys_id: { type: 'string', description: 'Filter by pipeline' },
          environment: { type: 'string', description: 'Filter by environment (e.g. "prod", "staging")' },
          state: { type: 'string', description: 'Filter by result: successful, failed, cancelled, skipped or in_progress (pending, building or validating)' },
          limit: { type: 'number', description: 'Max records (default 25)' },
        },
        required: [],
      },
    },
    {
      name: 'get_deployment',
      description: 'Get details and status of a specific deployment',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'Deployment sys_id' },
        },
        required: ['sys_id'],
      },
    },
    {
      name: 'create_devops_change',
      description: 'Create a change request linked to a DevOps deployment for change governance. **[Write]**',
      inputSchema: {
        type: 'object',
        properties: {
          short_description: { type: 'string', description: 'Change short description' },
          pipeline: { type: 'string', description: 'Pipeline name or sys_id' },
          environment: { type: 'string', description: 'Target environment (prod, staging, dev)' },
          artifact: { type: 'string', description: 'Artifact name or version being deployed' },
          type: { type: 'string', description: 'Change type: normal, standard, emergency' },
          assigned_to: { type: 'string', description: 'User sys_id' },
          assignment_group: { type: 'string', description: 'Group sys_id' },
        },
        required: ['short_description', 'environment'],
      },
    },
    {
      name: 'track_deployment',
      description: 'Record a deployment that already happened, as a DevOps task execution (sn_devops_task_execution). It deploys nothing. If the pipeline or environment is not found, the record is still created and notes say what was not linked. For the change request use create_devops_change, and for metrics get_devops_insights. (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          pipeline: { type: 'string', description: 'Pipeline sys_id or name' },
          environment: { type: 'string', description: 'DevOps environment name or sys_id, e.g. Production' },
          artifact_name: { type: 'string', description: 'Name of the application or artifact deployed' },
          artifact_version: { type: 'string', description: 'Version or build number' },
          status: { type: 'string', description: 'success, failed, rolled_back, in_progress, pending or skipped. Anything else is saved as pending' },
          notes: { type: 'string', description: 'Text added to the execution log' },
          execution_url: { type: 'string', description: 'Optional link to the pipeline run (CI/CD job URL)' },
        },
        required: ['environment', 'artifact_name', 'status'],
      },
    },
    {
      name: 'get_devops_insights',
      description: 'Show deployment count, success and failure rate, and deployments per day from DevOps deploy steps (sn_devops_task_execution). Counts every execution in the period. Lead time is not calculated. For one pipeline\'s runs use get_devops_pipeline, and for single deployments list_deployments. Needs the DevOps plugin. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          pipeline_sys_id: { type: 'string', description: 'Pipeline sys_id, from list_devops_pipelines (default all pipelines)' },
          days: { type: 'number', description: 'Look-back period in days (default 30)' },
        },
        required: [],
      },
    },
  ];
}

// DevOps records a deployment as a task execution whose orchestration task runs on a deploy step.
const DEPLOY_EXECUTIONS = 'orchestration_task.step.typeINdeploy,prod_deploy,deploy_test';
const DEPLOY_FIELDS = 'sys_id,number,orchestration_task,environment,result,build_number,start_time,end_time,duration,execution_url,trigger_type,sys_created_on,sys_updated_on';

async function withDevOpsPlugin<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ServiceNowError && /Invalid table/i.test(e.message)) {
      throw new ServiceNowError("This needs the DevOps Change Velocity (sn_devops_chgsvc) plugin, which isn't active on this instance.", 'PLUGIN_NOT_ACTIVE');
    }
    throw e;
  }
}

export async function executeDevopsToolCall(
  client: ServiceNowClient,
  name: string,
  args: Record<string, any>
): Promise<any> {
  switch (name) {
    case 'list_devops_pipelines': {
      // A pipeline has no active flag. Track is the switch that makes ServiceNow follow it.
      const query = args.active === undefined ? '' : `track=${args.active !== false && args.active !== 'false'}`;
      const resp = await client.queryRecords({
        table: 'sn_devops_pipeline',
        query: query || undefined,
        limit: args.limit || 25,
        fields: 'sys_id,name,track,record_type,description,sys_updated_on',
      });
      return { count: resp.count, ...more(resp), pipelines: named(resp.records, { active: 'track', type: 'record_type' }) };
    }

    case 'get_devops_pipeline': {
      if (!args.sys_id) throw new ServiceNowError('sys_id is required', 'INVALID_REQUEST');
      const result = await client.getRecord('sn_devops_pipeline', args.sys_id);
      return result;
    }

    case 'list_deployments': {
      const parts: string[] = [DEPLOY_EXECUTIONS];
      if (args.pipeline_sys_id) parts.push(`orchestration_task.step.pipeline=${qv(args.pipeline_sys_id)}`);
      if (args.environment) parts.push(`environment.name=${qv(args.environment)}^ORenvironment=${qv(args.environment)}`);
      if (args.state) {
        const state = String(args.state).toLowerCase();
        parts.push(state === 'in_progress' ? 'resultINpending,building,validating' : `result=${qv(state === 'success' ? 'successful' : state)}`);
      }
      const resp = await withDevOpsPlugin(() => client.queryRecords({
        table: 'sn_devops_task_execution',
        query: parts.join('^'),
        limit: args.limit || 25,
        orderBy: '-sys_created_on',
        fields: DEPLOY_FIELDS,
      }));
      return { count: resp.count, ...more(resp), deployments: resp.records };
    }

    case 'get_deployment': {
      if (!args.sys_id) throw new ServiceNowError('sys_id is required', 'INVALID_REQUEST');
      const result = await withDevOpsPlugin(() => client.getRecord('sn_devops_task_execution', args.sys_id));
      return result;
    }

    case 'create_devops_change': {
      if (!args.short_description || !args.environment) {
        throw new ServiceNowError('short_description and environment are required', 'INVALID_REQUEST');
      }
      requireWrite();
      const payload: Record<string, any> = {
        short_description: args.short_description,
        type: args.type || 'standard',
        description: `DevOps deployment to ${args.environment}${args.artifact ? ` - ${args.artifact}` : ''}`,
      };
      if (args.assigned_to) payload.assigned_to = args.assigned_to;
      if (args.assignment_group) payload.assignment_group = args.assignment_group;
      // Create as a standard change request linked to devops
      const result = await client.createRecord('change_request', payload);
      return { action: 'created', environment: args.environment, ...result };
    }

    case 'track_deployment': {
      if (!args.environment || !args.artifact_name || !args.status) {
        throw new ServiceNowError('environment, artifact_name, and status are required', 'INVALID_REQUEST');
      }
      requireWrite();
      // DevOps records a deployment as a task execution (sn_devops_task_execution); it counts as a
      // deployment in DevOps Insights when its orchestration task runs on a deploy step.
      const RESULT_MAP: Record<string, string> = {
        success: 'successful', successful: 'successful', succeeded: 'successful', passed: 'successful',
        failed: 'failed', failure: 'failed', error: 'failed',
        rolled_back: 'cancelled', rollback: 'cancelled', cancelled: 'cancelled', canceled: 'cancelled',
        pending: 'pending', in_progress: 'building', running: 'building', building: 'building', skipped: 'skipped',
      };
      const result = RESULT_MAP[String(args.status).toLowerCase()] || 'pending';
      const notes: string[] = [];
      const env = await withDevOpsPlugin(() => client.queryRecords({
        table: 'sn_devops_environment',
        query: /^[0-9a-f]{32}$/i.test(args.environment) ? `sys_id=${qv(args.environment)}` : `name=${qv(args.environment)}`,
        limit: 1, fields: 'sys_id,name',
      }));
      let orchestrationTask: string | undefined;
      if (args.pipeline) {
        const pipeQuery = /^[0-9a-f]{32}$/i.test(args.pipeline) ? `step.pipeline=${qv(args.pipeline)}` : `step.pipeline.name=${qv(args.pipeline)}`;
        const task = await client.queryRecords({
          table: 'sn_devops_orchestration_task',
          query: `${pipeQuery}^step.typeINdeploy,prod_deploy,deploy_test`,
          limit: 1, fields: 'sys_id',
        });
        if (task.count) orchestrationTask = (task.records[0] as any).sys_id;
        else notes.push(`No deploy-step orchestration task found for pipeline "${args.pipeline}", so the execution is not linked to it.`);
      }
      if (!env.count) notes.push(`No DevOps environment named "${args.environment}"; it is recorded in the execution log only.`);
      const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
      const logLines = [
        `Deployment of ${args.artifact_name}${args.artifact_version ? ` ${args.artifact_version}` : ''} to ${args.environment}: ${args.status}`,
        ...(args.notes ? [args.notes] : []),
      ];
      const payload: Record<string, any> = {
        result,
        trigger_type: 'user',
        execution_url: args.execution_url || `${client.instanceUrl}/sn_devops_task_execution_list.do`,
        native_id: `nowaikit-${Date.now()}`,
        start_time: now,
        end_time: now,
        log: logLines.join('\n'),
      };
      if (env.count) payload.environment = (env.records[0] as any).sys_id;
      if (orchestrationTask) payload.orchestration_task = orchestrationTask;
      if (args.artifact_version) payload.build_number = args.artifact_version;
      const created = await withDevOpsPlugin(() => client.createRecord('sn_devops_task_execution', payload));
      return {
        action: 'tracked', artifact: args.artifact_name, environment: args.environment, status: args.status, result,
        ...created,
        ...(notes.length ? { notes } : {}),
      };
    }

    case 'get_devops_insights': {
      const days = args.days || 30;
      const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 19).replace('T', ' ');
      let query = `${DEPLOY_EXECUTIONS}^sys_created_on>=${since}`;
      if (args.pipeline_sys_id) query += `^orchestration_task.step.pipeline=${qv(args.pipeline_sys_id)}`;
      const byResult = await withDevOpsPlugin(() => countBy(client, 'sn_devops_task_execution', 'result', query));
      const total = byResult.reduce((n, g) => n + g.count, 0);
      const success = byResult.filter((g) => g.value === 'successful').reduce((n, g) => n + g.count, 0);
      const failed = byResult.filter((g) => g.value === 'failed').reduce((n, g) => n + g.count, 0);
      return {
        period_days: days,
        total_deployments: total,
        successful: success,
        failed,
        success_rate: total > 0 ? `${Math.round((success / total) * 100)}%` : 'N/A',
        failure_rate: total > 0 ? `${Math.round((failed / total) * 100)}%` : 'N/A',
        deployment_frequency: total > 0 ? `${(total / days).toFixed(1)} per day` : 'N/A',
        note: 'Deployments are DevOps task executions on deploy steps. Lead time requires change_request linkage; enable DevOps Change Velocity for full DORA metrics',
      };
    }

    default:
      return null;
  }
}
