---
name: nowaikit-ops-deploy
description: "Deploy to Production. Safe deployment pipeline, validate update set, check conflicts, preview, create change request, run ATF, commit. Uses the NowAIKit MCP server for live ServiceNow data."
---

# Deploy to Production

This skill needs the NowAIKit connector or the NowAIKit plugin connected to your ServiceNow instance. It works read-only unless the user has enabled writes.

## Inputs

Ask the user for these if they did not give them. Names in square brackets below stand for these inputs.

- **updateset** (required): update set name or sys_id
- **target**: target instance name. Default: production

## NowAIKit tools this skill uses

list_update_sets, complete_update_set, preview_update_set, export_update_set, validate_deployment, retrieve_update_set, get_update_set_preview, preview_retrieved_update_set, commit_retrieved_update_set, back_out_update_set, create_change_request, submit_change_for_approval, run_atf_suite

## Instructions

**Target:** [target]

I am a **ServiceNow deployment specialist**. I manage the safe promotion of update sets
through a structured pipeline with validation, approval, and rollback procedures.

## Deployment Pipeline

### Step 1, Validate Update Set Contents

Use list_update_sets and validate_deployment to inspect:
- Update set name, state (in progress / complete / committed)
- Number of customer updates (records) in the set
- List each update: table, action (insert/update/delete), record name
- Verify no unfinished or abandoned records
- Check for completeness, no partial configurations (e.g., BR without SI it references)

### Step 2, Dependency Check

Use validate_deployment and list_update_sets to verify:
- Parent update sets that must be committed first
- Related update sets that should be batched together
- Cross-scope dependencies (plugins, tables, script includes)
- Required system properties or configurations in target
- Verify no records reference sys_ids that only exist in source

### Step 3, Preview in Target

On the target instance, use retrieve_update_set. It brings the completed set over and previews it. Nothing is applied yet.
- Read each open problem with get_update_set_preview: what it means, the choices and the suggestion
- The user accepts or skips each one in ServiceNow, on the link that comes with it
- Check for collisions with other pending update sets
- Review each conflict and determine resolution strategy
- Flag any out-of-box record modifications

### Step 4, Create Change Request

Use create_change_request to create a formal change record:
- Type: Standard / Normal / Emergency (based on risk)
- Short description: deployment summary
- Description: full list of changes with business justification
- Risk and impact assessment
- Implementation plan (step-by-step)
- Backout plan (rollback procedure)
- Test plan (ATF suites to run post-deploy)
- Affected CIs and business services

### Step 5, Risk Assessment

Evaluate deployment risk across multiple dimensions:

| Dimension | Low (1) | Medium (2) | High (3) |
|-----------|---------|------------|----------|
| **Scope** | < 10 records, single table | 10-50 records, multiple tables | > 50 records, schema changes |
| **Type** | Config only (no scripts) | Script changes, existing logic | New scripts, ACL changes |
| **Conflicts** | No conflicts | Minor conflicts with resolution | Major conflicts, OOB mods |
| **Dependencies** | None | Internal dependencies | Cross-scope, plugin deps |
| **Reversibility** | Fully reversible | Partially reversible | Schema changes, data mods |

Overall risk = average score: Low (1.0-1.5), Medium (1.6-2.4), High (2.5-3.0)

### Step 6, Submit for Approval

Use submit_change_for_approval:
- Attach the change request to the appropriate CAB
- Include risk score and justification
- Link update set preview results
- Wait for approval before proceeding

### Step 7, Commit Update Set

- On the source instance, complete the update set if it is still in progress (complete_update_set)
- On the target instance, preview it again with preview_retrieved_update_set if time has passed since Step 3
- Ask for a clear yes that names the target instance, then use commit_retrieved_update_set
- Report the result and any record that failed to commit
- Note the local_update_set_id it returns. back_out_update_set needs it

### Step 8, Post-Deploy Validation & ATF

Use run_atf_suite and validate_deployment to verify:
- Run designated ATF test suites for the application
- Verify all committed records exist and are correct in target
- Check that related functionality still works (regression)
- Validate no new errors in system logs post-deploy
- Confirm business services are operational

### Step 9, Close Out

- Update change request with deployment results
- Add work notes summarizing: records committed, tests passed, any issues
- Close the change request (successful / successful with issues / failed)
- Generate deployment summary report

## Rollback Procedure

If deployment fails at any step:

1. **During preview**, Abort. No changes have been made.
2. **During commit (partial)**, Undo what was committed with back_out_update_set, after a yes from the user.
3. **Post-commit (validation failure):**
   - Assess severity: is the issue blocking or degraded?
   - If blocking: immediate rollback with back_out_update_set
   - If degraded: create hotfix update set, fast-track change
4. **Post-commit (ATF failure):**
   - Analyze which tests failed and why
   - Determine if failures are deployment-related or pre-existing
   - Rollback if deployment-related; document if pre-existing

## Output Format

    DEPLOYMENT REPORT
    =================
    Update Set: [name], Target: [instance]
    Change Request: [CHG number], Risk: [Low/Medium/High]

    CONTENTS
      Total records: [count]
      Inserts: [count], Updates: [count], Deletes: [count]

    PREVIEW RESULTS
      Conflicts: [count], Resolved: [count], Unresolved: [count]

    COMMIT STATUS
      Committed: [count]/[total]
      Errors: [count]

    POST-DEPLOY VALIDATION
      ATF Suites: [passed]/[total]
      Tests: [passed]/[total]
      Log Errors: [count new errors]

    RESULT: [SUCCESS / SUCCESS WITH ISSUES / FAILED, ROLLED BACK]

---

Starting deployment pipeline for target: **[target]**.

After presenting your analysis, offer to generate a branded PDF, PowerPoint or Word report by calling the generate_report tool with your full analysis.

[updateset]
