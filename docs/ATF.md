# ATF testing guide

This guide covers the Automated Test Framework (ATF) tools: writing tests, running them and reading the
results. Reading needs no flag. Running a suite needs `ATF_ENABLED=true`, and the account needs the
`sn_cicd.sys_ci_automation` role or admin. Writing tests needs the scripting tier as well, and the account
needs the `atf_test_designer` role or admin.

## Prerequisites

```env
ATF_ENABLED=true
WRITE_ENABLED=true      # Only needed to write tests
SCRIPTING_ENABLED=true  # Only needed to write tests
```

## Tool overview

| Tool | Permission | Description |
|------|-----------|-------------|
| `list_atf_suites` | Read | List test suites |
| `get_atf_suite` | Read | Get suite details |
| `run_atf_suite` | ATF_ENABLED | Execute a test suite |
| `list_atf_tests` | Read | List test cases |
| `get_atf_test` | Read | Get a test with its steps and their inputs |
| `list_atf_step_types` | Read | Step types on this instance, with the inputs and outputs of each |
| `create_atf_test` | Scripting + ATF_ENABLED | Create a test with all its steps, and add it to a suite |
| `add_atf_steps` | Scripting + ATF_ENABLED | Add steps to the end of a test |
| `get_atf_suite_result` | Read | Get suite run results |
| `list_atf_test_results` | Read | List test results |
| `get_atf_failure_insight` | Read | What changed since the last successful run |
| `get_atf_code_coverage` | Read | Line coverage per script, and recently changed scripts with no coverage |

## Write a test

Describe what has to be true, and your AI client writes the test. For example: *"Write an ATF test that a new
incident with high impact and high urgency gets priority 1, and add it to the Incident regression suite."*

Behind that are three calls:

```
# 1. See which steps this instance has and what they take. Step types differ per release and application.
list_atf_step_types search="record"

# 2. Create the test with its steps. The suite is made if it doesn't exist.
create_atf_test
  name: "High impact and urgency gives priority 1"
  description: "An incident with impact 1 and urgency 1 is saved with priority 1"
  suite: "Incident regression"
  steps:
    - type: "Record Insert"
      inputs: { table: "incident", field_values: { short_description: "ATF", impact: "1", urgency: "1" } }
    - type: "Record Validation"
      inputs: { table: "incident", record_id: "$step:1.record_id", field_values: { priority: "1" } }

# 3. Run it
run_atf_suite sys_id="<suite_sys_id>" async=true
```

- `$step:1.record_id` takes an output of an earlier step. The number is the position of the step in the test.
- Every step and input is checked against the instance first. If one is wrong, nothing is saved and the answer
  lists everything to fix.
- `add_atf_steps` adds to an existing test. There `$step:N` counts the steps already in it.
- `list_atf_step_types` says whether a step runs on the server or in a browser. Browser steps, such as forms and
  portals, need an open client test runner when the test runs.
- Check that a new test can fail. A test that passes whatever you change proves nothing.

## Common workflows

### Run a regression suite after deployment

```
# 1. List available test suites
list_atf_suites

# 2. Run the suite as a background job
run_atf_suite sys_id="<suite_sys_id>" async=true
# Returns: {job_id: "job_...", status: "running", poll_with: "get_job"}

# 3. Wait for the result
get_job job_id="<job_id>" wait_seconds=25
# When finished, result.outcome has status, passed, failed, errors, skipped and suite_result_sys_id

# 4. See each test
list_atf_test_results suite_result_sys_id="<suite_result_sys_id>"

# 5. See what changed since the last pass
get_atf_failure_insight result_sys_id="<suite_result_sys_id>"
```

## ATF Failure Insight

`get_atf_failure_insight` reads ServiceNow's ATF Failure Insight (Zurich and later): the application files
that changed between the last successful run and the failed one, and the update set each change came from.

```json
{
  "result_sys_id": "<suite_result_sys_id>",
  "failure_insight": [
    {
      "type": "...",
      "application_file": "...",
      "update_name": "...",
      "update_set": "...",
      "sys_created_on": "..."
    }
  ],
  "summary": "Found 1 metadata change(s) between last passing and failing run"
}
```

API: `GET /api/now/table/sys_atf_what_changed`

## ServiceNow ATF APIs

| API | Endpoint |
|-----|----------|
| Run suite | `POST /api/sn_cicd/testsuite/run` |
| List suites | `GET /api/now/table/sys_atf_test_suite` |
| Get results | `GET /api/now/table/sys_atf_test_suite_result` and `/sys_atf_test_result` |
| Failure Insight | `GET /api/now/table/sys_atf_what_changed` |

## The build-atf-suite skill

Give the `build-atf-suite` skill a target, such as a business rule, script include or flow, and an optional
coverage level. It fetches the artifact, works out what to test, creates the suite, tests and steps, runs
them, and fixes what fails.

| Level | Description |
|-------|-------------|
| Basic | The main happy path only |
| Standard (default) | Happy path, boundary conditions and key error paths |
| Comprehensive | All paths: normal, boundary and invalid inputs, role-based access and timing |

```
# Ask your AI assistant:
Build an ATF suite for the "Close Incident" business rule with standard coverage
```

It needs `ATF_ENABLED=true`, `WRITE_ENABLED=true` and `SCRIPTING_ENABLED=true`.

## Check a catalog item by ordering it

`test_catalog_order` orders a catalog item on a test instance and shows what the order started: requested items,
approvals, catalog tasks, flows or workflows and emails, and what it is waiting for. Use it after you build or
change an item.

```
test_catalog_order item_id="<item_sys_id>" variables={justification: "Test"} cancel_after=true
```

It places a real order, so it needs `WRITE_ENABLED=true` and refuses to run on an instance labelled production. When
the instance has no environment label, it asks you to confirm that it's a test instance. `cancel_after` closes the
requested items as incomplete when the check is done. `wait_seconds` (default 15, up to 120) gives a slow flow more
time.

## Configuration example

```env
ATF_ENABLED=true
WRITE_ENABLED=true
SCRIPTING_ENABLED=true
MCP_TOOL_PACKAGE=platform_developer
```
