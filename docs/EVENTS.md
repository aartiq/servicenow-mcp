# Events

NowAIKit supports the MCP Events extension (`io.modelcontextprotocol/events`) on protocol
2026-07-28. A client that supports it can watch ServiceNow and wake an agent when something happens,
without the user asking.

## Event types

| Event | Fires when | Filters (`arguments`) |
|-------|------------|-----------------------|
| `incident.changed` | An incident is created or updated | `priority` (for example `["1","2"]`), `assignment_group` (sys_id), `assigned_to_me`, `new_only`, `active_only` (default true), `instance` |
| `change_request.changed` | A change request is created or updated | `type` (`normal`, `standard`, `emergency`), `assignment_group`, `assigned_to_me`, `new_only`, `active_only`, `instance` |
| `approval.requested` | An approval enters the requested state | `mine_only` (default true), `instance` |

Each event carries the record's number, a short summary, its state and a link to open it. The agent
should read the record with a tool before it acts, because an event is a notice, not the full record.

## How delivery works

Only poll delivery is offered. The client calls `events/poll` with the event name, its arguments and
the cursor it got last time:

- The first poll (cursor `null`) returns no events and a cursor for "now". Nothing older is replayed.
- Later polls return what changed since the cursor, oldest first, with a new cursor. `hasMore: true`
  means poll again straight away. Otherwise wait `nextPollMs` (30 seconds by default).
- The cursor holds the position (the last update time and record seen), so the server keeps no
  state per client and a restart loses nothing. A cursor older than 7 days restarts from that
  limit and the reply says `truncated: true`, meaning some changes were skipped.

`events/stream` (push) and `events/subscribe` (webhook) answer `Unsupported`.

## Security

Every poll is one read of the ServiceNow Table API as the caller, with the per-user token when the
hosted gateway passes one. ACLs decide what an event can show, and the same strict delegated-auth rules
as tool calls apply. Polling never writes anything.

## Settings

`NOWAIKIT_MCP_EVENTS=false` turns the extension off. `NOWAIKIT_EVENTS_POLL_MS` and
`NOWAIKIT_EVENTS_MAX_REPLAY_HOURS` tune the interval and the replay limit. See
[Configuration](CONFIGURATION.md).
