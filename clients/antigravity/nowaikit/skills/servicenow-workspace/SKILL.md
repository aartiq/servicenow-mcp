---
name: servicenow-workspace
description: >-
  Browse, triage and edit ServiceNow records in the NowAIKit workspace view instead of printing record
  tables in chat. Use when the user wants to see, filter, triage or work through lists of incidents,
  changes, problems, requested items, catalog tasks, work orders, assets, CIs, knowledge articles or users.
---

## When to open the workspace

Call the `open_workspace` tool (from the `nowaikit_servicenow` server) whenever the answer is a list of
records the user will want to look through, filter or act on. In the Antigravity App it opens in the side
panel beside the chat, and it is also available full page under Plugins.

- Pass `table` (default `incident`), and `preset` when the request matches one: `active`, `p1p2`,
  `unassigned`, `mine` (assigned to me) or `breaching` (active SLA at 75% or more, not yet breached).
- Pass `query` only for filters the presets do not cover, as a ServiceNow encoded query
  (for example `assignment_group.name=Field Services`). Do not put `ORDERBY` in it.
- After the call, summarise what the workspace shows in one or two sentences using the tool's
  `summary`. Do not repeat the rows as a table in chat.

## When not to

- A single record the user wants to edit: call `open_record_form` with `table` and `sys_id`.
- A count or a breakdown (how many, by group, by priority): use `get_table_record_count` or
  `run_aggregate_query` and answer in text.
- Antigravity CLI and other clients without MCP Apps: `open_workspace` still returns the first page as
  JSON. Answer from it in text and keep it short.

## Safety

The workspace lists records read-only, with the signed-in user's ACLs. Saving a record from the form
needs writes to be enabled on the connection (`WRITE_ENABLED`), and every change is logged. Never try to
work around a permission error. Tell the user which setting controls it.
