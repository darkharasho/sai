export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: number;
  startedAt?: number;
  toolCalls?: ToolCall[];
  images?: string[];
  /** Summarized model reasoning ("Show reasoning" setting; SDK backend only).
   *  Lives on its own transcript row: streams italic while reasoningLive, then
   *  renders as a collapsed expandable disclosure. */
  reasoning?: string;
  /** Transient: the reasoning row is still streaming (italic live style).
   *  Stripped before persistence so history reloads collapsed. */
  reasoningLive?: boolean;
  /** How long the reasoning segment streamed, captured when the live row is
   *  finalized. Drives the settled "Thought for Ns" label. */
  reasoningDurationMs?: number;
  /** Latest estimated thinking-token count for this reasoning segment
   *  (SDK `thinking_tokens` signal), shown on the reasoning card. */
  reasoningTokens?: number;
  /**
   * Snapshots of GitHubWatcherCard state captured at phase transitions so the
   * card resumes from its last-known state when an old chat is reopened. Keyed
   * by url. The payload shape is intentionally untyped here to avoid pulling
   * watcher-internal types into the global ChatMessage interface.
   */
  githubWatchers?: GitHubWatcherSnapshot[];
  durationMs?: number;
  /** Wall-clock time the bubble finished (stamped with durationMs). */
  completedAt?: number;
  error?: {
    title: string;
    status?: number;
    message: string;
    requestId?: string;
    details?: string;
    errorType?: string;
  };
  /** Load-guard chat event (Stopped card / "System load:" note). role 'system',
   *  empty content; never sent to the AI. */
  loadGuard?: LoadGuardChatEvent;
  /**
   * Task-feed tag (batch-scoped `${batchStartedAt}:${taskId}`, see taskTag()).
   * string = filed under that task; null = stamped, belongs to no task;
   * undefined = legacy/unstamped, the task fold derives it. Display-only.
   */
  taskId?: string | null;
}

/** Mirrors electron/services/loadGuard LoadGuardChatEvent; re-declared so types.ts stays electron-free. */
export interface LoadGuardTopUser {
  label: string;
  sizeKb: number;
  owner: 'sai-ai' | 'sai-app' | 'sai-terminal' | 'game' | 'other';
}

export type LoadGuardChatEvent =
  | { kind: 'note'; text: string }
  | { kind: 'killed'; unitKind: 'command' | 'service' | 'agent'; label: string; sizeKb: number; memUsedPct: number; top: LoadGuardTopUser[]; toldAi: string };

export const AI_PROVIDERS = ['claude', 'codex', 'gemini', 'kimi'] as const;
export type AIProvider = (typeof AI_PROVIDERS)[number];
export function isAIProvider(v: unknown): v is AIProvider {
  return typeof v === 'string' && (AI_PROVIDERS as readonly string[]).includes(v);
}

export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type CodexEffort = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';
export interface CodexModelOption {
  id: string;
  name: string;
  supportedReasoningEfforts?: CodexEffort[];
  defaultReasoningEffort?: CodexEffort;
  effectiveContextWindow?: number;
}
// Known CLI aliases plus any account-specific model id (e.g. 'claude-fable-5[1m]')
// surfaced via claude:models — the CLI accepts arbitrary model strings.
export type ModelChoice = 'default' | 'best' | 'sonnet' | 'opus' | 'haiku' | 'sonnet[1m]' | 'opus[1m]' | 'opusplan' | (string & {});

export type ClaudeModelOption = { id: string; label: string; description: string; recommended?: boolean; oneM?: boolean; extra?: boolean };

export interface ChatSession {
  id: string;
  title: string;
  messages: ChatMessage[];
  createdAt: number;
  updatedAt: number;
  aiProvider?: AIProvider;
  claudeSessionId?: string;
  codexSessionId?: string;
  geminiSessionId?: string;
  kimiSessionId?: string;
  pinned?: boolean;
  lastViewedAt?: number;
  /** Stamped when a background turn ends with is_error/error_during_execution.
   *  Cleared when a subsequent turn completes successfully. Drives the
   *  ChatHistorySidebar error indicator. */
  lastTurnErrored?: boolean;
  /** Stamped when the backing Claude scope was reaped by the idle sweep.
   *  Cleared on the next streaming_start (process respawned). Persisted so
   *  the yellow sidebar dot survives app restarts. */
  scopeSuspended?: boolean;
  titleEdited?: boolean;
  messageCount: number;
  projectPath?: string;
}

export interface GitHubWatcherSnapshot {
  url: string;
  kind: 'run';
  phase: 'pending' | 'queued' | 'in_progress' | 'success' | 'failure' | 'cancelled' | 'neutral' | 'error';
  /** ms epoch of when this snapshot was captured — used by the hybrid resume policy. */
  capturedAt: number;
  /** Opaque RunState payload. Kept loose so this type doesn't depend on the card. */
  data: Record<string, unknown>;
}

export interface ToolCall {
  id?: string;
  /** Turn-local identity for providers whose raw tool item IDs restart on each turn. */
  turnSeq?: number;
  type: 'file_edit' | 'terminal_command' | 'file_read' | 'file_search' | 'web_fetch' | 'todo' | 'agent' | 'notebook' | 'question' | 'plan' | 'worktree' | 'skill' | 'schedule' | 'task' | 'mcp' | 'other';
  name: string;
  input: string;
  output?: string;
  /** Output is still arriving; `output` holds the accumulated live transcript. */
  liveOutput?: boolean;
  resultImages?: ToolResultImage[];
  startedAt?: number;
  durationMs?: number;
  /**
   * Task-feed tag (batch-scoped `${batchStartedAt}:${taskId}`, see taskTag()).
   * string = filed under that task; null = stamped, belongs to no task;
   * undefined = legacy/unstamped, the task fold derives it. Display-only.
   */
  taskId?: string | null;
}

export interface ToolResultImage {
  /** Path on disk; the renderer lazily re-reads via window.sai.fsReadFileBase64. Preferred — no bytes stored. */
  filePath?: string;
  /** Inline base64 data URI; used when there is no file to point at (stream-only images). */
  dataUrl?: string;
  /** e.g. "image/png". Optional, informational. */
  mimeType?: string;
}

// Pending* live with the shared chat state (src/lib/chat/types.ts); re-exported here
// so existing imports keep working.
export type { PendingApproval, PendingSudoPrompt, PendingCodexUserInput, PendingCodexMcpElicitation } from './lib/chat/types';

export interface QueuedMessage {
  id: string;
  text: string;
  fullText: string;
  images?: string[];
  attachments?: { images: number; files: number; terminal: boolean };
}

export interface GitFile {
  path: string;
  status: 'modified' | 'added' | 'deleted' | 'renamed';
  staged: boolean;
}

export interface OpenFile {
  path: string;
  viewMode: 'diff' | 'editor';
  // diff mode fields
  file?: GitFile;
  diffMode?: 'unified' | 'split';
  // editor mode fields
  content?: string;
  savedContent?: string;
  isDirty?: boolean;
  diskMtime?: number;
  pendingLine?: number;
  mdPreview?: boolean;
  /** Canvas file (.sai/canvas/*.md) shown as raw Markdown in Monaco instead of the canvas view. */
  canvasSource?: boolean;
}

export interface GitCommit {
  hash: string;
  message: string;
  author: string;
  date: string;
  parents?: string[];
  files: string[];
  aiProvider?: AIProvider;
}

export interface DirEntry {
  name: string;
  path: string;
  type: 'file' | 'directory';
}

export type WorkspaceStatus = 'active' | 'suspended' | 'recent';

export interface TerminalTab {
  uid: number;         // stable unique ID for React keys (never changes)
  id: number;          // PTY id from main process (updated when PTY is created)
  name: string | null; // user-assigned name (null = auto from process)
  order: number;       // display order in tab list (1-based)
}

export interface WorkspaceContext {
  projectPath: string;
  sessions: ChatSession[];
  activeSession: ChatSession;
  openFiles: OpenFile[];
  activeFilePath: string | null;
  terminalIds: number[];
  terminalTabs: TerminalTab[];
  activeTerminalId: number | null;
  status: WorkspaceStatus;
  lastActivity: number;
}

export type MetaWorkspaceProjectStatus = 'ok' | 'unavailable';

export interface MetaWorkspaceProject {
  path: string;            // absolute path on the originating device
  linkName: string;        // basename used inside the synthetic root
  description?: string;    // one-line hint fed to the AI system prompt
}

export interface MetaWorkspace {
  id: string;                          // stable UUID, also used as ~/.sai/meta/<id>
  name: string;                        // display name
  projects: MetaWorkspaceProject[];
  createdAt: number;
  lastActivity: number;
}

export interface MetaWorkspaceListItem extends MetaWorkspace {
  syntheticRoot: string;               // derived per-device, populated by IPC list
}

export interface MetaWorkspaceRuntimeProject extends MetaWorkspaceProject {
  status: MetaWorkspaceProjectStatus;  // derived per-device on activation
}

export interface MetaWorkspaceRuntime {
  meta: MetaWorkspace;
  syntheticRoot: string;               // ~/.sai/meta/<id>/, derived per-device
  projects: MetaWorkspaceRuntimeProject[];
}

export type PluginScope = 'user' | 'project' | 'local' | 'managed';

export interface PluginItem {
  name: string;
  description?: string;
}

export interface PluginInventory {
  skills: PluginItem[];
  commands: PluginItem[];
  agents: PluginItem[];
  hooks: PluginItem[];
  mcpServers: PluginItem[];
  lspServers: PluginItem[];
}

/** An installed plugin, merged across the scopes that apply to the current project. */
export interface Plugin {
  /** `name@marketplace` — what the CLI takes. */
  id: string;
  name: string;
  marketplace: string;
  description: string;
  version: string;
  enabled: boolean;
  scopes: PluginScope[];
  /** Most specific applicable scope; its enabled flag is the effective one. */
  activeScope: PluginScope;
  installPath: string;
  installedAt?: string;
  lastUpdated?: string;
  author?: string;
  homepage?: string;
  inventory: PluginInventory;
  latestVersion?: string;
  updateAvailable: boolean;
}

export interface RegistryPlugin {
  id: string;
  name: string;
  marketplace: string;
  description: string;
  version?: string;
  category?: string;
  author?: string;
  homepage?: string;
  installed: boolean;
}

export type McpSource = 'user' | 'project' | 'plugin' | 'claudeai';

export interface McpServer {
  name: string;
  description?: string;
  transport: 'stdio' | 'sse' | 'streamable-http';
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  enabled: boolean;
  source?: McpSource;
}

export interface McpServerConfig {
  name: string;
  transport: 'stdio' | 'sse' | 'streamable-http';
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  /** Which file to write. Defaults to 'user' (~/.claude.json). */
  source?: 'user' | 'project';
}

export type McpLiveStatus = 'connected' | 'failed' | 'needs-auth' | 'pending' | 'disabled' | 'unknown';

export interface McpLiveServer {
  name: string;
  status: McpLiveStatus;
  error?: string;
  /** SDK config scope: user | project | local | claudeai | managed | dynamic … */
  scope?: string;
  serverInfo?: { name: string; version: string };
  tools?: Array<{ name: string; description?: string }>;
  config?: { type?: string; url?: string };
  /** Lazy-wrapped stdio server state; absent for servers that are not lazy. */
  lazy?: 'sleeping' | 'starting' | 'running';
}

export interface McpAuthState {
  phase: 'waiting' | 'timeout' | 'error';
  authUrl?: string;
  error?: string;
}

export interface McpCapabilities {
  status: boolean;
  reconnect: boolean;
  toggle: boolean;
  authenticate: boolean;
  clearAuth: boolean;
  submitCallbackUrl: boolean;
}

/** Pushed on `mcp:runtime-status` and returned by `mcp:runtimeStatus`. */
export interface McpRuntimePush {
  projectPath: string;
  scope: string;
  servers: Record<string, McpLiveServer>;
  auth: Record<string, McpAuthState>;
}

/** Full snapshot returned by `mcp:status` (adds live-session facts). */
export interface McpLiveSnapshot extends McpRuntimePush {
  /** False when no live session could be obtained (CLI backend, spawn failure). */
  available: boolean;
  capabilities: McpCapabilities;
}

export type McpActionResult = { ok: true } | { ok: false; error: string };
export type McpAuthResult =
  | { ok: true; state: 'already-authorized' }
  | { ok: true; state: 'awaiting-browser'; authUrl: string }
  | { ok: false; error: string };

export interface McpTool {
  name: string;
  description?: string;
  parameters?: string;
}

export interface McpPackage {
  registryType: string;
  identifier: string;
  version?: string;
  transport?: { type: string };
  environmentVariables?: { name: string; description: string; required?: boolean }[];
}

export interface McpRemote {
  type: string;
  url: string;
}

export interface RegistryMcpServer {
  name: string;
  title: string;
  description: string;
  source: string;
  repositoryUrl: string;
  websiteUrl: string;
  iconUrl: string;
  transport: 'stdio' | 'sse' | 'streamable-http';
  version: string;
  installed: boolean;
  packages: McpPackage[];
  remotes: McpRemote[];
}

export interface ConflictHunk {
  index: number;
  ours: string[];
  theirs: string[];
  oursLabel: string;
  theirsLabel: string;
}

export interface StashEntry {
  index: number;
  message: string;
  date: string;
  fileCount: number;
}

export interface RebaseStatus {
  inProgress: boolean;
  onto: string;
}

export interface SaiSearchApi {
  searchRun(args: { rootPath: string; query: SearchQuery; openBuffers: { path: string; content: string }[] }): Promise<SearchResults>;
  searchReplaceFile(args: { filePath: string; edits: { line: number; column: number; length: number; replacement: string }[] }): Promise<void>;
}

/** window.sai.chatlog — the durable per-chat log in main (electron/services/chatlog). */
export interface SaiChatLogApi {
  /** `opts.panel`: the chat panel's own open (kicks the chat's queue drain); reads elsewhere omit it. */
  open(chatId: string, after: number, opts?: { panel?: boolean }): Promise<import('../electron/services/chatlog/store').ReadResult & { olderCount?: number }>;
  /** Phone shim only: messages [beforeIndex-limit, beforeIndex) of the chat. Desktop main returns full state and leaves this unimplemented. */
  page?(chatId: string, beforeIndex: number, limit: number): Promise<{ messages: ChatMessage[]; olderCount: number }>;
  onEvent(cb: (entry: import('./lib/chat/types').ChatLogEntry) => void): () => void;
  /**
   * Phone shim only: the chat moved on in a way entries can't express (a
   * reconnect caught up through a snapshot). The reader re-opens from its
   * lastSeq. Desktop main never fires it.
   */
  onResync?(cb: (chatId: string) => void): () => void;
  /**
   * Phone shim only: stop following a chat (the panel unmounted). Its pending
   * opens reject; the subscription is dropped online or offline.
   */
  close?(chatId: string): void;
  /** Client event types only (CLIENT_EVENT_TYPES); `init` creates a chat that isn't logged yet. */
  appendClient(
    chatId: string,
    ev: import('./lib/chat/types').ChatEvent,
    init?: { projectPath: string; provider?: import('./lib/chat/types').ChatSettings['provider'] },
  ): Promise<import('./lib/chat/types').ChatLogEntry>;
  importMessages(
    chatId: string,
    init: { projectPath: string; provider: import('./lib/chat/types').ChatSettings['provider']; title?: string; createdAt: number; updatedAt: number },
    messages: ChatMessage[],
  ): Promise<'created' | 'folded' | 'marked' | false>;
  list(projectPath: string): Promise<import('./lib/chat/types').ChatMeta[]>;
  delete(chatIds: string[]): Promise<void>;
  bindLegacyScope(projectPath: string, chatId: string): Promise<void>;
  patchMeta(chatId: string, patch: Partial<Pick<import('./lib/chat/types').ChatMeta, 'title' | 'provider'>>): Promise<void>;
  /** Idempotent chat command (send/approve/answer/planReview/interrupt/settings/queue); a repeated clientId is acked with duplicate:true. */
  command(cmd: import('../electron/services/chatlog/commands').ChatCommand): Promise<import('../electron/services/chatlog/commands').CommandResult>;
}

declare global {
  interface SaiBridge extends Record<string, any> {
    chatlog?: SaiChatLogApi;
    /** Chat ids whose backend session is still running in this project (chats panel "Active"). */
    chatsLiveIds?: (projectPath: string) => Promise<string[]>;
    /** Developer diagnostics (maintainer account only) — see electron/services/devlog.ts. */
    devlog?: (event: string, data?: Record<string, unknown>) => void;
    devlogInfo?: () => Promise<{ enabled: boolean; path: string | null }>;
    /** Canonical home directory plus every alias spelling (symlinked homes). */
    homeDir?: () => Promise<{ path: string; aliases: string[] }>;
    /** System load guard (linux; elsewhere getState reports enabled:false) — see electron/services/loadGuard. */
    loadGuardGetState?: () => Promise<import('../electron/services/loadGuard').LoadGuardPublicState>;
    loadGuardTopUsers?: () => Promise<import('../electron/services/loadGuard/types').TopUser[]>;
    loadGuardResume?: () => Promise<void>;
    loadGuardOnState?: (cb: (s: import('../electron/services/loadGuard').LoadGuardPublicState) => void) => () => void;
    modelSnapshot?: (args: { cwd: string; path: string }) => Promise<{ ok: true; versionKey: string; ext: import('./model3d/modelFiles').ModelExt; absPath: string; bytes: number } | { ok: false; error: string }>;
    modelReadCached?: (versionKey: string) => Promise<ArrayBuffer | null>;
    pruneModelCache?: (keys: string[]) => Promise<{ deleted: number; freedBytes: number }>;
    fsReadFileBuffer?: (path: string) => Promise<ArrayBuffer>;
    fsWatchFile?: (path: string) => Promise<void>;
    fsUnwatchFile?: (path: string) => Promise<void>;
    onFsFileChanged?: (cb: (path: string) => void) => () => void;
    metaWorkspaceList?: () => Promise<any[]>;
    metaWorkspaceCreate?: (input: any) => Promise<any>;
    metaWorkspaceUpdate?: (id: string, patch: any) => Promise<any>;
    metaWorkspaceActivate?: (id: string) => Promise<any>;
    metaWorkspaceDelete?: (id: string) => Promise<boolean>;
    geminiSetSessionId?: (projectPath: string, sessionId: string | undefined, scope?: string) => void;
    codexBackendModeGet?: () => Promise<'sdk' | 'app-server'>;
    codexBackendModeSet?: (mode: 'sdk' | 'app-server') => Promise<'sdk' | 'app-server'>;
    codexAppServerPreviewStatus?: () => Promise<{ available: boolean; reason?: string }>;
    codexMcpRuntimeStatus?: (
      projectPath: string,
      scope?: string,
    ) => Promise<import('../electron/services/codexBackend').CodexMcpRuntimeStatus>;
    codexMcpConfigGet?: () => Promise<import('../electron/services/codexBackend').CodexMcpConfigResult>;
    codexMcpConfigReplace?: (
      request: import('../electron/services/codexBackend').CodexMcpConfigWriteRequest,
    ) => Promise<import('../electron/services/codexBackend').CodexMcpConfigResult>;
    codexAppServerApprove?: (
      projectPath: string,
      scope: string | undefined,
      requestHandle: string,
      decision: import('../electron/services/codexBackend').CodexApprovalDecision,
    ) => Promise<import('../electron/services/codexBackend').CodexApprovalResult>;
    codexAppServerAnswerUserInput?: (
      projectPath: string,
      scope: string | undefined,
      requestHandle: string,
      response: import('../electron/services/codexBackend').CodexUserInputResponse,
    ) => Promise<import('../electron/services/codexBackend').CodexApprovalResult>;
    codexAppServerResolveMcpElicitation?: (
      projectPath: string,
      scope: string | undefined,
      requestHandle: string,
      decision: import('../electron/services/codexBackend').CodexMcpElicitationDecision,
    ) => Promise<import('../electron/services/codexBackend').CodexApprovalResult>;
    searchRun?: SaiSearchApi['searchRun'];
    searchReplaceFile?: SaiSearchApi['searchReplaceFile'];
  }

  interface Window {
    sai: SaiBridge;
  }
}

export interface SearchQuery {
  pattern: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
  includeGlobs: string[];
  excludeGlobs: string[];
  useGitignore: boolean;
}

export interface SearchMatch {
  line: number;
  column: number;
  length: number;
  preview: string;
  matchStart: number;
  matchEnd: number;
}

export interface FileMatches {
  path: string;
  matches: SearchMatch[];
}

export interface SearchResults {
  files: FileMatches[];
  truncated: boolean;
  durationMs: number;
}

