# Client setup guide

Step-by-step setup for connecting NowAIKit to each supported AI client.

## Nothing to install: the hosted connector

For Claude, ChatGPT, Codex, and Microsoft Copilot Studio and Teams, use the hosted connector at
`https://mcp.nowaikit.com/mcp`. Each person signs in to their own ServiceNow, so their own roles apply.
Steps: [Claude](https://nowaikit.com/docs/connect-claude),
[ChatGPT and Codex](https://nowaikit.com/docs/connect-chatgpt) and
[Microsoft Copilot Studio and Teams](https://nowaikit.com/docs/connect-microsoft-copilot).

The rest of this page is for running NowAIKit yourself.

## The quick way

```bash
npm install -g nowaikit
nowaikit setup     # connects to ServiceNow and writes your AI client's config
nowaikit doctor    # checks the instance, login, roles and every configured client
```

The wizard finds the AI apps on your computer and adds NowAIKit to the ones you tick, on macOS, Windows and Linux:
Claude Desktop, Claude Code, Codex and the ChatGPT desktop app, Grok Build (Cursor), VS Code and Copilot CLI,
Antigravity, Gemini CLI, Devin Desktop (Windsurf), Cline, Continue.dev, LM Studio, Kiro, Junie, OpenCode, and
Visual Studio on Windows. Your other MCP servers stay as they are. The desktop app does the same on its first run.

If PowerShell says that running scripts is disabled, type `nowaikit.cmd setup`. Use the manual steps below if you'd
rather edit the config yourself.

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

**On Windows** the `\` at the line ends does not work in PowerShell or Command Prompt. Put the command on one line:

```powershell
claude mcp add --scope user nowaikit -e MCP_TOOL_DISCOVERY=lean -- npx -y nowaikit
```

If PowerShell says that running scripts is disabled, type `nowaikit.cmd` and `npx.cmd` instead of `nowaikit` and `npx`.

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
| Windows | `%LOCALAPPDATA%\Claude-Data\claude_...\claude_desktop_config.json` |
| Windows, Microsoft Store version | `%LOCALAPPDATA%\Packages\Claude_...\LocalCache\Roaming\Claude\claude_desktop_config.json` |
| Windows, older installs | `%APPDATA%\Claude\claude_desktop_config.json` |
| Linux | `~/.config/Claude/claude_desktop_config.json` |

On Windows, Claude reads only the folder it uses itself and says nothing about a file anywhere else. If more than
one of these folders exists, use the first in the list. `nowaikit setup` finds the right one for you.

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

## Codex and the ChatGPT desktop app

`nowaikit setup` configures both: the Codex CLI, its editor extension and the ChatGPT desktop app read the same
file, `~/.codex/config.toml` (on Windows `%USERPROFILE%\.codex\config.toml`). To add it by hand instead, run
`nowaikit setup` once to save your instance, then:

```bash
codex mcp add nowaikit --env MCP_TOOL_DISCOVERY=lean -- npx -y nowaikit
codex mcp list
```

On a slow connection the first start can take longer than Codex waits. Add `startup_timeout_sec = 60` under
`[mcp_servers.nowaikit]` in that file. Codex inside WSL has its own home folder, so run setup there as well.
In the ChatGPT desktop app the servers are under **Settings > MCP servers**.

Start Codex or the ChatGPT app again to load it. `nowaikit doctor` checks the entry.

To use NowAIKit from your own Python code with the OpenAI API, start from the sample in
[clients/codex](../clients/codex/SETUP.md).

---

## ChatGPT on the web

ChatGPT in the browser needs an address it can reach. The hosted one is `https://mcp.nowaikit.com/mcp`: open
[Plugins](https://chatgpt.com/plugins), choose **Add**, then **Add custom MCP server**, and sign in to your own
ServiceNow.

To reach your own NowAIKit server instead, start it with a key and put it behind a reverse proxy or tunnel:

```bash
NOWAIKIT_API_KEY=choose-a-long-random-key nowaikit serve --host 0.0.0.0 --port 3000
```

The MCP address is then `https://your-host/mcp`. See
[Installation: HTTP server](INSTALLATION.md#http-server) for the endpoints.

---

## Google Gemini

`nowaikit setup` configures Antigravity (the app, the IDE and the `agy` command) and Gemini CLI. By hand:

```bash
agy mcp add -e MCP_TOOL_DISCOVERY=lean nowaikit -- npx -y nowaikit
```

Antigravity keeps its servers in `~/.gemini/config/mcp_config.json` (`%USERPROFILE%\.gemini\config\mcp_config.json`
on Windows). Restart it, then look under **Plugins > Installed > MCP Servers**. The repository also has a Python
sample in `clients/gemini`.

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

## Grok Build (Cursor)

Create `~/.cursor/mcp.json` (`%USERPROFILE%\.cursor\mcp.json` on Windows), or `.cursor/mcp.json` in one project:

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

**Verify**: quit the app and open it again, then look under **Customize > MCPs**.

See the full guide: [clients/cursor/SETUP.md](../clients/cursor/SETUP.md)

---

## VS Code

VS Code with GitHub Copilot reads `~/.copilot/mcp-config.json` (`%USERPROFILE%\.copilot\mcp-config.json` on
Windows, or `$COPILOT_HOME/mcp-config.json`) with an `mcpServers` key. It applies to every workspace, and
Copilot CLI reads the same file:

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
      },
      "tools": ["*"]
    }
  }
}
```

You can also run **MCP: Add Server** and choose **Copilot Global**. For a team, put the same block in
`.mcp.json` at the workspace root. Older VS Code versions use `.vscode/mcp.json` or the profile
`mcp.json` with a `servers` key instead. `nowaikit setup` writes both the current file and the older
profile file, so either version picks it up. VS Code renders the interactive forms inline.

For Copilot CLI you can also run `copilot mcp add nowaikit --env MCP_TOOL_DISCOVERY=lean -- npx -y nowaikit`.

**Verify**: open Copilot Chat, choose Copilot as the session target and check the tools list for NowAIKit.

See the full guide: [clients/vscode/SETUP.md](../clients/vscode/SETUP.md)

---

## Gemini CLI, Devin Desktop, Cline, Continue.dev and others

`nowaikit setup` writes the config for these for you:

| Client | File |
|--------|------|
| Devin Desktop (Windsurf) | `~/.config/devin/mcp_config.json`, or `%APPDATA%\devin\mcp_config.json` on Windows |
| Continue.dev | `~/.continue/mcpServers/nowaikit.yaml` |
| Cline | `~/.cline/data/settings/cline_mcp_settings.json` |
| Gemini CLI | `~/.gemini/settings.json` |
| LM Studio | `~/.lmstudio/mcp.json` |
| Kiro | `~/.kiro/settings/mcp.json` |
| Junie (JetBrains) | `~/.junie/mcp/mcp.json` |
| OpenCode | `~/.config/opencode/opencode.json`, under `mcp` |
| Visual Studio 2022 and later | `%USERPROFILE%\.mcp.json`, with a `servers` key |

`~` is your home folder: `%USERPROFILE%` on Windows.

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
