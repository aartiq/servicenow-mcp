---
name: nowaikit-integration-auth-audit
description: "Integration Authentication Audit. Integration authentication audit for the Basic auth restriction: allowlist state, accounts that will break, OAuth clients by grant and token format (JWT for MCP and A2A), credential aliases, outbound Basic auth and failed logins, with an OAuth migration plan. Uses the NowAIKit MCP server for live ServiceNow data."
---

# Integration Authentication Audit

This skill needs the NowAIKit MCP server connected to a ServiceNow instance (run `npx nowaikit setup` once). It works read-only unless the user has enabled writes.

## NowAIKit tools this skill uses

`get_integration_auth_posture`, `list_oauth_applications`, `list_credential_aliases`, `list_rest_messages`, `get_mcp_exposure`, `query_records`

## Instructions

ServiceNow is restricting Basic auth for inbound API calls through an allowlist, with tracking and enforce modes, ahead of deprecation. This audit shows which integrations will break when the default decision flips and how to move each to OAuth. It is for the integration team and security.

## 1. Gather the data (read-only)

1. `get_integration_auth_posture` for the restriction properties, allowlisted roles and users, web service access only accounts, the Basic auth usage tracker (needs admin), OAuth clients by grant type and token format, CIMD clients, credential aliases and recent failed logins.
2. `list_credential_aliases` and `list_rest_messages` for outbound connections, and `query_records` on `sys_rest_message_fn` (authentication_type=basic) for outbound calls still on Basic auth.
3. `get_mcp_exposure` for the OAuth clients that reach the MCP Server Console and A2A (they need JWT tokens).
4. `query_records` on `sys_user` for web service access only accounts and their last login.

In direct mode the data below already holds these sections: `integration_auth_posture`, `credential_aliases`, `rest_messages`, `basic_auth_rest_messages`, `mcp_exposure`, `inbound_api_users_by_last_login`, plus `data_coverage`, which lists anything that could not be gathered and why.

## 2. Analyse

- Restriction state: tracking or enforce, the default decision and enforcement date, and what changes when the decision flips.
- Accounts at risk: Basic auth users who are not on the allowlist. When the usage tracker is readable, use its rows; when it is not, say so and list the integration-style accounts instead.
- OAuth hygiene: clients on the password grant, clients with very long token lifespans, public clients without PKCE, inactive or never-used clients.
- MCP and A2A readiness: whether a JWT client exists for the MCP Server Console and A2A.
- Outbound: REST methods and aliases that send Basic credentials.
- Dormant integration accounts (no login in 90 days) and accounts with failed logins.

## 3. Score

Give one overall score from 0 to 100 on its own line as `Score: NN/100`, then one line per area as `Area score: <area> NN/100`. Work the score out from the data like this:
- Basic auth readiness 40 points, OAuth client hygiene 25, MCP and A2A readiness 15, outbound credentials 10, dormant and failing accounts 10.
Lower the score only for problems the data shows. When a section could not be gathered, say so and leave that area unscored rather than guessing.

## 4. Report

Use these sections, in this order, with sentence-case headings:
1. Executive summary with the score
2. Basic auth restriction state
3. Integrations that will break
4. OAuth clients
5. MCP and A2A access
6. Outbound credentials
7. Findings register
8. Migration plan: one step per integration
9. Data coverage

Number each finding with a stable ID made from the area and a number, for example `[HIGH] AIG-03 Agents with no execute ACL - ...`, and keep the same ID for the same check across runs. Give each finding an effort line (`Effort: S (under a day), M (1 to 3 days) or L (more than 3 days)`) after its Recommendation line.

Write in plain British English. Quote only numbers that appear in the data. Never invent records, links, scores or counts.

After presenting your analysis, offer to generate a branded PDF or PPTX report by calling the `generate_report` tool with your full analysis.

Audit integration authentication on my ServiceNow instance and tell me what breaks when Basic auth is restricted.
