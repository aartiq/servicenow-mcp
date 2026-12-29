# OpenAI Codex and OpenAI API setup

## Codex

Run `nowaikit setup` and tick **Codex and ChatGPT desktop**. The Codex CLI, its editor extension and the ChatGPT
desktop app share one config, so one entry covers all three. To add it by hand after setup:

```bash
codex mcp add nowaikit --env MCP_TOOL_DISCOVERY=lean -- npx -y nowaikit
```

Codex saves this in `~/.codex/config.toml` (`%USERPROFILE%\.codex\config.toml` on Windows). If the first start takes
too long, add `startup_timeout_sec = 60` under `[mcp_servers.nowaikit]`. Codex inside WSL has its own home folder, so
run setup there as well.

Or install the plugin, which brings the skills too:

```bash
codex plugin marketplace add aartiq/servicenow-mcp
```

Then start `codex`, enter `/plugins`, choose NowAIKit and select **Install plugin**. Start a new session
before you use it.

## Your own code with the OpenAI API

`servicenow_openai_client.py` in this folder starts NowAIKit as a local MCP server, keeps it open for the
conversation, offers its tools to GPT-6.3 Astra (`gpt-6.3-astra`) as function calls and runs the ones the
model asks for.

You need Node.js 20 or later, Python 3.9 or later and an OpenAI API key.

```bash
cd clients/codex
pip install openai python-dotenv
cp .env.basic.example .env    # or .env.oauth.example
```

Fill in `.env`, then ask something:

```bash
python servicenow_openai_client.py "List my top 5 open P1 incidents"
```

The server lists a small core of tools and the model finds the rest with `search_tools`. Set
`MCP_TOOL_PACKAGE` with `MCP_TOOL_DISCOVERY=full` for a role package instead, `WRITE_ENABLED=true` to allow
changes and `OPENAI_MODEL` for another model.

To run a build from this repository, set `NOWAIKIT_COMMAND="node ../../dist/server.js"` in your shell.

## Troubleshooting

| Problem | Solution |
|---------|----------|
| `ModuleNotFoundError` | Run `pip install openai python-dotenv` |
| Authentication failed | Check the instance URL and credentials, then run `npx -y nowaikit doctor` in this folder |
| No tool calls | Ask a more specific question about ServiceNow records |
