# NowAIKit for Antigravity

ServiceNow tools for the Antigravity App, CLI and IDE, plus a live records workspace that opens in the
side panel beside the chat.

## Before you install

1. Node.js 20 or later.
2. Connect your instance once with the NowAIKit setup wizard. It stores the instance and credentials in
   `~/.config/nowaikit/instances.json`, which this plugin's MCP server reads:

   ```bash
   npx nowaikit setup
   ```

## Install

```bash
agy plugin validate --strict ./clients/antigravity/nowaikit
agy plugin install ./clients/antigravity/nowaikit
```

## What you get

- The NowAIKit MCP server in lean mode: a small core set of tools, with search to reach the rest of the catalog.
- `open_workspace`: a records workspace in the side panel (and full page under Plugins) with a table
  picker, presets (Active, P1 / P2, Unassigned, Assigned to me, Breaching SLA soon), search, sorting and
  paging. Rows open in the record form.
- The `servicenow-workspace` skill, which tells the agent to open the workspace for lists instead of
  printing tables in chat.

Writes are off unless you enable them for the instance in `nowaikit setup`. Everything runs with the
connection's ServiceNow permissions.
