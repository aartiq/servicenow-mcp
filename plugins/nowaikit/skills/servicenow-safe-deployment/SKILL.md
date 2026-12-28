---
name: servicenow-safe-deployment
description: Safely build and deploy ServiceNow artifacts (business rules, scripts, flows, catalog items) across instances using NowAIKit MCP tools, with update sets, dry-run previews, and ATF verification. Use when the user asks to deploy, promote, build, or move changes between dev/test/prod.
license: Elastic-2.0
compatibility: Needs the NowAIKit MCP server (nowaikit 5.0 or later)
---

# ServiceNow safe deployment

Orchestrate build, verify and promote through NowAIKit MCP tools. Use `search_tools` to find exact names (e.g. "update set", "run atf", "create business rule").

## Workflow

1. **Capture scope.** Ensure an active update set: `ensure_active_update_set` (or create one). Confirm the target instance with `get_current_instance`. Never assume prod.
2. **Build.** If the team has standards (`get_team_standards`), follow them and quote the rule ID when one applies. Create artifacts (`create_business_rule`, `create_script_include`, `create_flow`, `create_catalog_item` and so on). For raw table writes, preview with `dry_run: true` and show the payload/diff before applying.
3. **Verify.** Write a test for new behaviour that has none (`list_atf_step_types`, then `create_atf_test`). Run ATF: `run_atf_suite` and read results (`get_atf_suite_result`, `get_atf_failure_insight`). Do not promote on failures.
4. **Review the set.** `preview_update_set` lists the changes and `validate_deployment` looks for conflicts. Run `check_team_standards` with the update set when the team has standards. Then close it with `complete_update_set`.
5. **Promote.** Go to the target with `switch_instance` and confirm it with `get_current_instance`. All of these run on the target:
   - `retrieve_update_set` with the sys_id from the source instance. It needs an Update Source on the target. If there is none, give the user the steps from the answer and stop. Never ask for the password.
   - Read the preview it returns, or `get_update_set_preview`. Go through each open problem with the user. They click Accept or Skip in ServiceNow on the link that comes with it, then read the preview again. When the suggestion is "fix first", fix the cause and run `preview_retrieved_update_set` again.
   - **Get a clear yes that names the instance and the update set**, then `commit_retrieved_update_set`. Keep the `local_update_set_id` it returns.
   - If the change turns out wrong, `back_out_update_set` with that id undoes it. Ask first.
6. **Report.** Artifacts created, ATF pass/fail, update set name, the promotion path, the decision on each preview problem, and how to undo the commit.

## Rules
- Scripting writes require `WRITE_ENABLED=true` + `SCRIPTING_ENABLED=true`; ATF needs `ATF_ENABLED=true`. Retrieving, previewing, committing and backing out need them on the target too.
- Always dry-run writes and run ATF before promoting.
- `commit_changeset` and `publish_changeset` only mark a set complete where it was built. They do not move it.
- Treat any instance that is not an explicit dev/test as production. Stop and confirm.
- New development goes in scoped apps (`x_vendor_app`), never global.
- All writes are captured in the NowAIKit audit log.
