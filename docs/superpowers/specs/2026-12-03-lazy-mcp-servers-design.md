# Lazy MCP servers — design

Date: 2026-12-03 · Status: approach approved (A + in-process proxy); design reviewed, awaiting approval

## Why

Every SDK chat session starts every configured MCP server up front, whether the
chat ever uses it or not. chrome-devtools-mcp alone costs ~250 MB (npx + node +
server) per session; with several open chats that is over a gigabyte of servers
doing nothing. Claude Code has no native "start on demand". We proved the idea
outside the app with `~/.claude/bin/lazy-mcp.mjs` (a stdio proxy that answers
the handshake and tool list from a cache and spawns the real server on the first
real call). This brings that into SAI so every user gets it without editing
config.

## Goals

- Local (stdio) MCP servers start only when a chat first uses them, and stop
  again after 10 minutes without traffic.
- On by default for every stdio server (user servers from `~/.claude.json`,
  `mcpConfigPath` overrides, and plugin servers). Per-server opt-out
  ("Always running") in the MCP panel.
- Tool names are unchanged. Plugin servers keep
  `mcp__plugin_<plugin>_<server>__*`; user servers keep `mcp__<name>__*`.
- The model sees the full tool list from the first turn (from cache), so
  nothing about tool discovery changes for it.
- The MCP panel shows whether a lazy server is sleeping or running; the devlog
  records starts, stops and failures.
- No new processes: the proxy lives in SAI's main process.

## Non-goals

- Remote servers (http / sse) — they cost nothing locally; passed through as today.
- The CLI backend (explicit opt-out path, slated for deletion) and the Codex /
  ACP providers. Claude SDK chats only.
- Sharing one real server between chats. Browser and other state is per chat;
  each chat gets its own child, as today.
- Lazy-starting SAI's own in-process `sai` server (already free).
- Project-scoped servers (`.mcp.json`, `projects[cwd].mcpServers`). The SDK
  loads these natively via `settingSources`, so SAI never sees them; taking
  over project loading is a separate, bigger change. *(Builder call — the heavy
  servers in practice are user and plugin servers.)*

## Anti-goals (failure even if it "works")

- A tool call that silently fails or hangs because the server was asleep.
  The first call may be slower (server start), never broken.
- Orphaned server processes after a chat closes or SAI quits.
- Tool names or OAuth tokens changing for plugin servers.
- Secrets from server `env` written to disk (cache keys hash them; cache files
  never contain env).

## Approaches considered

1. **Ship `lazy-mcp.mjs` and rewrite each server's command to run through it**
   (Electron as Node). Proven, small. But adds a process per server per chat,
   and SAI can't see inside it: no panel state, separate log file.
2. **In-process proxy in SAI's main process (chosen).** Each lazy server is an
   SDK `type: 'sdk'` in-process MCP server whose handlers answer list requests
   from cache and forward everything else to a real child reached via an MCP SDK
   `Client` over `StdioClientTransport`. No extra processes, full visibility,
   children owned by SAI so cleanup on quit is reliable. Cost: more code than a
   line pipe; tool results pass through the main process (fine at these sizes).
3. (Policy, decided separately) Lazy **on by default** with per-server opt-out,
   rather than opt-in or memory-based suggestions — most users never find a
   toggle, and most servers are pure request/response.

## How it works

### Where it hooks in

`sdkBackend.ts` (~line 1225) builds `mcpServers` from `loadExternalMcpForSdk()`
plus `mcpConfigPath` overrides. After that merge, a new step
`lazifyMcpServers(servers, ctx)` replaces each eligible stdio entry with an
in-process config `{ type: 'sdk', name, instance }`. The key (server name) stays
the same, which is what keeps tool names stable.

Eligible: entry has `command` (stdio), is not in the opt-out list, is not
the `sai` server, and is not one the CLI special-cases for stdio (Claude in
Chrome, computer-use — wrapping them loses the CLI's per-tool overrides).
If managed policy (`allowedMcpServers` / `allowManagedMcpServersOnly`) is set,
a server is only wrapped if the policy allows it; otherwise it is passed
through unchanged so the CLI's own filter still applies — the CLI does not
filter `type: 'sdk'` servers, so wrapping must never become a policy bypass.

### Plugin servers

Plugin servers are normally loaded by the SDK itself via `plugins`. To wrap
them, `collectPluginSdkConfigs` takes over every enabled plugin that has at
least one eligible stdio server, using the existing partial-disable path:
plugin loaded with `skipMcpDiscovery: true` (skills/agents/hooks still load),
and *all* its enabled servers (stdio and http alike) returned as
`plugin:<pluginShort>:<server>` entries — the CLI's own naming, so tool names
and OAuth tokens are unchanged. Those stdio entries then get lazified like any
other.

SAI must now do what Claude Code does when it launches plugin servers itself:
expand `${CLAUDE_PLUGIN_ROOT}` in `command`, `args` and `env` values to the
plugin's install path, and set `CLAUDE_PLUGIN_ROOT` in the child env. (Today's
partial-disable path skips this — a latent bug this fixes too.)

A plugin whose servers are all opted out keeps today's behaviour (native SDK
loading, no takeover).

### The proxy (`electron/services/lazyMcp/`)

One `LazyMcpProxy` per (chat scope, server), owned by the scope, not by the
SDK session. A session respawn (model/effort/permission change, stale MCP
config) builds a fresh `McpServer` instance for the new query but keeps the
proxy's child, so chrome-devtools keeps its browser across a model switch
(today that respawn kills it). The proxy owns:

- an `McpServer` (from `@modelcontextprotocol/sdk`) used as the in-process
  instance; handlers registered on its low-level `.server` with raw JSON
  schemas (no zod conversion), advertising the capabilities from the cached
  `initialize` result;
- lazily, a `Client` + `StdioClientTransport` to the real server.

Request handling:

| Request | Asleep | Awake |
|---|---|---|
| `tools/list`, `prompts/list`, `resources/list`, `resources/templates/list` (first page) | answer from cache | forward, refresh cache |
| `tools/call`, `prompts/get`, `resources/read`, everything else | start child, wait for ready, forward | forward |
| `ping` | answer locally | answer locally |

Server-to-client requests from the child: `roots/list` is answered by the
proxy with the chat cwd; elicitation and sampling get a "not supported" error
(the CLI does not wire elicitation for `sdk` servers anyway). *(Builder call.)*

- Starting: spawn with the entry's `command/args/env` (merged over the
  session's spawn env), `cwd` = chat cwd. Concurrent calls during start await
  the same start promise. Start timeout 60 s → the call returns an MCP error
  ("<server> failed to start: …"), proxy goes back to asleep, next call retries.
- After start, compare the live lists with the cache; on change, update the
  cache and send `notifications/tools/list_changed` (and prompts/resources) to
  the session.
- Forward child notifications the session cares about (`*/list_changed`,
  `notifications/message`, progress for in-flight calls — progress tokens
  remapped between session and child). Forward client cancellations to the
  child.
- Idle: 10 minutes after the last request *completes* with nothing in flight,
  close the client (SIGTERM the child's process group, SIGKILL after 3 s).
- Child exits on its own: in-flight calls get an error, proxy returns to asleep;
  the next call starts it again.
- Teardown: when the chat's SDK session is closed or reaped, and on app quit,
  every proxy for it stops its child. Children are spawned in their own process
  group so npx's grandchildren die too.

### Cache

`<userData>/mcp-cache/<key>.json`, key = sha256 of `command + args + sorted env
keys + sha256(env values)` (first 16 hex). Contents: `initialize` result
(capabilities, serverInfo, instructions) and the list results. Never env.

The in-process server's capabilities and `instructions` are fixed when it is
constructed, and `_createSession` is synchronous, so a cache miss never blocks
a session: the server is passed through as a plain stdio entry for that
session (exactly today's behaviour), and SAI fills the cache in the background
with a short probe (start the server, `initialize` + list calls, write the
cache, stop it; 30 s timeout, at most one probe per cache key at a time). The
next session gets the lazy proxy. So the first session after installing or
bumping a server pays the old cost once, plus one brief probe.

The cache key deliberately excludes cwd: tool lists rarely depend on it, and
when one does, the first real start refreshes the list and sends
`list_changed`. *(Builder call — keying by cwd would mean a full start per
project per server.)*

Server `instructions` from the cached `initialize` must still reach the model —
the in-process server returns them in its own `initialize` result.

### Opt-out setting and panel

- SAI setting `mcpAlwaysRunning: string[]` (server names, including
  `plugin:<p>:<s>` names). Global, not per project.
- MCP panel, server detail: a "Start when needed" switch (on by default; off
  adds the name to `mcpAlwaysRunning`). Shown for stdio servers only. Takes
  effect for new sessions (same as other MCP config edits today).
- Live status: `McpLiveServer` gains `lazy?: 'sleeping' | 'starting' |
  'running'`. The panel shows "Sleeping — starts on first use" in place of
  "Connected" when sleeping. Pushed via the existing `mcp:runtime-status`
  channel. `replaceMcpRuntimeStatus` rebuilds the map from the CLI's
  `mcpServerStatus()`, which knows nothing about `lazy`, so the lazy state must
  be merged in on every rebuild or it vanishes.
- Reconnect: the CLI's reconnect is a no-op for `sdk` servers, so the panel's
  Reconnect on a lazy server calls the proxy directly (stop child; next call
  starts fresh).

### Devlog

Channel `lazyMcp`: `cacheHit`, `cacheMiss`, `start` (server, scope, ms),
`startFailed`, `listsChanged`, `idleStop`, `childExit` (code/signal),
`teardown`.

## Rollout on this machine

After the release is installed: re-enable the `chrome-devtools-mcp` plugin,
remove the hand-made `chrome-devtools` entry from `~/.claude.json`, unwrap
`discord` back to its plain command. `~/.claude/bin/lazy-mcp.mjs` stays for
plain `claude` CLI use outside SAI.

## Testing

- Unit: lazify eligibility (stdio vs http, opt-out, `sai` untouched); plugin
  takeover incl. `${CLAUDE_PLUGIN_ROOT}` expansion; cache key excludes env
  values; proxy against a tiny fake stdio MCP server fixture — cached list with
  no spawn, spawn on call, concurrent calls share one start, list-change
  notification, idle stop, child crash → error then restart, start timeout.
- Live: chrome-devtools + discord in a real SAI chat — no child processes until
  first call, `take_snapshot` works, process tree gone after idle and after chat
  close; panel shows sleeping/running.

## Left to the builder

File layout inside `electron/services/lazyMcp/`, exact panel copy and switch
placement, how the session teardown hook is wired (whatever `sdkBackend` already
uses to close a scope), and the fake-server fixture design.
