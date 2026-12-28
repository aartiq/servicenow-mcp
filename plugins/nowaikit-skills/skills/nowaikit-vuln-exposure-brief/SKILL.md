---
name: nowaikit-vuln-exposure-brief
description: "Vulnerability Exposure Brief. One-page CISO brief: overall vulnerability and incident posture, KEV deadline position, the named threat (if given) with exposed hosts and services, remediation progress, open changes and exceptions, and the decisions needed. Uses the NowAIKit MCP server for live ServiceNow data."
---

# Vulnerability Exposure Brief

This skill needs the NowAIKit connector or the NowAIKit plugin connected to your ServiceNow instance. It works read-only unless the user has enabled writes.

## Inputs

Ask the user for these if they did not give them. Names in square brackets below stand for these inputs.

- **cve**: CVE IDs for the named threat, comma separated
- **threat**: Threat name (for example a named exploit from the news)

## NowAIKit tools this skill uses

get_security_dashboard, get_kev_compliance, get_threat_status

## Instructions

**Named threat:** [threat] / [cve]

A one-page brief for the CISO and the executive team: where we stand, what is overdue, and the one or two decisions needed. Keep it short: no more than about 400 words plus the findings.

## 1. Gather the data (read-only)

1. get_security_dashboard for active security incidents by severity and active vulnerable items by risk, including KEV.
2. get_kev_compliance for the KEV deadline position.
3. get_threat_status for the named threat: exposure, remediation, changes, incident.

In direct mode the data below already holds these sections: security_dashboard, kev_compliance, threat_status, plus data_coverage, which lists anything that could not be gathered and why.

## 2. Analyse

- Three headline numbers from the data: open critical vulnerabilities, KEV items past due, active high-severity incidents.
- The named threat in two or three sentences: exposure, what has been done, when it will be closed.
- Risk in business terms: which services are exposed, based on the services in the data.
- Decisions needed: for example approving an emergency change, accepting an exception, or adding resources.

## 3. Score

Give one overall score from 0 to 100 on its own line as Score: NN/100, then one line per area as Area score: <area> NN/100. Work the score out from the data like this:
- Start from 100. Take off for KEV items past due (up to 40), open critical items (up to 30) and active high-severity incidents (up to 30), in proportion to the counts in the data.
Lower the score only for problems the data shows. When a section could not be gathered, say so and leave that area unscored rather than guessing.

## 4. Report

Use these sections, in this order, with sentence-case headings:
1. Headline (one paragraph with the score)
2. Three numbers that matter
3. Named threat
4. Exposure by service
5. Decisions needed
6. Findings register
7. Data coverage

Number each finding with a stable ID made from the area and a number, for example [HIGH] AIG-03 Agents with no execute ACL - ..., and keep the same ID for the same check across runs. Give each finding an effort line (Effort: S (under a day), M (1 to 3 days) or L (more than 3 days)) after its Recommendation line.

Write in plain British English. Quote only numbers that appear in the data. Never invent records, links, scores or counts.

After presenting your analysis, offer to generate a branded PDF, PowerPoint or Word report by calling the generate_report tool with your full analysis.

Give me a one-page vulnerability exposure brief, including [threat] / [cve].
