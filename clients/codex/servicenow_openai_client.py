"""
NowAIKit + the OpenAI API.

Starts NowAIKit as a local MCP server (stdio), keeps it open for the whole conversation and offers its
tools to the model as function calls. For the Codex CLI you do not need this file: see SETUP.md.

Requirements: pip install openai python-dotenv, and Node.js 20 or later
Usage:
  1. Copy .env.basic.example or .env.oauth.example to .env and fill in your values.
  2. python servicenow_openai_client.py "List my 5 most recent open P1 incidents"
"""

import json
import os
import shlex
import subprocess
import sys
from typing import Any

# Runs the installed package. Point NOWAIKIT_COMMAND at a source build with "node ../../dist/server.js".
COMMAND = shlex.split(os.environ.get("NOWAIKIT_COMMAND", "npx -y nowaikit"))
MODEL = os.environ.get("OPENAI_MODEL", "gpt-6.3-astra")


class NowAIKit:
    """One MCP session over stdio. The server answers on stdout for as long as stdin stays open."""

    def __init__(self) -> None:
        # Lean discovery lists a small core. The model reaches every other tool with search_tools and run_tool.
        env = {**os.environ, "MCP_TOOL_DISCOVERY": os.environ.get("MCP_TOOL_DISCOVERY", "lean")}
        self._proc = subprocess.Popen(
            COMMAND, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8", env=env
        )
        self._next_id = 0
        self._request("initialize", {
            "protocolVersion": "2025-06-18",
            "capabilities": {},
            "clientInfo": {"name": "nowaikit-openai-example", "version": "1.0"},
        })
        self._send({"method": "notifications/initialized"})

    def _send(self, message: dict[str, Any]) -> None:
        assert self._proc.stdin
        self._proc.stdin.write(json.dumps({"jsonrpc": "2.0", **message}) + "\n")
        self._proc.stdin.flush()

    def _request(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
        self._next_id += 1
        self._send({"id": self._next_id, "method": method, "params": params})
        assert self._proc.stdout
        for line in self._proc.stdout:
            message = json.loads(line)
            if message.get("id") != self._next_id:
                continue  # A notification, such as a changed tool list.
            if "error" in message:
                raise RuntimeError(message["error"].get("message", "MCP error"))
            return message["result"]
        raise RuntimeError("The NowAIKit server stopped. Its messages are printed above.")

    def tools(self) -> list[dict[str, Any]]:
        return self._request("tools/list", {})["tools"]

    def call(self, name: str, arguments: dict[str, Any]) -> str:
        result = self._request("tools/call", {"name": name, "arguments": arguments})
        return "\n".join(c.get("text", "") for c in result.get("content", []) if c.get("type") == "text")

    def close(self) -> None:
        assert self._proc.stdin
        self._proc.stdin.close()
        self._proc.wait(timeout=10)


def mcp_tools_as_openai_functions(tools: list[dict]) -> list[dict]:
    """Convert MCP tool definitions to OpenAI function calling format."""
    return [
        {
            "type": "function",
            "function": {
                "name": t["name"],
                "description": t["description"],
                "parameters": t["inputSchema"],
            },
        }
        for t in tools
    ]


def run_agent(user_message: str) -> str:
    """Send a question, run every tool call the model asks for, and return its final answer."""
    import openai

    client = openai.OpenAI(api_key=os.environ["OPENAI_API_KEY"])
    messages: list[Any] = [{"role": "user", "content": user_message}]
    server = NowAIKit()
    try:
        while True:
            # Listed again on each turn, because search_tools adds the tools it finds.
            response = client.chat.completions.create(
                model=MODEL, messages=messages, tools=mcp_tools_as_openai_functions(server.tools())
            )
            message = response.choices[0].message
            if not message.tool_calls:
                return message.content or ""
            messages.append(message)
            for tc in message.tool_calls:
                result = server.call(tc.function.name, json.loads(tc.function.arguments or "{}"))
                messages.append({"role": "tool", "tool_call_id": tc.id, "content": result})
    finally:
        server.close()


if __name__ == "__main__":
    from dotenv import load_dotenv

    load_dotenv()
    query = " ".join(sys.argv[1:]) or "List my 5 most recent open P1 incidents"
    print(f"Query: {query}\n")
    print(f"Answer:\n{run_agent(query)}")
