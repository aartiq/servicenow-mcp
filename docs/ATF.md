# ATF testing guide

This guide covers the Automated Test Framework (ATF) tools. Reading suites, tests and results needs no
flag. Running a suite needs `ATF_ENABLED=true`, and the account needs the `sn_cicd.sys_ci_automation` role
or admin.

## Prerequisites

```env
ATF_ENABLED=true
WRITE_ENABLED=true  # Only needed to create suites and tests, for example with build-atf-suite
```

## Tool overview

| Tool | Permission | Description |
|------|-----------|-------------|
| `list_atf_suites` | Read | List test suites |
| `get_atf_suite` | Read | Get suite details |
| `run_atf_suite` | ATF_ENABLED | Execute a test suite |
| `list_atf_tests` | Read | List test cases |
| `get_atf_test` | Read | Get test details |
| `get_atf_suite_result` | Read | Get suite run results |
| `list_atf_test_results` | Read | List test results |
| `get_atf_failure_insight` | Read | What changed since the last successful run |
| `get_atf_code_coverage` | Read | Line coverage per script, and recently changed scripts with no coverage |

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

It needs `ATF_ENABLED=true` and `WRITE_ENABLED=true`. `SCRIPTING_ENABLED=true` is recommended for
server-side test step scripts.

## Configuration example

```env
ATF_ENABLED=true
WRITE_ENABLED=true
MCP_TOOL_PACKAGE=platform_developer
```
