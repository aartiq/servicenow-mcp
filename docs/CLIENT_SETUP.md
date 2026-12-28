# Client setup guide

Step-by-step setup for connecting NowAIKit to each supported AI client.

## Nothing to install: the hosted connector

For Claude and for Microsoft Copilot Studio and Teams, use the hosted connector at
`https://mcp.nowaikit.com/mcp`. Each person signs in to their own ServiceNow, so their own roles apply.
Steps: [Claude](https://nowaikit.com/docs/connect-claude) and
[Microsoft Copilot Studio and Teams](https://nowaikit.com/docs/connect-microsoft-copilot).

The rest of this page is for running NowAIKit yourself.

## The quick way

```bash
npm install -g nowaikit
nowaikit setup     # connects to ServiceNow and writes your AI client's config
nowaikit doctor    # checks the instance, login, roles and every configured client
```

The wizard configures Claude Desktop, Claude Code, Cursor, VS Code (GitHub Copilot), Windsurf (now Devin
Desktop), Continue.dev, Cline, Gemini CLI and Antigravity, and prints the steps for ChatGPT Desktop. Use the
manual steps below if you'd rather edit the config yourself.

## Prerequisites for manual setup

1. **Node.js 20+** installed
2. A ServiceNow instance URL and credentials

Every example runs the published package with `npx -y nowaikit`, so there is nothing to build. If you
work from a clone of the repository instead, run `npm install && npm run build` and replace
`npx -y nowaikit` with `node /absolute/path/to/nowaikit/dist/server.js`.

Permission tiers can be set as env vars (`WRITE_ENABLED=true` and so on) or as launch flags in `args`
(`--allow-write`, `--allow-cmdb`, `--allow-scripting`, `--allow-atf`, `--allow-agentic`). The short env
names from older docs (`SN_INSTANCE_URL`, `SN_USERNAME`, `SN_PASSWORD`, `SN_PERSONA`) also work. Full
list: [configuration reference](CONFIGURATION.md).

---

## Claude Code

Claude Code adds MCP servers with `claude mcp add`. Everything after `--` is the command it runs.

### Basic auth

```bash
claude mcp add --scope user nowaikit \
  -e SERVICENOW_INSTANCE_URL=https://yourinstance.service-now.com \
  -e SERVICENOW_AUTH_METHOD=basic \
  -e SERVICENOW_BASIC_USERNAME=your_username \
  -e SERVICENOW_BASIC_PASSWORD=your_password \
  -e MCP_TOOL_DISCOVERY=lean \
  -- npx -y nowaikit
```

### OAuth

Run `nowaikit setup`, choose OAuth, and sign in as yourself with `nowaikit auth login`. NowAIKit saves the
instance and your sign-in on this computer, so the client needs no credentials:

```bash
claude mcp add --scope user nowaikit -e MCP_TOOL_DISCOVERY=lean -- npx -y nowaikit
```

For a service account, pass the settings instead:

```bash
claude mcp add --scope user nowaikit \
  -e SERVICENOW_INSTANCE_URL=https://yourinstance.service-now.com \
  -e SERVICENOW_AUTH_METHOD=oauth \
  -e SERVICENOW_OAUTH_CLIENT_ID=your_client_id \
  -e SERVICENOW_OAUTH_CLIENT_SECRET=your_client_secret \
  -e SERVICENOW_OAUTH_USERNAME=your_username \
  -e SERVICENOW_OAUTH_PASSWORD=your_password \
  -e MCP_TOOL_DISCOVERY=lean \
  -- npx -y nowaikit
```

Add `--allow-write` after the last `nowaikit` to enable writes. `--scope user` makes NowAIKit available in
every project: leave it out to use it only in the current one.

### Test

```
# In a Claude Code session:
List my 5 most recent open incidents
```

See the full guide: [clients/claude-code/SETUP.md](../clients/claude-code/SETUP.md)

---

## Claude Desktop

### Config file location

| OS | Path |
|----|------|
| macOS | `~/Library/Application Support/Claude/claude_desktop_config.json` |
| Windows | `%APPDATA%\Claude\claude_desktop_config.json` (Microsoft Store build: open **Settings > Developer > Edit Config** to find it) |
| Linux | `~/.config/Claude/claude_desktop_config.json` |

### Basic auth config

```json
{
  "mcpServers": {
    "nowaikit": {
      "command": "npx",
      "args": ["-y", "nowaikit"],
      "env": {
        "SERVICENOW_INSTANCE_URL": "https://yourinstance.service-now.com",
        "SERVICENOW_AUTH_METHOD": "basic",
        "SERVICENOW_BASIC_USERNAME": "your_username",
        "SERVICENOW_BASIC_PASSWORD": "your_password",
        "MCP_TOOL_PACKAGE": "service_desk"
      }
    }
  }
}
```

### OAuth config

```json
{
  "mcpServers": {
    "nowaikit": {
      "command": "npx",
      "args": ["-y", "nowaikit"],
      "env": {
        "SERVICENOW_INSTANCE_URL": "https://yourinstance.service-now.com",
        "SERVICENOW_AUTH_METHOD": "oauth",
        "SERVICENOW_OAUTH_CLIENT_ID": "your_client_id",
        "SERVICENOW_OAUTH_CLIENT_SECRET": "your_client_secret",
        "SERVICENOW_OAUTH_USERNAME": "your_username",
        "SERVICENOW_OAUTH_PASSWORD": "your_password",
        "MCP_TOOL_DISCOVERY": "lean"
      }
    }
  }
}
```

That signs in with a service account. To sign in as yourself, run `nowaikit setup`, choose OAuth, then run
`nowaikit auth login`. The wizard writes the client config, and no username or password goes in it.
Restart Claude Desktop after saving.

Claude Desktop renders the interactive forms (`open_catalog_form`, `open_record_form`,
`open_approvals`) inline. Set `NOWAIKIT_MCP_APPS=false` if you don't want them. The forms follow MCP
Apps 2.2.0: hosts that support it can show them in other display modes, the catalog form keeps what
you typed if the host reloads it (password fields are never kept), and a host can open My approvals
from its own UI.

`open_workspace` opens a records workspace: pick a table (incident, change, problem, requested item,
catalog task, work order, work order task, asset, CI, knowledge, user or any other table), filter with
presets (Active, P1 / P2, Unassigned, Assigned to me, Breaching SLA soon), search, sort and page. Click
a row to open it in the record form. Listing is read-only and runs with the connection's ACLs. Saving
from the form still needs writes enabled.

### Where the screens show up

- **Claude, ChatGPT and Goose** render the forms and the workspace as they are.
- **VS Code** needs 1.109 or later. On some setups you also need to turn on `chat.mcp.apps.enabled`.
- **Cursor** renders them reliably when nowaikit is in the global `~/.cursor/mcp.json`, which
  `nowaikit setup` writes. Keep Cursor up to date.
- **Antigravity** (the Antigravity App, 2.34.0 or later) opens the workspace in the side panel beside
  the chat, and lists it full page under Plugins. The forms still show inline. A ready-made plugin with
  the server, lean mode and a workspace skill is in
  [`clients/antigravity/nowaikit/`](../clients/antigravity/nowaikit/). The Antigravity CLI and IDE run
  the same tools as plain text.

Example files (in the GitHub repository): [`clients/claude-desktop/`](../clients/claude-desktop/)

**Verify**: open Claude Desktop > Settings > Developer. `nowaikit` should show as running.

---

## ChatGPT

For ChatGPT Desktop, `nowaikit setup` prints the details to paste into its connector settings. To reach your
own NowAIKit server over HTTPS instead, start it with a key and put it behind a reverse proxy or tunnel:

```bash
NOWAIKIT_API_KEY=choose-a-long-random-key nowaikit serve --host 0.0.0.0 --port 3000
```

The MCP address is then `https://your-host/mcp`. See
[Installation: HTTP server](INSTALLATION.md#http-server) for the endpoints.

---

## OpenAI Codex

Run `nowaikit setup` once to save your instance, then add NowAIKit to Codex:

```bash
codex mcp add nowaikit --env MCP_TOOL_DISCOVERY=lean -- npx -y nowaikit
```

Codex saves this in `~/.codex/config.toml`.

To use NowAIKit from your own Python code with the OpenAI API, start from the sample in
[clients/codex](../clients/codex/SETUP.md).

---

## Google Gemini

The simplest route is Gemini CLI, which `nowaikit setup` configures for you. The repository also has a
Python sample in `clients/gemini`.

### Python sample

```bash
cd clients/gemini
pip install google-genai mcp python-dotenv

cp .env.basic.example .env
```

Edit `.env`:
```env
SERVICENOW_INSTANCE_URL=https://yourinstance.service-now.com
SERVICENOW_AUTH_METHOD=basic
SERVICENOW_BASIC_USERNAME=your_username
SERVICENOW_BASIC_PASSWORD=your_password
WRITE_ENABLED=false
GEMINI_API_KEY=your_gemini_api_key
```

```bash
python servicenow_gemini_client.py
```

The sample uses `gemini-4-carbon`, which is a paid model. Set `GEMINI_MODEL` in `.env` to use another one.

For Vertex AI, authenticate with `gcloud auth application-default login`, then set
`GOOGLE_GENAI_USE_VERTEXAI=true`, `GOOGLE_CLOUD_PROJECT` and `GOOGLE_CLOUD_LOCATION` in `.env`. The
ServiceNow settings stay the same.

See the full guide: [clients/gemini/SETUP.md](../clients/gemini/SETUP.md)

---

## Cursor (now Grok Build)

Create `.cursor/mcp.json` in your project (or `~/.cursor/mcp.json` for every project):

```json
{
  "mcpServers": {
    "nowaikit": {
      "command": "npx",
      "args": ["-y", "nowaikit"],
      "env": {
        "SERVICENOW_INSTANCE_URL": "https://yourinstance.service-now.com",
        "SERVICENOW_AUTH_METHOD": "basic",
        "SERVICENOW_BASIC_USERNAME": "your_username",
        "SERVICENOW_BASIC_PASSWORD": "your_password",
        "MCP_TOOL_DISCOVERY": "lean"
      }
    }
  }
}
```

For OAuth, use the same lines as in the Claude Desktop example. Example files are in the
repository at `clients/cursor/.cursor/mcp.basic.json` and `mcp.oauth.json`.

**Verify**: open Cursor > Settings > MCP. `nowaikit` should appear in the list.

See the full guide: [clients/cursor/SETUP.md](../clients/cursor/SETUP.md)

---

## VS Code

VS Code supports MCP servers in GitHub Copilot Chat agent mode. Current VS Code reads a user file,
`~/.copilot/mcp-config.json` (or `$COPILOT_HOME/mcp-config.json`), with an `mcpServers` key. It applies
to every workspace:

```json
{
  "mcpServers": {
    "nowaikit": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "nowaikit"],
      "env": {
        "SERVICENOW_INSTANCE_URL": "https://yourinstance.service-now.com",
        "SERVICENOW_AUTH_METHOD": "basic",
        "SERVICENOW_BASIC_USERNAME": "your_username",
        "SERVICENOW_BASIC_PASSWORD": "your_password",
        "MCP_TOOL_DISCOVERY": "lean"
      }
    }
  }
}
```

You can also run **MCP: Add Server** and choose **Copilot Global**. For a team, put the same block in
`.mcp.json` at the workspace root. Older VS Code versions use `.vscode/mcp.json` or the profile
`mcp.json` with a `servers` key instead. `nowaikit setup` writes both the current file and the older
profile file, so either version picks it up. VS Code renders the interactive forms inline.

**Verify**: open Copilot Chat in agent mode and check the tools list for NowAIKit.

See the full guide: [clients/vscode/SETUP.md](../clients/vscode/SETUP.md)

---

## Windsurf, Cline, Continue.dev and others

`nowaikit setup` writes the config for these for you:

| Client | File |
|--------|------|
| Windsurf (now Devin Desktop) | `~/.config/devin/mcp_config.json`, or `%APPDATA%\devin\mcp_config.json` on Windows |
| Continue.dev | `~/.continue/mcpServers/nowaikit.yaml` |
| Cline | Open it with **Configure MCP Servers** in the Cline panel |
| Gemini CLI | `~/.gemini/settings.json` |
| Antigravity | `~/.gemini/antigravity/mcp_config.json` |

Any other client that launches stdio MCP servers works with the same `command`, `args` and `env` block
shown for Cursor.

---

## Troubleshooting

Start with `nowaikit doctor`. It checks the instance, login, roles, permission tiers and each
configured client, and prints the fix.

| Problem | Solution |
|---------|----------|
| Server won't start | Check Node.js is 20 or newer (`node --version`) and run `nowaikit doctor` |
| Authentication failed | Check the instance URL has no trailing slash and the credentials are right. For OAuth run `nowaikit auth test` |
| No tools showing | Check the MCP server logs in your client. When running from a clone, the path to `dist/server.js` must be absolute |
| Tool call refused | Check the `WRITE_ENABLED`, `SCRIPTING_ENABLED`, `ATF_ENABLED` and `NOW_ASSIST_ENABLED` settings, or the matching `--allow-*` flags |
| `sn_mcp_*` or `sn_a2a_*` tools fail | They need an OAuth sign-in with JWT tokens. Run `nowaikit setup` and pick browser OAuth, or set the OAuth app's Token Format to JWT and run `nowaikit auth login` again |
| OAuth token errors | Check the client ID and secret and that the OAuth app is active in ServiceNow |
