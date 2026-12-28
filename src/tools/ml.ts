/**
 * Machine Learning tools: anomaly detection, change risk prediction,
 * incident forecasting, model training, NLU analysis, process optimization.
 *
 * NOTE: Does NOT duplicate existing Now Assist tools (categorize_incident,
 * ai_search, get_pi_models). These ML tools focus on
 * ServiceNow Predictive Intelligence and ML Workbench capabilities.
 *
 * ServiceNow tables: ml_solution, ml_solution_version, sys_cs_conversation
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { notSupported } from '../utils/not-supported.js';
import { fld, qv } from '../utils/query.js';
import { countBy, countRecords, more, queryAll, totalBehind } from '../utils/counts.js';
import { isScriptingEnabled, requireWrite } from '../utils/permissions.js';

/** Most records read for an average or a deviation. Beyond this the answer says it is a sample. */
const MAX_SAMPLE = 10_000;

export function getMlToolDefinitions() {
  return [
    {
      name: 'ml_predict_change_risk',
      description: 'Give a rough risk for a change from the share of similar past changes (same type and category) that were rated High. With change_sys_id it uses that change and also returns its stored risk, impact and conflict status. No trained model is used, and without rated history the answer is unknown. Use change_readiness for a check before approval. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          change_sys_id: { type: 'string', description: 'Change sys_id. When set, type and category are ignored' },
          type: { type: 'string', description: 'normal (default), standard or emergency' },
          category: { type: 'string', description: 'Change category value (default any category)' },
        },
        required: [],
      },
    },
    {
      name: 'ml_detect_anomalies',
      description: 'Find records whose value in one numeric field is far from the average (by standard deviations) over a period. Blank values are left out. It reads up to the newest 10,000 records and says when that is only a sample. A statistical check, no trained model. Use visualize_trend for volume over time. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Table to analyze (e.g. incident, sn_agent_alert)' },
          field: { type: 'string', description: 'Numeric field to analyse (e.g. priority, reassignment_count)' },
          days: { type: 'number', description: 'Look-back period in days (default 30)' },
          threshold: { type: 'number', description: 'Standard deviations for anomaly threshold (default 2)' },
        },
        required: ['table', 'field'],
      },
    },
    {
      name: 'ml_forecast_incidents',
      description: 'Estimate incident volume for the next N days from the average daily rate of the last 60 days, with a range of plus or minus 30 percent. It is simple arithmetic, not a trained model, and ignores trend and season. Use visualize_trend for the daily counts. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          days_ahead: { type: 'number', description: 'Days to forecast (default 7)' },
          category: { type: 'string', description: 'Only this category value, e.g. network' },
          priority: { type: 'string', description: 'Only this priority value, 1 to 5' },
        },
        required: [],
      },
    },
    {
      name: 'ml_train_incident_classifier',
      description: 'Start training of the Predictive Intelligence classification solution on incident, or the solution you name. It finds the solution definition and submits a training job through the server-side sn_ml API, which needs SCRIPTING_ENABLED=true; without it you get the solution and how to train it in the UI. dry_run only resolves the solution. Use ml_auto_categorize to classify incidents and ml_model_training_history for past training runs. Requires WRITE_ENABLED=true.',
      inputSchema: {
        type: 'object',
        properties: {
          solution_name: { type: 'string', description: 'ML solution name (default auto-detect)' },
          dry_run: { type: 'boolean', description: 'Resolve the solution definition without submitting a training job (default false)' },
        },
        required: [],
      },
    },
    {
      name: 'ml_train_change_risk',
      description: 'Start training of the Predictive Intelligence classification solution on change_request, or the solution you name. It finds the solution definition and submits a training job through the server-side sn_ml API, which needs SCRIPTING_ENABLED=true; without it you get the solution and how to train it in the UI. dry_run only resolves the solution. Use ml_predict_change_risk to score a change and ml_model_training_history for past training runs. Requires WRITE_ENABLED=true.',
      inputSchema: {
        type: 'object',
        properties: {
          solution_name: { type: 'string', description: 'ML solution name (default auto-detect)' },
          dry_run: { type: 'boolean', description: 'Resolve the solution definition without submitting a training job (default false)' },
        },
        required: [],
      },
    },
    {
      name: 'ml_train_anomaly_detector',
      description: 'Not supported: this does not train an anomaly detector and changes nothing. ServiceNow has no API for it, so the result is status "not_supported" with what to do instead: ml_detect_anomalies to look for outliers in existing data now, or ML Workbench / Health Log Analytics to configure a model.',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Target table for anomaly detection' },
          field: { type: 'string', description: 'Numeric field to train on' },
        },
        required: ['table', 'field'],
      },
    },
    {
      name: 'ml_evaluate_model',
      description: 'Get accuracy, training status, and metrics for a trained ML solution',
      inputSchema: {
        type: 'object',
        properties: {
          model_sys_id: { type: 'string', description: 'ML solution sys_id' },
        },
        required: ['model_sys_id'],
      },
    },
    {
      name: 'ml_model_training_history',
      description: 'Get training run history and accuracy trends for an ML solution over time',
      inputSchema: {
        type: 'object',
        properties: {
          model_sys_id: { type: 'string', description: 'ML solution sys_id' },
          days: { type: 'number', description: 'Look-back period (default 90)' },
        },
        required: ['model_sys_id'],
      },
    },
    {
      name: 'ml_virtual_agent_nlu',
      description: 'Show how many Virtual Agent conversations (sys_cs_conversation) finished as completed or resolved in a period, with the completion rate and the count per state. It does not measure NLU accuracy or fallbacks. For the conversations use list_va_conversations. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          topic_sys_id: { type: 'string', description: 'Topic sys_id, from list_va_topics_full (default all topics)' },
          days: { type: 'number', description: 'Look-back period in days (default 30)' },
        },
        required: [],
      },
    },
    {
      name: 'ml_process_optimization',
      description: 'Average resolution time and reassignments of the resolved records (state 6 or 7) of a task table over a period, with a bottleneck level based on reassignments. Averages use up to the newest 10,000 records and say when that is only a sample. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Process table to analyse (e.g. incident, change_request, sc_task)' },
          days: { type: 'number', description: 'Analysis period (default 90)' },
        },
        required: ['table'],
      },
    },
    {
      name: 'ml_similar_incidents',
      description:
        'Find similar past incidents using keyword-based matching. Provide either an incident sys_id ' +
        '(to find similar incidents) or a short_description (for free-text matching). ' +
        'Returns resolved incidents ranked by keyword match count.',
      inputSchema: {
        type: 'object',
        properties: {
          incident_sys_id: { type: 'string', description: 'Sys_id of an existing incident to find similar ones for' },
          short_description: { type: 'string', description: 'Free-text description to match against (required if no sys_id)' },
          limit: { type: 'number', description: 'Max results to return (default 10)' },
        },
        required: [],
      },
    },
    {
      name: 'ml_auto_categorize',
      description:
        'Auto-categorize a record based on its description by analysing resolved records of the same table. ' +
        'Queries the last 500 resolved records, groups by category, and matches input keywords to suggest a category.',
      inputSchema: {
        type: 'object',
        properties: {
          short_description: { type: 'string', description: 'Short description of the record to categorize' },
          description: { type: 'string', description: 'Full description (optional, improves accuracy)' },
          table: { type: 'string', description: 'Table to analyse (default "incident")' },
        },
        required: ['short_description'],
      },
    },
  ];
}

export async function executeMlToolCall(
  client: ServiceNowClient,
  name: string,
  args: Record<string, any>
): Promise<any> {
  switch (name) {
    case 'ml_predict_change_risk': {
      const plain = (v: any): string => String((v && typeof v === 'object' ? v.value : v) ?? '');
      let own: Record<string, any> = {};
      let type = String(args.type || 'normal');
      let category = String(args.category || '');
      if (args.change_sys_id) {
        const change = await client.getRecord('change_request', args.change_sys_id);
        own = { change: args.change_sys_id, risk: change.risk || 'unknown', risk_value: change.risk_value, impact: change.impact, conflict_status: change.conflict_status };
        type = plain(change.type) || type;
        category = plain(change.category);
      }
      // change_request.risk: 2 High, 3 Moderate, 4 Low (1 is Very High where it is still used). State 4 is Canceled.
      const query = [`type=${qv(type)}`, category && `category=${qv(category)}`, 'state!=4', args.change_sys_id && `sys_id!=${qv(args.change_sys_id)}`].filter(Boolean).join('^');
      const byRisk = await countBy(client, 'change_request', 'risk', query);
      const withRisk = (...values: string[]) => byRisk.filter((r) => values.includes(r.value.toLowerCase())).reduce((n, r) => n + r.count, 0);
      const total = byRisk.reduce((n, r) => n + r.count, 0);
      const rated = total - withRisk('');
      const highRisk = withRisk('1', '2', 'high');
      const share = rated ? highRisk / rated : null;
      return {
        ...own,
        prediction_method: 'historical_analysis',
        compared_with: { type, category: category || 'any' },
        total_similar_changes: total,
        similar_changes_with_risk: rated,
        high_risk_changes: highRisk,
        high_risk_rate: share === null ? 'N/A' : `${Math.round(share * 100)}%`,
        predicted_risk: share === null ? 'unknown' : share > 0.3 ? 'high' : share > 0.1 ? 'moderate' : 'low',
        ...(share === null ? { note: 'No similar change with a risk value was found, so no risk can be predicted.' } : {}),
      };
    }

    case 'ml_detect_anomalies': {
      if (!args.table || !args.field) throw new ServiceNowError('table and field are required', 'INVALID_REQUEST');
      const days = args.days || 30;
      const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 19).replace('T', ' ');
      const query = `sys_created_on>=${since}`;
      // Newest first, so a sample is the most recent part of the period.
      const { records, truncated } = await queryAll(client, { table: args.table, query: `${query}^ORDERBYDESCsys_created_on`, fields: `sys_id,${fld(args.field, 'field')},sys_created_on` }, MAX_SAMPLE);
      const total = truncated ? await totalBehind(client, args.table, query, { count: records.length, has_more: true }, MAX_SAMPLE) : records.length;
      // A blank or text value is not a zero: leave it out.
      const measured = records.map((r: any) => ({ r, v: parseFloat(r[args.field]) })).filter((m) => Number.isFinite(m.v));
      const n = measured.length;
      const mean = n ? measured.reduce((a, m) => a + m.v, 0) / n : 0;
      const stdDev = n ? Math.sqrt(measured.reduce((sum, m) => sum + Math.pow(m.v - mean, 2), 0) / n) : 0;
      const threshold = args.threshold || 2;
      const anomalies = measured.filter((m) => Math.abs(m.v - mean) > threshold * stdDev).map((m) => m.r);
      const notes = [
        truncated && `Based on a sample: the newest ${records.length} records of the period.`,
        !n && `No record of the period has a number in ${args.field}, so there is nothing to compare.`,
      ].filter(Boolean);
      return {
        period_days: days, total_records: total, records_checked: records.length, records_with_value: n,
        mean: n ? Math.round(mean * 100) / 100 : null, std_dev: n ? Math.round(stdDev * 100) / 100 : null, threshold_sigma: threshold,
        anomaly_count: anomalies.length, anomalies: anomalies.slice(0, 20),
        ...(notes.length ? { note: notes.join(' ') } : {}),
      };
    }

    case 'ml_forecast_incidents': {
      const lookback = 60;
      const daysAhead = args.days_ahead || 7;
      const since = new Date(Date.now() - lookback * 86400000).toISOString().slice(0, 19).replace('T', ' ');
      let query = `sys_created_on>=${since}`;
      if (args.category) query += `^category=${qv(args.category)}`;
      if (args.priority) query += `^priority=${qv(args.priority)}`;
      const total = await countRecords(client, 'incident', query);
      const dailyRate = total / lookback;
      return { historical_period_days: lookback, total_incidents: total, avg_daily_rate: Math.round(dailyRate * 10) / 10, forecast_days: daysAhead, forecast_total: Math.round(dailyRate * daysAhead), forecast_range: { low: Math.round(dailyRate * daysAhead * 0.7), high: Math.round(dailyRate * daysAhead * 1.3) } };
    }

    case 'ml_train_incident_classifier':
    case 'ml_train_change_risk': {
      requireWrite();
      const table = name === 'ml_train_incident_classifier' ? 'incident' : 'change_request';
      // Trainable Predictive Intelligence solutions are defined in ml_capability_definition_base
      // (classification subclass); ml_solution rows are the trained versions.
      const query = args.solution_name
        ? `solution_name=${qv(args.solution_name)}^ORsolution_label=${qv(args.solution_name)}`
        : `sys_class_name=ml_capability_definition_classification^table=${qv(table)}^ORDERBYDESCactive`;
      const defs = await client.queryRecords({ table: 'ml_capability_definition_base', query, limit: 1, fields: 'sys_id,solution_name,solution_label,sys_class_name,table,active' });
      if (defs.count === 0) {
        return { error: `No ${args.solution_name ? `ML solution "${args.solution_name}"` : `classification solution on ${table}`} found. Create one in Predictive Intelligence first.` };
      }
      const def: any = defs.records[0];
      const solution = { sys_id: def.sys_id, solution_name: def.solution_name, label: def.solution_label, table: def.table, active: def.active };
      if (args.dry_run) return { action: 'dry_run', solution };
      // There is no REST endpoint for training; the supported path is the sn_ml server API.
      if (!isScriptingEnabled()) {
        return { action: 'training_not_submitted', solution, error: 'Training uses the server-side sn_ml API, so it needs SCRIPTING_ENABLED=true (or train it from Predictive Intelligence > Solution Definitions).' };
      }
      const store = def.sys_class_name === 'ml_capability_definition_regression' ? 'RegressionSolutionStore'
        : def.sys_class_name === 'ml_capability_definition_similarity' ? 'SimilaritySolutionStore'
        : def.sys_class_name === 'ml_capability_definition_cluster' ? 'ClusteringSolutionStore'
        : 'ClassificationSolutionStore';
      const script =
        `var sol = sn_ml.${store}.get(${JSON.stringify(String(def.solution_name))});\n` +
        `if (!sol) return { error: 'Solution not found in sn_ml store' };\n` +
        `var job = sol.submitTrainingJob();\n` +
        `return { version: '' + (job && job.getVersionNumber ? job.getVersionNumber() : ''), status: '' + (job && job.getStatus ? job.getStatus() : '') };`;
      try {
        const exec = await client.executeScript(script);
        if (exec?.ok === false || exec?.result?.error) {
          return { action: 'training_failed', solution, error: exec?.error || exec?.result?.error };
        }
        return { action: 'training_triggered', solution, job: exec?.result ?? exec?.output };
      } catch (err) {
        return { action: 'training_failed', solution, error: err instanceof Error ? err.message : String(err) };
      }
    }

    case 'ml_train_anomaly_detector': {
      if (!args.table || !args.field) throw new ServiceNowError('table and field are required', 'INVALID_REQUEST');
      // Anomaly detection models are configured in ML Workbench / Health Log Analytics, not over REST.
      return notSupported(
        'ml_train_anomaly_detector',
        'ServiceNow has no API for training an anomaly detector',
        [
          'ml_detect_anomalies to look for outliers in the existing data right now (a statistical check, no model).',
          'Configure an anomaly detection model in ML Workbench or Health Log Analytics on the instance.',
        ],
        { table: args.table, field: args.field },
      );
    }

    case 'ml_evaluate_model': {
      if (!args.model_sys_id) throw new ServiceNowError('model_sys_id is required', 'INVALID_REQUEST');
      // Accept an ml_solution sys_id, or a solution definition sys_id (then use its latest trained solution).
      const SOLUTION_FIELDS = 'sys_id,solution_name,capability,state,active,version,solution_precision,solution_recall,solution_coverage,row_count,class_count,table,output_field,last_activated_date,sys_updated_on,solution_definition,ml_capability_definition';
      let model: any;
      try {
        model = await client.getRecord('ml_solution', args.model_sys_id, SOLUTION_FIELDS);
      } catch (e) {
        if (!(e instanceof ServiceNowError) || e.code !== 'NOT_FOUND') throw e;
        const latest = await client.queryRecords({
          table: 'ml_solution',
          query: `ml_capability_definition=${qv(args.model_sys_id)}^ORsolution_definition=${qv(args.model_sys_id)}^ORDERBYDESCsys_created_on`,
          limit: 1,
          fields: SOLUTION_FIELDS,
        });
        if (!latest.count) throw new ServiceNowError(`ML solution not found: ${args.model_sys_id}`, 'NOT_FOUND');
        model = latest.records[0];
      }
      const ref = (v: any) => (v && typeof v === 'object' ? v.value : v);
      return {
        sys_id: model.sys_id,
        name: model.solution_name,
        type: model.capability,
        version: model.version,
        training_status: model.state,
        accuracy: model.solution_precision,
        precision: model.solution_precision,
        recall: model.solution_recall,
        coverage: model.solution_coverage,
        class_count: model.class_count,
        table: model.table,
        output_field: model.output_field,
        last_trained: model.sys_updated_on,
        last_activated: model.last_activated_date,
        total_records_trained: model.row_count,
        active: model.active,
        solution_definition: ref(model.ml_capability_definition) || ref(model.solution_definition),
      };
    }

    case 'ml_model_training_history': {
      if (!args.model_sys_id) throw new ServiceNowError('model_sys_id is required', 'INVALID_REQUEST');
      const days = args.days || 90;
      const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 19).replace('T', ' ');
      // Each training run creates a new ml_solution version sharing the same solution_name
      // (and solution definition). Accept either an ml_solution or an ml_solution_definition sys_id.
      let match = `solution_definition=${qv(args.model_sys_id)}`;
      try {
        const model = await client.getRecord('ml_solution', args.model_sys_id, 'solution_name');
        if ((model as any).solution_name) match = `solution_name=${(model as any).solution_name}`;
      } catch { /* not an ml_solution sys_id: treat it as a solution definition */ }
      const runs = await client.queryRecords({
        table: 'ml_solution',
        query: `${match}^sys_created_on>=${since}`,
        limit: 50,
        orderBy: '-sys_created_on',
        fields: 'sys_id,solution_name,version,state,active,solution_precision,solution_recall,solution_coverage,row_count,sys_created_on',
      });
      const training_runs = runs.records.map((r: any) => ({ ...r, accuracy: r.solution_precision, training_status: r.state }));
      return { model_sys_id: args.model_sys_id, period_days: days, training_runs };
    }

    case 'ml_virtual_agent_nlu': {
      const days = args.days || 30;
      const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 19).replace('T', ' ');
      let query = `sys_created_on>=${since}`;
      if (args.topic_sys_id) query += `^topic=${qv(args.topic_sys_id)}`;
      const byState = await countBy(client, 'sys_cs_conversation', 'state', query);
      const total = byState.reduce((n, r) => n + r.count, 0);
      const completed = byState.filter((r) => /complete|resolved/i.test(`${r.value} ${r.label}`) && !/incomplete/i.test(`${r.value} ${r.label}`)).reduce((n, r) => n + r.count, 0);
      return {
        period_days: days, total_conversations: total, completed, completion_rate: total > 0 ? `${Math.round((completed / total) * 100)}%` : 'N/A',
        by_state: Object.fromEntries(byState.map((r) => [r.label || r.value || '(empty)', r.count])),
      };
    }

    case 'ml_process_optimization': {
      if (!args.table) throw new ServiceNowError('table is required', 'INVALID_REQUEST');
      const days = args.days || 90;
      const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 19).replace('T', ' ');
      const query = `sys_created_on>=${since}^stateIN6,7`;
      const { records, truncated } = await queryAll(client, { table: args.table, query: `${query}^ORDERBYDESCsys_created_on`, fields: 'sys_id,reassignment_count,sys_created_on,resolved_at,assignment_group,priority' }, MAX_SAMPLE);
      const total = truncated ? await totalBehind(client, args.table, query, { count: records.length, has_more: true }, MAX_SAMPLE) : records.length;
      const durations = records.map((r: any) => (new Date(r.resolved_at).getTime() - new Date(r.sys_created_on).getTime()) / 3600000).filter((d: number) => d > 0);
      const reassigned = records.map((r: any) => parseInt(r.reassignment_count)).filter((x: number) => Number.isFinite(x));
      const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
      const round = (x: number | null) => (x === null ? null : Math.round(x * 10) / 10);
      const avgReassign = avg(reassigned);
      return {
        table: args.table, period_days: days, resolved_records: total, records_checked: records.length,
        avg_resolution_hours: round(avg(durations)), avg_reassignments: round(avgReassign),
        bottleneck_indicator: avgReassign === null ? 'UNKNOWN' : avgReassign > 2 ? 'HIGH' : avgReassign > 1 ? 'MODERATE' : 'LOW',
        ...(truncated ? { note: `The averages are based on a sample: the newest ${records.length} resolved records of the period.` } : {}),
      };
    }

    case 'ml_similar_incidents': {
      const limit = args.limit || 10;
      let description = args.short_description || '';

      // If sys_id provided, fetch the incident's short_description first
      if (args.incident_sys_id) {
        const incident = await client.getRecord('incident', args.incident_sys_id);
        description = incident.short_description || description;
      }

      if (!description) {
        throw new ServiceNowError('Either incident_sys_id or short_description is required', 'INVALID_REQUEST');
      }

      // Tokenize into keywords (remove stop words and short tokens)
      const stopWords = new Set(['the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'could', 'should', 'may', 'might', 'can', 'shall', 'to', 'of', 'in', 'for', 'on', 'with', 'at', 'by', 'from', 'as', 'into', 'through', 'during', 'before', 'after', 'above', 'below', 'between', 'out', 'off', 'over', 'under', 'again', 'further', 'then', 'once', 'and', 'but', 'or', 'nor', 'not', 'no', 'so', 'if', 'it', 'its', 'this', 'that', 'these', 'those', 'i', 'me', 'my', 'we', 'our', 'you', 'your', 'he', 'she', 'they', 'them', 'their']);
      const keywords = description
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w: string) => w.length > 2 && !stopWords.has(w));

      if (keywords.length === 0) {
        return { error: 'Could not extract meaningful keywords from the description' };
      }

      // Build LIKE query for each keyword (up to 5 keywords to avoid query overload)
      const topKeywords = keywords.slice(0, 5);
      const likeConditions = topKeywords.map((kw: string) => `short_descriptionLIKE${qv(kw)}`).join('^OR');
      // Each ^OR joins the condition right before it, so this reads: resolved AND (any keyword).
      const query = `stateIN6,7^${likeConditions}`;

      const resp = await client.queryRecords({
        table: 'incident',
        query,
        limit: 200,
        fields: 'sys_id,number,short_description,category,priority,resolved_at,resolution_code,close_notes',
      });

      // Rank by keyword match count
      const ranked = resp.records
        .map((r: any) => {
          const desc = (r.short_description || '').toLowerCase();
          const matchCount = topKeywords.filter((kw: string) => desc.includes(kw)).length;
          return { ...r, _match_score: matchCount };
        })
        .sort((a: any, b: any) => b._match_score - a._match_score)
        .slice(0, limit);

      return {
        source_description: description,
        keywords_used: topKeywords,
        total_candidates: await totalBehind(client, 'incident', query, resp, 200),
        candidates_ranked: resp.count,
        similar_incidents: ranked,
        ...(resp.has_more ? { note: `Only ${resp.count} candidates were ranked, so a closer match may exist.` } : {}),
      };
    }

    case 'ml_auto_categorize': {
      const shortDesc = args.short_description;
      if (!shortDesc) throw new ServiceNowError('short_description is required', 'INVALID_REQUEST');
      const table = args.table || 'incident';
      const fullText = `${shortDesc} ${args.description || ''}`.toLowerCase();

      // Tokenize input
      const stopWords = new Set(['the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'could', 'should', 'to', 'of', 'in', 'for', 'on', 'with', 'at', 'by', 'from', 'as', 'and', 'but', 'or', 'not', 'no', 'it', 'its', 'this', 'that', 'i', 'me', 'my', 'we', 'you', 'your', 'they', 'them', 'their']);
      const inputKeywords = fullText
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w: string) => w.length > 2 && !stopWords.has(w));

      // Query last 500 resolved records with categories
      const resp = await client.queryRecords({
        table,
        query: 'stateIN6,7^categoryISNOTEMPTY^ORDERBYDESCsys_created_on',
        limit: 500,
        fields: 'short_description,category,subcategory',
      });

      if (resp.count === 0) {
        return { error: `No resolved records with categories found in ${table}` };
      }

      // Build category -> keyword frequency map
      const categoryData: Record<string, { count: number; keywords: Record<string, number> }> = {};
      for (const r of resp.records as any[]) {
        const cat = r.category;
        if (!cat) continue;
        if (!categoryData[cat]) categoryData[cat] = { count: 0, keywords: {} };
        categoryData[cat].count++;
        const words = (r.short_description || '')
          .toLowerCase()
          .replace(/[^a-z0-9\s]/g, ' ')
          .split(/\s+/)
          .filter((w: string) => w.length > 2 && !stopWords.has(w));
        for (const w of words) {
          categoryData[cat].keywords[w] = (categoryData[cat].keywords[w] || 0) + 1;
        }
      }

      // Score each category by matching input keywords
      const scored = Object.entries(categoryData).map(([category, data]) => {
        let score = 0;
        for (const kw of inputKeywords) {
          if (data.keywords[kw]) {
            score += data.keywords[kw];
          }
        }
        return { category, score, record_count: data.count };
      })
        .filter(c => c.score > 0)
        .sort((a, b) => b.score - a.score);

      const topCategory = scored.length > 0 ? scored[0] : null;

      return {
        table,
        input: shortDesc,
        keywords_extracted: inputKeywords.slice(0, 10),
        total_resolved_analysed: resp.count, ...more(resp),
        suggested_category: topCategory ? topCategory.category : 'unknown',
        confidence: topCategory ? (topCategory.score > 10 ? 'high' : topCategory.score > 3 ? 'medium' : 'low') : 'none',
        top_categories: scored.slice(0, 5),
      };
    }

    default:
      return null;
  }
}
