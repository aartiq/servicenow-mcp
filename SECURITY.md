# Security policy

This page describes what NowAIKit does to protect a ServiceNow instance, and what it does not do.
It is written from the code. Where a control has a gap, the gap is listed under
[Known limitations](#known-limitations) rather than left out.

## Reporting a vulnerability

Report vulnerabilities privately by email to **hello@nowaikit.com** (the address in
[security.txt](https://nowaikit.com/.well-known/security.txt)), with "Security" in the subject line.
Include the version, how to reproduce the problem and what it lets an attacker do. Please don't
report vulnerabilities through GitHub issues, discussions or pull requests, since those are public.

Scope, response times (we acknowledge within 3 working days and assess within 10) and safe harbour
for good-faith research are on [nowaikit.com/security](https://nowaikit.com/security).

Security fixes are made on the current major version. Please check that the problem still exists
on the latest release before you report it.

## What leaves your machine

NowAIKit has no telemetry and no analytics. The server starts offline and makes no network request
until a tool runs. These are all the places it connects to:

| Destination | When | How to stop it |
|-------------|------|----------------|
| Your ServiceNow instance | Every tool call | Only the instances you configure. |
| `www.servicenow.com/docs` | `search_servicenow_docs` and `fetch_servicenow_doc` | Do not call those two tools. |
| `registry.npmjs.org` | The CLI update check and `nowaikit doctor` | `NOWAIKIT_NO_UPDATE_CHECK=1`. Never runs in MCP server mode. |
| Your LLM provider | `nowaikit run`, `nowaikit report` and the chat in the web dashboard (`nowaikit web`) | Do not use those. The MCP server itself never calls an LLM provider. |
| The npm registry, through `npx @servicenow/sdk` | The `fluent_*` tools run the ServiceNow SDK with `npx`, which may download it when it is not installed locally | Install the SDK yourself (`npm i -g @servicenow/sdk`), or do not use those tools. |
| A URL you pass as `source_url` | `upload_attachment` with `source_url` | See [Outbound fetches](#outbound-fetches). |

Outbound requests honour `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY`. TLS verification is never
disabled, and there is no setting to disable it. Use `NODE_EXTRA_CA_CERTS` for a private CA.

## Credentials

- Instance URLs must be `https://`. An `http://` URL is refused unless
  `NOWAIKIT_ALLOW_INSECURE_HTTP=true` is set, because credentials go out with every request.
- `nowaikit setup` stores instances in `~/.config/nowaikit/instances.json`, **in clear text**. That
  file holds instance passwords and OAuth client secrets. It is written with mode `0600` inside a
  `0700` directory, and an older world-readable copy is tightened the next time it is saved.
- OAuth tokens from `nowaikit auth login` are stored in `~/.config/nowaikit/tokens.json`, mode `0600`.
- The MCP client configs and `.env` files that setup generates contain the same credentials. They are
  written with mode `0600`.
- There is no OS keychain integration. Anyone who can read your user account's files can read these
  credentials. Use OAuth with a dedicated integration user so that a leaked secret can be revoked
  without touching a person's account.
- On Windows, file modes do not apply. The files are protected by the ACL of your user profile only.
- Credentials and tokens are never written to the log. Proxy URLs are logged without their user and
  password.
- `claude mcp add` is run with an argument array, never a shell string. While that command runs, its
  arguments (which include the password) are visible in the process list to other processes of the
  same user.

## Permission tiers

NowAIKit is read-only until you turn a tier on. Every tool call goes through one gate
(`src/tools/gate.ts`), whatever the entry point: MCP `tools/call`, `run_tool`, the REST and A2A
routes, background jobs and embedded use.

| Tier | Flag | What it allows |
|------|------|----------------|
| Read | none | Queries and lookups. |
| Write | `WRITE_ENABLED=true` | Creating, updating and deleting ordinary records. |
| CMDB | `WRITE_ENABLED=true` and `CMDB_WRITE_ENABLED=true` | Writing configuration items and relationships (`cmdb_*` tables, the CMDB Instance API, Identification and Reconciliation). |
| Scripting | `WRITE_ENABLED=true` and `SCRIPTING_ENABLED=true` | Running server-side code, and writing records that hold code or access rules. |
| Now Assist | `NOW_ASSIST_ENABLED=true` | Now Assist, AI Agent Studio and AI Search tools. |
| ATF | `ATF_ENABLED=true` | Running test suites. |
| Fluent | `FLUENT_ENABLED=true` | The local ServiceNow SDK CLI behind the `fluent_*` tools. |

The gate enforces the tier in two places:

1. **Per tool, before the tool runs.** Each tool's tier comes from one table (`src/tools/tiers.ts`).
2. **Per request, before it is sent.** The HTTP client checks every write a tool call makes. The
   check is by table, so the generic record tools, `batch_request`, `import_cmdb_data` and
   `push_artifact` cannot reach a table that a dedicated tool would have refused:
   - Tables that hold code or access rules (business rules, script includes, client scripts, UI
     actions and policies, scheduled script jobs, fix scripts, ACLs, portal widgets, scripted REST
     operations and others listed in `src/utils/table-tiers.ts`) need the scripting tier. So does
     any write that sets a script field on another table.
   - `cmdb_*` tables need the CMDB tier.
   - Each sub-request of a batch is checked on its own. A batch may not contain another batch, and a
     batch write to anything other than the record, import, attachment, CMDB and catalog APIs (a
     scripted REST API, the CI/CD API, GraphQL) needs the scripting tier.

An error from the gate names the exact flag to set.

### Flags are per instance

When several instances are configured, each call is checked against the flags of the instance it
targets: the `instance` argument, or the instance `switch_instance` selected. Flags are never taken
from whichever instance the server started on.

- An instance that stores its own flags (`writeEnabled`, `scriptingEnabled`, `cmdbWriteEnabled`,
  `atfEnabled`, `nowAssistEnabled` in the setup store, or the `snake_case` forms in an
  `SN_INSTANCES_CONFIG` file) is governed by them. A read-only instance stays read-only.
- The environment variable is then a ceiling. `WRITE_ENABLED=false` turns writes off for every
  instance. `WRITE_ENABLED=true` does not turn them on for an instance that stores `false`.
- An instance with no stored flags follows the environment variable. So does the instance that
  `SERVICENOW_INSTANCE_URL` itself points at.
- `switch_instance` and `get_current_instance` return the permissions of the current instance.

If `SN_INSTANCES_CONFIG` names a file that cannot be parsed, the server reports that on every call.
It does not fall back to another set of instances.

## Write guardrails

These narrow what a write-enabled connection may touch. They apply to every write path, including
domain tools, batches and imports, because they are enforced in the HTTP client.

| Setting | Effect |
|---------|--------|
| `NOWAIKIT_TABLE_DENYLIST` | Tables that may never be written or deleted from. |
| `NOWAIKIT_FIELD_DENYLIST` | Fields that may never be written (`table.field` or a bare `field`). |
| `NOWAIKIT_WRITE_SCOPE_PREFIX` | If set, only tables with one of these prefixes may be written. |

Password fields (`user_password`, `password`) can never be written, whatever the configuration.

There is no table allowlist for reads. Reads are limited by the roles and ACLs of the ServiceNow
account NowAIKit connects with, so give that account only the roles it needs.

## Confirmation of destructive tools

Tools annotated as destructive ask for confirmation before they run, when the MCP client supports
elicitation. That covers deletes, retirements, closing and rejecting records, removing members,
role grants and revocations, deactivating users, script execution, bulk property changes, and any
batch that contains a write. The check looks at the tool that will really
run, so a destructive tool reached through `run_tool` is confirmed too, and the prompt names the
instance the call will hit. A dry run (`dry_run: true`) never asks.

## Audit log

Every call to a write tool, and any other call that sent a write, appends one JSON line to
`~/.config/nowaikit/audit.jsonl` (`NOWAIKIT_AUDIT_LOG` to move it, `NOWAIKIT_AUDIT_DISABLED=true` to
turn it off). Refused and failed calls are logged as well.

| Field | Meaning |
|-------|---------|
| `ts` | Time of the entry, ISO 8601. |
| `instance`, `instance_host` | The instance the call actually targeted. |
| `tool`, `via` | The tool that ran, and the wrapper it was called through (`run_tool`), if any. |
| `action` | `create`, `update`, `delete` or `execute`. |
| `table`, `sys_id` | The first record written, where known. |
| `writes` | Every write sent during the call: method, table or path, record id, HTTP status. |
| `result` | `ok`, `error`, or `refused` (stopped by a tier or a guardrail). |
| `error_code`, `error` | Why it failed. |
| `user` | The delegated user, when the call ran under a gateway identity. |
| `field_names`, `payload_hash` | Field or argument names, and a hash of the values. Values are never stored. |
| `dry_run`, `duration_ms` | Whether it was a dry run, and how long it took. |

The file is created with mode `0600`. It rotates when it passes `NOWAIKIT_AUDIT_MAX_MB` (default 10),
keeping `NOWAIKIT_AUDIT_KEEP` older files (default 5). Reads are not logged.

## Input validation

- Table names, sys_ids and field names from tool arguments are validated before they go into a URL
  path or a query.
- Values placed into an encoded query are checked: a value may not contain `^` (the condition
  separator), a line break or a leading `javascript:` expression. A value therefore cannot add
  conditions to the query it is part of.
- Whole queries passed through a `query` argument may use `javascript:` only for the read-only
  GlideSystem date and current-user functions.
- Tools that generate a server-side script from arguments JSON-encode the values they put in it, or
  check them as sys_ids first.

## Outbound fetches

`upload_attachment` can fetch a file from `source_url` on the server side. That fetch:

- accepts `https://` only;
- resolves the host and refuses loopback, private, link-local (including cloud metadata addresses),
  carrier NAT and multicast addresses, also when they are written as IPv4-mapped IPv6;
- follows redirects one hop at a time and repeats the check on each hop, without forwarding the
  caller's credentials to another origin;
- has one deadline for the whole download (`NOWAIKIT_SOURCE_URL_TIMEOUT_MS`, default 60 s) and a
  byte cap (`NOWAIKIT_UPLOAD_MAX_MB`, default 50).

`NOWAIKIT_UPLOAD_ALLOW_PRIVATE=true` lifts the address and https rules for servers that are meant
to fetch from an internal file server.

Reading a local file (`file_path`) is off unless the server runs over stdio on your own machine, or
`NOWAIKIT_LOCAL_FILES=true`. A block list always applies (SSH and cloud keys, `.env` files,
credential stores, NowAIKit's own stores, system directories), with symlinks resolved first.
`NOWAIKIT_UPLOAD_DIRS` restricts uploads to the folders you name.

## Reliability controls

- A write is never replayed after a timeout or a 500, because the instance may already have
  committed it. It is replayed only after a 429 or 503.
- `Retry-After` is honoured on 429 and 503. If the instance asks for a longer pause than
  `NOWAIKIT_MAX_RETRY_AFTER_MS` (default 60 s), the call fails with `RATE_LIMITED` instead of hitting
  the instance again.
- Every request has a deadline that also covers reading the response body, including the OAuth
  token and attachment calls.
- Tool results are capped at `NOWAIKIT_MAX_OUTPUT_CHARS` (default 100,000). A longer result is
  trimmed and says how much was left out.

## Production recommendations

1. Connect with a dedicated integration user that has only the roles it needs. NowAIKit cannot do
   more than that account can.
2. Use OAuth rather than Basic auth.
3. Leave `SCRIPTING_ENABLED` off in production. With it on, a connection can run arbitrary
   server-side code as the integration user.
4. Leave `WRITE_ENABLED` off for integrations that only read. For production instances stored next
   to development ones, set `writeEnabled: false` on the production instance itself.
5. Set `NOWAIKIT_TABLE_DENYLIST` (for example `sys_user,sys_properties,sys_user_has_role`) or
   `NOWAIKIT_WRITE_SCOPE_PREFIX` when an agent should be confined to part of the instance.
6. Keep the audit log, and ship it somewhere the integration user cannot write.
7. Do not expose HTTP mode to a network without `NOWAIKIT_API_KEY`. See below.

## Known limitations

- **HTTP mode is open unless you configure it.** With `TRANSPORT=http` or `sse` and no
  `NOWAIKIT_API_KEY`, every request is accepted. The default bind address is `0.0.0.0`
  (`nowaikit serve` uses `127.0.0.1`) and the default CORS origin is `*`. The rate limiter only runs
  when an API key is set. Set `NOWAIKIT_API_KEY`, bind to loopback or put it behind a reverse proxy
  that authenticates, and set `CORS_ORIGIN`. The `/api/tool` and A2A routes go through the tool gate,
  but they do not ask for confirmation of destructive tools and do not apply `MCP_TOOL_PACKAGE`.
- **Delegated auth needs a shared secret.** `DELEGATED_AUTH=true` without
  `NOWAIKIT_DELEGATED_SECRET` trusts the delegation headers a client sends. Delegated flags can only
  narrow the environment ceiling, never widen it, but set the secret in any real deployment.
- **The current instance is shared.** `switch_instance` changes the current instance for the whole
  process, so in HTTP mode one session's switch affects the others. Pass `instance` on each call, or
  run one process per instance.
- **Record content is untrusted input.** Ticket descriptions, comments, attachments and documentation
  pages are returned to the model as they are. Text in a record can try to instruct the model (prompt
  injection). The tiers, guardrails and confirmation prompt limit what such an instruction can do.
  They do not stop the model from reading it. Do not give a write-enabled or script-enabled connection
  to an agent that processes text from outside your organisation without review.
- **Confirmation depends on the client.** A client that does not support elicitation gets no
  confirmation prompt. The permission tiers still apply.
- **The audit log is a local file.** It is not tamper-proof and it is not forwarded anywhere. Anyone
  who can write to it can change it.
- **Credentials are stored in clear text**, protected by file permissions only (see
  [Credentials](#credentials)).
- **`source_url` checks the address before the request, not the connection.** A host that resolves to
  a public address for the check and a private one a moment later (DNS rebinding) is not caught.
  Run the server where it cannot reach sensitive internal services, or do not use `source_url` there.
- **Script execution leaves traces on the instance.** Without a `SCRIPT_EXEC_ENDPOINT`, a script runs
  as a one-time scheduled job and returns its result through a temporary system property. Both are
  removed afterwards, but a job that times out can be left behind.
- **Local sync files are not keyed by instance.** `pull_artifact` writes to
  `NOWAIKIT_SYNC_DIR/<table>/<sys_id>`. A file pulled from one instance can be pushed to another that
  has a record with the same sys_id. Pass `expected_updated_on` to `push_artifact`, or use one sync
  folder per instance.
- **SDK commands talk to the instance themselves.** The `fluent_*` tools run the ServiceNow SDK
  CLI, which signs in with its own saved login and sends its own requests. The tier check applies to
  each tool, but the per-request write gate and the table and field guardrails do not see what the
  SDK sends. For example, `fluent_move` claims global records (business rules, script includes, ACLs)
  into a global app with `FLUENT_ENABLED` and `WRITE_ENABLED`, without the scripting tier. It asks
  for confirmation first. Leave `FLUENT_ENABLED` off where those guardrails matter.
- **Some tools cannot do what their name says.** `scan_vulnerabilities`, `ml_train_anomaly_detector`,
  `schedule_notification`, `rollback_deployment`, `create_solution_package`, `run_atf_test` and
  `run_security_playbook` return `status: "not_supported"` with what to use instead, because
  ServiceNow has no API for them. They change nothing.

## Dependency security

`npm audit` is run on each release. The `overrides` block in `package.json` pins patched versions of
some transitive dependencies (fast-uri, ip-address, body-parser, qs, hono, @hono/node-server,
image-size, minimatch) for this repository: its lockfile, its tests and images built from it. npm
does not apply a package's overrides to the projects that install it, so an installation from npm
resolves those packages from the dependency ranges instead. Run `npm audit` in your own project.

One advisory has no fixed upstream version at this time:

- **image-size** (transitive, through `pptxgenjs`, used only by the optional PDF, PowerPoint and Word report
  export): a denial of service in the ICNS, JXL and HEIF parsers when decoding a malformed image.
  NowAIKit only generates reports and never parses untrusted image files through this library, so
  the vulnerable code is not reachable in normal use.

No dependency has an install script.
