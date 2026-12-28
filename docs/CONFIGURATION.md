# Configuration reference

Every NowAIKit setting is an environment variable, set in your AI client's MCP config, a `.env` file in
the working directory, or your shell. `nowaikit setup` writes the common ones for you and
`nowaikit doctor` checks them. This page is the full list.

## Older names that still work

Earlier docs and the website used some shorter names. They are all accepted, and when both a short
name and its canonical name are set, the canonical name wins.

| Older name | Same as |
|------------|---------|
| `SN_INSTANCE_URL` | `SERVICENOW_INSTANCE_URL` |
| `SN_USERNAME` / `SN_PASSWORD` | `SERVICENOW_USERNAME` / `SERVICENOW_PASSWORD` (basic auth, or the OAuth user when a client ID is set) |
| `SN_OAUTH_CLIENT_ID` / `SN_OAUTH_CLIENT_SECRET` | `SERVICENOW_OAUTH_CLIENT_ID` / `SERVICENOW_OAUTH_CLIENT_SECRET` (and implies `SERVICENOW_AUTH_METHOD=oauth`) |
| `SN_AUTH_METHOD` | `SERVICENOW_AUTH_METHOD` |
| `SN_PERSONA` | `MCP_TOOL_PACKAGE`, see [Tool packages](TOOL_PACKAGES.md) for the persona names |
| `HTTP_PORT` | `PORT` |
| `SN_BEARER_TOKEN` | `SERVICENOW_BEARER_TOKEN` |

## Using a .env file

`nowaikit mcp`, `nowaikit serve`, `nowaikit doctor` and `node dist/server.js` read a `.env` file in the
folder they start in. When a setting is in more than one place, the first of these wins:

1. A launch flag.
2. A real environment variable, from your shell or the `env` block of your MCP client.
3. For the connection (URL, user, password, client ID, token, instances file): the instances saved by
   `nowaikit setup`. When you have saved instances, the `nowaikit` commands leave the connection settings in
   `.env` alone.
4. The `.env` file.

`NODE_OPTIONS`, `NODE_TLS_REJECT_UNAUTHORIZED` and similar Node settings are only taken from the real
environment. `nowaikit doctor` shows which file was read.

## Launch flags

An MCP client can pass these after `npx -y nowaikit` (or `nowaikit mcp`) instead of setting env vars.
Unlike the env aliases, an explicit flag always applies.

| Flag | Sets |
|------|------|
| `--allow-write` | `WRITE_ENABLED=true` |
| `--allow-cmdb` | `WRITE_ENABLED=true`, `CMDB_WRITE_ENABLED=true` |
| `--allow-scripting` | `WRITE_ENABLED=true`, `SCRIPTING_ENABLED=true` |
| `--allow-atf` | `ATF_ENABLED=true` |
| `--allow-agentic` (or `--allow-now-assist`) | `NOW_ASSIST_ENABLED=true` |
| `--allow-fluent` | `FLUENT_ENABLED=true` |
| `--allow-all` | write, CMDB, scripting, ATF and Now Assist |
| `--read-only` | write, CMDB and scripting off |
| `--lean` | `MCP_TOOL_DISCOVERY=lean` |
| `--persona <name>` | `SN_PERSONA` |
| `--package <name>` | `MCP_TOOL_PACKAGE` |
| `--discovery <mode>` | `MCP_TOOL_DISCOVERY` |
| `--instance <name>` | `SN_DEFAULT_INSTANCE` |
| `--transport <stdio\|sse\|http>` | `TRANSPORT` |
| `--port <n>` | `PORT` |

## Connection and authentication

| Variable | Default | Description |
|----------|---------|-------------|
| `SERVICENOW_INSTANCE_URL` | (required) | e.g. `https://yourcompany.service-now.com` |
| `SERVICENOW_AUTH_METHOD` | `basic` | `basic` or `oauth` |
| `SERVICENOW_BASIC_USERNAME` / `SERVICENOW_BASIC_PASSWORD` | | Basic-auth credentials. |
| `SERVICENOW_OAUTH_CLIENT_ID` / `SERVICENOW_OAUTH_CLIENT_SECRET` | | OAuth app credentials. |
| `SERVICENOW_OAUTH_USERNAME` / `SERVICENOW_OAUTH_PASSWORD` | | Service account for the OAuth password grant. |
| `SERVICENOW_BEARER_TOKEN` | | A pre-obtained access token. Lets a process connect with only a token (used by gateways). |
| `SN_INSTANCES_CONFIG` | | Path to an `instances.json` file. See [Multi-instance](MULTI_INSTANCE.md). If the file exists but cannot be parsed, every call reports that: the server does not fall back to other instances. |
| `SN_INSTANCE_<NAME>_URL`, `_AUTH`, `_USERNAME`, `_PASSWORD`, `_CLIENT_ID`, `_CLIENT_SECRET` | | One group per instance. `_AUTH` is `basic` (default) or `oauth`. Optional per-instance tiers: `_WRITE_ENABLED`, `_SCRIPTING_ENABLED`, `_CMDB_WRITE_ENABLED`, `_ATF_ENABLED`, `_NOW_ASSIST_ENABLED`. |
| `SN_DEFAULT_INSTANCE` | | The instance to start on when several are configured (env groups or the config file). |
| `NOWAIKIT_SN_MCP_TOKEN` | | Override the JWT bearer token the Action Fabric tools (`sn_mcp_*`, `sn_a2a_*`) send to ServiceNow's MCP and A2A endpoints. Normally not needed: `nowaikit auth login` with a JWT OAuth app covers it. |
| `MT_INSTANCE_ALLOW` | `.service-now.com` | Comma-separated host suffixes the server may connect to. Add yours for custom domains. |
| `NOWAIKIT_ALLOW_INSECURE_HTTP` | `false` | Instance URLs must be `https://`. `true` allows `http://` (a local mock server). Credentials then travel in clear text. |

For per-user OAuth login from the CLI, use `nowaikit auth login`, see
[OAuth setup](SERVICENOW_OAUTH_SETUP.md).

## Capability tiers (opt-in, off by default)

NowAIKit is read-only until you enable these. Each is a ceiling, see
[Delegated auth](DELEGATED_AUTH.md) for how they combine with per-request flags.

Tiers are checked for the instance a call targets. An instance that stores its own flags
(`writeEnabled` and the others, saved by `nowaikit setup`) follows them, and the variable here is
then a ceiling: `false` turns the tier off everywhere, `true` does not turn it on for an instance
that stores `false`. An instance with no stored flags follows the variable. See
[Multi-instance](MULTI_INSTANCE.md#permissions-per-instance).

| Variable | Default | Description |
|----------|---------|-------------|
| `WRITE_ENABLED` | `false` | Allow create/update/delete of ordinary records. |
| `CMDB_WRITE_ENABLED` | `false` | Allow writes to `cmdb_*` tables, through any tool: CI and relationship tools, CMDB imports, the generic record tools and batches. Needs `WRITE_ENABLED` too. |
| `SCRIPTING_ENABLED` | `false` | Allow server-side script execution (`execute_script`, `execute_background_script`, `run_fix_script`) and writes to records that hold code or access rules, through any tool: business rules, script includes, client scripts, UI policies and actions, scheduled script jobs, ACLs, portal widgets, changesets, and any script field on another table. Needs `WRITE_ENABLED` too. Reading scripts never needs it. |
| `ATF_ENABLED` | `false` | Allow ATF test execution. |
| `NOW_ASSIST_ENABLED` | `false` | Allow Now Assist (Otto) generative AI tools. |
| `FLUENT_ENABLED` | `false` | Allow the local ServiceNow SDK (`now-sdk`) commands behind the `fluent_*` tools. |

## Write guardrails and audit

| Variable | Default | Description |
|----------|---------|-------------|
| `NOWAIKIT_TABLE_DENYLIST` | | Comma-separated tables that may never be written, e.g. `sys_user,sys_properties`. Applies to every tool, to batch sub-requests and to imports. |
| `NOWAIKIT_FIELD_DENYLIST` | | Comma-separated fields that may never be written, as `table.field` or a bare `field`. Credential fields are always blocked. |
| `NOWAIKIT_WRITE_SCOPE_PREFIX` | | If set, only tables starting with one of these prefixes may be written, e.g. `x_acme_`. |
| `NOWAIKIT_AUDIT_LOG` | `~/.config/nowaikit/audit.jsonl` | Where the append-only audit log goes. One entry per call to a write tool, with the instance it hit. Created with mode `0600`. |
| `NOWAIKIT_AUDIT_MAX_MB` | `10` | Size at which the audit log rotates to `audit.jsonl.1`. |
| `NOWAIKIT_AUDIT_KEEP` | `5` | How many rotated audit files to keep. |
| `NOWAIKIT_AUDIT_DISABLED` | `false` | `true` turns the audit log off. |
| `NOWAIKIT_SKIP_MANDATORY_CHECK` | `false` | `true` skips the pre-write check for fields that data policies make mandatory. |
| `NOWAIKIT_CONFIRM_WRITES` | `off` | Opt-in confirmation before writes. `production`: every write tool aimed at an instance whose environment is `production` needs a yes first. `always`: every write tool on every instance does. Off by default, so nothing changes until you set it. |
| `NOWAIKIT_PROTECTED_TABLES` | (see description) | Comma-separated tables whose writes always need a confirmation, on any instance. When `NOWAIKIT_CONFIRM_WRITES` is on and this is unset, a built-in list applies (role and group membership, ACLs, system properties, OAuth and credential tables). `none` turns the list off. |
| `NOWAIKIT_UPDATE_SET_GUARD` | `off` | `on`: a configuration write is refused while the current update set is a Default set or closed. Process data such as incidents is not affected. See [How the update set guard works](#how-the-update-set-guard-works). |

## Tool loading

| Variable | Default | Description |
|----------|---------|-------------|
| `NOWAIKIT_MCP_SKILLS` | `true` | Serve the bundled skills through the MCP Skills extension (`skills/list`, `skills/get`, `skill://` resources) on protocol 2026-07-28. Clients that do not support skills ignore it. `false` turns it off. |
| `NOWAIKIT_MCP_EVENTS` | `true` | Offer the MCP Events extension (`events/list`, `events/poll`) on protocol 2026-07-28: clients can watch for incident and change updates and new approvals. ServiceNow is only read when a client polls. `false` turns it off. |
| `NOWAIKIT_EVENTS_POLL_MS` | `30000` | Poll interval the server suggests to event clients (at least 5000). |
| `NOWAIKIT_EVENTS_MAX_REPLAY_HOURS` | `168` | How far back a saved event cursor may replay. Older cursors restart from this limit and report `truncated: true`. |
| `NOWAIKIT_SKILLS_DIR` | (bundled `skills/`) | Serve the skill folders in this directory instead of the bundled ones. Each folder needs a `SKILL.md` whose `name` matches the folder. |
| `MCP_TOOL_DISCOVERY` | (unset) | `lean` advertises a small core plus `search_tools` and reaches the full catalog on demand. `core` advertises only the core CRUD tools. Unset advertises the whole package. Use `lean` for clients that cap tool count (Claude cloud tasks cap at 500). See [Tool packages](TOOL_PACKAGES.md). |
| `MCP_TOOL_PACKAGE` | `full` | Load a role-specific subset. See [Tool packages](TOOL_PACKAGES.md). |
| `NOWAIKIT_CSP_STORES` | (unset) | Craft Sharing Protocol stores to read (`csp+file:///path` or `csp+https://github.com/<owner>/<repo>`). CSP tools stay off until this or `NOWAIKIT_CSP_DRAFTS` is set. See [CSP](CSP.md). |
| `NOWAIKIT_CSP_DRAFTS` | `~/.nowaikit/csp/drafts` | Where `propose_craft` writes craft drafts. |

| `NOWAIKIT_MCP_APPS` | (auto) | Interactive forms and the records workspace (`open_catalog_form`, `open_record_form`, `open_approvals`, `open_workspace`) in clients that render MCP Apps. `false` turns them off, `true` forces them on. |

`nowaikit setup` writes `MCP_TOOL_DISCOVERY=lean` for the full package by default, so a fresh install
stays under client caps while keeping every tool reachable.

## HTTP mode

Used by `nowaikit serve` or `TRANSPORT=http` / `sse`. Streamable HTTP MCP is at `/mcp`, SSE at `/sse`,
the REST API at `/api`, health at `/health` (and `/api/health`).

| Variable | Default | Description |
|----------|---------|-------------|
| `TRANSPORT` | `stdio` | `stdio`, `sse` or `http`. |
| `PORT` | `3000` | Listening port (`HTTP_PORT` also works). |
| `HOST` | `0.0.0.0` (`127.0.0.1` with `nowaikit serve`) | Interface to bind. |
| `NOWAIKIT_API_KEY` | | Bearer key(s) the HTTP endpoints require, comma-separated for several. Unset means no auth, so set it on anything reachable from a network. |
| `CORS_ORIGIN` | (unset) | Web origins, comma-separated, whose pages may call the HTTP server. Without it, only pages on this machine or on the server's own address may. |
| `NOWAIKIT_ALLOWED_HOSTS` | (unset) | Domain names the HTTP server answers to when no `NOWAIKIT_API_KEY` is set. Localhost, IP addresses and private network names always work. |
| `NOWAIKIT_WEB_TOKEN` | (random) | Access token for `nowaikit web --host <address>`. The link printed at startup includes it. |
| `NOWAIKIT_RATE_MAX` / `NOWAIKIT_RATE_WINDOW_MS` | `120` / `60000` | Request rate limit per client IP (max requests per window). `0` turns it off. |
| `NOWAIKIT_LOCAL_FILES` | on for stdio, off for HTTP | Lets `upload_attachment` read a local `file_path`. `true` forces it on, `false` off. |
| `NOWAIKIT_UPLOAD_DIRS` | | Restrict `file_path` uploads to these folders (path-delimiter separated). |
| `NOWAIKIT_UPLOAD_MAX_MB` | `50` | Size cap for `file_path` uploads and `source_url` downloads. |
| `NOWAIKIT_SOURCE_URL_TIMEOUT_MS` | `60000` | Deadline for a `source_url` download, redirects included. |
| `NOWAIKIT_UPLOAD_ALLOW_PRIVATE` | `false` | `source_url` must be `https://` and resolve to a public address. `true` allows plain http and private, loopback and link-local addresses, for a server that is meant to fetch from an internal file server. |

## Reliability

| Variable | Default | Description |
|----------|---------|-------------|
| `MAX_RETRIES` | `3` | Retries for failed reads. `0` means no retries (honored literally). Non-idempotent writes are never auto-retried when the response was lost, so a create can't be silently duplicated. |
| `RETRY_DELAY_MS` | `1000` | Base backoff between retries (exponential). |
| `REQUEST_TIMEOUT_MS` | `30000` | Per-request timeout for reads, the OAuth token request and attachment metadata. Covers the response body too. |
| `WRITE_TIMEOUT_MS` | `120000` | Timeout for writes and attachment transfers, which can run business rules and flows. |
| `NOWAIKIT_MAX_RETRY_AFTER_MS` | `60000` | A 429 or 503 with `Retry-After` is retried after that pause. If the instance asks for longer than this, the call fails with `RATE_LIMITED` instead. |
| `NOWAIKIT_MAX_OUTPUT_CHARS` | `100000` | Largest tool result, in characters. A longer result is trimmed row by row and says how many rows were left out and how to page (`fields`, `limit`, `offset`). `0` turns the cap off. |

## Proxy and custom certificates

NowAIKit honours the standard proxy variables for every outbound request (the instance, the OAuth
token endpoint, attachments, the docs tools and the CLI). Without them, a network that forces all
traffic through a proxy shows up as a bare `fetch failed`.

| Variable | Default | Description |
|----------|---------|-------------|
| `HTTPS_PROXY` (or `https_proxy`) | | Proxy for `https://` requests, e.g. `http://proxy.corp.example:8080`. This is the one that matters for a ServiceNow instance. Credentials in the URL are supported and are never logged. |
| `HTTP_PROXY` (or `http_proxy`) | | Proxy for `http://` requests. |
| `NO_PROXY` (or `no_proxy`) | | Comma-separated hosts or domain suffixes that bypass the proxy, e.g. `localhost,127.0.0.1,.corp.example`. |
| `NODE_EXTRA_CA_CERTS` | | Path to a PEM file with extra certificate authorities. Set it when a TLS-inspecting proxy or an internal CA signs the certificates you see. This is a Node.js setting and is read once at startup, so it must be in the environment of the process (your MCP client's `env` block), not in `.env`. |
| `NODE_USE_ENV_PROXY` | | `1` hands proxying to Node itself (Node 22.21+ and 24.5+). NowAIKit then leaves it alone. |

Set them where the server process gets its environment. For an MCP client that is the `env` block
of its config:

```json
{
  "mcpServers": {
    "nowaikit": {
      "command": "npx",
      "args": ["-y", "nowaikit"],
      "env": {
        "HTTPS_PROXY": "http://proxy.corp.example:8080",
        "NO_PROXY": "localhost,127.0.0.1",
        "NODE_EXTRA_CA_CERTS": "/etc/ssl/certs/corp-ca.pem"
      }
    }
  }
}
```

`nowaikit doctor` prints the proxy in use, whether it was applied, and whether the CA file exists.
TLS verification is never switched off: there is no setting for that.

## Long-running operations

Some tools can take minutes: ATF suite runs, discovery scans, CMDB reconcile, transform maps, bulk
create and import, scheduled and PA job triggers, flows, playbooks, ML training and the ServiceNow SDK
(`fluent_build`, `fluent_cicd` and the rest). These tools run as background jobs so a slow call never
holds the chat open until the client gives up.

- Pass `async: true` to any of them to get a `job_id` back at once.
- Without it, the call runs as before. If it is still running after 20 seconds, it carries on as a job
  and the call returns `{ job_id, status: "running", poll_with: "get_job" }` instead of blocking.
  Calls that finish in time return exactly what they always did.
- `get_job` returns the status (`running`, `completed`, `failed`, `cancelled`), progress, elapsed time
  and, once finished, the tool result. `wait_seconds` (up to 25) waits for the end before answering.
  `list_jobs` lists your jobs and `cancel_job` stops one.
- Where ServiceNow runs the work in the background, the job follows ServiceNow's own status until it
  is done: ATF suites through the CI/CD progress API, discovery through `discovery_status`, flows through
  their flow context, and scheduled or PA jobs through the scheduler trigger. `get_job` then shows the
  final outcome, for example passed and failed test counts.
- `cancel_job` stops waiting at once. For ATF runs it also calls the CI/CD cancel API, and for flows
  `sn_fd.FlowAPI.cancel` (needs `SCRIPTING_ENABLED`). Other work already running in ServiceNow may still
  finish there, and nothing ServiceNow already did is rolled back.
- Jobs belong to whoever started them. Behind a gateway that is the delegated user (or token) and
  instance, and nobody else can see or cancel them. Without delegation every caller uses the server's
  own credentials, so they share one scope.
- Jobs live in the server's memory. Finished jobs are kept for an hour, and a restart forgets them (the
  ServiceNow side keeps running).

Clients that support MCP tasks get the same jobs as tasks, with no `async` flag needed:

- The 2026-07-28 tasks extension (`io.modelcontextprotocol/tasks`), used by Claude Code. When a request
  declares the extension, a long-running tool returns a task and the client polls `tasks/get`, which
  carries the progress as the status message and the result once done. `tasks/cancel` cancels.
- The 2025-11-25 tasks, used by VS Code. Long-running tools declare `execution.taskSupport: "optional"`,
  and `tasks/get`, `tasks/result`, `tasks/list` and `tasks/cancel` are served.

Progress notifications for clients that send a `progressToken` work as before.

| Variable | Default | Description |
|----------|---------|-------------|
| `NOWAIKIT_AUTO_ASYNC_MS` | `20000` | How long a long-running call may block before it continues as a job. `0` turns this off (calls block until done, as in 4.x). |
| `NOWAIKIT_JOB_TTL_MS` | `3600000` | How long a finished job is kept for `get_job`. |
| `NOWAIKIT_JOB_MAX_RUN_MS` | `7200000` | A job still running after this is stopped and marked failed. |
| `NOWAIKIT_JOB_POLL_MS` | `5000` | How often jobs poll ServiceNow for status, and the poll interval suggested to clients. |
| `NOWAIKIT_JOBS_MAX` | `200` | Jobs held in memory. The oldest finished jobs are dropped first. |
| `NOWAIKIT_JOBS_PER_USER` | `20` | Running jobs allowed per user at once. |

## Delegated auth (gateways, multi-tenant, backend-managed OAuth)

| Variable | Default | Description |
|----------|---------|-------------|
| `DELEGATED_AUTH` | (unset) | `true` enables delegated mode; `strict` requires a valid delegated token on every call and never falls back to base credentials. |
| `NOWAIKIT_REQUIRE_DELEGATION` | `false` | `true` enforces strict on top of `DELEGATED_AUTH=true`. |
| `NOWAIKIT_DELEGATED_SECRET` | | Shared secret that proves a request came from your trusted gateway. Set this in any real delegated deployment. |

Full contract (headers, error codes, capability model): [Delegated auth](DELEGATED_AUTH.md).

## CLI and misc

| Variable | Default | Description |
|----------|---------|-------------|
| `NOWAIKIT_OAUTH_PORT` | `8765` | Loopback port for the browser OAuth flow (`nowaikit auth login`). If 8765 is busy the CLI falls back to 8766, then 8767 (apps created by `nowaikit setup` register all three). Set this only to force a specific port, and register the matching redirect URL. |
| `NOWAIKIT_CLAUDE_BIN` / `NOWAIKIT_CODEX_BIN` | `claude` / `codex` | Path to the CLI binary when using the `claude-cli` / `codex-cli` provider or the web dashboard's Claude Code subscription option. |
| `NOWAIKIT_NO_UPDATE_CHECK` | `0` | `1` disables the startup update check. |
| `NOWAIKIT_MCP` | | `1` forces MCP server mode when `nowaikit` is launched (normally detected from piped stdio). |
| `NOWAIKIT_SYNC_DIR` | | Folder where `pull_artifact` writes one file per field (Local Sync). Unset returns content inline only. |
| `NOWAIKIT_STANDARDS_FILE` | | Path of your team's standards file, see [Team standards](TEAM_STANDARDS.md). Unset looks in the working folder, then `~/.config/nowaikit`. |
| `AGILE_TABLE_PREFIX` | `rm_` | Table prefix for the agile tools. |
| `LLM_PROVIDER` | `anthropic` | Default provider for `nowaikit run` / `report` (`anthropic`, `openai`, `gemini`, `ollama`, `lmstudio`, `claude-cli`, `codex-cli`). API keys come from `<PROVIDER>_API_KEY`, e.g. `ANTHROPIC_API_KEY`. |
| `NOWAIKIT_APEX_ENABLED` | `true` | `false` hides the AI skills (MCP prompts). |
| `SCRIPT_EXEC_ENDPOINT` | | Custom script execution endpoint, see [Script execution helper](SCRIPT-EXEC-HELPER.md). |
| `NOWAIKIT_REPORT_COMPANY`, `NOWAIKIT_REPORT_ACCENT`, `NOWAIKIT_REPORT_LOGO`, `NOWAIKIT_REPORT_FOOTER` | | White-label branding for PDF, PowerPoint and Word reports. |

The setup wizard may also write `SN_INSTANCE_GROUP`, `SN_INSTANCE_ENVIRONMENT` and `SERVICENOW_AUTH_MODE`.
They are labels for the wizard and dashboard only and don't change how the server behaves.

## How confirmations work

With `NOWAIKIT_CONFIRM_WRITES` or `NOWAIKIT_PROTECTED_TABLES` set, a write that needs a confirmation
is handled in one of two ways:

- Clients that support elicitation (a yes/no prompt) ask the user first. A yes runs the call.
- Other clients get the call back unrun, with code `CONFIRMATION_REQUIRED`, a short plan of what it
  would change, and a one-time `confirm_token`. The agent shows the plan to the user, and if they
  agree it repeats the same call with the same arguments plus `confirm_token`. The token only works
  for that exact call on that instance, once, within 10 minutes.

Dry runs (`dry_run: true`) never need a confirmation. Every refusal is written to the audit log.
The instance environment comes from `nowaikit setup` (or `environment` in `instances.json`).

## How the update set guard works

With `NOWAIKIT_UPDATE_SET_GUARD=on`, NowAIKit checks your current update set before it writes to a table
that ServiceNow captures in update sets. It asks the instance which tables those are.

- In a named update set that is in progress, the write goes ahead.
- In a Default set or a closed one, the call comes back unrun with code `UPDATE_SET_REQUIRED`. Use
  `ensure_active_update_set`, `switch_update_set` or `create_update_set`, then repeat the call. A default
  set with another name counts as Default too, until you choose it with `switch_update_set`.
- `skip_update_set: true` on a call skips the check for that call.
- NowAIKit remembers the set you chose, per instance and user, until it restarts or for a day. If your
  current set changes in the meantime, it switches back before the write and says so in the reply.

ServiceNow keeps one current set per application. For a scoped application, pass `scope` to
`create_update_set`.

The guard covers record writes: single, bulk, batch and through the dedicated tools. It does not cover
scripts, SDK installs or transform maps, because ServiceNow makes those changes itself.

## ServiceNow SDK settings

The `fluent_*` tools run `now-sdk` with these settings:

| Variable | Default | Description |
|----------|---------|-------------|
| `SN_SDK_KEY_SOURCE` / `SN_SDK_ENCRYPTION_KEY` | (unset) | SDK 4.15 and later: `SN_SDK_KEY_SOURCE=env` plus a base64-encoded 32-byte `SN_SDK_ENCRYPTION_KEY` lets containers and headless hosts without an OS keyring read saved SDK credentials. `fluent_version` reports which source is in use. |
| `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY` | (unset) | When set, NowAIKit also sets `NODE_USE_ENV_PROXY=1` for the SDK (4.15 and later only uses the proxy with it), unless you set that yourself. |
| `SN_SDK_NO_UPDATE_CHECK` | `1` | NowAIKit turns off the SDK's daily update notice so it does not end up in tool output. Set it to `0` to keep it. |

`fluent_init`, `fluent_transform` and `fluent_download` accept `connect_timeout` (seconds), and
`fluent_init` accepts `timeout` for large conversions. Both need SDK 4.15 or later. On an older SDK
they are left out and the result says so.

