/**
 * Reporting & Analytics tools: ServiceNow Reporting API + branded report generation.
 * All tools are Tier 0 (read-only) unless noted.
 * ServiceNow API: GET /api/now/reporting, /api/now/stats/{table}, /api/now/pa/widget/{sys_id}
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { fld, qv } from '../utils/query.js';
import { isScriptingEnabled, requireWrite } from '../utils/permissions.js';
import { buildPaIndicatorPayload } from './performance.js';
import { contextFor } from './gate.js';
import { more, softIn } from '../utils/counts.js';
import { notUsed } from '../utils/columns.js';

export function getReportingToolDefinitions() {
  return [
    {
      name: 'list_reports',
      description: 'List saved reports in the instance (latest release: /api/now/reporting)',
      inputSchema: {
        type: 'object',
        properties: {
          search: { type: 'string', description: 'Search reports by name (uses sysparm_contains)' },
          category: { type: 'string', description: 'Not used: ServiceNow reports have no category. Use search instead' },
          limit: { type: 'number', description: 'Max results (default: 20)' },
        },
        required: [],
      },
    },
    {
      name: 'get_report',
      description: 'Get the definition and metadata of a saved report',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id_or_name: { type: 'string', description: 'Report sys_id or exact name' },
        },
        required: ['sys_id_or_name'],
      },
    },
    {
      name: 'run_aggregate_query',
      description: 'Raw record counts per group from the Stats API (/api/now/stats/{table}), returned as JSON. It always computes COUNT: the aggregate argument is accepted for compatibility, but SUM, AVG, MIN and MAX are not calculated, and every group is returned. Use aggregate_report for averages, sums and durations with a formatted table, visualize_aggregate for a chart, and trend_query for counts over time. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Table to query (e.g., "incident", "task_sla")' },
          group_by: { type: 'string', description: 'Field to group results by (e.g., "priority", "state", "assignment_group")' },
          aggregate: { type: 'string', description: 'Accepted for compatibility. Only COUNT is computed; use aggregate_report for AVG, SUM, MIN or MAX.' },
          query: { type: 'string', description: 'Optional encoded query filter' },
          limit: { type: 'number', description: 'Accepted for compatibility; every group is returned.' },
        },
        required: ['table', 'group_by'],
      },
    },
    {
      name: 'trend_query',
      description: 'Monthly counts for the last N months (default 6), with each month split by a second field such as priority or state. Runs one Stats API query per month on the date field you choose and returns the raw groups per period as JSON. Use visualize_trend for a single day, week or month series with a ready-made chart, and aggregate_report for one grouped summary with averages. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Table name (e.g., "incident")' },
          date_field: { type: 'string', description: 'Date field to bucket by (e.g., "opened_at", "sys_created_on")' },
          group_by: { type: 'string', description: 'Secondary grouping field (e.g., "priority", "state")' },
          query: { type: 'string', description: 'Optional encoded query filter' },
          periods: { type: 'number', description: 'Number of calendar months to look back, including the current month (default 6)' },
        },
        required: ['table', 'date_field', 'group_by'],
      },
    },
    {
      name: 'get_performance_analytics',
      description: 'Read Performance Analytics scorecard/indicator data (requires PA plugin; GET /api/now/pa/scorecards). Pass an indicator sys_id, or a PA widget sys_id to resolve its indicator.',
      inputSchema: {
        type: 'object',
        properties: {
          indicator_sys_id: { type: 'string', description: 'sys_id of the PA indicator (pa_indicators)' },
          widget_sys_id: { type: 'string', description: 'sys_id of a PA widget (pa_widgets); its indicator is resolved automatically' },
          from: { type: 'string', description: 'Optional score-series start date (YYYY-MM-DD)' },
          to: { type: 'string', description: 'Optional score-series end date (YYYY-MM-DD)' },
        },
        required: [],
      },
    },
    {
      name: 'export_report_data',
      description: 'Export up to 1000 records from a table as JSON with the fields you choose, a count and an export timestamp, ready for an external report or spreadsheet. Use query_records for normal reads, aggregate_report for grouped statistics, and export_update_set for update set XML. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Table to export from' },
          query: { type: 'string', description: 'Encoded query filter' },
          fields: { type: 'string', description: 'Comma-separated fields to include' },
          limit: { type: 'number', description: 'Max records (default: 100, max: 1000)' },
        },
        required: ['table'],
      },
    },
    {
      name: 'get_sys_log',
      description: 'Retrieve system log entries for debugging or auditing. Set app_scope=true to read the scoped-application log (syslog_app_scope), where scoped gs.info()/gs.log() output lands, instead of the global syslog.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Filter (e.g., "level=error^sys_created_onONToday@javascript:gs.beginningOfToday()@javascript:gs.endOfToday()")' },
          app_scope: { type: 'boolean', description: 'Read syslog_app_scope (scoped-app log output) instead of the global syslog.' },
          limit: { type: 'number', description: 'Max entries (default: 20)' },
        },
        required: [],
      },
    },
    {
      name: 'list_scheduled_jobs',
      description: 'List scheduled jobs and their run schedules, with the next run',
      inputSchema: {
        type: 'object',
        properties: {
          active: { type: 'boolean', description: 'Filter to active jobs only (default: true)' },
          query: { type: 'string', description: 'Additional filter' },
          limit: { type: 'number', description: 'Max results (default: 20)' },
        },
        required: [],
      },
    },
    {
      name: 'get_scheduled_job',
      description: 'Get full details of a scheduled job by sys_id or name',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id_or_name: { type: 'string', description: 'Job sys_id or exact name' },
        },
        required: ['sys_id_or_name'],
      },
    },
    {
      name: 'create_scheduled_job',
      description: 'Create a new scheduled script execution job. The job runs server-side code, so this requires WRITE_ENABLED=true and SCRIPTING_ENABLED=true.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Job name' },
          script: { type: 'string', description: 'Server-side JavaScript to run on schedule' },
          run_type: {
            type: 'string',
            description: 'Schedule type: "daily", "weekly", "monthly", "once", "periodically"',
          },
          run_time: {
            type: 'string',
            description: 'Time to run (HH:MM:SS format for daily/weekly/monthly)',
          },
          run_period: {
            type: 'string',
            description: 'Period interval for "periodically" type (e.g. "00:15:00" for 15 minutes)',
          },
          active: { type: 'boolean', description: 'Whether to activate immediately (default: true)' },
        },
        required: ['name', 'script', 'run_type'],
      },
    },
    {
      name: 'update_scheduled_job',
      description: 'Update a scheduled job (requires WRITE_ENABLED=true). Changing its script also requires SCRIPTING_ENABLED=true.',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'Scheduled job sys_id' },
          fields: {
            type: 'object',
            description: 'Fields to update (name, script, active, run_type, run_time, etc.)',
          },
        },
        required: ['sys_id', 'fields'],
      },
    },
    {
      name: 'trigger_scheduled_job',
      description: 'Immediately execute a scheduled job on-demand (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'Scheduled job sys_id to trigger' },
        },
        required: ['sys_id'],
      },
    },
    {
      name: 'create_report',
      description: 'Create a new saved report on any table (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Report title displayed in the list' },
          table: { type: 'string', description: 'Table to report on (e.g. "incident", "change_request")' },
          type: {
            type: 'string',
            description:
              'Report type: "bar", "column", "pie", "line", "list", "gauge", "single_score", "trend", "pivot", "calHeatmap"',
          },
          field: { type: 'string', description: 'Primary grouping field for the report' },
          query: { type: 'string', description: 'Encoded query to filter report data' },
          aggregate: {
            type: 'string',
            description: 'Aggregate function: COUNT (default), SUM, AVG, MIN, MAX',
          },
          group_by: { type: 'string', description: 'Secondary grouping field (stacked charts)' },
          roles: { type: 'string', description: 'Comma-separated roles that can view the report' },
        },
        required: ['title', 'table', 'type'],
      },
    },
    {
      name: 'update_report',
      description: 'Update an existing saved report definition (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'Report sys_id' },
          fields: {
            type: 'object',
            description: 'Fields to update (title, type, query, field, aggregate, etc.)',
          },
        },
        required: ['sys_id', 'fields'],
      },
    },
    {
      name: 'list_job_run_history',
      description: 'List recent run history for scheduled jobs (success/failure log)',
      inputSchema: {
        type: 'object',
        properties: {
          job_sys_id: { type: 'string', description: 'Filter by specific job sys_id' },
          status: { type: 'string', description: 'Filter by run status: success, error, canceled' },
          limit: { type: 'number', description: 'Max results (default: 25)' },
        },
        required: [],
      },
    },
    {
      name: 'create_scheduled_report',
      description: 'Email an existing report (sys_report) on a daily, weekly or monthly schedule as PDF, CSV, XLSX or PNG by creating a scheduled report job (sysauto_report). Returns the schedule record. Use list_reports or get_report to find the report sys_id, and create_report to make the report first. Requires WRITE_ENABLED=true.',
      inputSchema: {
        type: 'object',
        properties: {
          report_id: { type: 'string', description: 'sys_id of the report (sys_report) to send' },
          frequency: { type: 'string', description: 'Frequency: daily/weekly/monthly' },
          recipients: { type: 'string', description: 'Comma-separated email addresses' },
          day_of_week: { type: 'string', description: 'Day of week (for weekly frequency)' },
          day_of_month: { type: 'number', description: 'Day of month (for monthly frequency)' },
          format: { type: 'string', description: 'Export format: pdf/csv/xlsx' },
          name: { type: 'string', description: 'Schedule name (default: "Scheduled: <report title>")' },
          run_time: { type: 'string', description: 'Time of day to send (HH:mm:ss)' },
          active: { type: 'boolean', description: 'Activate the schedule (default true)' },
        },
        required: ['report_id', 'frequency', 'recipients'],
      },
    },
    {
      name: 'create_kpi',
      description: 'Create a Performance Analytics indicator (pa_indicators) from a table, an aggregate (COUNT, AVG, SUM, MIN or MAX), an optional field and an encoded query. It links the indicator to the table through an indicator source (pa_cubes), created if needed. Returns the indicator, the indicator source sys_id and whether the source was created. Use create_pa_indicator for the full set of indicator options and get_pa_indicator to read one. Requires WRITE_ENABLED=true.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'KPI name' },
          table: { type: 'string', description: 'Source table' },
          field: { type: 'string', description: 'Field to aggregate, needed for AVG, SUM, MIN and MAX (not for COUNT)' },
          aggregate: { type: 'string', description: 'Aggregate function: COUNT/AVG/SUM/MIN/MAX' },
          conditions: { type: 'string', description: 'Encoded query filter' },
          unit: { type: 'string', description: 'Display unit' },
        },
        required: ['name', 'table', 'aggregate'],
      },
    },
    {
      name: 'generate_report',
      description: 'Generate a branded PDF, PowerPoint or Word report from capability analysis results. Call this after completing a scan, review, or audit to create a management-ready document with charts, tables, and ServiceNow links. Supports single capability (content) or multiple capabilities (sections) in one combined report.',
      inputSchema: {
        type: 'object',
        properties: {
          content: { type: 'string', description: 'Full markdown analysis to convert into a branded report (for single capability)' },
          sections: {
            type: 'array',
            description: 'Multiple capability analyses to combine into one report. Each section becomes a chapter. Use this instead of content for multi-capability reports.',
            items: {
              type: 'object',
              properties: {
                content: { type: 'string', description: 'Markdown analysis for this capability' },
                title: { type: 'string', description: 'Section title (e.g. "Instance Health Scan")' },
                capability: { type: 'string', description: 'Capability name (e.g. "scan-health")' },
              },
              required: ['content', 'title'],
            },
          },
          format: { type: 'string', enum: ['pdf', 'pptx', 'docx'], description: 'Output format: pdf (branded document), pptx (slide deck) or docx (Word document to edit)' },
          title: { type: 'string', description: 'Report title (e.g. "Instance Health Scan", "Comprehensive Instance Audit")' },
          capability: { type: 'string', description: 'Capability name that produced the analysis (e.g. "scan-health", "review-code", "combined-audit")' },
        },
        required: ['format', 'title'],
      },
    },
  ];
}

/** The instance name for a report cover: the configured name, or the first part of the host (acme). */
function reportInstanceName(client: ServiceNowClient): string {
  const { instanceName } = contextFor(client, 'generate_report');
  if (instanceName !== 'default' && !instanceName.includes('.')) return instanceName;
  return (client.instanceHost || '').split('.')[0] || 'instance';
}

export async function executeReportingToolCall(
  client: ServiceNowClient,
  name: string,
  args: Record<string, any>
): Promise<any> {
  switch (name) {
    case 'list_reports': {
      // Latest release: /api/now/reporting supports sysparm_contains for name search
      let query = '';
      if (args.search) query = `nameLIKE${qv(args.search)}`;
      const resp = await client.queryRecords({ table: 'sys_report', query: query || undefined, limit: args.limit || 20, fields: 'sys_id,title,table,type,sys_updated_on,user' });
      return { count: resp.count, ...more(resp), reports: resp.records, ...notUsed(args, { category: 'ServiceNow reports have no category. Use search, or list_pa_dashboards for dashboards.' }) };
    }
    case 'get_report': {
      if (!args.sys_id_or_name) throw new ServiceNowError('sys_id_or_name is required', 'INVALID_REQUEST');
      if (/^[0-9a-f]{32}$/i.test(args.sys_id_or_name)) {
        return await client.getRecord('sys_report', args.sys_id_or_name);
      }
      const resp = await client.queryRecords({ table: 'sys_report', query: `title=${qv(args.sys_id_or_name)}^ORname=${qv(args.sys_id_or_name)}^ORsys_id=${qv(args.sys_id_or_name)}`, limit: 1 });
      if (resp.count === 0) throw new ServiceNowError(`Report not found: ${args.sys_id_or_name}`, 'NOT_FOUND');
      return resp.records[0];
    }
    case 'run_aggregate_query': {
      if (!args.table || !args.group_by) throw new ServiceNowError('table and group_by are required', 'INVALID_REQUEST');
      const result = await client.runAggregateQuery(args.table, args.group_by, args.aggregate || 'COUNT', args.query);
      return { table: args.table, group_by: args.group_by, aggregate: args.aggregate || 'COUNT', results: result };
    }
    case 'trend_query': {
      if (!args.table || !args.date_field || !args.group_by)
        throw new ServiceNowError('table, date_field, and group_by are required', 'INVALID_REQUEST');
      const periods = args.periods || 6;
      const results = [];
      for (let i = periods - 1; i >= 0; i--) {
        const d = new Date();
        d.setMonth(d.getMonth() - i);
        const year = d.getFullYear();
        const month = String(d.getMonth() + 1).padStart(2, '0');
        const q = `${fld(args.date_field, 'date_field')}BETWEEN${year}-${month}-01 00:00:00@${year}-${month}-31 23:59:59`;
        const fullQuery = args.query ? `${args.query}^${q}` : q;
        try {
          const result = await client.runAggregateQuery(args.table, args.group_by, 'COUNT', fullQuery);
          results.push({ period: `${year}-${month}`, data: result });
        } catch {
          results.push({ period: `${year}-${month}`, data: [] });
        }
      }
      return { table: args.table, date_field: args.date_field, group_by: args.group_by, periods: results };
    }
    case 'get_performance_analytics': {
      // PA Scorecards API: GET /api/now/pa/scorecards?sysparm_uuid=<indicator>. Accept an
      // indicator sys_id directly, or resolve one from a PA widget (pa_widgets.indicator).
      let indicatorId: string | undefined = args.indicator_sys_id;
      if (!indicatorId && args.widget_sys_id) {
        try {
          const w = await client.getRecord('pa_widgets', args.widget_sys_id, 'indicator');
          indicatorId = (w as any)?.indicator?.value || (w as any)?.indicator;
        } catch { /* fall through to the validation below */ }
      }
      if (!indicatorId) throw new ServiceNowError('indicator_sys_id (or widget_sys_id) is required', 'INVALID_REQUEST');
      const params: Record<string, string> = { sysparm_uuid: String(indicatorId), sysparm_include_scores: 'true' };
      if (args.from) params.sysparm_from = String(args.from);
      if (args.to) params.sysparm_to = String(args.to);
      const scorecards = await client.getPaScorecards(params);
      return { indicator_sys_id: indicatorId, scorecards };
    }
    case 'export_report_data': {
      if (!args.table) throw new ServiceNowError('table is required', 'INVALID_REQUEST');
      const resp = await client.queryRecords({ table: args.table, query: args.query, fields: args.fields, limit: Math.min(args.limit || 100, 1000) });
      return { table: args.table, count: resp.count, ...more(resp), records: resp.records, exported_at: new Date().toISOString() };
    }
    case 'get_sys_log': {
      const table = args.app_scope ? 'syslog_app_scope' : 'syslog';
      const resp = await client.queryRecords({ table, query: args.query || undefined, limit: args.limit || 20, orderBy: '-sys_created_on' });
      return { source: table, count: resp.count, ...more(resp), entries: resp.records };
    }
    case 'list_scheduled_jobs': {
      let query = args.active !== false ? 'active=true' : '';
      if (args.query) query = query ? `${query}^${args.query}` : args.query;
      const resp = await client.queryRecords({ table: 'sysauto', query: query || undefined, limit: args.limit || 20, fields: 'sys_id,name,run_type,run_time,active,sys_class_name' });
      // The next run is on the trigger that ServiceNow keeps for the job, not on the job.
      const ids = resp.records.map((r: any) => String(r.sys_id));
      const triggers = ids.length ? await softIn(client, { table: 'sys_trigger', fields: 'document_key,next_action' }, 'document_key', ids, 2000) : { records: [] as any[], note: undefined };
      const next = new Map<string, string>();
      for (const t of triggers.records) if (t.next_action && (!next.has(String(t.document_key)) || String(t.next_action) < next.get(String(t.document_key))!)) next.set(String(t.document_key), String(t.next_action));
      return {
        count: resp.count, ...more(resp), jobs: resp.records.map((r: any) => ({ ...r, next_action: next.get(String(r.sys_id)) ?? null })),
        note: `For past runs use list_job_run_history.${triggers.note ? ` The next run could not be read. ${triggers.note}` : ''}`,
      };
    }
    case 'get_scheduled_job': {
      if (!args.sys_id_or_name) throw new ServiceNowError('sys_id_or_name is required', 'INVALID_REQUEST');
      if (/^[0-9a-f]{32}$/i.test(args.sys_id_or_name)) {
        return await client.getRecord('sysauto', args.sys_id_or_name);
      }
      const resp = await client.queryRecords({ table: 'sysauto', query: `name=${qv(args.sys_id_or_name)}`, limit: 1 });
      if (resp.count === 0) throw new ServiceNowError(`Scheduled job not found: ${args.sys_id_or_name}`, 'NOT_FOUND');
      return resp.records[0];
    }
    case 'create_scheduled_job': {
      requireWrite();
      if (!args.name || !args.script || !args.run_type)
        throw new ServiceNowError('name, script, and run_type are required', 'INVALID_REQUEST');
      const data: Record<string, any> = {
        name: args.name,
        script: args.script,
        run_type: args.run_type,
        active: args.active !== false,
      };
      if (args.run_time) data.run_time = args.run_time;
      if (args.run_period) data.run_period = args.run_period;
      const result = await client.createRecord('sysauto_script', data);
      return { ...result, summary: `Created scheduled job "${args.name}" (${args.run_type})` };
    }
    case 'update_scheduled_job': {
      requireWrite();
      if (!args.sys_id || !args.fields) throw new ServiceNowError('sys_id and fields are required', 'INVALID_REQUEST');
      const result = await client.updateRecord('sysauto', args.sys_id, args.fields);
      return { ...result, summary: `Updated scheduled job ${args.sys_id}` };
    }
    case 'trigger_scheduled_job': {
      requireWrite();
      if (!args.sys_id) throw new ServiceNowError('sys_id is required', 'INVALID_REQUEST');
      // sysauto has no next_action column (that lives on the sys_trigger the scheduler creates), so
      // writing it through the Table API did nothing. "Execute Now" is the server-side
      // gs.executeNow(job) API, run here as a one-time server script.
      if (!/^[0-9a-f]{32}$/i.test(String(args.sys_id))) throw new ServiceNowError('sys_id must be a sys_id', 'INVALID_REQUEST');
      const job = await client.getRecord('sysauto', args.sys_id, 'sys_id,name,sys_class_name');
      if (!isScriptingEnabled()) {
        throw new ServiceNowError(
          `Running scheduled job "${(job as any).name}" now uses the server-side gs.executeNow() API, so it needs SCRIPTING_ENABLED=true. ` +
          'Or open the job in ServiceNow and click Execute Now.',
          'SCRIPTING_NOT_ENABLED',
        );
      }
      const script =
        `var j = new GlideRecord('sysauto');\n` +
        `if (!j.get('${args.sys_id}')) return { error: 'Scheduled job not found' };\n` +
        `var real = new GlideRecord(j.sys_class_name + ''); real.get(j.sys_id + '');\n` +
        `var trig = gs.executeNow(real);\n` +
        `return { trigger: '' + trig };`;
      const exec = await client.executeScript(script);
      const out = exec?.result ?? exec?.output ?? {};
      if (exec?.ok === false || out?.error) {
        throw new ServiceNowError(`Could not trigger scheduled job ${args.sys_id}: ${exec?.error || out.error}`, 'TRIGGER_FAILED');
      }
      return { action: 'triggered', sys_id: args.sys_id, name: (job as any).name, trigger_sys_id: out?.trigger || undefined, summary: `Triggered scheduled job "${(job as any).name}"` };
    }
    case 'create_report': {
      requireWrite();
      if (!args.title || !args.table || !args.type)
        throw new ServiceNowError('title, table, and type are required', 'INVALID_REQUEST');
      const data: Record<string, any> = {
        title: args.title,
        table: args.table,
        type: args.type,
        aggregate: args.aggregate || 'COUNT',
      };
      // sys_report: "field" is the group-by field, "filter" the condition, "trend_field" the
      // date field for trends; there is no group_by/filter_fields column.
      if (args.field) data.field = args.field;
      if (args.query) data.filter = args.query;
      if (args.group_by) {
        if (!data.field) data.field = args.group_by;
        else data.row = args.group_by;
      }
      if (args.roles) data.roles = args.roles;
      const result = await client.createRecord('sys_report', data);
      return { ...result, summary: `Created report "${args.title}" (${args.type}) on table "${args.table}"` };
    }
    case 'update_report': {
      requireWrite();
      if (!args.sys_id || !args.fields)
        throw new ServiceNowError('sys_id and fields are required', 'INVALID_REQUEST');
      const result = await client.updateRecord('sys_report', args.sys_id, args.fields);
      return { ...result, summary: `Updated report ${args.sys_id}` };
    }
    case 'list_job_run_history': {
      // ServiceNow keeps no per-run status table for scheduled jobs. Each execution is logged
      // as a scheduler transaction (syslog_transaction, type=scheduler, url="JOB: <job name>").
      const parts: string[] = ['type=scheduler'];
      let jobName: string | undefined;
      if (args.job_sys_id) {
        const job = await client.getRecord('sysauto', args.job_sys_id, 'name');
        jobName = String((job as any).name || '');
        if (!jobName) throw new ServiceNowError(`Scheduled job ${args.job_sys_id} has no name to match run history against`, 'NOT_FOUND');
        parts.push(`url=JOB: ${jobName}`);
      }
      const resp = await client.queryRecords({
        table: 'syslog_transaction',
        query: parts.join('^'),
        limit: args.limit || 25,
        orderBy: '-sys_created_on',
        fields: 'sys_id,url,response_time,transaction_processing_time,sql_count,system_id,sys_created_on',
      });
      const history = resp.records.map((r: any) => ({
        ...r,
        job_name: String(r.url || '').replace(/^JOB:\s*/, ''),
        run_time_ms: r.response_time,
      }));
      return {
        count: resp.count, ...more(resp),
        history,
        ...(jobName ? { job_name: jobName } : {}),
        ...(args.status ? { note: 'ServiceNow does not record a success/failure status per scheduled job run, so the status filter was not applied. Check get_sys_log for errors logged by the job.' } : {}),
      };
    }
    case 'create_scheduled_report': {
      requireWrite();
      if (!args.report_id || !args.frequency || !args.recipients)
        throw new ServiceNowError('report_id, frequency, and recipients are required', 'INVALID_REQUEST');
      // Scheduled report emails live in sysauto_report (a scheduled job of type "Scheduled Email of Report").
      const report = await client.getRecord('sys_report', args.report_id, 'sys_id,title');
      const FORMATS: Record<string, string> = { pdf: 'PDF', csv: 'CSV', xlsx: 'XLSX', excel: 'Excel', png: 'PNG' };
      const runType = String(args.frequency).toLowerCase();
      const data: Record<string, any> = {
        name: args.name || `Scheduled: ${(report as any).title}`,
        report: args.report_id,
        report_title: (report as any).title,
        run_type: runType,
        address_list: args.recipients,
        output_type: FORMATS[String(args.format || 'pdf').toLowerCase()] || args.format,
        active: args.active === false ? 'false' : 'true',
      };
      if (args.run_time) data.run_time = args.run_time;
      if (runType === 'weekly' && args.day_of_week) data.run_dayofweek = args.day_of_week;
      if (runType === 'monthly' && args.day_of_month) data.run_dayofmonth = String(args.day_of_month);
      const result = await client.createRecord('sysauto_report', data);
      return { ...result, summary: `Created scheduled report delivery (${args.frequency}) for report ${args.report_id}` };
    }
    case 'create_kpi': {
      requireWrite();
      if (!args.name || !args.table || !args.aggregate)
        throw new ServiceNowError('name, table, and aggregate are required', 'INVALID_REQUEST');
      // An indicator links to its table through an indicator source (pa_cubes), not a table name.
      const { data, indicatorSource } = await buildPaIndicatorPayload(client, { ...args, facts_table: args.table });
      const result = await client.createRecord('pa_indicators', data);
      return {
        ...result,
        indicator_source: indicatorSource?.sys_id,
        indicator_source_created: indicatorSource?.created,
        summary: `Created KPI "${args.name}" (${args.aggregate} on ${args.table})`,
      };
    }
    case 'generate_report': {
      if (!args.format || !args.title)
        throw new ServiceNowError('format and title are required', 'INVALID_REQUEST');
      if (!args.content && !args.sections)
        throw new ServiceNowError('Either content (single capability) or sections (multiple capabilities) is required', 'INVALID_REQUEST');
      if (!['pdf', 'pptx', 'docx'].includes(args.format))
        throw new ServiceNowError('format must be "pdf", "pptx" or "docx"', 'INVALID_REQUEST');

      // Combine sections into a single markdown document if multiple capabilities provided
      let combinedContent: string;
      let capabilityName: string;
      if (args.sections && Array.isArray(args.sections) && args.sections.length > 0) {
        combinedContent = args.sections
          .map((s: { content: string; title: string; capability?: string }) =>
            `\n\n---\n\n# ${s.title}\n\n${s.content}`)
          .join('\n');
        capabilityName = args.capability || (args.sections.length > 1 ? 'combined-audit' : args.sections[0].capability || 'report');
      } else {
        combinedContent = args.content;
        capabilityName = args.capability || 'report';
      }

      const { generateReport } = await import('../reports/index.js');
      const reportResult = await generateReport(combinedContent, args.format, {
        title: args.title,
        instanceUrl: (client as any).baseUrl || '',
        instanceName: reportInstanceName(client),
        capability: capabilityName,
      });
      const sectionCount = args.sections ? args.sections.length : 1;
      return {
        success: true,
        file_path: reportResult.filePath,
        size_bytes: reportResult.sizeBytes,
        format: args.format,
        sections: sectionCount,
        message: `Report saved to ${reportResult.filePath} (${Math.round(reportResult.sizeBytes / 1024)} KB, ${sectionCount} ${sectionCount === 1 ? 'section' : 'sections'})`,
      };
    }
    default:
      return null;
  }
}
