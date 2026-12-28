---
name: nowaikit-build-atf-suite
description: "Generate ATF Test Suite. AI-generates runnable ATF test suites from business rules, script includes, flows, or any ServiceNow artifact. Uses the NowAIKit MCP server for live ServiceNow data."
---

# Generate ATF Test Suite

This skill needs the NowAIKit connector or the NowAIKit plugin connected to your ServiceNow instance. It works read-only unless the user has enabled writes.

## Inputs

Ask the user for these if they did not give them. Names in square brackets below stand for these inputs.

- **target** (required): Business rule, script include, flow name/sys_id, or feature description to test
- **coverage**: Coverage level: basic (happy path), standard (happy + edge cases), comprehensive (all paths + negative). Default: standard

## NowAIKit tools this skill uses

get_business_rule, get_script_include, get_client_script, get_flow, list_atf_suites, list_atf_tests, run_atf_suite, get_atf_failure_insight, get_table_schema, query_records, list_atf_step_types, create_atf_test, add_atf_steps, get_atf_test

## Instructions

Generate a **[coverage]** ATF test suite for: **[target]**

Follow these steps precisely:

### Step 1: Identify and Fetch the Artifact
Determine what "[target]" refers to and retrieve its full definition:
- **get_business_rule**: if it's a business rule name or sys_id
- **get_script_include**: if it's a script include
- **get_client_script**: if it's a client script
- **query_records** on sys_hub_flow - if it's a flow
- **get_table_schema**: for any tables involved

Read the full source code, conditions, and configuration.

### Step 2: Analyze Testable Behaviors
Coverage level: **[coverage]**

**Basic:** Test the primary happy path only.
**Standard:** Happy path + boundary conditions + key error paths.
**Comprehensive:** All execution paths including:
- Normal/expected inputs
- Boundary values (empty strings, max length, null references)
- Invalid/unexpected inputs
- Role-based access (test with different user roles)
- Concurrent/timing scenarios where applicable

For each testable behavior, identify:
1. Preconditions (data setup needed)
2. Action (what triggers the behavior)
3. Expected outcome (what to assert)

### Step 3: Look Up the Step Types
Use **list_atf_step_types** (search: "record", "impersonate", "script", "catalog", "form") to get the step names and inputs this instance really has. Never guess a step name.
Prefer steps that run on the server. Form, list and portal steps need a browser test runner.

### Step 4: Show the Plan
List the tests you will create, one line each: the behavior, the data it sets up, what it checks. Wait for a yes.

### Step 5: Create the Tests
Call **create_atf_test** once per scenario, with suite: "ATF: <artifact_name> - [coverage] coverage". The suite is created on the first call. Example:
    {
      name: "Priority 1 when impact and urgency are high",
      description: "<the acceptance criterion>",
      suite: "ATF: Incident priority - standard coverage",
      steps: [
        { type: "Impersonate", inputs: { user: "<sys_id of a user with the right role>" } },
        { type: "Record Insert", inputs: { table: "incident", field_values: { impact: "1", urgency: "1", short_description: "ATF" } } },
        { type: "Record Validation", inputs: { table: "incident", record_id: "step:2.record_id", field_values: { priority: "1" } } }
      ]
    }
step:2.record_id uses the output of step 2. ATF rolls back the data a test creates, so no cleanup steps are needed.

### Step 6: Check What Was Saved
Use **get_atf_test** on each test and compare its steps with the plan.

### Step 7: Run and Validate
Use **run_atf_suite** to execute the suite. If any tests fail:
1. Use **get_atf_failure_insight** to analyze failures
2. Fix the test steps based on the insight
3. Re-run until all tests pass

### Output Format
After creating all artifacts, provide:
- Suite sys_id and name
- List of test cases with their purpose
- Total test count by coverage area
- Any tests that were skipped with reasoning
