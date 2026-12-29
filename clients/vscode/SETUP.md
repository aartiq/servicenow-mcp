# VS Code setup

Connect GitHub Copilot in VS Code to ServiceNow with NowAIKit. The same config works for Copilot CLI.

## The quick way

```bash
npm install -g nowaikit
nowaikit setup     # connects to ServiceNow and writes the config for you
nowaikit doctor    # checks the instance, sign-in, roles and config
```

Use the steps below if you'd rather edit the config yourself. You need Node.js 20 or later.

## Edit the config yourself

Current VS Code reads `~/.copilot/mcp-config.json` (`%USERPROFILE%\.copilot\mcp-config.json` on Windows, or
`$COPILOT_HOME/mcp-config.json`), which applies to every workspace. For a team, put the same block in `.mcp.json` at the workspace root.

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

With OAuth:

```json
{
  "mcpServers": {
    "nowaikit": {
      "type": "stdio",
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
      },
      "tools": ["*"]
    }
  }
}
```

Older VS Code versions read `.vscode/mcp.json` instead. The block is the same, with `servers` in place of
`mcpServers`.

OAuth here signs in with a service account. To sign in as yourself, run `nowaikit setup`, choose OAuth, then
run `nowaikit auth login`. No username or password goes in the config.

`MCP_TOOL_DISCOVERY=lean` lists a small core of tools and finds the rest of the 600+ on demand. For a role package
instead, set `MCP_TOOL_PACKAGE`, for example `service_desk`. See [tool packages](../../docs/TOOL_PACKAGES.md).

## Allow changes

NowAIKit starts read-only. Add `"WRITE_ENABLED": "true"` to `env`, or `"--allow-write"` to `args`, and restart
the client. The other permissions are in the [configuration reference](../../docs/CONFIGURATION.md).

## Check it

Open Copilot Chat, choose Copilot as the session target and look for NowAIKit in the tools list. Then ask:

```
List my open incidents
```

## Run a build from this repository

Run `npm install && npm run build`, then use `"command": "node"` and
`"args": ["/absolute/path/to/nowaikit/dist/server.js"]`. The path has to be absolute.

## Troubleshooting

Start with `nowaikit doctor`. It prints a fix for anything that's wrong.

| Problem | Solution |
|---------|----------|
| NowAIKit is not in the tools list | Restart VS Code after editing the config, and check that Copilot is the session target |
| Sign-in fails | Check the instance URL has no trailing slash, then run `nowaikit auth test` |
| Copilot does not answer | Check that your GitHub Copilot subscription is active |
