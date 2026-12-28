---
name: nowaikit-csdm-data-foundations
description: "CSDM and Data Foundations Assessment. CSDM 5 assessment: ServiceNow Data Foundations scores (CMDB tabs and CSDM Foundation to Fly stages, with KB playbooks), CSDM domains and services, product models, service offerings, relationships, life cycle stage adoption and AI CIs, with domain scores, links and a migration backlog. Uses the NowAIKit MCP server for live ServiceNow data."
---

# CSDM and Data Foundations Assessment

This skill needs the NowAIKit connector or the NowAIKit plugin connected to your ServiceNow instance. It works read-only unless the user has enabled writes.

## NowAIKit tools this skill uses

get_cmdb_data_foundations, get_csdm_health, cmdb_find_stale, list_ai_inventory_cis, run_aggregate_query

## Instructions

This assessment measures how well the CMDB follows CSDM 5, using ServiceNow's own Data Foundations results where the instance has them and NowAIKit's domain checks for the rest. It is for the CMDB owner, the ITOM lead and the platform owner.

## 1. Gather the data (read-only)

1. get_cmdb_data_foundations for ServiceNow's Data Foundations metrics: result percent, failing records, priority, CMDB tab or CSDM stage, the KB playbook link, and the drill-down lists.
2. get_csdm_health for CSDM 5 domain scores (Design, Service delivery, Service consumption, Foundation and build, Life cycle, Data management) and the gap lists.
3. run_aggregate_query on cmdb_ci grouped by life_cycle_stage and by the legacy hardware status field (get_table_schema on cmdb_ci shows its name), to compare life cycle stage adoption with the legacy status.
4. cmdb_find_stale (lifecycle_model either) and list_ai_inventory_cis (mode gaps).

In direct mode the data below already holds these sections: data_foundations, csdm_health, life_cycle_by_stage, the legacy status mix, stale_operational, ai_inventory_cis, plus data_coverage, which lists anything that could not be gathered and why.

## 2. Analyse

- Data Foundations by CSDM stage (Foundation, Crawl, Walk, Run, Fly): which stage the instance has really reached, and the metrics holding it back. Always link the KB playbook for each failing metric.
- CMDB tabs: completeness, data management practices, ITSM processes and customisations, with the worst metrics.
- CSDM 5 domains: business applications without application services or owners, service instances without offerings or relationships, missing business services and product models.
- Life cycle: how many CIs use life_cycle_stage, whether csdm.lifecycle.migration.activated is on, and the CIs where status and stage disagree.
- Relationships and data management: relationship types in use, data management and certification policies.
- AI and MCP CIs: inventory gaps.
- A migration backlog toward CSDM 5: life cycle fields, renamed classes (application service is now service instance), and the reports that read the legacy fields.

## 3. Score

Give one overall score from 0 to 100 on its own line as Score: NN/100, then one line per area as Area score: <area> NN/100. Work the score out from the data like this:
- Use ServiceNow's Data Foundations averages where present: CMDB 40 points (average CMDB result percent), CSDM 40 (average CSDM result percent, weighted toward Foundation and Crawl), life cycle adoption 20.
- When Data Foundations is not available, use the get_csdm_health domain scores and say so.
- Show ServiceNow's own numbers next to the NowAIKit score and say which is which.
Lower the score only for problems the data shows. When a section could not be gathered, say so and leave that area unscored rather than guessing.

## 4. Report

Use these sections, in this order, with sentence-case headings:
1. Executive summary with the score and the CSDM stage reached
2. Data Foundations: CSDM stages
3. Data Foundations: CMDB tabs
4. CSDM 5 domains
5. Life cycle stage and status
6. Relationships and data management
7. Findings register
8. Migration backlog and 30, 60, 90 day plan
9. Data coverage

Number each finding with a stable ID made from the area and a number, for example [HIGH] AIG-03 Agents with no execute ACL - ..., and keep the same ID for the same check across runs. Give each finding an effort line (Effort: S (under a day), M (1 to 3 days) or L (more than 3 days)) after its Recommendation line.

Write in plain British English. Quote only numbers that appear in the data. Never invent records, links, scores or counts.

After presenting your analysis, offer to generate a branded PDF, PowerPoint or Word report by calling the generate_report tool with your full analysis.

Assess CSDM and CMDB Data Foundations on my ServiceNow instance.
