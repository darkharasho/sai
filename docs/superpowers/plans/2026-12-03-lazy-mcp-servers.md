# Lazy MCP Servers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Local (stdio) MCP servers in Claude SDK chats start on the first real request and stop after 10 idle minutes, with unchanged tool names, via an in-process proxy in SAI's main process.

**Architecture:** In `sdkBackend._createSession`, each eligible stdio entry in `mcpServers` is replaced with an SDK in-process server (`{ type: 'sdk', name, instance }`) built by a scope-owned `LazyMcpProxy`. The proxy answers list requests from a disk cache and forwards everything else to a real child reached with an MCP SDK `Client` over a process-group stdio transport. A cache miss passes the entry through unchanged and fills the cache with a background probe.

**Tech Stack:** TypeScript, Electron main process, `@modelcontextprotocol/sdk` ^1.29 (Client, low-level Server via `McpServer.server`, `InMemoryTransport` for tests), `@anthropic-ai/claude-agent-sdk` ^0.3.196, vitest, React (MCP panel).

**Spec:** `docs/superpowers/specs/2026-12-03-lazy-mcp-servers-design.md`

## Global Constraints

- Idle stop: 10 minutes (`600_000` ms) after the last request completes with nothing in flight.
- Start timeout: 60 s (`60_000` ms) per on-demand start; probe timeout 30 s (`30_000` ms).
- Stop: SIGTERM the child's process group, SIGKILL after 3 s (Windows: `taskkill /T /F /PID`).
- Cache dir: `<app.getPath('userData')>/mcp-cache/<key>.json`; key = first 16 hex of sha256 over `command`, `args`, sorted env keys, and sha256 of env values. Cache files never contain env.
- Setting: `mcpAlwaysRunning: string[]` (server names incl. `plugin:<p>:<s>`), global, default `[]`.
- Never wrap: non-stdio entries, the `sai` server, `claude-in-chrome`, `computer-use`, anything in `mcpAlwaysRunning`, and *everything* when a managed or user settings file sets `allowedMcpServers`, `deniedMcpServers` or `allowManagedMcpServersOnly`.
- Server key (name) in `mcpServers` never changes — that is what keeps tool names stable.
- Devlog channel `lazyMcp`, events: `cacheHit`, `cacheMiss`, `probe`, `probeFailed`, `start`, `startFailed`, `listsChanged`, `idleStop`, `childExit`, `teardown`.
- Panel copy: list subtitle `<prefix> · sleeping · N tools`; detail status `Sleeping — starts on first use`; switch label `Start when needed`.
- vitest: `--maxWorkers=2`.

## Review Focus

1. A slow first `npx` start (> 60 s) → the call errors with `<name> failed to start: timed out`, proxy is asleep again, the next call retries. (Task 3)
2. A server's command/version changes while a scope already holds a proxy for it → the old proxy is stopped and replaced, never reused with a stale cache. (Task 4)
3. A plugin with both stdio and http servers is taken over → the http server is still present in `mcpServers`. (Task 5)
4. Two chats in the same project each call the same server → two separate children; stopping one leaves the other. (Task 4)
5. SAI quits (or the scope is released) while a child is mid-start → no orphaned process group. (Task 3)

---

### Task 1: Process-group stdio transport + fake server fixture

**Files:**
- Create: `electron/services/lazyMcp/groupStdioTransport.ts`
- Create: `tests/fixtures/mcp/fake-mcp-server.mjs`
- Test: `tests/unit/electron/lazyMcp/groupStdioTransport.test.ts`

**Interfaces:**
- Produces: `class GroupStdioTransport implements Transport` (from `@modelcontextprotocol/sdk/shared/transport.js`), `constructor(opts: { command: string; args?: string[]; env?: Record<string, string>; cwd?: string })`, `start()`, `send(msg)`, `close()`, `readonly pid: number | undefined`. Newline-delimited JSON; spawns `detached: true` (non-Windows); `close()` ends stdin, kills the group per Global Constraints, resolves after exit or 3.5 s.
- Produces: fixture `tests/fixtures/mcp/fake-mcp-server.mjs` — a plain Node stdio MCP server (hand-rolled JSON-RPC, no deps). Behaviour driven by env:
  - `FAKE_TOOLS` (comma list, default `echo`) → `tools/list`; `tools/call echo` returns `{content:[{type:'text',text: JSON.stringify(args)}]}`; tool `slow` waits `args.ms`; tool `crash` exits 1.
  - `FAKE_INSTRUCTIONS` → `initialize.result.instructions`.
  - `FAKE_START_DELAY_MS` → delay before answering `initialize`.
  - `FAKE_GRANDCHILD_PIDFILE` → spawns `sleep 600` and writes its pid there.
  - `FAKE_SPAWN_LOG` → appends a line per process start (lets tests count spawns).
  - `FAKE_ASK_ROOTS=1` → on `tools/call roots`, sends `roots/list` to the client and returns the result.

- [ ] **Step 1: Write failing tests**
  - `connects and lists tools`: `Client` + transport on the fixture → `listTools()` names `['echo']`.
  - `close kills the whole process group`: with `FAKE_GRANDCHILD_PIDFILE`, after `close()` `process.kill(grandPid, 0)` throws `ESRCH` (skip on win32).
  - `onclose fires when the child exits`: call `crash` → transport `onclose` called.
- [ ] **Step 2: Run** `npx vitest run --maxWorkers=2 tests/unit/electron/lazyMcp/groupStdioTransport.test.ts` → FAIL (module missing).
- [ ] **Step 3: Implement fixture and transport.** Port the spawn/line-buffer/kill logic from `~/.claude/bin/lazy-mcp.mjs` (`startChild`, `stopChild`); stderr `inherit`.
- [ ] **Step 4: Run** same command → PASS.
- [ ] **Step 5: Commit** `feat(lazy-mcp): process-group stdio transport`

### Task 2: Cache + background probe

**Files:**
- Create: `electron/services/lazyMcp/cache.ts`
- Test: `tests/unit/electron/lazyMcp/cache.test.ts`

**Interfaces:**
- Consumes: `GroupStdioTransport` (Task 1).
- Produces:
  - `type StdioEntry = { command: string; args?: string[]; env?: Record<string, string> }`
  - `interface CachedServer { initialize: { protocolVersion: string; capabilities: Record<string, unknown>; serverInfo: { name: string; version: string }; instructions?: string }; lists: Partial<Record<ListMethod, unknown>> }`
  - `type ListMethod = 'tools/list' | 'prompts/list' | 'resources/list' | 'resources/templates/list'`
  - `cacheKeyFor(entry: StdioEntry): string`
  - `readCache(dir: string, key: string): CachedServer | null` (malformed → null)
  - `writeCache(dir: string, key: string, data: CachedServer): void` (tmp + rename)
  - `fetchServerSnapshot(client: Client): Promise<CachedServer>` — reads `client.getServerCapabilities()`, `getServerVersion()`, `getInstructions()`, then each list the capabilities advertise.
  - `ensureProbe(dir: string, entry: StdioEntry, cwd: string, timeoutMs = 30_000): Promise<CachedServer | null>` — one in-flight probe per key (shared promise); spawns, snapshots, writes, closes; devlog `probe` / `probeFailed`; never throws.

- [ ] **Step 1: Write failing tests**
  - `key ignores env values but not keys`: `{env:{T:'a'}}` vs `{env:{T:'b'}}` keys differ; serialized cache file contains neither `a` nor `b`. Same entry → same key; changed `args` → different key.
  - `probe fills the cache` (fixture, `FAKE_INSTRUCTIONS=hi`) → `readCache` has `initialize.instructions === 'hi'` and `lists['tools/list'].tools[0].name === 'echo'`; fixture process gone afterwards.
  - `concurrent probes share one spawn`: two `ensureProbe` calls → `FAKE_SPAWN_LOG` has 1 line.
  - `probe timeout returns null` (`FAKE_START_DELAY_MS=2000`, `timeoutMs=200`) → `null`, no cache file, process gone.
- [ ] **Step 2: Run** `npx vitest run --maxWorkers=2 tests/unit/electron/lazyMcp/cache.test.ts` → FAIL.
- [ ] **Step 3: Implement** `cache.ts`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(lazy-mcp): tool-list cache and background probe`

### Task 3: LazyMcpProxy

**Files:**
- Create: `electron/services/lazyMcp/proxy.ts`
- Test: `tests/unit/electron/lazyMcp/proxy.test.ts`

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces:
  - `type LazyState = 'sleeping' | 'starting' | 'running'`
  - `class LazyMcpProxy` with `constructor(opts: { name: string; entry: StdioEntry; cwd: string; cache: CachedServer; cacheDir: string; idleMs?: number /* 600_000 */; startTimeoutMs?: number /* 60_000 */; onState?: (s: LazyState) => void })`
  - `createInstance(): McpSdkServerConfigWithInstance` — a fresh `McpServer` (serverInfo + capabilities + instructions from `cache.initialize`) every call, so a session respawn gets a new instance while the child is kept.
  - `readonly state: LazyState`, `readonly fingerprint: string` (= `cacheKeyFor(entry)`), `stop(reason: string): Promise<void>`, `restart(): Promise<void>` (stop; next request starts fresh).

Behaviour (spec "The proxy" table): list requests (first page, no `cursor`) from cache while asleep; everything else via `server.fallbackRequestHandler` → `ensureStarted()` (one shared start promise, timeout → error `<name> failed to start: timed out`) → `client.request({method, params}, ResultSchema, { signal: extra.signal, onprogress })` with progress re-sent under the session's original `progressToken`. On start: compare `fetchServerSnapshot` lists with cache; if changed, write cache and `server.notification(...list_changed)` per capability (devlog `listsChanged`). Child notifications via `client.fallbackNotificationHandler`: forward `*/list_changed` (after refreshing cache) and `notifications/message`. Client declares `roots` capability and answers `roots/list` with `[{ uri: pathToFileURL(cwd).href }]`. Idle timer armed when in-flight count reaches 0. Child `onclose` → fail in-flight with `MCP server process exited`, state `sleeping`, devlog `childExit`. `stop()` during start aborts it and kills the group.

- [ ] **Step 1: Write failing tests** (connect a test `Client` to `createInstance().instance` via `InMemoryTransport.createLinkedPair()`; fixture from Task 1; `FAKE_SPAWN_LOG` to count spawns):
  - `answers tools/list from cache without spawning` → names match cache, spawn log empty, `state === 'sleeping'`.
  - `initialize carries cached instructions` → `client.getInstructions() === 'hi'`.
  - `tools/call starts the child and forwards` → `echo {x:1}` returns text `{"x":1}`, state `running`.
  - `concurrent calls share one start` → 3 parallel `echo` calls, spawn log 1 line.
  - `notifies list_changed when live tools differ` → cache says `['echo']`, fixture `FAKE_TOOLS=echo,extra` → test client receives `notifications/tools/list_changed`; cache file now has `extra`.
  - `idle stop` (`idleMs: 200`) → after call + 400 ms, state `sleeping`, fixture pid gone; next call respawns (2 lines).
  - `child crash fails in-flight then restarts` → `crash` rejects with `MCP server process exited`; next `echo` succeeds.
  - `start timeout` (Review Focus 1; `FAKE_START_DELAY_MS=2000`, `startTimeoutMs: 200`) → error message `echo-server failed to start: timed out`; state `sleeping`; fixture pid gone.
  - `stop during start leaves no process` (Review Focus 5; `FAKE_START_DELAY_MS=2000`, `FAKE_GRANDCHILD_PIDFILE`) → call, then `stop('quit')` at 100 ms → call rejects, grandchild `ESRCH`.
  - `answers roots/list with cwd` (`FAKE_ASK_ROOTS=1`) → `roots` call result contains `file://` + cwd.
  - `new instance keeps the child` → call via instance A, `createInstance()` B, call via B → spawn log 1 line.
- [ ] **Step 2: Run** `npx vitest run --maxWorkers=2 tests/unit/electron/lazyMcp/proxy.test.ts` → FAIL.
- [ ] **Step 3: Implement** `proxy.ts` with devlog events from Global Constraints.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(lazy-mcp): in-process proxy that starts servers on demand`

### Task 4: Eligibility, policy, and scope registry

**Files:**
- Create: `electron/services/lazyMcp/eligibility.ts`
- Create: `electron/services/lazyMcp/registry.ts`
- Create: `electron/services/lazyMcp/index.ts` (re-exports)
- Test: `tests/unit/electron/lazyMcp/registry.test.ts`

**Interfaces:**
- Consumes: Tasks 2–3.
- Produces:
  - `isLazyEligible(name: string, entry: unknown, alwaysRunning: ReadonlySet<string>): entry is StdioEntry`
  - `lazyBlockedByPolicy(readJson: (p: string) => unknown, homedir: string): boolean` — checks the platform managed-settings path (`/etc/claude-code/managed-settings.json`; macOS `/Library/Application Support/ClaudeCode/managed-settings.json`; Windows `C:\Program Files\ClaudeCode\managed-settings.json`) and `~/.claude/settings.json` for the three keys.
  - `class LazyMcpRegistry` with `constructor(opts: { cacheDir: string; onState?: (projectPath: string, scope: string, name: string, s: LazyState) => void; probe?: typeof ensureProbe })`
  - `lazify(ctx: { scopeKey: string; projectPath: string; scope: string; cwd: string; alwaysRunning: ReadonlySet<string>; enabled: boolean }, servers: Record<string, unknown>): Record<string, unknown>` — synchronous; per eligible entry: cache hit → reuse the scope's proxy if `fingerprint` matches, else stop the old one and build a new one (Review Focus 2) → `proxy.createInstance()`; cache miss → entry unchanged + fire-and-forget `probe` (devlog `cacheMiss`). Scope proxies for names no longer present are stopped.
  - `releaseScope(scopeKey: string): Promise<void>`, `releaseAll(): Promise<void>`, `lazyStates(projectPath: string, scope: string): Record<string, LazyState>`, `restart(projectPath: string, scope: string, name: string): Promise<boolean>` (false when not a lazy server).
  - `getLazyMcpRegistry(): LazyMcpRegistry` singleton in `index.ts`, cacheDir from `app.getPath('userData')`.

- [ ] **Step 1: Write failing tests** (stub proxies by seeding cache files from the fixture snapshot; `probe` injected as a spy):
  - `wraps stdio entries only` → `{a:{command:'node'}, b:{type:'http',url:'x'}, sai:{type:'sdk'}}` → `a.type === 'sdk'`, `b` and `sai` identical to input.
  - `respects mcpAlwaysRunning, special names and disabled flag` → `alwaysRunning {'a'}`, names `claude-in-chrome`, `computer-use` → unchanged; `enabled:false` → everything unchanged.
  - `cache miss passes through and probes once` → entry unchanged, probe spy called once with the entry.
  - `reuses the scope proxy across lazify calls` → same proxy object (check via `lazyStates` + spawn log after a call through each instance: 1 line).
  - `replaces the proxy when the command changes` (Review Focus 2) → second `lazify` with changed `args` (and seeded cache) → old proxy `stop` called.
  - `separate scopes get separate children` (Review Focus 4) → two scopeKeys, call through each → spawn log 2 lines; `releaseScope(k1)` → k2's child still answers.
  - `lazyBlockedByPolicy` → true when the managed file has `allowedMcpServers`; true for `deniedMcpServers` in user settings; false otherwise.
- [ ] **Step 2: Run** `npx vitest run --maxWorkers=2 tests/unit/electron/lazyMcp/registry.test.ts` → FAIL.
- [ ] **Step 3: Implement** the three files.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(lazy-mcp): eligibility, policy guard and per-scope registry`

### Task 5: Plugin server takeover

**Files:**
- Modify: `electron/services/claudeBackend/externalMcp.ts` (`collectPluginSdkConfigs`, `loadExternalMcpForSdk`)
- Test: `tests/unit/electron/externalMcp.test.ts`

**Interfaces:**
- Consumes: `isLazyEligible` (Task 4).
- Produces: `collectPluginSdkConfigs(installed, settings, config, disableScope, readPluginMcpServers, lazy?: { alwaysRunning: ReadonlySet<string> })` and `loadExternalMcpForSdk(homedir?, lazy?: { alwaysRunning: ReadonlySet<string> })`. When `lazy` is given and a plugin has at least one enabled server that is eligible under its `plugin:<short>:<name>` name, the plugin is pushed with `skipMcpDiscovery: true` and **all** its enabled servers (stdio and remote) are returned as `plugin:<short>:<name>` entries. Every entry SAI returns for a plugin (this path and the existing partial-disable path) has `${CLAUDE_PLUGIN_ROOT}` expanded in `command`, `args` and `env` values, and `env.CLAUDE_PLUGIN_ROOT = installPath`.

- [ ] **Step 1: Write failing tests**
  - `takes over a plugin with a stdio server` → plugin `{chrome:{command:'npx',args:['x']}}` → `plugins[0].skipMcpDiscovery === true`, `servers['plugin:p:chrome'].command === 'npx'`.
  - `keeps remote servers of a taken-over plugin` (Review Focus 3) → plugin with `chrome` (stdio) + `api` (`{type:'http',url:'u'}`) → both `plugin:p:chrome` and `plugin:p:api` present.
  - `no takeover when all stdio servers are always-running` → `alwaysRunning {'plugin:p:chrome'}` → plain `{type:'local', path}` entry, no servers.
  - `no takeover without the lazy option` → today's output unchanged (existing tests keep passing).
  - `expands CLAUDE_PLUGIN_ROOT` → `args:['${CLAUDE_PLUGIN_ROOT}/srv.js']` → `args[0] === '<installPath>/srv.js'`, `env.CLAUDE_PLUGIN_ROOT === '<installPath>'`.
- [ ] **Step 2: Run** `npx vitest run --maxWorkers=2 tests/unit/electron/externalMcp.test.ts` → new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(lazy-mcp): take over plugin servers so they can start on demand`

### Task 6: Wire into SDK sessions and teardown

**Files:**
- Modify: `electron/services/claudeBackend/sdkBackend.ts` (`_createSession` ~1225-1240; `setSessionId` ~853; `destroy` ~961; `suspendWorkspace` ~2028; `suspendScope` ~2111)
- Modify: `electron/main.ts` (`before-quit` ~1793)
- Test: `tests/unit/electron/sdkBackend.test.ts`

**Interfaces:**
- Consumes: `getLazyMcpRegistry()`, `lazyBlockedByPolicy`, `loadExternalMcpForSdk(homedir, lazy)` (Tasks 4–5).
- Produces: `SdkBackendDeps.lazyMcp?: Pick<LazyMcpRegistry, 'lazify' | 'releaseScope' | 'releaseAll'>` (test seam; default the singleton).

In `_createSession`: `alwaysRunning = new Set(readSaiSetting('mcpAlwaysRunning') ?? [])`, `enabled = !lazyBlockedByPolicy(...)`; pass `enabled ? { alwaysRunning } : undefined` to `loadExternalMcpForSdk`; after the `userServers` merge and before adding `sai`, `userServers = lazyMcp.lazify({...}, userServers)`. `releaseScope(scopeKey)` in `setSessionId` (when the session id actually changes), `suspendScope`, each scope in `suspendWorkspace`; `releaseAll()` in `destroy`. Respawn paths (`markMcpStale`, config-change respawn in `send`) do **not** release. `before-quit`: `getLazyMcpRegistry().releaseAll()` in a try like its neighbours.

- [ ] **Step 1: Write failing tests** (inject a fake `lazyMcp`):
  - `lazifies user servers in created sessions` → fake `lazify` returns `{x:{type:'sdk',name:'x',instance:{}}}` → captured query options' `mcpServers.x.type === 'sdk'` and `mcpServers.sai` still present.
  - `releases on suspendScope and setSessionId, not on respawn` → spy counts: `suspendScope` 1, `setSessionId(other)` 1, `markMcpStale(..., {restart:true})` 0.
  - `releaseAll on destroy`.
- [ ] **Step 2: Run** `npx vitest run --maxWorkers=2 tests/unit/electron/sdkBackend.test.ts` → new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the file → PASS; then `npx vitest run --maxWorkers=2 --project unit` → no new failures.
- [ ] **Step 5: Commit** `feat(lazy-mcp): wrap stdio servers in SDK chat sessions`

### Task 7: Live status, push, and reconnect

**Files:**
- Modify: `src/types.ts` (`McpLiveServer` ~331)
- Modify: `electron/services/claudeBackend/mcpRuntimeStatus.ts` (`replaceMcpRuntimeStatus`, the merge at ~60, `getMcpRuntimeStatus`)
- Modify: `electron/services/claudeBackend/mcpControl.ts` (`reconnect` ~208), `electron/services/mcp.ts` (registry `onState` → push)
- Test: `tests/unit/electron/mcpRuntimeStatus.test.ts`, `tests/unit/electron/mcpControl.test.ts`

**Interfaces:**
- Consumes: `LazyMcpRegistry.lazyStates`, `.restart`, constructor `onState` (Task 4).
- Produces: `McpLiveServer.lazy?: LazyState`; `setLazyStateSource(fn: ((projectPath: string, scope: string) => Record<string, LazyState>) | null)` in `mcpRuntimeStatus.ts` (registered from `mcp.ts`, keeps the backend free of a status import); `McpControlDeps.restartLazy?: (projectPath, scope, name) => Promise<boolean>`.

`getMcpRuntimeStatus` stamps `lazy` onto each server from the source at read time, so every rebuild path keeps it. `mcp.ts` passes `onState` that calls `pushToRenderer(getMcpRuntimeStatus(projectPath, scope))`. `reconnect` tries `restartLazy` first; true → `{ ok: true }` without calling the CLI.

- [ ] **Step 1: Write failing tests**
  - `lazy state survives replaceMcpRuntimeStatus` → source returns `{chrome:'sleeping'}`, replace with `[{name:'chrome',status:'connected'}]` → `getMcpRuntimeStatus(...).servers.chrome.lazy === 'sleeping'`.
  - `reconnect restarts a lazy server without the CLI` → `restartLazy` resolves true → `reconnectMcpServer` spy not called, result `{ok:true}`; resolves false → CLI called.
- [ ] **Step 2: Run** `npx vitest run --maxWorkers=2 tests/unit/electron/mcpRuntimeStatus.test.ts tests/unit/electron/mcpControl.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(lazy-mcp): show sleeping/running state and reconnect lazy servers`

### Task 8: MCP panel — status copy and "Start when needed" switch

**Files:**
- Modify: `src/components/MCP/mcpView.ts` (`finish` ~74), `src/components/MCP/McpDetail.tsx` (status text ~45, controls)
- Test: `tests/unit/components/MCP/mcpView.test.ts`, `tests/unit/components/MCP/McpDetail.test.tsx`

**Interfaces:**
- Consumes: `McpLiveServer.lazy` (Task 7); `window.sai.settingsGet/settingsSet('mcpAlwaysRunning', string[])`.
- Produces: switch shown only for `transport === 'stdio'` rows; on = name absent from `mcpAlwaysRunning`. Toggling writes the setting; the existing "applies to new chats" behaviour of MCP edits is sufficient (no respawn).

- [ ] **Step 1: Write failing tests**
  - `mcpView`: connected + `lazy:'sleeping'` + 32 tools → subtitle `<prefix> · sleeping · 32 tools`, dot `ok`; `lazy:'running'` → today's `<prefix> · 32 tools`.
  - `McpDetail`: sleeping row shows `Sleeping — starts on first use`; stdio row renders `Start when needed` switch checked when name not in setting; clicking calls `settingsSet('mcpAlwaysRunning', [name])`; http row has no switch.
- [ ] **Step 2: Run** `npx vitest run --maxWorkers=2 tests/unit/components/MCP/mcpView.test.ts tests/unit/components/MCP/McpDetail.test.tsx` → FAIL.
- [ ] **Step 3: Implement** using the panel's existing switch/control styling in `McpStyles.tsx`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(lazy-mcp): MCP panel shows sleeping servers and an always-running opt-out`

### Task 9: Full verification and live smoke

- [ ] **Step 1:** `npx tsc --noEmit -p tsconfig.json` and the electron tsconfig (whatever `npm run build` type-checks) → no errors.
- [ ] **Step 2:** `npx vitest run --maxWorkers=2 --project unit` → all pass (note pre-existing failures, if any, by name).
- [ ] **Step 3: Live smoke** in the dev app (`npm run dev`; restart the real SAI afterwards — the dev instance takes over the browser bridge). With chrome-devtools (plugin re-enabled) and discord configured:
  - Open a chat; first session per server shows the pass-through + `lazyMcp probe` in the devlog. Open a second chat → `pgrep -f chrome-devtools-mcp` shows nothing for it; panel shows `sleeping`.
  - Ask for a `take_snapshot` of any page → works; panel flips to `running`; tool name is `mcp__plugin_chrome-devtools-mcp_chrome-devtools__take_snapshot`.
  - Close the chat → process tree gone; devlog `teardown`.
- [ ] **Step 4:** Commit any fixes; report results.

Rollout on this machine (after the release is installed; not part of the branch): re-enable `chrome-devtools-mcp@claude-plugins-official`, delete the hand-made `chrome-devtools` entry from `~/.claude.json`, unwrap `discord` to `node /home/mstephens/dev/discord-mcp/src/server.js`, update memory `project_lazy_mcp_proxy`.
