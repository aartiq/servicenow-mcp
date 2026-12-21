---
name: nowaikit-ai-governance-audit
description: "AI Governance Audit. AI governance audit: AI Control Tower assets and approvals, AI agents and who can run each one, Otto skills and the LLM provider each uses, Guardian and guardrails, MCP servers and A2A exposure, AI CIs, and runtime health, with a score and links. Uses the NowAIKit MCP server for live ServiceNow data."
---

# AI Governance Audit

This skill needs the NowAIKit MCP server connected to a ServiceNow instance (run `npx nowaikit setup` once). It works read-only unless the user has enabled writes.

## NowAIKit tools this skill uses

`get_otto_status`, `list_ai_assets`, `list_ai_approval_requests`, `get_ai_model_providers`, `get_agent_access_matrix`, `list_ai_policies`, `list_external_agents`, `get_mcp_exposure`, `list_ai_inventory_cis`, `get_ai_runtime_metrics`, `get_ai_usage`

## Instructions

This audit shows every AI asset on the instance and whether it is governed: inventoried, approved, guarded, access-controlled and observed. It is written for the CIO, the AI governance lead and risk.

## 1. Gather the data (read-only)

1. `get_otto_status` for the AI apps, key properties and counts.
2. `list_ai_assets` and `list_ai_approval_requests` for the AI Control Tower inventory, governance status, risk and open approvals.
3. `get_ai_model_providers` for the LLM provider behind each Otto skill and agent capability (Now LLM against third-party providers such as Azure OpenAI, Anthropic Claude or Google Gemini).
4. `get_agent_access_matrix` for who can run each AI agent: execute ACLs, roles, A2A exposure, run-as user and role masking.
5. `list_ai_policies` for Guardian, sensitive-topic filters and guardrail properties.
6. `list_external_agents` and `get_mcp_exposure` for A2A agents, external providers, MCP servers and tools, and the OAuth clients that reach them.
7. `list_ai_inventory_cis` (mode gaps) for AI and MCP CIs without an asset and AI assets without a CI.
8. `get_ai_runtime_metrics` and `get_ai_usage` for executions, failures, latency, tokens and Now Assist usage.

In direct mode the data below already holds these sections: `otto_status`, `ai_assets`, `ai_approval_requests`, `ai_model_providers`, `agent_access_matrix`, `ai_policies`, `external_agents`, `mcp_exposure`, `ai_inventory_gaps`, `ai_runtime_30d`, `ai_usage`, plus `data_coverage`, which lists anything that could not be gathered and why.

## 2. Analyse

- Inventory coverage: AI assets with no governance record, no owner, or still "In review"; AI CIs with no asset and assets with no CI.
- Approvals: open or overdue AI approval requests and high-risk assets already deployed.
- Providers: how many skills send data to third-party LLM providers, which providers, and whether that fits a data-residency rule. Flag skills on providers the customer may not have approved.
- Access: agents that fall back to the wildcard execute ACL, agents open to any signed-in user, agents with missing roles, A2A-exposed agents and their run-as user, and agents without role masking. Note that Brazil makes AI agent access deny-by-default.
- Guardrails: Guardian off or in log-only mode, sensitive-topic filters inactive, guardrail properties left at defaults.
- Exposure: active MCP servers, tools that look write-capable, external agent providers and the OAuth clients (token format, grant type) that can reach them.
- Runtime: agents with failures, slow agents (p95), unused agents still active, and token use.

## 3. Score

Give one overall score from 0 to 100 on its own line as `Score: NN/100`, then one line per area as `Area score: <area> NN/100`. Work the score out from the data like this:
- Inventory and approval 25 points, access control 25, providers and data residency 15, guardrails 15, exposure 10, runtime health 10.
- Take points off in proportion to the share of assets or agents affected, not per item.
Lower the score only for problems the data shows. When a section could not be gathered, say so and leave that area unscored rather than guessing.

## 4. Report

Use these sections, in this order, with sentence-case headings:
1. Executive summary with the score and the three biggest risks
2. AI inventory and approvals
3. Model providers by skill
4. Who can run each agent
5. Guardrails
6. MCP and A2A exposure
7. Runtime health
8. Findings register (one line per finding with severity, ID, link, effort)
9. 30, 60 and 90 day plan
10. Data coverage

Number each finding with a stable ID made from the area and a number, for example `[HIGH] AIG-03 Agents with no execute ACL - ...`, and keep the same ID for the same check across runs. Give each finding an effort line (`Effort: S (under a day), M (1 to 3 days) or L (more than 3 days)`) after its Recommendation line.

Write in plain British English. Quote only numbers that appear in the data. Never invent records, links, scores or counts.

After presenting your analysis, offer to generate a branded PDF or PPTX report by calling the `generate_report` tool with your full analysis.

Run an AI governance audit of my ServiceNow instance.
