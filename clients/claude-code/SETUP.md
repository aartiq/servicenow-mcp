# Claude Code setup

Connect Claude Code to ServiceNow with NowAIKit. You need Node.js 20 or later.

## The quick way

Save your instance once, then add NowAIKit. No credentials go in the Claude Code config:

```bash
npm install -g nowaikit
nowaikit setup
claude mcp add nowaikit -e MCP_TOOL_DISCOVERY=lean -- npx -y nowaikit
```

`nowaikit setup` can also add it for you, in every folder. With OAuth, run `nowaikit auth login` once to sign in as yourself.

Or install the plugin, which brings the skills too:

```
/plugin marketplace add aartiq/servicenow-mcp
/plugin install nowaikit@nowaikit
```

## Pass the settings yourself

Everything after `--` is the command Claude Code runs. Add `--scope user` before `-e` to use NowAIKit in every
project.

Basic auth:

```bash
claude mcp add nowaikit \
  -e SERVICENOW_INSTANCE_URL=https://yourinstance.service-now.com \
  -e SERVICENOW_AUTH_METHOD=basic \
  -e SERVICENOW_BASIC_USERNAME=your_username \
  -e SERVICENOW_BASIC_PASSWORD=your_password \
  -e MCP_TOOL_DISCOVERY=lean \
  -- npx -y nowaikit
```

OAuth with a service account:

```bash
claude mcp add nowaikit \
  -e SERVICENOW_INSTANCE_URL=https://yourinstance.service-now.com \
  -e SERVICENOW_AUTH_METHOD=oauth \
  -e SERVICENOW_OAUTH_CLIENT_ID=your_client_id \
  -e SERVICENOW_OAUTH_CLIENT_SECRET=your_client_secret \
  -e SERVICENOW_OAUTH_USERNAME=your_username \
  -e SERVICENOW_OAUTH_PASSWORD=your_password \
  -e MCP_TOOL_DISCOVERY=lean \
  -- npx -y nowaikit
```

`MCP_TOOL_DISCOVERY=lean` lists a small core of tools and finds the rest of the 600+ on demand. For a role package
instead, use `-e MCP_TOOL_PACKAGE=service_desk`. See [tool packages](../../docs/TOOL_PACKAGES.md).

**On Windows** the `\` at the line ends does not work in PowerShell or Command Prompt. Put the command on one line:

```powershell
claude mcp add --scope user nowaikit -e MCP_TOOL_DISCOVERY=lean -- npx -y nowaikit
```

If PowerShell says that running scripts is disabled, type `nowaikit.cmd` and `npx.cmd` instead of `nowaikit` and `npx`.

## Allow changes

NowAIKit starts read-only. To let it create and update records, add it again with `--allow-write` at the end:

```bash
claude mcp remove nowaikit
claude mcp add nowaikit -e MCP_TOOL_DISCOVERY=lean -- npx -y nowaikit --allow-write
```

## Check it

`claude mcp list` should show `nowaikit` as connected. Then ask in a session:

```
List my 5 most recent open incidents
```

## Run a build from this repository

Run `npm install && npm run build`, then end the command with `-- node /absolute/path/to/nowaikit/dist/server.js`.

## Troubleshooting

Start with `nowaikit doctor`. It prints a fix for anything that's wrong.

| Problem | Solution |
|---------|----------|
| `nowaikit` is not connected | Check that `npx -y nowaikit --version` runs in a terminal |
| Sign-in fails | Check the instance URL has no trailing slash, then run `nowaikit auth test` |
