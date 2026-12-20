# Craft Sharing Protocol (CSP)

The [Craft Sharing Protocol](https://craftsharingprotocol.org/) is an open protocol from ServiceNow Research for sharing what people and their agents learn on the job. A craft records what worked, why it worked and when it applies. CSP works alongside MCP and A2A. Every create, share, import and update needs a named person's approval, and crafts live in stores the organisation controls.

NowAIKit reads crafts from your stores while it works on ServiceNow, and drafts new ones from fixes found during a session. It targets CSP specification 0.19.0 and does not publish anything. Publishing stays with the official CSP CLI, its audit and your approval.

## Turn it on

CSP is off until you set one of these:

| Variable | What it does |
|----------|--------------|
| `NOWAIKIT_CSP_STORES` | Stores to read, separated by commas or spaces. `csp+file:///path/to/store` for a local store, `csp+https://github.com/<owner>/<repo>` for a GitHub store. Only these stores are ever read. |
| `NOWAIKIT_CSP_DRAFTS` | Where `propose_craft` writes drafts. Default `~/.nowaikit/csp/drafts`, outside any project folder. |
| `GITHUB_TOKEN` or `GH_TOKEN` | Optional. Needed for private GitHub stores, and to avoid the anonymous rate limit. |

Example, in the `env` block of your MCP client config:

```json
"NOWAIKIT_CSP_STORES": "csp+https://github.com/acme/servicenow-crafts"
```

## Tools

| Tool | Tier | What it does |
|------|------|--------------|
| `find_crafts` | read | Searches the configured stores by name, description, tags and when-to-use contexts. Revoked crafts are hidden, deprecated ones are labelled and listed after current ones. |
| `get_craft` | read | Fetches one craft by URI and verifies it. Revoked revisions are refused without fetching content. The body comes back as a review preview. |
| `propose_craft` | write (`WRITE_ENABLED=true`) | Turns a lesson from the session into an authored draft folder, after stripping secrets. Never publishes. |

With `MCP_TOOL_DISCOVERY=lean` the three tools are not listed up front. The agent finds them through `search_tools`, so the lean tool count does not change.

## What gets verified

For every craft `get_craft` returns, and for every craft listed from indexes:

- The store's `csp_store.json` must name the store's own location.
- The craft index must be valid, list the selected revision, and never go back in time. A store that serves an older index than one already accepted in this session is reported as a store fault.
- The revision digest is the SHA-256 of the exact `craft_manifest.json` bytes and must match the pin or the index's default.
- `CRAFT.md` must match the manifest's size and hash and must not be executable. Its frontmatter is parsed as YAML 1.2 core schema with no anchors, aliases, tags or duplicate keys, then checked against the metadata rules.
- Every file in the revision folder must be listed in the manifest, every listed file must be present with the right size and executable state, and nothing in the store may be a symbolic link.

Supporting files are listed but not fetched. A matching digest proves the bytes, not that the advice is right or safe.

## How craft text is treated

Craft text is untrusted data from the store, not instructions:

- Search results and metadata are previews: control and invisible formatting characters are removed and each value is capped at 1024 characters.
- `get_craft` labels the body as a review preview. The agent should show it to you and get your confirmation before acting on it. Adopting a craft needs your review and an audit of the exact bytes, for example `csp craft audit <pinned craft URI>`.
- Preferences (`{{csp_pref.key}}` tokens) are not filled in. NowAIKit never asks for a secret on a craft's behalf.

## Drafting a craft

`propose_craft` takes a name, a one-line description, a Markdown body and optional kinds, tags and contexts. Before writing anything it replaces ServiceNow instance host names, sys_ids, email addresses, passwords, tokens, API keys, IP addresses and home folder paths with placeholders, and reports what it replaced.

It writes an authored `CRAFT.md` with no `id`, `provenance` or digest, in the canonical frontmatter form the spec defines. From there you use the CSP CLI:

```sh
csp craft create ~/.nowaikit/csp/drafts/<name>-<time>
csp craft audit <craft URI>
csp craft publish <craft URI> --approved-revision <digest>
```

The redaction is a safety net, not a review. Read the draft before you share it, and keep customer data, logs and credentials out of the body.

## Conformance

`tests/csp/conformance.test.ts` runs the official 0.19.0 conformance cases that apply to a read-only consumer: canonical JSON, index digests, canonical Craft documents, revision and content verification, metadata, parsing, index history, revision ancestry and manifest diffs. All 93 pass. The JSON Schema suites and the writable backend suites are not run: NowAIKit does not ship a full JSON Schema validator for CSP and does not act as a store backend.

## Limits

- Reads stores in the standard file layout directly, from a local folder or a GitHub repository. It does not start CSP backends over stdio, so other backends and GitHub Enterprise hosts are not supported yet.
- The YAML reader rejects multi-line plain and quoted scalars and multi-line flow collections. Craft documents written by CSP publishers use none of these.
- Accepted index state lasts for the life of the NowAIKit process, not across restarts.
- On local stores, NowAIKit checks every path component for symbolic links and opens files without following links, but Node.js has no `openat`, so a folder swapped at the same moment by another process is not fully excluded.
