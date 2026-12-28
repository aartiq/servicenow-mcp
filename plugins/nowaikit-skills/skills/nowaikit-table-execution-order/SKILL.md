---
name: nowaikit-table-execution-order
description: "What Runs When. Everything that fires for one table operation, in order: Deny Unless and Allow If ACLs, data policies, before business rules, the write, after rules, engines, notifications, async rules, flows and legacy workflows, with a Mermaid diagram and the risks. Uses the NowAIKit MCP server for live ServiceNow data."
---

# What Runs When

This skill needs the NowAIKit connector or the NowAIKit plugin connected to your ServiceNow instance. It works read-only unless the user has enabled writes.

## Inputs

Ask the user for these if they did not give them. Names in square brackets below stand for these inputs.

- **table**: Table to trace (default incident)
- **operation**: insert, update, delete or query (default: update, plus insert)

## NowAIKit tools this skill uses

trace_table_operation, list_business_rules, get_business_rule, list_flows

## Instructions

**Table:** [table], **Operation:** [operation]

This report explains, in run order, every piece of server-side logic that fires when a record is written or read, so developers and admins can debug side effects and see conflicts before changing anything.

## 1. Gather the data (read-only)

1. trace_table_operation with table [table] and operation [operation] (and insert as well when no operation is given). It returns ordered steps with links and a Mermaid diagram, including rules inherited from parent tables.
2. get_business_rule for any rule whose behaviour you need to explain in detail.
3. Business rules grouped by when and order, to spot rules sharing the same order.

In direct mode the data below already holds these sections: trace, trace_insert, same_order_collisions, plus data_coverage, which lists anything that could not be gathered and why.

## 2. Analyse

- Walk through the stages in order and say in one line what each group does.
- Same-order collisions: two or more rules with the same when and order, whose relative order ServiceNow does not guarantee.
- Rules inherited from parent tables (for example task) that people often forget.
- Async work and flows that run after the transaction, and which of them update the same record again.
- Deny Unless ACLs that will block the operation unless their roles or conditions pass.

## 3. Score

Give one overall score from 0 to 100 on its own line as Score: NN/100, then one line per area as Area score: <area> NN/100. Work the score out from the data like this:
- Predictability 50 points (no same-order collisions, few unconditioned rules), performance 30 (count of synchronous before and after rules), maintainability 20 (inactive or duplicated logic).
Lower the score only for problems the data shows. When a section could not be gathered, say so and leave that area unscored rather than guessing.

## 4. Report

Use these sections, in this order, with sentence-case headings:
1. Summary with the score
2. Mermaid diagram (copy the diagram from the data inside a mermaid code block)
3. Step by step, in order, with links
4. Risks and collisions
5. Findings register
6. Recommendations
7. Data coverage

Number each finding with a stable ID made from the area and a number, for example [HIGH] AIG-03 Agents with no execute ACL - ..., and keep the same ID for the same check across runs. Give each finding an effort line (Effort: S (under a day), M (1 to 3 days) or L (more than 3 days)) after its Recommendation line.

Write in plain British English. Quote only numbers that appear in the data. Never invent records, links, scores or counts.

After presenting your analysis, offer to generate a branded PDF, PowerPoint or Word report by calling the generate_report tool with your full analysis.

Explain everything that runs when a [table] record is changed ([operation]) on my ServiceNow instance.
