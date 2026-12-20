# NowAIKit for Gemini CLI

This extension connects Gemini CLI to ServiceNow through the NowAIKit MCP server.

- Connect an instance once with `npx nowaikit setup`. Credentials stay in `~/.config/nowaikit/instances.json`, never in chat.
- The server runs in lean mode: a small core set of tools is listed, and `search_tools` plus `run_tool` reach the rest of the 500+ tools.
- Read before you write. Show the user what will change before calling any create, update or delete tool.
- Writes are off by default. If a write is refused, say which setting enables it for that instance rather than working round it.
- For multi-step jobs use the bundled skills: incident triage, change risk review, ACL audits, CMDB health, field service, update set review and safe deployment.

Docs: https://nowaikit.com/docs
