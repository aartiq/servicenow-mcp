---
name: nowaikit-process-insights
description: "Process Insights. Process improvement report from Process Mining (Process Intelligence) projects and findings plus task reassignment, reopen and volume data: top bottlenecks with evidence, automation candidates and a plan. Uses the NowAIKit MCP server for live ServiceNow data."
---

# Process Insights

This skill needs the NowAIKit connector or the NowAIKit plugin connected to your ServiceNow instance. It works read-only unless the user has enabled writes.

## Inputs

Ask the user for these if they did not give them. Names in square brackets below stand for these inputs.

- **table**: Task table to profile (default incident)
- **project**: One Process Mining project (number, name or sys_id)

## NowAIKit tools this skill uses

list_process_mining_projects, get_process_mining_findings, run_aggregate_query, query_records

## Instructions

**Table:** [table], **Project:** [project]

This report turns Process Mining results and task data into a short, evidence-based improvement plan for a process owner or continual improvement manager.

## 1. Gather the data (read-only)

1. list_process_mining_projects for the projects, whether each has been mined, and their finding counts.
2. get_process_mining_findings for automated findings (rework, ping-pong, extra steps, extreme durations) with the KPIs they affect.
3. run_aggregate_query on [table] for the last 90 days: average reassignment and reopen count by assignment group, volume by category and the state mix.
4. query_records on [table] for the most reassigned records (reassignment_count >= 3).

In direct mode the data below already holds these sections: process_mining_projects, process_mining_findings, reassignment_by_group_90d, volume_by_category_90d, state_mix_90d, most_reassigned, plus data_coverage, which lists anything that could not be gathered and why.

## 2. Analyse

- Which projects were never mined or are templates only. Say plainly when Process Mining has no mined results, and base the bottlenecks on the task data instead.
- The top five bottlenecks: groups with the highest average reassignment or reopen counts and enough volume to matter, and the automated findings that point at the same steps.
- Automation candidates: categories with high volume and repeated hand-offs.
- For each bottleneck, the evidence (numbers and record links) and the expected effect of fixing it, in words, without invented percentages.

## 3. Score

Give one overall score from 0 to 100 on its own line as Score: NN/100, then one line per area as Area score: <area> NN/100. Work the score out from the data like this:
- Flow efficiency 40 points (reassignment and reopen against volume), Process Mining adoption 30 (projects mined, findings reviewed), data quality for mining 30 (category and assignment group filled in).
Lower the score only for problems the data shows. When a section could not be gathered, say so and leave that area unscored rather than guessing.

## 4. Report

Use these sections, in this order, with sentence-case headings:
1. Executive summary with the score
2. Process Mining status
3. Top five bottlenecks
4. Automation candidates
5. Findings register
6. Improvement plan (30, 60, 90 days)
7. Data coverage

Number each finding with a stable ID made from the area and a number, for example [HIGH] AIG-03 Agents with no execute ACL - ..., and keep the same ID for the same check across runs. Give each finding an effort line (Effort: S (under a day), M (1 to 3 days) or L (more than 3 days)) after its Recommendation line.

Write in plain British English. Quote only numbers that appear in the data. Never invent records, links, scores or counts.

After presenting your analysis, offer to generate a branded PDF, PowerPoint or Word report by calling the generate_report tool with your full analysis.

Give me a process insights report for [table] on my ServiceNow instance.
