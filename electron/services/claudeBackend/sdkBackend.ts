/**
 * sdkBackend.ts — SdkBackend: a ClaudeBackend that drives @anthropic-ai/claude-agent-sdk
 * with one persistent `query()` per scope (projectPath + scope).
 *
 * Handles core chat (Phase 1), tool approvals via canUseTool, and the
 * AskUserQuestion / ExitPlanMode flows via gated canUseTool promises (non-bypass)
 * or tool-in-stream detection + answer injection (bypass). Only `alwaysAllow`
 * and the one-shot title/commit/model helpers still delegate to the existing
 * claude.ts impls.
 */

import * as fs from 'fs';
import { withScopeTag } from '../loadGuard/scopeTag';
import { buildLoadGuardHook } from '../loadGuard/hook';
import * as path from 'path';
import * as os from 'os';
import type { query as QueryFn, SDKUserMessage, PermissionResult, McpSdkServerConfigWithInstance, McpServerConfig, SdkPluginConfig } from '@anthropic-ai/claude-agent-sdk';
import { enrichedEnv } from '../shellEnv';
import { CHAT_CANVAS_TOOL_NUDGE, CHAT_RENDER_NUDGE, CHAT_GITHUB_WATCH_NUDGE, CHAT_TASK_CARDS_NUDGE } from '../chatNudges';
import {
  approveImpl,
  alwaysAllowImpl,
  generateCommitMessageImpl,
  generateTitleImpl,
  getAvailableClaudeModels,
  emitChatMessage,
  emitBackgroundTasks,
  type BackgroundTasksPayload,
  readCachedSlashCommands,
  writeCachedSlashCommands,
  type SlashCommandInfo,
  readSaiSetting,
  getRemoteCeiling,
  getMainWin,
  spawnEnv,
  getOrCreateWorkspace,
} from '../claude';
import { isImagePath, mimeForImagePath } from '../imageFiles';
import { notifyCompletion, notifyApproval, notifyQuestion, notifyPlanReview } from '../notify';
import { devlog } from '../devlog';
import { foldBackgroundTaskFrame, clearFinishedTasks, retireRunningTasks, visibleTasks, type BackgroundTaskDetail } from './backgroundTasks';
import { classifyTurnEnd, isSchedulingTool, isBackgroundLaunch, isAsyncLaunchResult, countLiveBackgroundTasks,
  isTerminalTaskStatus, onlyShellTasksLive, WAKEUP_GRACE_MS, BACKGROUND_WAIT_SETTLE_MS, BACKGROUND_WAIT_IDLE_MS,
  type WaitMeta } from '../waitClassifier';
import { clamp, type PermMode } from '../remote/clamp';
import { parseUserMcpConfigPaths } from './userMcpConfig';
import { loadExternalMcpForSdk } from './externalMcp';
import { lazyBlockedByPolicy } from '../lazyMcp/eligibility';
import type { LazyMcpRegistry } from '../lazyMcp/registry';
import { recordMcpRuntimeStatus, getMcpRuntimeStatus, isMcpSignInWaiting, notifyMcpInitFrame } from './mcpRuntimeStatus';
import { buildSdkOptions } from './sdkOptions';
import { buildSudoPreToolUseHook, getSudoBroker } from '../sudo';
import { mapSdkMessage, type MapperState } from './sdkMessageMap';
import { sweepIdleScopes, IDLE_SCOPE_MS, SWEEP_INTERVAL_MS } from '../idleScopeSweep';
import { deriveFollowUpState, nextFollowUpDeadline, type FollowUpVerdict, type FollowUpState, type FollowUpInput } from '../followupState';
import { judgeFollowUp, makeCliJudgeRunner } from '../followupJudge';
import type {
  ClaudeBackend,
  StartArgs,
  SendArgs,
  CompactArgs,
  ApproveArgs,
  AnswerQuestionArgs,
  AnswerPlanArgs,
} from './types';

// ─── Types ────────────────────────────────────────────────────────────────────

interface ScopeSession {
  /** The live async-generator returned by queryFn */
  query: {
    [Symbol.asyncIterator](): AsyncIterator<any>;
    interrupt(): Promise<void>;
    close(): void;
    /** Stop one background task (SDK runtime ≥ task frames). Optional: older
     *  runtimes and test fakes may not have it. */
    stopTask?(taskId: string): Promise<void>;
  };
  /** Enqueue a user message into the input channel */
  pushInput: (msg: SdkUserInputMessage) => void;
  /** Ever-incrementing send counter for this scope */
  turnSeq: number;
  /** turnSeq of the currently-active assistant turn */
  activeTurnSeq: number;
  /** Persisted session ID (for resume) */
  sessionId?: string;
  /** Mapper state threaded through the drain loop */
  mapperState: MapperState;
  cwd: string;
  appendSystemPrompt?: string;
  /** Epoch ms of last user/assistant activity; used by the idle sweep. */
  lastActivityAt: number;
  /** True when waiting for approval / AskUserQuestion / plan review. */
  awaitingInput: boolean;
  /** Created by start() purely to read supportedCommands(), never sent to.
   *  Cleared on the first real send. A warm session has no conversation, so
   *  its session id must not be stashed for resume when it is torn down. */
  warm?: boolean;
  /** MCP config changed on disk since this session spawned (markMcpStale) —
   *  the next send that finds the session idle resume-respawns it. A busy
   *  session keeps the flag and its live turn. */
  mcpStale?: boolean;
  /** Normalized per-session config; a send with different values recreates the
   *  session (CLI ensureProcess parity) so model/effort/permMode/feature-setting
   *  changes apply. */
  config: { permMode: string; effort: string; model: string; features: string };
  /** True when canUseTool is active for this session (non-bypass). When false
   *  (bypass), question/plan cards come from drain detection. */
  gated: boolean;
  /** toolUseIds of canUseTool promises currently held for this session. */
  heldToolUses: Set<string>;
  /** A scheduling tool (ScheduleWakeup/CronCreate) fired this turn. */
  sawSchedulingTool: boolean;
  /** A background launch (Bash/Agent run_in_background, Workflow) fired this turn. */
  sawBackgroundLaunch: boolean;
  /** A tool_result reporting an async launch arrived this turn — the runtime
   *  can background a launch whose input never asked for it, so the result
   *  text is the only per-turn launch signal in that case. */
  sawAsyncLaunchResult: boolean;
  /** In-flight background task count the Stop hook reported for the current
   *  stop, or null when the runtime sent no ledger (older runtimes / hook not
   *  fired yet). This is the runtime's own task ledger — the authoritative
   *  "paused waiting for background work" signal, covering resume turns that
   *  launch nothing new. Cleared at the next streaming_start. */
  stopBackgroundTaskCount: number | null;
  /** delaySeconds from the latest ScheduleWakeup input this turn. */
  wakeupResumeInSeconds: number | null;
  /** Turn ended in a scheduled wait — defer the idle sweep. */
  pendingWakeup: boolean;
  /** Turn ended in a background wait (Agent/Bash/Workflow still running) — the
   *  runtime re-invokes the model when the task finishes, but only while this
   *  query is alive. Every flag above reads idle in this state, so teardown
   *  paths (setSessionId on chat select) must check it or they silently kill
   *  the pending resume. Cleared at the next streaming_start. */
  pendingBackgroundResume: boolean;
  /** Silent turn (e.g. /compact): drop all non-system forwarding until result. */
  suppressForward: boolean;
  /** interrupt() ended the turn in the UI, but the runtime's result for that
   *  turn is still in flight. The next send must keep activeTurnSeq LAGGING so
   *  the late result is stamped with the dead turn's seq (stale-droppable) —
   *  otherwise it carries the NEW turn's seq, the renderer ends the live turn,
   *  and the queue drains into a session that is still mid-turn. */
  awaitingInterruptResult: boolean;
  /** Epoch ms after which a pendingWakeup is considered abandoned. */
  wakeupDeadline: number | null;
  /** Live background work the runtime has told us about, task_id → status,
   *  driven by the system task_started / task_updated / task_notification
   *  frames. A background wait is ENTERED from a turn-end snapshot; this is the
   *  only thing that can end it short of a resume, so without it the wait (and
   *  the "in progress" UI it implies) pins forever when the resume never comes.
   *  Spans turns — background tasks outlive the turn that launched them. */
  liveTasks: Map<string, string>;
  /** task_id → task_type from task_started ('local_bash', 'local_agent', …),
   *  for live tasks only. A turn whose live work is all shells ends for the
   *  user at once (see onlyShellTasksLive). */
  liveTaskTypes: Map<string, string>;
  /** Display-only per-task detail for the background-work sidebar. Never read
   *  by the wait logic. Spans turns like liveTasks; finished entries are
   *  dropped when the next background wait opens. */
  taskDetails: Map<string, BackgroundTaskDetail>;
  /** A user message started a turn since the sidebar's Finished list was last
   *  cleared. Runtime resume turns don't set it, so their background waits keep
   *  the Finished cards of the batch still in flight. */
  clearFinishedOnWait: boolean;
  /** A tracked background task reached a terminal status during the CURRENT
   *  turn. Per-turn (cleared by _resetWaitTracking): a task finishing is what
   *  makes the runtime re-invoke the model, so a turn ending right after one
   *  is a wait even though the ledger is now empty and nothing new launched. */
  sawTaskSettled: boolean;
  /** Any task-lifecycle frame seen in this session. False means the ledger is
   *  blind (older runtime / no frames), so drain-to-zero proves nothing and the
   *  wait pill rides the idle backstop instead of the settle window. */
  sawTaskFrames: boolean;
  /** Epoch ms of the last task-lifecycle frame, seeded when a wait opens. A
   *  genuinely running task keeps this moving (task_progress); silence past
   *  BACKGROUND_WAIT_IDLE_MS means the resume is never coming. */
  lastTaskEventAt: number;
  /** The background wait as the USER sees it: pill up, turn-end notification
   *  withheld. Closed on the settle window (see _closeBackgroundWaitIfDue),
   *  which is deliberately much sooner than the pin below is released. */
  backgroundWaitOpen: boolean;
  /** Epoch ms the live ledger drained to empty while the wait pill was up, or
   *  null. The pill comes down BACKGROUND_WAIT_SETTLE_MS later. */
  backgroundSettleAt: number | null;
  /** Prompt timer for the settle/backstop checks (the idle sweep is only
   *  5-minutely). */
  backgroundWaitTimer: ReturnType<typeof setTimeout> | null;
  /** Bumped by every user send (not by runtime resume turns). Stamps task
   *  starts so the follow-up judge only counts work begun since the user's
   *  last message as a wake source. */
  userTurnSeq: number;
  /** task_id → userTurnSeq at task_started, for live tasks only (deleted with
   *  liveTasks). A dev server started an hour ago must not make every
   *  "I'll check back" read as ⟳ forever. */
  liveTaskUserTurn: Map<string, number>;
  /** Live tasks that backed an applied follow-up (the AI said it would act
   *  on them). They keep counting as wake sources across later user sends —
   *  "status?" mid-watch must not flip ⟳ to ⚠ — until they finish. A dev
   *  server never lands here unless a follow-up turn started it. */
  followUpTaskIds: Set<string>;
  /** A task stamped with the current userTurnSeq has finished. Only work the
   *  current user turn started and that actually drained can seed the
   *  follow-up resume grace — an old dev server holding the pin must not. */
  userTurnTaskSettled: boolean;
  /** The follow-up indicator for the last naturally-ended turn, or null.
   *  Set only when the judge said followUp:true; cleared by any new turn. */
  followUp: {
    verdict: FollowUpVerdict;
    /** turnSeq of the judged turn. */
    turnSeq: number;
    /** Epoch ms ⟳ first began (hold-cap clock), or null. */
    followingSince: number | null;
    /** Epoch ms the wake sources went to zero (resume-grace clock), or null. */
    drainedAt: number | null;
    lastEmitted: FollowUpState;
    /** Re-evaluation timer at the next deadline (grace / cap / wakeup). */
    timer: ReturnType<typeof setTimeout> | null;
    /** Wake source alive at the last evaluation — drainedAt is stamped on
     *  the alive → gone edge. */
    wakeAlive: boolean;
  } | null;
  /** Stored for the idle sweep so we never need to parse the scope key. */
  _projectPath: string;
  _scopeName: string;
}

/** A held canUseTool promise awaiting a user decision. */
interface PendingGate {
  kind: 'approval' | 'question' | 'plan';
  resolve: (r: PermissionResult) => void;
  input: Record<string, unknown>;
  scopeKey: string;
  projectPath: string;
  scope: string;
}

// Use the SDK's SDKUserMessage type for the input channel
type SdkUserInputMessage = SDKUserMessage;

// ─── resolveClaudePath ────────────────────────────────────────────────────────

/**
 * Locate the user's installed `claude` executable.
 *
 * CRITICAL for the packaged app: a Finder-launched GUI app inherits a minimal
 * `process.env.PATH` (`/usr/bin:/bin:/usr/sbin:/sbin`) that does NOT include the
 * user's `claude` install (~/.claude/local, homebrew, nvm, volta, …). If we
 * return undefined here, the SDK falls back to its bundled native binary, whose
 * default resolution points *inside* `app.asar` — a file, not a directory — so
 * `child_process.spawn` throws `spawn ENOTDIR` synchronously on every turn.
 *
 * To avoid that we scan the *enriched* login-shell PATH (same source the CLI
 * backend uses via `spawnEnv()`), plus a set of well-known absolute install
 * locations as a belt-and-suspenders fallback. Returns the first absolute path
 * found, or undefined (SDK uses its bundled runtime when the option is omitted).
 */
export function resolveClaudePath(): string | undefined {
  const isWin = process.platform === 'win32';
  const sep = isWin ? ';' : ':';
  const bin = isWin ? 'claude.exe' : 'claude';

  // Prefer the enriched login-shell PATH over the raw (possibly stripped) one.
  const pathEnv = enrichedEnv().PATH ?? process.env.PATH ?? '';
  const dirs = pathEnv.split(sep).filter(Boolean);

  // Well-known install locations, checked after PATH. On non-Windows only.
  if (!isWin) {
    const home = os.homedir();
    dirs.push(
      path.join(home, '.claude', 'local'),
      path.join(home, '.local', 'bin'),
      path.join(home, '.volta', 'bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
    );
  }

  for (const dir of dirs) {
    const candidate = path.join(dir, bin);
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

/** Append actionable hints to known failure shapes (missing binary, auth). */
function friendlyError(text: string): string {
  if (/ENOTDIR|ENOENT/.test(text)) {
    return `${text}\n\nClaude Code executable not found. Install the Claude CLI or make sure \`claude\` is on your PATH, then retry.`;
  }
  if (/not logged in|invalid api key|authentication/i.test(text)) {
    return `${text}\n\nClaude may not be logged in — run \`claude\` in a terminal to authenticate, then retry.`;
  }
  return text;
}

/** API image-block support: only these media types are accepted by the API. */
type ApiImageMediaType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
const API_IMAGE_TYPES = new Set<ApiImageMediaType>(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const isApiImageMediaType = (value: string): value is ApiImageMediaType => API_IMAGE_TYPES.has(value as ApiImageMediaType);
/** Max bytes we inline as base64 (API limit is ~5MB per image). */
const MAX_INLINE_IMAGE_BYTES = 4_500_000;

type UserContent = SDKUserMessage['message']['content'];

/**
 * Build the user-message content. Attached images become real base64 image
 * content blocks (the SDK accepts full MessageParam content) so the model sees
 * them immediately instead of having to Read a `[Attached image: …]` path ref.
 * Unsupported types / oversized / unreadable files fall back to the path ref.
 */
function buildUserContent(message: string, imagePaths?: string[]): UserContent {
  if (!imagePaths || imagePaths.length === 0) return message;

  const blocks: Exclude<UserContent, string> = [];
  const refs: string[] = [];
  for (const p of imagePaths) {
    try {
      const mediaType = mimeForImagePath(p);
      if (isImagePath(p) && isApiImageMediaType(mediaType)) {
        const buf = fs.readFileSync(p);
        if (buf.length <= MAX_INLINE_IMAGE_BYTES) {
          blocks.push({ type: 'image', source: { type: 'base64', media_type: mediaType, data: buf.toString('base64') } });
          continue;
        }
      }
    } catch { /* unreadable — fall through to the path ref */ }
    refs.push(`[Attached image: ${p}]`);
  }

  const text = refs.length > 0 ? `${refs.join('\n')}\n\n${message}` : message;
  if (blocks.length === 0) return text;
  return [...blocks, { type: 'text', text }];
}

/** CLI-parity command derivation for approval cards (claude.ts:507-514). */
function deriveCommand(input: Record<string, unknown>): string {
  return (input.command as string)
    || (input.file_path as string)
    || (input.path as string)
    || (input.pattern as string)
    || (input.url as string)
    || (input.query as string)
    || (Object.values(input).find((v) => typeof v === 'string' && v.length > 0) as string)
    || JSON.stringify(input);
}

// ─── Injectable deps ──────────────────────────────────────────────────────────

/** OS-notification hooks (injectable for tests). */
export interface SdkNotify {
  approval(workspaceName: string, toolName: string, command: string): void;
  question(workspaceName: string, question: string): void;
  planReview(workspaceName: string): void;
  completion(
    projectPath: string,
    info: { provider: string; duration?: number; turns?: number; cost?: number; summary?: string },
    /** Diagnostics only (devlog): call site + turn state behind this decision. */
    ctx?: Record<string, unknown>,
  ): void;
}

const defaultNotify: SdkNotify = {
  approval: (wsName, toolName, command) => {
    const win = getMainWin();
    if (win) notifyApproval(win, wsName, toolName, command);
  },
  question: (wsName, question) => {
    const win = getMainWin();
    if (win) notifyQuestion(win, wsName, question);
  },
  planReview: (wsName) => {
    const win = getMainWin();
    if (win) notifyPlanReview(win, wsName);
  },
  completion: (projectPath, info, ctx) => {
    const win = getMainWin();
    if (win) notifyCompletion(win, projectPath, info, ctx);
  },
};

export interface SdkBackendDeps {
  /** Override the SDK's `query` function (for tests). */
  queryFn?: typeof QueryFn;
  /** Where to send claude:message payloads. Default: real ipc / remoteBus. */
  emit?: (payload: Record<string, unknown>) => void;
  /** Where to send background-task snapshots (claude:backgroundTasks). */
  emitTasks?: (payload: BackgroundTasksPayload) => void;
  /** How to resolve the claude executable path. Default: PATH scan. */
  resolveClaudePath?: () => string | undefined;
  /** OS notification hooks. Default: notify.ts against the registered main window. */
  notify?: SdkNotify;
  /**
   * Build the in-process SAI chat MCP server for a given workspace.
   * Called for every session. If omitted or returns undefined
   * (e.g. the renderer round-trip hasn't been registered yet), no MCP server
   * is attached for that session.
   */
  buildChatMcpServer?: (workspace: string) => McpSdkServerConfigWithInstance | undefined;
  /**
   * Where to broadcast plan rate-limit windows fetched from the runtime's
   * get_usage control request. Default: usage.ts publishUsage (the same
   * usage:update channel the OAuth poller feeds).
   */
  publishUsage?: (data: Record<string, unknown>) => void;
  /**
   * Read a naturally-ended turn's closing text for follow-up intent. Never
   * awaited in the drain loop. Default: the Haiku CLI judge — but only when
   * queryFn is NOT injected; with a fake queryFn (tests) the default is null
   * (no judge) so tests never spawn `claude`.
   */
  judgeFollowUp?: ((finalText: string) => Promise<FollowUpVerdict | null>) | null;
  /**
   * Lazy MCP registry: wraps eligible stdio servers in on-demand proxies and
   * owns their children per chat scope. Default: the process-wide registry —
   * but only when queryFn is NOT injected; with a fake queryFn (tests) the
   * default is null (servers pass through, no proxies, no probes).
   */
  lazyMcp?: SdkLazyMcp | null;
}

type SdkLazyMcp = Pick<LazyMcpRegistry, 'lazify' | 'releaseScope' | 'releaseProject' | 'releaseAll'>;

/**
 * Lazy-required: lazyMcp/index builds the process-wide registry from electron's
 * `app.getPath('userData')`, so it is only loaded when a session needs it; where
 * that fails (tests without electron) lazy MCP is simply off.
 */
function defaultLazyMcp(): SdkLazyMcp | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('../lazyMcp').getLazyMcpRegistry();
  } catch { return null; /* electron unavailable (tests) */ }
}

/** Managed/user MCP policy is set — never wrap (the CLI doesn't filter sdk servers). */
function lazyMcpBlocked(): boolean {
  return lazyBlockedByPolicy((p) => {
    try { return JSON.parse(fs.readFileSync(p, 'utf-8')); } catch { return undefined; }
  }, os.homedir());
}

/** Lazy-required so tests (node env, electron absent) never load usage.ts. */
function defaultPublishUsage(data: Record<string, unknown>): void {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('../usage').publishUsage(data);
  } catch { /* electron unavailable (tests) */ }
}

/** Min gap between get_usage control requests across all scopes — the data is
 *  account-level, so one fetch serves every workspace; the 60s OAuth poller
 *  covers idle periods. */
const USAGE_FETCH_MIN_INTERVAL_MS = 30_000;

// ─── SdkBackend ───────────────────────────────────────────────────────────────

export class SdkBackend implements ClaudeBackend {
  private readonly sessions = new Map<string, ScopeSession>();
  /** Remembered session IDs for the next send after setSessionId */
  private readonly pendingResume = new Map<string, string>();
  /** Per-scope pending cwd/appendSystemPrompt set by start() */
  private readonly scopeMeta = new Map<string, { cwd: string; appendSystemPrompt?: string }>();
  /** Held canUseTool promises (approvals, questions, plan reviews) keyed by toolUseId */
  private readonly pendingGates = new Map<string, PendingGate>();

  private readonly queryFn: typeof QueryFn;
  private readonly _emit: (payload: Record<string, unknown>) => void;
  private readonly _emitTasks: (payload: BackgroundTasksPayload) => void;
  private readonly _resolveClaudePath: () => string | undefined;
  private readonly _notify: SdkNotify;
  private readonly _buildChatMcpServer?: (workspace: string) => McpSdkServerConfigWithInstance | undefined;
  private readonly _publishUsage: (data: Record<string, unknown>) => void;
  private readonly _judgeFollowUp: ((finalText: string) => Promise<FollowUpVerdict | null>) | null;
  /** undefined = not resolved yet (the singleton is fetched on first use). */
  private _lazyMcp: SdkLazyMcp | null | undefined;
  private idleSweepTimer: ReturnType<typeof setInterval> | null = null;
  /** Epoch ms of the last get_usage control request (all scopes). */
  private lastUsageFetchAt = 0;
  /** Clock seam — tests drive wait deadlines without sleeping. */
  _nowForTest: (() => number) | null = null;
  private _now(): number { return this._nowForTest ? this._nowForTest() : Date.now(); }

  private get lazyMcp(): SdkLazyMcp | null {
    if (this._lazyMcp === undefined) this._lazyMcp = defaultLazyMcp();
    return this._lazyMcp;
  }

  /** The chat scope ended: stop its lazy MCP children. Fire-and-forget. */
  private _releaseLazyScope(scopeKey: string): void {
    try {
      this.lazyMcp?.releaseScope(scopeKey).catch(() => { /* best effort */ });
    } catch { /* never breaks teardown */ }
  }

  constructor(deps?: SdkBackendDeps) {
    if (deps?.queryFn) {
      this.queryFn = deps.queryFn;
    } else {
      // Lazy-load real SDK to avoid hard dependency during tests
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      this.queryFn = require('@anthropic-ai/claude-agent-sdk').query;
    }

    this._emit = deps?.emit ?? defaultEmit;
    this._emitTasks = deps?.emitTasks ?? ((p) => emitBackgroundTasks(p));
    this._resolveClaudePath = deps?.resolveClaudePath ?? resolveClaudePath;
    this._notify = deps?.notify ?? defaultNotify;
    this._buildChatMcpServer = deps?.buildChatMcpServer;
    this._publishUsage = deps?.publishUsage ?? defaultPublishUsage;
    if (deps?.judgeFollowUp !== undefined) {
      this._judgeFollowUp = deps.judgeFollowUp;
    } else if (deps?.queryFn === undefined) {
      this._judgeFollowUp = (text) => judgeFollowUp(text, makeCliJudgeRunner(this._resolveClaudePath()));
    } else {
      this._judgeFollowUp = null;
    }
    if (deps?.lazyMcp !== undefined) this._lazyMcp = deps.lazyMcp;
    else if (deps?.queryFn !== undefined) this._lazyMcp = null;
    this._startIdleSweep();
  }

  // ─── start ─────────────────────────────────────────────────────────────────

  start(args: StartArgs): { slashCommands: SlashCommandInfo[] } {
    const { projectPath, scope, scopeCwd, metaPreamble } = args;
    const scopeKey = toScopeKey(projectPath, scope);
    const cwd = scopeCwd ?? projectPath;
    this.scopeMeta.set(scopeKey, { cwd, appendSystemPrompt: metaPreamble });
    // Register with the workspace registry — the titlebar dropdown lists only
    // registered-active workspaces (CLI parity: startImpl's getOrCreate).
    try { getOrCreateWorkspace(projectPath); } catch { /* workspace registry unavailable (tests) */ }

    const cached = readCachedSlashCommands(projectPath);
    // A workspace opened for the first time has nothing cached, and the SDK
    // only reports its commands once a query exists. Spin one up now so the
    // slash menu is populated before the first turn instead of after it.
    if (cached.length === 0) this._warmForCommands(scopeKey, projectPath, scope);
    return { slashCommands: cached };
  }

  /** Create a query with no input pending, solely so supportedCommands() can
   *  answer. Skipped when a session already exists, when one is waiting to be
   *  resumed (the warm session would swallow that resume id), or when the
   *  query cannot be created at all. */
  private _warmForCommands(scopeKey: string, projectPath: string, scope: string | undefined): void {
    if (this.sessions.has(scopeKey) || this.pendingResume.has(scopeKey)) return;
    try {
      const session = this._createSession(scopeKey, projectPath, scope, {});
      session.warm = true;
    } catch { /* SDK unavailable — the list stays empty until the first turn */ }
  }

  // ─── live MCP control ──────────────────────────────────────────────────────

  /** Live Query for the MCP panel's control calls. With `create`, spins up a
   *  session for a scope that has none — resuming a pending conversation if
   *  there is one (then it is a real session, not warm, so the resume id
   *  survives a later config respawn). */
  getLiveQuery(projectPath: string, scope: string | undefined, opts: { create: boolean }): unknown | null {
    const scopeKey = toScopeKey(projectPath, scope);
    const existing = this.sessions.get(scopeKey);
    if (existing) return existing.query;
    if (!opts.create) return null;
    return this._spawnLive(scopeKey, projectPath, scope, {});
  }

  /** MCP config changed on disk (panel add/edit/remove/enable). The SDK can't
   *  hot-swap file-sourced servers — setMcpServers replaces ALL dynamic
   *  servers, SAI's in-process ones included — so every live session (each
   *  loads the project .mcp.json via settingSources; only `projectPath`'s
   *  with `projectOnly`, for a project .mcp.json edit) is flagged and
   *  resume-respawns on its next send that finds it idle. The panel's own
   *  scope restarts right away when idle, so the panel reflects the edit
   *  without waiting for a turn — unless `restart: false` (a sign-in is
   *  running in that session's OAuth listener); then it just stays stale. */
  markMcpStale(projectPath: string, scope?: string, opts: { restart?: boolean; projectOnly?: boolean } = {}): void {
    for (const s of this.sessions.values()) {
      if (!opts.projectOnly || s._projectPath === projectPath) s.mcpStale = true;
    }
    if (opts.restart === false) return;
    const scopeKey = toScopeKey(projectPath, scope);
    const session = this.sessions.get(scopeKey);
    if (!session || this._isBusyForMcpRestart(session)) return;
    if (session.sessionId && !session.warm) this.pendingResume.set(scopeKey, session.sessionId);
    this._followUpOnQueryClose(session, scopeKey);
    session.query.close();
    this.sessions.delete(scopeKey);
    this._retireTaskDetails(session);
    const { permMode, effort, model } = session.config;
    this._spawnLive(scopeKey, projectPath, scope, { permMode, effort: effort || undefined, model: model || undefined });
  }

  /** Create a session nobody has sent to yet. Warm unless it consumed a
   *  pending resume. Null when the query cannot be created. */
  private _spawnLive(
    scopeKey: string,
    projectPath: string,
    scope: string | undefined,
    queryArgs: { permMode?: string; effort?: string; model?: string },
  ): unknown | null {
    const resuming = this.pendingResume.has(scopeKey);
    try {
      const session = this._createSession(scopeKey, projectPath, scope, queryArgs);
      session.warm = !resuming;
      return session.query;
    } catch {
      return null;
    }
  }

  // ─── slash commands ────────────────────────────────────────────────────────

  refreshSlashCommands(projectPath: string, scope?: string): Promise<SlashCommandInfo[]> {
    const session = this.sessions.get(toScopeKey(projectPath, scope));
    if (!session) return Promise.resolve(readCachedSlashCommands(projectPath));
    return this._refreshSupportedCommands(session, projectPath, scope);
  }

  /** Pull the structured list (name + description + argumentHint) from the
   *  live query. This is the only source that carries descriptions — the
   *  `system/init` frame is names-only. */
  private async _refreshSupportedCommands(
    session: ScopeSession,
    projectPath: string,
    scope: string | undefined,
  ): Promise<SlashCommandInfo[]> {
    const q = session.query as { supportedCommands?: () => Promise<unknown> };
    if (typeof q.supportedCommands !== 'function') return readCachedSlashCommands(projectPath);
    try {
      const commands = await q.supportedCommands();
      if (!Array.isArray(commands) || commands.length === 0) return readCachedSlashCommands(projectPath);
      const merged = writeCachedSlashCommands(projectPath, commands);
      this._emit({
        type: 'system', subtype: 'commands_changed', commands: merged,
        projectPath, scope: scope ?? 'chat',
      });
      return merged;
    } catch {
      // Query died or the runtime predates supportedCommands() — cache stands.
      return readCachedSlashCommands(projectPath);
    }
  }

  // ─── send ──────────────────────────────────────────────────────────────────

  send(args: SendArgs): void {
    const { projectPath, message, scope, permMode, effort, model, imagePaths, origin, logged } = args;
    const scopeKey = toScopeKey(projectPath, scope);
    const effectiveScope = scope ?? 'chat';

    // Mirror CLI sendImpl:740-743: clamp permMode by the remote ceiling when origin==='remote'
    const effectivePermMode =
      origin === 'remote'
        ? (clamp(permMode as PermMode | undefined, getRemoteCeiling()) ?? permMode)
        : permMode;

    try {
      // Ensure a session exists for this scope — and that it matches the
      // requested config. The CLI respawned on any permMode/effort/model change
      // (ensureProcess); reusing the old query here silently ignored mid-session
      // model switches and bypass toggles until the scope was idle-swept.
      let session = this.sessions.get(scopeKey);
      const wantConfig = normalizeConfig(effectivePermMode, effort, model);
      // A stale MCP config only respawns an idle session: the flag is armed by
      // an edit elsewhere, so it must never kill a live turn, a pending
      // background resume or a silent /compact — the message goes into the
      // live query and the flag waits for the next idle send.
      let configChanged = !!session && !configEquals(session.config, wantConfig);
      // A waiting MCP sign-in pins the session too: the CLI's OAuth callback
      // listener lives in this query, and a panel/nudge-spawned session (empty
      // settings) always differs from the first send. The settings change is
      // deferred until the sign-in settles — the next idle send still sees
      // the mismatch and respawns. Exception: dropping out of bypass must take
      // effect now, since a bypass session has no permission gate at all.
      if (session && configChanged && isMcpSignInWaiting(projectPath, effectiveScope)
        && !(session.config.permMode === 'bypass' && wantConfig.permMode !== 'bypass')) {
        configChanged = false;
        this._applyModelLive(session, wantConfig.model);
      }
      const mcpRespawn = !!session?.mcpStale && !this._isBusyForMcpRestart(session);
      if (session && (configChanged || mcpRespawn)) {
        this._resolveGatesForScope(scopeKey, 'Session restarted with new settings');
        if (session.mapperState.streaming) {
          // End the in-flight turn in the UI — its result will never arrive.
          // Stamped with turnSeq (the last streaming_start's seq — what the
          // renderer's stale-turn guard expects), NOT activeTurnSeq, which lags
          // after an interrupt and would get this done dropped as stale.
          this._emit({ type: 'done', projectPath, scope: effectiveScope, turnSeq: session.turnSeq });
        }
        // A warm session holds no conversation — resuming its id would just
        // reattach to an empty transcript.
        if (session.sessionId && !session.warm) this.pendingResume.set(scopeKey, session.sessionId);
        // A new user turn is starting: the old indicator clears (not stalls).
        this._clearFollowUp(session);
        session.query.close();
        this.sessions.delete(scopeKey);
        this._retireTaskDetails(session);
        session = undefined;
      }
      if (!session) {
        session = this._createSession(scopeKey, projectPath, scope, { permMode: effectivePermMode, effort, model });
      }
      session.warm = false;

      // A send while gates are held means the user moved on — unblock the query
      // so the queued message can be processed (mirrors CLI clearing awaitingApproval).
      this._resolveGatesForScope(scopeKey, 'The user sent a new message instead of responding to this request.');

      // A new user turn cancels any pending silent-compact suppression.
      session.suppressForward = false;

      this._beginTurn(session, projectPath, effectiveScope);
      session.clearFinishedOnWait = true;
      session.userTurnSeq += 1;
      session.userTurnTaskSettled = false;
      // Workspace auto-suspend watches this clock; without it a workspace with
      // only SDK activity looks quiescent and gets suspended mid-stream. Also
      // re-activates a suspended registry entry so the dropdown flips it back.
      try { getOrCreateWorkspace(projectPath); } catch { /* workspace registry unavailable (tests) */ }

      // Push the user message into the input channel
      session.pushInput({
        type: 'user',
        message: { role: 'user', content: buildUserContent(message, imagePaths) },
        parent_tool_use_id: null,
      });

      // CLI parity (claude.ts:801-808): echo the user's prompt so the desktop
      // transcript shows remote-originated messages and the remote bus mirrors
      // desktop-originated ones.
      this._emit({
        type: 'user_message',
        projectPath,
        scope: effectiveScope,
        text: message,
        origin: origin ?? 'desktop',
        turnSeq: session.turnSeq,
        ...(logged ? { logged: true } : {}),
      });
    } catch (err) {
      // Surface SDK/session-creation failures to the chat instead of silently
      // producing "no thinking, no response" (e.g. the SDK runtime failing to
      // load or spawn). Without this, a synchronous throw from queryFn() in
      // _createSession leaves the renderer with nothing.
      const text = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err);
      // eslint-disable-next-line no-console
      console.error('[SdkBackend.send] failed:', text);
      // Capture the turn BEFORE tearing the session down so the recovery done
      // carries the seq the renderer expects (turnSeq — activeTurnSeq lags after
      // an interrupt and would be dropped as stale). With no session at all,
      // stamp null: the stale-turn guard treats an unknown seq as current, so
      // the recovery done always unsticks the UI.
      const session = this.sessions.get(scopeKey);
      const turnSeq = session?.turnSeq ?? null;
      if (session) this._followUpOnQueryClose(session, scopeKey);
      try { session?.query.close(); } catch { /* already dead */ }
      this.sessions.delete(scopeKey);
      this._retireTaskDetails(session);
      this._emit({ type: 'error', fatal: true, text: `SDK backend error: ${friendlyError(text)}`, projectPath, scope: effectiveScope });
      this._emit({ type: 'done', projectPath, scope: effectiveScope, turnSeq });
    }
  }

  // ─── stopTask ──────────────────────────────────────────────────────────────

  /** Stop ONE background task. Never interrupts the turn; resolves false when
   *  there is no live query, the runtime lacks stopTask, or the call fails. */
  async stopTask(projectPath: string, scope: string | undefined, taskId: string): Promise<boolean> {
    const session = this.sessions.get(toScopeKey(projectPath, scope));
    const query = session?.query;
    if (!query || typeof query.stopTask !== 'function') {
      devlog('claude-sdk', 'stopTask', { scope: scope ?? 'chat', taskId, ok: false, reason: 'no-query' });
      return false;
    }
    try {
      await query.stopTask(taskId);
      devlog('claude-sdk', 'stopTask', { scope: session!._scopeName, taskId, ok: true });
      return true;
    } catch (err) {
      devlog('claude-sdk', 'stopTask', { scope: session!._scopeName, taskId, ok: false, error: err instanceof Error ? err.message : String(err) });
      return false;
    }
  }

  /** A session leaving the map takes its runtime (and its tasks) with it: mark
   *  still-running cards stopped so the sidebar doesn't tick phantoms. */
  private _retireTaskDetails(session: ScopeSession | undefined): void {
    if (!session) return;
    const next = retireRunningTasks(session.taskDetails, this._now());
    if (next === session.taskDetails) return;
    session.taskDetails = next;
    this._emitTaskSnapshot(session);
  }

  private _emitTaskSnapshot(session: ScopeSession): void {
    this._emitTasks({
      projectPath: session._projectPath,
      scope: session._scopeName,
      tasks: visibleTasks(session.taskDetails),
    });
  }

  // ─── interrupt ─────────────────────────────────────────────────────────────

  interrupt(projectPath: string, scope?: string): void {
    const scopeKey = toScopeKey(projectPath, scope);
    const effectiveScope = scope ?? 'chat';
    const session = this.sessions.get(scopeKey);
    if (!session) {
      // No live session (drain died, scope swept, session switched) but the
      // renderer may still believe the scope is streaming — a user Stop must
      // ALWAYS unstick the UI. turnSeq null is treated as current by the
      // renderer's stale-turn guard, so this done can never be dropped.
      this._emit({ type: 'done', projectPath, scope: effectiveScope, turnSeq: null });
      return;
    }

    session.query.interrupt().catch((err) => {
      // eslint-disable-next-line no-console
      console.warn('[SdkBackend.interrupt] interrupt() rejected:', err instanceof Error ? err.message : String(err));
    });

    // Release any held canUseTool promises — a Stop during a pending approval
    // must not leave the query wedged (and the resolver leaked) forever.
    this._resolveGatesForScope(scopeKey, 'Interrupted by user');

    // Clear awaitingInput so a user-Stop on an awaiting scope doesn't leave it
    // permanently un-sweepable (mirrors CLI interruptImpl clearing awaitingApproval).
    session.awaitingInput = false;
    this._resetWaitTracking(session);

    if (session.mapperState.streaming) {
      session.mapperState = { ...session.mapperState, streaming: false };
      session.awaitingInterruptResult = true;
    }
    // CLI parity (claude.ts:823-843): end the turn in the UI immediately and
    // UNCONDITIONALLY — even when the mapper already saw the turn end, the
    // renderer may disagree (a previously dropped turn-end) and Stop is the
    // user's unstick of last resort. Stamped with turnSeq, the seq the
    // renderer's stale-turn guard expects: activeTurnSeq lags after an
    // interrupt/chained send, and a done stamped with the lagging seq is
    // dropped as stale, making Stop a visible no-op. The SDK's own result for
    // the interrupted turn arrives later stamped with the lagging activeTurnSeq
    // and is dropped by the guard; if the interrupt failed and assistant frames
    // keep coming, the mapper re-arms streaming_start (streaming is false),
    // self-healing the UI.
    this._emit({ type: 'done', projectPath, scope: effectiveScope, turnSeq: session.turnSeq });
    // User Stop/Cancel ENDS the follow-up: re-evaluating would show "picking
    // back up…" then a stalled marker for work the user just cancelled.
    this._clearFollowUp(session);
  }

  // ─── reconcileScope ────────────────────────────────────────────────────────

  reconcileScope(projectPath: string, scope?: string): void {
    const scopeKey = toScopeKey(projectPath, scope);
    const effectiveScope = scope ?? 'chat';
    const session = this.sessions.get(scopeKey);
    if (session) {
      // Genuinely mid-turn (or holding a gate / awaiting an interrupt result):
      // the real turn-end will arrive through the drain — do not fabricate one.
      if (session.mapperState.streaming || session.awaitingInput || session.awaitingInterruptResult) return;
      // A background wait that can no longer resume is closed here rather than
      // re-asserted: the 20s reconcile poll is the renderer's other chance to
      // learn the wait is over if the settle timer was lost (sleep/suspend).
      if (session.pendingBackgroundResume && this._closeBackgroundWaitIfDue(scopeKey, this._now())) return;
      // In a wait: re-assert the wait instead of clearing it, so a renderer
      // that lost the original wait done recovers the pill, not a dead chat.
      // Gated on the PILL, not the pin: once the settle window has closed the
      // presentation, the scope stays pinned alive for a late resume but the
      // user has already been told the turn ended — re-asserting a wait here
      // would put the pill back up under a chat that looks finished.
      if (session.backgroundWaitOpen) {
        this._emit({
          type: 'done', projectPath, scope: effectiveScope, turnSeq: null,
          wait: { kind: 'background', resumeInSeconds: null, taskCount: null },
        });
        return;
      }
      if (session.pendingWakeup && (session.wakeupDeadline == null || Date.now() < session.wakeupDeadline)) {
        const remaining = session.wakeupDeadline == null
          ? null
          : Math.max(0, Math.round((session.wakeupDeadline - WAKEUP_GRACE_MS - Date.now()) / 1000));
        this._emit({
          type: 'done', projectPath, scope: effectiveScope, turnSeq: null,
          wait: { kind: 'scheduled', resumeInSeconds: remaining, taskCount: null },
        });
        return;
      }
    }
    // Idle live session, or no session at all (swept / never started / died):
    // the renderer's streaming belief is stale. turnSeq null is treated as
    // current by the stale-turn guard, so this done can never be dropped.
    this._emit({ type: 'done', projectPath, scope: effectiveScope, turnSeq: null });
  }

  // ─── setSessionId ──────────────────────────────────────────────────────────

  setSessionId(projectPath: string, sessionId: string | undefined, scope?: string): void {
    const scopeKey = toScopeKey(projectPath, scope);
    const session = this.sessions.get(scopeKey);
    const currentId = session ? session.sessionId : this.pendingResume.get(scopeKey);
    if (session) {
      // CLI parity (setSessionIdImpl): a busy scope is left untouched. The
      // renderer calls this on every chat select, so tearing down here killed
      // any chat that was streaming in the background the moment the user
      // switched back to it. The live session IS the requested session — its
      // id is stashed for resume when it's closed (sweep/config restart).
      if (this._isBusy(session)) return;
      this._resolveGatesForScope(scopeKey, 'Session switched');
      this._followUpOnQueryClose(session, scopeKey);
      session.query.close();
      this.sessions.delete(scopeKey);
      this._retireTaskDetails(session);
    }
    // A different chat in this scope: its lazy MCP children belong to the old
    // conversation. Re-selecting the same chat keeps them.
    if ((currentId ?? undefined) !== (sessionId ?? undefined)) this._releaseLazyScope(scopeKey);
    if (sessionId) {
      this.pendingResume.set(scopeKey, sessionId);
    } else {
      this.pendingResume.delete(scopeKey);
    }
  }

  /** Mid-turn, blocked on the user, or holding a live wait that only this
   *  query can resume — closing it now would lose work. */
  private _isBusy(session: ScopeSession): boolean {
    return session.mapperState.streaming
      || session.awaitingInput
      || session.awaitingInterruptResult
      || session.pendingBackgroundResume
      || (session.pendingWakeup && (session.wakeupDeadline == null || Date.now() < session.wakeupDeadline))
      || this._followUpHolds(session, this._now());
  }

  /** A pending follow-up (⟳ following / resuming) pins the scope: closing the
   *  query would kill the watcher that will pick the work back up. Same
   *  derivation as _evaluateFollowUp (the 2h cap lives in deriveFollowUpState),
   *  read-only. */
  private _followUpHolds(session: ScopeSession, now: number): boolean {
    const fu = session.followUp;
    if (!fu) return false;
    const wakeAlive = this._followUpWakeAlive(session, now);
    const state = deriveFollowUpState({
      verdict: fu.verdict,
      wakeSourceAlive: wakeAlive,
      queryAlive: true,
      now,
      followingSince: fu.followingSince,
      drainedAt: fu.wakeAlive && !wakeAlive ? now : fu.drainedAt,
    });
    return state === 'following' || state === 'resuming';
  }

  /** Best-effort: run a deferred-respawn turn on the model the user picked.
   *  session.config is left unchanged so the respawn still happens later. */
  private _applyModelLive(session: ScopeSession, model: string): void {
    const q = session.query as { setModel?: (m?: string) => Promise<void> };
    if (!model || model === session.config.model || typeof q.setModel !== 'function') return;
    try { void q.setModel(model).catch(() => { /* respawn applies it once the sign-in settles */ }); } catch { /* same */ }
  }

  /** _isBusy plus an in-flight silent /compact (suppressForward — compact()
   *  never sets streaming) or a waiting MCP sign-in (the CLI's OAuth callback
   *  listener lives in this query), which an MCP-staleness restart must not kill. */
  private _isBusyForMcpRestart(session: ScopeSession): boolean {
    return this._isBusy(session) || session.suppressForward || isMcpSignInWaiting(session._projectPath, session._scopeName);
  }

  // ─── compact ───────────────────────────────────────────────────────────────

  compact(args: CompactArgs): void {
    const { projectPath, scope, permMode, effort, model } = args;
    const scopeKey = toScopeKey(projectPath, scope);
    const effectiveScope = scope ?? 'chat';

    try {
      // Create the session on demand — after an idle-sweep suspension (exactly
      // when context is large enough to need compacting) there is no live
      // session, and a silent no-op here left auto-compact retrying forever.
      let session = this.sessions.get(scopeKey);
      if (!session) {
        session = this._createSession(scopeKey, projectPath, scope, { permMode, effort, model });
      }

      // CLI parity (compactImpl + suppressForward): the compact turn runs
      // SILENTLY — no streaming_start, no forwarded output, no done. Only
      // system frames (compact notification) pass through; the result clears
      // the gate so the next send behaves normally.
      session.suppressForward = true;
      session.lastActivityAt = Date.now();

      // Push the /compact user message into the input channel
      session.pushInput({
        type: 'user',
        message: { role: 'user', content: '/compact' },
        parent_tool_use_id: null,
      });
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      // eslint-disable-next-line no-console
      console.error('[SdkBackend.compact] failed:', text);
      this._emit({ type: 'error', text: `Compact failed: ${friendlyError(text)}`, projectPath, scope: effectiveScope });
      this._emit({ type: 'done', projectPath, scope: effectiveScope, turnSeq: this.sessions.get(scopeKey)?.activeTurnSeq ?? 0 });
    }
  }

  // ─── destroy ───────────────────────────────────────────────────────────────

  destroy(): void {
    if (this.idleSweepTimer) {
      clearInterval(this.idleSweepTimer);
      this.idleSweepTimer = null;
    }
    // Release every held canUseTool promise before closing the queries.
    for (const [toolUseId, gate] of Array.from(this.pendingGates.entries())) {
      this.pendingGates.delete(toolUseId);
      gate.resolve({ behavior: 'deny', message: 'Shutting down' });
    }
    for (const [scopeKey, session] of this.sessions) {
      this._followUpOnQueryClose(session, scopeKey);
      session.heldToolUses.clear();
      if (session.backgroundWaitTimer) {
        clearTimeout(session.backgroundWaitTimer);
        session.backgroundWaitTimer = null;
      }
      session.query.close();
    }
    this.sessions.clear();
    try {
      this.lazyMcp?.releaseAll().catch(() => { /* best effort */ });
    } catch { /* never breaks shutdown */ }
  }

  // ─── Approvals / questions / plan reviews ──────────────────────────────────

  approve(a: ApproveArgs): Promise<import('./types').ApproveResult> {
    const { projectPath, toolUseId, approved, modifiedCommand, scope } = a;
    const effectiveScope = scope ?? 'chat';
    const gate = this.pendingGates.get(toolUseId);
    if (gate && gate.kind === 'approval') {
      this._releaseGate(toolUseId, gate);
      if (approved) {
        const result: PermissionResult = { behavior: 'allow' };
        if (modifiedCommand !== undefined) {
          // Merge, don't replace — clobbering non-command fields (description,
          // timeout, …) breaks tools whose input carries more than the command.
          result.updatedInput = { ...gate.input, command: modifiedCommand };
        }
        gate.resolve(result);
      } else {
        gate.resolve({ behavior: 'deny', message: 'User denied tool use' });
      }
      // CLI parity: clear the approval card / titlebar approval state everywhere.
      this._emit({ type: 'approval_resolved', projectPath, scope: effectiveScope });
      return Promise.resolve(true);
    }
    // Not a pending SDK approval — delegate to the CLI impl, which also owns
    // Gemini approvals (they route through the same claude:approve IPC).
    return approveImpl(projectPath, toolUseId, approved, modifiedCommand, scope)
      .then((result) => result === undefined ? false : result);
  }

  answerQuestion(a: AnswerQuestionArgs): Promise<boolean> {
    const { projectPath, toolUseId, answers, scope } = a;
    const effectiveScope = scope ?? 'chat';

    const gate = this.pendingGates.get(toolUseId);
    if (gate && gate.kind === 'question') {
      // Mark the card answered in the UI immediately (parity with CLI)
      this._emit({ type: 'question_answered', projectPath, scope: effectiveScope, toolUseId, answers });
      this._releaseGate(toolUseId, gate);
      // Deny with the answers as the message: the model receives them as the
      // tool result in the SAME turn — no placeholder "dismissed" chatter, no
      // extra user turn.
      gate.resolve({
        behavior: 'deny',
        message: `The user answered via the UI:\n${JSON.stringify(answers, null, 2)}\nProceed based on these answers; do not re-ask the same question(s).`,
      });
      return Promise.resolve(true);
    }

    // Bypass-mode fallback: no gate was held (canUseTool absent), the tool
    // auto-ran with a placeholder result — inject a corrective user message.
    const session = this.sessions.get(toScopeKey(projectPath, scope));
    if (!session) return Promise.resolve(false);

    session.awaitingInput = false;
    this._emit({ type: 'question_answered', projectPath, scope: effectiveScope, toolUseId, answers });

    const content = `[AskUserQuestion answers for tool call ${toolUseId}]\nThe user picked the following answers (the earlier placeholder tool_result for this tool call should be disregarded):\n${JSON.stringify(answers, null, 2)}`;
    session.pushInput({
      type: 'user',
      message: { role: 'user', content },
      parent_tool_use_id: null,
    });

    return Promise.resolve(true);
  }

  answerPlanReview(a: AnswerPlanArgs): Promise<boolean> {
    const { projectPath, toolUseId, approved, scope } = a;
    const effectiveScope = scope ?? 'chat';

    const gate = this.pendingGates.get(toolUseId);
    if (gate && gate.kind === 'plan') {
      this._emit({ type: 'plan_review_answered', projectPath, scope: effectiveScope, toolUseId, approved });
      this._releaseGate(toolUseId, gate);
      if (approved) {
        gate.resolve({ behavior: 'allow', updatedInput: gate.input });
      } else {
        gate.resolve({
          behavior: 'deny',
          message: 'The user rejected the plan. Revise it based on their feedback or ask clarifying questions before proceeding — do not start implementing.',
        });
      }
      return Promise.resolve(true);
    }

    // Bypass-mode fallback: inject a corrective user message.
    const session = this.sessions.get(toScopeKey(projectPath, scope));
    if (!session) return Promise.resolve(false);

    session.awaitingInput = false;
    this._emit({ type: 'plan_review_answered', projectPath, scope: effectiveScope, toolUseId, approved });

    const content = approved
      ? `[ExitPlanMode result for tool call ${toolUseId}]\nPlan approved — proceed.`
      : `[ExitPlanMode result for tool call ${toolUseId}]\nPlan rejected.`;
    session.pushInput({
      type: 'user',
      message: { role: 'user', content },
      parent_tool_use_id: null,
    });

    return Promise.resolve(true);
  }

  alwaysAllow(projectPath: string, toolPattern: string) {
    return alwaysAllowImpl(projectPath, toolPattern);
  }
  generateCommitMessage(cwd: string, provider?: string) {
    return generateCommitMessageImpl(cwd, provider);
  }
  generateTitle(cwd: string, userMessage: string, provider?: string) {
    return generateTitleImpl(cwd, userMessage, provider);
  }
  getModels() {
    return getAvailableClaudeModels();
  }

  // ─── Private ───────────────────────────────────────────────────────────────

  /**
   * Start a new logical turn on a session: emit the pre-emptive `done` for an
   * interrupted in-flight turn (CLI protocol, claude.ts:771-788), bump turnSeq,
   * and emit streaming_start.
   *
   * The interrupt case deliberately leaves `activeTurnSeq` LAGGING at the old
   * turn: when the superseded turn's `result` eventually drains it is stamped
   * with the old seq and the renderer's stale-turn guard drops it — instead of
   * it killing the new turn's thinking animation. The drain converges
   * activeTurnSeq back to turnSeq when that result is processed.
   */
  private _beginTurn(session: ScopeSession, projectPath: string, effectiveScope: string): void {
    // A turn is superseded either while visibly streaming, or after an
    // interrupt whose runtime result hasn't drained yet — both must leave
    // activeTurnSeq lagging so the old turn's result is stale-droppable.
    const wasInterrupt = session.mapperState.streaming || session.awaitingInterruptResult;
    if (session.mapperState.streaming) {
      this._emit({ type: 'done', projectPath, scope: effectiveScope, turnSeq: session.turnSeq });
    }

    session.turnSeq += 1;
    if (!wasInterrupt) {
      session.activeTurnSeq = session.turnSeq;
    }
    // Interrupt case: activeTurnSeq stays at the old value until the old turn's
    // result drains and the drain loop updates it to session.turnSeq.
    session.mapperState = { ...session.mapperState, streaming: true };
    session.lastActivityAt = Date.now();
    session.awaitingInput = false;
    this._resetWaitTracking(session);
    this._clearFollowUp(session);

    devlog('claude-sdk', 'beginTurn', {
      projectPath,
      scope: effectiveScope,
      wasInterrupt,
      turnSeq: session.turnSeq,
      activeTurnSeq: session.activeTurnSeq,
      awaitingInterruptResult: session.awaitingInterruptResult,
      pendingBackgroundResume: session.pendingBackgroundResume,
    });

    this._emit({
      type: 'streaming_start',
      projectPath,
      scope: effectiveScope,
      sessionId: session.sessionId ?? null,
      turnSeq: session.turnSeq,
    });
  }

  /** Clear per-turn wait tracking (mirrors claude.ts emitStreamingStart). */
  private _resetWaitTracking(session: ScopeSession): void {
    session.sawSchedulingTool = false;
    session.sawBackgroundLaunch = false;
    session.sawAsyncLaunchResult = false;
    session.sawTaskSettled = false;
    session.stopBackgroundTaskCount = null;
    session.wakeupResumeInSeconds = null;
    session.pendingWakeup = false;
    session.pendingBackgroundResume = false;
    session.backgroundWaitOpen = false;
    session.backgroundSettleAt = null;
    session.wakeupDeadline = null;
    if (session.backgroundWaitTimer) {
      clearTimeout(session.backgroundWaitTimer);
      session.backgroundWaitTimer = null;
    }
    // liveTasks is NOT cleared: background work legitimately spans turns, and
    // the resume turn is exactly when the ledger still matters.
  }

  /** Remove a gate's bookkeeping (heldToolUses / awaitingInput). Caller resolves. */
  private _releaseGate(toolUseId: string, gate: PendingGate): void {
    this.pendingGates.delete(toolUseId);
    const session = this.sessions.get(gate.scopeKey);
    if (session) {
      session.heldToolUses.delete(toolUseId);
      if (session.heldToolUses.size === 0) session.awaitingInput = false;
    }
  }

  /** Deny-resolve every held gate for a scope (interrupt / new send / teardown). */
  private _resolveGatesForScope(scopeKey: string, message: string): void {
    for (const [toolUseId, gate] of Array.from(this.pendingGates.entries())) {
      if (gate.scopeKey !== scopeKey) continue;
      this._releaseGate(toolUseId, gate);
      gate.resolve({ behavior: 'deny', message });
      if (gate.kind === 'approval') {
        this._emit({ type: 'approval_resolved', projectPath: gate.projectPath, scope: gate.scope });
      }
    }
  }

  private _createSession(
    scopeKey: string,
    projectPath: string,
    scope: string | undefined,
    queryArgs: { permMode?: string; effort?: string; model?: string },
  ): ScopeSession {
    const meta = this.scopeMeta.get(scopeKey);
    const cwd = meta?.cwd ?? projectPath;
    const appendSystemPrompt = meta?.appendSystemPrompt;

    // Check for a pending resume session ID
    const resumeId = this.pendingResume.get(scopeKey);
    this.pendingResume.delete(scopeKey);

    // Build canUseTool callback (only when not bypass)
    const isBypass = queryArgs.permMode === 'bypass';
    const canUseTool = isBypass ? undefined : this._buildCanUseTool(projectPath, scope);

    // Every session gets the in-process SAI tool MCP server + the render/github
    // nudges.
    let mcpServers: Record<string, McpServerConfig> | undefined;
    const server = this._buildChatMcpServer?.(cwd);
    if (server) {
      mcpServers = { sai: server };
    }
    const nudges = [CHAT_RENDER_NUDGE, CHAT_GITHUB_WATCH_NUDGE, CHAT_TASK_CARDS_NUDGE, CHAT_CANVAS_TOOL_NUDGE];
    const existing = appendSystemPrompt && appendSystemPrompt.trim() ? [appendSystemPrompt] : [];
    const chatAppendSystemPrompt = [...nudges, ...existing].join('\n\n');

    // ~/.claude.json servers (minus the disabled list) + installed plugins —
    // the same external surface the CLI path forwards. mcpConfigPath entries
    // are an explicit override, so they win over .claude.json on collision.
    // Lazy MCP: eligible stdio servers (plugin ones included, via takeover)
    // become in-process proxies that start the real server on first use.
    // Policy-restricted setups turn it fully off — no takeover, no wrapping.
    let plugins: SdkPluginConfig[] | undefined;
    const lazyMcp = this.lazyMcp;
    const lazyEnabled = lazyMcp !== null && !lazyMcpBlocked();
    const alwaysRunningSetting = readSaiSetting('mcpAlwaysRunning');
    const alwaysRunning: ReadonlySet<string> = new Set(
      Array.isArray(alwaysRunningSetting) ? alwaysRunningSetting.filter((n): n is string => typeof n === 'string') : [],
    );
    const external = loadExternalMcpForSdk(undefined, lazyEnabled ? { alwaysRunning } : undefined);
    const overrideServers = parseUserMcpConfigPaths(
      readSaiSetting('mcpConfigPath'),
      (p) => fs.readFileSync(p, 'utf-8'),
    );
    let userServers: Record<string, unknown> = { ...external.servers, ...overrideServers };
    const effectiveScope = scope ?? 'chat';
    // One spawn env for the session and its lazily-started MCP servers (the
    // CLI would have handed its own env to those servers): enriched PATH,
    // NODE_OPTIONS cap, SUDO_ASKPASS and the load-guard scope tag. Probes are
    // shared across chats, so they get the env without the tag.
    const probeEnv = spawnEnv() as Record<string, string | undefined>;
    const sessionEnv = withScopeTag(probeEnv, { provider: 'claude', projectPath, scope: effectiveScope });
    // Exactly once per session, with the complete map: lazify stops any of the
    // scope's proxies whose server is no longer in it.
    if (lazyMcp) {
      try {
        userServers = lazyMcp.lazify({
          scopeKey,
          projectPath,
          scope: effectiveScope,
          cwd,
          alwaysRunning,
          enabled: lazyEnabled,
          baseEnv: sessionEnv,
          probeEnv,
        }, userServers);
      } catch (err) {
        // A lazy-MCP bug must never cost the chat its session: run unwrapped.
        devlog('lazyMcp', 'lazifyFailed', { scopeKey, error: err instanceof Error ? err.message : String(err) });
      }
    }
    if (Object.keys(userServers).length > 0) {
      mcpServers = { ...userServers as Record<string, McpServerConfig>, ...(mcpServers ?? {}) }; // SAI's `sai` key wins on collision
    }
    if (external.plugins.length > 0) {
      plugins = external.plugins;
    }

    // Stop hook: stash the runtime's in-flight background-task ledger so the
    // result-frame wait classification can tell "done" from "paused waiting
    // for background work" (the hook runs before the result frame drains).
    // Undefined background_tasks (older runtime) stays null — no signal, the
    // per-turn launch sniffing decides alone. Never blocks the stop.
    const stopHook = async (hookInput: Record<string, unknown>) => {
      const s = this.sessions.get(scopeKey);
      if (s) {
        // LIVE entries only. background_tasks is documented as in-flight work,
        // but status is a free-form string: a settled entry counted here opens
        // a background wait for a task that is already over, and nothing can
        // then revoke it (the resume it waits for was already delivered).
        const tasks = (hookInput as { background_tasks?: unknown }).background_tasks;
        s.stopBackgroundTaskCount = countLiveBackgroundTasks(tasks);
      }
      return {};
    };

    // Sudo gate. Null broker = service disabled (Windows/init failure).
    const sudoBroker = getSudoBroker();
    const sudoHook = sudoBroker
      ? buildSudoPreToolUseHook({
          projectPath,
          scope: effectiveScope,
          ensureUnlocked: (a) => sudoBroker.ensureUnlocked(a),
          cancelPromptForScope: (s) => sudoBroker.cancelPromptForScope(s),
        })
      : undefined;

    const options = buildSdkOptions({
      permMode: queryArgs.permMode,
      effort: queryArgs.effort,
      model: queryArgs.model,
      cwd,
      sessionId: resumeId,
      claudeExecutablePath: this._resolveClaudePath(),
      appendSystemPrompt: chatAppendSystemPrompt,
      canUseTool,
      mcpServers,
      plugins,
      env: sessionEnv,
      stderr: (data: string) => {
        const text = data.toString().trim();
        if (text) {
          this._emit({ type: 'error', text, projectPath, scope: effectiveScope });
        }
      },
      // Feature settings (also part of the session config compare, so toggling
      // any of them resume-respawns the session on the next send).
      thinkingSummarized: readSaiSetting('claudeShowReasoning') === true,
      maxBudgetUsd: Number(readSaiSetting('claudeMaxBudgetUsd')) || undefined,
      oneMContext: readSaiSetting('claude1MContext') === true,
      promptSuggestions: true,
      agentProgressSummaries: readSaiSetting('claudeAgentProgressSummaries') !== false,
      stopHook,
      preToolUseHook: sudoHook,
      // Load-guard notes for this scope (the hook reads the guard lazily; {} on non-linux).
      loadGuardHook: buildLoadGuardHook('claude', projectPath, effectiveScope),
    });

    // Build an async-iterable input channel (push-based queue)
    const inputQueue: SdkUserInputMessage[] = [];
    let inputResolve: (() => void) | null = null;
    let inputClosed = false;

    // SINGLE-CONSUMER: this iterable must be iterated exactly once (the drain loop).
    // A second [Symbol.asyncIterator]() call would share inputResolve and strand the first iterator.
    const inputIterable: AsyncIterable<SdkUserInputMessage> = {
      [Symbol.asyncIterator]() {
        return {
          async next() {
            while (true) {
              if (inputQueue.length > 0) {
                return { value: inputQueue.shift()!, done: false as const };
              }
              if (inputClosed) {
                return { value: undefined as any, done: true as const };
              }
              await new Promise<void>((res) => { inputResolve = res; });
            }
          },
          async return() {
            inputClosed = true;
            inputResolve?.();
            return { value: undefined as any, done: true as const };
          },
        };
      },
    };

    function pushInput(msg: SdkUserInputMessage) {
      inputQueue.push(msg);
      const res = inputResolve;
      inputResolve = null;
      res?.();
    }

    const queryResult = this.queryFn({ prompt: inputIterable, options });

    const session: ScopeSession = {
      query: queryResult,
      pushInput,
      turnSeq: 0,
      activeTurnSeq: 0,
      sessionId: resumeId,
      mapperState: { streaming: false, sessionIdSeen: false },
      cwd,
      appendSystemPrompt,
      lastActivityAt: Date.now(),
      awaitingInput: false,
      suppressForward: false,
      awaitingInterruptResult: false,
      config: normalizeConfig(queryArgs.permMode, queryArgs.effort, queryArgs.model),
      gated: !!canUseTool,
      heldToolUses: new Set(),
      sawSchedulingTool: false,
      sawBackgroundLaunch: false,
      sawAsyncLaunchResult: false,
      stopBackgroundTaskCount: null,
      wakeupResumeInSeconds: null,
      pendingWakeup: false,
      pendingBackgroundResume: false,
      wakeupDeadline: null,
      liveTasks: new Map(),
      liveTaskTypes: new Map(),
      taskDetails: new Map(),
      clearFinishedOnWait: false,
      sawTaskSettled: false,
      sawTaskFrames: false,
      lastTaskEventAt: Date.now(),
      backgroundWaitOpen: false,
      backgroundSettleAt: null,
      backgroundWaitTimer: null,
      userTurnSeq: 0,
      liveTaskUserTurn: new Map(),
      followUpTaskIds: new Set(),
      userTurnTaskSettled: false,
      followUp: null,
      _projectPath: projectPath,
      _scopeName: scope ?? 'chat',
    };

    this.sessions.set(scopeKey, session);
    this._startDrain(session, projectPath, scope);
    void this._refreshSupportedCommands(session, projectPath, scope);

    return session;
  }

  private _buildCanUseTool(projectPath: string, scope: string | undefined) {
    const effectiveScope = scope ?? 'chat';
    const scopeKey = toScopeKey(projectPath, scope);
    const wsName = projectPath.split(/[\\/]/).filter(Boolean).pop() || projectPath;

    return (toolName: string, input: Record<string, unknown>, opts: { toolUseID: string; [key: string]: unknown }): Promise<PermissionResult> => {
      const toolUseId = opts.toolUseID;
      // sai_task is display-only bookkeeping for the task rail, and sai_canvas
      // only touches .sai/canvas (user edits it clobbers are restored): never
      // gate them behind an approval card or mark the scope as awaiting input.
      if (toolName === 'mcp__sai__sai_task' || toolName === 'mcp__sai__sai_canvas') {
        return Promise.resolve({ behavior: 'allow', updatedInput: input });
      }
      const session = this.sessions.get(scopeKey);
      if (session) session.awaitingInput = true;

      // AskUserQuestion / ExitPlanMode are NOT tool approvals — they have their
      // own question/plan cards. Hold the promise until the user responds so the
      // model cannot proceed past an unanswered question or an unapproved plan
      // (previously these were auto-allowed, making plan approval decorative).
      if (toolName === 'AskUserQuestion') {
        const questions = Array.isArray(input.questions) ? (input.questions as Array<Record<string, unknown>>) : [];
        const question = (questions[0]?.question as string | undefined) ?? 'The agent is waiting for your answer.';
        this._emit({ type: 'question_needed', projectPath, scope: effectiveScope, toolUseId, question });
        this._notify.question(wsName, question);
        return new Promise<PermissionResult>((resolve) => {
          this.pendingGates.set(toolUseId, { kind: 'question', resolve, input, scopeKey, projectPath, scope: effectiveScope });
          session?.heldToolUses.add(toolUseId);
        });
      }

      if (toolName === 'ExitPlanMode') {
        this._emit({
          type: 'plan_review_needed',
          projectPath,
          scope: effectiveScope,
          toolUseId,
          plan: (input.plan as string | undefined) ?? '',
          planFilePath: (input.planFilePath as string | undefined) ?? '',
        });
        this._notify.planReview(wsName);
        return new Promise<PermissionResult>((resolve) => {
          this.pendingGates.set(toolUseId, { kind: 'plan', resolve, input, scopeKey, projectPath, scope: effectiveScope });
          session?.heldToolUses.add(toolUseId);
        });
      }

      // Regular tool approval. CLI-parity command/description so approval cards
      // for Write/Edit/WebFetch/… show their target, not just Bash commands.
      const command = deriveCommand(input);
      const description = (input.description as string | undefined) || '';
      this._emit({
        type: 'approval_needed',
        projectPath,
        scope: effectiveScope,
        toolName,
        toolUseId,
        command,
        description,
        input,
      });
      this._notify.approval(wsName, toolName, command);
      return new Promise<PermissionResult>((resolve) => {
        this.pendingGates.set(toolUseId, { kind: 'approval', resolve, input, scopeKey, projectPath, scope: effectiveScope });
        session?.heldToolUses.add(toolUseId);
      });
    };
  }

  // ─── Background-task ledger ────────────────────────────────────────────────

  /** Fold one system task_* frame into the session's live-task ledger. */
  private _trackTaskFrame(session: ScopeSession, m: Record<string, unknown>, scopeKey: string): void {
    // Display-only detail for the sidebar; independent of the ledger below.
    const nextDetails = foldBackgroundTaskFrame(session.taskDetails, m, this._now());
    if (nextDetails !== session.taskDetails) {
      session.taskDetails = nextDetails;
      this._emitTaskSnapshot(session);
    }
    session.sawTaskFrames = true;
    session.lastTaskEventAt = Date.now();
    const id = typeof m.task_id === 'string' ? m.task_id : null;
    const before = session.liveTasks.size;
    if (id) {
      switch (m.subtype) {
        case 'task_started':
          session.liveTasks.set(id, 'running');
          session.liveTaskUserTurn.set(id, session.userTurnSeq);
          if (typeof m.task_type === 'string') session.liveTaskTypes.set(id, m.task_type);
          break;
        case 'task_progress':
          if (!session.liveTasks.has(id)) {
            session.liveTasks.set(id, 'running');
            // First sighting: stamp it like a task_started so it can count as
            // a current-turn wake source.
            if (!session.liveTaskUserTurn.has(id)) session.liveTaskUserTurn.set(id, session.userTurnSeq);
          }
          break;
        case 'task_updated': {
          const status = (m.patch as { status?: unknown } | undefined)?.status;
          if (isTerminalTaskStatus(status)) {
            this._settleTaskForFollowUp(session, id);
            session.liveTasks.delete(id);
            session.liveTaskTypes.delete(id);
            session.liveTaskUserTurn.delete(id);
            session.followUpTaskIds.delete(id);
            session.sawTaskSettled = true;
          } else if (typeof status === 'string') session.liveTasks.set(id, status);
          break;
        }
        case 'task_notification':
          // Always terminal ('completed' | 'failed' | 'stopped').
          this._settleTaskForFollowUp(session, id);
          session.liveTasks.delete(id);
          session.liveTaskTypes.delete(id);
          session.liveTaskUserTurn.delete(id);
          session.followUpTaskIds.delete(id);
          session.sawTaskSettled = true;
          break;
      }
    }
    // The ledger is the whole basis of the wait decision, so log every fold:
    // "why did the ledger read empty while a subagent was still running" is not
    // answerable after the fact without this.
    devlog('claude-sdk', 'taskFrame', {
      scope: session._scopeName,
      subtype: typeof m.subtype === 'string' ? m.subtype : null,
      taskId: id,
      taskType: typeof m.task_type === 'string' ? m.task_type : null,
      status: typeof m.status === 'string' ? m.status : (m.patch as { status?: unknown } | undefined)?.status ?? null,
      live: session.liveTasks.size,
      wasLive: before,
      pendingBackgroundResume: session.pendingBackgroundResume,
      turnSeq: session.turnSeq,
    });
    this._armBackgroundWaitCheck(session, scopeKey);
    if (session.followUp) this._evaluateFollowUp(session, scopeKey);
  }

  /** Schedule the next background-wait check: the settle window while the pill
   *  is still up over a drained ledger, otherwise the idle backstop that
   *  releases the keep-alive pin. Cheap and idempotent — safe to call on every
   *  task frame, and each frame pushes the backstop out because lastTaskEventAt
   *  just moved. */
  private _armBackgroundWaitCheck(session: ScopeSession, scopeKey: string): void {
    if (!session.pendingBackgroundResume) return;
    // Only a SIGHTED ledger can say the work is over. With no task frames at
    // all we know nothing, so the pill rides the backstop with the pin.
    const drained = session.backgroundWaitOpen && session.sawTaskFrames && session.liveTasks.size === 0;
    session.backgroundSettleAt = drained ? (session.backgroundSettleAt ?? Date.now()) : null;
    if (session.backgroundWaitTimer) clearTimeout(session.backgroundWaitTimer);
    const delay = drained ? BACKGROUND_WAIT_SETTLE_MS + 500 : BACKGROUND_WAIT_IDLE_MS + 500;
    session.backgroundWaitTimer = setTimeout(() => {
      session.backgroundWaitTimer = null;
      this._closeBackgroundWaitIfDue(scopeKey, Date.now());
    }, delay);
    session.backgroundWaitTimer.unref?.();
  }

  /**
   * Advance a background wait toward closure. The wait is TWO things on two
   * clocks, and collapsing them into one flag caused a regression in each
   * direction (see tests 67-69):
   *
   *   1. The PRESENTATION — the waiting pill, and the withheld turn-end
   *      notification. Closed once the live ledger has been drained for
   *      BACKGROUND_WAIT_SETTLE_MS (or at the backstop, if the ledger is
   *      blind and never drained visibly). A drained ledger is exactly what a
   *      genuinely finished turn looks like, and measured over 896 waits that
   *      is ~91% of them, so making the user stare at a fake "waiting on
   *      background" pill until the 10-minute backstop — with no completion
   *      notification the whole time — is wrong far more often than it is right.
   *
   *   2. The PIN — pendingBackgroundResume, the only flag holding the scope in
   *      isWorkspaceBusy, _sweepOnce and setSessionId's busy-guard. Released
   *      ONLY at the idle backstop. The runtime can resume the turn only while
   *      this query is alive, and the other ~9% resume a median 56s (p75 105s,
   *      max 6291s) after the drain. Releasing the pin on the settle clock let
   *      a chat switch, workspace suspend or idle sweep close the query in that
   *      gap and kill the pending resume for good — the "says it's done and
   *      never comes back online" bug.
   *
   * Split this way, the failure mode in each direction is survivable: a turn
   * that resumes late gets its pill back in a session that is still alive,
   * and a turn that is really over is reported as over within seconds.
   * A genuinely running task keeps emitting task frames, which push both
   * clocks out, so it is never cut off however long it runs. Returns true if
   * anything closed.
   */
  private _closeBackgroundWaitIfDue(scopeKey: string, now: number): boolean {
    const session = this.sessions.get(scopeKey);
    if (!session || !session.pendingBackgroundResume) return false;
    // A turn is running again — the resume arrived, nothing to close.
    if (session.mapperState.streaming || session.awaitingInput) return false;

    const idleMs = now - session.lastTaskEventAt;
    const abandoned = idleMs >= BACKGROUND_WAIT_IDLE_MS;
    const settled = session.backgroundSettleAt != null
      && now - session.backgroundSettleAt >= BACKGROUND_WAIT_SETTLE_MS;
    if (!settled && !abandoned) return false;

    let closed = false;

    // ── Stage 1: the turn ends for the user ────────────────────────────────
    if (session.backgroundWaitOpen) {
      devlog('claude-sdk', 'backgroundWait.close', {
        scope: session._scopeName,
        stage: 'presentation',
        idleMs,
        settled,
        abandoned,
        liveTasks: session.liveTasks.size,
        sawTaskFrames: session.sawTaskFrames,
        turnSeq: session.turnSeq,
      });
      session.backgroundWaitOpen = false;
      session.backgroundSettleAt = null;
      closed = true;
      // turnSeq null: treated as "current" by the renderer's stale-turn guard,
      // so this can never be dropped — same unstick contract as interrupt().
      this._emit({
        type: 'done',
        projectPath: session._projectPath,
        scope: session._scopeName,
        turnSeq: null,
      });
      // This close IS the turn end for the user — the runtime never sent one,
      // so the result path's notification never fired. No duration/turns/cost:
      // there is no result frame to read.
      this._notify.completion(session._projectPath, { provider: 'Claude' }, {
        site: 'closeBackgroundWait',
        scope: session._scopeName,
        turnSeq: session.turnSeq,
        activeTurnSeq: session.activeTurnSeq,
        settled,
        abandoned,
      });
    }

    // ── Stage 2: the session stops being held open ─────────────────────────
    if (abandoned) {
      devlog('claude-sdk', 'backgroundWait.close', {
        scope: session._scopeName,
        stage: 'pin',
        idleMs,
        liveTasks: session.liveTasks.size,
        turnSeq: session.turnSeq,
      });
      session.pendingBackgroundResume = false;
      session.backgroundSettleAt = null;
      if (session.backgroundWaitTimer) {
        clearTimeout(session.backgroundWaitTimer);
        session.backgroundWaitTimer = null;
      }
      closed = true;
    } else if (closed) {
      // Pill down, pin still held: re-arm on the backstop clock so the pin is
      // eventually released even if no further task frame ever arrives.
      this._armBackgroundWaitCheck(session, scopeKey);
    }

    return closed;
  }

  private _startDrain(session: ScopeSession, projectPath: string, scope: string | undefined): void {
    const effectiveScope = scope ?? 'chat';
    const scopeKey = toScopeKey(projectPath, scope);

    const drain = async () => {
      try {
        for await (const m of session.query) {
          session.lastActivityAt = Date.now();
          if (m?.type === 'system' && m?.subtype === 'init' && Array.isArray(m?.slash_commands)) {
            // Names only — writeCachedSlashCommands keeps any descriptions a
            // supportedCommands() refresh already recorded for these names.
            writeCachedSlashCommands(projectPath, m.slash_commands as string[]);
          }
          // Live MCP/plugin status for the sidebar (SDK-only capability — the
          // CLI never reports per-server connection state).
          if (m?.type === 'system' && m?.subtype === 'init' && Array.isArray(m?.mcp_servers)) {
            recordMcpRuntimeStatus(projectPath, effectiveScope, m.mcp_servers as Array<{ name?: string; status?: string }>);
            const win = getMainWin();
            if (win && !win.isDestroyed()) win.webContents.send('mcp:runtime-status', getMcpRuntimeStatus(projectPath, effectiveScope));
            notifyMcpInitFrame(projectPath, effectiveScope);
          }
          // Mid-session command-list changes (skills discovered dynamically):
          // REPLACE the cache — supportedCommands() never reflects these.
          if (m?.type === 'system' && m?.subtype === 'commands_changed' && Array.isArray(m?.commands)) {
            if (m.commands.length > 0) writeCachedSlashCommands(projectPath, m.commands);
          }

          // Background-task lifecycle. These frames are the runtime's own truth
          // about work that outlives a turn; they are what lets a background
          // wait END without a resume.
          if (m?.type === 'system' && typeof m?.subtype === 'string' && m.subtype.startsWith('task_')) {
            this._trackTaskFrame(session, m, scopeKey);
          }

          // Track the freshest session ID for resume — the runtime can rotate it
          // (e.g. post-compact), and the sweep stashes whatever is stored here.
          if (m?.session_id) {
            session.sessionId = m.session_id as string;
          }

          // Silent turn (compact): mirror the CLI's suppressForward — drop all
          // forwarding except system frames; the result closes the gate without
          // emitting result/done (the turn never appeared in the UI).
          if (session.suppressForward) {
            if (m?.type === 'result') {
              session.suppressForward = false;
              session.mapperState = { ...session.mapperState, streaming: false };
              session.activeTurnSeq = session.turnSeq;
              continue;
            }
            if (m?.type === 'system') {
              this._emit({ ...m, projectPath, scope: effectiveScope });
            }
            continue;
          }

          const wasStreaming = session.mapperState.streaming;
          // A turn the user already superseded (sent again mid-stream, or
          // interrupted): activeTurnSeq lags behind turnSeq until this result
          // drains. `wasStreaming` then belongs to the NEW turn, so reading it
          // as "the turn the user was watching ended" fired the completion
          // notification while the chat was still thinking on the fresh message.
          const superseded =
            session.activeTurnSeq !== session.turnSeq || session.awaitingInterruptResult;
          // Snapshot for diagnostics: both fields are mutated (converged) below
          // before the notify decision is logged.
          const supersededFrom = {
            activeTurnSeq: session.activeTurnSeq,
            turnSeq: session.turnSeq,
            awaitingInterruptResult: session.awaitingInterruptResult,
          };

          // Classify WHY a turn ended before mapping: a background yield or a
          // scheduled wakeup is a wait, not a real completion (claude.ts:538-552).
          let wait: WaitMeta | undefined;
          if (m?.type === 'result') {
            wait = classifyTurnEnd({
              terminalReason: m.terminal_reason,
              sawSchedulingTool: session.sawSchedulingTool,
              sawBackgroundLaunch: session.sawBackgroundLaunch,
              sawAsyncLaunchResult: session.sawAsyncLaunchResult,
              sawTaskSettled: session.sawTaskSettled,
              wakeupResumeInSeconds: session.wakeupResumeInSeconds,
              // The Stop hook's ledger (stashed just before this frame) is the
              // authoritative in-flight count; result-frame background_tasks is
              // the fallback for runtimes that ever attach it there.
              taskCount: session.stopBackgroundTaskCount
                ?? countLiveBackgroundTasks(m.background_tasks),
            });
            // Only background shells still running (dev server, watcher): the
            // turn is over for the user, so present it as a plain end — the
            // notification fires now — while the pin below still keeps the
            // query alive for a shell that finishes and resumes the turn.
            const shellsOnly = wait.kind === 'background' && onlyShellTasksLive(
              session.liveTasks.keys(), session.liveTaskTypes, wait.taskCount,
            );
            session.pendingWakeup = wait.kind === 'scheduled';
            session.pendingBackgroundResume = wait.kind === 'background';
            if (shellsOnly) wait = { kind: 'none', resumeInSeconds: null, taskCount: wait.taskCount };
            session.backgroundWaitOpen = wait.kind === 'background';
            if (wait.kind === 'background' && session.clearFinishedOnWait) {
              // Display only: the first wait of a user turn starts the
              // sidebar's Finished list fresh (resume turns keep it).
              session.clearFinishedOnWait = false;
              session.taskDetails = clearFinishedTasks(session.taskDetails);
              this._emitTaskSnapshot(session);
            }
            session.backgroundSettleAt = null;
            session.wakeupDeadline = (wait.kind === 'scheduled' && typeof wait.resumeInSeconds === 'number')
              ? Date.now() + wait.resumeInSeconds * 1000 + WAKEUP_GRACE_MS
              : null;
            if (session.pendingBackgroundResume) {
              // The wait opens now; the backstop clock runs from here even if
              // no task frame ever arrives.
              session.lastTaskEventAt = Date.now();
              this._armBackgroundWaitCheck(session, scopeKey);
            }
          }

          const { emits, state } = mapSdkMessage(m, session.mapperState);
          session.mapperState = state;

          // Capture the raw SDK message to inspect for special tool_use blocks
          const rawMsg = m;

          // A result that produced no assistant turns AND no text is a
          // continuation boundary, not a completion: the runtime ends the turn
          // and the same scope resumes ~1s later (the mapper sees an assistant
          // frame and re-arms via streaming_start above). Live devlog evidence
          // 2026-08-25: every spurious "has finished" carried num_turns 0 + an
          // empty result and resumed within 0.66-0.94s, while all 22 real
          // completions had turns >= 1 and real summary text. turnSeq guards
          // cannot catch this — the resumed turn does not exist yet when the
          // result lands, so nothing looks superseded.
          const producedNothing =
            rawMsg?.type === 'result'
            && (rawMsg.num_turns ?? 0) === 0
            && !String(rawMsg.result ?? '').trim();

          for (const e of emits) {
            if (e.type === 'streaming_start') {
              // Re-arm: the mapper saw an assistant frame (or a stream_event
              // message_start) while streaming=false — a resumed turn.
              session.turnSeq += 1;
              session.activeTurnSeq = session.turnSeq;
              this._resetWaitTracking(session);
              // An autonomous resume is a new turn too: ⟳/⚠ clears.
              this._clearFollowUp(session);
              this._emit({ ...e, projectPath, scope: effectiveScope, sessionId: session.sessionId ?? null, turnSeq: session.turnSeq });
            } else if (e.type === 'result' || e.type === 'done') {
              this._emit({ ...e, projectPath, scope: effectiveScope, turnSeq: session.activeTurnSeq, ...(wait ? { wait } : {}), ...(producedNothing ? { continuation: true } : {}) });
            } else {
              this._emit({ ...e, projectPath, scope: effectiveScope });
            }
          }

          if (rawMsg?.type === 'result') {
            // The old turn drained: converge activeTurnSeq onto the latest send's
            // turnSeq (it lags during an interrupt — see _beginTurn), and clear
            // the interrupt marker — this result was the one it waited for.
            session.activeTurnSeq = session.turnSeq;
            session.awaitingInterruptResult = false;
            // Accurate context meter: ask the runtime for its real per-category
            // context accounting (fire-and-forget; renderer falls back to the
            // usage-sum estimate when absent).
            const q = session.query as unknown as { getContextUsage?: () => Promise<any> };
            if (typeof q.getContextUsage === 'function') {
              q.getContextUsage().then((u) => {
                if (u && typeof u.totalTokens === 'number' && typeof u.maxTokens === 'number') {
                  this._emit({
                    type: 'context_usage',
                    projectPath,
                    scope: effectiveScope,
                    totalTokens: u.totalTokens,
                    maxTokens: u.maxTokens,
                    percentage: u.percentage,
                    model: u.model,
                    categories: u.categories,
                  });
                }
              }).catch(() => { /* control request unavailable — estimate stands */ });
            }
            // Plan rate-limit windows: ask the runtime for the structured
            // /usage data and feed it to the same usage:update channel the
            // OAuth poller uses, so the bars are fresh right after each turn.
            // Throttled globally — the data is account-level, not per-scope.
            // The method name is the SDK's own experimental marker; guard the
            // call so an SDK that renames/removes it degrades to poller-only.
            const uq = session.query as unknown as {
              usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?: () => Promise<any>;
            };
            if (
              typeof uq.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET === 'function'
              && Date.now() - this.lastUsageFetchAt >= USAGE_FETCH_MIN_INTERVAL_MS
            ) {
              this.lastUsageFetchAt = Date.now();
              uq.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET().then((u) => {
                if (u && u.rate_limits_available === true && u.rate_limits && typeof u.rate_limits === 'object') {
                  this._publishUsage(u.rate_limits as Record<string, unknown>);
                }
              }).catch(() => { /* API-key session or older runtime — poller stands */ });
            }
            // Only notify on a genuine completion — waits stay silent.
            devlog('claude-sdk', 'turnEnd.decide', {
              projectPath,
              scope: effectiveScope,
              wasStreaming,
              superseded,
              producedNothing,
              waitKind: wait?.kind ?? null,
              turnSeq: session.turnSeq,
              supersededFrom,
              willNotify: Boolean(wasStreaming && !superseded && !producedNothing && wait?.kind === 'none'),
            });
            if (wasStreaming && !superseded && !producedNothing && wait?.kind === 'none') {
              const info = {
                provider: 'Claude',
                duration: rawMsg.duration_ms as number | undefined,
                turns: rawMsg.num_turns as number | undefined,
                cost: rawMsg.total_cost_usd as number | undefined,
                summary: rawMsg.result as string | undefined,
              };
              // Re-check at fire time: the user can send again inside the delay,
              // and a notification for a turn that is thinking again is noise.
              const notifiedTurnSeq = session.turnSeq;
              setTimeout(() => {
                const live = this.sessions.get(scopeKey);
                if (live && (live.turnSeq !== notifiedTurnSeq || live.mapperState.streaming)) {
                  devlog('claude-sdk', 'turnEnd.recheck.dropped', {
                    projectPath,
                    scope: effectiveScope,
                    notifiedTurnSeq,
                    liveTurnSeq: live.turnSeq,
                    liveStreaming: live.mapperState.streaming,
                  });
                  return;
                }
                this._notify.completion(projectPath, info, {
                  site: 'turnEnd',
                  scope: effectiveScope,
                  notifiedTurnSeq,
                  liveTurnSeq: live?.turnSeq ?? null,
                  liveStreaming: live?.mapperState.streaming ?? null,
                  sessionGone: !live,
                });
              }, 500);
            }
            // Follow-up judge: natural ends only, fire-and-forget — never
            // awaited here and never able to throw into the drain.
            const naturalEnd = rawMsg.subtype === 'success'
              && !rawMsg.is_error
              && (rawMsg.terminal_reason === 'completed' || rawMsg.terminal_reason == null)
              && !superseded
              && !producedNothing;
            if (naturalEnd) this._runFollowUpJudge(session, scopeKey, String(rawMsg.result ?? ''));
          }

          // Async-launch tool_results: the runtime can background a launch the
          // INPUT never asked for (Agent with no run_in_background flag came
          // back "Async agent launched successfully." in a live transcript), so
          // the result text is a launch signal the tool_use sniff below misses.
          if (rawMsg?.type === 'user' && Array.isArray(rawMsg?.message?.content)) {
            for (const block of rawMsg.message.content as Array<Record<string, unknown>>) {
              if (block.type === 'tool_result' && isAsyncLaunchResult(block.content)) {
                session.sawAsyncLaunchResult = true;
              }
            }
          }

          // Inspect assistant tool_use blocks: scheduling-tool tracking (wait
          // classification) always; question/plan cards only for UNGATED
          // sessions (bypass) — gated sessions emit those from
          // canUseTool, where the promise hold actually blocks the model.
          if (rawMsg?.type === 'assistant' && Array.isArray(rawMsg?.message?.content)) {
            for (const block of rawMsg.message.content as Array<Record<string, unknown>>) {
              if (block.type !== 'tool_use') continue;

              const blockName = block.name as string;
              if (isSchedulingTool(blockName)) {
                session.sawSchedulingTool = true;
                const delay = (block.input as Record<string, unknown> | undefined)?.delaySeconds;
                if (blockName === 'ScheduleWakeup' && typeof delay === 'number') {
                  session.wakeupResumeInSeconds = delay;
                }
              }
              if (isBackgroundLaunch(blockName, block.input)) {
                session.sawBackgroundLaunch = true;
              }

              if (session.gated) continue;

              if (blockName === 'AskUserQuestion') {
                const input = (block.input ?? {}) as Record<string, unknown>;
                const questions = Array.isArray(input.questions) ? input.questions as Array<Record<string, unknown>> : [];
                const question = (questions[0]?.question as string | undefined) ?? 'The agent is waiting for your answer.';
                const s = this.sessions.get(scopeKey);
                if (s) s.awaitingInput = true;
                this._emit({
                  type: 'question_needed',
                  projectPath,
                  scope: effectiveScope,
                  toolUseId: block.id as string,
                  question,
                });
                this._notify.question(projectPath.split(/[\\/]/).filter(Boolean).pop() || projectPath, question);
              } else if (blockName === 'ExitPlanMode') {
                const input = (block.input ?? {}) as Record<string, unknown>;
                const s = this.sessions.get(scopeKey);
                if (s) s.awaitingInput = true;
                this._emit({
                  type: 'plan_review_needed',
                  projectPath,
                  scope: effectiveScope,
                  toolUseId: block.id as string,
                  plan: (input.plan as string | undefined) ?? '',
                  planFilePath: (input.planFilePath as string | undefined) ?? '',
                });
                this._notify.planReview(projectPath.split(/[\\/]/).filter(Boolean).pop() || projectPath);
              }
            }
          }
        }
      } catch (err) {
        const text = err instanceof Error ? err.message : String(err);
        // fatal: marks the crash as a failure — without the flag a dead drain
        // reads as a clean completion.
        // done stamped with turnSeq (renderer-expected seq), not activeTurnSeq —
        // a crash right after an interrupt/chained send would otherwise emit a
        // lagging seq the stale-turn guard drops, stranding the thinking
        // animation with the session gone (so Stop couldn't recover it either).
        // Only while this session still owns the scope (same check as finally):
        // after a suspend/kill/restart the teardown already ended the turn, and a
        // replacement session restarts turnSeq — a stale done here could falsely
        // end its turn 1.
        if (this.sessions.get(scopeKey) === session) {
          this._emit({ type: 'error', fatal: true, text: friendlyError(text), projectPath, scope: effectiveScope });
          this._emit({ type: 'done', projectPath, scope: effectiveScope, turnSeq: session.turnSeq });
        }
        session.mapperState = { ...session.mapperState, streaming: false };
      } finally {
        // Release any gates still held by this scope — a closed query can never
        // deliver the tool result, and the resolver would leak forever.
        this._resolveGatesForScope(scopeKey, 'Session ended');
        // Remove the dead session only if it hasn't been replaced by a newer one
        // (e.g. setSessionId may have already deleted+recreated it)
        if (this.sessions.get(scopeKey) === session) {
          // A drain that ENDS while the turn is still visibly streaming (the
          // runtime subprocess exited without a result frame) can never deliver
          // its turn-end — without this the renderer streams forever and the
          // follow-up Stop finds no session. Teardown paths that already emitted
          // their own done (suspend, config restart, sweep, setSessionId) delete
          // the session from the map first, so this only fires for unexpected
          // drain deaths.
          if (session.mapperState.streaming) {
            this._emit({ type: 'done', projectPath, scope: effectiveScope, turnSeq: session.turnSeq });
          }
          this._followUpOnQueryClose(session, scopeKey);
          this.sessions.delete(scopeKey);
          this._retireTaskDetails(session);
        }
      }
    };

    void drain();
  }

  // ─── Workspace suspend integration ─────────────────────────────────────────

  /** Close every live session for a workspace (dropdown Suspend/Close and the
   *  auto-suspend timer, via workspace.ts backend hooks). Session ids are
   *  stashed so the conversation resumes on the next send. */
  suspendWorkspace(projectPath: string): void {
    for (const [scopeKey, session] of this.sessions) {
      if (session._projectPath !== projectPath) continue;
      this._resolveGatesForScope(scopeKey, 'Workspace suspended');
      if (session.mapperState.streaming) {
        // End the in-flight turn in the UI — its result will never arrive.
        // turnSeq, not activeTurnSeq: the lagging seq gets dropped as stale.
        this._emit({ type: 'done', projectPath, scope: session._scopeName, turnSeq: session.turnSeq });
      }
      this._dropBackgroundWait(session);
      this._followUpOnQueryClose(session, scopeKey);
      if (session.sessionId && !session.warm) this.pendingResume.set(scopeKey, session.sessionId);
      session.query.close();
      this.sessions.delete(scopeKey);
      this._retireTaskDetails(session);
    }
    // Every scope of the workspace, including ones whose runtime already died
    // (the drain dropped their session but the registry still holds proxies).
    try {
      this.lazyMcp?.releaseProject(projectPath).catch(() => { /* best effort */ });
    } catch { /* never breaks suspend */ }
  }

  /** Every scope with a live query (one per sessions entry). */
  liveScopes(): Array<{ projectPath: string; scope: string }> {
    return [...this.sessions.values()].map((s) => ({ projectPath: s._projectPath, scope: s._scopeName }));
  }

  /** True when any session for the workspace is mid-turn, blocked on user
   *  input, or sleeping on a live ScheduleWakeup — the auto-suspend timer must
   *  not reap it (workspace.ts isWorkspaceQuiescent can't see SDK sessions). */
  isScopeBusy(projectPath: string, scope?: string): boolean {
    return this.sessions.get(toScopeKey(projectPath, scope))?.mapperState.streaming === true;
  }

  isWorkspaceBusy(projectPath: string): boolean {
    const now = Date.now();
    for (const session of this.sessions.values()) {
      if (session._projectPath !== projectPath) continue;
      if (session.mapperState.streaming || session.awaitingInput) return true;
      // A background wait counts as busy: suspending the workspace closes the
      // query and the finished task can never resume the conversation.
      if (session.pendingBackgroundResume) return true;
      if (session.pendingWakeup && (session.wakeupDeadline == null || now < session.wakeupDeadline)) return true;
      if (this._followUpHolds(session, this._now())) return true;
    }
    return false;
  }

  // ─── Idle sweep ────────────────────────────────────────────────────────────

  /** Run one sweep pass. Exposed for testing with a fake clock. */
  _sweepOnce(now: number): void {
    // Close any background wait whose resume is never coming BEFORE building
    // the records — a closed wait stops pinning the scope as busy.
    for (const scopeKey of Array.from(this.sessions.keys())) {
      this._closeBackgroundWaitIfDue(scopeKey, now);
    }
    // Re-derive follow-ups so a capped hold flips to stalled (and emits) before
    // the scope is judged reapable.
    for (const [scopeKey, s] of this.sessions) {
      if (s.followUp) this._evaluateFollowUp(s, scopeKey);
    }
    const records = Array.from(this.sessions.entries()).map(([, s]) => ({
      workspaceId: s._projectPath,
      scope: s._scopeName,
      lastActivityAt: s.lastActivityAt,
      streaming: s.mapperState.streaming,
      awaitingInput: s.awaitingInput,
      // A scope sleeping on a ScheduleWakeup must not be reaped — closing the
      // query kills the pending wakeup and the agent never resumes. Bounded by
      // the wakeup deadline (+grace) so an abandoned wakeup can't defer forever.
      // Same for a background wait: the runtime resumes the turn only while
      // this query is alive (unbounded — the runtime owns the task's lifetime).
      pendingWakeup: (s.pendingWakeup && (s.wakeupDeadline == null || now < s.wakeupDeadline)) || s.pendingBackgroundResume
        || this._followUpHolds(s, now),
    }));
    sweepIdleScopes({
      now,
      idleMs: IDLE_SCOPE_MS,
      scopes: records,
      stop: (workspaceId, scope) => this.suspendScope(workspaceId, scope),
    });
  }

  /** Suspend one scope: free the SDK runtime, keep the conversation resumable on
   *  the next send. Used by the idle sweep and by the load guard after it killed
   *  the scope's agent process. Never throws. */
  suspendScope(projectPath: string, scope?: string): void {
    try {
      this._emit({ type: 'scope_suspended', projectPath, scope: scope ?? 'chat' });
      // Tear down the session properly (mirrors setSessionId's close+resume-stash).
      // `scope` from the sweep is `_scopeName`, stored as `scope ?? 'chat'`, so the
      // chat scope is the literal string 'chat'; toScopeKey maps both to one key.
      const scopeKey = toScopeKey(projectPath, scope === 'chat' ? undefined : scope);
      // Even with no live session (e.g. its runtime died) the scope's lazy MCP
      // children are ours to stop.
      this._releaseLazyScope(scopeKey);
      const session = this.sessions.get(scopeKey);
      if (!session) return;
      // ⟳ → ⚠ now: the query (and any watcher in it) is about to die.
      this._followUpOnQueryClose(session, scopeKey);
      // Delete first: the drain's finally then sees the session gone and skips
      // its own streaming done (the one below covers it).
      this.sessions.delete(scopeKey);
      this._retireTaskDetails(session);
      if (session.sessionId && !session.warm) this.pendingResume.set(scopeKey, session.sessionId);
      // The sweep only reaches idle scopes; a killed agent may be mid-turn or
      // holding a gate — end the turn and release the gates like suspendWorkspace.
      this._resolveGatesForScope(scopeKey, 'Session ended');
      if (session.mapperState.streaming) {
        this._emit({ type: 'done', projectPath, scope: session._scopeName, turnSeq: session.turnSeq });
      }
      this._dropBackgroundWait(session);
      try { session.query.close(); } catch { /* runtime already gone */ }
    } catch { /* never throws */ }
  }

  /** A background wait can never resume on a closed query: clear its timer and,
   *  if the pill is up, take it down (turnSeq null — never stale-dropped). */
  private _dropBackgroundWait(session: ScopeSession): void {
    if (session.backgroundWaitTimer) {
      clearTimeout(session.backgroundWaitTimer);
      session.backgroundWaitTimer = null;
    }
    if (session.backgroundWaitOpen) {
      session.backgroundWaitOpen = false;
      this._emit({ type: 'done', projectPath: session._projectPath, scope: session._scopeName, turnSeq: null });
    }
  }

  // ─── Follow-up indicator ───────────────────────────────────────────────────

  /** Run the judge on a naturally-ended turn's closing text. The verdict is
   *  dropped if any new turn (user send or autonomous resume — both bump
   *  turnSeq) began, or the session was replaced, before it landed. */
  private _runFollowUpJudge(session: ScopeSession, scopeKey: string, finalText: string): void {
    const judge = this._judgeFollowUp;
    if (!judge) return;
    const turnSeq = session.turnSeq;
    const started = Date.now();
    let pending: Promise<FollowUpVerdict | null>;
    try { pending = Promise.resolve(judge(finalText)); } catch (err) { pending = Promise.reject(err); }
    pending.then((verdict) => {
      if (this.sessions.get(scopeKey) !== session || session.turnSeq !== turnSeq || session.mapperState.streaming) {
        devlog('followupJudge', 'verdict.dropped', {
          scope: session._scopeName, turnSeq, liveTurnSeq: session.turnSeq,
          sessionGone: this.sessions.get(scopeKey) !== session, streaming: session.mapperState.streaming,
        });
        return;
      }
      devlog('followupJudge', 'verdict.applied', {
        scope: session._scopeName, turnSeq, followUp: verdict?.followUp ?? null,
        waitingFor: verdict?.waitingFor ?? null, latencyMs: Date.now() - started,
      });
      if (!verdict?.followUp) return;
      if (session.followUp?.timer) clearTimeout(session.followUp.timer);
      const now = this._now();
      const wakeAlive = this._followUpWakeAlive(session, now);
      // The tasks backing this follow-up stay wake sources past the next send.
      for (const id of session.liveTasks.keys()) {
        if (session.liveTaskUserTurn.get(id) === session.userTurnSeq) session.followUpTaskIds.add(id);
      }
      session.followUp = {
        verdict,
        turnSeq,
        followingSince: null,
        // Work this user turn started already drained and the pin is held: the
        // runtime may have a resume queued, so start in the resume grace. The
        // pin alone is not enough — an older live task (dev server) the Stop
        // hook counts sets it too, and that must read ⚠ at once.
        drainedAt: !wakeAlive && session.pendingBackgroundResume && session.userTurnTaskSettled ? now : null,
        lastEmitted: 'none',
        timer: null,
        wakeAlive,
      };
      this._evaluateFollowUp(session, scopeKey);
    }).catch((err) => {
      devlog('followupJudge', 'error', { scope: session._scopeName, turnSeq, error: err instanceof Error ? err.message : String(err) });
    });
  }

  /** Note a finished task that the current user turn started (follow-up seed). */
  private _settleTaskForFollowUp(session: ScopeSession, id: string): void {
    if (session.liveTasks.has(id) && session.liveTaskUserTurn.get(id) === session.userTurnSeq) {
      session.userTurnTaskSettled = true;
    }
  }

  /** A wake source is a live task started since the user's last message, a
   *  live task an earlier follow-up was already following, or a scheduled
   *  wakeup whose deadline is still ahead. Facts only — never the judge. */
  private _followUpWakeAlive(session: ScopeSession, now: number): boolean {
    for (const id of session.liveTasks.keys()) {
      if (session.liveTaskUserTurn.get(id) === session.userTurnSeq) return true;
      if (session.followUpTaskIds.has(id)) return true;
    }
    return session.pendingWakeup && session.wakeupDeadline != null && now < session.wakeupDeadline;
  }

  /** Recompute the follow-up state from the ledger, emit on change, and arm one
   *  timer for the next deadline (resume grace, hold cap or wakeup lapse).
   *  queryAlive defaults to "this session still owns its scope". Never throws. */
  private _evaluateFollowUp(session: ScopeSession, scopeKey: string, queryAlive?: boolean): void {
    const fu = session.followUp;
    if (!fu) return;
    try {
      const now = this._now();
      const alive = queryAlive ?? this.sessions.get(scopeKey) === session;
      const wakeAlive = alive && this._followUpWakeAlive(session, now);
      if (fu.wakeAlive && !wakeAlive) fu.drainedAt = now;
      fu.wakeAlive = wakeAlive;
      const input: FollowUpInput = {
        verdict: fu.verdict,
        wakeSourceAlive: wakeAlive,
        queryAlive: alive,
        now,
        followingSince: fu.followingSince,
        drainedAt: fu.drainedAt,
      };
      const state = deriveFollowUpState(input);
      if (state === 'following' && fu.followingSince === null) {
        fu.followingSince = now;
        input.followingSince = now;
      }

      if (fu.timer) { clearTimeout(fu.timer); fu.timer = null; }
      if (alive) {
        let deadline = nextFollowUpDeadline(input);
        // nextFollowUpDeadline knows nothing of scheduled wakeups: re-check when
        // the wakeup lapses so ⟳ moves to the resume grace on time.
        if (session.pendingWakeup && session.wakeupDeadline != null && now < session.wakeupDeadline) {
          deadline = deadline == null ? session.wakeupDeadline : Math.min(deadline, session.wakeupDeadline);
        }
        if (deadline != null) {
          fu.timer = setTimeout(() => {
            fu.timer = null;
            if (session.followUp === fu) this._evaluateFollowUp(session, scopeKey);
          }, Math.max(0, deadline - now));
          fu.timer.unref?.();
        }
      }

      if (state !== fu.lastEmitted) this._emitFollowUp(session, fu, state);
    } catch (err) {
      devlog('followupJudge', 'error', { scope: session._scopeName, stage: 'evaluate', error: err instanceof Error ? err.message : String(err) });
    }
  }

  private _emitFollowUp(session: ScopeSession, fu: NonNullable<ScopeSession['followUp']>, state: FollowUpState): void {
    devlog('followupJudge', 'state', {
      scope: session._scopeName, from: fu.lastEmitted, to: state, waitingFor: fu.verdict.waitingFor, turnSeq: fu.turnSeq,
    });
    fu.lastEmitted = state;
    this._emit({
      type: 'followup',
      projectPath: session._projectPath,
      scope: session._scopeName,
      state,
      waitingFor: fu.verdict.waitingFor,
      turnSeq: fu.turnSeq,
    });
  }

  /** A new turn began: drop the indicator, telling the renderer if it showed one. */
  private _clearFollowUp(session: ScopeSession): void {
    const fu = session.followUp;
    if (!fu) return;
    if (fu.timer) { clearTimeout(fu.timer); fu.timer = null; }
    session.followUp = null;
    if (fu.lastEmitted !== 'none') this._emitFollowUp(session, fu, 'none');
  }

  /** The scope's query is closing (suspend, sweep, chat switch, MCP/config
   *  restart, drain death, shutdown): nothing can resume, so ⟳ flips to ⚠ now.
   *  The renderer keeps ⚠; the backend drops the state with the session. */
  private _followUpOnQueryClose(session: ScopeSession, scopeKey: string): void {
    if (!session.followUp) return;
    this._evaluateFollowUp(session, scopeKey, false);
    if (session.followUp?.timer) { clearTimeout(session.followUp.timer); session.followUp.timer = null; }
  }

  private _startIdleSweep(): void {
    if (this.idleSweepTimer) return;
    this.idleSweepTimer = setInterval(() => this._sweepOnce(Date.now()), SWEEP_INTERVAL_MS);
    if (typeof this.idleSweepTimer.unref === 'function') this.idleSweepTimer.unref();
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function toScopeKey(projectPath: string, scope?: string): string {
  return `${projectPath} ${scope ?? 'chat'}`;
}

/** SDK feature settings that require a session respawn to apply. */
function readSdkFeatureKey(): string {
  return [
    readSaiSetting('claudeShowReasoning') === true ? '1' : '0',
    String(Number(readSaiSetting('claudeMaxBudgetUsd')) || 0),
    readSaiSetting('claude1MContext') === true ? '1' : '0',
    readSaiSetting('claudeAgentProgressSummaries') !== false ? '1' : '0',
  ].join('|');
}

/** Same normalization the CLI's ensureProcess used for its respawn check,
 *  plus the SDK feature settings (reasoning display, budget cap, 1M context). */
function normalizeConfig(permMode?: string, effort?: string, model?: string): { permMode: string; effort: string; model: string; features: string } {
  return { permMode: permMode || 'default', effort: effort || '', model: model || '', features: readSdkFeatureKey() };
}

type SessionConfig = ReturnType<typeof normalizeConfig>;

function configEquals(a: SessionConfig, b: SessionConfig): boolean {
  return a.permMode === b.permMode && a.effort === b.effort && a.model === b.model && a.features === b.features;
}

/**
 * Default emit: delegates to claude.ts's emitChatMessage, which targets the
 * REGISTERED main window (mainWin) + the remote bus — the same proven path
 * CliBackend uses. (A previous version sent to BrowserWindow.getAllWindows()[0],
 * which is the wrong window when more than one window exists.)
 */
function defaultEmit(payload: Record<string, unknown>): void {
  emitChatMessage(payload);
}
