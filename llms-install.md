# Installing NowAIKit (for AI agents such as Cline)

NowAIKit is an MCP server for ServiceNow. It runs locally over stdio from the `nowaikit` npm package.

## 1. Connect a ServiceNow instance

Ask the user to run this in a terminal. It's interactive and stores credentials in `~/.config/nowaikit/instances.json`, so they never go into the MCP settings file:

```bash
npx nowaikit setup
```

The user needs their instance name (for `https://acme.service-now.com` that's `acme`) and either a username and password or OAuth client details. Don't ask the user to paste a password into chat.

## 2. Add the server to the MCP settings

Add this entry to `cline_mcp_settings.json` under `mcpServers`:

```json
{
  "mcpServers": {
    "nowaikit": {
      "command": "npx",
      "args": ["-y", "nowaikit"],
      "env": { "MCP_TOOL_DISCOVERY": "lean" },
      "disabled": false,
      "autoApprove": []
    }
  }
}
```

`MCP_TOOL_DISCOVERY=lean` lists 17 core tools. The model reaches the rest of the 500+ tools through `search_tools` and `run_tool`, which keeps the context small.

## 3. Check it works

Call the `get_current_instance` tool. It should return the instance the user connected. If it fails with 401 or 403, ask the user to run `npx nowaikit auth test` and follow what it prints.

## Notes

- Writes are off by default. To allow creating and updating records on an instance the user sets `WRITE_ENABLED=true` for that instance by running `npx nowaikit setup` again. Don't enable writes on a production instance without the user asking.
- Requires Node.js 20 or later.
- Docs: https://nowaikit.com/docs
