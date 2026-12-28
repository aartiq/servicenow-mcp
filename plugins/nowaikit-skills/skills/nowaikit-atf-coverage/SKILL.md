---
name: nowaikit-atf-coverage
description: "ATF Coverage Report. ATF coverage report: line coverage per business rule and script include from ATF code coverage, recently changed scripts with no tests, suites and recent results, and the tests to add first. Uses the NowAIKit MCP server for live ServiceNow data."
---

# ATF Coverage Report

This skill needs the NowAIKit connector or the NowAIKit plugin connected to your ServiceNow instance. It works read-only unless the user has enabled writes.

## Inputs

Ask the user for these if they did not give them. Names in square brackets below stand for these inputs.

- **days**: Window for recently changed scripts (default 90)

## NowAIKit tools this skill uses

get_atf_code_coverage, list_atf_suites, list_atf_tests, query_records

## Instructions

**Changed-script window:** [days] days

This report shows which server-side code has automated tests and which does not, so the team knows where to add ATF tests before the next release. It is for the development lead and release manager.

## 1. Gather the data (read-only)

1. get_atf_code_coverage for coverage per script (covered and executable lines merged across runs), coverage by script table, and recently changed scripts with no coverage.
2. list_atf_suites and list_atf_tests for the suites that exist.
3. query_records on sys_atf_test_result for recent results.

In direct mode the data below already holds these sections: atf_code_coverage, atf_suites, recent_test_results, tests_by_table, plus data_coverage, which lists anything that could not be gathered and why.

## 2. Analyse

- Overall line coverage by script table and the scripts with the lowest coverage that still have many executable lines.
- Recently changed custom scripts with no coverage at all: these are the riskiest.
- Suites and results: failing tests, suites that have not run recently.
- Whether code coverage data exists at all (it needs Australia and ATF runs with coverage on). Say so plainly if it is empty.
- The ten tests to write first, each tied to a script with a link, and a hand-off to the build-atf-suite skill.

## 3. Score

Give one overall score from 0 to 100 on its own line as Score: NN/100, then one line per area as Area score: <area> NN/100. Work the score out from the data like this:
- Line coverage of custom scripts 50 points, share of recently changed scripts with any coverage 30, test health (pass rate, recent runs) 20.
Lower the score only for problems the data shows. When a section could not be gathered, say so and leave that area unscored rather than guessing.

## 4. Report

Use these sections, in this order, with sentence-case headings:
1. Executive summary with the score
2. Coverage by script type
3. Lowest coverage scripts
4. Recent changes with no tests
5. Suites and recent results
6. Findings register
7. Tests to add first
8. Data coverage

Number each finding with a stable ID made from the area and a number, for example [HIGH] AIG-03 Agents with no execute ACL - ..., and keep the same ID for the same check across runs. Give each finding an effort line (Effort: S (under a day), M (1 to 3 days) or L (more than 3 days)) after its Recommendation line.

Write in plain British English. Quote only numbers that appear in the data. Never invent records, links, scores or counts.

After presenting your analysis, offer to generate a branded PDF, PowerPoint or Word report by calling the generate_report tool with your full analysis.

Show me ATF test coverage on my ServiceNow instance and what to test first.
