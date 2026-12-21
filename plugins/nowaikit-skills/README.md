# NowAIKit skills

ServiceNow skills from the NowAIKit team, packaged on their own so you can add them to Claude without installing anything on your computer.

## What's inside

- **Incident triage**: gathers context, finds similar past incidents, suggests a resolution and sets priority.
- **Change risk review**: checks a change before CAB for readiness, predicted risk, affected services and clashing changes.
- **ACL auditor**: explains who can read, write, create or delete on a table and finds risky ACLs.
- **CMDB health audit**: finds duplicate, orphaned and stale CIs and scores completeness and CSDM 5 conformance.
- **Update set review** and **safe deployment**: previews collisions and scan findings, then builds and moves changes with update sets.
- **Upgrade readiness**: checks the instance against known breaking changes in the next family release.
- **Flow debugger**, **ATF coverage** and **what runs when**: find why a flow fails, which scripts have no tests, and everything that fires on a table, in order.
- **AI governance**: lists Now Assist skills, AI agents and model providers, and who can run each agent.
- **Field service** and **price book change**: day-to-day FSM work and CPQ price changes without stale knock-on records.

## Use them with live ServiceNow data

The skills tell Claude how to do the work, and they call NowAIKit MCP tools to read your instance. Connect the NowAIKit MCP server to use them. It's free, source available and read-only by default:

```bash
npx nowaikit setup
```

Setup detects Claude Code, Claude Desktop and other AI tools, and connects them to your instance. Full guide: https://nowaikit.com/docs

## Links

- Website: https://nowaikit.com
- Source: https://github.com/aartiq/servicenow-mcp
- Privacy: https://nowaikit.com/privacy-policy

Made by the NowAIKit team at AARTIQ Ltd.
