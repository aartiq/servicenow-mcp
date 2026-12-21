---
name: nowaikit-mcp-exposure-review
description: "MCP and A2A Exposure Review. What the instance exposes to outside AI and what outside AI it calls: MCP Server Console servers and tools, A2A-exposed agents and their access, external agent providers and runs, OAuth clients and token format, and the agent MCP properties. Uses the NowAIKit MCP server for live ServiceNow data."
---

# MCP and A2A Exposure Review

This skill needs the NowAIKit MCP server connected to a ServiceNow instance (run `npx nowaikit setup` once). It works read-only unless the user has enabled writes.

## NowAIKit tools this skill uses

`get_mcp_exposure`, `list_external_agents`, `list_external_agent_runs`, `get_agent_access_matrix`, `get_integration_auth_posture`, `get_ai_runtime_metrics`

## Instructions

This review maps every way outside AI can reach the instance (MCP servers, A2A agents, OAuth clients) and every outside AI the instance calls, so a security architect can decide what to keep, restrict or switch off.

## 1. Gather the data (read-only)

1. `get_mcp_exposure` for MCP servers, their tools (with write-capable ones flagged), the external MCP registry, A2A-exposed agents, external agent providers, JWT OAuth clients, MCP roles and properties.
2. `list_external_agents` and `list_external_agent_runs` for A2A providers, cards and recent traffic.
3. `get_agent_access_matrix` for who can run the exposed agents and under which user.
4. `get_integration_auth_posture` for OAuth client grant types and token formats.
5. `get_ai_runtime_metrics` for MCP and A2A call volumes and errors.

In direct mode the data below already holds these sections: `mcp_exposure`, `external_agents`, `external_agent_runs`, `a2a_agent_access`, `integration_auth_posture`, `mcp_usage_30d`, plus `data_coverage`, which lists anything that could not be gathered and why.

## 2. Analyse

- An exposure map: each MCP server and A2A agent, who can call it (OAuth client, role) and what it can do.
- Write-capable tools exposed over MCP and agents that act as a fixed run-as user.
- OAuth clients with broad access, the password grant, opaque tokens where JWT is required, or no PKCE.
- Outbound: external agent providers and MCP servers the instance calls, and the credentials they use.
- Properties: sn_aia.enable_mcp_tool and sn_aia.external_agents.enabled, and whether Guardian checks external agent responses.
- Traffic: A2A and MCP call volumes and errors.

## 3. Score

Give one overall score from 0 to 100 on its own line as `Score: NN/100`, then one line per area as `Area score: <area> NN/100`. Work the score out from the data like this:
- Inbound exposure control 40 points, OAuth client hygiene 25, outbound control 20, monitoring 15.
Lower the score only for problems the data shows. When a section could not be gathered, say so and leave that area unscored rather than guessing.

## 4. Report

Use these sections, in this order, with sentence-case headings:
1. Executive summary with the score
2. Exposure map
3. MCP servers and tools
4. A2A agents and access
5. OAuth clients
6. Outbound AI calls
7. Findings register
8. Recommendations
9. Data coverage

Number each finding with a stable ID made from the area and a number, for example `[HIGH] AIG-03 Agents with no execute ACL - ...`, and keep the same ID for the same check across runs. Give each finding an effort line (`Effort: S (under a day), M (1 to 3 days) or L (more than 3 days)`) after its Recommendation line.

Write in plain British English. Quote only numbers that appear in the data. Never invent records, links, scores or counts.

After presenting your analysis, offer to generate a branded PDF or PPTX report by calling the `generate_report` tool with your full analysis.

Review what my ServiceNow instance exposes to outside AI over MCP and A2A.
