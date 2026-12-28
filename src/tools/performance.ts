/**
 * Performance Analytics & Dashboards tools: PA indicators, scorecards, KPIs, and dashboards.
 * All read-only tools: Tier 0.
 * Inspired by snow-flow's "Analysis" category: KPI management, Performance Analytics, dashboards.
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { qv } from '../utils/query.js';
import { requireWrite } from '../utils/permissions.js';
import { countRecords, more, softAll, totalBehind, tryCount } from '../utils/counts.js';
import { named, notUsed } from '../utils/columns.js';

// PA stores aggregate and direction as integer choices.
const PA_AGGREGATES: Record<string, string> = {
  count: '1', sum: '2', average: '3', avg: '3', minimum: '4', min: '4', maximum: '5', max: '5', count_distinct: '6',
};
const PA_DIRECTIONS: Record<string, string> = { none: '1', minimize: '2', maximize: '3' };

function paChoice(map: Record<string, string>, value: any, label: string): string {
  const v = String(value).trim();
  if (/^\d+$/.test(v)) return v;
  const mapped = map[v.toLowerCase().replace(/[\s-]+/g, '_')];
  if (!mapped) throw new ServiceNowError(`Unknown ${label} "${value}". Use one of: ${Object.keys(map).join(', ')}`, 'INVALID_REQUEST');
  return mapped;
}

/**
 * Resolve the indicator source (pa_cubes) for a facts table: an indicator links to its
 * table through an indicator source, not a table name. Reuses an existing source for the
 * table, otherwise creates one.
 */
export async function resolveIndicatorSource(
  client: ServiceNowClient,
  factsTable: string,
): Promise<{ sys_id: string; created: boolean }> {
  if (/^[0-9a-f]{32}$/i.test(factsTable)) return { sys_id: factsTable, created: false };
  const found = await client.queryRecords({ table: 'pa_cubes', query: `facts_table=${qv(factsTable, 'indicator_source')}^conditionsISEMPTY`, limit: 1, fields: 'sys_id' });
  if (found.count > 0) return { sys_id: String((found.records[0] as any).sys_id), created: false };
  const created = await client.createRecord('pa_cubes', { name: `${factsTable} (NowAIKit)`, facts_table: factsTable, frequency: '10' });
  return { sys_id: String(created.sys_id), created: true };
}

/** Build a pa_indicators payload (automated indicator) from friendly inputs. */
export async function buildPaIndicatorPayload(
  client: ServiceNowClient,
  args: Record<string, any>,
): Promise<{ data: Record<string, any>; indicatorSource?: { sys_id: string; created: boolean } }> {
  const data: Record<string, any> = { name: args.name, type: '1', frequency: '10' };
  if (args.description) data.description = args.description;
  data.aggregate = paChoice(PA_AGGREGATES, args.aggregate || 'count', 'aggregate');
  if (args.field) data.field = args.field;
  if (args.conditions) data.conditions = args.conditions;
  if (args.direction) data.direction = paChoice(PA_DIRECTIONS, args.direction, 'direction');
  if (args.unit) {
    if (/^[0-9a-f]{32}$/i.test(args.unit)) data.unit = args.unit;
    else {
      const u = await client.queryRecords({ table: 'pa_units', query: `name=${qv(args.unit)}`, limit: 1, fields: 'sys_id' });
      if (u.count > 0) data.unit = (u.records[0] as any).sys_id;
    }
  }
  let indicatorSource: { sys_id: string; created: boolean } | undefined;
  const source = args.indicator_source || args.facts_table;
  if (source) {
    indicatorSource = await resolveIndicatorSource(client, source);
    data.cube = indicatorSource.sys_id;
  }
  return { data, indicatorSource };
}

/** Score dates are stored as the number 20260131. */
const scoreDate = (day: unknown): string => String(day).slice(0, 10).replace(/-/g, '');
const shownDate = (day: unknown): string | null => (/^\d{8}$/.test(String(day)) ? String(day).replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3') : String(day ?? '') || null);

const SCORE_PERIODS: Record<string, number> = { last_7_days: 7, last_30_days: 30, last_quarter: 91, last_year: 365 };

function scoreTrend(now: unknown, before: unknown): string {
  const [a, b] = [parseFloat(String(now)), parseFloat(String(before))];
  return !Number.isFinite(a) || !Number.isFinite(b) || a === b ? 'stable' : a > b ? 'up' : 'down';
}

function errText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).split('\n')[0]!;
}

function dashboardTableError(err: unknown): unknown {
  if (/invalid table/i.test(errText(err))) {
    return new ServiceNowError('Platform Analytics dashboards (par_dashboard) are not available on this instance. They need the Platform Analytics experience (Washington DC or later).', 'PLUGIN_NOT_INSTALLED');
  }
  return err;
}

const refVal = (v: any) => (v && typeof v === 'object' && 'value' in v ? v.value : v);
const refDisp = (v: any) => (v && typeof v === 'object' && 'display_value' in v ? v.display_value : v);

async function softQuery(client: ServiceNowClient, params: Parameters<ServiceNowClient['queryRecords']>[0]): Promise<{ records: any[]; count: number | null; has_more?: boolean; note?: string }> {
  try {
    const r = await client.queryRecords(params);
    return { records: r.records, count: r.count, ...more(r), has_more: r.has_more };
  } catch (err) {
    return { records: [], count: null, note: `${params.table}: ${errText(err)}` };
  }
}

async function softCount(client: ServiceNowClient, table: string, query = ''): Promise<number | string> {
  try {
    const rows = await client.runStats(table, { query });
    return Number(rows[0]?.stats?.count ?? 0);
  } catch (err) {
    return /invalid table/i.test(errText(err)) ? 'not available' : 'no access';
  }
}

/** Tabs, widgets, permissions and workspace visibility of a Platform Analytics dashboard. */
export async function platformDashboardLayout(client: ServiceNowClient, id: string): Promise<Record<string, any>> {
  const [tabs, widgets, perms, vis] = await Promise.all([
    softQuery(client, { table: 'par_dashboard_tab', query: `dashboard=${qv(id)}^ORDERBYorder`, fields: 'sys_id,name,order,active', limit: 50 }),
    softQuery(client, { table: 'par_dashboard_widget', query: `canvas.dashboard=${qv(id)}`, fields: 'sys_id,name,component,visualization,canvas.dashboard_tab', limit: 200, displayValue: 'all' }),
    softQuery(client, { table: 'par_dashboard_permission', query: `dashboard=${qv(id)}`, fields: 'sys_id,user,group,role,owner,can_read,can_write,can_share', limit: 100, displayValue: 'all' }),
    softQuery(client, { table: 'par_dashboard_visibility', query: `dashboard=${qv(id)}`, fields: 'sys_id,experience', limit: 50, displayValue: 'all' }),
  ]);
  const notes = [tabs, widgets, perms, vis].map((x) => x.note).filter(Boolean);
  const widgetCount = widgets.count === null ? null : await totalBehind(client, 'par_dashboard_widget', `canvas.dashboard=${qv(id)}`, widgets, 200);
  return {
    tabs: tabs.records,
    widget_count: widgetCount,
    ...(widgetCount !== null && widgetCount !== widgets.records.length ? { widgets_returned: widgets.records.length } : {}),
    widgets: widgets.records.map((w: any) => ({
      sys_id: refVal(w.sys_id),
      name: refDisp(w.name) || null,
      component: refDisp(w.component) || null,
      visualization: refDisp(w.visualization) || null,
      tab: refDisp(w['canvas.dashboard_tab']) || null,
    })),
    permissions: perms.records.map((p: any) => ({
      user: refDisp(p.user) || null,
      group: refDisp(p.group) || null,
      role: refDisp(p.role) || null,
      owner: refVal(p.owner) === 'true',
      can_read: refVal(p.can_read) === 'true',
      can_write: refVal(p.can_write) === 'true',
      can_share: refVal(p.can_share) === 'true',
    })),
    visible_in: vis.records.map((v: any) => refDisp(v.experience)).filter(Boolean),
    ...(notes.length ? { layout_notes: notes } : {}),
  };
}

/** Core UI to Platform Analytics migration progress. */
export async function dashboardMigrationStatus(client: ServiceNowClient, limit: number): Promise<Record<string, any>> {
  const [legacyTotal, legacyActive, platformTotal, platformMigrated, readiness, bridge, widgetBridge, pending, bridgeTotal] = await Promise.all([
    softCount(client, 'pa_dashboards'),
    softCount(client, 'pa_dashboards', 'active=true'),
    softCount(client, 'par_dashboard'),
    softCount(client, 'par_dashboard', 'nameLIKE- Migrated'),
    (async () => {
      try {
        const rows = await client.runStats('pa_dashboards', { groupBy: 'ready_to_migrate' });
        return rows.map((r: any) => ({ ready_to_migrate: r.groupby_fields?.[0]?.value || '(not set)', count: Number(r.stats?.count ?? 0) }));
      } catch (err) {
        return [{ note: errText(err) }];
      }
    })(),
    softAll(client, { table: 'par_coreui_migration_bridge_dashboard', query: 'is_last=true^ORDERBYDESCsys_updated_on', fields: 'sys_id,pa_dashboard,par_dashboard,migration_type,compatibility_mode,active,sys_updated_on', displayValue: 'all' }, 10_000),
    softCount(client, 'par_coreui_migration_bridge_widget'),
    softAll(client, { table: 'pa_dashboards', query: 'active=true^ORDERBYname', fields: 'sys_id,name,ready_to_migrate,owner,sys_updated_on', displayValue: 'all' }, 10_000),
    softCount(client, 'par_coreui_migration_bridge_dashboard', 'is_last=true'),
  ]);
  const platformNames = await softAll(client, { table: 'par_dashboard', fields: 'name' }, 10_000);
  // The Migration Center renames the legacy original "<name> - Old" and may name the copy "<name> - Migrated".
  const base = (n: unknown) => String(refDisp(n) ?? '').replace(/\s+-\s+(old|migrated)$/i, '').trim().toLowerCase();
  const platformBases = new Set(platformNames.records.map((r: any) => base(r.name)));
  const migratedIds = new Set(bridge.records.map((b: any) => refVal(b.pa_dashboard)).filter(Boolean));
  const hasPlatform = (d: any) => migratedIds.has(refVal(d.sys_id)) || platformBases.has(base(d.name));
  const notMigrated = pending.records.filter((d: any) => !hasPlatform(d));
  const migratedLegacy = pending.records.filter((d: any) => hasPlatform(d));
  const notes = [bridge.note, pending.note, platformNames.note].filter(Boolean);
  return {
    summary: {
      legacy_dashboards: legacyTotal,
      legacy_active: legacyActive,
      platform_dashboards: platformTotal,
      platform_dashboards_named_migrated: platformMigrated,
      migration_center_dashboard_logs: bridgeTotal,
      migration_center_widget_logs: widgetBridge,
      active_legacy_with_platform_version: migratedLegacy.length,
      active_legacy_without_platform_version: notMigrated.length,
    },
    legacy_by_readiness: readiness,
    migrations: bridge.records.slice(0, limit).map((b: any) => ({
      legacy: refDisp(b.pa_dashboard) || null,
      platform: refDisp(b.par_dashboard) || null,
      migration_type: refDisp(b.migration_type) || null,
      compatibility_mode: refDisp(b.compatibility_mode) || null,
      updated: refDisp(b.sys_updated_on) || null,
    })),
    legacy_without_platform_version: notMigrated.slice(0, limit).map((d: any) => ({
      sys_id: refVal(d.sys_id),
      name: refDisp(d.name),
      ready_to_migrate: refDisp(d.ready_to_migrate) || null,
      owner: refDisp(d.owner) || null,
      updated: refDisp(d.sys_updated_on) || null,
      record_url: client.recordUrl('pa_dashboards', String(refVal(d.sys_id))),
    })),
    legacy_with_platform_version: migratedLegacy.slice(0, limit).map((d: any) => ({
      name: refDisp(d.name),
      record_url: client.recordUrl('pa_dashboards', String(refVal(d.sys_id))),
    })),
    guidance: 'Legacy (Core UI) Performance Analytics dashboards are unsupported from Australia, and new Core UI content can be created until the end of 2027. Move active legacy dashboards with the Migration Center, then retire the ones nobody uses.',
    ...(notes.length ? { notes } : {}),
  };
}

export function getPerformanceToolDefinitions() {
  return [
    // ── PA Indicators ────────────────────────────────────────────────────────
    {
      name: 'list_pa_indicators',
      description: 'List Performance Analytics (PA) indicators (KPIs) available in the instance',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search indicators by name or description' },
          category: { type: 'string', description: 'Not used: ServiceNow indicators have no category. Search with query instead' },
          active: { type: 'boolean', description: 'Not used: ServiceNow indicators have no active flag' },
          limit: { type: 'number', description: 'Max records to return (default 50)' },
        },
        required: [],
      },
    },
    {
      name: 'get_pa_indicator',
      description: 'Get details of a specific Performance Analytics indicator including its formula',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id_or_name: { type: 'string', description: 'Indicator sys_id or name' },
        },
        required: ['sys_id_or_name'],
      },
    },
    {
      name: 'get_pa_scorecard',
      description:
        'Get the latest score of a PA indicator with the previous score and the trend. With a breakdown it returns the latest score of every element instead. For values over time use get_pa_time_series. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          indicator_sys_id: { type: 'string', description: 'PA indicator sys_id' },
          breakdown_sys_id: {
            type: 'string',
            description: 'Breakdown sys_id for a score per element, or one breakdown element sys_id for only that element',
          },
          period: {
            type: 'string',
            description: 'Time period: last_7_days, last_30_days, last_quarter or last_year (default: the latest scores, whatever their age)',
          },
          include_scores: { type: 'boolean', description: 'Include individual score records (default false)' },
        },
        required: ['indicator_sys_id'],
      },
    },
    {
      name: 'get_pa_time_series',
      description: 'Get historical time-series data for a PA indicator to identify trends',
      inputSchema: {
        type: 'object',
        properties: {
          indicator_sys_id: { type: 'string', description: 'PA indicator sys_id' },
          start_date: {
            type: 'string',
            description: 'Start date in YYYY-MM-DD format (default: no start)',
          },
          end_date: { type: 'string', description: 'End date in YYYY-MM-DD format (default: no end)' },
          limit: { type: 'number', description: 'Max data points to return (default 100)' },
        },
        required: ['indicator_sys_id'],
      },
    },
    {
      name: 'list_pa_breakdowns',
      description: 'List PA breakdowns (dimensions) available for segmenting indicator data',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search breakdowns by name' },
          limit: { type: 'number', description: 'Max records to return (default 25)' },
        },
        required: [],
      },
    },
    // ── Dashboards ───────────────────────────────────────────────────────────
    {
      name: 'list_pa_dashboards',
      description: 'List dashboards: Core UI (legacy) Performance Analytics dashboards (pa_dashboards) and Platform Analytics dashboards (par_dashboard, the current dashboard type since Australia). Each record has a source field: "legacy" or "platform"',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search dashboards by name' },
          source: { type: 'string', enum: ['all', 'legacy', 'platform'], description: 'Which dashboards: all (default), legacy (Core UI pa_dashboards) or platform (Platform Analytics par_dashboard)' },
          limit: { type: 'number', description: 'Max records to return per source (default 25)' },
        },
        required: [],
      },
    },
    {
      name: 'get_pa_dashboard',
      description: 'Get details of a dashboard. Looks in Core UI (legacy) pa_dashboards first, then Platform Analytics par_dashboard. Platform dashboards include their tabs, widgets, permissions and workspace visibility. The result has a source field: "legacy" or "platform"',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id_or_name: { type: 'string', description: 'Dashboard sys_id or name' },
          source: { type: 'string', enum: ['auto', 'legacy', 'platform'], description: 'Where to look: auto (default, legacy then platform), legacy or platform' },
        },
        required: ['sys_id_or_name'],
      },
    },
    {
      name: 'get_dashboard_migration_status',
      description: 'Show progress of moving legacy Core UI dashboards (pa_dashboards) to Platform Analytics (par_dashboard): totals, readiness, Migration Center logs, and active legacy dashboards with and without a new version. Dashboards are partly matched by name. To just list dashboards use list_pa_dashboards. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          limit: { type: 'number', description: 'Max dashboards per section (default 25, max 200)' },
        },
        required: [],
      },
    },
    {
      name: 'list_homepages',
      description: 'List homepage dashboards (CMS content pages used as homepages)',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search by title' },
          limit: { type: 'number', description: 'Max records to return (default 25)' },
        },
        required: [],
      },
    },
    // ── PA Jobs ──────────────────────────────────────────────────────────────
    {
      name: 'list_pa_jobs',
      description: 'List Performance Analytics data collection jobs and their schedules',
      inputSchema: {
        type: 'object',
        properties: {
          active: { type: 'boolean', description: 'Filter to active jobs only (default true)' },
          query: { type: 'string', description: 'Search by name' },
          limit: { type: 'number', description: 'Max records to return (default 25)' },
        },
        required: [],
      },
    },
    {
      name: 'get_pa_job',
      description: 'Get a Performance Analytics data collection job (sysauto_pa) with the indicators it collects (pa_job_indicators, up to 200). Returns the job fields, the indicator list and the indicator count. Use list_pa_jobs to find job sys_ids and get_pa_indicator for an indicator\'s details. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'sys_id of the PA job (sysauto_pa), from list_pa_jobs' },
        },
        required: ['sys_id'],
      },
    },
    // ── Dashboard Management ─────────────────────────────────────────────────
    {
      name: 'create_dashboard',
      description:
        'Create an empty legacy Performance Analytics dashboard (pa_dashboards, Core UI). Add its tabs and widgets in ServiceNow. It does not create a Platform Analytics dashboard, which is where new dashboards belong. To change one use update_dashboard, and for a single saved report create_report. (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Dashboard name' },
          description: { type: 'string', description: 'Short description of the dashboard' },
          roles: {
            type: 'string',
            description: 'Comma-separated roles that can view it (default: no role restriction)',
          },
          active: { type: 'boolean', description: 'Make it active at once (default true)' },
          owner: { type: 'string', description: 'Owner user sys_id (default: the calling user)' },
        },
        required: ['name'],
      },
    },
    {
      name: 'update_dashboard',
      description: 'Update an existing PA dashboard (requires WRITE_ENABLED=true)',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'Dashboard sys_id' },
          fields: {
            type: 'object',
            description: 'Fields to update (name, description, roles, active, etc.)',
          },
        },
        required: ['sys_id', 'fields'],
      },
    },
    // ── PA authoring (indicators & breakdowns) ───────────────────────────────
    {
      name: 'create_pa_indicator',
      description:
        'Create a Performance Analytics (PA) indicator / KPI on `pa_indicators` (requires WRITE_ENABLED=true). ' +
        'Define the source facts table, aggregation and conditions; collect data via a PA job afterward.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Indicator name (e.g. "Open P1 incidents")' },
          description: { type: 'string', description: 'What the indicator measures' },
          facts_table: { type: 'string', description: 'Source/facts table the indicator counts (e.g. "incident"); an indicator source for it is reused or created' },
          indicator_source: { type: 'string', description: 'Optional indicator source (pa_cubes) sys_id; overrides facts_table' },
          aggregate: { type: 'string', description: 'Aggregation function', enum: ['count', 'sum', 'average', 'maximum', 'minimum'] },
          field: { type: 'string', description: 'Field to aggregate (required for sum/average/max/min; ignored for count)' },
          conditions: { type: 'string', description: 'Encoded query on the facts table (e.g. "active=true^priority=1")' },
          unit: { type: 'string', description: 'Unit (pa_units name or sys_id)' },
          direction: { type: 'string', description: 'Desired trend', enum: ['maximize', 'minimize'] },
          active: { type: 'boolean', description: 'Activate immediately (default: true)' },
        },
        required: ['name'],
      },
    },
    {
      name: 'create_pa_breakdown',
      description:
        'Create a Performance Analytics (PA) breakdown on `pa_breakdowns` (requires WRITE_ENABLED=true). ' +
        'Breakdowns slice an indicator by a dimension (e.g. by Assignment group or Category).',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Breakdown name (e.g. "By Assignment group")' },
          description: { type: 'string', description: 'What this breakdown slices by' },
          related_field: { type: 'string', description: 'Optional dotted field path the breakdown maps to (e.g. "assignment_group")' },
          breakdown_source: { type: 'string', description: 'Optional breakdown source (pa_dimensions) sys_id' },
          active: { type: 'boolean', description: 'Activate immediately (default: true)' },
        },
        required: ['name'],
      },
    },
    // ── Data Quality ─────────────────────────────────────────────────────────
    {
      name: 'check_table_completeness',
      description:
        'Measure how often chosen fields are filled in, as a percentage per field, on a sample of one table. 0 and false count as filled in. The answer gives the sample size and how many records match. For server and network adapter CIs use cmdb_health_dashboard, and for the total number of records get_table_record_count. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Table name, e.g. incident or cmdb_ci_server' },
          fields: {
            type: 'string',
            description: 'Comma-separated fields to check, e.g. assigned_to,priority,category',
          },
          query: {
            type: 'string',
            description: 'Encoded query to limit the records, e.g. active=true',
          },
          sample_size: {
            type: 'number',
            description: 'Records to sample (default 100, max 500)',
          },
        },
        required: ['table', 'fields'],
      },
    },
    {
      name: 'get_table_record_count',
      description: 'Get total record count for a ServiceNow table with optional filters',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Table name' },
          query: { type: 'string', description: 'Optional encoded query to count a subset' },
        },
        required: ['table'],
      },
    },
    {
      name: 'compare_record_counts',
      description:
        'Count the records in several tables at once, with an optional query applied to each. Counts are exact, made by ServiceNow. For one table use get_table_record_count, and for counts by group run_aggregate_query. A table that cannot be counted is reported with its error, not as 0. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          tables: {
            type: 'array',
            items: { type: 'string' },
            description: 'Table names, e.g. ["incident", "change_request", "problem"]',
          },
          query: { type: 'string', description: 'Encoded query applied to every table, e.g. active=true (default all records)' },
        },
        required: ['tables'],
      },
    },
  ];
}

export async function executePerformanceToolCall(
  client: ServiceNowClient,
  name: string,
  args: Record<string, any>
): Promise<any> {
  switch (name) {
    // ── PA Indicators ────────────────────────────────────────────────────────
    case 'list_pa_indicators': {
      const parts: string[] = [];
      if (args.query) parts.push(`nameCONTAINS${qv(args.query)}^ORdescriptionCONTAINS${qv(args.query)}`);
      const resp = await client.queryRecords({
        table: 'pa_indicators',
        query: parts.join('^') || '',
        limit: args.limit ?? 50,
        fields: 'sys_id,name,description,unit,direction,sys_updated_on',
      });
      return { ...resp, ...notUsed(args, { active: 'ServiceNow indicators have no active flag, so all are listed.', category: 'ServiceNow indicators have no category. Search with query instead.' }) };
    }
    case 'get_pa_indicator': {
      if (!args.sys_id_or_name) throw new ServiceNowError('sys_id_or_name is required', 'INVALID_REQUEST');
      if (/^[0-9a-f]{32}$/i.test(args.sys_id_or_name)) {
        return await client.getRecord('pa_indicators', args.sys_id_or_name);
      }
      const resp = await client.queryRecords({
        table: 'pa_indicators',
        query: `nameCONTAINS${qv(args.sys_id_or_name)}`,
        limit: 1,
      });
      if (resp.count === 0) throw new ServiceNowError(`PA indicator not found: ${args.sys_id_or_name}`, 'NOT_FOUND');
      return resp.records[0];
    }
    case 'get_pa_scorecard': {
      if (!args.indicator_sys_id) throw new ServiceNowError('indicator_sys_id is required', 'INVALID_REQUEST');
      // Query pa_scores for the indicator's latest data
      const by = args.breakdown_sys_id ? qv(args.breakdown_sys_id) : '';
      // Without this filter the scores of every breakdown element are mixed with the overall score.
      const scoreParts = [`indicator=${qv(args.indicator_sys_id)}`, ...(by ? [`breakdown=${by}^ORelement=${by}`, 'breakdown_level2ISEMPTY'] : ['breakdownISEMPTY'])];
      if (args.period) {
        const days = SCORE_PERIODS[String(args.period).toLowerCase()];
        if (!days) throw new ServiceNowError(`Unknown period "${args.period}". Use one of: ${Object.keys(SCORE_PERIODS).join(', ')}`, 'INVALID_REQUEST');
        scoreParts.push(`start_at>=${scoreDate(new Date(Date.now() - days * 86_400_000).toISOString())}`);
      }
      const page = await client.queryRecords({
        table: 'pa_scores',
        query: scoreParts.join('^'),
        limit: by ? 500 : args.include_scores ? 50 : 5,
        orderBy: '-start_at',
        fields: 'sys_id,indicator,value,start_at,breakdown,element,sys_created_on',
        ...(by ? { displayValue: 'all' as const } : {}),
      });
      const scores = page.records.map((r: any) => ({
        sys_id: refVal(r.sys_id), indicator: refVal(r.indicator), value: refVal(r.value), date: shownDate(refVal(r.start_at)),
        breakdown_element: refVal(r.element) || null, ...(by ? { element_name: refDisp(r.element) || null } : {}), sys_created_on: refVal(r.sys_created_on),
      }));

      // Get indicator metadata
      const indicator = await client.getRecord('pa_indicators', args.indicator_sys_id);

      // A breakdown has one score per element and period, so there is no single current value.
      const perElement = by && scores.some((s) => s.breakdown_element !== args.breakdown_sys_id);
      const dates = [...new Set(scores.map((s) => s.date))];
      const elements = !perElement ? undefined : scores.filter((s) => s.date === dates[0]).map((s) => {
        const before = scores.find((p) => p.date === dates[1] && p.breakdown_element === s.breakdown_element);
        return { element: s.breakdown_element, name: s.element_name, value: s.value, previous_value: before?.value ?? null, trend: scoreTrend(s.value, before?.value) };
      });
      const latestScore = perElement ? undefined : scores[0];
      const prevScore = perElement ? undefined : scores[1];

      return {
        indicator: {
          sys_id: indicator.sys_id,
          name: indicator.name,
          unit: indicator.unit,
          direction: indicator.direction,
        },
        current_value: latestScore?.value ?? 'N/A',
        previous_value: prevScore?.value ?? 'N/A',
        trend: scoreTrend(latestScore?.value, prevScore?.value),
        last_collected: scores[0]?.date ?? 'unknown',
        ...(elements ? { elements, note: `Scores per breakdown element for the latest period.${page.has_more && dates.length < 2 ? ' There are more elements than the 500 scores read.' : ''}` } : {}),
        ...(!scores.length && by ? { note: 'No scores exist for this breakdown or element. Check the sys_id with list_pa_breakdowns.' } : {}),
        scores: args.include_scores ? scores : undefined,
      };
    }
    case 'get_pa_time_series': {
      if (!args.indicator_sys_id) throw new ServiceNowError('indicator_sys_id is required', 'INVALID_REQUEST');
      const parts = [`indicator=${qv(args.indicator_sys_id)}`, 'breakdownISEMPTY'];
      if (args.start_date) parts.push(`start_at>=${qv(scoreDate(args.start_date))}`);
      if (args.end_date) parts.push(`start_at<=${qv(scoreDate(args.end_date))}`);
      const resp = await client.queryRecords({
        table: 'pa_scores',
        query: parts.join('^'),
        limit: args.limit ?? 100,
        orderBy: 'start_at',
        fields: 'sys_id,indicator,value,start_at,sys_created_on',
      });
      return { ...resp, records: resp.records.map(({ start_at: day, ...r }: any) => ({ ...r, date: shownDate(day) })) };
    }
    case 'list_pa_breakdowns': {
      const parts: string[] = [];
      if (args.query) parts.push(`nameCONTAINS${qv(args.query)}`);
      const resp = await client.queryRecords({
        table: 'pa_breakdowns',
        query: parts.join('^') || undefined,
        limit: args.limit ?? 25,
        fields: 'sys_id,name,type,facts_table,field,sys_updated_on',
      });
      return { ...resp, records: named(resp.records, { table: 'facts_table' }) };
    }
    // ── Dashboards ───────────────────────────────────────────────────────────
    case 'list_pa_dashboards': {
      const source = String(args.source || 'all').toLowerCase();
      if (!['all', 'legacy', 'platform'].includes(source)) throw new ServiceNowError('source must be all, legacy or platform', 'INVALID_REQUEST');
      const parts: string[] = [];
      if (args.query) parts.push(`nameCONTAINS${qv(args.query)}`);
      const limit = args.limit ?? 25;
      const out: Record<string, any> = { count: 0, records: [] as any[] };
      if (source !== 'platform') {
        const legacy = await client.queryRecords({
          table: 'pa_dashboards',
          query: parts.join('^') || undefined,
          limit,
          fields: 'sys_id,name,description,sys_updated_on',
        });
        out.records.push(...legacy.records.map((r: any) => ({ ...r, source: 'legacy' })));
        out.legacy_count = legacy.count;
        out.has_more = legacy.has_more ?? false;
        out.count += legacy.count;
      }
      if (source !== 'legacy') {
        try {
          const platform = await client.queryRecords({
            table: 'par_dashboard',
            query: parts.join('^') || undefined,
            limit,
            fields: 'sys_id,name,description,active,sys_updated_on',
          });
          out.records.push(...platform.records.map((r: any) => ({ ...r, source: 'platform' })));
          out.platform_count = platform.count;
          out.has_more = Boolean(out.has_more) || (platform.has_more ?? false);
          out.count += platform.count;
        } catch (err) {
          if (source === 'platform') throw dashboardTableError(err);
          out.platform_note = `Platform Analytics dashboards not read: ${errText(err)}`;
        }
      }
      return out;
    }
    case 'get_pa_dashboard': {
      if (!args.sys_id_or_name) throw new ServiceNowError('sys_id_or_name is required', 'INVALID_REQUEST');
      const source = String(args.source || 'auto').toLowerCase();
      const ref = String(args.sys_id_or_name);
      const isId = /^[0-9a-f]{32}$/i.test(ref);
      let legacyErr: unknown;
      if (source !== 'platform') {
        try {
          if (isId) return { ...(await client.getRecord('pa_dashboards', ref)), source: 'legacy' };
          const resp = await client.queryRecords({ table: 'pa_dashboards', query: `nameCONTAINS${qv(ref)}`, limit: 1 });
          if (resp.count > 0 && resp.records[0]) return { ...resp.records[0], source: 'legacy' };
        } catch (err) {
          legacyErr = err;
        }
        if (source === 'legacy') {
          if (legacyErr) throw legacyErr;
          throw new ServiceNowError(`PA dashboard not found: ${ref}`, 'NOT_FOUND');
        }
      }
      let dash: any;
      try {
        if (isId) dash = await client.getRecord('par_dashboard', ref);
        else {
          const resp = await client.queryRecords({ table: 'par_dashboard', query: `nameCONTAINS${qv(ref)}`, limit: 1 });
          dash = resp.records[0];
        }
      } catch (err) {
        if (legacyErr) throw legacyErr;
        throw dashboardTableError(err);
      }
      if (!dash) throw new ServiceNowError(`PA dashboard not found: ${ref}`, 'NOT_FOUND');
      return { ...dash, source: 'platform', ...(await platformDashboardLayout(client, String(dash.sys_id))) };
    }
    case 'get_dashboard_migration_status':
      return await dashboardMigrationStatus(client, Math.min(Number(args.limit) || 25, 200));
    case 'list_homepages': {
      const parts: string[] = [];
      if (args.query) parts.push(`titleCONTAINS${qv(args.query)}`);
      return await client.queryRecords({
        // Legacy (UI16) homepages are stored as portal pages.
        table: 'sys_portal_page',
        query: parts.join('^') || undefined,
        limit: args.limit ?? 25,
        fields: 'sys_id,title,roles,read_roles,user,view,selectable,sys_updated_on',
      });
    }
    // ── PA Jobs ──────────────────────────────────────────────────────────────
    case 'list_pa_jobs': {
      const parts: string[] = [];
      if (args.active !== false) parts.push('active=true');
      if (args.query) parts.push(`nameCONTAINS${qv(args.query)}`);
      return await client.queryRecords({
        // PA data collection jobs are scheduled jobs of class sysauto_pa.
        table: 'sysauto_pa',
        query: parts.join('^') || '',
        limit: args.limit ?? 25,
        fields: 'sys_id,name,active,run_type,run_time,run_dayofweek,run_dayofmonth,run_period,run_as,collect,description,sys_updated_on',
      });
    }
    case 'get_pa_job': {
      if (!args.sys_id) throw new ServiceNowError('sys_id is required', 'INVALID_REQUEST');
      const job = await client.getRecord('sysauto_pa', args.sys_id);
      const indicators = await client.queryRecords({
        table: 'pa_job_indicators',
        query: `job=${qv(args.sys_id)}`,
        limit: 200,
        fields: 'sys_id,indicator,active,collect',
      }).catch((err: unknown) => ({ count: null, records: [] as any[], error: errText(err) }));
      if (indicators.count === null) {
        return { ...job, indicators: [], indicator_count: null, indicators_note: `The indicators of this job could not be read (pa_job_indicators): ${(indicators as { error: string }).error}` };
      }
      const total = await totalBehind(client, 'pa_job_indicators', `job=${qv(args.sys_id)}`, indicators, 200);
      return { ...job, indicators: indicators.records, indicator_count: total, ...(total !== indicators.count ? { indicators_returned: indicators.count } : {}) };
    }
    // ── Data Quality ─────────────────────────────────────────────────────────
    case 'check_table_completeness': {
      if (!args.table || !args.fields) throw new ServiceNowError('table and fields are required', 'INVALID_REQUEST');
      const fieldList = args.fields.split(',').map((f: string) => f.trim()).filter(Boolean);
      const sampleSize = Math.min(args.sample_size ?? 100, 500);

      const resp = await client.queryRecords({
        table: args.table,
        query: args.query,
        limit: sampleSize,
        fields: fieldList.join(','),
      });

      const totalRecords = resp.count;
      const matching = totalRecords < sampleSize
        ? { count: totalRecords as number | null }
        : await tryCount(client, args.table, args.query);
      const completeness: Record<string, any> = {};

      for (const field of fieldList) {
        const nonEmpty = resp.records.filter((r: any) => {
          const val = r[field];
          return val !== null && val !== undefined && val !== ''; // 0 and false are values
        }).length;
        completeness[field] = {
          non_empty: nonEmpty,
          total: totalRecords,
          completeness_pct: totalRecords > 0 ? ((nonEmpty / totalRecords) * 100).toFixed(1) + '%' : '0%',
        };
      }

      return {
        table: args.table,
        sample_size: totalRecords,
        matching_records: matching.count,
        query: args.query || 'all records',
        field_completeness: completeness,
        note: totalRecords < sampleSize
          ? `Only ${totalRecords} records found (less than requested sample of ${sampleSize})`
          : matching.count === null
            ? `Percentages are for a sample of ${totalRecords} records. ${(matching as { error?: string }).error ?? ''}`.trim()
            : matching.count > totalRecords
              ? `Percentages are for a sample of ${totalRecords} of ${matching.count} matching records.`
              : undefined,
      };
    }
    case 'get_table_record_count': {
      if (!args.table) throw new ServiceNowError('table is required', 'INVALID_REQUEST');
      // The stats API counts on the server. When it refuses, the refusal is the answer: a page of
      // rows says nothing about the total.
      const resp = await client.runAggregateQuery(args.table, '', 'COUNT', args.query);
      const count = resp?.stats?.count ?? resp?.count ?? 'unknown';
      return { table: args.table, query: args.query || 'all records', record_count: count };
    }
    case 'create_dashboard': {
      requireWrite();
      if (!args.name) throw new ServiceNowError('name is required', 'INVALID_REQUEST');
      const data: Record<string, any> = {
        name: args.name,
        active: args.active !== false,
      };
      if (args.description) data.description = args.description;
      if (args.roles) data.roles = args.roles;
      // owner is mandatory on pa_dashboards: default to the calling user.
      if (args.owner) data.owner = args.owner;
      else {
        const me = await client.getCurrentUser().catch(() => ({} as any));
        if (me.user_sys_id) data.owner = me.user_sys_id;
      }
      const result = await client.createRecord('pa_dashboards', data);
      return { ...result, summary: `Created dashboard "${args.name}"` };
    }
    case 'update_dashboard': {
      requireWrite();
      if (!args.sys_id || !args.fields)
        throw new ServiceNowError('sys_id and fields are required', 'INVALID_REQUEST');
      const result = await client.updateRecord('pa_dashboards', args.sys_id, args.fields);
      return { ...result, summary: `Updated dashboard ${args.sys_id}` };
    }
    case 'create_pa_indicator': {
      requireWrite();
      if (!args.name) throw new ServiceNowError('name is required', 'INVALID_REQUEST');
      const { data, indicatorSource } = await buildPaIndicatorPayload(client, args);
      const result = await client.createRecord('pa_indicators', data);
      return {
        ...result,
        ...(indicatorSource ? { indicator_source: indicatorSource.sys_id, indicator_source_created: indicatorSource.created } : {}),
        summary: `Created PA indicator "${args.name}". Run a PA data-collection job to populate scores.`,
      };
    }
    case 'create_pa_breakdown': {
      requireWrite();
      if (!args.name) throw new ServiceNowError('name is required', 'INVALID_REQUEST');
      const data: Record<string, any> = { name: args.name, type: '1' };
      if (args.description) data.description = args.description;
      if (args.related_field) data.field = args.related_field;
      if (args.breakdown_source) data.dimension = args.breakdown_source;
      const result = await client.createRecord('pa_breakdowns', data);
      return { ...result, summary: `Created PA breakdown "${args.name}". Configure its breakdown source/elements in the PA UI if required.` };
    }
    case 'compare_record_counts': {
      if (!args.tables || !Array.isArray(args.tables) || args.tables.length === 0) {
        throw new ServiceNowError('tables must be a non-empty array', 'INVALID_REQUEST');
      }
      const results: Record<string, any> = {};
      for (const table of args.tables) {
        try {
          results[table] = { accessible: true, record_count: await countRecords(client, table, args.query) };
        } catch (err) {
          results[table] = { accessible: false, error: err instanceof Error ? err.message : 'Unknown error' };
        }
      }
      return { query: args.query || 'all records', table_counts: results };
    }
    default:
      return null;
  }
}
