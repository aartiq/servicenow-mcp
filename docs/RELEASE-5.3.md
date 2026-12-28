# Upgrading to 5.3

Most setups need no change. Two things are worth knowing.

## Default models changed

The desktop app, the setup wizard and direct mode now default to the newest flagship model of each
provider. In the current version these are `claude-opus-5-6`, `gpt-6.3-astra` and `gemini-4-carbon`. If you never picked a model, you get the newer one after updating. If you saved
a model the provider has since retired (for example an old GPT-4o or Gemini 4 Argon setting),
NowAIKit falls back to the new default instead of returning an error. To keep a specific model, set it
in the app or with `--model`.

Gemini 4 Carbon has no free tier. If you rely on the free Gemini tier, choose `gemini-helium` instead.

## VS Code reads a new config file

Current VS Code reads MCP servers from `~/.copilot/mcp-config.json` (or `$COPILOT_HOME/mcp-config.json`),
not the profile `mcp.json`. Running `nowaikit setup` again writes both, so either version of VS Code
finds NowAIKit. If you set it up by hand, copy your `nowaikit` entry into the new file under
`mcpServers`, as shown in [Client setup](CLIENT_SETUP.md#vs-code).

## New, all off by default

Craft Sharing Protocol tools, MCP events and write confirmation only switch on when you configure
them. See [CSP](CSP.md), [Events](EVENTS.md) and the `NOWAIKIT_CONFIRM_WRITES` entry in the
[configuration reference](CONFIGURATION.md).

After updating, run `nowaikit doctor`.
