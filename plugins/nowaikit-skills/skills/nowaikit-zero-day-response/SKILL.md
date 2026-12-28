---
name: nowaikit-zero-day-response
description: "Zero-Day Response Report. One named threat from intel to closure: the CVEs and their CISA KEV deadline, every vulnerable item and affected service, remediation tasks, emergency and normal changes, exceptions, the security incident and its notes, with status, links and next actions. Uses the NowAIKit MCP server for live ServiceNow data."
---

# Zero-Day Response Report

This skill needs the NowAIKit connector or the NowAIKit plugin connected to your ServiceNow instance. It works read-only unless the user has enabled writes.

## Inputs

Ask the user for these if they did not give them. Names in square brackets below stand for these inputs.

- **cve**: CVE IDs, comma separated (for example CVE-2026-109618,CVE-2026-109619)
- **threat**: Threat name to match in remediation tasks and security incidents (for example a named exploit from the news)

## NowAIKit tools this skill uses

get_threat_status, get_vulnerability, get_security_incident, get_kev_compliance, cmdb_impact_analysis, create_change_from_remediation_task

## Instructions

**Threat:** [threat] / [cve]

This report tracks one named threat across Vulnerability Response, Change and Security Incident Response, so the security lead, the platform owner and the CISO see the same picture: how exposed we are, what has been done, what is late and what happens next.

## 1. Gather the data (read-only)

1. get_threat_status with the CVE IDs and the threat name: the CVE library entries (KEV flag, CISA due date, EPSS, scores), every vulnerable item, the affected CIs and services, remediation tasks, changes, exception requests and security incidents, each with a link.
2. get_vulnerability on the remediation task (VUL...) for its items and linked changes.
3. get_security_incident on the security incident for its state and work notes.
4. get_kev_compliance for the KEV position across the estate.
5. In an MCP session you may then offer the next actions: create_change_from_remediation_task for an emergency change (it needs writes turned on for the connection and is never run from a report), or update_vulnerability with defer_until for hosts that can't be patched in time.

In direct mode the data below already holds these sections: threat_status, remediation_task, security_incident, kev_compliance, security_dashboard, plus data_coverage, which lists anything that could not be gathered and why.

## 2. Analyse

- Timeline from the dates in the data: KEV due date, first found, incident opened, change windows. Say plainly when the CISA due date has passed.
- Exposure: open items by CI and service, which are internet-facing or business critical if the data says so, and which hosts have a confirmed incident.
- Remediation: task state, each change with its type, state and window, and the hosts each change covers. Flag hosts with no change and items past their target date.
- Incident: state, severity and the latest work notes (containment and eradication steps).
- Exceptions: open deferrals and their expiry.
- Next actions with an owner each, ordered by risk.

## 3. Score

Give one overall score from 0 to 100 on its own line as Score: NN/100, then one line per area as Area score: <area> NN/100. Work the score out from the data like this:
- Remediation progress 40 points (share of items closed), deadline 25 (items past the CISA due date take this down), change coverage 20 (open items covered by an approved or scheduled change), incident handling 15 (incident contained or closed).
Lower the score only for problems the data shows. When a section could not be gathered, say so and leave that area unscored rather than guessing.

## 4. Report

Use these sections, in this order, with sentence-case headings:
1. Executive summary with the score and the deadline
2. Threat and KEV status
3. Exposure by host and service
4. Remediation tasks and changes
5. Security incident
6. Exceptions
7. Findings register
8. Next actions (owner, date)
9. Data coverage

Number each finding with a stable ID made from the area and a number, for example [HIGH] AIG-03 Agents with no execute ACL - ..., and keep the same ID for the same check across runs. Give each finding an effort line (Effort: S (under a day), M (1 to 3 days) or L (more than 3 days)) after its Recommendation line.

Write in plain British English. Quote only numbers that appear in the data. Never invent records, links, scores or counts.

After presenting your analysis, offer to generate a branded PDF, PowerPoint or Word report by calling the generate_report tool with your full analysis.

Give me the zero-day response report for [threat] / [cve].
