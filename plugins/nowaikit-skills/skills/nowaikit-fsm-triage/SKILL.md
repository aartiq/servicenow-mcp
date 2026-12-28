---
name: nowaikit-fsm-triage
description: "Field Service Triage. Field service dispatch check: work order tasks close to SLA breach or past their window, who has them, who has capacity, parts shortfalls and mobile sync failures, with the actions to take today. Uses the NowAIKit MCP server for live ServiceNow data."
---

# Field Service Triage

This skill needs the NowAIKit connector or the NowAIKit plugin connected to your ServiceNow instance. It works read-only unless the user has enabled writes.

## Inputs

Ask the user for these if they did not give them. Names in square brackets below stand for these inputs.

- **group**: Dispatch or assignment group name (optional)
- **hours**: Look-ahead in hours (default 24)

## NowAIKit tools this skill uses

fsm_work_due_soon, fsm_technician_availability, fsm_site_work, fsm_asset_visit_history, fsm_parts_availability, fsm_mobile_sync_diagnostics, get_on_call_now, fsm_dispatch_task

## Instructions

**Look-ahead:** 24 hours, **Group:** [group]

This is the morning check a dispatcher or field service manager runs: what will breach, who is overloaded, what is blocked on parts or on the mobile app, and what to move first. It reads only. Reassigning work is a separate, confirmed step.

## 1. Gather the data (read-only)

1. fsm_work_due_soon with hours=24 and assignment_group="[group]" for tasks close to SLA breach, already breached, or past their appointment window.
2. fsm_technician_availability with group="[group]" for each technician's open task count and scheduled work.
3. get_on_call_now for that group, so out-of-hours work goes to the person on call.
4. For each at-risk task with an asset: fsm_asset_visit_history (what the technician walks into) and fsm_parts_availability for parts on open part requirements.
5. If a technician reports a task not showing on the device: fsm_mobile_sync_diagnostics with the task sys_id and the user.

In direct mode the data below already holds these sections: due_soon, open_tasks_by_state, open_tasks_by_dispatch_group, technician_availability, parts_shortfall, plus data_coverage, which lists anything that could not be gathered and why.

## 2. Analyse

- Rank at-risk tasks by time to breach, then priority. A breached task with no assignee is the top item.
- Match each at-risk task to a technician with capacity: fewest open tasks, already scheduled near the same location, on shift or on call. Say when the data cannot show skills or territory, and do not assume them.
- Flag tasks blocked on parts (unreserved demand above stock) separately: reassigning them does not help.
- Flag mobile sync failures with the message the platform recorded.
- Never reassign in this step. List the proposed moves; the dispatcher confirms each with fsm_dispatch_task (needs writes turned on for the connection).

## 3. Score

Give one overall score from 0 to 100 on its own line as Score: NN/100, then one line per area as Area score: <area> NN/100. Work the score out from the data like this:
- SLA risk 50 points (breached and due-soon tasks against open volume), assignment coverage 30 (at-risk tasks with an assignee or crew), blockers 20 (parts shortfalls and sync failures).
Lower the score only for problems the data shows. When a section could not be gathered, say so and leave that area unscored rather than guessing.

## 4. Report

Use these sections, in this order, with sentence-case headings:
1. Summary with the score
2. At-risk tasks (ranked)
3. Proposed reassignments
4. Blocked on parts
5. Mobile and sync issues
6. Actions for today
7. Data coverage

Number each finding with a stable ID made from the area and a number, for example [HIGH] AIG-03 Agents with no execute ACL - ..., and keep the same ID for the same check across runs. Give each finding an effort line (Effort: S (under a day), M (1 to 3 days) or L (more than 3 days)) after its Recommendation line.

Write in plain British English. Quote only numbers that appear in the data. Never invent records, links, scores or counts.

After presenting your analysis, offer to generate a branded PDF, PowerPoint or Word report by calling the generate_report tool with your full analysis.

Run a field service triage for [group] for the next 24 hours.
