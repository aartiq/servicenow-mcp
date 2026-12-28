---
name: nowaikit-kev-compliance-report
description: "KEV Compliance Report. CISA KEV (BOD 22-01) compliance: KEV vulnerable items against their due dates, fixed on time, fixed late, open and overdue, by group and CVE, weekly closures and KEV against non-KEV time to fix, with links. Uses the NowAIKit MCP server for live ServiceNow data."
---

# KEV Compliance Report

This skill needs the NowAIKit connector or the NowAIKit plugin connected to your ServiceNow instance. It works read-only unless the user has enabled writes.

## Inputs

Ask the user for these if they did not give them. Names in square brackets below stand for these inputs.

- **days**: Window for closures and the trend (default 90)

## NowAIKit tools this skill uses

get_kev_compliance, list_vulnerabilities, get_security_dashboard

## Instructions

**Window:** [days] days

This weekly report shows how well the organisation meets the CISA Known Exploited Vulnerabilities deadlines, which groups are behind, and what to chase this week. It is for the vulnerability manager and the CISO.

## 1. Gather the data (read-only)

1. get_kev_compliance for KEV items against their CISA due dates, by group and CVE, weekly closures and average days to close.
2. list_vulnerabilities with kev true and state open for the open KEV items, with links.
3. get_security_dashboard for the wider vulnerability and incident counts.

In direct mode the data below already holds these sections: kev_compliance, open_kev_items, security_dashboard, plus data_coverage, which lists anything that could not be gathered and why.

## 2. Analyse

- Compliance rate (items fixed on time or still within the deadline) and the on-time rate of closed items.
- Overdue KEV items: how many days past due, by group and CVE, with the worst first.
- Trend: weekly closures in the window. Say when there were no closures.
- KEV against non-KEV average days to close, when the data has both.
- Groups to chase, with the items and links.

## 3. Score

Give one overall score from 0 to 100 on its own line as Score: NN/100, then one line per area as Area score: <area> NN/100. Work the score out from the data like this:
- Use the compliance rate from the data as the base score, then take off up to 20 points for items more than 30 days past their due date.
Lower the score only for problems the data shows. When a section could not be gathered, say so and leave that area unscored rather than guessing.

## 4. Report

Use these sections, in this order, with sentence-case headings:
1. Executive summary with the score
2. Compliance at a glance
3. Overdue KEV items
4. By group
5. By CVE
6. Trend
7. Findings register
8. Actions for this week
9. Data coverage

Number each finding with a stable ID made from the area and a number, for example [HIGH] AIG-03 Agents with no execute ACL - ..., and keep the same ID for the same check across runs. Give each finding an effort line (Effort: S (under a day), M (1 to 3 days) or L (more than 3 days)) after its Recommendation line.

Write in plain British English. Quote only numbers that appear in the data. Never invent records, links, scores or counts.

After presenting your analysis, offer to generate a branded PDF, PowerPoint or Word report by calling the generate_report tool with your full analysis.

Give me the KEV compliance report for my ServiceNow instance.
