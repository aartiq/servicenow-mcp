# NowAIKit documentation

Start here. Full guides and the product home are at [nowaikit.com](https://nowaikit.com).

## Getting started
- [Installation](INSTALLATION.md): install the CLI or desktop app, run the setup wizard and `nowaikit doctor`, or run the HTTP server.
- [Client setup](CLIENT_SETUP.md): connect Claude, ChatGPT, Gemini, Cursor, VS Code and others.

## Authentication
- [OAuth setup](SERVICENOW_OAUTH_SETUP.md): ServiceNow OAuth apps, `nowaikit auth login`, `auth test`.
- [Delegated auth](DELEGATED_AUTH.md): multi-tenant and backend-managed OAuth: strict mode, the
  gateway header contract, and the capability model.

## Configuration
- [Configuration reference](CONFIGURATION.md): every environment variable in one place.
- [Tool packages and discovery](TOOL_PACKAGES.md): role subsets and `MCP_TOOL_DISCOVERY=lean` for
  clients that cap tool count.
- [Multi-instance](MULTI_INSTANCE.md): manage dev, test and prod in one session.

## Tools and capabilities
- [All tools](TOOLS.md): the full catalog by module, generated from the code.
- [Scripting](SCRIPTING.md): business rules, script includes, client scripts, UI policies, ACLs and script execution.
- [Update sets](UPDATE_SETS.md): review a set and move it between instances.
- [ATF](ATF.md): write, run and explain Automated Test Framework tests.
- [Reporting](REPORTING.md): reports, charts, trends, scheduled jobs and instance checks.
- [Now Assist and AI](NOW_ASSIST.md): Otto (Now Assist), AI agents, AI Control Tower, and the instance's own MCP servers and A2A agents (Action Fabric).
- [Field service and price books](FIELD_SERVICE.md): dispatch, visit prep, parts, mobile sync, and CPQ price list changes.
- [Craft Sharing Protocol](CSP.md): read verified crafts from your CSP stores and draft new ones from fixes found in a session.

## Skills and advanced
- [Skills and branded reports](SKILLS_AND_REPORTS.md): scans, reviews, builds and documentation from the command
  line, as a branded PDF or deck, with the model of your choice.
- [Team standards](TEAM_STANDARDS.md): your own naming and coding rules for builds and reviews.
- [Script execution helper](SCRIPT-EXEC-HELPER.md): how server-side script execution works.
- [Copilot attachment flow](COPILOT-ATTACHMENT-FLOW.md): attachment handling for Microsoft Copilot.

Upgrading to 5.3? Read [Upgrading to 5.3](RELEASE-5.3.md) for the new default models and VS Code's
new config file. Upgrading from 5.1? Read [Upgrading to 5.2](RELEASE-5.2.md) first: scripting and
CMDB writes have their own flags now, `http://` instances are refused and permissions follow the
instance you target. What NowAIKit does to protect an instance is in
[SECURITY.md](../SECURITY.md).

Changes across versions are in the [changelog](../CHANGELOG.md).
