# Grok Build (Cursor) setup

Connect Grok Build (Cursor) to ServiceNow with NowAIKit.

## The quick way

```bash
npm install -g nowaikit
nowaikit setup     # connects to ServiceNow and writes the config for you
nowaikit doctor    # checks the instance, sign-in, roles and config
```

Use the steps below if you'd rather edit the config yourself. You need Node.js 20 or later.

## Edit the config yourself

Create `~/.cursor/mcp.json` (`%USERPROFILE%\.cursor\mcp.json` on Windows) for every project, or `.cursor/mcp.json` in
one. The files
[`mcp.basic.json`](.cursor/mcp.basic.json) and [`mcp.oauth.json`](.cursor/mcp.oauth.json) are ready to copy.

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

With OAuth:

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

OAuth here signs in with a service account. To sign in as yourself, run `nowaikit setup`, choose OAuth, then
run `nowaikit auth login`. No username or password goes in the config.

`MCP_TOOL_DISCOVERY=lean` lists a small core of tools and finds the rest of the 600+ on demand. For a role package
instead, set `MCP_TOOL_PACKAGE`, for example `service_desk`. See [tool packages](../../docs/TOOL_PACKAGES.md).

## Allow changes

NowAIKit starts read-only. Add `"WRITE_ENABLED": "true"` to `env`, or `"--allow-write"` to `args`, and restart
the client. The other permissions are in the [configuration reference](../../docs/CONFIGURATION.md).

To keep credentials out of the file, point to environment variables:

```json
"SERVICENOW_BASIC_USERNAME": "${env:SN_USERNAME}",
"SERVICENOW_BASIC_PASSWORD": "${env:SN_PASSWORD}"
```

## Project rules (optional)

Copy [`.cursorrules`](.cursorrules) into your project. It tells the assistant when to use the ServiceNow tools.

## Check it

Quit the app and open it again, then open **Customize > MCPs**. `nowaikit` should be connected. Then ask in chat:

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
| Server not connecting | Restart the app after editing the config, and check that `npx -y nowaikit --version` runs in a terminal |
| Sign-in fails | Check the instance URL has no trailing slash, then run `nowaikit auth test` |
| No MCPs section under Customize | Update the app to the latest version |
