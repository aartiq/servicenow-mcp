# NowAIKit: AI toolkit for ServiceNow

NowAIKit connects Claude Code, Codex and other AI agents to your ServiceNow instances. It gives the agent 500+ tools across ITSM, CMDB, ITOM, HRSD, CSM, SecOps, Flow Designer and scripting, plus skills for incident triage, change risk review, ACL audits, CMDB health, ATF coverage, update set review and safe deployments.

It starts in lean mode, so the agent sees a small core set of tools and searches the full catalog when it needs something else. That keeps the context small.

## Install

In Claude Code:

```
/plugin install nowaikit --marketplace aartiq/servicenow-mcp
```

In Codex:

```
codex plugin marketplace add aartiq/servicenow-mcp
```

Then enable NowAIKit from the plugin list.

## Before you start

Connect an instance once from a terminal:

```
npx nowaikit setup
```

Setup stores your instance URL and credentials in `~/.config/nowaikit/instances.json` with owner-only permissions. The plugin itself holds no credentials.

## Safety

Writes, scripting and CMDB changes are off by default and are switched on per instance. Every call goes through the same permission checks as the standalone server, and ServiceNow ACLs still apply to the account you connect with.

## Links

- Website and docs: https://nowaikit.com/docs
- Privacy policy: https://nowaikit.com/privacy-policy
- Issues: https://github.com/aartiq/servicenow-mcp/issues

Licensed under the Elastic License 2.0. See LICENSE and NOTICE.
