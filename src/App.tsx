import { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import { validateSaiTaskInput } from './lib/saiTaskTool';
import type { SlashCommandInfo } from './lib/slashCommands';
import NavBar from './components/NavBar';
import ChatPanel from './components/Chat/ChatPanel';
import { TASK_TABS_SLOT_ID } from './components/Chat/tasks/TaskTabs';
import BackgroundTasksSidebar from './components/Chat/BackgroundTasksSidebar';
import { selectSidebarTasks } from './components/Chat/selectSidebarTasks';
import TerminalPanel from './components/Terminal/TerminalPanel';
import GitSidebar from './components/Git/GitSidebar';
import { MetaGitSidebar } from './components/Git/MetaGitSidebar';
import FileExplorerSidebar from './components/FileExplorer/FileExplorerSidebar';
import SearchPanel from './components/SearchPanel/SearchPanel';
import TitleBar from './components/TitleBar';
import CodePanel from './components/CodePanel/CodePanel';
import { extractEditToolUses, successfulToolResultIds } from './components/CodePanel/detectFileEdits';
import UnsavedChangesModal from './components/UnsavedChangesModal';
import WorkspaceToast, { type ToastTone } from './components/WorkspaceToast';
import { computeChatToasts } from './lib/chatToasts';
import { computeChatNotificationCount, computeCompletedWorkspaces, isTurnErrored, workspaceSwitchViewStamps } from './lib/chatActivity';
import { inferSessionProvider } from './lib/sessionProvider';
import { waitingWorkspacesFrom, followUpWaitScopes } from './lib/workspaceStatus';
import CommandPalette, { type PaletteMode } from './components/CommandPalette';
import { useWhatsNew } from './hooks/useWhatsNew';
import { useKeybinding } from './hooks/useKeybinding';
import WhatsNewModal from './components/WhatsNewModal';
import NewProjectTakeover from './components/NewProjectTakeover/NewProjectTakeover';
import { setActiveWorkspace, updateTerminalName } from './terminalBuffer';
import { basename } from './utils/pathUtils';
import { createSession, generateSmartTitle } from './sessions';
import { computeUnmountFlushes, computeQuitFlushes } from './workspaceFlush';
import { buildOverlayPayload, truncateSnippet, updateRecentDone, type OverlayRow, type OverlayTailItem } from './lib/overlayFeed';
import { toolCallDetail } from './lib/toolCallDetail';
import { findLatestTodos } from './components/Chat/TodoProgress';
import { dropLegacySwarmData } from './lib/dropLegacySwarmData';
import { migrateChatsToLog } from './lib/chat/migrateToLog';
import { backfillLogTitles } from './lib/chat/syncTitleToLog';
import { dbGetSessions, dbGetAllSessions, dbPatchSessionMeta, dbPurgeExpired, dbExternalizeStoredImages, dbCollectReferencedImagePaths, dbCollectReferencedModelKeys, migrateFromLocalStorage } from './chatDb';
import { queueSaveSession } from './lib/sessionSaveQueue';
import type { ChatSession, ChatMessage, GitFile, OpenFile, WorkspaceContext, TerminalTab, PendingApproval, EffortLevel, CodexEffort, CodexModelOption, ModelChoice, ClaudeModelOption, AIProvider } from './types';
import type { MetaWorkspaceListItem, MetaWorkspaceRuntime } from './types';
import { loadHomeInfo } from './lib/homeWorkspace';
import { isAIProvider } from './types';
import { THEMES, applyTheme, setAccent, bootstrapAppearance, type ThemeId, HIGHLIGHT_THEMES, setActiveHighlightTheme, type HighlightThemeId } from './themes';
import { isAccentId } from './accents';
import ApprovalBanner from './components/ApprovalBanner';
import { MessageSquare, TerminalSquare, Code2, ChevronRight, MessageCirclePlus } from 'lucide-react';
import { IncludedProjectsControl } from './components/MetaWorkspace/IncludedProjectsControl';
import ChatHistorySidebar from './components/Chat/ChatHistorySidebar';
import type { ChatLiveInfo } from './components/Chat/chatsPanelModel';
import { applyLiveEvent, dropLive, liveInfoForProject } from './lib/chat/chatLiveTracker';
import { approvalFromMessage } from './lib/chat/approvalFromMessage';
import PluginsSidebar from './components/Plugins/PluginsSidebar';
import McpSidebar from './components/MCP/McpSidebar';
import { handleRenderToolRequest } from './render/handleRenderToolRequest';
import { resolveThemedSurface, sanitizeCssColor } from './render/renderSizing';
import { resolveWatchRun } from './components/Chat/githubRunResolver';
import { registeredComponentKeys } from './render/componentRegistry';
import { renderMermaidToSvg } from './render/renderMermaid';
import { handleSaiQueryToolRequest } from './render/saiQueryTools';
import { isBrowserTool, handleBrowserToolRequest } from './lib/browserTools';
import { handleSaiNativeToolRequest, type PickFileOpts } from './render/saiNativeTools';
import { buildChartHtml, buildDiffHtml, type ChartInput, type DiffInput } from './render/builtinRenderers';
import { registerPendingForm } from './render/formBridge';
import { formTimeoutMs } from './render/formTimeout';
import { renderToolCallFor } from './components/Chat/renderToolCallFor';
import { installRemoteProxyHandler } from './lib/remoteProxyClient';
import { applyQuestionEvent, mergeAttentionScopes, questionWorkspaces, questionSessionIdsFor, scopeKeyProjectPath } from './lib/awaitingQuestionTracker';
import { mergeSessionRefresh } from './lib/sessionRefresh';
import { adoptLogChats } from './lib/chat/adoptLogChats';
import { inMemorySessionIds } from './lib/sessionRefresh';
import { turnEndIsStale } from './lib/turnSeqGuard';
import { resolveClaudeConfig, setWorkspaceOverride, sanitizeOverrideMap, type ClaudeOverrideMap } from './lib/claudeWorkspaceConfig';
import type { WaitMeta } from '../electron/services/waitClassifier';
import type { FollowUpState } from '../electron/services/followupState';
import { isTerminalDetail, type BackgroundTaskDetail } from '../electron/services/claudeBackend/backgroundTasks';
import { WAKEUP_GRACE_MS } from '../electron/services/waitClassifier';
import { readChatMessages } from './lib/chat/readChat';
import { isImageFile } from './utils/imageFiles';
import { isModelFile } from './model3d/modelFiles';
import { getMonacoEditorFor } from './utils/monacoEditorRegistry';
import * as monaco from 'monaco-editor';
import { motion, AnimatePresence } from 'motion/react';
import { getCapabilities } from './providers/capabilities';
import { normalizeCodexEffort } from './lib/codexEffort';
import { CanvasContext, useCanvasController } from './canvas/CanvasContext';
import { handleCanvasOpen } from './canvas/canvasOpenTool';
import { useChatCanvasSidebar } from './canvas/useChatCanvasSidebar';
import { deriveChatCanvasTouches } from './canvas/chatCanvases';
import { CanvasSidebar } from './components/Canvas/CanvasSidebar';
import { expandEditorPanel, type PanelId } from './lib/panelLayout';
import { canvasLiveness, isCanvasFile, isProjectCanvas, workspaceAgentLive, workspaceLiveChats } from './canvas/canvasFiles';
import { SharedStyle } from './components/SharedStyle';

interface ScopeReconcileBridge {
  claudeReconcileScope?: (projectPath: string, scope?: string) => void;
  codexReconcileScope?: (projectPath: string, scope?: string) => void;
}

// One-time rewrite of inline tool-result images in stored transcripts; awaited
// before the first session load so no save can race it.
//
// v2: the v1 sweep left some transcripts with inline base64 still in place (they
// predated the sweep, or it half-ran), so Chromium kept multi-MB records spilled
// into IndexedDB's external blob store — hundreds of MB that never reclaimed and
// risked clone-OOM on save. Bumping the key forces one more pass for existing
// users: it moves those images to disk as file refs (still displayed, now GC'd
// by the orphan sweep) and overwrites the giant records so the blobs are freed.
const IMAGES_EXTERNALIZED_KEY = 'sai-tool-images-externalized-v2';
let externalizeStoredImagesPromise: Promise<void> | null = null;
function externalizeStoredImagesOnce(): Promise<void> {
  if (localStorage.getItem(IMAGES_EXTERNALIZED_KEY)) return Promise.resolve();
  externalizeStoredImagesPromise ??= dbExternalizeStoredImages()
    .then(count => {
      localStorage.setItem(IMAGES_EXTERNALIZED_KEY, '1');
      if (count) console.info(`[persist] moved inline tool images to disk in ${count} transcripts`);
    })
    .catch(err => {
      console.warn('[persist] tool image externalization failed:', err);
      externalizeStoredImagesPromise = null;
    });
  return externalizeStoredImagesPromise;
}

// Reference-based GC for tool-result images: delete files on disk that no
// surviving chat points at. Must run AFTER dbPurgeExpired (so retired sessions
// stop contributing refs) and AFTER externalizeStoredImagesOnce (so inline
// images have become file refs that count). Once per launch is enough.
let pruneImagesPromise: Promise<void> | null = null;
async function pruneOrphanToolImages(): Promise<void> {
  const referenced = await dbCollectReferencedImagePaths();
  const res = await (window.sai as any).pruneToolResultImages?.(referenced);
  if (res?.deleted) {
    console.info(`[persist] pruned ${res.deleted} orphaned tool images (${Math.round((res.freedBytes ?? 0) / 1024 / 1024)}MB freed)`);
  }
}
function pruneOrphanToolImagesOnce(): Promise<void> {
  pruneImagesPromise ??= pruneOrphanToolImages().catch(err => {
    console.warn('[persist] tool image GC failed:', err);
    pruneImagesPromise = null;
  });
  return pruneImagesPromise;
}

// Same once-per-launch GC for the 3D model version cache. If collecting
// references fails we must skip: pruning against an empty list wipes the cache.
let pruneModelsPromise: Promise<void> | null = null;
function pruneModelCacheOnce(): Promise<void> {
  pruneModelsPromise ??= (async () => {
    let keys: string[];
    try {
      keys = await dbCollectReferencedModelKeys();
    } catch (err) {
      console.warn('[persist] model cache GC skipped (could not read references):', err);
      return;
    }
    await (window.sai as any).pruneModelCache?.(keys);
  })().catch(err => {
    console.warn('[persist] model cache GC failed:', err);
  });
  return pruneModelsPromise;
}

function resolveScopedProvider(
  projectPath: string,
  scope: string,
  workspaces: ReadonlyMap<string, Pick<WorkspaceContext, 'activeSession' | 'sessions'>>,
  activeProvider?: AIProvider,
): AIProvider | undefined {
  const workspace = workspaces.get(projectPath);
  const isActiveScope = workspace?.activeSession.id === scope;
  const session = isActiveScope
    ? workspace.activeSession
    : workspace?.sessions.find(candidate => candidate.id === scope);
  return session?.aiProvider
    ?? (isActiveScope && activeProvider ? activeProvider : session ? 'claude' : undefined);
}

export function reconcileOwnedStreamingScope(
  projectPath: string,
  scope: string,
  workspaces: ReadonlyMap<string, Pick<WorkspaceContext, 'activeSession' | 'sessions'>>,
  sai: ScopeReconcileBridge,
  activeProvider?: AIProvider,
): void {
  const provider = resolveScopedProvider(
    projectPath,
    scope,
    workspaces,
    activeProvider,
  );
  if (provider === 'codex') {
    sai.codexReconcileScope?.(projectPath, scope);
  } else if (provider === 'claude') {
    sai.claudeReconcileScope?.(projectPath, scope);
  }
}

declare global {
  interface Window {
    __saiTest?: {
      setWorkspaceBusy(id: string): void;
      setWorkspaceDone(id: string): void;
      setWorkspaceIdle(id: string): void;
      clearWorkspaces(): void;
      getOverallStatus(): 'done' | 'busy' | 'busy-done' | null;
      getState(): { busyWorkspaces: string[]; completedWorkspaces: string[] };
    };
  }
}

function applyEditsClientSide(content: string, edits: { line: number; column: number; length: number; replacement: string }[]): string {
  const sorted = [...edits].sort((a, b) => b.line - a.line || b.column - a.column);
  const lines = content.split('\n');
  for (const e of sorted) {
    const idx = e.line - 1;
    if (idx < 0 || idx >= lines.length) continue;
    const line = lines[idx];
    lines[idx] = line.slice(0, e.column - 1) + e.replacement + line.slice(e.column - 1 + e.length);
  }
  return lines.join('\n');
}

type PermissionMode = 'default' | 'bypass';
// EffortLevel, ModelChoice, and ClaudeModelOption are imported from ./types
// Persisted model can be a known alias or an account-specific id (e.g. Fable);
// the CLI validates it, so accept any non-empty string here.
const isModelChoice = (v: unknown): v is ModelChoice => typeof v === 'string' && v.length > 0;
const isEffortLevel = (v: unknown): v is EffortLevel => v === 'low' || v === 'medium' || v === 'high' || v === 'xhigh' || v === 'max';
const isCodexEffort = (v: unknown): v is CodexEffort => v === 'minimal' || v === 'low' || v === 'medium' || v === 'high' || v === 'xhigh' || v === 'max' || v === 'ultra';

type GeminiApprovalMode = 'default' | 'auto_edit' | 'yolo' | 'plan';
type GeminiConversationMode = 'planning' | 'fast';
type CodexPermission = 'auto' | 'read-only' | 'full-access';

function WelcomeTypewriter() {
  const full = 'Welcome to Simply AI';
  const final = 'Welcome to SAI';
  const [text, setText] = useState('');
  const shared = 'Welcome to S';
  const [phase, setPhase] = useState<'typing' | 'deleting' | 'retyping' | 'done' | 'hidden'>('typing');

  useEffect(() => {
    let timeout: ReturnType<typeof setTimeout>;
    if (phase === 'typing') {
      if (text.length < full.length) {
        timeout = setTimeout(() => setText(full.slice(0, text.length + 1)), 60);
      } else {
        timeout = setTimeout(() => setPhase('deleting'), 1500);
      }
    } else if (phase === 'deleting') {
      if (text.length > shared.length) {
        timeout = setTimeout(() => setText(text.slice(0, -1)), 40);
      } else {
        setPhase('retyping');
      }
    } else if (phase === 'retyping') {
      if (text.length < final.length) {
        timeout = setTimeout(() => setText(final.slice(0, text.length + 1)), 60);
      } else {
        timeout = setTimeout(() => setPhase('done'), 0);
      }
    } else if (phase === 'done') {
      timeout = setTimeout(() => setPhase('hidden'), 2000);
    }
    return () => clearTimeout(timeout);
  }, [text, phase]);

  return (
    <span style={{ fontSize: 24, fontWeight: 600, color: 'var(--accent)' }}>
      {text}
      {phase !== 'hidden' && <span style={{
        display: 'inline-block',
        width: 2,
        height: '1em',
        background: 'var(--accent)',
        marginLeft: 2,
        verticalAlign: 'text-bottom',
        animation: 'cursor-blink 1s step-start infinite',
      }} />}
      <SharedStyle css={`
        @keyframes cursor-blink {
          0% { opacity: 1; }
          50% { opacity: 0; }
        }
      `} />
    </span>
  );
}

/** Retention purges drop the chats' durable logs along with their IndexedDB rows. */
function purgeChatLogs(ids: string[]): void {
  void window.sai.chatlog?.delete(ids).catch(() => {});
}

export default function App() {
  const [sidebarOpen, setSidebarOpen] = useState<string | null>(null);
  const sidebarOpenRef = useRef<string | null>(null);
  const sidebarByWsRef = useRef<Map<string, string | null>>(new Map());

  const [activeProjectPath, setActiveProjectPath] = useState<string>('');
  const [metaWorkspaces, setMetaWorkspaces] = useState<MetaWorkspaceListItem[]>([]);
  const [activeMetaRuntime, setActiveMetaRuntime] = useState<MetaWorkspaceRuntime | null>(null);
  const [permissionMode, setPermissionMode] = useState<PermissionMode>('default');
  const [effortLevel, setEffortLevel] = useState<EffortLevel>('high');
  const [modelChoice, setModelChoice] = useState<ModelChoice>('sonnet');
  const [claudeWsOverrides, setClaudeWsOverrides] = useState<ClaudeOverrideMap>({});
  const [editorFontSize, setEditorFontSize] = useState(13);
  const [editorMinimap, setEditorMinimap] = useState(true);
  const [aiProvider, setAiProvider] = useState<AIProvider>('claude');
  const [aiTitleGeneration, setAiTitleGeneration] = useState(false);
  const [titleGeneratingIds, setTitleGeneratingIds] = useState<Set<string>>(new Set());
  const [commitMessageProvider, setCommitMessageProvider] = useState<AIProvider>('claude');
  const [codexModel, setCodexModel] = useState('');
  const [codexModels, setCodexModels] = useState<CodexModelOption[]>([]);
  const codexModelsRef = useRef<CodexModelOption[]>([]);
  const codexDefaultModelRef = useRef('');
  const refreshCodexModelsRef = useRef<((forceRefresh?: boolean) => Promise<void> | undefined) | null>(null);
  const pendingRemoteCodexModelRef = useRef<string | null>(null);
  const codexSettingsRef = useRef<{ model?: string; permission?: CodexPermission; effort?: CodexEffort }>({});
  const codexSettingsRevisionRef = useRef(0);
  const codexSettingsTouchedRef = useRef<Set<'model' | 'permission' | 'effort'>>(new Set());
  const [claudeModels, setClaudeModels] = useState<ClaudeModelOption[]>([]);
  const [codexPermission, setCodexPermission] = useState<CodexPermission>('auto');
  const [codexEffort, setCodexEffort] = useState<CodexEffort>('high');
  const [geminiModel, setGeminiModel] = useState('');
  const [geminiModels, setGeminiModels] = useState<{ id: string; name: string }[]>([]);
  const [geminiApprovalMode, setGeminiApprovalMode] = useState<GeminiApprovalMode>('default');
  const [geminiConversationMode, setGeminiConversationMode] = useState<GeminiConversationMode>('planning');
  const [kimiModel, setKimiModel] = useState('kimi-k3');
  const [kimiModels, setKimiModels] = useState<{ id: string; name: string }[]>([]);
  const [kimiApprovalMode, setKimiApprovalMode] = useState<GeminiApprovalMode>('default');
  const [workspaces, setWorkspaces] = useState<Map<string, WorkspaceContext>>(new Map());
  const [pendingClose, setPendingClose] = useState<string | null>(null);
  // Ref to hold latest messages per workspace without triggering re-renders during streaming
  const wsMessagesRef = useRef<Map<string, ChatMessage[]>>(new Map());
  // Session IDs we've already persisted on first-user-message. Lets the
  // onMessagesChange handler write once per session as soon as the user sends
  // their first message, without re-writing on every subsequent token.
  const firstUserPersistRef = useRef<Set<string>>(new Set());
  // When the ApprovalBanner asks to switch to another workspace AND a
  // specific session, stash the session id here. The session-load effect
  // picks it up once `sessions` is populated and selects it.
  const pendingSessionAfterSwitchRef = useRef<{ projectPath: string; sessionId: string } | null>(null);
  // Absolute index in the full session of messages[0] for the workspace's
  // currently-loaded message window. 0 means the full session is loaded.
  // Saves use this so paginated tails don't clobber older DB messages.
  const wsFirstLoadedIdxRef = useRef<Map<string, number>>(new Map());
  const [externallyModified, setExternallyModified] = useState<Set<string>>(new Set());
  const [completedWorkspaces, setCompletedWorkspaces] = useState<Set<string>>(new Set());
  const [busyWorkspaces, setBusyWorkspaces] = useState<Set<string>>(new Set());
  // Scopes (`${projectPath}:${scope}`) blocked on an AskUserQuestion answer or
  // plan review. Scope-keyed so one chat's turn ending can't clear a sibling
  // chat's waiting state; the workspace-level set is derived below.
  const [awaitingQuestionScopes, setAwaitingQuestionScopes] = useState<Set<string>>(new Set());
  // Follow-up judge: scopes whose AI promised to pick back up (⟳) or stalled (⚠).
  const [followUpScopes, setFollowUpScopes] = useState<Map<string, { state: Exclude<FollowUpState, 'none'>; waitingFor: string | null }>>(new Map());
  // Stalled follow-ups count as "needs your attention" for the sidebar markers
  // only; the awaitingQuestion prop deliberately stays on awaitingQuestionScopes.
  const attentionScopes = useMemo(
    () => mergeAttentionScopes(awaitingQuestionScopes, followUpScopes),
    [awaitingQuestionScopes, followUpScopes],
  );
  const awaitingQuestionWorkspaces = useMemo(
    () => questionWorkspaces(awaitingQuestionScopes),
    [awaitingQuestionScopes],
  );
  const attentionWorkspaces = useMemo(
    () => questionWorkspaces(attentionScopes),
    [attentionScopes],
  );
  // Mirror for the claude:message handler (empty-deps effect) to do presence
  // checks without stale closures — drives notification-count symmetry.
  const awaitingQuestionScopesRef = useRef(awaitingQuestionScopes);
  awaitingQuestionScopesRef.current = awaitingQuestionScopes;
  // Workspaces with an in-flight chat turn. Distinct from busyWorkspaces, which
  // also counts terminal-scope activity. Lifted out of ChatPanel so the panel's
  // streaming indicator survives remounts (e.g. session/key swaps).
  const [chatStreamingWorkspaces, setChatStreamingWorkspaces] = useState<Set<string>>(new Set());
  // Tracks streaming state per (workspace, scope) so every chat scope can
  // drive the ChatPanel thinking animation.
  // Keys are `${projectPath}:${scope}` — scope defaults to 'chat'.
  const [streamingScopes, setStreamingScopes] = useState<Set<string>>(new Set());
  const streamingScopesRef = useRef<Set<string>>(new Set());
  streamingScopesRef.current = streamingScopes;
  // Chats panel: per-scope turn start, latest tool step, and question text.
  const [liveScopes, setLiveScopes] = useState<Map<string, ChatLiveInfo>>(new Map());
  const [waitingScopes, setWaitingScopes] = useState<Map<string, { wait: WaitMeta; startedAtMs: number }>>(new Map());
  // Mirror for handlers that must read the live map without re-subscribing
  // (grace sweep, session-delete cleanup).
  // Background-work sidebar: latest per-task snapshot per `${projectPath}:${scope}`
  // (claude:backgroundTasks, SDK only). Display only — never feeds wait logic.
  const [backgroundTasksByScope, setBackgroundTasksByScope] = useState<Map<string, BackgroundTaskDetail[]>>(new Map());
  const [taskSidebarOpen, setTaskSidebarOpen] = useState(false);
  const toggleTaskSidebar = useCallback(() => setTaskSidebarOpen((o) => !o), []);
  useEffect(() => {
    const off = window.sai.claudeOnBackgroundTasks?.((p: { projectPath: string; scope: string; tasks: BackgroundTaskDetail[] }) => {
      if (!p?.projectPath || !p.scope) return;
      const key = `${p.projectPath}:${p.scope}`;
      setBackgroundTasksByScope((prev) => {
        if (!prev.has(key) && p.tasks.length === 0) return prev;
        const next = new Map(prev);
        if (p.tasks.length === 0) next.delete(key);
        else next.set(key, p.tasks);
        return next;
      });
    });
    return () => { off?.(); };
  }, []);
  const waitingScopesRef = useRef(waitingScopes);
  waitingScopesRef.current = waitingScopes;
  // Unsent draft text and attached context per workspace, persisted across
  // workspace switches and session-key remounts so partial messages survive
  // navigation.
  const chatDraftsRef = useRef(new Map<string, string>());
  const chatContextItemsRef = useRef(new Map<string, unknown[]>());
  const handleDraftChange = useCallback((wsPath: string, draft: string) => {
    if (draft) chatDraftsRef.current.set(wsPath, draft);
    else chatDraftsRef.current.delete(wsPath);
  }, []);
  const handleContextItemsChange = useCallback((wsPath: string, items: unknown[]) => {
    if (items.length) chatContextItemsRef.current.set(wsPath, items);
    else chatContextItemsRef.current.delete(wsPath);
  }, []);
  const [approvalSessions, setApprovalSessions] = useState<Map<string, Map<string, PendingApproval>>>(new Map());
  const approvalSessionsRef = useRef(approvalSessions);
  approvalSessionsRef.current = approvalSessions;
  // Sessions whose Claude scope has been reaped by the idle sweep. Cleared on
  // the next streaming_start for that scope (process respawned). Keyed by
  // `${projectPath}:${scope}` to match streamingScopes.
  const [suspendedScopes, setSuspendedScopes] = useState<Set<string>>(new Set());
  const [notificationCounts, setNotificationCounts] = useState<Map<string, number>>(new Map());
  const wsTurnSeqRef = useRef<Map<string, number>>(new Map());
  const [focusedChat, setFocusedChat] = useState(false);
  const [overlayEnabled, setOverlayEnabled] = useState(false);
  // Task tabs (Claude SDK chats only). claudeBackendSetting is a load-time
  // snapshot: the backend only switches after a restart, so a live settings
  // change must not flip the task UI. It starts as 'cli' so a CLI user never
  // sees a flash of task UI before settings load.
  const [claudeBackendSetting, setClaudeBackendSetting] = useState<'cli' | 'sdk'>('cli');
  // Session-scoped overlay mode from the inline control under the chat input.
  const [overlayMode, setOverlayMode] = useState<'on' | 'off' | 'persist'>('on');
  const handleOverlayModeChange = useCallback((m: 'on' | 'off' | 'persist') => {
    setOverlayMode(m);
    // settings:set persists AND drives overlayManager.setMode in main.
    void window.sai.settingsSet('overlayMode', m);
  }, []);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [commandPaletteMode, setCommandPaletteMode] = useState<PaletteMode>('files');
  const [fileIndex, setFileIndex] = useState<string[]>([]);
  const [toast, setToast] = useState<{ message: string; key: number; tone?: 'success' | 'error' } | null>(null);
  interface ChatToastEntry {
    id: string;
    sessionId: string;
    message: string;
    tone: ToastTone;
  }
  const [chatToasts, setChatToasts] = useState<ChatToastEntry[]>([]);
  // Previous-tick snapshots for the chat-toast differ. Declared up here (not
  // beside the toast effect) because handleUpdateSessions also prunes deleted
  // session ids from them.
  const prevStreamingRef = useRef<Set<string>>(new Set());
  const prevAwaitingRef = useRef<Set<string>>(new Set());
  const prevQuestionRef = useRef<Set<string>>(new Set());
  const dismissChatToast = useCallback((id: string) => {
    setChatToasts(prev => prev.filter(t => t.id !== id));
  }, []);
  const { isOpen: whatsNewOpen, version: whatsNewVersion, releases, fetchStatus, openWhatsNew, closeWhatsNew } = useWhatsNew();
  const [showNewProject, setShowNewProject] = useState(false);
  const slashCommandsRef = useRef<SlashCommandInfo[]>([]);
  // Shared mention-insert ref: populated by ChatInput, consumed by the
  // accordion-bar IncludedProjectsControl so both share the same callback.
  const mentionInsertRef = useRef<((linkName: string) => void) | null>(null);
  /** The active chat panel's send (command palette slash commands). */
  const chatSendTextRef = useRef<((text: string, opts?: { skipFileContext?: boolean }) => void) | null>(null);
  const workspacesRef = useRef(workspaces);
  const workspaceStatusRef = useRef<{ busy: Set<string>; streaming: Set<string>; completed: Set<string>; approval: Set<string>; awaitingQuestion: Set<string> }>({
    busy: new Set(), streaming: new Set(), completed: new Set(), approval: new Set(), awaitingQuestion: new Set(),
  });
  const activeProjectPathRef = useRef(activeProjectPath);
  const handleFileOpenRef = useRef<((filePath: string, line?: number) => Promise<void>) | null>(null);
  const aiProviderRef = useRef(aiProvider);
  const codexSessionIdByScopeRef = useRef<Map<string, string>>(new Map());
  // tool_use_ids of in-flight AI file edits, awaiting their tool_result so we can
  // hot-reload open files the instant an edit completes.
  const pendingEditsRef = useRef<Set<string>>(new Set());
  const lastEmittedWorkspaceStatusRef = useRef<Map<string, {
    busy: boolean;
    streaming: boolean;
    completed: boolean;
    approval: boolean;
    awaitingQuestion: boolean;
    streamingSessionId: string | null;
    streamingSessionIds: string[];
    suspendedSessionIds: string[];
    awaitingSessionIds: string[];
  }>>(new Map());
  // sessionId of the chat turn that's currently streaming on each workspace.
  // Set on streaming_start (sessionId carried by claude.ts); cleared on result.
  // Lets mobile distinguish a lingering prior-session turn from the freshly
  // switched-into session so the thinking indicator follows the right session.
  const chatStreamingSessionRef = useRef<Map<string, string | null>>(new Map());

  // Update taskbar badge count when notifications are pending
  useEffect(() => {
    let total = 0;
    for (const count of notificationCounts.values()) total += count;
    window.sai.setBadgeCount(total);
  }, [notificationCounts]);

  // Always-current snapshot of the active workspace+session for the proxy.
  const activeSessionRef = useRef<{ projectPath: string; scope: string; sessionId: string } | null>(null);

  // The workspace rows a paired device sees: the proxied v1 workspaces.list and
  // the v2 push (remoteReportWorkspaces) both build them here. `withSessions`
  // gives each row the full status the workspace.status emitter last sent
  // (per-session id arrays included) instead of the v1 summary.
  const buildRemoteWorkspaces = useCallback(async (withSessions: boolean) => {
    type Row = {
      projectPath: string;
      name: string;
      kind: 'project' | 'meta';
      members?: { projectPath: string; name: string }[];
      status?: { busy?: boolean; streaming?: boolean; completed?: boolean; approval?: boolean; awaitingQuestion?: boolean };
      state?: 'active' | 'open' | 'suspended' | 'recent';
      /** The chat open in this workspace on the desktop (the phone follows the active workspace's). */
      activeChatId?: string;
    };
    const sai = (window as any).sai;
    const chatOf = (projectPath: string) => {
      const id = workspacesRef.current.get(projectPath)?.activeSession?.id;
      return id ? { activeChatId: id } : {};
    };
    const metaByPath = new Map<string, MetaWorkspaceListItem>();
    for (const m of metaWorkspaces) {
      if (m.syntheticRoot) metaByPath.set(m.syntheticRoot, m);
    }
    const statusFor = (projectPath: string) => {
      if (withSessions) return lastEmittedWorkspaceStatusRef.current.get(projectPath);
      const busy = workspaceStatusRef.current.busy.has(projectPath);
      const streaming = workspaceStatusRef.current.streaming.has(projectPath);
      const completed = workspaceStatusRef.current.completed.has(projectPath);
      const approval = workspaceStatusRef.current.approval.has(projectPath);
      const awaitingQuestion = workspaceStatusRef.current.awaitingQuestion.has(projectPath);
      if (!busy && !streaming && !completed && !approval && !awaitingQuestion) return undefined;
      return { busy, streaming, completed, approval, awaitingQuestion };
    };
    const out: Row[] = [];
    const seen = new Set<string>();

    // 1. Active + suspended workspaces from the SAI workspace registry
    const allWorkspaces: Array<{ projectPath: string; status: 'active' | 'suspended' | 'recent' }> =
      (await sai?.workspaceGetAll?.()) ?? [];
    const activePath = activeProjectPathRef.current;
    for (const w of allWorkspaces) {
      if (seen.has(w.projectPath)) continue;
      seen.add(w.projectPath);
      const meta = metaByPath.get(w.projectPath);
      const state: Row['state'] = w.projectPath === activePath
        ? 'active'
        : w.status === 'suspended'
        ? 'suspended'
        : w.status === 'recent'
        ? 'recent'
        : 'open';
      if (meta) {
        out.push({
          projectPath: w.projectPath,
          name: meta.name,
          kind: 'meta',
          members: meta.projects.map((p) => ({ projectPath: p.path, name: p.linkName })),
          status: statusFor(w.projectPath),
          state,
          ...chatOf(w.projectPath),
        });
      } else {
        const base = w.projectPath.split('/').filter(Boolean).pop() ?? w.projectPath;
        out.push({ projectPath: w.projectPath, name: base, kind: 'project', status: statusFor(w.projectPath), state, ...chatOf(w.projectPath) });
      }
    }

    // 2. Recent projects (paths only) not already represented
    const recentPaths: string[] = (await sai?.getRecentProjects?.()) ?? [];
    for (const p of recentPaths) {
      if (seen.has(p)) continue;
      seen.add(p);
      const meta = metaByPath.get(p);
      if (meta) {
        out.push({
          projectPath: p,
          name: meta.name,
          kind: 'meta',
          members: meta.projects.map((mp) => ({ projectPath: mp.path, name: mp.linkName })),
          state: 'recent',
        });
      } else {
        const base = p.split('/').filter(Boolean).pop() ?? p;
        out.push({ projectPath: p, name: base, kind: 'project', state: 'recent' });
      }
    }

    return out;
  }, [metaWorkspaces]);

  // Remote proxy: handle chatDb read requests forwarded from paired devices
  useEffect(() => {
    const off = installRemoteProxyHandler({
      getActiveSession: () => activeSessionRef.current,
      listWorkspaces: () => buildRemoteWorkspaces(false),
      setActiveWorkspace: (path) => {
        setActiveProjectPath(path);
        setCompletedWorkspaces(prev => {
          if (!prev.has(path)) return prev;
          const next = new Set(prev);
          next.delete(path);
          return next;
        });
        setNotificationCounts(prev => {
          if (!prev.has(path)) return prev;
          const next = new Map(prev);
          next.delete(path);
          return next;
        });
      },
    });
    return off;
  }, [buildRemoteWorkspaces]);

  useEffect(() => { workspacesRef.current = workspaces; }, [workspaces]);
  aiProviderRef.current = aiProvider;
  useEffect(() => {
    workspaceStatusRef.current = {
      busy: new Set(busyWorkspaces),
      streaming: new Set(chatStreamingWorkspaces),
      completed: new Set(completedWorkspaces),
      approval: new Set(approvalSessions.keys()),
      awaitingQuestion: new Set(awaitingQuestionWorkspaces),
    };
    // Emit per-workspace deltas to the remote bus so mobile sees live status.
    const all = new Set<string>([
      ...busyWorkspaces, ...chatStreamingWorkspaces, ...completedWorkspaces, ...approvalSessions.keys(),
      ...awaitingQuestionWorkspaces,
      ...lastEmittedWorkspaceStatusRef.current.keys(),
    ]);
    // Derive per-workspace session activity arrays from the global scope sets
    // so the PWA can render per-row status indicators in its chat list.
    const sessionIdsByWorkspace = (path: string) => {
      const prefix = `${path}:`;
      const streamingIds: string[] = [];
      for (const k of streamingScopes) if (k.startsWith(prefix)) streamingIds.push(k.slice(prefix.length));
      const suspendedIds: string[] = [];
      for (const k of suspendedScopes) if (k.startsWith(prefix)) suspendedIds.push(k.slice(prefix.length));
      const awaitingIds = Array.from(approvalSessions.get(path)?.keys() ?? []);
      return { streamingIds, suspendedIds, awaitingIds };
    };
    const arraysEqual = (a: readonly string[] | undefined, b: readonly string[]) => {
      if (!a) return false;
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
      return true;
    };
    for (const projectPath of all) {
      const streaming = chatStreamingWorkspaces.has(projectPath);
      const { streamingIds, suspendedIds, awaitingIds } = sessionIdsByWorkspace(projectPath);
      streamingIds.sort(); suspendedIds.sort(); awaitingIds.sort();
      const next = {
        busy: busyWorkspaces.has(projectPath),
        streaming,
        completed: completedWorkspaces.has(projectPath),
        approval: approvalSessions.has(projectPath),
        awaitingQuestion: awaitingQuestionWorkspaces.has(projectPath),
        streamingSessionId: streaming ? (chatStreamingSessionRef.current.get(projectPath) ?? null) : null,
        streamingSessionIds: streamingIds,
        suspendedSessionIds: suspendedIds,
        awaitingSessionIds: awaitingIds,
      };
      const prev = lastEmittedWorkspaceStatusRef.current.get(projectPath);
      if (!prev
          || prev.busy !== next.busy
          || prev.streaming !== next.streaming
          || prev.completed !== next.completed
          || prev.approval !== next.approval
          || prev.awaitingQuestion !== next.awaitingQuestion
          || prev.streamingSessionId !== next.streamingSessionId
          || !arraysEqual(prev.streamingSessionIds, next.streamingSessionIds)
          || !arraysEqual(prev.suspendedSessionIds, next.suspendedSessionIds)
          || !arraysEqual(prev.awaitingSessionIds, next.awaitingSessionIds)) {
        lastEmittedWorkspaceStatusRef.current.set(projectPath, next);
        void (window.sai as any).remoteEmitWorkspaceStatus?.(projectPath, next);
      }
    }
  }, [busyWorkspaces, chatStreamingWorkspaces, completedWorkspaces, approvalSessions, awaitingQuestionWorkspaces, streamingScopes, suspendedScopes]);

  // Push the workspace list to main (v2 workspaces.subscribe) whenever the list
  // or a status changes, debounced to 250ms. Runs after the status emitter
  // above, so lastEmittedWorkspaceStatusRef is current.
  useEffect(() => {
    const sai = window.sai as any;
    if (!sai?.remoteReportWorkspaces) return;
    const t = setTimeout(() => {
      buildRemoteWorkspaces(true)
        .then((list) => sai.remoteReportWorkspaces(list))
        .catch(() => { /* best effort: the next change re-reports */ });
    }, 250);
    return () => clearTimeout(t);
  }, [buildRemoteWorkspaces, workspaces, activeProjectPath, busyWorkspaces, chatStreamingWorkspaces, completedWorkspaces, approvalSessions, awaitingQuestionWorkspaces, streamingScopes, suspendedScopes]);

  // Main asks before quitting: persist chat state, then let the window close —
  // beforeunload alone can't guarantee the IndexedDB writes flush in time.
  useEffect(() => {
    const sai = window.sai as any;
    if (!sai?.onRequestQuit) return;
    const cleanup = sai.onRequestQuit(() => {
      void flushAllSessionsRef.current().finally(() => sai.confirmQuit?.());
    });
    return cleanup;
  }, []);

  // Keep sidebarOpenRef in sync so workspace-switch can read the current value.
  useEffect(() => { sidebarOpenRef.current = sidebarOpen; }, [sidebarOpen]);

  // Close provider-specific sidebars when switching to a provider that doesn't support them.
  useEffect(() => {
    const caps = getCapabilities(aiProvider);
    setSidebarOpen(prev => {
      if (prev === 'mcp' && !caps.hasMcp) return null;
      if (prev === 'plugins' && !caps.hasPlugins) return null;
      return prev;
    });
  }, [aiProvider]);

  useEffect(() => {
    // Save the outgoing workspace's sidebar tab so we can restore it when the
    // user switches back.
    const prev = activeProjectPathRef.current;
    if (prev) {
      sidebarByWsRef.current.set(prev, sidebarOpenRef.current);
    }
    // Restore the incoming workspace's sidebar tab. Use a functional update to
    // avoid unnecessary re-renders when the restored value matches the current state.
    const restored = sidebarByWsRef.current.get(activeProjectPath) ?? null;
    if (prev) {
      setSidebarOpen(prev => prev === restored ? prev : restored);
    }

    activeProjectPathRef.current = activeProjectPath;
    setActiveWorkspace(activeProjectPath);
    window.sai.workspaceSetActive(activeProjectPath);
  }, [activeProjectPath]);

  // Set below once the canvas controller exists; the tool bridge opens canvas tabs through it.
  const canvasOpenRef = useRef<((path: string) => void) | null>(null);

  // Bridge SAI tool calls (render/query/browser/native/form tools) from the
  // main process's MCP host into the renderer, then return the result over IPC.
  useEffect(() => {
    const sai = window.sai as any;
    if (typeof sai?.onSaiToolRequest !== 'function') return; // mocks / tests

    const unsub = sai.onSaiToolRequest((req: { id: string; tool: string; input: any; workspace: string }) => {
      if (req.tool === 'inspect_element' || req.tool === 'capture_app') {
        const saiAny = sai as { captureRegion?: (r: { x: number; y: number; width: number; height: number }) => Promise<string | null> };
        void handleSaiQueryToolRequest(
          { tool: req.tool, input: req.input, workspace: req.workspace },
          { captureRegion: saiAny.captureRegion, activeWorkspace: activeProjectPathRef.current ?? undefined },
        ).then(
          (result) =>
            result === null
              ? sai.respondSaiToolError(req.id, `unhandled query tool: ${req.tool}`)
              : sai.respondSaiTool(req.id, result),
          (err) => sai.respondSaiToolError(req.id, err instanceof Error ? err.message : String(err)),
        );
        return;
      }

      if (isBrowserTool(req.tool)) {
        const saiAny = sai as { browserCall?: (method: string, params?: unknown) => Promise<unknown> };
        void handleBrowserToolRequest(req, { browserCall: saiAny.browserCall }).then(
          (result) => sai.respondSaiTool(req.id, result),
          (err) => sai.respondSaiToolError(req.id, err instanceof Error ? err.message : String(err)),
        );
        return;
      }

      if (req.tool === 'capture_window') {
        const saiAny = sai as { captureWindow?: (o: { target?: string; workspace?: string; display?: boolean }) => Promise<{ ok: boolean; [k: string]: unknown }> };
        if (typeof saiAny.captureWindow !== 'function') {
          sai.respondSaiToolError(req.id, 'capture_window is unavailable in this build');
          return;
        }
        void saiAny.captureWindow({ target: req.input?.target, workspace: req.workspace, display: req.input?.display === true }).then(
          (result) => sai.respondSaiTool(req.id, result),
          (err) => sai.respondSaiToolError(req.id, err instanceof Error ? err.message : String(err)),
        );
        return;
      }

      if (req.tool === 'canvas') {
        // Only "open" reaches the window; main handles list/read/write.
        void handleCanvasOpen(req.input, req.workspace, {
          activeWorkspace: activeProjectPathRef.current ?? null,
          canvasList: (ws) => Promise.resolve(sai.canvasList?.(ws) ?? []),
          openCanvas: (p) => canvasOpenRef.current?.(p),
        }).then(
          (result) => sai.respondSaiTool(req.id, result),
          (err) => sai.respondSaiToolError(req.id, err instanceof Error ? err.message : String(err)),
        );
        return;
      }

      if (req.tool === 'task') {
        // Display-only: the task rail derives cards from the transcript's tool
        // calls. Just ack (or tell the model its input was bad).
        const v = validateSaiTaskInput(req.input);
        if (v.ok) sai.respondSaiTool(req.id, { ok: true });
        else sai.respondSaiToolError(req.id, v.error);
        return;
      }

      if (req.tool === 'watch_github_run') {
        const saiAny = sai as { githubApiGet?: (p: string) => Promise<{ ok: boolean; status: number; body: any }> };
        void resolveWatchRun(req.input ?? {}, saiAny.githubApiGet).then(
          (result) => sai.respondSaiTool(req.id, result),
          (err) => sai.respondSaiToolError(req.id, err instanceof Error ? err.message : String(err)),
        );
        return;
      }

      if (req.tool === 'render_model') {
        const saiAny = sai as { modelSnapshot?: any; modelReadCached?: any };
        if (typeof saiAny.modelSnapshot !== 'function' || typeof saiAny.modelReadCached !== 'function') {
          sai.respondSaiToolError(req.id, 'render_model is unavailable in this build');
          return;
        }
        void (async () => {
          const { handleRenderModelRequest, resolveRenderModelCwd } = await import('./render/renderModelTool');
          const { renderModelThumbnail } = await import('./model3d/renderThumbnail');
          // Resolve against the agent's workspace; only touch the code panel
          // when that workspace is the one being viewed.
          const { cwd, sameWs } = resolveRenderModelCwd(req.workspace, activeProjectPathRef.current ?? '');
          return handleRenderModelRequest(
            { input: req.input, renderId: req.id, cwd },
            {
              snapshot: saiAny.modelSnapshot.bind(sai),
              readCached: saiAny.modelReadCached.bind(sai),
              thumbnail: renderModelThumbnail,
              openInPanel: (absPath) => { if (sameWs) void handleFileOpenRef.current?.(absPath); },
            },
          );
        })().then(
          (result) => sai.respondSaiTool(req.id, result),
          (err) => sai.respondSaiToolError(req.id, err instanceof Error ? err.message : String(err)),
        );
        return;
      }

      if (req.tool === 'render_mermaid') {
        const saiAny = sai as { renderCaptureHtml?: (a: { html: string; width?: number; height?: number; background?: string }) => Promise<string | null> };
        const diagram = typeof req.input?.diagram === 'string' ? req.input.diagram : '';
        const deps = diagram && typeof saiAny.renderCaptureHtml === 'function'
          ? {
              captureRenderRegion: async () => {
                const svg = await renderMermaidToSvg(diagram);
                const b64 = await saiAny.renderCaptureHtml!({
                  html: svg,
                  width: typeof req.input?.width === 'number' ? req.input.width : undefined,
                  height: typeof req.input?.height === 'number' ? req.input.height : undefined,
                  background: (typeof req.input?.background === 'string' && sanitizeCssColor(req.input.background)) || resolveThemedSurface(),
                });
                if (!b64) throw new Error('capture returned no image');
                return { base64: b64, mimeType: 'image/png' as const };
              },
            }
          : {};
        void handleRenderToolRequest(
          { tool: req.tool, input: req.input, renderId: req.id },
          deps,
        ).then(
          (result) => sai.respondSaiTool(req.id, result),
          (err) => sai.respondSaiToolError(req.id, err instanceof Error ? err.message : String(err)),
        );
        return;
      }

      if (req.tool === 'render_component' || req.tool === 'render_theme') {
        const saiAny = sai as { renderCaptureComponent?: (a: { component?: string; components?: string[]; props?: Record<string, unknown>; vars?: Record<string, string>; width?: number }) => Promise<string | null> };
        const deps = typeof saiAny.renderCaptureComponent === 'function'
          ? {
              captureRenderRegion: async () => {
                const b64 = await saiAny.renderCaptureComponent!({
                  component: typeof req.input?.component === 'string' ? req.input.component : undefined,
                  components: Array.isArray(req.input?.components) && req.input.components.length > 0
                    ? req.input.components
                    : (req.tool === 'render_theme' ? registeredComponentKeys() : undefined),
                  props: req.input?.props && typeof req.input.props === 'object' ? req.input.props : undefined,
                  vars: req.input?.vars && typeof req.input.vars === 'object' ? req.input.vars : undefined,
                  width: typeof req.input?.width === 'number' ? req.input.width : undefined,
                });
                if (!b64) throw new Error('capture returned no image');
                return { base64: b64, mimeType: 'image/png' as const };
              },
            }
          : {};
        void handleRenderToolRequest(
          { tool: req.tool, input: req.input, renderId: req.id },
          deps,
        ).then(
          (result) => sai.respondSaiTool(req.id, result),
          (err) => sai.respondSaiToolError(req.id, err instanceof Error ? err.message : String(err)),
        );
        return;
      }

      if (req.tool === 'pick_file' || req.tool === 'notify' || req.tool === 'clipboard') {
        const saiAny = sai as {
          pickFile?: (o: PickFileOpts) => Promise<string[] | null>;
          notify?: (a: { title: string; body?: string }) => Promise<boolean>;
          clipboardWrite?: (t: string) => Promise<boolean>;
        };
        void handleSaiNativeToolRequest(
          { tool: req.tool, input: req.input },
          { pickFile: saiAny.pickFile, notify: saiAny.notify, clipboardWrite: saiAny.clipboardWrite },
        ).then(
          (result) =>
            result === null
              ? sai.respondSaiToolError(req.id, `unhandled native tool: ${req.tool}`)
              : sai.respondSaiTool(req.id, result),
          (err) => sai.respondSaiToolError(req.id, err instanceof Error ? err.message : String(err)),
        );
        return;
      }

      if (req.tool === 'render_form' || req.tool === 'confirm' || req.tool === 'choose') {
        const { promise } = registerPendingForm(formTimeoutMs(req.input));
        void promise.then(
          (result) => sai.respondSaiTool(req.id, result),
          (err) => sai.respondSaiToolError(req.id, err instanceof Error ? err.message : String(err)),
        );
        return;
      }

      // SAI render tools (render_html / render_chart / render_diff) are handled in the
      // renderer: dispatch into the render store, then (for html) screenshot the
      // mock headlessly so the agent can SEE its render without opening a browser
      // tab. renderId = req.id; response goes over the tool-response channel.
      if (typeof req.tool === 'string' && req.tool.startsWith('render_')) {
        const saiAny = sai as {
          renderCaptureHtml?: (a: { html: string; width?: number; height?: number; background?: string }) => Promise<string | null>;
          renderCaptureFile?: (a: { cwd: string; path?: string; html?: string; baseDir?: string; width?: number; height?: number }) => Promise<string | null>;
        };
        let htmlInput: string | null = null;
        if (req.tool === 'render_html' && req.input && typeof req.input.html === 'string') {
          htmlInput = req.input.html as string;
        } else if (req.tool === 'render_chart') {
          try {
            htmlInput = buildChartHtml(req.input as ChartInput);
          } catch {
            htmlInput = null;
          }
        } else if (
          req.tool === 'render_diff' &&
          typeof req.input?.before === 'string' && req.input.before.length > 0 &&
          typeof req.input?.after === 'string' && req.input.after.length > 0
        ) {
          htmlInput = buildDiffHtml(req.input as DiffInput);
        }
        const isFileMode =
          req.tool === 'render_html' &&
          (typeof req.input?.path === 'string' || typeof req.input?.baseDir === 'string');
        let deps: Parameters<typeof handleRenderToolRequest>[1];
        if (isFileMode && typeof saiAny.renderCaptureFile === 'function') {
          deps = {
            captureRenderRegion: async () => {
              const b64 = await saiAny.renderCaptureFile!({
                cwd: activeProjectPathRef.current ?? '',
                path: typeof req.input?.path === 'string' ? req.input.path : undefined,
                html: typeof req.input?.html === 'string' ? req.input.html : undefined,
                baseDir: typeof req.input?.baseDir === 'string' ? req.input.baseDir : undefined,
                width: typeof req.input?.width === 'number' ? req.input.width : undefined,
                height: typeof req.input?.height === 'number' ? req.input.height : undefined,
              });
              if (!b64) throw new Error('capture returned no image');
              return { base64: b64, mimeType: 'image/png' as const };
            },
          };
        } else if (htmlInput && typeof saiAny.renderCaptureHtml === 'function') {
          deps = {
            captureRenderRegion: async () => {
              const b64 = await saiAny.renderCaptureHtml!({
                html: htmlInput,
                width: typeof req.input?.width === 'number' ? req.input.width : undefined,
                height: typeof req.input?.height === 'number' ? req.input.height : 480,
                background: (typeof req.input?.background === 'string' && sanitizeCssColor(req.input.background)) || resolveThemedSurface(),
              });
              if (!b64) throw new Error('capture returned no image');
              return { base64: b64, mimeType: 'image/png' as const };
            },
          };
        } else {
          deps = {};
        }
        const dispatchInput = isFileMode
          ? { ...req.input, cwd: activeProjectPathRef.current ?? '' }
          : req.input;
        void handleRenderToolRequest(
          { tool: req.tool, input: dispatchInput, renderId: req.id },
          deps,
        ).then(
          (result) => sai.respondSaiTool(req.id, result),
          (err) => sai.respondSaiToolError(req.id, err instanceof Error ? err.message : String(err)),
        );
        return;
      }
      sai.respondSaiToolError(req.id, `unknown tool: ${req.tool}`);
    });
    return unsub;
  }, []);

  // Track which workspaces are currently mounted in the chat panel render.
  // When a workspace transitions out of the mounted set (no longer active
  // and no longer busy), persist its in-flight messages into session state
  // (the IndexedDB mirror; the panel itself reloads from the log), then drop the
  // ref entry to free memory.
  const mountedChatRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const next = new Set<string>();
    workspaces.forEach((_, wsPath) => {
      if (wsPath === activeProjectPath || busyWorkspaces.has(wsPath)) next.add(wsPath);
    });
    const flushes = computeUnmountFlushes({
      prevMounted: mountedChatRef.current,
      nextMounted: next,
      workspaces: workspacesRef.current,
      wsMessages: wsMessagesRef.current,
      wsFirstLoadedIdx: wsFirstLoadedIdxRef.current,
      focusedPath: activeProjectPath,
    });
    for (const { wsPath, session, fromIdx } of flushes) {
      setWorkspaces(p => {
        const cur = p.get(wsPath);
        if (!cur || cur.activeSession.messages === session.messages) return p;
        const updated = new Map(p);
        updated.set(wsPath, { ...cur, activeSession: session });
        return updated;
      });
      queueSaveSession(wsPath, session, fromIdx).catch(() => {});
    }
    for (const wsPath of mountedChatRef.current) {
      if (!next.has(wsPath)) {
        wsMessagesRef.current.delete(wsPath);
        wsFirstLoadedIdxRef.current.delete(wsPath);
      }
    }
    mountedChatRef.current = next;
  }, [activeProjectPath, busyWorkspaces, workspaces]);

  useEffect(() => {
    setExternallyModified(new Set());
  }, [activeProjectPath]);

  // Global Ctrl+K / Cmd+K handler for command palette
  useKeybinding('palette.open', useCallback((e) => {
    e.preventDefault();
    setCommandPaletteMode('files');
    setCommandPaletteOpen(prev => !prev);
  }, []));

  // Ctrl+Shift+K / Cmd+Shift+K opens the palette straight to the Sessions tab.
  // Pressing it while already on Sessions closes the palette; from another tab it switches.
  useKeybinding('palette.sessions', useCallback((e) => {
    e.preventDefault();
    setCommandPaletteOpen(prev => !(prev && commandPaletteMode === 'sessions'));
    setCommandPaletteMode('sessions');
  }, [commandPaletteMode]));

  // Build file index for command palette
  useEffect(() => {
    if (!activeProjectPath) { setFileIndex([]); return; }
    let cancelled = false;
    (window as any).sai.fsWalkFiles(activeProjectPath).then((files: string[]) => {
      if (!cancelled) setFileIndex(files);
    }).catch(() => {
      if (!cancelled) setFileIndex([]);
    });
    return () => { cancelled = true; };
  }, [activeProjectPath]);

  const [paletteWorkspaces, setPaletteWorkspaces] = useState<{ projectPath: string; status?: string; lastActivity?: number }[]>([]);

  // Resolve $HOME once at startup so isHomeWorkspace() answers correctly
  // everywhere (title bar, picker, command palette) without each caller
  // waiting on its own round trip.
  useEffect(() => { void loadHomeInfo(); }, []);

  useEffect(() => {
    let cancelled = false;
    window.sai.metaWorkspaceList?.().then(list => {
      if (!cancelled) setMetaWorkspaces(list ?? []);
    }).catch(() => { if (!cancelled) setMetaWorkspaces([]); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!commandPaletteOpen) return;
    let cancelled = false;
    (window as any).sai.workspaceGetAll().then((ws: any[]) => {
      if (!cancelled) setPaletteWorkspaces(ws);
    }).catch(() => { if (!cancelled) setPaletteWorkspaces([]); });
    return () => { cancelled = true; };
  }, [commandPaletteOpen]);

  const getWorkspace = useCallback((path: string): WorkspaceContext => {
    const existing = workspaces.get(path);
    if (existing) return existing;
    return {
      projectPath: path,
      sessions: [],
      activeSession: createSession(),
      openFiles: [],
      activeFilePath: null,
      terminalIds: [],
      terminalTabs: [],
      activeTerminalId: null,
      status: 'recent',
      lastActivity: Date.now(),
    };
  }, [workspaces]);

  const activeWorkspace = activeProjectPath ? getWorkspace(activeProjectPath) : null;
  // Task tabs gate: Claude chats on the SDK backend.
  const taskUiEnabled = aiProvider === 'claude' && claudeBackendSetting !== 'cli';
  // Background-work sidebar follows the active Claude chat (same key as the
  // waiting= lookup on the ChatPanel mount).
  const activeTaskScope = aiProvider === 'claude' && activeProjectPath && activeWorkspace?.activeSession?.id
    ? activeWorkspace.activeSession.id
    : null;
  const sidebarTasks = selectSidebarTasks(
    backgroundTasksByScope,
    activeTaskScope ? `${activeProjectPath}:${activeTaskScope}` : null,
  );
  useEffect(() => {
    // Switching to a chat with no tasks (or the last finished card being
    // cleared) closes the sidebar; it never reopens on its own.
    if (sidebarTasks.length === 0) setTaskSidebarOpen(false);
  }, [sidebarTasks.length]);
  // The task rail replaces the background-work sidebar in Claude SDK chats.
  const activeTaskUiEnabled = !!activeTaskScope && taskUiEnabled;
  const handleStopBackgroundTask = useCallback(
    (taskId: string): Promise<boolean> => {
      if (!activeProjectPath || !activeTaskScope) return Promise.resolve(false);
      return window.sai.claudeStopTask?.(activeProjectPath, activeTaskScope, taskId) ?? Promise.resolve(false);
    },
    [activeProjectPath, activeTaskScope],
  );
  const closeTaskSidebar = useCallback(() => setTaskSidebarOpen(false), []);

  // Broadcast active workspace+session changes to paired follower devices.
  // Broadcasts even when activeSession is null (empty sessionId) so the phone
  // can re-attach to the workspace as soon as the desktop switches, even
  // before a chat session is loaded.
  useEffect(() => {
    if (!activeWorkspace) {
      activeSessionRef.current = null;
      return;
    }
    const snapshot = {
      projectPath: activeWorkspace.projectPath,
      scope: 'chat',
      sessionId: activeWorkspace.activeSession?.id ?? '',
    };
    activeSessionRef.current = snapshot;
    void (window as any).sai?.remote?.setActiveSession?.(snapshot);
  }, [activeWorkspace?.projectPath, activeWorkspace?.activeSession?.id]);

  const updateWorkspace = useCallback((path: string, updater: (ws: WorkspaceContext) => WorkspaceContext) => {
    setWorkspaces(prev => {
      const next = new Map(prev);
      const current = next.get(path) || (() => {
        return {
        projectPath: path,
        sessions: [],
        activeSession: createSession(),
        openFiles: [],
        activeFilePath: null,
        terminalIds: [],
        terminalTabs: [],
        activeTerminalId: null,
        status: 'active' as const,
        lastActivity: Date.now(),
      };
      })();
      next.set(path, updater(current));
      return next;
    });
  }, []);

  // Refresh a workspace's sessions list from the DB. All post-persist list
  // refreshes go through here: the merge preserves in-memory view state
  // (lastViewedAt stamped by a still-in-flight dbPatchSessionMeta) and keeps
  // the not-yet-persisted active chat's row, so a slow refresh can't flicker
  // a just-viewed session back to unread or drop the active row.
  const refreshWorkspaceSessions = useCallback(async (wsPath: string): Promise<void> => {
    try {
      const fresh = await dbGetSessions(wsPath);
      updateWorkspace(wsPath, ws => ({
        ...ws,
        sessions: mergeSessionRefresh(fresh, ws.sessions, ws.activeSession),
      }));
    } catch { /* best-effort */ }
  }, [updateWorkspace]);

  // A log entry for a chat no workspace knows means another device (the phone)
  // started it: list it here too. Debounced so a streaming turn adopts once.
  useEffect(() => {
    const api = window.sai?.chatlog;
    if (typeof api?.onEvent !== 'function') return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const pending = new Set<string>();
    const run = async () => {
      timer = null;
      const known = inMemorySessionIds(workspacesRef.current);
      if ([...pending].every(id => known.has(id))) { pending.clear(); return; }
      pending.clear();
      for (const wsPath of workspacesRef.current.keys()) {
        const n = await adoptLogChats(wsPath, inMemorySessionIds(workspacesRef.current)).catch(() => 0);
        if (n > 0) await refreshWorkspaceSessions(wsPath);
      }
    };
    const off = api.onEvent((entry) => {
      if (inMemorySessionIds(workspacesRef.current).has(entry.chatId)) return;
      pending.add(entry.chatId);
      if (!timer) timer = setTimeout(() => { void run(); }, 1000);
    });
    return () => { off(); if (timer) clearTimeout(timer); };
  }, [refreshWorkspaceSessions]);

  // Apply replace edits to an open file's Monaco editor as a single undo group.
  // Looks up the live editor instance via the registry populated by MonacoEditor.
  // Falls back to rewriting OpenFile.content if no editor is mounted for this path
  // (e.g. the file is "open" in a tab but not the active tab — Monaco editors are
  // mounted per active tab in SAI's CodePanel).
  const applySearchEditsToMonaco = useCallback((filePath: string, edits: { line: number; column: number; length: number; replacement: string }[]) => {
    const editor = getMonacoEditorFor(filePath);
    if (editor) {
      const model = editor.getModel();
      if (model) {
        const ops = edits.map(e => ({
          range: new monaco.Range(e.line, e.column, e.line, e.column + e.length),
          text: e.replacement,
          forceMoveMarkers: true,
        }));
        // pushEditOperations groups all ops into a single undo unit.
        model.pushEditOperations([], ops, () => null);
        return;
      }
    }
    // Fallback: rewrite OpenFile.content in workspace state and mark dirty.
    // The next time the file's tab is shown, MonacoEditor will mount with the
    // updated content as its initial value.
    if (!activeProjectPath) return;
    updateWorkspace(activeProjectPath, ws => ({
      ...ws,
      openFiles: ws.openFiles.map(f => {
        if (f.path !== filePath || typeof f.content !== 'string') return f;
        const next = applyEditsClientSide(f.content, edits);
        return { ...f, content: next, isDirty: true };
      }),
    }));
  }, [activeProjectPath, updateWorkspace]);

  // uid is the stable identity for tabs (used for React keys, activeTerminalId).
  // id is the PTY ID assigned when the terminal process is created.
  const tabUidCounter = useRef(0);

  const handleTabCreate = useCallback(() => {
    if (!activeProjectPath) return;
    const uid = ++tabUidCounter.current;
    updateWorkspace(activeProjectPath, ws => {
      const nextOrder = ws.terminalTabs.length > 0
        ? Math.max(...ws.terminalTabs.map(t => t.order)) + 1
        : 1;
      return {
        ...ws,
        terminalTabs: [...ws.terminalTabs, { uid, id: 0, name: null, order: nextOrder }],
        activeTerminalId: uid,
      };
    });
  }, [activeProjectPath, updateWorkspace]);

  const handleTabClose = useCallback((uid: number) => {
    if (!activeProjectPath) return;
    updateWorkspace(activeProjectPath, ws => {
      const remaining = ws.terminalTabs.filter(t => t.uid !== uid);
      const renumbered = remaining.map((t, i) => ({ ...t, order: i + 1 }));
      let nextActive = ws.activeTerminalId;
      if (nextActive === uid) {
        nextActive = renumbered.length > 0 ? renumbered[renumbered.length - 1].uid : null;
      }
      return {
        ...ws,
        terminalTabs: renumbered,
        terminalIds: ws.terminalIds.filter(tid => {
          const closedTab = ws.terminalTabs.find(t => t.uid === uid);
          return closedTab ? tid !== closedTab.id : true;
        }),
        activeTerminalId: nextActive,
      };
    });
  }, [activeProjectPath, updateWorkspace]);

  const handleTabSwitch = useCallback((uid: number) => {
    if (!activeProjectPath) return;
    updateWorkspace(activeProjectPath, ws => ({
      ...ws,
      activeTerminalId: uid,
    }));
  }, [activeProjectPath, updateWorkspace]);

  const handleTabRename = useCallback((uid: number, name: string) => {
    if (!activeProjectPath) return;
    updateWorkspace(activeProjectPath, ws => {
      const tab = ws.terminalTabs.find(t => t.uid === uid);
      if (tab && tab.id > 0) updateTerminalName(tab.id, name || null);
      return {
        ...ws,
        terminalTabs: ws.terminalTabs.map(t =>
          t.uid === uid ? { ...t, name: name || null } : t
        ),
      };
    });
  }, [activeProjectPath, updateWorkspace]);

  const handleTerminalReady = useCallback((tabUid: number, ptyId: number) => {
    if (!activeProjectPath) return;
    updateWorkspace(activeProjectPath, ws => ({
      ...ws,
      terminalTabs: ws.terminalTabs.map(t => t.uid === tabUid ? { ...t, id: ptyId } : t),
      terminalIds: [...ws.terminalIds, ptyId],
    }));
  }, [activeProjectPath, updateWorkspace]);

  useEffect(() => {
    if (!activeProjectPath) return;
    const ws = getWorkspace(activeProjectPath);
    if (!ws || ws.terminalTabs.length > 0 || ws.status === 'suspended' || ws.status === 'recent') return;
    handleTabCreate();
  }, [activeProjectPath, handleTabCreate, getWorkspace]);

  // Derived state for the active workspace
  const projectPath = activeProjectPath;
  const sessions = activeWorkspace?.sessions ?? [];
  const activeSession = activeWorkspace?.activeSession ?? createSession();
  const openFiles = activeWorkspace?.openFiles ?? [];
  const activeFilePath = activeWorkspace?.activeFilePath ?? null;

  // Load persisted settings from main process (file-based, works in dev+prod)
  useEffect(() => {
    // StrictMode/unmount guard: drop late IPC responses instead of setting
    // state on an unmounted (or remounted) component.
    let cancelled = false;
    const guard = <T,>(fn: (v: T) => void) => (v: T) => { if (!cancelled) fn(v); };
    window.sai.settingsGet('focusedChat', false).then(guard((v: boolean) => setFocusedChat(v)));
    window.sai.settingsGet('overlayEnabled', false).then(guard((v: boolean) => setOverlayEnabled(!!v)));
    window.sai.settingsGet('claudeBackend', 'sdk').then(guard((v: string) => setClaudeBackendSetting(v === 'cli' ? 'cli' : 'sdk')));
    window.sai.settingsGet('overlayMode', 'on').then(guard((v: string) => {
      if (v === 'on' || v === 'off' || v === 'persist') setOverlayMode(v);
    }));
    window.sai.settingsGet('sidebarWidth', 300).then((v: number) => {
      document.documentElement.style.setProperty('--sidebar-width', `${v}px`);
    });
    window.sai.settingsGet('editorFontSize', 13).then(guard((v: number) => setEditorFontSize(v)));
    window.sai.settingsGet('editorMinimap', true).then(guard((v: boolean) => setEditorMinimap(v)));
    void bootstrapAppearance();
    window.sai.settingsGet('roundedCorners', false).then((v: boolean) => {
      document.documentElement.classList.toggle('rounded-corners', !!v);
    });
    window.sai.settingsGet('highlightTheme', 'monokai').then(guard((v: string) => {
      if (v !== 'monokai' && HIGHLIGHT_THEMES.some(t => t.id === v)) setActiveHighlightTheme(v as HighlightThemeId);
    }));
    window.sai.settingsGet('aiProvider', 'claude').then(guard((v: string) => {
      if (isAIProvider(v)) setAiProvider(v);
    }));
    window.sai.settingsGet('commitMessageProvider', 'claude').then(guard((v: string) => {
      if (isAIProvider(v)) setCommitMessageProvider(v);
    }));
    window.sai.settingsGet('aiTitleGeneration', false).then(guard((v: boolean) => {
      setAiTitleGeneration(!!v);
    }));
    // Load nested provider settings
    window.sai.settingsGet('claude', {}).then(guard((c: any) => {
      if (isModelChoice(c.model)) setModelChoice(c.model);
      if (isEffortLevel(c.effort)) setEffortLevel(c.effort);
      if (c.permission === 'default' || c.permission === 'bypass') setPermissionMode(c.permission);
      setClaudeWsOverrides(sanitizeOverrideMap(c.workspaceOverrides, isModelChoice, isEffortLevel));
    }));
    const initialCodexSettingsPromise: Promise<{ model?: string; permission?: CodexPermission; effort?: CodexEffort }> = window.sai.settingsGet('codex', {}).then((c: any) => ({
      ...(typeof c?.model === 'string' && c.model ? { model: c.model } : {}),
      ...(c?.permission === 'auto' || c?.permission === 'read-only' || c?.permission === 'full-access' ? { permission: c.permission as CodexPermission } : {}),
      ...(isCodexEffort(c?.effort) ? { effort: c.effort } : {}),
    }));
    initialCodexSettingsPromise.then(guard((next: { model?: string; permission?: CodexPermission; effort?: CodexEffort }) => {
      const merged = { ...codexSettingsRef.current };
      if (!codexSettingsTouchedRef.current.has('model') && next.model) {
        const models = codexModelsRef.current;
        if (models.length === 0 || models.some(model => model.id === next.model)) merged.model = next.model;
      }
      if (!codexSettingsTouchedRef.current.has('permission') && next.permission) merged.permission = next.permission;
      if (!codexSettingsTouchedRef.current.has('effort') && next.effort) {
        const selectedModel = codexModelsRef.current.find(model => model.id === merged.model);
        const normalizedEffort = normalizeCodexEffort(next.effort, selectedModel);
        if (normalizedEffort) merged.effort = normalizedEffort;
        else delete merged.effort;
      }
      codexSettingsRef.current = merged;
      if (merged.model) setCodexModel(merged.model);
      if (merged.permission) setCodexPermission(merged.permission);
      if (merged.effort) setCodexEffort(merged.effort);
    }));
    window.sai.settingsGet('codexBackendMode', 'sdk').then(guard((mode: unknown) => {
      const selectedMode = mode === 'app-server' ? 'app-server' : 'sdk';
      void window.sai.codexBackendModeSet?.(selectedMode)
        .catch(() => { /* best-effort */ });
    }));
    window.sai.settingsGet('gemini', {}).then(guard((g: any) => {
      if (g.model) setGeminiModel(g.model);
      if (g.approvalMode === 'default' || g.approvalMode === 'auto_edit' || g.approvalMode === 'yolo' || g.approvalMode === 'plan') setGeminiApprovalMode(g.approvalMode);
      if (g.conversationMode === 'planning' || g.conversationMode === 'fast') setGeminiConversationMode(g.conversationMode);
    }));
    window.sai.settingsGet('kimi', {}).then(guard((k: any) => {
      if (k.model) setKimiModel(k.model);
      if (k.approvalMode === 'default' || k.approvalMode === 'auto_edit' || k.approvalMode === 'yolo' || k.approvalMode === 'plan') setKimiApprovalMode(k.approvalMode);
    }));
    // Migrate flat keys to nested (one-time)
    Promise.all([
      window.sai.settingsGet('modelChoice', null),
      window.sai.settingsGet('effortLevel', null),
      window.sai.settingsGet('permissionMode', null),
      window.sai.settingsGet('codexModel', null),
      window.sai.settingsGet('codexPermission', null),
      initialCodexSettingsPromise,
    ]).then(([mc, el, pm, cm, cp, existingCodex]) => {
      if (mc || el || pm) {
        window.sai.settingsGet('claude', {}).then((existing: any) => {
          const claude = { ...existing };
          if (mc && !claude.model) claude.model = mc;
          if (el && !claude.effort) claude.effort = el;
          if (pm && !claude.permission) claude.permission = pm;
          window.sai.settingsSet('claude', claude);
        });
      }
      if (cm || cp) {
        codexSettingsRevisionRef.current += 1;
        const codex = { ...existingCodex, ...codexSettingsRef.current };
        if (cm && !codex.model) codex.model = cm;
        if ((cp === 'auto' || cp === 'read-only' || cp === 'full-access') && !codex.permission) codex.permission = cp;
        if (cm && !existingCodex.model && !codexSettingsRef.current.model) codexSettingsTouchedRef.current.add('model');
        if (cp && !existingCodex.permission && !codexSettingsRef.current.permission) codexSettingsTouchedRef.current.add('permission');
        codexSettingsRef.current = codex;
        if (codex.model) setCodexModel(codex.model);
        if (codex.permission) setCodexPermission(codex.permission);
        if (codex.effort) setCodexEffort(codex.effort);
        window.sai.settingsSet('codex', codex);
      }
    });

    // Apply settings synced down from GitHub (fires on startup and after manual sync)
    const unsubApplied = window.sai.githubOnSettingsApplied((remote: Record<string, any>) => {
      if ('editorFontSize' in remote) setEditorFontSize(remote.editorFontSize);
      if ('editorMinimap' in remote) setEditorMinimap(remote.editorMinimap);
      if ('sidebarWidth' in remote) document.documentElement.style.setProperty('--sidebar-width', `${remote.sidebarWidth}px`);
      if ('accent' in remote && isAccentId(remote.accent)) setAccent(remote.accent);
      if ('theme' in remote && THEMES.some(t => t.id === remote.theme)) applyTheme(remote.theme as ThemeId);
      if ('roundedCorners' in remote) document.documentElement.classList.toggle('rounded-corners', !!remote.roundedCorners);
      if ('highlightTheme' in remote && HIGHLIGHT_THEMES.some(t => t.id === remote.highlightTheme)) setActiveHighlightTheme(remote.highlightTheme as HighlightThemeId);
      if ('aiProvider' in remote && isAIProvider(remote.aiProvider)) setAiProvider(remote.aiProvider);
      if ('commitMessageProvider' in remote && isAIProvider(remote.commitMessageProvider)) setCommitMessageProvider(remote.commitMessageProvider);
      if ('aiTitleGeneration' in remote) setAiTitleGeneration(!!remote.aiTitleGeneration);
      if ('claude' in remote && typeof remote.claude === 'object') {
        const c = remote.claude;
        if (isModelChoice(c.model)) setModelChoice(c.model);
        if (c.effort === 'low' || c.effort === 'medium' || c.effort === 'high' || c.effort === 'xhigh' || c.effort === 'max') setEffortLevel(c.effort);
        if (c.permission === 'default' || c.permission === 'bypass') setPermissionMode(c.permission);
      }
      if ('codex' in remote && typeof remote.codex === 'object') {
        const c = remote.codex;
        codexSettingsRevisionRef.current += 1;
        const models = codexModelsRef.current;
        const requestedModel = typeof c.model === 'string' && c.model ? c.model : undefined;
        const requestedModelValid = !!requestedModel && models.some(model => model.id === requestedModel);
        if (requestedModelValid) pendingRemoteCodexModelRef.current = null;
        if (requestedModel && !requestedModelValid) {
          pendingRemoteCodexModelRef.current = requestedModel;
          if (aiProviderRef.current === 'codex') refreshCodexModelsRef.current?.(true);
        }
        const fallbackModel = models.some(model => model.id === codexSettingsRef.current.model)
          ? codexSettingsRef.current.model
          : models.some(model => model.id === codexDefaultModelRef.current)
            ? codexDefaultModelRef.current
            : models[0]?.id;
        const next = {
          ...codexSettingsRef.current,
          ...(requestedModelValid ? { model: requestedModel } : fallbackModel ? { model: fallbackModel } : {}),
          ...(c.permission === 'auto' || c.permission === 'read-only' || c.permission === 'full-access' ? { permission: c.permission } : {}),
          ...(isCodexEffort(c.effort) ? { effort: c.effort } : {}),
        };
        const selectedModel = codexModelsRef.current.find(model => model.id === next.model);
        const normalizedEffort = normalizeCodexEffort(next.effort ?? 'high', selectedModel);
        if (normalizedEffort) next.effort = normalizedEffort;
        else delete next.effort;
        codexSettingsRef.current = next;
        if (requestedModelValid) {
          codexSettingsTouchedRef.current.add('model');
        }
        if (c.permission === 'auto' || c.permission === 'read-only' || c.permission === 'full-access') codexSettingsTouchedRef.current.add('permission');
        if (isCodexEffort(c.effort)) codexSettingsTouchedRef.current.add('effort');
        if (next.model) setCodexModel(next.model);
        if (next.permission) setCodexPermission(next.permission);
        if (next.effort) setCodexEffort(next.effort);
      }
      if ('gemini' in remote && typeof remote.gemini === 'object') {
        const g = remote.gemini;
        if (g.model) setGeminiModel(g.model);
        if (g.approvalMode === 'default' || g.approvalMode === 'auto_edit' || g.approvalMode === 'yolo' || g.approvalMode === 'plan') setGeminiApprovalMode(g.approvalMode);
        if (g.conversationMode === 'planning' || g.conversationMode === 'fast') setGeminiConversationMode(g.conversationMode);
      }
      if ('kimi' in remote && typeof remote.kimi === 'object') {
        const k = remote.kimi;
        if (k.model) setKimiModel(k.model);
        if (k.approvalMode === 'default' || k.approvalMode === 'auto_edit' || k.approvalMode === 'yolo' || k.approvalMode === 'plan') setKimiApprovalMode(k.approvalMode);
      }
    });
    return () => { cancelled = true; unsubApplied(); };
  }, []);

  const refreshCodexModels = useCallback((forceRefresh = false) => {
    return (window.sai as any).codexModels?.(forceRefresh).then((result: { models: CodexModelOption[]; defaultModel: string } | undefined) => {
      if (!result) return;
      if (result.models?.length) {
        codexSettingsRevisionRef.current += 1;
        codexModelsRef.current = result.models;
        codexDefaultModelRef.current = result.defaultModel;
        setCodexModels(result.models);
        const current = codexSettingsRef.current;
        const pendingModel = pendingRemoteCodexModelRef.current;
        const pendingSupported = !!pendingModel && result.models.some(option => option.id === pendingModel);
        if (pendingSupported) {
          codexSettingsTouchedRef.current.add('model');
        }
        const model = pendingSupported
          ? pendingModel
          : current.model && result.models.some(option => option.id === current.model)
            ? current.model
            : result.models.some(option => option.id === result.defaultModel) ? result.defaultModel : result.models[0]?.id || '';
        if (pendingSupported || (forceRefresh && pendingModel)) pendingRemoteCodexModelRef.current = null;
        const effort = normalizeCodexEffort(current.effort ?? 'high', result.models.find(option => option.id === model));
        const next = { ...current, model };
        if (effort) next.effort = effort;
        else delete next.effort;
        codexSettingsRef.current = next;
        setCodexModel(model);
        if (effort) setCodexEffort(effort);
        if (model !== current.model || effort !== current.effort) window.sai.settingsSet('codex', next);
      } else if (result.defaultModel) {
        codexSettingsRevisionRef.current += 1;
        codexDefaultModelRef.current = result.defaultModel;
        const model = codexSettingsRef.current.model || result.defaultModel;
        codexSettingsRef.current = { ...codexSettingsRef.current, model };
        setCodexModel(model);
      } else if (forceRefresh) {
        pendingRemoteCodexModelRef.current = null;
      }
    }).catch(() => {});
  }, []);
  refreshCodexModelsRef.current = refreshCodexModels;

  // Activate Codex model discovery only when Codex is selected. Claude remains
  // the default and must not construct the Codex backend during startup.
  useEffect(() => {
    if (aiProvider !== 'codex') return;
    refreshCodexModels(Boolean(pendingRemoteCodexModelRef.current));
  }, [aiProvider, refreshCodexModels]);

  // Prefetch the Claude models this account/org can actually use. Orgs can
  // restrict models and 1M context is gated per-org, so we don't assume every
  // Anthropic model is available — claude:models derives the real set.
  useEffect(() => {
    (window.sai as any).claudeModels?.().then((result: { models: ClaudeModelOption[] }) => {
      if (result?.models?.length) setClaudeModels(result.models);
    }).catch(() => {});
  }, []);

  // If the selected model isn't in the account's allowed set (e.g. a persisted
  // choice whose org access was revoked), fall back to the recommended/default
  // model so we never spawn the CLI with a disallowed --model. Runs whenever the
  // detected list or the selection changes, so it covers the settings-load race.
  useEffect(() => {
    if (!claudeModels.length) return;
    if (claudeModels.some(m => m.id === modelChoice)) return;
    setModelChoice(claudeModels.find(m => m.recommended)?.id ?? claudeModels[0].id);
  }, [claudeModels, modelChoice]);

  // Fetch the authenticated Antigravity model catalogue at startup.
  useEffect(() => {
    (window.sai as any).geminiModels?.().then((result: { models: { id: string; name: string }[]; defaultModel: string }) => {
      if (result?.models?.length) setGeminiModels(result.models);
      if (result?.defaultModel) setGeminiModel(prev => prev || result.defaultModel);
    });
    (window.sai as any).kimiModels?.().then((result: { models: { id: string; name: string }[]; defaultModel: string }) => {
      if (result?.models?.length) setKimiModels(result.models);
      if (result?.defaultModel) setKimiModel(prev => prev || result.defaultModel);
    });
  }, []);

  useEffect(() => {
    window.sai.getCwd().then((cwd: string) => {
      if (cwd) {
        setActiveProjectPath(cwd);
        setWorkspaces(new Map([[cwd, {
          projectPath: cwd,
          sessions: [],
          activeSession: createSession(),
          openFiles: [],
          activeFilePath: null,
          terminalIds: [],
          terminalTabs: [],
          activeTerminalId: null,
          status: 'active',
          lastActivity: Date.now(),
        }]]));
      }
    });
  }, []);

  // Relay GitHub watcher snapshots over the remote bus so the PWA can render
  // its own version of the card without polling the GitHub API itself. The
  // desktop watcher card already broadcasts via window event; we tee it.
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ messageId: string; snapshot: import('./types').GitHubWatcherSnapshot }>).detail;
      if (!detail?.messageId || !detail.snapshot?.url) return;
      void (window.sai as any).remoteEmitGithubWatcher?.({
        messageId: detail.messageId,
        url: detail.snapshot.url,
        snapshot: detail.snapshot,
      });
    };
    window.addEventListener('sai-github-watcher-snapshot', handler);
    return () => window.removeEventListener('sai-github-watcher-snapshot', handler);
  }, []);

  // One-shot global sweep at app boot: normalize stale `lastViewedAt < updatedAt`
  // rows across EVERY workspace, not just the active one. Earlier app versions
  // (and the unmount-flush path before its companion fix) bumped updatedAt
  // without bumping lastViewedAt, leaving previously-visited sessions in other
  // workspaces looking permanently unread until the user switched to them.
  // Treat app launch as a clean slate everywhere — any unread state generated
  // during this run is preserved because new save paths now stamp lastViewedAt
  // alongside updatedAt for the focused workspace and only bump updatedAt
  // when real message activity occurred.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const all = await dbGetAllSessions();
        if (cancelled) return;
        const stale = all.filter(
          s => s.lastViewedAt == null || s.lastViewedAt < s.updatedAt,
        );
        if (stale.length === 0) return;
        const now = Date.now();
        await Promise.all(stale.map(s => {
          const path = s.projectPath;
          if (!path) return Promise.resolve();
          return dbPatchSessionMeta(path, s.id, { lastViewedAt: s.updatedAt || now }).catch(() => {});
        }));
      } catch {
        // best-effort — don't block app boot on the sweep
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // Legacy swarm data cleanup: best-effort, never blocks boot.
  useEffect(() => { void dropLegacySwarmData(); }, []);

  // Migrate localStorage sessions to IndexedDB and load sessions for the active project
  useEffect(() => {
    if (!activeProjectPath) return;
    let cancelled = false;
    (async () => {
      await migrateFromLocalStorage();
      const retentionDays = await window.sai.settingsGet('historyRetention', 14);
      await dbPurgeExpired(retentionDays, purgeChatLogs);
      void migrateChatsToLog()
        .then(() => backfillLogTitles(dbGetAllSessions))
        .catch(e => console.warn('[chatlog] migration failed', e));
      await externalizeStoredImagesOnce();
      void pruneOrphanToolImagesOnce();
      void pruneModelCacheOnce();
      // Chats the phone started live only in main's log until listed here.
      await adoptLogChats(activeProjectPath, inMemorySessionIds(workspacesRef.current)).catch(() => 0);
      const sessions = await dbGetSessions(activeProjectPath);
      // Normalize lastViewedAt on load. Two cases:
      //   1. Legacy rows with no lastViewedAt field at all.
      //   2. Rows where prior versions of the periodic-save path bumped
      //      updatedAt every 30s without touching lastViewedAt, leaving
      //      lastViewedAt < updatedAt even though the user never actually
      //      missed anything. We treat app launch as a "clean slate" — any
      //      stale unread state from prior runs is cleared. Real unread
      //      state generated during this run (background workspace turn
      //      completes while user is elsewhere) keeps lastViewedAt < updatedAt
      //      because the new save paths no longer bump updatedAt without
      //      real message activity.
      const now = Date.now();
      const needsBackfill = sessions.filter(
        s => s.lastViewedAt == null || s.lastViewedAt < s.updatedAt,
      );
      if (needsBackfill.length > 0 && !cancelled) {
        await Promise.all(
          needsBackfill.map(s =>
            dbPatchSessionMeta(activeProjectPath, s.id, { lastViewedAt: s.updatedAt || now }).catch(() => {}),
          ),
        );
        for (const s of needsBackfill) {
          s.lastViewedAt = s.updatedAt || now;
        }
      }
      if (!cancelled) {
        updateWorkspace(activeProjectPath, ws => ({ ...ws, sessions }));
        // Seed the in-memory suspendedScopes set from any persisted markers
        // so the yellow indicator survives an app restart. (The backend
        // doesn't restore live processes; sessions stay "suspended" until
        // the user sends a message that respawns them.)
        const reseed = sessions
          .filter(s => s.scopeSuspended)
          .map(s => `${activeProjectPath}:${s.id}`)
          // Don't re-add a scope that streaming_start already cleared in-flight.
          // Without this guard a stale DB read races the async scopeSuspended:false
          // patch and re-marks actively-streaming sessions as suspended.
          .filter(k => !streamingScopesRef.current.has(k));
        if (reseed.length > 0) {
          setSuspendedScopes(prev => {
            const next = new Set(prev);
            for (const k of reseed) next.add(k);
            return next;
          });
        }
      }
      // Handle a deferred "switch to this workspace AND focus this session"
      // request (currently only fired by ApprovalBanner clicks).
      const pending = pendingSessionAfterSwitchRef.current;
      if (!cancelled && pending && pending.projectPath === activeProjectPath) {
        pendingSessionAfterSwitchRef.current = null;
        const target = sessions.find(s => s.id === pending.sessionId);
        if (target) handleSelectSession(pending.sessionId);
      }
    })();
    return () => { cancelled = true; };
  }, [activeProjectPath]);

  // Flush all live sessions to IndexedDB; capped at 2s so quit can never hang
  // on a stuck transaction. Kept in a ref so the quit handlers (registered
  // once with [] deps) always see the live workspace state.
  const flushAllSessionsRef = useRef(async () => {});
  flushAllSessionsRef.current = async () => {
    const flushes = computeQuitFlushes({
      workspaces: workspacesRef.current,
      wsMessages: wsMessagesRef.current,
      wsFirstLoadedIdx: wsFirstLoadedIdxRef.current,
      focusedPath: activeProjectPathRef.current,
    });
    if (flushes.length === 0) return;
    await Promise.race([
      Promise.allSettled(flushes.map(f => queueSaveSession(f.wsPath, f.session, f.fromIdx))),
      new Promise(r => setTimeout(r, 2000)),
    ]);
  };

  // Persist active sessions to IndexedDB before the window closes. This is a
  // best-effort backstop — the awaited flush happens in the quit handshake
  // (onRequestQuit → flush → confirmQuit) before the window is allowed to close.
  useEffect(() => {
    const handleBeforeUnload = () => {
      void flushAllSessionsRef.current();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, []);

  // Surface persistence failures (previously swallowed silently)
  useEffect(() => {
    const onPersistError = (e: Event) => {
      const detail = (e as CustomEvent).detail as { quota?: boolean; message?: string };
      setToast({
        message: detail?.quota
          ? 'Chat history could not be saved: storage is full. Delete old sessions in Settings.'
          : `Chat history could not be saved: ${detail?.message ?? 'unknown error'}`,
        key: Date.now(),
        tone: 'error',
      });
    };
    // A chat command (send) failed after the composer cleared; the panel restores the text.
    const onChatError = (e: Event) => {
      const detail = (e as CustomEvent).detail as { message?: string };
      setToast({ message: detail?.message ?? 'Message not sent', key: Date.now(), tone: 'error' });
    };
    window.addEventListener('sai-persist-error', onPersistError);
    window.addEventListener('sai-chat-error', onChatError);
    return () => {
      window.removeEventListener('sai-persist-error', onPersistError);
      window.removeEventListener('sai-chat-error', onChatError);
    };
  }, []);

  // Periodically persist active sessions as a safety net (every 30s)
  useEffect(() => {
    const interval = setInterval(() => {
      const focusedPath = activeProjectPathRef.current;
      workspacesRef.current.forEach((ws, wsPath) => {
        const latestMessages = wsMessagesRef.current.get(wsPath);
        if (!latestMessages || latestMessages.length === 0) return;
        // Skip the save entirely if no new messages have arrived since the
        // last persist. The earlier behaviour bumped updatedAt every 30s on
        // every workspace's active session, so on the next launch they all
        // appeared unread even though nothing had actually happened.
        if (latestMessages.length === ws.activeSession.messageCount) return;
        const now = Date.now();
        const sessionToSave = {
          ...ws.activeSession,
          messages: latestMessages,
          updatedAt: now,
          ...(wsPath === focusedPath ? { lastViewedAt: now } : {}),
          messageCount: latestMessages.length,
        };
        if (!sessionToSave.title) {
          const firstUserMsg = latestMessages.find(m => m.role === 'user');
          if (firstUserMsg) sessionToSave.title = generateSmartTitle(firstUserMsg.content);
        }
        queueSaveSession(wsPath, sessionToSave, wsFirstLoadedIdxRef.current.get(wsPath) ?? 0).then(() => {
          void refreshWorkspaceSessions(wsPath);
        }).catch(() => {});
      });
    }, 30_000);
    return () => clearInterval(interval);
  }, []);

  const [gitChangeCount, setGitChangeCount] = useState(0);

  useEffect(() => {
    if (!projectPath) return;
    const poll = () => {
      (window.sai.gitStatus(projectPath) as Promise<any>).then((status: any) => {
        const paths = new Set<string>();
        for (const item of [...(status.staged ?? []), ...(status.modified ?? []), ...(status.created ?? []), ...(status.deleted ?? []), ...(status.not_added ?? [])]) {
          paths.add(typeof item === 'string' ? item : item.path);
        }
        setGitChangeCount(paths.size);
      }).catch(() => {});
    };
    poll();
    const id = setInterval(poll, 5000);
    return () => clearInterval(id);
  }, [projectPath]);

  useEffect(() => {
    if (!projectPath) return;
    const id = setInterval(() => {
      (window.sai.gitFetch(projectPath) as Promise<void>).catch(() => {});
    }, 60000);
    return () => clearInterval(id);
  }, [projectPath]);

  // Reload-or-banner decision for a single open file whose on-disk content changed.
  // Clean file → swap in the new content (hot reload); dirty file → flag the conflict
  // banner so the user chooses. Shared by the 5s poll and the instant AI-edit trigger.
  const applyExternalChange = useCallback(async (projectPath: string, filePath: string) => {
    const ws = workspacesRef.current.get(projectPath);
    const file = ws?.openFiles.find(f => f.path === filePath);
    if (!file || isModelFile(file.path)) return;
    if (file.isDirty) {
      setExternallyModified(prev => (prev.has(filePath) ? prev : new Set([...prev, filePath])));
      return;
    }
    try {
      const [content, { mtime }] = await Promise.all([
        window.sai.fsReadFile(filePath) as Promise<string>,
        window.sai.fsMtime(filePath) as Promise<{ mtime: number }>,
      ]);
      updateWorkspace(projectPath, w => ({
        ...w,
        openFiles: w.openFiles.map(f =>
          f.path === filePath
            ? { ...f, content, savedContent: content, isDirty: false, diskMtime: mtime }
            : f
        ),
      }));
    } catch {
      // File may have been deleted/moved between the signal and the read; ignore.
    }
  }, [updateWorkspace]);

  // Re-check each open editor file's mtime and hot-reload (or flag a conflict) any that
  // changed on disk. Reads each file by ITS OWN path, so it's robust to path-normalization
  // differences (e.g. a `/home` → `/var/home` home symlink) between the editor's open path
  // and whatever absolute form an external writer — including the AI — reports. Shared by
  // the 5s poll and the instant AI-edit trigger.
  const resyncOpenFiles = useCallback(async (projectPath: string) => {
    const ws = workspacesRef.current.get(projectPath);
    if (!ws) return;
    const editorFiles = ws.openFiles.filter(
      f => f.viewMode === 'editor' && f.diskMtime !== undefined && !isModelFile(f.path)
    );
    for (const file of editorFiles) {
      try {
        const { mtime } = await (window.sai.fsMtime(file.path) as Promise<{ mtime: number }>);
        if (mtime <= file.diskMtime!) continue;
        await applyExternalChange(projectPath, file.path);
      } catch {
        // File may have been deleted or moved; ignore
      }
    }
  }, [applyExternalChange]);

  // The claude:message effect subscribes once (empty deps) and reads live values via refs,
  // so expose the latest resync through a ref to avoid a stale closure.
  const resyncOpenFilesRef = useRef(resyncOpenFiles);
  resyncOpenFilesRef.current = resyncOpenFiles;

  useEffect(() => {
    if (!projectPath) return;
    const id = setInterval(() => { void resyncOpenFiles(projectPath); }, 5000);
    return () => clearInterval(id);
  }, [projectPath, resyncOpenFiles]);

  // Global Ctrl+H handler for chat history sidebar
  useKeybinding('chatHistory.toggle', useCallback((e) => {
    e.preventDefault();
    setSidebarOpen(prev => prev === 'chats' ? null : 'chats');
  }, []));

  // Global Ctrl+Shift+F / Cmd+Shift+F handler for search sidebar
  useKeybinding('search.toggle', useCallback((e) => {
    e.preventDefault();
    setSidebarOpen(prev => prev === 'search' ? null : 'search');
  }, []));

  useEffect(() => {
    const cleanup = window.sai.onWorkspaceSuspended?.((suspendedPath: string) => {
      updateWorkspace(suspendedPath, ws => ({
        ...ws,
        status: 'suspended',
        terminalIds: [], // PTYs are dead
      }));
    });
    return cleanup;
  }, [updateWorkspace]);

  useEffect(() => {
    if (!activeProjectPath) return;
    const ws = getWorkspace(activeProjectPath);
    if (!ws || ws.status !== 'suspended') return;
    // Mark as active, assign fresh uids so TerminalInstances remount, reset PTY ids
    updateWorkspace(activeProjectPath, ws => {
      const newTabs = ws.terminalTabs.map((t, i) => ({
        ...t,
        uid: ++tabUidCounter.current,
        id: 0, // PTY dead, will be reassigned by onTerminalReady
      }));
      return {
        ...ws,
        status: 'active',
        terminalTabs: newTabs,
        activeTerminalId: newTabs.length > 0 ? newTabs[0].uid : null,
      };
    });
  }, [activeProjectPath, getWorkspace, updateWorkspace]);

  // Listen for background workspace completions
  // Track busy scope count per workspace so overlapping chat+terminal don't cancel each other
  const busyScopeCountRef = useRef(new Map<string, number>());
  // Which turn each scope is currently counted for in busyScopeCountRef. A scope
  // contributes exactly ONE busy slot: streaming_start increments only when the
  // scope isn't already counted (re-arms after waits just update the turn), and
  // turn-ends decrement only when they end the counted turn (a result/done pair
  // for the same turn decrements once, not twice). Without this, workspaces
  // running multiple scopes lost their busy indicator after the first turn ended.
  const busyTurnByScopeRef = useRef(new Map<string, number>());
  // The completion toast/badge is deferred 300ms after a workspace's last busy
  // scope ends. Sending again mid-stream (or Stop-then-send) makes the backend
  // emit a synthetic done for the superseded turn immediately followed by the
  // new turn's streaming_start — so the workspace flashed "has finished" while
  // it was thinking on the fresh message. Any streaming_start for the workspace
  // cancels a pending completion: it never finished.
  const pendingCompletionTimerRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  // Release a scope's busy slot outside the normal turn-end path (session
  // deleted, scheduled-wakeup grace expired). Safe against the late done/result
  // for the same turn: once the scope is no longer counted, the turn-end
  // handler's endsCountedTurn check makes its own decrement a no-op. Never
  // fires the completion toast/notification — nothing finished.
  const releaseBusySlot = useCallback((projectPath: string, scopeKey: string) => {
    if (!busyTurnByScopeRef.current.has(scopeKey)) return;
    busyTurnByScopeRef.current.delete(scopeKey);
    const count = busyScopeCountRef.current.get(projectPath) || 0;
    const newCount = Math.max(0, count - 1);
    busyScopeCountRef.current.set(projectPath, newCount);
    if (newCount === 0) {
      setBusyWorkspaces(prev => {
        if (!prev.has(projectPath)) return prev;
        const next = new Set(prev);
        next.delete(projectPath);
        return next;
      });
    }
  }, []);
  useEffect(() => {
    const cleanup = window.sai.claudeOnMessage((msg: any) => {
      if (!msg.projectPath) return;
      setLiveScopes(prev => applyLiveEvent(prev, msg, Date.now()));
      // Hot-reload open files the AI edits: note each edit tool_use, then when its
      // tool_result reports success, re-sync open files by mtime. We don't match the AI's
      // reported path against open files — they can differ (symlinked home, normalization);
      // the mtime resync reads each open file by its own path, which always resolves.
      // Codex sends session_id after streaming_start (it comes from the first
      // Codex output line). Update chatStreamingSessionRef so isStreaming stays
      // true — without this, isStreaming flips false the moment session_id
      // arrives because chatStreamingSessionRef still has null from streaming_start.
      if (msg.type === 'session_id' && (msg.scope || 'chat') === 'chat' && msg.sessionId) {
        chatStreamingSessionRef.current.set(msg.projectPath, msg.sessionId);
      }
      if (msg.type === 'session_id' && msg.scope && msg.scope !== 'chat' && msg.sessionId) {
        const provider = resolveScopedProvider(
          msg.projectPath,
          msg.scope,
          workspacesRef.current,
          activeProjectPathRef.current === msg.projectPath ? aiProviderRef.current : undefined,
        );
        if (provider === 'codex') {
          const scopedKey = `${msg.projectPath}:${msg.scope}`;
          codexSessionIdByScopeRef.current.set(scopedKey, msg.sessionId);
          updateWorkspace(msg.projectPath, workspace => {
            const patch = (session: ChatSession): ChatSession => session.id === msg.scope
              ? { ...session, aiProvider: 'codex', codexSessionId: msg.sessionId }
              : session;
            const activeSession = patch(workspace.activeSession);
            const sessions = workspace.sessions.map(patch);
            if (activeSession === workspace.activeSession
                && sessions.every((session, index) => session === workspace.sessions[index])) {
              return workspace;
            }
            return { ...workspace, activeSession, sessions };
          });
          void dbPatchSessionMeta(msg.projectPath, msg.scope, {
            aiProvider: 'codex',
            codexSessionId: msg.sessionId,
          }).catch(() => { /* the first-user save retries after creating the row */ });
        }
      }
      if (msg.type === 'assistant') {
        for (const { id } of extractEditToolUses(msg.message?.content, msg.projectPath)) {
          pendingEditsRef.current.add(id);
        }
      } else if (msg.type === 'user') {
        let editCompleted = false;
        for (const id of successfulToolResultIds(msg.message?.content)) {
          if (pendingEditsRef.current.delete(id)) editCompleted = true;
        }
        if (editCompleted) void resyncOpenFilesRef.current(msg.projectPath);
      }
      // Use composite key (projectPath:scope) for turnSeq tracking
      const scopeKey = `${msg.projectPath}:${msg.scope || 'chat'}`;
      if (msg.type === 'followup') {
        // Never turnSeq-guarded: 'none' carries the judged (older) turn's seq and
        // the backend already drops stale verdicts.
        setFollowUpScopes(prev => {
          if (msg.state === 'none') {
            if (!prev.has(scopeKey)) return prev;
            const next = new Map(prev); next.delete(scopeKey); return next;
          }
          const cur = prev.get(scopeKey);
          if (cur && cur.state === msg.state && cur.waitingFor === (msg.waitingFor ?? null)) return prev;
          return new Map(prev).set(scopeKey, { state: msg.state, waitingFor: msg.waitingFor ?? null });
        });
        return;
      }
      if (msg.type === 'scope_suspended') {
        setSuspendedScopes(prev => prev.has(scopeKey) ? prev : new Set(prev).add(scopeKey));
        // Persist so the yellow indicator survives an app restart. Regular
        // chats use scope === sessionId; the legacy 'chat' default scope
        // isn't backed by a session row and we just skip persistence.
        const scope = msg.scope || 'chat';
        if (scope !== 'chat') {
          void dbPatchSessionMeta(msg.projectPath, scope, { scopeSuspended: true }).catch(() => {});
        }
        return;
      }
      if (msg.type === 'streaming_start') {
        if (msg.turnSeq != null) wsTurnSeqRef.current.set(scopeKey, msg.turnSeq);
        const countedTurn = busyTurnByScopeRef.current.get(scopeKey);
        if (countedTurn == null) {
          const count = busyScopeCountRef.current.get(msg.projectPath) || 0;
          busyScopeCountRef.current.set(msg.projectPath, count + 1);
        }
        busyTurnByScopeRef.current.set(scopeKey, msg.turnSeq ?? countedTurn ?? 0);
        // A turn starting here cancels the deferred "has finished" from the
        // superseded turn's done — the workspace is thinking, not done.
        const pendingCompletion = pendingCompletionTimerRef.current.get(msg.projectPath);
        window.sai.devlog?.('streamingStart', {
          projectPath: msg.projectPath, scope: msg.scope || 'chat',
          turnSeq: msg.turnSeq ?? null,
          cancelledPendingCompletion: Boolean(pendingCompletion),
        });
        if (pendingCompletion) {
          clearTimeout(pendingCompletion);
          pendingCompletionTimerRef.current.delete(msg.projectPath);
        }
        setBusyWorkspaces(prev => new Set(prev).add(msg.projectPath));
        setCompletedWorkspaces(prev => {
          if (!prev.has(msg.projectPath)) return prev;
          const next = new Set(prev);
          next.delete(msg.projectPath);
          return next;
        });
        if ((msg.scope || 'chat') === 'chat') {
          chatStreamingSessionRef.current.set(msg.projectPath, (msg.sessionId ?? null) as string | null);
          setChatStreamingWorkspaces(prev => prev.has(msg.projectPath) ? prev : new Set(prev).add(msg.projectPath));
        }
        setStreamingScopes(prev => prev.has(scopeKey) ? prev : new Set(prev).add(scopeKey));
        setFollowUpScopes(prev => {
          if (!prev.has(scopeKey)) return prev;
          const next = new Map(prev); next.delete(scopeKey); return next;
        });
        // Clear any waiting state for this scope — the turn has resumed.
        setWaitingScopes(prev => {
          if (!prev.has(scopeKey)) return prev;
          const next = new Map(prev); next.delete(scopeKey); return next;
        });
        // Process is alive again — clear any suspended marker for this scope.
        setSuspendedScopes(prev => {
          if (!prev.has(scopeKey)) return prev;
          const next = new Set(prev);
          next.delete(scopeKey);
          return next;
        });
        const scope = msg.scope || 'chat';
        if (scope !== 'chat') {
          void dbPatchSessionMeta(msg.projectPath, scope, { scopeSuspended: false }).catch(() => {});
        }
      }
      if (msg.type === 'approval_needed') {
        const scopeForApproval = msg.scope || 'chat';
        setApprovalSessions(prev => {
          const next = new Map(prev);
          const inner = new Map(next.get(msg.projectPath) ?? new Map<string, PendingApproval>());
          inner.set(scopeForApproval, approvalFromMessage(msg));
          next.set(msg.projectPath, inner);
          return next;
        });
        // Badge once per pending approval, not once per event: a re-emitted
        // approval_needed for a scope that's already awaiting must not inflate
        // the taskbar count (the matching resolve only decrements once).
        const alreadyAwaiting = approvalSessionsRef.current.get(msg.projectPath)?.has(scopeForApproval) ?? false;
        if (!alreadyAwaiting && msg.projectPath !== activeProjectPathRef.current) {
          setNotificationCounts(p => {
            const next = new Map(p);
            next.set(msg.projectPath, (next.get(msg.projectPath) || 0) + 1);
            return next;
          });
        }
      }
      if (msg.type === 'question_needed' || msg.type === 'plan_review_needed') {
        const key = `${msg.projectPath}:${msg.scope || 'chat'}`;
        const alreadyWaiting = awaitingQuestionScopesRef.current.has(key);
        setAwaitingQuestionScopes(prev => applyQuestionEvent(prev, msg));
        if (!alreadyWaiting && msg.projectPath !== activeProjectPathRef.current) {
          setNotificationCounts(p => {
            const next = new Map(p);
            next.set(msg.projectPath, (next.get(msg.projectPath) || 0) + 1);
            return next;
          });
        }
      }
      if (msg.type === 'question_answered' || msg.type === 'plan_review_answered') {
        // Answering releases the badge slot the matching *_needed claimed.
        const key = `${msg.projectPath}:${msg.scope || 'chat'}`;
        if (awaitingQuestionScopesRef.current.has(key)) {
          setNotificationCounts(p => {
            const cur = p.get(msg.projectPath);
            if (!cur) return p;
            const next = new Map(p);
            if (cur <= 1) next.delete(msg.projectPath);
            else next.set(msg.projectPath, cur - 1);
            return next;
          });
        }
        setAwaitingQuestionScopes(prev => applyQuestionEvent(prev, msg));
      }
      if (msg.type === 'approval_resolved') {
        const resolvedScope = msg.scope || 'chat';
        // Release the badge slot the matching approval_needed claimed. Gated
        // on a real pending entry so auto-approvals (which never surfaced UI
        // or badged) can't drive the count negative.
        if (approvalSessionsRef.current.get(msg.projectPath)?.has(resolvedScope)) {
          setNotificationCounts(p => {
            const cur = p.get(msg.projectPath);
            if (!cur) return p;
            const next = new Map(p);
            if (cur <= 1) next.delete(msg.projectPath);
            else next.set(msg.projectPath, cur - 1);
            return next;
          });
        }
        setApprovalSessions(prev => {
          const inner = prev.get(msg.projectPath);
          if (!inner || !inner.has(resolvedScope)) return prev;
          const next = new Map(prev);
          const innerNext = new Map(inner);
          innerNext.delete(resolvedScope);
          if (innerNext.size === 0) next.delete(msg.projectPath);
          else next.set(msg.projectPath, innerNext);
          return next;
        });
      }
      // Treat 'result' as authoritative end-of-turn — clear busy immediately
      // so the titlebar spinner doesn't stay stuck if the 'done' message is lost.
      if (msg.type === 'result' || msg.type === 'done') {
        setAwaitingQuestionScopes(prev => applyQuestionEvent(prev, msg));
        // Ignore a turn-end message (`result` OR `done`) from a SUPERSEDED turn.
        // When a follow-up is sent mid-flight (interrupt / autonomous chaining), the
        // prior turn's `result` arrives tagged with the old turnSeq while the new turn
        // is already streaming; without this guard it would clear streamingScopes and
        // strip the Stop button + thinking indicator mid-response. `done` was already
        // guarded here; `result` now shares the same check via turnEndIsStale.
        // Busy counting is NOT touched here: the backend emits a pre-emptive,
        // non-stale `done` for the superseded turn at interrupt time (CLI protocol),
        // so its busy slot is already released — a second decrement here is what
        // used to zero the count while sibling scopes were still streaming.
        if (turnEndIsStale(msg.turnSeq, wsTurnSeqRef.current.get(scopeKey))) {
          window.sai.devlog?.('turnEnd.stale', {
            projectPath: msg.projectPath, scope: msg.scope || 'chat', type: msg.type,
            turnSeq: msg.turnSeq ?? null, wsTurnSeq: wsTurnSeqRef.current.get(scopeKey) ?? null,
          });
          return;
        }
        // Branch on wait classification before entering the completion path.
        const waitMeta = (msg as any).wait as WaitMeta | undefined;
        const isWait = !!waitMeta && waitMeta.kind !== 'none';
        // Backend-tagged continuation boundary (an SDK result with no assistant
        // turns and no text). The scope resumes on its own about a second
        // later, so announcing "has finished" is a lie. Busy accounting still
        // runs below — holding the slot on a continuation that never resumed
        // would strand the workspace as permanently busy.
        const isContinuation = (msg as any).continuation === true;
        if (isWait) {
          // A wait is NOT a completion: stop the thinking indicator but do not
          // notify, toast, or mark the workspace finished. Show the waiting state.
          setWaitingScopes(prev => {
            const next = new Map(prev);
            next.set(scopeKey, { wait: waitMeta!, startedAtMs: Date.now() });
            return next;
          });
          setStreamingScopes(prev => {
            if (!prev.has(scopeKey)) return prev;
            const next = new Set(prev); next.delete(scopeKey); return next;
          });
          setLiveScopes(prev => dropLive(prev, [scopeKey]));
          if ((msg.scope || 'chat') === 'chat') {
            chatStreamingSessionRef.current.delete(msg.projectPath);
            setChatStreamingWorkspaces(prev => {
              if (!prev.has(msg.projectPath)) return prev;
              const next = new Set(prev); next.delete(msg.projectPath); return next;
            });
          }
          return; // skip the completion/notification path entirely
        }
        // Not a wait — a real end clears any lingering waiting state for this scope.
        setWaitingScopes(prev => {
          if (!prev.has(scopeKey)) return prev;
          const next = new Map(prev); next.delete(scopeKey); return next;
        });
        wsTurnSeqRef.current.set(scopeKey, -1);
        // Mirror a background chat's turn into IndexedDB (session row, sidebar
        // counts, search/export/titles). Its content comes from the durable
        // log — the source of truth — never from renderer buffers. The visible
        // chat's panel hands App its own state via onTurnComplete.
        {
          const scope = msg.scope || 'chat';
          const visible = msg.projectPath === activeProjectPathRef.current
            && workspacesRef.current.get(msg.projectPath)?.activeSession.id === scope;
          if (scope !== 'chat' && !visible) {
            const turnErrored = isTurnErrored(msg);
            const wsPath = msg.projectPath;
            void (async () => {
              try {
                const messages = await readChatMessages(scope).catch(() => null);
                const sessions = await dbGetSessions(wsPath);
                const targetSession = sessions.find(s => s.id === scope);
                if (!targetSession) return;
                const scopedCodexSessionId = codexSessionIdByScopeRef.current.get(`${wsPath}:${scope}`);
                const patch = {
                  ...(scopedCodexSessionId
                    ? { aiProvider: 'codex' as const, codexSessionId: scopedCodexSessionId }
                    : {}),
                  updatedAt: Date.now(),
                  lastTurnErrored: turnErrored ? true : false,
                };
                if (messages && messages.length > 0) {
                  await queueSaveSession(wsPath, { ...targetSession, ...patch, messages, messageCount: messages.length }, 0);
                } else {
                  // List rows are messageless: a full save would wipe the stored messages.
                  await dbPatchSessionMeta(wsPath, scope, patch);
                }
                // Refresh sessions list so sidebar message counts update.
                await refreshWorkspaceSessions(wsPath);
              } catch (err) {
                // eslint-disable-next-line no-console
                console.error('background-session: persist messages failed', err);
              }
            })();
          }
        }
        if ((msg.scope || 'chat') === 'chat') {
          chatStreamingSessionRef.current.delete(msg.projectPath);
        }
        setStreamingScopes(prev => {
          if (!prev.has(scopeKey)) return prev;
          const next = new Set(prev);
          next.delete(scopeKey);
          return next;
        });
        setLiveScopes(prev => dropLive(prev, [scopeKey]));
        // Release this scope's busy slot — once per turn, not once per message.
        // `result` and `done` arrive as a pair for the same turn; only the first
        // (which still finds the scope counted) decrements. A turn-end with a
        // turnSeq that doesn't match the counted turn releases nothing.
        const countedTurn = busyTurnByScopeRef.current.get(scopeKey);
        const endsCountedTurn = countedTurn != null && (msg.turnSeq == null || countedTurn === msg.turnSeq);
        if (endsCountedTurn) {
          busyTurnByScopeRef.current.delete(scopeKey);
          const count = busyScopeCountRef.current.get(msg.projectPath) || 0;
          const newCount = Math.max(0, count - 1);
          busyScopeCountRef.current.set(msg.projectPath, newCount);
          // Only remove from busyWorkspaces when ALL scopes are done
          if (newCount === 0) {
            setBusyWorkspaces(prev => {
              if (!prev.has(msg.projectPath)) return prev;
              const next = new Set(prev);
              next.delete(msg.projectPath);
              return next;
            });
            // Scheduled HERE, not inside the updater above: React runs updaters
            // during the batch flush, i.e. AFTER this listener returns — so a
            // streaming_start arriving in the same tick could not cancel a timer
            // that didn't exist yet.
            window.sai.devlog?.('turnEnd.completion', {
              projectPath: msg.projectPath, scope: msg.scope || 'chat', type: msg.type,
              turnSeq: msg.turnSeq ?? null,
              activeProjectPath: activeProjectPathRef.current,
              isActive: msg.projectPath === activeProjectPathRef.current,
              isContinuation,
              willToast: msg.projectPath !== activeProjectPathRef.current && !isContinuation,
            });
            if (msg.projectPath !== activeProjectPathRef.current && !isContinuation) {
              const completionPath = msg.projectPath;
              const wsName = basename(completionPath);
              const prevTimer = pendingCompletionTimerRef.current.get(completionPath);
              if (prevTimer) clearTimeout(prevTimer);
              pendingCompletionTimerRef.current.set(completionPath, setTimeout(() => {
                pendingCompletionTimerRef.current.delete(completionPath);
                setCompletedWorkspaces(p => new Set(p).add(completionPath));
                setNotificationCounts(p => {
                  const next = new Map(p);
                  next.set(completionPath, (next.get(completionPath) || 0) + 1);
                  return next;
                });
                window.sai.devlog?.('toast.finished', { projectPath: completionPath });
                setToast({ message: `${wsName} has finished`, key: Date.now() });
              }, 300));
            }
          }
        }
        // Clear chatStreamingWorkspaces whenever the chat scope ends.
        // Placed after setBusyWorkspaces; React 18 auto-batches all setState
        // calls in the same synchronous handler so no extra render is produced.
        if ((msg.scope || 'chat') === 'chat') {
          setChatStreamingWorkspaces(prev => {
            if (!prev.has(msg.projectPath)) return prev;
            const next = new Set(prev);
            next.delete(msg.projectPath);
            return next;
          });
        }
      }
    });
    return cleanup;
  }, []);


  // Accordion state
  const [expanded, setExpanded] = useState<PanelId[]>(['chat', 'terminal']);
  // Split ratio: fraction of available space given to the first expanded panel (0.0–1.0)
  const [splitRatio, setSplitRatio] = useState(0.66);
  const [isDragging, setIsDragging] = useState(false);
  const mainContentRef = useRef<HTMLDivElement>(null);

  const togglePanel = useCallback((panel: PanelId) => {
    setExpanded((prev: PanelId[]) => {
      // Focused chat mode: chat stays at 66%, editor/terminal toggle in the 34% slot
      if (focusedChat) {
        if (panel === 'chat') {
          if (prev.includes('chat')) {
            const next = prev.filter(p => p !== 'chat') as PanelId[];
            return next.length === 0 ? prev : next;
          }
          return prev.includes('chat') ? prev : (['chat' as PanelId, ...prev.filter(p => p !== 'chat')].slice(0, 2) as PanelId[]);
        }
        // Editor or terminal: swap into the secondary slot alongside chat
        if (prev.includes(panel)) {
          const next = prev.filter(p => p !== panel) as PanelId[];
          return next.length === 0 ? prev : next;
        }
        if (prev.includes('chat')) {
          setSplitRatio(0.66);
          return ['chat', panel] as PanelId[];
        }
        return [...prev, panel].slice(0, 2) as PanelId[];
      }

      // Default mode
      if (prev.includes(panel)) {
        const next = prev.filter(p => p !== panel) as PanelId[];
        if (next.length === 0) return prev;
        setSplitRatio(0.66);
        return next;
      } else {
        const next = [...prev, panel] as PanelId[];
        setSplitRatio(0.66);
        return next.length > 2 ? next.slice(1) as PanelId[] : next;
      }
    });
  }, [focusedChat]);

  // Drag handling — listeners registered synchronously in onMouseDown to avoid
  // a race where mouseup fires before useEffect registers the listener.
  const hasFiles = openFiles.length > 0;
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const hasFilesRef = useRef(hasFiles);
  hasFilesRef.current = hasFiles;

  const handleDragStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setIsDragging(true);

    const handleMouseMove = (e: MouseEvent) => {
      if (!mainContentRef.current) return;
      const rect = mainContentRef.current.getBoundingClientRect();
      const curHasFiles = hasFilesRef.current;
      const curExpanded = expandedRef.current;
      const panels: PanelId[] = curHasFiles ? ['chat', 'editor', 'terminal'] : ['chat', 'terminal'];
      const expandedPanels = panels.filter(p => curExpanded.includes(p));
      const barHeight = panels.length * 32;
      const handleHeight = 6;
      const availableHeight = rect.height - barHeight - handleHeight;
      const mouseY = e.clientY - rect.top;

      let firstBarOffset = 0;
      for (const p of panels) {
        if (p === expandedPanels[0]) break;
        firstBarOffset += 32;
      }
      const relativeY = mouseY - firstBarOffset - 32;
      const ratio = Math.max(0.15, Math.min(0.85, relativeY / availableHeight));
      setSplitRatio(ratio);
    };

    const handleMouseUp = () => {
      setIsDragging(false);
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };

    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
  }, []);

  // Determine which panels are visible and which are expanded
  const allPanels: PanelId[] = hasFiles ? ['chat', 'editor', 'terminal'] : ['chat', 'terminal'];
  const expandedPanels = allPanels.filter(p => expanded.includes(p));
  const twoExpanded = expandedPanels.length === 2;

  const handleFileClick = useCallback((file: GitFile) => {
    if (!activeProjectPath) return;
    updateWorkspace(activeProjectPath, ws => {
      const exists = ws.openFiles.some(f => f.path === file.path);
      return {
        ...ws,
        openFiles: exists ? ws.openFiles : [...ws.openFiles, { path: file.path, viewMode: 'diff', file, diffMode: 'unified' }],
        activeFilePath: file.path,
      };
    });
    setExpanded(prev => {
      if (prev.includes('editor')) return prev;
      if (focusedChat && prev.includes('chat')) {
        setSplitRatio(0.66);
        return ['chat', 'editor'];
      }
      const next = [...prev, 'editor' as PanelId];
      setSplitRatio(0.66);
      return next.length > 2 ? next.slice(1) : next;
    });
  }, [activeProjectPath, updateWorkspace, focusedChat]);

  // canvasOpts.auto: an automatic open (agent-written canvas). It keeps the chat expanded so the
  // user never loses sight of the conversation mid-turn.
  const handleFileOpen = useCallback(async (filePath: string, line?: number, canvasOpts?: { canvasSource?: boolean; auto?: boolean }) => {
    if (!activeProjectPath) return;
    // A plain open of this project's canvas (explorer, chat link) shows it in the chat's canvas
    // sidebar, which joins it to the chat's tabs. Source view and jumps to a line stay in the editor.
    if (!canvasOpts && line == null && expandedRef.current.includes('chat') && canvasOpenRef.current
      && isProjectCanvas(activeProjectPath, filePath)) {
      canvasOpenRef.current(filePath);
      return;
    }
    try {
      if (isImageFile(filePath) || isModelFile(filePath)) {
        const { mtime } = await window.sai.fsMtime(filePath) as { mtime: number };
        updateWorkspace(activeProjectPath, ws => {
          const exists = ws.openFiles.some(f => f.path === filePath);
          return {
            ...ws,
            openFiles: exists
              ? ws.openFiles
              : [...ws.openFiles, { path: filePath, viewMode: 'editor' as const, diskMtime: mtime }],
            activeFilePath: filePath,
          };
        });
      } else {
        const [content, { mtime }] = await Promise.all([
          window.sai.fsReadFile(filePath) as Promise<string>,
          window.sai.fsMtime(filePath) as Promise<{ mtime: number }>,
        ]);
        // Canvas view <-> source switch; a clean source buffer picks up the latest disk content.
        const canvasPatch = (f?: OpenFile) => canvasOpts
          ? { canvasSource: canvasOpts.canvasSource, ...(!f?.isDirty && { content, savedContent: content, diskMtime: mtime }) }
          : {};
        updateWorkspace(activeProjectPath, ws => {
          const exists = ws.openFiles.some(f => f.path === filePath);
          return {
            ...ws,
            openFiles: exists
              ? ws.openFiles.map(f => f.path === filePath ? { ...f, pendingLine: line, ...canvasPatch(f) } : f)
              : [...ws.openFiles, { path: filePath, viewMode: 'editor', content, savedContent: content, diskMtime: mtime, pendingLine: line, ...canvasPatch() }],
            activeFilePath: filePath,
          };
        });
      }
      setExpanded(prev => {
        const next = expandEditorPanel(prev, focusedChat || !!canvasOpts?.auto);
        if (next !== prev) setSplitRatio(0.66);
        return next;
      });
    } catch {
      // File couldn't be read
    }
  }, [activeProjectPath, updateWorkspace, focusedChat]);
  handleFileOpenRef.current = handleFileOpen;

  const doFileClose = useCallback((path: string) => {
    if (!activeProjectPath) return;
    updateWorkspace(activeProjectPath, ws => {
      const next = ws.openFiles.filter(f => f.path !== path);
      let newActive = ws.activeFilePath;
      if (next.length === 0) {
        newActive = null;
        setExpanded(['chat', 'terminal']);
        setSplitRatio(0.66);
      } else if (path === ws.activeFilePath) {
        const idx = ws.openFiles.findIndex(f => f.path === path);
        newActive = next[Math.min(idx, next.length - 1)].path;
      }
      return { ...ws, openFiles: next, activeFilePath: newActive };
    });
  }, [activeProjectPath, updateWorkspace]);

  // Live canvases (.sai/canvas/*.md): watch every open workspace, auto-open + deliver for the active one.
  const { streamingWs: canvasStreamingWs, chatBusy: canvasChatBusy } = canvasLiveness(chatStreamingWorkspaces, streamingScopes, activeProjectPath, activeSession.id);
  // Right canvas sidebar: follows the chat on screen and shows only that chat's canvases.
  const canvasChatKey = activeProjectPath ? `${activeProjectPath}:${activeSession.id}` : null;
  const canvasSidebar = useChatCanvasSidebar(canvasChatKey);
  const { setChatCanvases } = canvasSidebar;
  useEffect(() => {
    if (!activeProjectPath || !canvasChatKey) return;
    const msgs = wsMessagesRef.current.get(activeProjectPath) ?? activeSession.messages;
    setChatCanvases(canvasChatKey, deriveChatCanvasTouches(msgs, activeProjectPath));
  }, [canvasChatKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const canvas = useCanvasController({
    showCanvas: canvasSidebar.show,
    projectPath: activeProjectPath,
    chatKey: activeProjectPath ? activeSession.id || 'chat' : null,
    chatBusy: canvasChatBusy,
    openWorkspaces: [...workspaces.keys()],
    isAgentLive: (ws) => workspaceAgentLive(ws, canvasStreamingWs, backgroundTasksByScope, (t) => !isTerminalDetail(t)),
    liveChats: (ws) => workspaceLiveChats(ws, streamingScopes, backgroundTasksByScope, (t) => !isTerminalDetail(t)),
    sendRef: chatSendTextRef,
    getOpenFiles: (ws) => workspacesRef.current.get(ws)?.openFiles ?? [],
    openFile: (p, o) => { void handleFileOpen(p, undefined, o); },
    closeFile: doFileClose,
    patchTabs: (ws, fn) => updateWorkspace(ws, (w) => ({ ...w, ...fn(w) })),
  });
  canvasOpenRef.current = canvas.openCanvas;

  const handleFileClose = useCallback((path: string) => {
    if (!activeProjectPath) return;
    const ws = workspaces.get(activeProjectPath);
    const file = ws?.openFiles.find(f => f.path === path);
    const isDirty = file?.viewMode === 'editor' && !!file.isDirty;
    if (isDirty) {
      setPendingClose(path);
    } else {
      doFileClose(path);
    }
  }, [activeProjectPath, workspaces, doFileClose]);

  const handleCloseAllFiles = useCallback(() => {
    if (!activeProjectPath) return;
    updateWorkspace(activeProjectPath, ws => ({
      ...ws,
      openFiles: [],
      activeFilePath: null,
    }));
    setExpanded(['chat', 'terminal']);
    setSplitRatio(0.66);
  }, [activeProjectPath, updateWorkspace]);

  const handleDiffModeChange = useCallback((path: string, mode: 'unified' | 'split') => {
    if (!activeProjectPath) return;
    updateWorkspace(activeProjectPath, ws => ({
      ...ws,
      openFiles: ws.openFiles.map(f => f.path === path ? { ...f, diffMode: mode } : f),
    }));
  }, [activeProjectPath, updateWorkspace]);

  const handleToggleMdPreview = useCallback((path: string) => {
    if (!activeProjectPath) return;
    // A canvas's "preview" is its canvas view.
    if (isCanvasFile(path)) {
      const f = workspacesRef.current.get(activeProjectPath)?.openFiles.find(x => x.path === path);
      if (f?.canvasSource) canvas.openCanvas(path); else canvas.openSource(path);
      return;
    }
    updateWorkspace(activeProjectPath, ws => ({
      ...ws,
      openFiles: ws.openFiles.map(f =>
        f.path === path ? { ...f, mdPreview: !f.mdPreview } : f
      ),
    }));
  }, [activeProjectPath, updateWorkspace, canvas.openCanvas, canvas.openSource]);

  useKeybinding('markdownPreview.toggle', useCallback((e) => {
    e.preventDefault();
    if (!activeProjectPath) return;
    const ws = workspaces.get(activeProjectPath);
    const activePath = ws?.activeFilePath;
    if (activePath && activePath.endsWith('.md')) {
      handleToggleMdPreview(activePath);
    }
  }, [activeProjectPath, workspaces, handleToggleMdPreview]));

  // Mark a workspace's active session as viewed — bump lastViewedAt (persisted +
  // in-memory), the same signal that clears a session's unread "!". Without this,
  // visiting a workspace clears the raw completed flag but computeCompletedWorkspaces
  // re-flags it as unread (updatedAt > lastViewedAt) the moment focus moves away, so
  // the green "completed" squircle never durably clears on visit.
  const markActiveSessionViewed = useCallback((projectPath: string) => {
    const ws = workspacesRef.current.get(projectPath);
    const sid = ws?.activeSession?.id;
    if (!ws || !sid) return;
    const viewedAt = Date.now();
    void dbPatchSessionMeta(projectPath, sid, { lastViewedAt: viewedAt }).catch(() => {});
    updateWorkspace(projectPath, w => ({
      ...w,
      activeSession: { ...w.activeSession, lastViewedAt: viewedAt },
      sessions: w.sessions.map(s => s.id === sid ? { ...s, lastViewedAt: viewedAt } : s),
    }));
  }, [updateWorkspace]);

  const handleProjectSwitch = useCallback((newPath: string) => {
    setActiveMetaRuntime(null);
    if (newPath === activeProjectPath) return;
    window.sai.openRecentProject(newPath);
    setWorkspaces(prev => {
      const next = new Map(prev);
      if (!next.has(newPath)) {
        next.set(newPath, {
          projectPath: newPath,
          sessions: [],
          activeSession: createSession(),
          openFiles: [],
          activeFilePath: null,
          terminalIds: [],
          terminalTabs: [],
          activeTerminalId: null,
          status: 'active',
          lastActivity: Date.now(),
        });
      } else {
        const ws = next.get(newPath)!;
        next.set(newPath, { ...ws, status: 'active', lastActivity: Date.now() });
      }
      return next;
    });
    setActiveProjectPath(newPath);
    setCompletedWorkspaces(prev => {
      const next = new Set(prev);
      next.delete(newPath);
      return next;
    });
    setNotificationCounts(prev => {
      if (!prev.has(newPath)) return prev;
      const next = new Map(prev);
      next.delete(newPath);
      return next;
    });
    // Tie the green-squircle clear to the unread "!" mechanism: visiting marks the
    // workspace's active session viewed so it isn't re-flagged after you switch away.
    // The OUTGOING workspace is stamped too — its content was on screen until this
    // moment, so the periodic flush bumping updatedAt after we leave must not
    // re-flag messages the user already watched arrive.
    for (const path of workspaceSwitchViewStamps(activeProjectPath ?? undefined, newPath)) {
      markActiveSessionViewed(path);
    }
  }, [activeProjectPath, workspaces, markActiveSessionViewed]);

  const handleMetaWorkspaceActivate = useCallback(async (id: string) => {
    const runtime = await window.sai.metaWorkspaceActivate?.(id);
    if (!runtime) return;
    setActiveMetaRuntime(runtime);
    // Inline the workspace switch logic to avoid handleProjectSwitch clearing activeMetaRuntime
    if (runtime.syntheticRoot !== activeProjectPath) {
      setWorkspaces(prev => {
        const next = new Map(prev);
        if (!next.has(runtime.syntheticRoot)) {
          next.set(runtime.syntheticRoot, {
            projectPath: runtime.syntheticRoot,
            sessions: [],
            activeSession: createSession(),
            openFiles: [],
            activeFilePath: null,
            terminalIds: [],
            terminalTabs: [],
            activeTerminalId: null,
            status: 'active',
            lastActivity: Date.now(),
          });
        } else {
          const ws = next.get(runtime.syntheticRoot)!;
          next.set(runtime.syntheticRoot, { ...ws, status: 'active', lastActivity: Date.now() });
        }
        return next;
      });
      setActiveProjectPath(runtime.syntheticRoot);
    }
    setCompletedWorkspaces(prev => {
      if (!prev.has(runtime.syntheticRoot)) return prev;
      const next = new Set(prev);
      next.delete(runtime.syntheticRoot);
      return next;
    });
    setNotificationCounts(prev => {
      if (!prev.has(runtime.syntheticRoot)) return prev;
      const next = new Map(prev);
      next.delete(runtime.syntheticRoot);
      return next;
    });
    markActiveSessionViewed(runtime.syntheticRoot);
  }, [activeProjectPath, markActiveSessionViewed]);

  const handleMetaWorkspaceCreated = useCallback((runtime: MetaWorkspaceRuntime) => {
    setMetaWorkspaces(prev => {
      if (prev.some(m => m.id === runtime.meta.id)) return prev;
      return [...prev, { ...runtime.meta, syntheticRoot: runtime.syntheticRoot }];
    });
    setActiveMetaRuntime(runtime);
    if (runtime.syntheticRoot !== activeProjectPath) {
      setWorkspaces(prev => {
        const next = new Map(prev);
        if (!next.has(runtime.syntheticRoot)) {
          next.set(runtime.syntheticRoot, {
            projectPath: runtime.syntheticRoot,
            sessions: [],
            activeSession: createSession(),
            openFiles: [],
            activeFilePath: null,
            terminalIds: [],
            terminalTabs: [],
            activeTerminalId: null,
            status: 'active',
            lastActivity: Date.now(),
          });
        } else {
          const ws = next.get(runtime.syntheticRoot)!;
          next.set(runtime.syntheticRoot, { ...ws, status: 'active', lastActivity: Date.now() });
        }
        return next;
      });
      setActiveProjectPath(runtime.syntheticRoot);
    }
  }, [activeProjectPath]);

  const handleMetaWorkspaceUpdated = useCallback((runtime: MetaWorkspaceRuntime) => {
    setMetaWorkspaces(prev => prev.map(m => m.id === runtime.meta.id ? { ...runtime.meta, syntheticRoot: runtime.syntheticRoot } : m));
    setActiveMetaRuntime(prev => prev?.meta.id === runtime.meta.id ? runtime : prev);
  }, []);

  const handleMetaWorkspaceDeleted = useCallback((id: string) => {
    setMetaWorkspaces(prev => prev.filter(m => m.id !== id));
    setActiveMetaRuntime(prev => {
      if (prev?.meta.id !== id) return prev;
      // Switch away from the synthetic root
      setActiveProjectPath('');
      return null;
    });
  }, []);

  const handlePaletteCommand = useCallback((command: string) => {
    if (command === 'clear' && activeProjectPath) {
      updateWorkspace(activeProjectPath, ws => ({
        ...ws,
        sessions: ws.sessions.map(s =>
          s.id === ws.activeSession.id ? { ...s, messages: [] } : s
        ),
        activeSession: { ...ws.activeSession, messages: [] },
      }));
      return;
    }
    // Send as a slash command message to the active chat (main queues it
    // behind a running turn).
    if (activeProjectPath) chatSendTextRef.current?.(`/${command}`);
  }, [activeProjectPath, updateWorkspace]);

  const handleEditorSave = useCallback(async (filePath: string, content: string) => {
    // Raw-source saves of a canvas are user edits: route them through the canvas store.
    if (!(isCanvasFile(filePath) && await canvas.writeSource(filePath, content))) {
      await window.sai.fsWriteFile(filePath, content);
    }
    const { mtime } = await window.sai.fsMtime(filePath) as { mtime: number };
    if (activeProjectPath) {
      updateWorkspace(activeProjectPath, ws => ({
        ...ws,
        openFiles: ws.openFiles.map(f => f.path === filePath ? { ...f, savedContent: content, isDirty: false, diskMtime: mtime } : f),
      }));
    }
  }, [activeProjectPath, updateWorkspace, canvas.writeSource]);

  const handleEditorContentChange = useCallback((filePath: string, content: string) => {
    if (!activeProjectPath) return;
    updateWorkspace(activeProjectPath, ws => ({
      ...ws,
      openFiles: ws.openFiles.map(f => f.path === filePath ? { ...f, content } : f),
    }));
  }, [activeProjectPath, updateWorkspace]);

  const handleEditorDirtyChange = useCallback((filePath: string, dirty: boolean) => {
    if (!activeProjectPath) return;
    updateWorkspace(activeProjectPath, ws => ({
      ...ws,
      openFiles: ws.openFiles.map(f => f.path === filePath ? { ...f, isDirty: dirty } : f),
    }));
  }, [activeProjectPath, updateWorkspace]);

  const handleReloadFile = useCallback(async (filePath: string) => {
    if (!activeProjectPath) return;
    try {
      const [content, { mtime }] = await Promise.all([
        window.sai.fsReadFile(filePath) as Promise<string>,
        window.sai.fsMtime(filePath) as Promise<{ mtime: number }>,
      ]);
      updateWorkspace(activeProjectPath, ws => ({
        ...ws,
        openFiles: ws.openFiles.map(f =>
          f.path === filePath
            ? { ...f, content, savedContent: content, isDirty: false, diskMtime: mtime }
            : f
        ),
      }));
    } catch (err) {
      const name = filePath.split('/').pop() || filePath;
      setToast({ message: `Failed to reload ${name}: ${err instanceof Error ? err.message : String(err)}`, key: Date.now(), tone: 'error' });
    }
    setExternallyModified(prev => {
      const next = new Set(prev);
      next.delete(filePath);
      return next;
    });
  }, [activeProjectPath, updateWorkspace]);

  const handleKeepMyEdits = useCallback(async (filePath: string) => {
    try {
      const { mtime } = await (window.sai.fsMtime(filePath) as Promise<{ mtime: number }>);
      if (activeProjectPath) {
        updateWorkspace(activeProjectPath, ws => ({
          ...ws,
          openFiles: ws.openFiles.map(f =>
            f.path === filePath ? { ...f, diskMtime: mtime } : f
          ),
        }));
      }
    } catch (err) {
      const name = filePath.split('/').pop() || filePath;
      setToast({ message: `Couldn't read ${name}: ${err instanceof Error ? err.message : String(err)}`, key: Date.now(), tone: 'error' });
    }
    setExternallyModified(prev => {
      const next = new Set(prev);
      next.delete(filePath);
      return next;
    });
  }, [activeProjectPath, updateWorkspace]);

  const toggleSidebar = (id: string) => {
    // Flush current chat to storage before opening history so it shows up-to-date
    if (id === 'chats' && activeProjectPath) {
      flushAndPersist(activeProjectPath);
    }
    setSidebarOpen(prev => prev === id ? null : id);
  };

  // Flush latest messages from ref into workspace state and persist to IndexedDB.
  const flushAndPersist = useCallback((wsPath: string) => {
    const ws = workspacesRef.current.get(wsPath);
    if (!ws) return;
    const latestMessages = wsMessagesRef.current.get(wsPath);
    const now = Date.now();
    const hasNewMessages = !!latestMessages
      && latestMessages.length > 0
      && latestMessages.length !== ws.activeSession.messageCount;
    const sessionToSave = hasNewMessages
      ? { ...ws.activeSession, messages: latestMessages!, updatedAt: now, lastViewedAt: now, messageCount: latestMessages!.length }
      : ws.activeSession;
    if (!sessionToSave.title && sessionToSave.messages.length > 0) {
      const firstUserMsg = sessionToSave.messages.find(m => m.role === 'user');
      if (firstUserMsg) sessionToSave.title = generateSmartTitle(firstUserMsg.content);
    }
    if (sessionToSave.messages.length > 0) {
      updateWorkspace(wsPath, ws2 => ({ ...ws2, activeSession: sessionToSave }));
      queueSaveSession(wsPath, sessionToSave, wsFirstLoadedIdxRef.current.get(wsPath) ?? 0).then(() => {
        void refreshWorkspaceSessions(wsPath);
      }).catch(() => {});
    }
  }, [updateWorkspace, refreshWorkspaceSessions]);

  const handleNewChat = (providerOverride?: unknown) => {
    if (!activeProjectPath) return;
    // Runtime validation keeps callbacks safe if a UI ever passes its click
    // event through while still allowing provider switches to avoid a stale
    // closure during setAiProvider + new-chat in the same tick.
    const freshProvider: AIProvider = providerOverride === 'claude'
      || providerOverride === 'codex'
      || providerOverride === 'gemini'
      || providerOverride === 'kimi'
      ? providerOverride
      : aiProvider;
    const outgoingScope = workspacesRef.current.get(activeProjectPath)?.activeSession.id;
    flushAndPersist(activeProjectPath);
    // Clear backend sessions so next message starts fresh
    if (outgoingScope) {
      (window.sai as any).codexSetSessionId(activeProjectPath, undefined, outgoingScope);
    }
    window.sai.geminiSetSessionId?.(activeProjectPath, undefined, 'chat');
    (window.sai as any).kimiSetSessionId?.(activeProjectPath, undefined, 'chat');
    const fresh = { ...createSession(), lastViewedAt: Date.now(), aiProvider: freshProvider };
    // Surface the new session in the sidebar immediately. It won't be persisted
    // until the user sends their first message (see onMessagesChange below),
    // but having it in the in-memory `sessions` list lets the sidebar render
    // an active row right away instead of waiting for the first AI turn.
    updateWorkspace(activeProjectPath, ws => ({
      ...ws,
      activeSession: fresh,
      sessions: [fresh, ...ws.sessions.filter(s => s.id !== fresh.id)],
    }));
  };

  const handleSelectSession = (id: string) => {
    if (!activeProjectPath) return;
    flushAndPersist(activeProjectPath);
    const storedSelected = sessions.find(s => s.id === id);
    if (!storedSelected) return;
    const authoritativeCodexSessionId = codexSessionIdByScopeRef.current
      .get(`${activeProjectPath}:${storedSelected.id}`);
    const selected = authoritativeCodexSessionId
      ? { ...storedSelected, aiProvider: 'codex' as const, codexSessionId: authoritativeCodexSessionId }
      : storedSelected;
    // Rebind the backend Claude scope to the persisted CLI session id so
    // `--resume` is passed on the next spawn. The scope cache is in-memory only
    // and empty after an app restart, so without this the CLI starts a fresh
    // conversation with no history.
    window.sai.claudeSetSessionId(activeProjectPath, selected.claudeSessionId, selected.id);
    (window.sai as any).codexSetSessionId(activeProjectPath, selected.codexSessionId, selected.id);
    window.sai.geminiSetSessionId?.(activeProjectPath, selected.geminiSessionId, selected.id);
    (window.sai as any).kimiSetSessionId?.(activeProjectPath, selected.kimiSessionId, selected.id);
    const viewedAt = Date.now();
    // Persist lastViewedAt so a subsequent dbGetSessions refresh (triggered by
    // background-chat persistence) doesn't roll it back to undefined, leaving
    // the unread indicator perpetually off. Also patch it into the in-memory
    // sessions list so the indicator clears immediately, without waiting for
    // the refresh round-trip.
    void dbPatchSessionMeta(activeProjectPath, selected.id, { lastViewedAt: viewedAt }).catch(() => {});
    // The panel loads the chat itself from the durable log; the mirror it
    // hands back is the whole chat, so saves never merge with a stored prefix.
    wsFirstLoadedIdxRef.current.delete(activeProjectPath);
    updateWorkspace(activeProjectPath, ws => ({
      ...ws,
      activeSession: { ...selected, messages: [], lastViewedAt: viewedAt },
      sessions: ws.sessions.map(s => s.id === selected.id ? { ...s, lastViewedAt: viewedAt } : s),
    }));
  };

  const handleUpdateSessions = useCallback((updated: ChatSession[]) => {
    if (!activeProjectPath) return;
    const wsPath = activeProjectPath;
    const nextIds = new Set(updated.map(s => s.id));
    // All removed-session cleanup happens OUTSIDE the setState updater —
    // StrictMode double-invokes updaters in dev, and the busy-slot release
    // below isn't idempotent.
    const prevWs = workspacesRef.current.get(wsPath);
    const removedIds = (prevWs?.sessions ?? [])
      .filter(s => !nextIds.has(s.id))
      .map(s => s.id);
    // Drop firstUserPersistRef + buffered messages for any session that
    // disappeared from the list (typically: deletes from the sidebar).
    // Otherwise the Set grows unbounded as users churn through chats.
    for (const id of Array.from(firstUserPersistRef.current)) {
      if (!nextIds.has(id)) firstUserPersistRef.current.delete(id);
    }
    // Purge a deleted session's runtime status so it can't linger as a
    // phantom: an un-resolved approval kept inflating the Chats badge
    // forever, and stale waiting/suspended/streaming scope keys survived
    // until app restart.
    // Deleted chats leave the durable log too.
    if (removedIds.length > 0) void window.sai.chatlog?.delete(removedIds).catch(() => {});
    if (removedIds.length > 0) {
      const removedKeys = removedIds.map(id => `${wsPath}:${id}`);
      const removedIdSet = new Set(removedIds);
      setApprovalSessions(prev => {
        const inner = prev.get(wsPath);
        if (!inner || !removedIds.some(id => inner.has(id))) return prev;
        const innerNext = new Map(inner);
        for (const id of removedIds) innerNext.delete(id);
        const next = new Map(prev);
        if (innerNext.size === 0) next.delete(wsPath);
        else next.set(wsPath, innerNext);
        return next;
      });
      setAwaitingQuestionScopes(prev => {
        if (!removedKeys.some(k => prev.has(k))) return prev;
        const next = new Set(prev);
        for (const k of removedKeys) next.delete(k);
        return next;
      });
      setWaitingScopes(prev => {
        if (!removedKeys.some(k => prev.has(k))) return prev;
        const next = new Map(prev);
        for (const k of removedKeys) next.delete(k);
        return next;
      });
      setFollowUpScopes(prev => {
        if (!removedKeys.some(k => prev.has(k))) return prev;
        const next = new Map(prev);
        for (const k of removedKeys) next.delete(k);
        return next;
      });
      setSuspendedScopes(prev => {
        if (!removedKeys.some(k => prev.has(k))) return prev;
        const next = new Set(prev);
        for (const k of removedKeys) next.delete(k);
        return next;
      });
      // The sidebar already sent claudeStop for the deleted scope; clearing
      // eagerly here covers backends whose stop path doesn't echo a done.
      setStreamingScopes(prev => {
        if (!removedKeys.some(k => prev.has(k))) return prev;
        const next = new Set(prev);
        for (const k of removedKeys) next.delete(k);
        return next;
      });
      setLiveScopes(prev => dropLive(prev, removedKeys));
      for (const k of removedKeys) {
        wsTurnSeqRef.current.delete(k);
        releaseBusySlot(wsPath, k);
      }
      setChatToasts(prev => prev.filter(t => !removedIdSet.has(t.sessionId)));
      // Refs used by the toast differ: prevStreaming/prevAwaiting must forget
      // the deleted ids or the next effect run emits a spurious "Reply ready".
      for (const id of removedIds) {
        prevStreamingRef.current.delete(id);
        prevAwaitingRef.current.delete(id);
        prevQuestionRef.current.delete(id);
        codexSessionIdByScopeRef.current.delete(`${wsPath}:${id}`);
      }
    }
    // Deleting the chat you're looking at swaps in a fresh one — keeping the
    // deleted session active meant the next message silently resurrected it
    // in the DB. Side effects stay out of the updater (StrictMode).
    const activeDeleted = !!prevWs && removedIds.includes(prevWs.activeSession.id);
    if (activeDeleted) {
      (window.sai as any).codexSetSessionId?.(wsPath, undefined, prevWs!.activeSession.id);
      window.sai.geminiSetSessionId?.(wsPath, undefined, prevWs!.activeSession.id);
      (window.sai as any).kimiSetSessionId?.(wsPath, undefined, prevWs!.activeSession.id);
      wsMessagesRef.current.delete(wsPath);
      wsFirstLoadedIdxRef.current.delete(wsPath);
      const fresh = { ...createSession(), lastViewedAt: Date.now(), aiProvider };
      updateWorkspace(wsPath, ws => ({
        ...ws,
        activeSession: fresh,
        sessions: [fresh, ...updated],
      }));
      return;
    }
    updateWorkspace(wsPath, ws => {
      // Rename/pin of the active session must flow into activeSession too:
      // the next flushAndPersist saves from activeSession, and a stale copy
      // would write the old title/pin right back over the DB patch.
      const activeRow = updated.find(s => s.id === ws.activeSession.id);
      const activeSession = activeRow
        ? {
            ...ws.activeSession,
            title: activeRow.title,
            titleEdited: activeRow.titleEdited,
            pinned: activeRow.pinned,
          }
        : ws.activeSession;
      return { ...ws, sessions: updated, activeSession };
    });
  }, [activeProjectPath, updateWorkspace, releaseBusySlot, aiProvider]);

  const saveClaudeSetting = (key: string, value: any) => {
    window.sai.settingsGet('claude', {}).then((existing: any) => {
      window.sai.settingsSet('claude', { ...existing, [key]: value });
    });
  };

  const saveCodexSettings = (patch: Partial<{ model: string; permission: CodexPermission; effort: CodexEffort | undefined }>) => {
    codexSettingsRevisionRef.current += 1;
    for (const key of Object.keys(patch) as Array<'model' | 'permission' | 'effort'>) codexSettingsTouchedRef.current.add(key);
    const next = { ...codexSettingsRef.current, ...patch };
    if ('effort' in patch && !patch.effort) delete next.effort;
    codexSettingsRef.current = next;
    window.sai.settingsSet('codex', next);
  };

  const handlePermissionChange = (mode: PermissionMode) => {
    setPermissionMode(mode);
    saveClaudeSetting('permission', mode);
  };

  const handleEffortChange = (level: EffortLevel) => {
    setEffortLevel(level);
    saveClaudeSetting('effort', level);
  };

  const handleModelChange = (model: ModelChoice) => {
    setModelChoice(model);
    saveClaudeSetting('model', model);
  };

  // Side effects stay OUTSIDE the setState updater — StrictMode double-invokes
  // updaters in dev, which would fire duplicate settings writes.
  const handleWorkspaceModelChange = (wsPath: string, model: ModelChoice | null) => {
    const next = setWorkspaceOverride(claudeWsOverrides, wsPath, { model });
    setClaudeWsOverrides(next);
    saveClaudeSetting('workspaceOverrides', next);
  };
  const handleWorkspaceEffortChange = (wsPath: string, effort: EffortLevel | null) => {
    const next = setWorkspaceOverride(claudeWsOverrides, wsPath, { effort });
    setClaudeWsOverrides(next);
    saveClaudeSetting('workspaceOverrides', next);
  };

  const handleCodexModelChange = (model: string) => {
    const effort = normalizeCodexEffort(codexSettingsRef.current.effort ?? codexEffort, codexModelsRef.current.find(option => option.id === model));
    setCodexModel(model);
    if (effort) setCodexEffort(effort);
    saveCodexSettings({ model, effort });
  };

  const handleCodexPermissionChange = (perm: CodexPermission) => {
    setCodexPermission(perm);
    saveCodexSettings({ permission: perm });
  };

  const handleCodexEffortChange = (effort: CodexEffort | undefined) => {
    if (effort === undefined) {
      saveCodexSettings({ effort: undefined });
      return;
    }
    const normalized = normalizeCodexEffort(effort, codexModelsRef.current.find(option => option.id === codexSettingsRef.current.model));
    if (!normalized) return;
    setCodexEffort(normalized);
    saveCodexSettings({ effort: normalized });
  };

  const saveGeminiSetting = (key: string, value: any) => {
    window.sai.settingsGet('gemini', {}).then((existing: any) => {
      window.sai.settingsSet('gemini', { ...existing, [key]: value });
    });
  };

  const handleGeminiModelChange = (model: string) => {
    setGeminiModel(model);
    saveGeminiSetting('model', model);
  };

  const handleGeminiApprovalModeChange = (mode: GeminiApprovalMode) => {
    setGeminiApprovalMode(mode);
    saveGeminiSetting('approvalMode', mode);
  };

  const handleGeminiConversationModeChange = (mode: GeminiConversationMode) => {
    setGeminiConversationMode(mode);
    saveGeminiSetting('conversationMode', mode);
  };

  const saveKimiSetting = (key: string, value: any) => {
    window.sai.settingsGet('kimi', {}).then((existing: any) => {
      window.sai.settingsSet('kimi', { ...existing, [key]: value });
    });
  };

  const handleKimiModelChange = (model: string) => {
    setKimiModel(model);
    saveKimiSetting('model', model);
  };

  const handleKimiApprovalModeChange = (mode: GeminiApprovalMode) => {
    setKimiApprovalMode(mode);
    saveKimiSetting('approvalMode', mode);
  };


  const chatOpen = expanded.includes('chat');
  const editorOpen = expanded.includes('editor');
  const terminalOpen = expanded.includes('terminal');

  // Compute flex values: first expanded panel gets splitRatio, second gets the rest
  const getPanelFlex = (panel: PanelId): string => {
    if (!expanded.includes(panel)) return '0 0 32px';
    if (expandedPanels.length === 1) return '1 1 0%';
    const isFirst = expandedPanels[0] === panel;
    const ratio = isFirst ? splitRatio : 1 - splitRatio;
    return `${ratio} ${ratio} 0%`;
  };

  // Should we show a drag handle after this panel?
  const showHandleAfter = (panel: PanelId): boolean => {
    if (!twoExpanded) return false;
    return panel === expandedPanels[0];
  };

  const renderPanel = (panel: PanelId) => {
    const isOpen = expanded.includes(panel);
    const providerSvg = aiProvider === 'codex' ? 'svg/codex.svg' : aiProvider === 'gemini' ? 'svg/antigravity.svg' : aiProvider === 'kimi' ? 'svg/kimi.svg' : 'svg/claude.svg';
    const providerColor = aiProvider === 'codex' ? 'var(--text)' : aiProvider === 'gemini' ? '#4285f4' : aiProvider === 'kimi' ? 'var(--text)' : '#e27b4a';
    const icon = panel === 'chat'
      ? <span className="accordion-provider-icon" style={{
          maskImage: `url('${providerSvg}')`,
          WebkitMaskImage: `url('${providerSvg}')`,
          backgroundColor: providerColor,
          opacity: 1,
        }} />
      : panel === 'editor' ? <Code2 size={12} />
      : <TerminalSquare size={12} />;
    const label = panel === 'chat' ? 'Chat' : panel === 'editor' ? 'Editor' : 'Terminal';

    return (
      <div
        key={panel}
        className={`accordion-panel ${isOpen ? 'accordion-expanded' : 'accordion-collapsed'}`}
        style={{ flex: getPanelFlex(panel), transition: isDragging ? 'none' : undefined }}
      >
        <div className="accordion-bar" onClick={() => togglePanel(panel)}>
          <ChevronRight size={12} className={`accordion-chevron ${isOpen ? 'open' : ''}`} />
          {icon}
          <span>{label}</span>
          {panel === 'editor' && !isOpen && activeFilePath && (
            <span className="accordion-bar-detail">
              {basename(activeFilePath)}
            </span>
          )}
          {/* ChatPanel portals its task tabs here, so running tasks reuse this
              bar instead of adding one under it. */}
          {panel === 'chat' && (
            <div
              id={TASK_TABS_SLOT_ID}
              className="accordion-bar-slot"
              onClick={(e) => e.stopPropagation()}
            />
          )}
          {panel === 'chat' && (
            <div className="accordion-bar-actions">
              {activeMetaRuntime && activeMetaRuntime.syntheticRoot === activeProjectPath && (
                <IncludedProjectsControl
                  runtime={activeMetaRuntime}
                  onMentionInsert={(linkName) => mentionInsertRef.current?.(linkName)}
                />
              )}
              <button
                className="accordion-bar-btn"
                onClick={(e) => { e.stopPropagation(); handleNewChat(); }}
                title="New conversation"
              >
                <MessageCirclePlus size={12} />
              </button>
            </div>
          )}
        </div>
        <div className="accordion-body-wrapper">
          <div className="accordion-body">
            {panel === 'chat' && workspaces.size === 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', flex: 1, gap: 16, color: 'var(--text-muted)', padding: 32 }}>
                <WelcomeTypewriter />
                <span style={{ fontSize: 13 }}>Open a folder to get started</span>
                <button
                  style={{ marginTop: 8, padding: '8px 20px', background: 'var(--accent)', color: '#000', border: 'none', borderRadius: 6, cursor: 'pointer', fontSize: 13, fontWeight: 500 }}
                  onClick={async () => {
                    const folder = await window.sai.selectFolder();
                    if (folder) handleProjectSwitch(folder);
                  }}
                >
                  Open Folder
                </button>
              </div>
            )}
            {panel === 'chat' && Array.from(workspaces.entries())
              .filter(([wsPath]) => wsPath === activeProjectPath || busyWorkspaces.has(wsPath))
              .map(([wsPath, ws]) => (
              <div
                key={`chat-${wsPath}`}
                style={{
                  display: wsPath === activeProjectPath ? 'flex' : 'none',
                  flexDirection: 'column',
                  flex: 1,
                  minHeight: 0,
                  overflow: 'hidden',
                }}
              >
                {(() => {
                  const wsClaudeCfg = resolveClaudeConfig(claudeWsOverrides, wsPath, { model: modelChoice, effort: effortLevel });
                  return (
                <ChatPanel
                  key={ws.activeSession.id}
                  projectPath={wsPath}
                  claudeScope={ws.activeSession.id}
                  onOpenMcpPanel={() => setSidebarOpen('mcp')}
                  permissionMode={permissionMode}
                  onPermissionChange={handlePermissionChange}
                  effortLevel={wsClaudeCfg.effort}
                  onEffortChange={(level) => handleWorkspaceEffortChange(wsPath, level)}
                  modelChoice={wsClaudeCfg.model}
                  onModelChange={(model) => handleWorkspaceModelChange(wsPath, model)}
                  claudeOverrideState={{
                    modelOverridden: wsClaudeCfg.modelOverridden,
                    effortOverridden: wsClaudeCfg.effortOverridden,
                    globalModel: modelChoice,
                    globalEffort: effortLevel,
                  }}
                  availableModels={claudeModels}
                  renderToolCall={renderToolCallFor(projectPath, (p) => { void handleFileOpenRef.current?.(p); }, (name) => canvasOpenRef.current?.(`${projectPath}/.sai/canvas/${name}.md`))}
                  aiProvider={aiProvider}
                  codexModel={codexModel}
                  onCodexModelChange={handleCodexModelChange}
                  codexModels={codexModels}
                  onCodexModelsRefresh={() => { void refreshCodexModels(true); }}
                  codexPermission={codexPermission}
                  onCodexPermissionChange={handleCodexPermissionChange}
                  codexEffort={codexEffort}
                  onCodexEffortChange={handleCodexEffortChange}
                  geminiModel={geminiModel}
                  onGeminiModelChange={handleGeminiModelChange}
                  geminiModels={geminiModels}
                  geminiApprovalMode={geminiApprovalMode}
                  onGeminiApprovalModeChange={handleGeminiApprovalModeChange}
                  kimiModel={kimiModel}
                  onKimiModelChange={handleKimiModelChange}
                  kimiModels={kimiModels}
                  kimiApprovalMode={kimiApprovalMode}
                  onKimiApprovalModeChange={handleKimiApprovalModeChange}
                  geminiConversationMode={geminiConversationMode}
                  onGeminiConversationModeChange={handleGeminiConversationModeChange}
                  activeFilePath={ws.activeFilePath}
                  onFileOpen={handleFileOpen}
                  isActive={wsPath === activeProjectPath}
                  // Every provider scopes its events by chat id, so a background
                  // chat's turn never lights up this one.
                  isStreaming={streamingScopes.has(`${wsPath}:${ws.activeSession.id}`)}
                  followUp={aiProvider === 'claude' ? followUpScopes.get(`${wsPath}:${ws.activeSession.id}`) ?? null : null}
                  onDismissFollowUp={() => setFollowUpScopes(prev => {
                    const k = `${wsPath}:${ws.activeSession.id}`;
                    if (!prev.has(k)) return prev;
                    const next = new Map(prev);
                    next.delete(k);
                    return next;
                  })}
                  waiting={
                    // waits are claude-only: waitingScopes never holds gemini/codex entries
                    aiProvider === 'claude'
                      ? waitingScopes.get(`${wsPath}:${ws.activeSession.id}`) ?? null
                      : waitingScopes.get(`${wsPath}:chat`) ?? null
                  }
                  {...(() => {
                    const bgTasks = aiProvider === 'claude' ? backgroundTasksByScope.get(`${wsPath}:${ws.activeSession.id}`) : undefined;
                    if (!bgTasks || bgTasks.length === 0) return {};
                    // The task rail shows these tasks; no sidebar toggle.
                    if (taskUiEnabled) {
                      return { liveBackgroundTaskCount: bgTasks.filter((t) => !isTerminalDetail(t)).length };
                    }
                    return {
                      liveBackgroundTaskCount: bgTasks.filter((t) => !isTerminalDetail(t)).length,
                      onToggleBackgroundTasks: toggleTaskSidebar,
                      backgroundTasksOpen: taskSidebarOpen,
                    };
                  })()}
                  awaitingQuestion={
                    // Scope-precise: a sibling chat's pending question must not
                    // freeze THIS panel's thinking indicator / send routing.
                    // Chats are scoped by session id; the legacy 'chat' scope
                    // remains for callers that pass none.
                    awaitingQuestionScopes.has(`${wsPath}:${ws.activeSession.id}`)
                    || awaitingQuestionScopes.has(`${wsPath}:chat`)
                  }
                  initialDraft={chatDraftsRef.current.get(wsPath) || ''}
                  onDraftChange={(draft: string) => handleDraftChange(wsPath, draft)}
                  initialContextItems={(chatContextItemsRef.current.get(wsPath) as any) || []}
                  onContextItemsChange={(items: any[]) => handleContextItemsChange(wsPath, items)}
                  overlayControl={overlayEnabled ? { mode: overlayMode, onChange: handleOverlayModeChange } : undefined}
                  sendTextRef={wsPath === activeProjectPath ? chatSendTextRef : undefined}
                  takeHeldCanvasUpdates={wsPath === activeProjectPath ? canvas.takeHeld : undefined}
                  sessionId={ws.activeSession.id}
                  taskUiEnabled={taskUiEnabled}
                  backgroundTasks={aiProvider === 'claude' ? selectSidebarTasks(backgroundTasksByScope, `${wsPath}:${ws.activeSession.id}`) : undefined}
                  onStopBackgroundTask={(taskId: string) => window.sai.claudeStopTask?.(wsPath, ws.activeSession.id, taskId) ?? Promise.resolve(false)}
                  claudeSessionId={ws.activeSession.claudeSessionId}
                  onMessagesChange={(messages: ChatMessage[]) => {
                    wsMessagesRef.current.set(wsPath, messages);
                    setChatCanvases(`${wsPath}:${ws.activeSession.id}`, deriveChatCanvasTouches(messages, wsPath));
                    // First-user-message persist: as soon as the user sends
                    // their first message, persist the session so it survives
                    // a refresh and shows the right preview/messageCount in
                    // the sidebar — without waiting for the AI turn to end.
                    const sid = ws.activeSession.id;
                    if (!firstUserPersistRef.current.has(sid) && messages.some(m => m.role === 'user')) {
                      firstUserPersistRef.current.add(sid);
                      const now = Date.now();
                      const codexSessionId = codexSessionIdByScopeRef.current.get(`${wsPath}:${sid}`);
                      const session = {
                        ...ws.activeSession,
                        messages,
                        updatedAt: now,
                        lastViewedAt: now,
                        aiProvider,
                        messageCount: messages.length,
                        ...(codexSessionId ? { codexSessionId } : {}),
                      };
                      if (!session.title) {
                        const firstUserMsg = messages.find(m => m.role === 'user');
                        if (firstUserMsg) session.title = generateSmartTitle(firstUserMsg.content);
                      }
                      // Stamp provider identity in memory before a long-running
                      // first turn reaches the backend reconciler.
                      updateWorkspace(wsPath, workspace => {
                        if (workspace.activeSession.id !== sid) return workspace;
                        const tagged = {
                          ...workspace.activeSession,
                          aiProvider,
                          ...(codexSessionId ? { codexSessionId } : {}),
                        };
                        return {
                          ...workspace,
                          activeSession: tagged,
                          sessions: workspace.sessions.map(item => item.id === sid
                            ? { ...item, aiProvider, ...(codexSessionId ? { codexSessionId } : {}) }
                            : item),
                        };
                      });
                      queueSaveSession(wsPath, session, wsFirstLoadedIdxRef.current.get(wsPath) ?? 0).then(async () => {
                        // thread.started can beat creation of the first DB row.
                        // Re-read the authoritative scoped id after creation and
                        // patch it so restart resume never loses the thread.
                        const latestCodexSessionId = codexSessionIdByScopeRef.current.get(`${wsPath}:${sid}`);
                        if (latestCodexSessionId) {
                          await dbPatchSessionMeta(wsPath, sid, {
                            aiProvider: 'codex',
                            codexSessionId: latestCodexSessionId,
                          });
                        }
                        await refreshWorkspaceSessions(wsPath);
                      }).catch(() => {});
                    }
                  }}
                  onClaudeSessionId={(sessionId: string) => {
                    updateWorkspace(wsPath, w => ({
                      ...w,
                      activeSession: { ...w.activeSession, claudeSessionId: sessionId },
                    }));
                  }}
                  onGeminiSessionId={(sessionId: string) => {
                    updateWorkspace(wsPath, w => ({
                      ...w,
                      activeSession: { ...w.activeSession, geminiSessionId: sessionId },
                    }));
                  }}
                  onKimiSessionId={(sessionId: string) => {
                    updateWorkspace(wsPath, w => ({
                      ...w,
                      activeSession: { ...w.activeSession, kimiSessionId: sessionId },
                    }));
                  }}
                  onCodexSessionId={(sessionId: string) => {
                    updateWorkspace(wsPath, w => ({
                      ...w,
                      activeSession: { ...w.activeSession, codexSessionId: sessionId },
                    }));
                  }}
                  onSlashCommandsUpdate={(cmds: SlashCommandInfo[]) => { slashCommandsRef.current = cmds; }}
                  terminalTabs={ws.terminalTabs ?? []}
                  onTurnComplete={() => {
                    const latestMessages = wsMessagesRef.current.get(wsPath) || [];
                    if (latestMessages.length === 0) return;
                    updateWorkspace(wsPath, w => {
                      const tail = latestMessages[latestMessages.length - 1];
                      const now = Date.now();
                      // Track lastViewedAt alongside updatedAt while the user is
                      // actively viewing this session — the green unread dot
                      // should only appear after they swap away and new
                      // activity arrives.
                      const updated = { ...w.activeSession, messages: latestMessages, updatedAt: now, lastViewedAt: now, aiProvider, messageCount: latestMessages.length, lastTurnErrored: !!tail?.error };
                      if (!updated.title) {
                        const firstUserMsg = latestMessages.find(m => m.role === 'user');
                        if (firstUserMsg) updated.title = generateSmartTitle(firstUserMsg.content);
                      }

                      queueSaveSession(wsPath, updated, wsFirstLoadedIdxRef.current.get(wsPath) ?? 0).then(() => {
                        void refreshWorkspaceSessions(wsPath);
                      }).catch(() => {});

                      // Fire-and-forget AI title generation if enabled
                      if (aiTitleGeneration && !updated.titleEdited) {
                        const userMsgs = latestMessages.filter(m => m.role === 'user');
                        if (userMsgs.length === 1 && userMsgs[0]) {
                          const sessionId = updated.id;
                          setTitleGeneratingIds(prev => new Set(prev).add(sessionId));
                          window.sai.claudeGenerateTitle(wsPath, userMsgs[0].content, aiProvider)
                            .then((title: string) => {
                              if (!title) return;
                              updateWorkspace(wsPath, w2 => {
                                if (w2.activeSession.titleEdited) return w2;
                                const newSession = { ...w2.activeSession, title };
                                queueSaveSession(wsPath, newSession, wsFirstLoadedIdxRef.current.get(wsPath) ?? 0).then(() => {
                                  void refreshWorkspaceSessions(wsPath);
                                }).catch(() => {});
                                return { ...w2, activeSession: newSession };
                              });
                            })
                            .catch(() => { /* title generation failed, keep smart title */ })
                            .finally(() => {
                              setTitleGeneratingIds(prev => {
                                const next = new Set(prev);
                                next.delete(sessionId);
                                return next;
                              });
                            });
                        }
                      }

                      return { ...w, activeSession: updated };
                    });
                  }}
                  activeMetaRuntime={
                    activeMetaRuntime && activeMetaRuntime.syntheticRoot === wsPath
                      ? activeMetaRuntime
                      : null
                  }
                  mentionInsertRef={wsPath === activeProjectPath ? mentionInsertRef : undefined}
                />
                  );
                })()}
              </div>
            ))}
            {panel === 'editor' && activeFilePath && (
              <CanvasContext.Provider value={canvas}>
              <CodePanel
                openFiles={openFiles}
                activeFilePath={activeFilePath}
                projectPath={projectPath}
                editorFontSize={editorFontSize}
                editorMinimap={editorMinimap}
                onActivate={(path: string) => {
                  if (activeProjectPath) {
                    updateWorkspace(activeProjectPath, ws => ({ ...ws, activeFilePath: path }));
                  }
                }}
                onClose={handleFileClose}
                onCloseAll={handleCloseAllFiles}
                onDiffModeChange={handleDiffModeChange}
                onEditorSave={handleEditorSave}
                onEditorContentChange={handleEditorContentChange}
                onEditorDirtyChange={handleEditorDirtyChange}
                externallyModified={externallyModified}
                onReloadFile={handleReloadFile}
                onKeepMyEdits={handleKeepMyEdits}
                onToggleMdPreview={handleToggleMdPreview}
                onLineRevealed={(path: string) => {
                  if (activeProjectPath) {
                    updateWorkspace(activeProjectPath, ws => ({
                      ...ws,
                      openFiles: ws.openFiles.map(f => f.path === path ? { ...f, pendingLine: undefined } : f),
                    }));
                  }
                }}
              />
              </CanvasContext.Provider>
            )}
            {panel === 'terminal' && Array.from(workspaces.entries()).map(([wsPath, ws]) => (
              <div
                key={`term-${wsPath}`}
                style={{
                  display: wsPath === activeProjectPath ? 'flex' : 'none',
                  flexDirection: 'column',
                  flex: 1,
                  minHeight: 0,
                  overflow: 'hidden',
                }}
              >
                <TerminalPanel
                  projectPath={wsPath}
                  isActive={wsPath === activeProjectPath}
                  wasSuspended={ws.status === 'suspended'}
                  terminalTabs={ws.terminalTabs}
                  activeTerminalId={ws.activeTerminalId}
                  onTabCreate={handleTabCreate}
                  onTabClose={handleTabClose}
                  onTabSwitch={handleTabSwitch}
                  onTabRename={handleTabRename}
                  onTerminalReady={handleTerminalReady}
                />
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  };

  const streamingSessionIds = useMemo(() => {
    if (!activeProjectPath) return new Set<string>();
    const prefix = `${activeProjectPath}:`;
    const ids = new Set<string>();
    for (const k of streamingScopes) {
      if (k.startsWith(prefix)) ids.add(k.slice(prefix.length));
    }
    return ids;
  }, [streamingScopes, activeProjectPath]);

  const awaitingSessionIds = useMemo(() => {
    if (!activeProjectPath) return new Set<string>();
    return new Set(approvalSessions.get(activeProjectPath)?.keys() ?? []);
  }, [approvalSessions, activeProjectPath]);

  // Sessions blocked on an AskUserQuestion answer or plan review — the
  // sidebar's blue "waiting for your answer" triangle.
  const questionSessionIds = useMemo(() => {
    if (!activeProjectPath) return new Set<string>();
    return questionSessionIdsFor(awaitingQuestionScopes, activeProjectPath);
  }, [awaitingQuestionScopes, activeProjectPath]);
  // Sidebar marker + Chats badge: questions plus stalled follow-ups.
  const attentionSessionIds = useMemo(() => {
    if (!activeProjectPath) return new Set<string>();
    return questionSessionIdsFor(attentionScopes, activeProjectPath);
  }, [attentionScopes, activeProjectPath]);

  const suspendedSessionIds = useMemo(() => {
    if (!activeProjectPath) return new Set<string>();
    const prefix = `${activeProjectPath}:`;
    const ids = new Set<string>();
    for (const k of suspendedScopes) {
      if (k.startsWith(prefix)) ids.add(k.slice(prefix.length));
    }
    return ids;
  }, [suspendedScopes, activeProjectPath]);

  // Chats whose backend session is still running (not suspended, not yet
  // started since launch) — the chats panel's "Active" section. Backend truth,
  // polled while the panel is open and re-read when a scope starts/suspends.
  const [liveChatIdList, setLiveChatIdList] = useState<string[]>([]);
  useEffect(() => {
    const fetchLive = (window as any).sai?.chatsLiveIds as ((p: string) => Promise<string[]>) | undefined;
    if (!activeProjectPath || sidebarOpen !== 'chats' || !fetchLive) return;
    let cancelled = false;
    const poll = () => {
      fetchLive(activeProjectPath).then(ids => {
        if (cancelled || !Array.isArray(ids)) return;
        setLiveChatIdList(prev => prev.length === ids.length && ids.every(x => prev.includes(x)) ? prev : ids);
      }).catch(() => {});
    };
    poll();
    const id = setInterval(poll, 5000);
    return () => { cancelled = true; clearInterval(id); };
  }, [activeProjectPath, sidebarOpen, streamingScopes, suspendedScopes]);
  const liveChatIds = useMemo(() => new Set(liveChatIdList), [liveChatIdList]);

  // ⟳ follow-ups (turn ended, watcher alive) count as waits for status dots.
  const followUpWaitKeys = useMemo(() => followUpWaitScopes(followUpScopes), [followUpScopes]);

  const liveSessionInfo = useMemo(
    () => activeProjectPath ? liveInfoForProject(liveScopes, activeProjectPath) : new Map<string, ChatLiveInfo>(),
    [liveScopes, activeProjectPath],
  );
  const approvalsForProject = useMemo(
    () => (activeProjectPath && approvalSessions.get(activeProjectPath)) || new Map<string, PendingApproval>(),
    [approvalSessions, activeProjectPath],
  );
  // Scheduled wakeups with a known delay → when they resume (chats panel).
  const waitResumeAt = useMemo(() => {
    const out = new Map<string, number>();
    if (!activeProjectPath) return out;
    const prefix = `${activeProjectPath}:`;
    for (const [k, v] of waitingScopes) {
      if (k.startsWith(prefix) && v.wait.kind === 'scheduled' && v.wait.resumeInSeconds != null) {
        out.set(k.slice(prefix.length), v.startedAtMs + v.wait.resumeInSeconds * 1000);
      }
    }
    return out;
  }, [waitingScopes, activeProjectPath]);

  const waitingSessionIds = useMemo(() => {
    if (!activeProjectPath) return new Set<string>();
    const prefix = `${activeProjectPath}:`;
    const ids = new Set<string>();
    for (const [k, v] of waitingScopes) {
      if (k.startsWith(prefix) && v.wait.kind === 'scheduled') {
        ids.add(k.slice(prefix.length));
      }
    }
    for (const k of followUpWaitKeys) {
      if (k.startsWith(prefix)) ids.add(k.slice(prefix.length));
    }
    return ids;
  }, [waitingScopes, followUpWaitKeys, activeProjectPath]);

  // ALL waiting sessions regardless of wait kind (scheduled + background).
  // Used to suppress the "Reply ready" toast: a wait ends the streaming set
  // membership but is not a completion.
  const anyWaitSessionIds = useMemo(() => {
    if (!activeProjectPath) return new Set<string>();
    const prefix = `${activeProjectPath}:`;
    const ids = new Set<string>();
    for (const k of waitingScopes.keys()) {
      if (k.startsWith(prefix)) ids.add(k.slice(prefix.length));
    }
    return ids;
  }, [waitingScopes, activeProjectPath]);

  // Workspaces whose only activity is a parked wait (scheduled wakeup or
  // background tasks) — no turn is streaming. A waiting turn keeps its busy
  // slot, so without this the titlebar shows it as plain "working" gold.
  // A ⟳ follow-up (turn ended, watcher still alive) is a wait too: it isn't in
  // waitingScopes and holds no busy slot, so without this the workspace read as
  // plain "alive" green while its chat said "will pick back up".
  const waitingWorkspaces = useMemo(
    () => waitingWorkspacesFrom([...waitingScopes.keys(), ...followUpWaitKeys], streamingScopes),
    [waitingScopes, followUpWaitKeys, streamingScopes],
  );
  // TitleBar reads "waiting" as busy ∩ waiting (a parked turn keeps its busy
  // slot); follow-up waits hold none, so fold them in for the titlebar only.
  const titleBarBusyWorkspaces = useMemo(() => {
    let out: Set<string> | null = null;
    for (const ws of waitingWorkspaces) {
      if (busyWorkspaces.has(ws)) continue;
      if (!out) out = new Set(busyWorkspaces);
      out.add(ws);
    }
    return out ?? busyWorkspaces;
  }, [waitingWorkspaces, busyWorkspaces]);

  // Grace timeout: a scheduled wakeup that never fires must not pin the pill
  // forever. Sweep every 5s; drop a scheduled entry past fire time + grace.
  // Expired keys are computed OUTSIDE the setState updater: the sweep also
  // releases the scope's busy slot (a waiting turn keeps its slot so the
  // workspace stays "working"), and that decrement isn't idempotent — inside
  // the updater StrictMode's double-invoke would release it twice.
  useEffect(() => {
    const id = setInterval(() => {
      const now = Date.now();
      const expired: string[] = [];
      for (const [k, v] of waitingScopesRef.current) {
        if (v.wait.kind === 'scheduled' && typeof v.wait.resumeInSeconds === 'number'
            && now > v.startedAtMs + v.wait.resumeInSeconds * 1000 + WAKEUP_GRACE_MS) {
          expired.push(k);
        }
      }
      if (expired.length === 0) return;
      setWaitingScopes(prev => {
        const next = new Map(prev);
        let changed = false;
        for (const k of expired) changed = next.delete(k) || changed;
        return changed ? next : prev;
      });
      // No turn is running anymore — without this the workspace spinner is
      // pinned until some other turn in it ends. If the wakeup does fire
      // later, streaming_start re-arms the slot normally.
      for (const k of expired) releaseBusySlot(scopeKeyProjectPath(k), k);
    }, 5000);
    return () => clearInterval(id);
  }, [releaseBusySlot]);

  // Backend-truth reconciler: streaming state is event-sourced (streaming_start
  // sets it, result/done clears it) with staleness guards and NO resync — a
  // single lost or stale-dropped turn-end strands a chat in "working" forever
  // (stop button up, queue never drains; live-observed for 3h on 2026-07-03).
  // Every 20s, ask the backend to re-assert reality for each scope we believe
  // is streaming. The backend stays silent for genuinely busy scopes, re-emits
  // the wait done for waiting scopes, and answers a stuck scope with an
  // unconditional-unstick done (turnSeq null — never stale-droppable), which
  // flows the normal turn-end path and clears all derived state consistently.
  // Scoped Claude and Codex sessions are reconciled only by their owning
  // backend; Gemini/Kimi chat scopes resolve to no reconciler and are skipped.
  useEffect(() => {
    const hasStreaming = streamingScopes.size > 0;
    if (!hasStreaming) return;
    const id = setInterval(() => {
      for (const key of streamingScopesRef.current) {
        const projectPath = scopeKeyProjectPath(key);
        const scope = key.slice(projectPath.length + 1);
        if (!projectPath || !scope || scope === 'chat') continue;
        reconcileOwnedStreamingScope(
          projectPath,
          scope,
          workspacesRef.current,
          window.sai as ScopeReconcileBridge,
          activeProjectPathRef.current === projectPath ? aiProviderRef.current : undefined,
        );
      }
    }, 20_000);
    return () => clearInterval(id);
  }, [streamingScopes.size > 0]);

  const unreadSessionIds = useMemo(() => {
    const ids = new Set<string>();
    for (const s of sessions) {
      if (s.id === activeSession?.id) continue;
      if (s.updatedAt > (s.lastViewedAt ?? s.updatedAt)) ids.add(s.id);
    }
    return ids;
  }, [sessions, activeSession?.id]);

  const errorSessionIds = useMemo(() => {
    const ids = new Set<string>();
    for (const s of sessions) {
      // Prefer the persisted flag (covers background sessions); fall back to
      // the in-memory tail message error (covers the just-active session
      // before its persist round-trip completes).
      if (s.lastTurnErrored) { ids.add(s.id); continue; }
      const tail = s.messages?.[s.messages.length - 1];
      if (tail?.error) ids.add(s.id);
    }
    return ids;
  }, [sessions]);

  // Ids the chats panel can actually display: the sidebar filters by provider.
  // The badge must count within the same universe, or it points at sessions the
  // user can't find or clear — e.g. a flagged codex chat while the claude
  // filter is active.
  const visibleSessionIds = useMemo(() => {
    const ids = new Set<string>();
    for (const s of sessions) {
      if (inferSessionProvider(s) !== aiProvider) continue;
      ids.add(s.id);
    }
    return ids;
  }, [sessions, aiProvider]);

  // Badge total for the NavBar Chats button: unread + awaiting approval +
  // question-blocked + errored sessions other than the focused one. Mirrors
  // the "needs-attention-elsewhere" pattern from the workspace dropdown badge.
  const chatNotificationCount = useMemo(
    () => computeChatNotificationCount({
      unread: unreadSessionIds,
      awaiting: awaitingSessionIds,
      question: attentionSessionIds,
      error: errorSessionIds,
      activeSessionId: activeSession?.id,
      visibleIds: visibleSessionIds,
    }),
    [unreadSessionIds, awaitingSessionIds, attentionSessionIds, errorSessionIds, activeSession?.id, visibleSessionIds],
  );


  useEffect(() => {
    const seeds = computeChatToasts(
      prevStreamingRef.current,
      streamingSessionIds,
      prevAwaitingRef.current,
      awaitingSessionIds,
      sessions,
      activeSession?.id,
      Date.now(),
      anyWaitSessionIds,
      prevQuestionRef.current,
      questionSessionIds,
    );
    if (seeds.length) {
      setChatToasts(prev => [...prev, ...seeds].slice(-3));
    }
    prevStreamingRef.current = streamingSessionIds;
    prevAwaitingRef.current = awaitingSessionIds;
    prevQuestionRef.current = questionSessionIds;
  }, [streamingSessionIds, awaitingSessionIds, questionSessionIds, sessions, activeSession?.id, anyWaitSessionIds]);

  // Dev-only test bridge — lets Playwright drive workspace state directly.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    window.__saiTest = {
      setWorkspaceBusy: (id: string) => {
        setBusyWorkspaces(prev => new Set([...prev, id]));
        setCompletedWorkspaces(prev => { const n = new Set(prev); n.delete(id); return n; });
      },
      setWorkspaceDone: (id: string) => {
        setCompletedWorkspaces(prev => new Set([...prev, id]));
        setBusyWorkspaces(prev => { const n = new Set(prev); n.delete(id); return n; });
      },
      setWorkspaceIdle: (id: string) => {
        setBusyWorkspaces(prev => { const n = new Set(prev); n.delete(id); return n; });
        setCompletedWorkspaces(prev => { const n = new Set(prev); n.delete(id); return n; });
      },
      clearWorkspaces: () => {
        setBusyWorkspaces(new Set());
        setCompletedWorkspaces(new Set());
      },
      getOverallStatus: () => {
        if (busyWorkspaces.size > 0 && completedWorkspaces.size > 0) return 'busy-done';
        if (completedWorkspaces.size > 0) return 'done';
        if (busyWorkspaces.size > 0) return 'busy';
        return null;
      },
      getState: () => ({
        busyWorkspaces: [...busyWorkspaces],
        completedWorkspaces: [...completedWorkspaces],
      }),
    };
    return () => { delete window.__saiTest; };
  }, [busyWorkspaces, completedWorkspaces, setBusyWorkspaces, setCompletedWorkspaces]);

  // Surface session-level unread/error state up to the workspace level so the
  // TitleBar workspace switcher shows the green '!' even when the workspace
  // isn't actively busy. Mirrors how approvalSessions.keys() rolls per-session
  // approvals up to per-workspace badges.
  const completedWorkspacesWithUnread = useMemo(
    () => computeCompletedWorkspaces({
      completedWorkspaces,
      workspaces: Array.from(workspaces.values()),
      focusedProjectPath: activeProjectPath,
    }),
    [completedWorkspaces, workspaces, activeProjectPath],
  );

  // Feed the focus overlay (display-only mini window shown while SAI is in
  // the background — spec 2026-06-11-focus-overlay-design.md). Throttled and
  // gated on the setting so the IPC stays silent when disabled.
  const overlayThrottleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Overlay-local done tracking (see updateRecentDone) — cleared when the
  // window regains focus: the user has seen the result.
  const overlayRecentDoneRef = useRef<Set<string>>(new Set());
  const overlayPrevBusyRef = useRef<Set<string>>(new Set());
  // Bumped on focus: clearing recent-done must also resend the payload —
  // the manager replays its LAST payload on re-show, so without a fresh send
  // a cleared unread would resurface as a stale white squircle.
  const [overlayFocusTick, setOverlayFocusTick] = useState(0);
  useEffect(() => {
    const onFocus = () => {
      overlayRecentDoneRef.current.clear();
      setOverlayFocusTick(t => t + 1);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);
  useEffect(() => {
    if (!overlayEnabled || overlayMode === 'off') return;
    updateRecentDone(overlayRecentDoneRef.current, overlayPrevBusyRef.current, busyWorkspaces, completedWorkspaces);
    overlayPrevBusyRef.current = new Set(busyWorkspaces);
    const stateFor = (path: string) =>
      approvalSessions.has(path) ? 'approval' as const
      : awaitingQuestionWorkspaces.has(path) ? 'question' as const
      : busyWorkspaces.has(path) ? 'busy' as const
      // completedWorkspaces never includes the focused workspace (in-app
      // semantics) — the overlay's own recent-done tracking covers it.
      : completedWorkspaces.has(path) || overlayRecentDoneRef.current.has(path) ? 'done' as const
      : 'alive' as const;
    const tailFor = (path: string): { tail?: OverlayTailItem[]; todos?: { done: number; total: number } } => {
      const messages = wsMessagesRef.current.get(path) ?? workspaces.get(path)?.activeSession.messages ?? [];
      // Recent history (user + assistant) with tools capped per message plus
      // an elided marker — a long tool run must never trim away the text
      // segment that precedes it.
      const TOOLS_PER_MESSAGE = 4;
      const MAX_MESSAGES = 12;
      const tail: OverlayTailItem[] = [];
      for (const m of messages.slice(-MAX_MESSAGES)) {
        if (m.role === 'user') {
          if (typeof m.content === 'string' && m.content) tail.push({ kind: 'user', text: truncateSnippet(m.content, 300) });
          continue;
        }
        if (m.role !== 'assistant') continue;
        if (typeof m.content === 'string' && m.content) tail.push({ kind: 'text', text: truncateSnippet(m.content, 600) });
        const calls = m.toolCalls ?? [];
        if (calls.length > TOOLS_PER_MESSAGE) tail.push({ kind: 'elided', count: calls.length - TOOLS_PER_MESSAGE });
        for (const tc of calls.slice(-TOOLS_PER_MESSAGE)) {
          tail.push({ kind: 'tool', name: tc.name, done: tc.output != null, detail: toolCallDetail(tc) ?? undefined });
        }
      }
      const todoList = findLatestTodos(messages);
      const todos = todoList && todoList.length > 0
        ? { done: todoList.filter(t => t.status === 'completed').length, total: todoList.length }
        : undefined;
      return { tail: tail.length > 0 ? tail : undefined, todos };
    };
    const metaRoots = new Set((metaWorkspaces || []).map(m => m.syntheticRoot));
    const rows: OverlayRow[] = [];
    for (const path of workspaces.keys()) {
      if (metaRoots.has(path)) continue;
      const state = stateFor(path);
      rows.push({ path, name: basename(path), kind: 'project', state, ...(state === 'alive' ? {} : tailFor(path)) });
    }
    for (const m of metaWorkspaces || []) {
      const state = stateFor(m.syntheticRoot);
      if (state === 'alive' && !workspaces.has(m.syntheticRoot)) continue;
      rows.push({ path: m.syntheticRoot, name: m.name, kind: 'meta', state, ...(state === 'alive' ? {} : tailFor(m.syntheticRoot)) });
    }
    const send = () => {
      // Rows are rebuilt on every send: tails live in wsMessagesRef, which
      // mutates without changing any effect dependency.
      const freshRows: OverlayRow[] = rows.map(r =>
        r.state === 'alive' ? r : { ...r, ...tailFor(r.path) });
      (window.sai as any).overlayUpdate?.(buildOverlayPayload(freshRows));
    };
    if (overlayThrottleRef.current) clearTimeout(overlayThrottleRef.current);
    overlayThrottleRef.current = setTimeout(() => {
      overlayThrottleRef.current = null;
      send();
    }, 250);
    // While anything is busy, keep the tails live (tool lines + streaming
    // text churn without status transitions to retrigger this effect).
    const tick = busyWorkspaces.size > 0 ? setInterval(send, 1000) : null;
    return () => {
      if (overlayThrottleRef.current) { clearTimeout(overlayThrottleRef.current); overlayThrottleRef.current = null; }
      if (tick) clearInterval(tick);
    };
  }, [overlayEnabled, overlayMode, overlayFocusTick, busyWorkspaces, completedWorkspaces, approvalSessions, awaitingQuestionWorkspaces, workspaces, metaWorkspaces]);

  return (
    <div className="app">
      <TitleBar
        projectPath={projectPath}
        onProjectChange={handleProjectSwitch}
        completedWorkspaces={completedWorkspacesWithUnread}
        busyWorkspaces={titleBarBusyWorkspaces}
        waitingWorkspaces={waitingWorkspaces}
        approvalWorkspaces={new Set(approvalSessions.keys())}
        awaitingQuestionWorkspaces={attentionWorkspaces}
        metaWorkspaces={metaWorkspaces}
        activeMetaRuntime={activeMetaRuntime}
        onActivateMeta={handleMetaWorkspaceActivate}
        onMetaCreated={handleMetaWorkspaceCreated}
        onMetaUpdated={handleMetaWorkspaceUpdated}
        onMetaDeleted={handleMetaWorkspaceDeleted}
        onSettingChange={(key, value) => {
          if (key === 'editorFontSize') setEditorFontSize(value);
          if (key === 'editorMinimap') setEditorMinimap(value);
          if (key === 'aiProvider'
              && isAIProvider(value)) {
            setAiProvider(value);
            handleNewChat(value);
          }
          if (key === 'commitMessageProvider') setCommitMessageProvider(value);
          if (key === 'aiTitleGeneration') setAiTitleGeneration(value);
          if (key === 'geminiModel') handleGeminiModelChange(value);
          if (key === 'geminiApprovalMode') handleGeminiApprovalModeChange(value);
          if (key === 'geminiConversationMode') handleGeminiConversationModeChange(value);
          if (key === 'kimiModel') handleKimiModelChange(value);
          if (key === 'kimiApprovalMode') handleKimiApprovalModeChange(value);
          if (key === 'codexModel') handleCodexModelChange(value);
          if (key === 'codexPermission') handleCodexPermissionChange(value);
          if (key === 'codexEffort' && (value === undefined || isCodexEffort(value))) handleCodexEffortChange(value);
          if (key === 'focusedChat') { setFocusedChat(value); if (value) { setExpanded(['chat', 'terminal']); setSplitRatio(0.66); } }
          if (key === 'overlayEnabled') setOverlayEnabled(!!value);
          if (key === 'defaultView') { /* persisted only, applies on next launch */ }
          if (key === 'sidebarWidth') document.documentElement.style.setProperty('--sidebar-width', `${value}px`);
        }}
        onOpenWhatsNew={openWhatsNew}
        onNewProject={() => setShowNewProject(true)}
        onHistoryRetentionChange={(days) => {
          dbPurgeExpired(days, purgeChatLogs).then(count => {
            if (count > 0) {
              // Sessions were retired — reclaim their now-orphaned tool images.
              void pruneOrphanToolImages().catch(() => {});
              if (activeProjectPath) {
                dbGetSessions(activeProjectPath).then(sessions => {
                  updateWorkspace(activeProjectPath, ws => ({ ...ws, sessions }));
                });
              }
            }
          });
        }}
        claudeModel={modelChoice}
        onClaudeModelChange={handleModelChange}
        claudeEffort={effortLevel}
        onClaudeEffortChange={handleEffortChange}
        claudeModels={claudeModels}
      />
      <ApprovalBanner
        approvals={Array.from(approvalSessions.entries()).flatMap(([projectPath, inner]) =>
          Array.from(inner.entries()).map(([sessionId, approval]) => ({ projectPath, sessionId, approval }))
        )}
        currentProjectPath={projectPath}
        onSwitchToWorkspace={(targetPath, sessionId) => {
          if (sessionId && targetPath !== activeProjectPath) {
            // Defer the session-select until the session list for the new
            // workspace has loaded (see the activeProjectPath effect).
            pendingSessionAfterSwitchRef.current = { projectPath: targetPath, sessionId };
          } else if (sessionId && activeSession?.id !== sessionId) {
            // Same workspace, just hop sessions.
            handleSelectSession(sessionId);
          }
          handleProjectSwitch(targetPath);
        }}
        onDismiss={(targetPath, sessionId) => {
          setApprovalSessions(prev => {
            const inner = prev.get(targetPath);
            if (!inner || !inner.has(sessionId)) return prev;
            const next = new Map(prev);
            const innerNext = new Map(inner);
            innerNext.delete(sessionId);
            if (innerNext.size === 0) next.delete(targetPath);
            else next.set(targetPath, innerNext);
            return next;
          });
        }}
      />
      <div className="app-body">
        <NavBar
          activeSidebar={sidebarOpen}
          onToggle={toggleSidebar}
          gitChangeCount={gitChangeCount}
          chatNotificationCount={chatNotificationCount}
          overallStatus={approvalSessions.size > 0 ? 'approval' : busyWorkspaces.size > 0 && completedWorkspaces.size > 0 ? 'busy-done' : completedWorkspaces.size > 0 ? 'done' : busyWorkspaces.size > 0 ? 'busy' : null}
          hasMcp={getCapabilities(aiProvider).hasMcp}
          hasPlugins={getCapabilities(aiProvider).hasPlugins}
        />
        <AnimatePresence initial={false} mode="popLayout">
          {sidebarOpen === 'files' && (
            <motion.div
              key="sidebar-files"
              className="sidebar-slot"
              initial={{ opacity: 0, x: -10 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15, ease: [0.2, 0.8, 0.2, 1] }}
              style={{ overflow: 'hidden' }}
            >
              <FileExplorerSidebar
                projectPath={projectPath}
                onFileOpen={handleFileOpen}
                metaRuntime={activeMetaRuntime && activeMetaRuntime.syntheticRoot === projectPath ? activeMetaRuntime : null}
              />
            </motion.div>
          )}
          {sidebarOpen === 'git' && (
            <motion.div
              key="sidebar-git"
              className="sidebar-slot"
              initial={{ opacity: 0, x: -10 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15, ease: [0.2, 0.8, 0.2, 1] }}
              style={{ overflow: 'hidden' }}
            >
              {activeMetaRuntime && activeMetaRuntime.syntheticRoot === projectPath
                ? <MetaGitSidebar runtime={activeMetaRuntime} onFileClick={handleFileClick} commitMessageProvider={commitMessageProvider} />
                : <GitSidebar projectPath={projectPath} onFileClick={handleFileClick} commitMessageProvider={commitMessageProvider} />}
            </motion.div>
          )}
          {sidebarOpen === 'search' && (
            <motion.div
              key="sidebar-search"
              className="sidebar-slot"
              initial={{ opacity: 0, x: -10 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15, ease: [0.2, 0.8, 0.2, 1] }}
              style={{ overflow: 'hidden' }}
            >
              <SearchPanel
                projectPath={projectPath}
                getOpenBuffers={() => openFiles
                  .filter(f => f.isDirty && typeof f.content === 'string')
                  .map(f => ({ path: f.path, content: f.content as string }))}
                applyMonacoEdits={(p, edits) => applySearchEditsToMonaco(p, edits)}
                onOpenFile={handleFileOpen}
                metaRuntime={activeMetaRuntime && activeMetaRuntime.syntheticRoot === projectPath ? activeMetaRuntime : null}
              />
            </motion.div>
          )}
          {sidebarOpen === 'chats' && (
            <motion.div
              key="sidebar-chats"
              className="sidebar-slot"
              initial={{ opacity: 0, x: -10 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15, ease: [0.2, 0.8, 0.2, 1] }}
              style={{ overflow: 'hidden' }}
            >
              <ChatHistorySidebar
                sessions={sessions}
                activeSessionId={activeSession.id}
                aiProvider={aiProvider}
                onSelectSession={handleSelectSession}
                onNewChat={handleNewChat}
                onUpdateSessions={handleUpdateSessions}
                projectPath={projectPath}
                titleGeneratingIds={titleGeneratingIds}
                streamingSessionIds={streamingSessionIds}
                awaitingSessionIds={awaitingSessionIds}
                questionSessionIds={attentionSessionIds}
                errorSessionIds={errorSessionIds}
                suspendedSessionIds={suspendedSessionIds}
                waitingSessionIds={waitingSessionIds}
                liveChatIds={liveChatIds}
                live={liveSessionInfo}
                approvals={approvalsForProject}
                waitResumeAt={waitResumeAt}
              />
            </motion.div>
          )}
          {sidebarOpen === 'plugins' && (
            <motion.div
              key="sidebar-plugins"
              className="sidebar-slot"
              initial={{ opacity: 0, x: -10 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15, ease: [0.2, 0.8, 0.2, 1] }}
              style={{ overflow: 'hidden' }}
            >
              <PluginsSidebar projectPath={projectPath} onOpenMcp={() => setSidebarOpen('mcp')} />
            </motion.div>
          )}
          {sidebarOpen === 'mcp' && (
            <motion.div
              key="sidebar-mcp"
              className="sidebar-slot"
              initial={{ opacity: 0, x: -10 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15, ease: [0.2, 0.8, 0.2, 1] }}
              style={{ overflow: 'hidden' }}
            >
              <McpSidebar
                provider={activeSession.aiProvider ?? aiProvider}
                projectPath={projectPath}
                scope={activeSession.id}
              />
            </motion.div>
          )}
        </AnimatePresence>
        <div className="tm-views-wrapper">
          <div className="main-content" ref={mainContentRef}>
            {allPanels.map((panel, i) => (
              <div key={panel} style={{ display: 'contents' }}>
                {renderPanel(panel)}
                {showHandleAfter(panel) && (
                  <div
                    className={`drag-handle ${isDragging ? 'dragging' : ''}`}
                    onMouseDown={handleDragStart}
                  />
                )}
              </div>
            ))}
          </div>
          {chatOpen && (
            <CanvasContext.Provider value={canvas}>
            <CanvasSidebar
              paths={canvasSidebar.paths}
              open={canvasSidebar.open}
              selected={canvasSidebar.selected}
              width={canvasSidebar.width}
              onToggle={canvasSidebar.toggle}
              onSelect={canvasSidebar.select}
              onRemove={canvasSidebar.remove}
              onResize={canvasSidebar.setWidth}
            />
            </CanvasContext.Provider>
          )}
          {taskSidebarOpen && sidebarTasks.length > 0 && !activeTaskUiEnabled && (
            <BackgroundTasksSidebar
              tasks={sidebarTasks}
              onClose={closeTaskSidebar}
              onStopTask={handleStopBackgroundTask}
            />
          )}
        </div>
      </div>

      {isDragging && <div className="drag-overlay" />}

      {pendingClose && (() => {
        const ws = activeProjectPath ? workspaces.get(activeProjectPath) : null;
        const file = ws?.openFiles.find(f => f.path === pendingClose);
        const fileName = basename(pendingClose);
        return (
          <UnsavedChangesModal
            fileName={fileName}
            onSave={async () => {
              if (file?.content !== undefined) {
                await handleEditorSave(pendingClose, file.content);
              }
              doFileClose(pendingClose);
              setPendingClose(null);
            }}
            onDiscard={() => {
              doFileClose(pendingClose);
              setPendingClose(null);
            }}
            onCancel={() => setPendingClose(null)}
          />
        );
      })()}

      {showNewProject && (
        <NewProjectTakeover
          onClose={() => setShowNewProject(false)}
          onCreated={(path) => {
            setShowNewProject(false);
            handleProjectSwitch(path);
          }}
        />
      )}

      {whatsNewOpen && (
        <WhatsNewModal
          isOpen={whatsNewOpen}
          version={whatsNewVersion}
          releases={releases}
          fetchStatus={fetchStatus}
          onClose={closeWhatsNew}
        />
      )}

      {toast && (
        <WorkspaceToast key={toast.key} message={toast.message} tone={toast.tone} onDismiss={() => setToast(null)} />
      )}

      {chatToasts.length > 0 && (
        <div style={{
          position: 'fixed',
          bottom: 16,
          right: 16,
          display: 'flex',
          flexDirection: 'column-reverse',
          gap: 8,
          zIndex: 901,
          pointerEvents: 'none',
        }}>
          {chatToasts.map(t => (
            <div key={t.id} style={{ position: 'relative', pointerEvents: 'auto' }}>
              <WorkspaceToast
                message={t.message}
                tone={t.tone}
                onClick={() => handleSelectSession(t.sessionId)}
                onDismiss={() => dismissChatToast(t.id)}
                inline
              />
            </div>
          ))}
        </div>
      )}

      {projectPath && <CommandPalette
        open={commandPaletteOpen}
        initialMode={commandPaletteMode}
        onClose={() => setCommandPaletteOpen(false)}
        fileIndex={fileIndex}
        slashCommands={slashCommandsRef.current}
        workspaces={paletteWorkspaces}
        projectPath={projectPath}
        onFileOpen={handleFileOpen}
        onCommand={handlePaletteCommand}
        onWorkspaceSwitch={handleProjectSwitch}
      />}

      <SharedStyle css={`
        .accordion-panel {
          display: flex;
          flex-direction: column;
          overflow: hidden;
          transition: flex 0.25s cubic-bezier(0.4, 0, 0.2, 1);
          min-height: 0;
        }
        .accordion-panel.accordion-collapsed {
          flex: 0 0 32px !important;
        }
        .accordion-bar {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 0 12px;
          height: 32px;
          font-size: 11px;
          font-weight: 600;
          text-transform: uppercase;
          letter-spacing: 0.5px;
          color: var(--text-muted);
          cursor: pointer;
          user-select: none;
          flex-shrink: 0;
          background: var(--bg-secondary);
          border-top: 1px solid var(--border);
        }
        .accordion-panel:first-child .accordion-bar {
          border-top: none;
        }
        .accordion-bar:hover {
          color: var(--text-secondary);
          background: var(--bg-hover);
        }
        /* Hovering a task tab must not light up the whole bar — the bar's
           hover is the collapse affordance, and the tabs have their own. */
        .accordion-bar:hover:has(.accordion-bar-slot:hover) {
          color: var(--text-muted);
          background: var(--bg-secondary);
        }
        .accordion-chevron {
          transition: transform 0.25s cubic-bezier(0.4, 0, 0.2, 1);
          flex-shrink: 0;
          color: var(--text-muted);
        }
        .accordion-chevron.open {
          transform: rotate(90deg);
        }
        .accordion-bar-slot {
          display: flex;
          align-items: stretch;
          flex: 1 1 auto;
          min-width: 0;
          height: 100%;
          cursor: default;
        }
        .accordion-bar-slot:empty {
          display: none;
        }
        .accordion-bar-actions {
          display: flex;
          align-items: center;
          gap: 2px;
          margin-left: auto;
          position: relative;
        }
        .accordion-bar-btn {
          background: none;
          border: none;
          color: var(--text-muted);
          cursor: pointer;
          padding: 3px;
          border-radius: 4px;
          display: flex;
          align-items: center;
        }
        .accordion-bar-btn:hover {
          color: var(--accent);
          background: var(--bg-hover);
        }
        .accordion-provider-icon {
          display: inline-block;
          width: 12px;
          height: 12px;
          mask-size: contain;
          -webkit-mask-size: contain;
          mask-repeat: no-repeat;
          -webkit-mask-repeat: no-repeat;
          flex-shrink: 0;
        }
        .accordion-bar-detail {
          font-weight: 400;
          text-transform: none;
          letter-spacing: 0;
          color: var(--text-muted);
          font-family: 'Geist Mono', 'JetBrains Mono', monospace;
          font-size: 11px;
          opacity: 0.6;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .accordion-body-wrapper {
          flex: 1;
          overflow: hidden;
          min-height: 0;
        }
        .accordion-collapsed .accordion-body-wrapper {
          flex: 0;
          height: 0;
        }
        .accordion-body {
          height: 100%;
          display: flex;
          flex-direction: column;
          overflow: hidden;
        }
        .accordion-body .terminal-panel {
          height: 100%;
          border-top: none;
        }
        .drag-handle {
          height: 6px;
          flex-shrink: 0;
          cursor: row-resize;
          background: transparent;
          position: relative;
          z-index: 10;
        }
        .drag-handle::after {
          content: '';
          position: absolute;
          left: 50%;
          top: 50%;
          transform: translate(-50%, -50%);
          width: 32px;
          height: 3px;
          border-radius: 2px;
          background: var(--text-muted);
          opacity: 0;
          transition: opacity 0.15s;
        }
        .drag-handle:hover::after,
        .drag-handle.dragging::after {
          opacity: 0.5;
        }
        .drag-handle:hover,
        .drag-handle.dragging {
          background: var(--bg-hover);
        }
        .drag-overlay {
          position: fixed;
          inset: 0;
          z-index: 9999;
          cursor: row-resize;
        }
      `} />
    </div>
  );
}
