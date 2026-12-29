# Reporting and analytics guide

This guide covers the main reporting and analytics tools. Reading needs no flag. Creating or running a
scheduled job needs `WRITE_ENABLED=true` and `SCRIPTING_ENABLED=true`. Updating one needs
`WRITE_ENABLED=true`, plus `SCRIPTING_ENABLED=true` if you change its script.

## Tool overview

| Tool | Description | API used | Permission |
|------|-------------|----------|------------|
| `list_reports` | List saved reports | Table API (`sys_report`) | Read |
| `get_report` | Get report definition | Table API | Read |
| `run_aggregate_query` | Record counts per group | Stats API (`/api/now/stats/{table}`) | Read |
| `aggregate_report` | Counts, sums and averages per group | Stats API | Read |
| `trend_query` | Monthly trend data | Stats API (date bucketing) | Read |
| `get_performance_analytics` | PA indicator scores | Scorecards API (`/api/now/pa/scorecards`) | Read |
| `export_report_data` | Structured data export | Table API | Read |
| `get_sys_log` | System log entries | Table API (`syslog`, or `syslog_app_scope` with `app_scope=true`) | Read |
| `list_scheduled_jobs` | Scheduled jobs list | Table API (`sysauto`) | Read |
| `get_scheduled_job` | Get a scheduled job record | Table API (`sysauto`) | Read |
| `create_scheduled_job` | Create a new scheduled script | Table API (`sysauto_script`) | Scripting |
| `update_scheduled_job` | Update schedule or script | Table API (`sysauto`) | Write (Scripting for script changes) |
| `trigger_scheduled_job` | Run the job now | Server-side `gs.executeNow()` | Scripting |
| `list_job_run_history` | Recent runs with run time | Table API (`syslog_transaction`) | Read |
| `get_instance_audit` | Things that go wrong quietly on the instance | Table and Stats API | Read |
| `get_product_usage` | Subscriptions, and what people use | Table and Stats API | Read |

## PDF, PowerPoint and Word reports

`generate_report` turns any skill's analysis into a branded PDF, slide deck or Word document, with a cover page, an
executive summary, severity charts, a findings table and links to your instance. A findings register (CSV
and JSON) is saved next to it.

```
generate_report:
  content: <markdown from any skill>
  format: pdf             # or pptx, or docx
  title: "Instance Health Scan"
  capability: scan-health # optional, used in the filename
# Returns: { success, file_path, size_bytes, format, sections, message }
```

Charts are drawn from findings tagged [CRITICAL], [HIGH], [MEDIUM] or [LOW], as the scan and review skills
write them. Record numbers, system properties, plugin IDs and table names become links to your instance.
Add your own logo with `NOWAIKIT_REPORT_LOGO`, or `--brand-logo` on `nowaikit report`.

To combine several skills into one document, pass `sections` instead of `content`. Each section becomes a
chapter:

```
generate_report:
  format: pdf
  title: "Comprehensive Instance Audit"
  capability: combined-audit
  sections:
    - title: "Instance Health Scan"
      capability: scan-health
      content: <scan-health markdown>
    - title: "Security Posture Audit"
      capability: scan-security
      content: <scan-security markdown>
```

More in [Skills and branded reports](SKILLS_AND_REPORTS.md), including
[reports that run on a schedule](SKILLS_AND_REPORTS.md#scheduled-reports).

## Common use cases

### Incident trend by priority (last 6 months)

```
trend_query:
  table: incident
  date_field: opened_at
  group_by: priority
  periods: 6
```

Returns monthly counts grouped by priority level.

### SLA compliance rate

```
run_aggregate_query:
  table: task_sla
  group_by: has_breached
  aggregate: COUNT
```

Returns the count of breached and compliant SLAs.

### Top teams by open incidents

```
run_aggregate_query:
  table: incident
  group_by: assignment_group
  query: active=true^state!=6
  aggregate: COUNT
```

### Instance audit

`get_instance_audit` runs nine checks: flows that stopped moving, flows that keep failing, certificates, public
pages, people with many roles given directly, admins who no longer sign in, the share of emergency
changes, calls to other systems that fail, and slow pages, scripts and queries. Each
one says `ok`, `attention` or `not_available`, with the records behind it. A table the account can't read is reported
as not available, never as fine.

```
get_instance_audit:
  checks: [stalled_flows, certificates]   # leave out for all nine
  stalled_after_days: 14
  certificate_days: 60
```

`scan-health` and `scan-security` use the same checks.

### What you own and what you use

`get_product_usage` lists subscriptions with their status and end date, the applications people used in the last
months (3 by default, up to 12), and licensed products with no recorded activity. It reads what ServiceNow records on
the instance, so take it as a list of questions for your account team and not as a licence audit.

### Performance Analytics scores

```
get_performance_analytics:
  widget_sys_id: <PA widget sys_id>
  from: 2026-11-22
  to: 2026-12-22
```

Uses the Scorecards API: `GET /api/now/pa/scorecards`.

## Scheduled job workflows

### Create and schedule a script

```
# 1. Create a new daily script job
create_scheduled_job name="Nightly Cleanup" script="gs.info('running');" run_type="daily" run_time="02:00:00"

# 2. Verify the job was created
get_scheduled_job sys_id_or_name="<sys_id>"

# 3. Trigger it now to test
trigger_scheduled_job sys_id="<sys_id>"

# 4. Check execution history
list_job_run_history job_sys_id="<sys_id>"
```

### Update a scheduled job

```
# 1. List all active scheduled jobs
list_scheduled_jobs active=true

# 2. Update the script or schedule
update_scheduled_job sys_id="<sys_id>" fields={script: "// updated script", run_type: "weekly"}
```
