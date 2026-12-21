# NowAIKit skills

ServiceNow skills from the NowAIKit team, packaged on their own so you can add them to Claude without installing anything on your computer.

## What's inside

42 skills that cover the ServiceNow platform end to end: assessing an instance, reviewing what's been built, building new work properly, running operations and writing it all up. They're the same skills NowAIKit serves over MCP (Apex), packaged so Claude can load them directly. The groups below list them all.

**Scan and audit (12):** AI Governance Audit, Automation Conflict Scan, CMDB Health Scan, CSDM and Data Foundations Assessment, Instance Health Scan, Instance Scan Report, Integration Authentication Audit, KEV Compliance Report, MCP and A2A Exposure Review, Security Audit, Technical Debt Analysis, Upgrade Readiness Check.

**Review (6):** ACL Coverage Analysis, ATF Coverage Report, Bulk Script Scan, Code Review, Flow Designer Audit, What Runs When.

**Build (10):** Build Business Rule, Build Catalog Item, Build Client Script, Build Flow, Build Scoped App, Build Scripted REST API, Build Service Portal Widget, Build Test Plan, Build UI Builder Component, Generate ATF Test Suite.

**Operations (8):** Change Risk Assessment, Deploy to Production, Field Service Triage, Incident Triage, Price Book Change, Process Insights, Vulnerability Exposure Brief, Zero-Day Response Report.

**Documentation (4):** Document Application, Document Script, Generate Release Notes, Generate Runbook.

**Also included (2):** ServiceNow flow debugger, ServiceNow update set review.

## Use them with live ServiceNow data

The skills tell Claude how to do the work, and they call NowAIKit MCP tools to read your instance. Connect the NowAIKit MCP server to use them. It's free, source available and read-only by default:

```bash
npx nowaikit setup
```

Setup detects Claude Code, Claude Desktop and other AI tools, and connects them to your instance. Full guide: https://nowaikit.com/docs

## Data and privacy

- These skills are instructions. The plugin itself contains no code, stores nothing and sends nothing anywhere.
- When a skill runs, Claude calls tools on the NowAIKit MCP server that you connect separately. That server talks only to your own ServiceNow instance, signed in as you, and is read-only unless you turn writes on.
- The records it reads can include personal data held in ServiceNow, such as user names and email addresses on users and incidents. Nothing is kept by the plugin.
- Run locally (`npx nowaikit setup`), the MCP server runs on your computer and no data passes through NowAIKit or AARTIQ.
- Full details: https://nowaikit.com/privacy-policy

## Links

- Website: https://nowaikit.com
- Source: https://github.com/aartiq/servicenow-mcp
- Privacy: https://nowaikit.com/privacy-policy

Made by the NowAIKit team at AARTIQ Ltd.
