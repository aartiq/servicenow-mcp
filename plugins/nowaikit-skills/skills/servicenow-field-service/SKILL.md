---
name: servicenow-field-service
description: Run day-to-day Field Service Management work in ServiceNow with NowAIKit MCP tools. Find work order tasks close to SLA breach, check who has capacity, prepare a technician for a site or asset visit, check parts, diagnose why a task or field is not syncing to the mobile app, and dispatch or update tasks safely. Use for dispatcher, field service manager and FSM admin requests, not for building new FSM configuration.
license: Elastic-2.0
compatibility: Needs the NowAIKit MCP server (nowaikit 5.3 or later) and the Field Service Management plugin on the instance
---

# ServiceNow field service

Use the `fsm_*` tools. If one is not listed, find it with `search_tools` (query "field service"). Every tool answers `not_installed` when Field Service Management is missing: say so and stop, do not fall back to guessing tables.

## Workflow

1. **What is at risk.** `fsm_work_due_soon` (hours, optional assignment_group) lists work order tasks close to SLA breach, already breached, or past their appointment window. Rank by time to breach, then priority.
2. **Who can take it.** `fsm_technician_availability` for the dispatch group or crew: open task count and work scheduled in the window, fewest first. Use `get_on_call_now` for out-of-hours cover. The tool does not check skills or territory, so say that when you propose someone.
3. **Before a visit.** `fsm_asset_visit_history` for the asset (open and past tasks, part requirements, incidents on its CI) and `fsm_site_work` for everything open at the location.
4. **Parts.** `fsm_parts_availability` for the model: stock by stockroom, open requirements, and any shortfall. A task blocked on parts is not fixed by reassigning it.
5. **Mobile problems.** When a technician cannot see a task or a field, run `fsm_mobile_sync_diagnostics` with the task sys_id and the user. Read the offline sync messages, the deny list and the data item conditions it returns before suggesting a fix.
6. **Act.** Propose the moves first. Only after the user agrees, use `fsm_dispatch_task` (assign a technician or crew) or `fsm_update_task_status` (status change, close notes when closing). Both need `WRITE_ENABLED=true`; if writes are off, give the user the list of moves instead.

## Rules
- Never dispatch or change status without the user agreeing to the specific task and person.
- Quote only what the tools return. Do not invent technician skills, territories or stock.
- Price lists and quotes belong to the `servicenow-price-book-change` skill.
