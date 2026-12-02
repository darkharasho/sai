# Chats Panel "In progress" Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild the desktop chats panel as a pinned "In progress" section (working / needs-you cards with worded status, live activity line, Allow button) above a Recent list ordered by last use, with an "Older" fold.

**Architecture:** Pure section/format logic lives in a new model module so it's unit-testable without React. App gains one small per-scope activity tracker (turn start time + latest tool step + question text) fed from the message listener it already runs, and passes per-session maps to the sidebar. The sidebar renders from the model; the Allow button calls a tiny helper that sends the same chat-log `approve` command `ChatPanel` already uses.

**Tech Stack:** React + TypeScript, vitest + @testing-library/react (run with `--maxWorkers=2`).

**Spec:** `docs/superpowers/specs/2026-12-02-chats-panel-redesign-design.md`

## Global Constraints

- Status colours (reuse exactly): approval `#f97316`, question `#60a5fa`, working `#d4a72c`, error `#ef4444`, waiting `#a78bfa`, done/unread `#e0e0e0`. Current-chat accent: `var(--accent)`.
- Labels, verbatim: `Needs approval`, `Asked you`, `Working · <elapsed>`, `Allow`, `Open`, `In progress`, `Recent`, `Pinned`, `Older · <N> chats`, `from <Mon D>`, `resumes <h:mm>`.
- "Older" = no activity (`updatedAt`) in the last 7 days. "from" tag only when `updatedAt - createdAt > 24h`.
- Recent sorted by `updatedAt` desc; In progress ordered approval → question → working (working by `startedAt` asc).
- The ACTIVE badge and the title `sai-shimmer` are removed.
- Search keeps today's flat "Results" list with snippets.
- Rename, pin, delete, context menu, title-generating spinner, and every existing `data-testid` (`sidebar-status-<id>-<state>`) keep working.
- Phone UI (`mobile/`, `src/renderer-remote/`) untouched.

## Review Focus

- A chat that's both working and needs approval shows once, as "Needs approval" (not in Recent too). → Task 1 test `inProgress dedupes and prioritises`.
- Allow on a Codex/ACP approval: the sidebar can't reproduce Codex decisions, so those cards show only `Open`. → Task 3 test `codex approval shows Open only`.
- Clicking Allow must not also select the chat (stopPropagation), and a failed approve leaves the card actionable. → Task 3 tests.
- `updatedAt` missing/0 on old rows falls back to `createdAt` so they don't all fold into Older or sort to the bottom. → Task 1 test `lastUsed falls back to createdAt`.
- Search results must still include In-progress and Older chats. → Task 3 test `search covers every section`.

---

### Task 1: Panel model (pure sections + formatting)

**Files:**
- Create: `src/components/Chat/chatsPanelModel.ts`
- Test: `tests/unit/components/Chat/chatsPanelModel.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type LiveState = 'approval' | 'question' | 'working';
  export interface ChatLiveInfo { startedAt?: number; activity?: string | null; question?: string | null }
  export interface PanelInput {
    sessions: ChatSession[];
    streaming: Set<string>; awaiting: Set<string>; question: Set<string>;
    live: Map<string, ChatLiveInfo>;
    now: number;
  }
  export interface InProgressItem { session: ChatSession; state: LiveState; startedAt?: number; detail: string | null }
  export interface PanelSections { inProgress: InProgressItem[]; pinned: ChatSession[]; recent: ChatSession[]; older: ChatSession[] }
  export function lastUsed(s: ChatSession): number;            // updatedAt || createdAt
  export function buildPanelSections(input: PanelInput): PanelSections;
  export function formatElapsed(ms: number): string;           // "12s" | "2m" | "1h 5m"
  export function formatLastUsed(ts: number, now: number): string; // "now" | "8m" | "3h" | "Yesterday" | "Mon" | "Nov 18"
  export function fromTag(s: ChatSession): string | null;      // "from Nov 18" | null
  export function describeTool(name: string, input: unknown): string; // activity line text
  ```

- [ ] **Step 1: Write failing tests** in `chatsPanelModel.test.ts`:
  - `inProgress dedupes and prioritises`: sessions a (streaming+awaiting), b (question), c (streaming, startedAt 100), d (streaming, startedAt 50) → `inProgress.map(i => [i.session.id, i.state])` equals `[['a','approval'],['b','question'],['d','working'],['c','working']]`; none of a–d appear in `recent`/`pinned`/`older`.
  - `detail`: approval items → `null` (the sidebar fills it from the approval); question → `live.get(id).question ?? null`; working → `live.get(id).activity ?? null`; working `startedAt` copied from `live`.
  - `recent sorts by last use, not creation`: x (createdAt now-14d, updatedAt now-1h), y (createdAt now-2h, updatedAt now-2h) → `recent` ids `['x','y']`.
  - `older folds after 7 days`: updatedAt now-8d → in `older`, not `recent`.
  - `pinned stays pinned unless live`: pinned idle → `pinned`; pinned + streaming → `inProgress` only.
  - `lastUsed falls back to createdAt`: `{updatedAt: 0, createdAt: 5}` → 5.
  - `formatElapsed`: 12_000→`12s`, 125_000→`2m`, 3_900_000→`1h 5m`.
  - `formatLastUsed` (fixed `now` = local Wed 2026-12-02 15:00): now-30s→`now`, now-8m→`8m`, now-3h→`3h`, Tue 10:00→`Yesterday`, Mon→`Mon`, 2026-11-18→`Nov 18`.
  - `fromTag`: createdAt Nov 18, updatedAt Dec 2 → `from Nov 18`; same-day → null.
  - `describeTool`: (`Edit`,{file_path:'/a/b/Store.ts'})→`Editing Store.ts`; `Write`→`Writing <base>`; `Read`→`Reading <base>`; (`Bash`,{command:'npm test -- x'})→`Running npm test -- x` (truncate to 60 chars with `…`); `Grep`/`Glob`→`Searching`; `Agent`/`Task`→`Running a subagent`; `WebFetch`/`WebSearch`→`Browsing the web`; other → `Using <name>`.
- [ ] **Step 2: Run** `npx vitest run tests/unit/components/Chat/chatsPanelModel.test.ts --maxWorkers=2` → FAIL (module not found).
- [ ] **Step 3: Implement** `chatsPanelModel.ts` per the Interfaces. Day math uses local calendar days (like `formatSessionDate` in `src/sessions.ts`); weekday within the last 6 days uses `toLocaleDateString('en-US',{weekday:'short'})`, older uses `{month:'short',day:'numeric'}`.
- [ ] **Step 4: Run** the same command → PASS.
- [ ] **Step 5: Commit** `feat(chats): panel model for in-progress and recent-by-use sections`.

### Task 2: Per-chat live info in App

**Files:**
- Create: `src/lib/chat/chatLiveTracker.ts`
- Modify: `src/App.tsx` (state near line 382; listener near lines 2051/2089/2169/2260/2322; derived maps near 3648; `<ChatHistorySidebar>` props near 4174)
- Test: `tests/unit/chat/chatLiveTracker.test.ts`

**Interfaces:**
- Consumes: `ChatLiveInfo`, `describeTool` from Task 1.
- Produces:
  ```ts
  // keys are `${projectPath}:${scope}` like streamingScopes
  export function applyLiveEvent(prev: Map<string, ChatLiveInfo>, msg: any, now: number): Map<string, ChatLiveInfo>;
  export function liveInfoForProject(all: Map<string, ChatLiveInfo>, projectPath: string): Map<string, ChatLiveInfo>; // keyed by scope/session id
  ```
  New `ChatHistorySidebar` props (added in Task 3, passed here): `live: Map<string, ChatLiveInfo>`, `approvals: Map<string, PendingApproval>` (= `approvalSessions.get(activeProjectPath)`), `waitResumeAt: Map<string, number>` (scheduled waits: `startedAtMs + resumeInSeconds*1000`, only when `resumeInSeconds != null`).

- [ ] **Step 1: Write failing tests** in `chatLiveTracker.test.ts`:
  - `streaming_start sets startedAt`: `{type:'streaming_start', projectPath:'/p', scope:'s1'}` at now=1000 → `get('/p:s1')` equals `{startedAt:1000, activity:null, question:null}`; a second streaming_start for the same key keeps the original `startedAt`.
  - `assistant tool_use sets activity from the last tool block`: content `[{type:'tool_use',name:'Read',input:{file_path:'/x/a.ts'}},{type:'tool_use',name:'Bash',input:{command:'ls'}}]` → activity `Running ls`.
  - `question_needed stores question text`; `question_answered` clears it.
  - `done removes the key`; unrelated message returns the same Map instance (referential equality).
  - `scope defaults to chat`.
  - `liveInfoForProject` strips the `/p:` prefix and ignores other projects.
- [ ] **Step 2: Run** `npx vitest run tests/unit/chat/chatLiveTracker.test.ts --maxWorkers=2` → FAIL.
- [ ] **Step 3: Implement** `chatLiveTracker.ts`; return `prev` unchanged when nothing changes.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Wire into App:** `const [liveScopes, setLiveScopes] = useState<Map<string, ChatLiveInfo>>(new Map())`; in the `claudeOnMessage` listener call `setLiveScopes(prev => applyLiveEvent(prev, msg, Date.now()))` once, near the top after the `projectPath` guard. Also delete the key wherever `streamingScopes` deletes it on a wait (line ~2260) so a waiting chat leaves In progress. Derive `liveSessionInfo`, `approvalsForProject`, `waitResumeAt` with `useMemo` beside `streamingSessionIds` and pass them to `<ChatHistorySidebar>`.
- [ ] **Step 6: Verify** `npx tsc --noEmit -p tsconfig.json` shows no new errors, and `npx vitest run tests/unit/App --maxWorkers=2` passes.
- [ ] **Step 7: Commit** `feat(chats): track per-chat turn start, activity and question text`.

### Task 3: Sidebar rewrite + Allow from the panel

**Files:**
- Create: `src/lib/chat/approveFromSidebar.ts`
- Modify: `src/components/Chat/ChatHistorySidebar.tsx` (grouping ~170-193, rendering ~319-430, styles ~470-625)
- Test: `tests/unit/components/Chat/ChatHistorySidebar.test.tsx` (update + add), `tests/unit/chat/approveFromSidebar.test.ts`

**Interfaces:**
- Consumes: Task 1 model; Task 2 props.
- Produces:
  ```ts
  export function canApproveFromSidebar(a: PendingApproval): boolean; // false when a.provider is 'codex' (or any non-log provider)
  export function approveFromSidebar(chatId: string, a: PendingApproval): Promise<boolean>; // window.sai.chatlog.command({kind:'approve', chatId, clientId:newClientId(), toolUseId:a.toolUseId, approved:true}); true on res.ok
  ```

- [ ] **Step 1: Write failing tests.** `approveFromSidebar.test.ts`: sends exactly that command; returns false (no throw) when `chatlog` missing or `res.ok` false; `canApproveFromSidebar({provider:'codex'})` false, `({})` true.
  In `ChatHistorySidebar.test.tsx` add:
  - `shows an In progress card with worded status`: streaming session with `live` `{startedAt: now-125_000, activity:'Editing a.ts'}` → text `In progress`, `Working · 2m`, `Editing a.ts`.
  - `approval card shows the command and Allow/Open`: awaiting session + `approvals` `{command:'npm run x', toolUseId:'t1'}` → `npm run x` visible; clicking `Allow` calls `window.sai.chatlog.command` with `toolUseId:'t1'` and does NOT call `onSelectSession`; clicking `Open` calls `onSelectSession(id)`.
  - `codex approval shows Open only`.
  - `question card shows the question text` (`Asked you`).
  - `recent orders by last use and tags old threads`: as in Task 1 → row order + `from Nov 18` text.
  - `older chats fold behind a toggle`: `Older · 1 chats` visible, its title hidden until clicked.
  - `search covers every section`: streaming + older + pinned sessions all appear under `Results` when the query matches.
  - `scheduled wait shows resume time`: `waitResumeAt` set → `resumes 4:10`-style text (assert via the formatted time of the given timestamp).
  - `no ACTIVE badge`.
  Update existing tests that assert date-group labels or the ACTIVE badge; keep every `sidebar-status-*` testid assertion passing (the In progress card and the Recent row each still render a `WorkspaceSquircle` with the same testid).
- [ ] **Step 2: Run** `npx vitest run tests/unit/components/Chat/ChatHistorySidebar.test.tsx tests/unit/chat/approveFromSidebar.test.ts --maxWorkers=2` → new tests FAIL.
- [ ] **Step 3: Implement** `approveFromSidebar.ts`, then the sidebar: replace `groupedSessions` with `buildPanelSections` (search branch unchanged); render In progress cards (left 3px edge via `--c`, chip, detail line — approval detail = `approval.command ?? approval.description ?? toolName`; working cards get the sweeping bottom bar; Allow/Open on approval cards, Allow only when `canApproveFromSidebar`, disabled while pending); then Pinned, Recent one-line rows (dot, title, `fromTag`, right-aligned `formatLastUsed` or `resumes h:mm`), then the Older toggle (collapsed by default, local state). Current chat: `box-shadow: inset 0 0 0 1px var(--accent)` on cards, `inset 2px 0 0 var(--accent)` + `rgba(var(--accent-rgb), .12)` on rows. Elapsed ticks via a 1s `setInterval` mounted only while `inProgress.length > 0`. Match the approved mockup.
- [ ] **Step 4: Run** the Step 2 command → PASS; then `npx vitest run tests/unit/components tests/unit/chat --maxWorkers=2` → PASS.
- [ ] **Step 5: Visual check:** render the sidebar with sample data (in-app render) and compare to the mockup; fix spacing/overflow (long titles and the `from` tag must not push the time off).
- [ ] **Step 6: Commit** `feat(chats): In progress section, recent by last use, approve from the panel`.

### Task 4: Full verification

- [ ] **Step 1:** `npm test -- --maxWorkers=2` → all pass.
- [ ] **Step 2:** `npx tsc --noEmit -p tsconfig.json` → no new errors; `npx vite build` succeeds.
- [ ] **Step 3:** Commit any fixes.
