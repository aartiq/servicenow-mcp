NowAIKit is a free ServiceNow MCP server with 600+ tools for Claude, ChatGPT, Copilot and any AI.

<div align="center">

<img src="https://raw.githubusercontent.com/aartiq/servicenow-mcp/main/docs/assets/banner.png" alt="NowAIKit ServiceNow MCP Server" width="100%"/>

[![npm](https://img.shields.io/npm/v/nowaikit?style=flat-square&color=00D4AA&label=npm)](https://www.npmjs.com/package/nowaikit)
[![Tools](https://img.shields.io/badge/600%2B%20tools-all%20modules-0F4C81?style=flat-square)](docs/TOOLS.md)
[![MCP](https://img.shields.io/badge/MCP-Model%20Context%20Protocol-0F4C81?style=flat-square)](https://modelcontextprotocol.io)
[![License: Source Available](https://img.shields.io/badge/license-Source%20Available-f59e0b?style=flat-square)](LICENSE)
[![Glama score](https://glama.ai/mcp/servers/aartiq/servicenow-mcp/badges/score.svg)](https://glama.ai/mcp/servers/aartiq/servicenow-mcp)

# NowAIKit: the ServiceNow MCP server for Claude, Copilot, Codex and more

**The #1 AI App for ServiceNow**

The Most Comprehensive ServiceNow AI Toolkit

</div>

Connect Claude, Claude Code, Codex, GitHub Copilot, Grok Build (Cursor), Gemini or any MCP client to ServiceNow and work in plain English across ITSM, ITOM, CMDB, HRSD, CSM, Flow Designer, scripting and portal. Free, with 600+ tools and 40 AI skills, and no extra ServiceNow AI licence needed. Your AI finds the right tool on demand, so token use stays low. It's governed too: your ServiceNow roles, your approvals and an audit log of every write.

## Connect in minutes

**On your own machine (free).** Install it and the wizard sets up your AI client:

```bash
npm install -g nowaikit
nowaikit setup
```

| Use it with | Guide |
|---|---|
| Claude, Claude Desktop and Claude Code | [ServiceNow and Claude](https://nowaikit.com/docs/connect-claude) |
| GitHub Copilot in VS Code | [ServiceNow in VS Code](https://nowaikit.com/docs/connect-vscode) |
| Grok Build (Cursor) | [ServiceNow in Grok Build](https://nowaikit.com/docs/connect-cursor) |
| Microsoft Copilot Studio and Teams | [ServiceNow and Copilot](https://nowaikit.com/docs/connect-microsoft-copilot) |
| Codex, Gemini and other clients | [All clients](https://nowaikit.com/docs/client-setup) |

**For teams, nothing to install.** Add the hosted connector `https://mcp.nowaikit.com/mcp`. Each person signs in to your ServiceNow as themselves and works with their own roles.

---

## Get started (2 minutes)

You need Node.js 20 or later. The wizard connects you to ServiceNow and writes your AI client's config. Choose **Browser sign-in** and your browser opens ServiceNow: choose Allow, and there's nothing to type or store. An admin switches it on once for the company with [one script](https://mcp.nowaikit.com/enable). Admins can also pick the ServiceNow SDK sign-in, which needs no preparation. OAuth with your own app and user name and password still work.

**1. Check everything.**

```bash
nowaikit doctor
```

It tests your instance, login, roles and AI client configs and prints a fix for anything that's wrong.

**2. Sign in again later.** Setup signs you in the first time. Run this when a sign-in has ended or for another person. The browser opens, you choose Allow, and your queries run with your own ServiceNow roles.

```bash
nowaikit auth login
```

**3. Restart your AI client** (Claude, ChatGPT desktop, VS Code, Grok Build (Cursor) and so on) and start asking.

**Keeping it up to date:** NowAIKit checks on startup and, when a newer version is out, asks a single **"Update now?"**. Say yes and it updates itself. You can also run `nowaikit update` any time, or `npm install -g nowaikit@latest`.

> Prefer a UI? Run `npx nowaikit web` for a local dashboard (chat, instance manager, tool browser, audit log), all on your machine.

---

## Install as a plugin

NowAIKit also ships as a plugin with the MCP server and the skills in one bundle. Connect an instance once with `npx nowaikit setup`, then install it in your agent.

Claude Code:

```
/plugin marketplace add aartiq/servicenow-mcp
/plugin install nowaikit@nowaikit
```

Codex (then start `codex`, enter `/plugins`, choose NowAIKit and select Install plugin):

```
codex plugin marketplace add aartiq/servicenow-mcp
```

The plugin starts the server in lean mode and holds no credentials. Those stay in `~/.config/nowaikit/instances.json`.

### Install in your tool

Every package below runs the same `nowaikit` npm package in lean mode with no credentials inside. Run `npx nowaikit setup` once first.

| Tool | How to install | Package in this repo |
|---|---|---|
| Claude Code | `/plugin marketplace add aartiq/servicenow-mcp` then `/plugin install nowaikit@nowaikit` | `plugins/nowaikit` |
| Codex | `codex plugin marketplace add aartiq/servicenow-mcp`, then `/plugins` in Codex to install it | `plugins/nowaikit` |
| Cursor (now Grok Build) | Open the install link below. On a Teams or Enterprise plan, an admin can import `aartiq/servicenow-mcp` in Dashboard, Plugins & MCPs | `plugins/nowaikit` (`.cursor-plugin/`) |
| VS Code and GitHub Copilot | Add the marketplace `aartiq/servicenow-mcp` in the Agent Customizations editor (needs `chat.plugins.enabled`), or open the install link below | `plugins/nowaikit` |
| GitHub Copilot CLI | `copilot plugin marketplace add aartiq/servicenow-mcp` then `copilot plugin install nowaikit@nowaikit` | `plugins/nowaikit` |
| Kiro | [Add to Kiro](https://kiro.dev/launch/mcp/add?name=nowaikit&config=%7B%22command%22%3A%20%22npx%22%2C%20%22args%22%3A%20%5B%22-y%22%2C%20%22nowaikit%40latest%22%5D%2C%20%22env%22%3A%20%7B%22MCP_TOOL_DISCOVERY%22%3A%20%22lean%22%7D%2C%20%22disabled%22%3A%20false%2C%20%22autoApprove%22%3A%20%5B%5D%7D) (one click), or Powers, Add Custom Power, then the URL `https://github.com/aartiq/servicenow-mcp/tree/main/plugins/nowaikit` | `plugins/nowaikit` |
| Gemini CLI | `gemini extensions install https://github.com/aartiq/servicenow-mcp` | `gemini-extension.json` |
| Google Antigravity | `agy plugin install ./clients/antigravity/nowaikit` from a clone of this repo | `clients/antigravity/nowaikit` |
| Continue | Copy `clients/continue/nowaikit.yaml` into `.continue/mcpServers/` | `clients/continue` |
| Cline | Ask Cline to install from this repo; it follows `llms-install.md` | `llms-install.md` |
| Claude Desktop, ChatGPT desktop, Devin Desktop (Windsurf), LM Studio, Junie, OpenCode, Visual Studio | `npx nowaikit setup` finds the app and writes the config for you, or see [client setup](docs/CLIENT_SETUP.md) | |
| Zed, JetBrains AI Assistant, Goose | Add a local MCP server with the command `npx` and the arguments `-y nowaikit` | |

One-click install links (paste into your browser if your markdown viewer doesn't open them):

- Cursor: `cursor://anysphere.cursor-deeplink/mcp/install?name=nowaikit&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIm5vd2Fpa2l0Il0sImVudiI6eyJNQ1BfVE9PTF9ESVNDT1ZFUlkiOiJsZWFuIn19`
- VS Code: `vscode:mcp/install?%7B%22name%22%3A%22nowaikit%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22nowaikit%22%5D%2C%22env%22%3A%7B%22MCP_TOOL_DISCOVERY%22%3A%22lean%22%7D%7D`

## Manual setup (skip the wizard)

Add this to your client's MCP config (Claude Desktop `claude_desktop_config.json`, Cursor `~/.cursor/mcp.json` and so on):

```json
{
  "mcpServers": {
    "nowaikit": {
      "command": "npx",
      "args": ["-y", "nowaikit"],
      "env": {
        "SERVICENOW_INSTANCE_URL": "https://yourcompany.service-now.com",
        "SERVICENOW_BASIC_USERNAME": "your_username",
        "SERVICENOW_BASIC_PASSWORD": "your_password",
        "MCP_TOOL_DISCOVERY": "lean"
      }
    }
  }
}
```

The main settings:

| Variable | What it does |
|----------|--------------|
| `SERVICENOW_INSTANCE_URL` | Your instance, for example `https://yourcompany.service-now.com` |
| `SERVICENOW_AUTH_METHOD` | `basic` (default) or `oauth` |
| `SERVICENOW_BASIC_USERNAME` / `SERVICENOW_BASIC_PASSWORD` | Basic-auth credentials |
| `SERVICENOW_OAUTH_CLIENT_ID` / `SERVICENOW_OAUTH_CLIENT_SECRET` | OAuth app credentials |
| `WRITE_ENABLED`, `CMDB_WRITE_ENABLED`, `SCRIPTING_ENABLED`, `ATF_ENABLED`, `NOW_ASSIST_ENABLED` | Opt-in permission tiers, all `false` by default |
| `MCP_TOOL_DISCOVERY` | `lean` (small core plus `search_tools`), `core`, or unset for every tool |
| `MCP_TOOL_PACKAGE` | A role package, see below |
| `SN_INSTANCES_CONFIG` / `SN_INSTANCE_<NAME>_URL` | Several instances, see [Multi-instance](docs/MULTI_INSTANCE.md) |

The short names from older docs work too: `SN_INSTANCE_URL`, `SN_USERNAME`, `SN_PASSWORD`, `SN_OAUTH_CLIENT_ID`, `SN_OAUTH_CLIENT_SECRET`, `SN_PERSONA` and `HTTP_PORT`. When both are set, the `SERVICENOW_*` name wins. Every variable is in the **[configuration reference](docs/CONFIGURATION.md)**.

You can also pass launch flags in `args` instead of env vars: `--allow-write`, `--allow-cmdb`, `--allow-scripting`, `--allow-atf`, `--allow-agentic`, `--allow-all`, `--read-only`, `--lean`, `--persona <name>`, `--package <name>`, `--instance <name>`, `--transport <stdio|sse|http>` and `--port <n>`. For example `"args": ["-y", "nowaikit", "--allow-write", "--persona", "itsm"]`.

OAuth, multiple instances and per-client steps: **[Client setup](docs/CLIENT_SETUP.md)** and **[OAuth setup](docs/SERVICENOW_OAUTH_SETUP.md)**.

> **CLI binary overrides:** when using `--provider claude-cli` or `--provider codex-cli`, set `NOWAIKIT_CLAUDE_BIN` or `NOWAIKIT_CODEX_BIN` to point at a non-default executable path.

No instance? Grab a free Personal Developer Instance at **[developer.servicenow.com](https://developer.servicenow.com)**.

### Personas and role packages

Set `SN_PERSONA` (or `--persona`) to a short name, or `MCP_TOOL_PACKAGE` to the package directly. Counts include `search_tools`. Details in [Tool packages](docs/TOOL_PACKAGES.md).

| `SN_PERSONA` | `MCP_TOOL_PACKAGE` | Tools |
|--------------|--------------------|------:|
| `full` | `full` (default) | 600+ |
| `itsm` | `service_desk` | 27 |
| `change` | `change_coordinator` | 21 |
| `knowledge` | `knowledge_author` | 14 |
| `catalog` | `catalog_builder` | 18 |
| `admin` | `system_administrator` | 104 |
| `developer` | `platform_developer` | 90 |
| `itom` | `itom_engineer` | 28 |
| `agile` | `agile_manager` | 14 |
| `ai` | `ai_developer` | 95 |
| `portal` | `portal_developer` | 38 |
| `integration` | `integration_engineer` | 35 |
| `devops` | `devops_engineer` | 36 |
| `itam` | `itam_analyst` | 13 |

---

## What it covers

- **Service desk and ITSM:** incidents, problems, changes, requests, approvals, SLAs and knowledge.
- **CMDB and ITOM:** CIs and relationships, impact, data quality, duplicates, discovery and service maps.
- **HR, customer and field service:** HR cases and onboarding, customer cases and accounts, dispatch, and CPQ price lists.
- **Security and risk:** security incidents, vulnerabilities and KEV deadlines, GRC, ACLs and access reviews.
- **Platform development:** business rules, script includes, flows, catalog items, portals, UI Builder, scoped apps and the ServiceNow SDK (Fluent), built to [your team's own standards](docs/TEAM_STANDARDS.md).
- **Testing and release:** [write and run ATF tests](docs/ATF.md), scan the instance, and [move update sets between instances](docs/UPDATE_SETS.md) with every preview problem explained.
- **AI on your instance:** Otto (Now Assist) skills, AI agents, AI Control Tower, and ServiceNow's own MCP servers and A2A agents.
- **Reports:** 40 AI skills for scans, reviews, builds and documentation, as branded PDF, PowerPoint or Word, on demand or [on a schedule](docs/SKILLS_AND_REPORTS.md#scheduled-reports).

New in each version: [changelog](CHANGELOG.md).

---

## Use it, just ask

- *"How many active P1 incidents are open right now?"*
- *"Show me the 5 most recent changes and their risk."*
- *"Open the new laptop request form."*
- *"Create a business rule on the incident table that..."*
- *"Run the ATF suite for the HR onboarding flow."*
- *"What's the CMDB health for our prod CIs?"*
- *"Look up GlideRecord.addEncodedQuery in the ServiceNow docs and show the syntax."*

**Read-only by default.** Write, scripting and CMDB changes are opt-in, so prod can't be modified by accident.

---

## Docs

Start at the **[documentation index](docs/README.md)**. Highlights:

| | |
|---|---|
| [Installation](docs/INSTALLATION.md), [Client setup](docs/CLIENT_SETUP.md) | [All tools](docs/TOOLS.md), [Tool packages and discovery](docs/TOOL_PACKAGES.md) |
| [Configuration reference](docs/CONFIGURATION.md), [Multi-instance](docs/MULTI_INSTANCE.md) | [OAuth setup](docs/SERVICENOW_OAUTH_SETUP.md), [Delegated auth](docs/DELEGATED_AUTH.md) |
| [Scripting](docs/SCRIPTING.md), [ATF](docs/ATF.md), [Reporting](docs/REPORTING.md) | [Skills and branded reports](docs/SKILLS_AND_REPORTS.md), [Now Assist](docs/NOW_ASSIST.md) |
| [Update sets](docs/UPDATE_SETS.md), [Team standards](docs/TEAM_STANDARDS.md) | [Field service and price books](docs/FIELD_SERVICE.md), [Craft Sharing Protocol](docs/CSP.md) |

Full guides and product home: **[nowaikit.com](https://nowaikit.com)**

---

## Part of the NowAIKit suite

- **[nowaikit.com](https://nowaikit.com)**: docs, guides and product home
- **Web UI**: run `npx nowaikit web` for a local dashboard, no cloud account needed
- **[`nowaikit-sdk`](https://www.npmjs.com/package/nowaikit-sdk)**: TypeScript ServiceNow client library
- **NowAIKit Builder** (VS Code) and **NowAIKit Utils** (browser extension)

> **Official distribution only:** install from **npm (`nowaikit`)** or **[nowaikit.com](https://nowaikit.com)**. NowAIKit is never shipped as a downloadable GitHub `.zip`, so beware copycat "download" repos.

---

## Maintainer & continuity

Built and maintained by **AARTIQ Ltd** (United Kingdom), and actively maintained, with regular releases that keep it current with the latest ServiceNow releases and AI tools (see [CHANGELOG](CHANGELOG.md)). It is a single-vendor open project: one accountable team owns quality and support, with community contributions welcome on top.

You are not tied to that team continuing: the source is available under the Elastic License 2.0, and you get **perpetual self-host and fork rights**, so a deployed copy keeps working no matter what, and you could fork and carry on if you ever needed to. Commercial support and an SLA are available for production use. Details in [GOVERNANCE.md](GOVERNANCE.md). Contributions: [CONTRIBUTING.md](CONTRIBUTING.md).

---

## Privacy and support

- Privacy policy: [nowaikit.com/privacy-policy](https://nowaikit.com/privacy-policy). Installed from npm, NowAIKit runs on your machine, talks to your ServiceNow instance directly and sends nothing to us.
- Support: [GitHub issues](https://github.com/aartiq/servicenow-mcp/issues) or hello@nowaikit.com. Security reports: see [SECURITY.md](SECURITY.md).

## Licensing

NowAIKit is free to use and source available under the [Elastic License 2.0](LICENSE). Read it, run it, fork it, and use it inside your organisation, including to deliver ServiceNow work for clients, at no charge.

Providing NowAIKit as a hosted or managed service, reselling it, or embedding it in a paid product needs a commercial agreement. For that, or for enterprise hosting, support and consulting, contact **enterprise@nowaikit.com**. See [NOTICE](NOTICE).

---

© 2026 NowAIKit · Source available under the [Elastic License 2.0](LICENSE)

---

NowAIKit is an independent product and is not affiliated with, endorsed by or sponsored by ServiceNow, Inc. ServiceNow, Now Assist, Otto and related marks are trademarks of ServiceNow, Inc., used here only to describe compatibility.
