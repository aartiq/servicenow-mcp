# Claude Desktop setup

Connect Claude Desktop to ServiceNow with NowAIKit. If you'd rather install nothing, use the
[hosted connector](https://nowaikit.com/docs/connect-claude).

## The quick way

```bash
npm install -g nowaikit
nowaikit setup     # connects to ServiceNow and writes the config for you
nowaikit doctor    # checks the instance, sign-in, roles and config
```

If PowerShell says that running scripts is disabled, type `nowaikit.cmd setup`.

Use the steps below if you'd rather edit the config yourself. You need Node.js 20 or later.

## Edit the config yourself

| OS | Config file |
|----|-------------|
| macOS | `~/Library/Application Support/Claude/claude_desktop_config.json` |
| Windows | `%LOCALAPPDATA%\Claude-Data\claude_...\claude_desktop_config.json` |
| Windows, Microsoft Store version | `%LOCALAPPDATA%\Packages\Claude_...\LocalCache\Roaming\Claude\claude_desktop_config.json` |
| Windows, older installs | `%APPDATA%\Claude\claude_desktop_config.json` |
| Linux | `~/.config/Claude/claude_desktop_config.json` |

On Windows, Claude reads only the folder it uses itself and says nothing about a file anywhere else. If more than
one of these folders exists, use the first in the list. `nowaikit setup` finds the right one for you.

The files [`claude_desktop_config.basic.json`](claude_desktop_config.basic.json) and
[`claude_desktop_config.oauth.json`](claude_desktop_config.oauth.json) are ready to copy.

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

To create the OAuth app by hand, follow [ServiceNow OAuth setup](../../docs/SERVICENOW_OAUTH_SETUP.md).

## Check it

Quit Claude Desktop fully (on Windows, right-click its tray icon and choose Quit) and open it again. **Settings > Developer** should show `nowaikit` as running. Then ask:

```
List my 5 most recent open incidents
```

## Run a build from this repository

Run `npm install && npm run build`, then use `"command": "node"` and
`"args": ["/absolute/path/to/nowaikit/dist/server.js"]`. The path has to be absolute.

## Troubleshooting

Start with `nowaikit doctor`. It prints a fix for anything that's wrong.

| Problem | Solution |
|---------|----------|
| `nowaikit` is not running | Open **Settings > Developer** and read its log, and check that `npx -y nowaikit --version` runs in a terminal |
| Sign-in fails | Check the instance URL has no trailing slash, then run `nowaikit auth test` |
