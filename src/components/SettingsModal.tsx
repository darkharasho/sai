import { useState, useEffect, useRef } from 'react';
import type { ModelChoice, EffortLevel, CodexEffort, CodexModelOption, ClaudeModelOption, AIProvider } from '../types';
import { isAIProvider } from '../types';
import { X, Check, ChevronDown, Settings as SettingsIcon, Monitor, Type, PanelLeft, Palette, HardDrive, Keyboard, Smartphone, Link, Globe } from 'lucide-react';
import KeybindingsPage from './Settings/KeybindingsPage';
import RemoteSettings from './Settings/RemoteSettings';
import BrowserSettings from './Settings/BrowserSettings';
import IntegrationsPage from './Settings/IntegrationsPage';
import { THEMES, applyTheme, setAccent, getActiveAccentId, type ThemeId, HIGHLIGHT_THEMES, getActiveHighlightTheme, setActiveHighlightTheme, getShikiHighlighter, type HighlightThemeId } from '../themes';
import { ACCENTS, isAccentId, type AccentId } from '../accents';
import { ALL_CODEX_EFFORTS, effortsForCodexModel, normalizeCodexEffort } from '../lib/codexEffort';
import { setMessageStampMode } from './Chat/useMessageStampPref';
import { setTaskTagsPref } from './Chat/useTaskTagsPref';
import { SharedStyle } from './SharedStyle';

const EFFORT_OPTIONS: { id: EffortLevel; label: string }[] = [
  { id: 'low',    label: 'Low'    },
  { id: 'medium', label: 'Medium' },
  { id: 'high',   label: 'High'   },
  { id: 'xhigh',  label: 'X-High' },
  { id: 'max',    label: 'Max'    },
];

interface Props {
  onClose: () => void;
  onSettingChange?: (key: string, value: any) => void;
  onOpenWhatsNew?: () => void;
  onHistoryRetentionChange?: (days: number | null) => void;
  claudeModel?: ModelChoice;
  onClaudeModelChange?: (m: ModelChoice) => void;
  claudeEffort?: EffortLevel;
  onClaudeEffortChange?: (e: EffortLevel) => void;
  claudeModels?: ClaudeModelOption[];
}

const TIMEOUT_OPTIONS = [
  { label: '5 minutes',  value: 5 * 60 * 1000 },
  { label: '15 minutes', value: 15 * 60 * 1000 },
  { label: '30 minutes', value: 30 * 60 * 1000 },
  { label: '1 hour',     value: 60 * 60 * 1000 },
  { label: '2 hours',    value: 2 * 60 * 60 * 1000 },
  { label: '4 hours',    value: 4 * 60 * 60 * 1000 },
  { label: 'Never',      value: 0 },
];

const DEFAULT_TIMEOUT = 60 * 60 * 1000;
const FONT_SIZES = [11, 12, 13, 14, 15, 16, 18, 20];

const SIDEBAR_WIDTH_OPTIONS = [
  { label: 'Narrow',  value: 200 },
  { label: 'Medium',  value: 250 },
  { label: 'Wide',    value: 300 },
];

const AUTO_COMPACT_OPTIONS = [
  { label: 'Off',  value: 0 },
  { label: '30%',  value: 30 },
  { label: '40%',  value: 40 },
  { label: '50%',  value: 50 },
  { label: '60%',  value: 60 },
  { label: '70%',  value: 70 },
  { label: '80%',  value: 80 },
];

const SUBPROCESS_MEM_CAP_OPTIONS = [
  { label: 'Unlimited', value: 0 },
  { label: '2 GB',      value: 2048 },
  { label: '4 GB',      value: 4096 },
  { label: '6 GB',      value: 6144 },
  { label: '8 GB',      value: 8192 },
  { label: '12 GB',     value: 12288 },
];

const RETENTION_OPTIONS: { label: string; value: number | null }[] = [
  { label: '1 week', value: 7 },
  { label: '2 weeks', value: 14 },
  { label: '1 month', value: 30 },
  { label: '3 months', value: 90 },
  { label: 'Unlimited', value: null },
];

type SyncStatus = 'idle' | 'syncing' | 'synced' | 'error';
type SettingsPage = 'general' | 'editor' | 'layout' | 'style' | 'storage' | 'provider' | 'claude' | 'codex' | 'gemini' | 'kimi' | 'remote' | 'browser' | 'keybindings' | 'integrations';

function formatRelative(ts: number): string {
  const secs = Math.floor((Date.now() - ts) / 1000);
  if (secs < 10) return 'just now';
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  return `${Math.floor(mins / 60)}h ago`;
}

const PROVIDER_OPTIONS: { id: AIProvider; label: string; svg: string; color: string }[] = [
  { id: 'claude', label: 'Claude', svg: 'svg/claude.svg', color: '#e27b4a' },
  { id: 'codex', label: 'Codex', svg: 'svg/codex.svg', color: '#fff' },
  { id: 'gemini', label: 'Antigravity CLI', svg: 'svg/antigravity.svg', color: '#4285f4' },
  { id: 'kimi', label: 'Kimi CLI', svg: 'svg/kimi.svg', color: '#fff' },
];

function lowestCodexEffort(model: CodexModelOption | undefined): CodexEffort | undefined {
  const supported = effortsForCodexModel(model);
  return ALL_CODEX_EFFORTS.find(effort => supported.includes(effort));
}

export default function SettingsModal({ onClose, onSettingChange, onOpenWhatsNew, onHistoryRetentionChange, claudeModel, onClaudeModelChange, claudeEffort, onClaudeEffortChange, claudeModels = [] }: Props) {
  const [suspendTimeout, setSuspendTimeout] = useState<number>(DEFAULT_TIMEOUT);
  const [editorFontSize, setEditorFontSize] = useState(13);
  const [editorMinimap, setEditorMinimap] = useState(true);
  const [aiProvider, setAiProvider] = useState<AIProvider>('claude');
  const [loadGuardEnabled, setLoadGuardEnabled] = useState(true);
  const [loadGuardAutoKill, setLoadGuardAutoKill] = useState(true);
  const [claudeBackend, setClaudeBackend] = useState<'cli' | 'sdk'>('sdk');
  const [claudeShowReasoning, setClaudeShowReasoning] = useState(false);
  const [claudeAgentProgressSummaries, setClaudeAgentProgressSummaries] = useState(true);
  const [claudeMaxBudgetUsd, setClaudeMaxBudgetUsd] = useState(0);
  const [claude1MContext, setClaude1MContext] = useState(false);
  const [lowTokenMode, setLowTokenMode] = useState(false);
  const [codexLowTokenMode, setCodexLowTokenMode] = useState(false);
  const [geminiLowTokenMode, setGeminiLowTokenMode] = useState(false);
  const [providerOpen, setProviderOpen] = useState(false);
  const providerRef = useRef<HTMLDivElement>(null);
  const [commitMessageProvider, setCommitMessageProvider] = useState<AIProvider>('claude');
  const [lockCommitProvider, setLockCommitProvider] = useState(false);
  const [commitProviderOpen, setCommitProviderOpen] = useState(false);
  const commitProviderRef = useRef<HTMLDivElement>(null);
  const [claudeModelOpen, setClaudeModelOpen] = useState(false);
  const claudeModelRef = useRef<HTMLDivElement>(null);
  const [claudeEffortOpen, setClaudeEffortOpen] = useState(false);
  const claudeEffortRef = useRef<HTMLDivElement>(null);
  const [geminiDefaultModel, setGeminiDefaultModel] = useState('');
  const [geminiDefaultApprovalMode, setGeminiDefaultApprovalMode] = useState<'default' | 'auto_edit' | 'yolo' | 'plan'>('default');
  const [geminiDefaultConversationMode, setGeminiDefaultConversationMode] = useState<'planning' | 'fast'>('planning');
  const [kimiDefaultModel, setKimiDefaultModel] = useState('kimi-k3');
  const [kimiDefaultApprovalMode, setKimiDefaultApprovalMode] = useState<'default' | 'auto_edit' | 'yolo' | 'plan'>('default');
  const [codexDefaultModel, setCodexDefaultModel] = useState('');
  const [codexDefaultPermission, setCodexDefaultPermission] = useState<'auto' | 'read-only' | 'full-access'>('auto');
  const [codexDefaultEffort, setCodexDefaultEffort] = useState<CodexEffort>('high');
  const [codexBackendMode, setCodexBackendMode] = useState<'sdk' | 'app-server'>('sdk');
  const [codexAppServerStatus, setCodexAppServerStatus] = useState<{ available: boolean; reason?: string }>({ available: true });
  const [codexAvailableModels, setCodexAvailableModels] = useState<CodexModelOption[]>([]);
  const codexAvailableModelsRef = useRef<CodexModelOption[]>([]);
  const codexSettingsRef = useRef<{ model?: string; permission?: 'auto' | 'read-only' | 'full-access'; effort?: CodexEffort }>({});
  const codexSettingsRevision = useRef(0);
  const codexSettingsTouchedRef = useRef<Set<'model' | 'permission' | 'effort'>>(new Set());
  const pendingRemoteCodexModelRef = useRef<string | null>(null);
  const [geminiAvailableModels, setGeminiAvailableModels] = useState<{ id: string; name: string }[]>([]);
  const [systemNotifications, setSystemNotifications] = useState(false);
  const [toolCallsExpanded, setToolCallsExpanded] = useState(true);
  const [messageStampTime, setMessageStampTime] = useState(false);
  const [tagMessagesWithTask, setTagMessagesWithTask] = useState(false);
  const [saiAnimationEnabled, setSaiAnimationEnabled] = useState(true);
  const [focusedChat, setFocusedChat] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(300);
  const [autoCompactThreshold, setAutoCompactThreshold] = useState(0);
  const [subprocessMemoryCapMB, setSubprocessMemoryCapMB] = useState<number>(4096);
  const [mcpConfigPath, setMcpConfigPath] = useState('');
  const [defaultProjectDir, setDefaultProjectDir] = useState('');
  const [aiTitleGeneration, setAiTitleGeneration] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('idle');
  const [lastSynced, setLastSynced] = useState<number | null>(null);
  const [isAuthed, setIsAuthed] = useState(false);
  const [theme, setTheme] = useState<ThemeId>('default');
  const [accent, setAccentState] = useState<AccentId>(getActiveAccentId());
  const [highlightTheme, setHighlightTheme] = useState<HighlightThemeId>('monokai');
  const [roundedCorners, setRoundedCorners] = useState(false);
  const [overlayEnabled, setOverlayEnabled] = useState(false);
  const [historyRetention, setHistoryRetention] = useState<number | null>(14);
  const [previewHtml, setPreviewHtml] = useState('');

  const [activePage, setActivePage] = useState<SettingsPage>('general');
  const activePageRef = useRef<SettingsPage>('general');
  activePageRef.current = activePage;

  function applyCodexModelCatalog(models: CodexModelOption[], defaultModel: string, forceRefresh = false): void {
    codexSettingsRevision.current += 1;
    codexAvailableModelsRef.current = models;
    setCodexAvailableModels(models);
    const current = codexSettingsRef.current;
    const pendingModel = pendingRemoteCodexModelRef.current;
    const pendingSupported = !!pendingModel && models.some(option => option.id === pendingModel);
    if (pendingSupported) {
      codexSettingsTouchedRef.current.add('model');
    }
    const model = pendingSupported
      ? pendingModel
      : current.model && models.some(option => option.id === current.model)
        ? current.model
        : models.some(option => option.id === defaultModel) ? defaultModel : models[0]?.id || '';
    if (pendingSupported || (forceRefresh && pendingModel)) pendingRemoteCodexModelRef.current = null;
    const effort = normalizeCodexEffort(current.effort ?? codexDefaultEffort, models.find(option => option.id === model));
    const modelChanged = model !== current.model;
    const effortChanged = effort !== current.effort;
    const next = { ...current, model };
    if (effort) next.effort = effort;
    else delete next.effort;
    codexSettingsRef.current = next;
    setCodexDefaultModel(model);
    if (effort) setCodexDefaultEffort(effort);
    if (onSettingChange) {
      if (modelChanged) onSettingChange('codexModel', model);
      if (effortChanged) onSettingChange('codexEffort', effort);
    } else if (modelChanged || effortChanged) {
      window.sai.settingsSet('codex', next);
    }
  }

  function refreshCodexCatalog(forceRefresh: boolean): void {
    (window.sai as any).codexModels?.(forceRefresh).then((result: { models: CodexModelOption[]; defaultModel: string } | undefined) => {
      if (result?.models?.length) applyCodexModelCatalog(result.models, result.defaultModel, forceRefresh);
      else if (forceRefresh) pendingRemoteCodexModelRef.current = null;
    }).catch(() => {});
  }

  function refreshCodexAppServerStatus(): void {
    window.sai.codexAppServerPreviewStatus?.()
      .then((status) => setCodexAppServerStatus(status))
      .catch(() => setCodexAppServerStatus({ available: false, reason: 'Unable to check App Server preview' }));
  }

  useEffect(() => {
    let mounted = true;
    window.sai.settingsGet('suspendTimeout', DEFAULT_TIMEOUT).then((v: number) => setSuspendTimeout(v));
    window.sai.settingsGet('editorFontSize', 13).then((v: number) => setEditorFontSize(v));
    window.sai.settingsGet('editorMinimap', true).then((v: boolean) => setEditorMinimap(v));
    window.sai.settingsGet('gemini', {}).then((g: any) => {
      if (g.model) setGeminiDefaultModel(g.model);
      if (g.approvalMode === 'default' || g.approvalMode === 'auto_edit' || g.approvalMode === 'yolo' || g.approvalMode === 'plan') setGeminiDefaultApprovalMode(g.approvalMode);
      if (g.conversationMode === 'planning' || g.conversationMode === 'fast') setGeminiDefaultConversationMode(g.conversationMode);
    });
    window.sai.settingsGet('kimi', {}).then((k: any) => {
      if (k.model) setKimiDefaultModel(k.model);
      if (k.approvalMode === 'default' || k.approvalMode === 'auto_edit' || k.approvalMode === 'yolo' || k.approvalMode === 'plan') setKimiDefaultApprovalMode(k.approvalMode);
    });
    window.sai.settingsGet('codex', {}).then((c: any) => {
      if (!mounted) return;
      const next = {
        ...(typeof c?.model === 'string' && c.model ? { model: c.model } : {}),
        ...(c?.permission === 'auto' || c?.permission === 'read-only' || c?.permission === 'full-access' ? { permission: c.permission } : {}),
        ...(ALL_CODEX_EFFORTS.includes(c?.effort) ? { effort: c.effort as CodexEffort } : {}),
      };
      const merged = { ...codexSettingsRef.current };
      if (!codexSettingsTouchedRef.current.has('model') && next.model) {
        const models = codexAvailableModelsRef.current;
        if (models.length === 0 || models.some(model => model.id === next.model)) merged.model = next.model;
      }
      if (!codexSettingsTouchedRef.current.has('permission') && next.permission) merged.permission = next.permission;
      if (!codexSettingsTouchedRef.current.has('effort') && next.effort) {
        const selectedModel = codexAvailableModelsRef.current.find(model => model.id === merged.model);
        const normalizedEffort = normalizeCodexEffort(next.effort, selectedModel);
        if (normalizedEffort) merged.effort = normalizedEffort;
        else delete merged.effort;
      }
      codexSettingsRef.current = merged;
      if (merged.model) setCodexDefaultModel(merged.model);
      if (merged.permission) setCodexDefaultPermission(merged.permission);
      if (merged.effort) setCodexDefaultEffort(merged.effort);
    });
    window.sai.settingsGet('codexBackendMode', 'sdk').then((value: unknown) => {
      if (!mounted) return;
      const mode = value === 'app-server' ? 'app-server' : 'sdk';
      setCodexBackendMode(mode);
      void window.sai.codexBackendModeSet?.(mode);
    });
    refreshCodexAppServerStatus();
    (window.sai as any).geminiModels?.().then((result: { models: { id: string; name: string }[]; defaultModel: string } | undefined) => {
      if (result?.models?.length) {
        setGeminiAvailableModels(result.models);
        setGeminiDefaultModel(prev => prev || result.defaultModel || '');
      }
    }).catch(() => {});
    window.sai.settingsGet('systemNotifications', false).then((v: boolean) => setSystemNotifications(v));
    window.sai.settingsGet('toolCallsExpanded', true).then((v: boolean) => setToolCallsExpanded(v));
    window.sai.settingsGet('messageStampMode', 'duration').then((v: string) => setMessageStampTime(v === 'time'));
    window.sai.settingsGet('tagMessagesWithTask', false).then((v: boolean) => setTagMessagesWithTask(v === true));
    window.sai.settingsGet('saiAnimationEnabled', true).then((v: boolean) => setSaiAnimationEnabled(v !== false));
    window.sai.settingsGet('focusedChat', false).then((v: boolean) => setFocusedChat(v));
    window.sai.settingsGet('sidebarWidth', 300).then((v: number) => setSidebarWidth(v));
    window.sai.settingsGet('autoCompactThreshold', 0).then((v: number) => setAutoCompactThreshold(v));
    window.sai.settingsGet('subprocessMemoryCapMB', 4096).then((v: number) => setSubprocessMemoryCapMB(typeof v === 'number' ? v : 4096));
    window.sai.settingsGet('mcpConfigPath', '').then((v: string) => setMcpConfigPath(v || ''));
    window.sai.settingsGet('defaultProjectDir', '').then((v: string) => setDefaultProjectDir(v || ''));
    window.sai.settingsGet('aiTitleGeneration', false).then((v: boolean) => setAiTitleGeneration(!!v));
    window.sai.settingsGet('theme', 'default').then((v: string) => {
      const id = v as ThemeId;
      if (THEMES.some(t => t.id === id)) setTheme(id);
      setAccentState(getActiveAccentId());
    });
    window.sai.settingsGet('highlightTheme', 'monokai').then((v: string) => {
      if (HIGHLIGHT_THEMES.some(t => t.id === v)) setHighlightTheme(v as HighlightThemeId);
    });
    window.sai.settingsGet('roundedCorners', false).then((v: boolean) => setRoundedCorners(!!v));
    window.sai.settingsGet('overlayEnabled', false).then((v: boolean) => setOverlayEnabled(!!v));
    window.sai.settingsGet('aiProvider', 'claude').then((v: string) => {
      if (isAIProvider(v)) setAiProvider(v);
    });
    window.sai.settingsGet('loadGuardEnabled', true).then((v: boolean) => setLoadGuardEnabled(v !== false));
    window.sai.settingsGet('loadGuardAutoKill', true).then((v: boolean) => setLoadGuardAutoKill(v !== false));
    window.sai.settingsGet('claudeBackend', 'sdk').then((v: string) => {
      if (v === 'cli' || v === 'sdk') setClaudeBackend(v);
    });
    window.sai.settingsGet('claudeShowReasoning', false).then((v: boolean) => setClaudeShowReasoning(!!v));
    window.sai.settingsGet('claudeAgentProgressSummaries', true).then((v: boolean) => setClaudeAgentProgressSummaries(v !== false));
    window.sai.settingsGet('claudeMaxBudgetUsd', 0).then((v: number) => setClaudeMaxBudgetUsd(Number(v) || 0));
    window.sai.settingsGet('claude1MContext', false).then((v: boolean) => setClaude1MContext(!!v));
    window.sai.settingsGet('lowTokenMode', false).then((v: boolean) => setLowTokenMode(!!v));
    window.sai.settingsGet('codexLowTokenMode', false).then((v: boolean) => setCodexLowTokenMode(!!v));
    window.sai.settingsGet('geminiLowTokenMode', false).then((v: boolean) => setGeminiLowTokenMode(!!v));
    window.sai.settingsGet('commitMessageProvider', 'claude').then((v: string) => {
      if (isAIProvider(v)) setCommitMessageProvider(v);
    });
    window.sai.settingsGet('lockCommitProvider', false).then((v: boolean) => setLockCommitProvider(!!v));
    window.sai.settingsGet('historyRetention', 14).then((v: number | null) => setHistoryRetention(v));
    window.sai.githubGetUser().then((u: any) => setIsAuthed(!!u));

    const unsubSync = window.sai.githubOnSyncStatus((data: { status: string; lastSynced?: number }) => {
      setSyncStatus(data.status as SyncStatus);
      if (data.lastSynced) setLastSynced(data.lastSynced);
    });

    // Re-read settings if remote sync updated them while modal was open
    const unsubApplied = window.sai.githubOnSettingsApplied((remote: Record<string, any>) => {
      if ('suspendTimeout' in remote) setSuspendTimeout(remote.suspendTimeout);
      if ('editorFontSize' in remote) setEditorFontSize(remote.editorFontSize);
      if ('editorMinimap' in remote) setEditorMinimap(remote.editorMinimap);
      if ('aiProvider' in remote && isAIProvider(remote.aiProvider)) setAiProvider(remote.aiProvider);
      if ('codex' in remote && remote.codex && typeof remote.codex === 'object') {
        codexSettingsRevision.current += 1;
        const c = remote.codex;
        const models = codexAvailableModelsRef.current;
        const requestedModel = typeof c.model === 'string' && c.model ? c.model : undefined;
        const requestedModelValid = !!requestedModel && models.some(model => model.id === requestedModel);
        if (requestedModelValid) pendingRemoteCodexModelRef.current = null;
        if (requestedModel && !requestedModelValid) {
          pendingRemoteCodexModelRef.current = requestedModel;
          if (activePageRef.current === 'codex') refreshCodexCatalog(true);
        }
        const fallbackModel = models.some(model => model.id === codexSettingsRef.current.model)
          ? codexSettingsRef.current.model
          : models[0]?.id;
        const next = {
          ...codexSettingsRef.current,
          ...(requestedModelValid ? { model: requestedModel } : fallbackModel ? { model: fallbackModel } : {}),
          ...(c.permission === 'auto' || c.permission === 'read-only' || c.permission === 'full-access' ? { permission: c.permission } : {}),
          ...(ALL_CODEX_EFFORTS.includes(c.effort) ? { effort: c.effort as CodexEffort } : {}),
        };
        const selectedModel = codexAvailableModelsRef.current.find(model => model.id === next.model);
        const normalizedEffort = normalizeCodexEffort(next.effort ?? 'high', selectedModel);
        if (normalizedEffort) next.effort = normalizedEffort;
        else delete next.effort;
        codexSettingsRef.current = next;
        if (requestedModelValid) {
          codexSettingsTouchedRef.current.add('model');
        }
        if (c.permission === 'auto' || c.permission === 'read-only' || c.permission === 'full-access') codexSettingsTouchedRef.current.add('permission');
        if (ALL_CODEX_EFFORTS.includes(c.effort)) codexSettingsTouchedRef.current.add('effort');
        if (next.model) setCodexDefaultModel(next.model);
        if (next.permission) setCodexDefaultPermission(next.permission);
        if (next.effort) setCodexDefaultEffort(next.effort);
      }
      if ('commitMessageProvider' in remote && isAIProvider(remote.commitMessageProvider)) setCommitMessageProvider(remote.commitMessageProvider);
      if ('lockCommitProvider' in remote) setLockCommitProvider(remote.lockCommitProvider);
      if ('systemNotifications' in remote) setSystemNotifications(remote.systemNotifications);
      if ('toolCallsExpanded' in remote) setToolCallsExpanded(remote.toolCallsExpanded);
      if ('tagMessagesWithTask' in remote) { setTagMessagesWithTask(remote.tagMessagesWithTask === true); setTaskTagsPref(remote.tagMessagesWithTask === true); }
      if ('messageStampMode' in remote) { setMessageStampTime(remote.messageStampMode === 'time'); setMessageStampMode(remote.messageStampMode === 'time' ? 'time' : 'duration'); }
      if ('saiAnimationEnabled' in remote) setSaiAnimationEnabled(remote.saiAnimationEnabled !== false);
      if ('focusedChat' in remote) setFocusedChat(remote.focusedChat);
      if ('sidebarWidth' in remote) setSidebarWidth(remote.sidebarWidth);
      if ('autoCompactThreshold' in remote) setAutoCompactThreshold(remote.autoCompactThreshold);
      if ('subprocessMemoryCapMB' in remote) setSubprocessMemoryCapMB(remote.subprocessMemoryCapMB);
      if ('accent' in remote && isAccentId(remote.accent)) {
        setAccentState(remote.accent);
        setAccent(remote.accent);
      }
      if ('theme' in remote && THEMES.some(t => t.id === remote.theme)) {
        setTheme(remote.theme);
        applyTheme(remote.theme);
        setAccentState(getActiveAccentId());
      }
      if ('highlightTheme' in remote && HIGHLIGHT_THEMES.some(t => t.id === remote.highlightTheme)) {
        setHighlightTheme(remote.highlightTheme);
        setActiveHighlightTheme(remote.highlightTheme);
      }
      if ('roundedCorners' in remote) {
        setRoundedCorners(!!remote.roundedCorners);
        document.documentElement.classList.toggle('rounded-corners', !!remote.roundedCorners);
      }
      if ('historyRetention' in remote) setHistoryRetention(remote.historyRetention);
    });

    return () => { mounted = false; unsubSync(); unsubApplied(); };
  }, []);

  useEffect(() => {
    if (activePage !== 'codex') return;
    refreshCodexCatalog(Boolean(pendingRemoteCodexModelRef.current));
  }, [activePage]);

  // Render code preview for highlight theme
  useEffect(() => {
    const sample = `function greet(name: string) {\n  const msg = \`Hello, \${name}!\`;\n  console.log(msg);\n  return msg;\n}`;
    getShikiHighlighter().then(hl => {
      try {
        setPreviewHtml(hl.codeToHtml(sample, { lang: 'typescript', theme: highlightTheme }));
      } catch { /* theme not loaded */ }
    });
  }, [highlightTheme]);

  // Close provider dropdown on outside click
  useEffect(() => {
    if (!providerOpen) return;
    const handler = (e: MouseEvent) => {
      if (providerRef.current && !providerRef.current.contains(e.target as Node)) setProviderOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [providerOpen]);

  useEffect(() => {
    if (!commitProviderOpen) return;
    const handler = (e: MouseEvent) => {
      if (commitProviderRef.current && !commitProviderRef.current.contains(e.target as Node)) setCommitProviderOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [commitProviderOpen]);

  useEffect(() => {
    if (!claudeModelOpen) return;
    const handler = (e: MouseEvent) => {
      if (claudeModelRef.current && !claudeModelRef.current.contains(e.target as Node)) setClaudeModelOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [claudeModelOpen]);

  useEffect(() => {
    if (!claudeEffortOpen) return;
    const handler = (e: MouseEvent) => {
      if (claudeEffortRef.current && !claudeEffortRef.current.contains(e.target as Node)) setClaudeEffortOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [claudeEffortOpen]);

  const handleThemeChange = (id: ThemeId) => {
    setTheme(id);
    applyTheme(id);
    // A theme switch can change the resolved accent when none was picked.
    setAccentState(getActiveAccentId());
    window.sai.settingsSet('theme', id);
    onSettingChange?.('theme', id);
  };

  const handleAccentChange = (id: AccentId) => {
    setAccentState(id);
    setAccent(id);
    window.sai.settingsSet('accent', id);
    onSettingChange?.('accent', id);
  };

  const handleRoundedCornersChange = (value: boolean) => {
    setRoundedCorners(value);
    document.documentElement.classList.toggle('rounded-corners', value);
    window.sai.settingsSet('roundedCorners', value);
    onSettingChange?.('roundedCorners', value);
  };

  const handleOverlayEnabledChange = (value: boolean) => {
    setOverlayEnabled(value);
    window.sai.settingsSet('overlayEnabled', value);
    onSettingChange?.('overlayEnabled', value);
  };

  const handleHighlightThemeChange = (id: HighlightThemeId) => {
    setHighlightTheme(id);
    setActiveHighlightTheme(id);
    window.sai.settingsSet('highlightTheme', id);
    onSettingChange?.('highlightTheme', id);
  };

  const handleTimeoutChange = (value: number) => {
    setSuspendTimeout(value);
    window.sai.settingsSet('suspendTimeout', value);
  };

  const handleFontSizeChange = (value: number) => {
    setEditorFontSize(value);
    window.sai.settingsSet('editorFontSize', value);
    onSettingChange?.('editorFontSize', value);
  };

  const handleMinimapChange = (value: boolean) => {
    setEditorMinimap(value);
    window.sai.settingsSet('editorMinimap', value);
    onSettingChange?.('editorMinimap', value);
  };

  const handleProviderChange = (value: AIProvider) => {
    setAiProvider(value);
    window.sai.settingsSet('aiProvider', value);
    onSettingChange?.('aiProvider', value);

    if (lockCommitProvider) {
      setCommitMessageProvider(value);
      window.sai.settingsSet('commitMessageProvider', value);
      onSettingChange?.('commitMessageProvider', value);
    }
  };

  const handleLoadGuardEnabledChange = (value: boolean) => {
    setLoadGuardEnabled(value);
    window.sai.settingsSet('loadGuardEnabled', value);
  };

  const handleLoadGuardAutoKillChange = (value: boolean) => {
    setLoadGuardAutoKill(value);
    window.sai.settingsSet('loadGuardAutoKill', value);
  };

  const handleClaudeBackendChange = (value: 'cli' | 'sdk') => {
    setClaudeBackend(value);
    window.sai.settingsSet('claudeBackend', value);
    onSettingChange?.('claudeBackend', value);
  };

  const handleClaudeShowReasoningChange = (value: boolean) => {
    setClaudeShowReasoning(value);
    window.sai.settingsSet('claudeShowReasoning', value);
    onSettingChange?.('claudeShowReasoning', value);
  };

  const handleClaudeAgentProgressSummariesChange = (value: boolean) => {
    setClaudeAgentProgressSummaries(value);
    window.sai.settingsSet('claudeAgentProgressSummaries', value);
    onSettingChange?.('claudeAgentProgressSummaries', value);
  };

  const handleLowTokenModeChange = async (enabled: boolean) => {
    const sai = window.sai;
    if (enabled) {
      const snapshot = await Promise.all([
        sai.settingsGet('claude', {}), sai.settingsGet('claudeShowReasoning', false),
        sai.settingsGet('claudeAgentProgressSummaries', true), sai.settingsGet('autoCompactThreshold', 0),
        sai.settingsGet('claudeMaxBudgetUsd', 0),
      ]);
      await sai.settingsSet('lowTokenModeSnapshot', snapshot);
      await Promise.all([
        sai.settingsSet('claude', { ...snapshot[0], model: 'sonnet', effort: 'medium', workspaceOverrides: {} }),
        sai.settingsSet('claudeShowReasoning', false), sai.settingsSet('claudeAgentProgressSummaries', false),
        sai.settingsSet('autoCompactThreshold', 60),
        sai.settingsSet('claudeMaxBudgetUsd', 0), sai.settingsSet('lowTokenMode', true),
      ]);
      onClaudeModelChange?.('sonnet'); onClaudeEffortChange?.('medium');
      setClaudeShowReasoning(false); setClaudeAgentProgressSummaries(false); setClaudeMaxBudgetUsd(0); setLowTokenMode(true);
    } else {
      const snapshot = await sai.settingsGet('lowTokenModeSnapshot', null) as unknown[] | null;
      // 5 entries; legacy snapshots had 8 (three extra entries before the budget).
      if (!Array.isArray(snapshot) || (snapshot.length !== 5 && snapshot.length !== 8)) return;
      const [claude, reasoning, progress, compact] = snapshot;
      const budget = snapshot[snapshot.length - 1];
      await Promise.all([
        sai.settingsSet('claude', claude), sai.settingsSet('claudeShowReasoning', reasoning), sai.settingsSet('claudeAgentProgressSummaries', progress),
        sai.settingsSet('autoCompactThreshold', compact), sai.settingsSet('claudeMaxBudgetUsd', budget), sai.settingsSet('lowTokenMode', false),
      ]);
      const c = claude as { model?: ModelChoice; effort?: EffortLevel };
      if (c.model) onClaudeModelChange?.(c.model); if (c.effort) onClaudeEffortChange?.(c.effort);
      setClaudeShowReasoning(!!reasoning); setClaudeAgentProgressSummaries(progress !== false); setClaudeMaxBudgetUsd(Number(budget) || 0); setLowTokenMode(false);
    }
  };

  const handleCodexLowTokenModeChange = async (enabled: boolean) => {
    const sai = window.sai;
    if (enabled) {
      const snapshot = await sai.settingsGet('codex', {});
      const model = codexAvailableModels.find(option => option.id === codexDefaultModel);
      const effort = lowestCodexEffort(model);
      await sai.settingsSet('codexLowTokenModeSnapshot', snapshot);
      if (effort) {
        codexSettingsRevision.current += 1;
        codexSettingsTouchedRef.current.add('effort');
        codexSettingsRef.current = { ...codexSettingsRef.current, effort };
        setCodexDefaultEffort(effort);
        await sai.settingsSet('codex', codexSettingsRef.current);
        onSettingChange?.('codexEffort', effort);
      }
      await sai.settingsSet('codexLowTokenMode', true);
      setCodexLowTokenMode(true);
      return;
    }

    const snapshot = await sai.settingsGet('codexLowTokenModeSnapshot', null);
    if (snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)) {
      const restored = snapshot as { model?: string; permission?: 'auto' | 'read-only' | 'full-access'; effort?: CodexEffort };
      codexSettingsRevision.current += 1;
      codexSettingsRef.current = restored;
      if (restored.model) setCodexDefaultModel(restored.model);
      if (restored.permission) setCodexDefaultPermission(restored.permission);
      if (restored.effort) setCodexDefaultEffort(restored.effort);
      await sai.settingsSet('codex', restored);
      if (restored.model) onSettingChange?.('codexModel', restored.model);
      if (restored.permission) onSettingChange?.('codexPermission', restored.permission);
      if (restored.effort) onSettingChange?.('codexEffort', restored.effort);
    }
    await sai.settingsSet('codexLowTokenMode', false);
    setCodexLowTokenMode(false);
  };

  const handleGeminiLowTokenModeChange = async (enabled: boolean) => {
    const sai = window.sai;
    if (enabled) {
      const snapshot = await sai.settingsGet('gemini', {});
      const lowTokenModel = geminiAvailableModels[0]?.id || geminiDefaultModel;
      await sai.settingsSet('geminiLowTokenModeSnapshot', snapshot);
      await sai.settingsSet('gemini', { ...snapshot, model: lowTokenModel, conversationMode: 'fast' });
      setGeminiDefaultModel(lowTokenModel);
      setGeminiDefaultConversationMode('fast');
      onSettingChange?.('geminiModel', lowTokenModel);
      onSettingChange?.('geminiConversationMode', 'fast');
      await sai.settingsSet('geminiLowTokenMode', true);
      setGeminiLowTokenMode(true);
      return;
    }

    const snapshot = await sai.settingsGet('geminiLowTokenModeSnapshot', null);
    if (snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)) {
      const restored = snapshot as { model?: string; approvalMode?: 'default' | 'auto_edit' | 'yolo' | 'plan'; conversationMode?: 'planning' | 'fast' };
      await sai.settingsSet('gemini', restored);
      if (restored.model) { setGeminiDefaultModel(restored.model); onSettingChange?.('geminiModel', restored.model); }
      if (restored.approvalMode) { setGeminiDefaultApprovalMode(restored.approvalMode); onSettingChange?.('geminiApprovalMode', restored.approvalMode); }
      if (restored.conversationMode) { setGeminiDefaultConversationMode(restored.conversationMode); onSettingChange?.('geminiConversationMode', restored.conversationMode); }
    }
    await sai.settingsSet('geminiLowTokenMode', false);
    setGeminiLowTokenMode(false);
  };

  const handleClaudeMaxBudgetChange = (value: number) => {
    setClaudeMaxBudgetUsd(value);
    window.sai.settingsSet('claudeMaxBudgetUsd', value);
    onSettingChange?.('claudeMaxBudgetUsd', value);
  };

  const handleClaude1MContextChange = (value: boolean) => {
    setClaude1MContext(value);
    window.sai.settingsSet('claude1MContext', value);
    onSettingChange?.('claude1MContext', value);
  };

  const handleCommitProviderChange = (value: AIProvider) => {
    if (lockCommitProvider) return;
    setCommitMessageProvider(value);
    window.sai.settingsSet('commitMessageProvider', value);
    onSettingChange?.('commitMessageProvider', value);
  };

  const handleLockCommitProviderChange = (value: boolean) => {
    setLockCommitProvider(value);
    window.sai.settingsSet('lockCommitProvider', value);
    onSettingChange?.('lockCommitProvider', value);

    if (value) {
      // Sync commit provider to chat provider when turning on
      setCommitMessageProvider(aiProvider);
      window.sai.settingsSet('commitMessageProvider', aiProvider);
      onSettingChange?.('commitMessageProvider', aiProvider);
    }
  };


  const handleGeminiDefaultModelChange = (model: string) => {
    setGeminiDefaultModel(model);
    window.sai.settingsGet('gemini', {}).then((existing: any) => {
      window.sai.settingsSet('gemini', { ...existing, model });
    });
    onSettingChange?.('geminiModel', model);
  };

  const handleGeminiDefaultApprovalModeChange = (mode: 'default' | 'auto_edit' | 'yolo' | 'plan') => {
    setGeminiDefaultApprovalMode(mode);
    window.sai.settingsGet('gemini', {}).then((existing: any) => {
      window.sai.settingsSet('gemini', { ...existing, approvalMode: mode });
    });
    onSettingChange?.('geminiApprovalMode', mode);
  };

  const handleGeminiDefaultConversationModeChange = (mode: 'planning' | 'fast') => {
    setGeminiDefaultConversationMode(mode);
    window.sai.settingsGet('gemini', {}).then((existing: any) => {
      window.sai.settingsSet('gemini', { ...existing, conversationMode: mode });
    });
    onSettingChange?.('geminiConversationMode', mode);
  };

  const handleKimiDefaultModelChange = (model: string) => {
    setKimiDefaultModel(model);
    window.sai.settingsGet('kimi', {}).then((existing: any) => {
      window.sai.settingsSet('kimi', { ...existing, model });
    });
    onSettingChange?.('kimiModel', model);
  };

  const handleKimiDefaultApprovalModeChange = (mode: 'default' | 'auto_edit' | 'yolo' | 'plan') => {
    setKimiDefaultApprovalMode(mode);
    window.sai.settingsGet('kimi', {}).then((existing: any) => {
      window.sai.settingsSet('kimi', { ...existing, approvalMode: mode });
    });
    onSettingChange?.('kimiApprovalMode', mode);
  };

  const handleCodexDefaultModelChange = (model: string) => {
    codexSettingsRevision.current += 1;
    codexSettingsTouchedRef.current.add('model');
    codexSettingsTouchedRef.current.add('effort');
    const selectedModel = codexAvailableModels.find(option => option.id === model);
    const effort = normalizeCodexEffort(codexDefaultEffort, selectedModel);
    setCodexDefaultModel(model);
    if (effort) setCodexDefaultEffort(effort);
    const next = { ...codexSettingsRef.current, model };
    if (effort) next.effort = effort;
    else delete next.effort;
    codexSettingsRef.current = next;
    if (onSettingChange) {
      onSettingChange('codexModel', model);
      if (effort && effort !== codexDefaultEffort) onSettingChange('codexEffort', effort);
    } else {
      window.sai.settingsSet('codex', codexSettingsRef.current);
    }
  };

  const handleCodexDefaultPermissionChange = (permission: 'auto' | 'read-only' | 'full-access') => {
    codexSettingsRevision.current += 1;
    codexSettingsTouchedRef.current.add('permission');
    setCodexDefaultPermission(permission);
    codexSettingsRef.current = { ...codexSettingsRef.current, permission };
    if (onSettingChange) onSettingChange('codexPermission', permission);
    else window.sai.settingsSet('codex', codexSettingsRef.current);
  };

  const handleCodexDefaultEffortChange = (effort: CodexEffort) => {
    codexSettingsRevision.current += 1;
    codexSettingsTouchedRef.current.add('effort');
    const selectedModel = codexAvailableModels.find(option => option.id === codexDefaultModel);
    const normalized = normalizeCodexEffort(effort, selectedModel);
    if (!normalized) return;
    setCodexDefaultEffort(normalized);
    codexSettingsRef.current = { ...codexSettingsRef.current, effort: normalized };
    if (onSettingChange) onSettingChange('codexEffort', normalized);
    else window.sai.settingsSet('codex', codexSettingsRef.current);
  };

  const handleCodexBackendModeChange = (mode: 'sdk' | 'app-server') => {
    setCodexBackendMode(mode);
    window.sai.settingsSet('codexBackendMode', mode);
    void Promise.resolve(window.sai.codexBackendModeSet?.(mode)).finally(() => {
      refreshCodexAppServerStatus();
      onSettingChange?.('codexBackendMode', mode);
    });
  };

  const retryCodexAppServer = () => {
    // Re-submit the selected preview mode so the main-process selector clears
    // its scoped fallback and creates a fresh transport on the next scope.
    window.sai.codexBackendModeSet?.('app-server').finally(() => refreshCodexAppServerStatus());
  };

  const handleFocusedChatChange = (value: boolean) => {
    setFocusedChat(value);
    window.sai.settingsSet('focusedChat', value);
    onSettingChange?.('focusedChat', value);
  };

  const handleSidebarWidthChange = (value: number) => {
    setSidebarWidth(value);
    window.sai.settingsSet('sidebarWidth', value);
    onSettingChange?.('sidebarWidth', value);
  };

  const handleAiTitleGenerationChange = (value: boolean) => {
    setAiTitleGeneration(value);
    window.sai.settingsSet('aiTitleGeneration', value);
    onSettingChange?.('aiTitleGeneration', value);
  };

  const handleAutoCompactChange = (value: number) => {
    setAutoCompactThreshold(value);
    window.sai.settingsSet('autoCompactThreshold', value);
    onSettingChange?.('autoCompactThreshold', value);
  };

  const handleSubprocessMemoryCapChange = (value: number) => {
    setSubprocessMemoryCapMB(value);
    window.sai.settingsSet('subprocessMemoryCapMB', value);
    onSettingChange?.('subprocessMemoryCapMB', value);
  };

  const handleSystemNotificationsChange = (value: boolean) => {
    setSystemNotifications(value);
    window.sai.settingsSet('systemNotifications', value);
  };

  const handleToolCallsExpandedChange = (value: boolean) => {
    setToolCallsExpanded(value);
    window.sai.settingsSet('toolCallsExpanded', value);
    onSettingChange?.('toolCallsExpanded', value);
  };

  const handleMessageStampTimeChange = (value: boolean) => {
    const mode = value ? 'time' : 'duration';
    setMessageStampTime(value);
    window.sai.settingsSet('messageStampMode', mode);
    setMessageStampMode(mode);
    onSettingChange?.('messageStampMode', mode);
  };

  const handleTagMessagesWithTaskChange = (value: boolean) => {
    setTagMessagesWithTask(value);
    window.sai.settingsSet('tagMessagesWithTask', value);
    setTaskTagsPref(value);
    onSettingChange?.('tagMessagesWithTask', value);
  };

  const handleSaiAnimationEnabledChange = (value: boolean) => {
    setSaiAnimationEnabled(value);
    window.sai.settingsSet('saiAnimationEnabled', value);
    window.dispatchEvent(new CustomEvent('sai-pref-sai-animation', { detail: value }));
    onSettingChange?.('saiAnimationEnabled', value);
  };

  const handleSyncNow = () => {
    setSyncStatus('syncing');
    window.sai.githubSyncNow();
  };

  const renderEditorPage = () => (
    <section className="settings-section">
      <div className="settings-section-label">Editor</div>

      <div className="settings-row">
        <div className="settings-row-info">
          <div className="settings-row-name">Font size</div>
        </div>
        <select
          className="settings-select"
          value={editorFontSize}
          onChange={e => handleFontSizeChange(Number(e.target.value))}
        >
          {FONT_SIZES.map(s => (
            <option key={s} value={s}>{s}px</option>
          ))}
        </select>
      </div>

      <div className="settings-row settings-row-spaced">
        <div className="settings-row-info">
          <div className="settings-row-name">Minimap</div>
          <div className="settings-row-desc">Code overview on the right edge of the editor</div>
        </div>
        <button
          className={`settings-toggle${editorMinimap ? ' on' : ''}`}
          onClick={() => handleMinimapChange(!editorMinimap)}
          role="switch"
          aria-checked={editorMinimap}
        >
          <span className="settings-toggle-thumb" />
        </button>
      </div>
    </section>
  );

  const renderLayoutPage = () => (
    <section className="settings-section">
      <div className="settings-section-label">Layout</div>

      <div className="settings-row">
        <div className="settings-row-info">
          <div className="settings-row-name">Focused chat</div>
          <div className="settings-row-desc">Chat stays at 66%, editor and terminal toggle in the remaining space</div>
        </div>
        <button
          className={`settings-toggle${focusedChat ? ' on' : ''}`}
          onClick={() => handleFocusedChatChange(!focusedChat)}
          role="switch"
          aria-checked={focusedChat}
        >
          <span className="settings-toggle-thumb" />
        </button>
      </div>

      <div className="settings-row settings-row-spaced">
        <div className="settings-row-info">
          <div className="settings-row-name">Sidebar width</div>
          <div className="settings-row-desc">Width of the file explorer and git sidebars</div>
        </div>
        <select
          className="settings-select"
          value={sidebarWidth}
          onChange={e => handleSidebarWidthChange(Number(e.target.value))}
        >
          {SIDEBAR_WIDTH_OPTIONS.map(opt => (
            <option key={opt.value} value={opt.value}>{opt.label}</option>
          ))}
        </select>
      </div>
    </section>
  );

  const renderStylePage = () => (
    <>
      <section className="settings-section">
        <div className="settings-section-label">Theme</div>
        <div className="theme-grid">
          {THEMES.map(t => (
            <button
              key={t.id}
              className={`theme-card${theme === t.id ? ' active' : ''}`}
              onClick={() => handleThemeChange(t.id)}
            >
              <div className="theme-preview" style={{
                background: t.vars['--bg-primary'],
                borderColor: theme === t.id ? (t.vars['--accent'] || 'var(--accent)') : t.vars['--border'],
              }}>
                <div className="theme-preview-accent" style={{ background: t.vars['--accent'] || 'var(--accent)' }} />
                <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
                  <div className="theme-preview-sidebar" style={{ background: t.vars['--bg-secondary'] }} />
                  <div className="theme-preview-content">
                    <div className="theme-preview-bar" style={{ background: t.vars['--bg-elevated'] }} />
                    <div className="theme-preview-line" style={{ background: t.vars['--text-muted'], width: '70%' }} />
                    <div className="theme-preview-line" style={{ background: t.vars['--text-muted'], width: '50%' }} />
                    <div className="theme-preview-line" style={{ background: t.vars['--text-muted'], width: '60%' }} />
                  </div>
                </div>
              </div>
              <div className="theme-card-label">{t.label}</div>
              {theme === t.id && <Check size={12} className="theme-check" />}
            </button>
          ))}
        </div>
      </section>

      <div className="settings-divider" />

      <section className="settings-section">
        <div className="settings-section-label">Accent</div>
        <div className="accent-row">
          {ACCENTS.map(a => (
            <button
              key={a.id}
              className={`accent-swatch${accent === a.id ? ' active' : ''}`}
              style={{ background: a.base }}
              title={a.label}
              aria-label={a.label}
              aria-pressed={accent === a.id}
              onClick={() => handleAccentChange(a.id)}
            >
              {accent === a.id && <Check size={13} strokeWidth={3} />}
            </button>
          ))}
        </div>
      </section>

      <div className="settings-divider" />

      <section className="settings-section">
        <div className="settings-section-label">Window</div>
        <div className="settings-row">
          <div className="settings-row-info">
            <div className="settings-row-name">Rounded corners</div>
            <div className="settings-row-desc">Round the corners of the app window. Restart required (Linux/Windows switch to a custom titlebar; macOS keeps native controls).</div>
          </div>
          <button
            className={`settings-toggle${roundedCorners ? ' on' : ''}`}
            onClick={() => handleRoundedCornersChange(!roundedCorners)}
            role="switch"
            aria-checked={roundedCorners}
          >
            <span className="settings-toggle-thumb" />
          </button>
        </div>
      </section>

      <div className="settings-divider" />

      <section className="settings-section">
        <div className="settings-section-label">Code Highlighting</div>
        <div className="settings-row">
          <div className="settings-row-info">
            <div className="settings-row-name">Syntax theme</div>
            <div className="settings-row-desc">Colors used for code blocks, diffs, and tool call output</div>
          </div>
          <select
            className="settings-select"
            value={highlightTheme}
            onChange={e => handleHighlightThemeChange(e.target.value as HighlightThemeId)}
          >
            {HIGHLIGHT_THEMES.map(t => (
              <option key={t.id} value={t.id}>{t.label}</option>
            ))}
          </select>
        </div>
        {previewHtml && (
          <div className="highlight-preview" dangerouslySetInnerHTML={{ __html: previewHtml }} />
        )}
      </section>
    </>
  );

  const renderGeneralPage = () => (
    <>
      <section className="settings-section">
        <div className="settings-section-label">Workspaces</div>

        <div className="settings-row">
          <div className="settings-row-info">
            <div className="settings-row-name">Auto-suspend after</div>
            <div className="settings-row-desc">Idle workspaces are suspended to free up resources</div>
          </div>
          <select
            className="settings-select"
            value={suspendTimeout}
            onChange={e => handleTimeoutChange(Number(e.target.value))}
          >
            {TIMEOUT_OPTIONS.map(opt => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
        </div>
      </section>

      <div className="settings-divider" />

      <section className="settings-section">
        <div className="settings-section-label">Notifications</div>

        <div className="settings-row">
          <div className="settings-row-info">
            <div className="settings-row-name">System notifications</div>
            <div className="settings-row-desc">Send a desktop notification when a response completes and the app is not focused</div>
          </div>
          <button
            className={`settings-toggle${systemNotifications ? ' on' : ''}`}
            onClick={() => handleSystemNotificationsChange(!systemNotifications)}
            role="switch"
            aria-checked={systemNotifications}
          >
            <span className="settings-toggle-thumb" />
          </button>
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <div className="settings-row-name">Focus overlay</div>
            <div className="settings-row-desc">When SAI is in the background and something is running, show a small click-through status window. Press Ctrl+Shift+F9 to make it clickable and draggable; press again to release.</div>
          </div>
          <button
            className={`settings-toggle${overlayEnabled ? ' on' : ''}`}
            onClick={() => handleOverlayEnabledChange(!overlayEnabled)}
            role="switch"
            aria-checked={overlayEnabled}
          >
            <span className="settings-toggle-thumb" />
          </button>
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <div className="settings-row-name">Expand tool calls</div>
            <div className="settings-row-desc">Show tool call details expanded by default in the chat</div>
          </div>
          <button
            className={`settings-toggle${toolCallsExpanded ? ' on' : ''}`}
            onClick={() => handleToolCallsExpandedChange(!toolCallsExpanded)}
            role="switch"
            aria-checked={toolCallsExpanded}
          >
            <span className="settings-toggle-thumb" />
          </button>
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <div className="settings-row-name">Show reply time</div>
            <div className="settings-row-desc">Stamp each reply with the time it finished instead of how long the turn took</div>
          </div>
          <button
            className={`settings-toggle${messageStampTime ? ' on' : ''}`}
            onClick={() => handleMessageStampTimeChange(!messageStampTime)}
            role="switch"
            aria-checked={messageStampTime}
          >
            <span className="settings-toggle-thumb" />
          </button>
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <div className="settings-row-name">Tag messages with their task</div>
            <div className="settings-row-desc">Label every reply and tool call with the task tab it belongs to</div>
          </div>
          <button
            className={`settings-toggle${tagMessagesWithTask ? ' on' : ''}`}
            onClick={() => handleTagMessagesWithTaskChange(!tagMessagesWithTask)}
            role="switch"
            aria-checked={tagMessagesWithTask}
          >
            <span className="settings-toggle-thumb" />
          </button>
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <div className="settings-row-name">SAI streaming animation</div>
            <div className="settings-row-desc">Replace the streaming-message indicator with the SAI mark animation.</div>
          </div>
          <button
            className={`settings-toggle${saiAnimationEnabled ? ' on' : ''}`}
            onClick={() => handleSaiAnimationEnabledChange(!saiAnimationEnabled)}
            role="switch"
            aria-checked={saiAnimationEnabled}
          >
            <span className="settings-toggle-thumb" />
          </button>
        </div>

        {window.sai.platform === 'linux' && (
          <>
            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-row-name">Protect my PC from overload</div>
                <div className="settings-row-desc">Pause AI work when memory runs critically low, and tell the AI when the system is busy.</div>
              </div>
              <button
                className={`settings-toggle${loadGuardEnabled ? ' on' : ''}`}
                onClick={() => handleLoadGuardEnabledChange(!loadGuardEnabled)}
                role="switch"
                aria-checked={loadGuardEnabled}
              >
                <span className="settings-toggle-thumb" />
              </button>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-row-name">Stop SAI's heavy processes when needed</div>
                <div className="settings-row-desc">If SAI's own work is what's overloading your PC, stop the biggest offender.</div>
              </div>
              <button
                className={`settings-toggle${loadGuardAutoKill ? ' on' : ''}`}
                onClick={() => handleLoadGuardAutoKillChange(!loadGuardAutoKill)}
                role="switch"
                aria-checked={loadGuardAutoKill}
                disabled={!loadGuardEnabled}
                style={!loadGuardEnabled ? { opacity: 0.4, pointerEvents: 'none' } : undefined}
              >
                <span className="settings-toggle-thumb" />
              </button>
            </div>
          </>
        )}
      </section>

      {isAuthed && (
        <>
          <div className="settings-divider" />
          <div className="settings-sync-note">
            Settings are synced to your private <code>sai-config</code> GitHub repo and shared across devices.
          </div>
        </>
      )}

      {onOpenWhatsNew && (
        <>
          <div className="settings-divider" />
          <div className="settings-row">
            <div className="settings-row-info">
              <div className="settings-row-name">What's New</div>
              <div className="settings-row-desc">See what changed in this version</div>
            </div>
            <button
              className="settings-close"
              style={{ padding: '5px 10px', fontSize: 12, color: 'var(--accent)' }}
              onClick={() => { onOpenWhatsNew(); onClose(); }}
            >
              What's New
            </button>
          </div>
        </>
      )}
    </>
  );

  const renderProviderPage = () => (
    <>
      <section className="settings-section">
        <div className="settings-section-label">AI Provider</div>

        <div className="settings-row">
          <div className="settings-row-info">
            <div className="settings-row-name">Chat provider</div>
            <div className="settings-row-desc">Which AI backend to use for the chat panel</div>
          </div>
          <div className="provider-select" ref={providerRef}>
            <button className="provider-select-btn" onClick={() => setProviderOpen(!providerOpen)}>
              <span
                className="provider-icon"
                style={{
                  maskImage: `url('${PROVIDER_OPTIONS.find(p => p.id === aiProvider)!.svg}')`,
                  WebkitMaskImage: `url('${PROVIDER_OPTIONS.find(p => p.id === aiProvider)!.svg}')`,
                  backgroundColor: PROVIDER_OPTIONS.find(p => p.id === aiProvider)!.color,
                }}
              />
              <span>{PROVIDER_OPTIONS.find(p => p.id === aiProvider)!.label}</span>
              <ChevronDown size={11} style={{ opacity: 0.5 }} />
            </button>
            {providerOpen && (
              <div className="provider-dropdown">
                {PROVIDER_OPTIONS.map(opt => (
                  <button
                    key={opt.id}
                    className={`provider-dropdown-item ${opt.id === aiProvider ? 'active' : ''}`}
                    onClick={() => { handleProviderChange(opt.id); setProviderOpen(false); }}
                  >
                    <span
                      className="provider-icon"
                      style={{
                        maskImage: `url('${opt.svg}')`,
                        WebkitMaskImage: `url('${opt.svg}')`,
                        backgroundColor: opt.color,
                      }}
                    />
                    <span>{opt.label}</span>
                    {opt.id === aiProvider && <Check size={13} style={{ marginLeft: 'auto', color: 'var(--accent)' }} />}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {aiProvider === 'claude' && claudeModel !== undefined && onClaudeModelChange && (
          <div className="settings-row">
            <div className="settings-row-info">
              <div className="settings-row-name">Claude model</div>
              <div className="settings-row-desc">Default for all workspaces; chats can override per workspace</div>
            </div>
            <div className="provider-select" ref={claudeModelRef}>
              <button className="provider-select-btn" onClick={() => setClaudeModelOpen(!claudeModelOpen)}>
                <span>{claudeModels.find(m => m.id === claudeModel)?.label ?? claudeModel}</span>
                <ChevronDown size={11} style={{ opacity: 0.5 }} />
              </button>
              {claudeModelOpen && (
                <div className="provider-dropdown">
                  {(claudeModels.length > 0 ? claudeModels : [{ id: claudeModel, label: claudeModel, description: '' }]).map(opt => (
                    <button
                      key={opt.id}
                      className={`provider-dropdown-item ${opt.id === claudeModel ? 'active' : ''}`}
                      onClick={() => { onClaudeModelChange(opt.id as ModelChoice); setClaudeModelOpen(false); }}
                    >
                      <span>{opt.label}</span>
                      {opt.id === claudeModel && <Check size={13} style={{ marginLeft: 'auto', color: 'var(--accent)' }} />}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {aiProvider === 'claude' && claudeEffort !== undefined && onClaudeEffortChange && (
          <div className="settings-row">
            <div className="settings-row-info">
              <div className="settings-row-name">Claude effort</div>
              <div className="settings-row-desc">Default thinking effort; chats can override per workspace</div>
            </div>
            <div className="provider-select" ref={claudeEffortRef}>
              <button className="provider-select-btn" onClick={() => setClaudeEffortOpen(!claudeEffortOpen)}>
                <span>{EFFORT_OPTIONS.find(e => e.id === claudeEffort)?.label ?? claudeEffort}</span>
                <ChevronDown size={11} style={{ opacity: 0.5 }} />
              </button>
              {claudeEffortOpen && (
                <div className="provider-dropdown">
                  {EFFORT_OPTIONS.map(opt => (
                    <button
                      key={opt.id}
                      className={`provider-dropdown-item ${opt.id === claudeEffort ? 'active' : ''}`}
                      onClick={() => { onClaudeEffortChange(opt.id); setClaudeEffortOpen(false); }}
                    >
                      <span>{opt.label}</span>
                      {opt.id === claudeEffort && <Check size={13} style={{ marginLeft: 'auto', color: 'var(--accent)' }} />}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        <div className="settings-row">
          <div className="settings-row-info">
            <div className="settings-row-name">Commit message provider</div>
            <div className="settings-row-desc">Which AI backend generates commit messages</div>
          </div>
          <div className={`provider-select${lockCommitProvider ? ' disabled' : ''}`} ref={commitProviderRef}>
            <button
              className="provider-select-btn"
              onClick={() => !lockCommitProvider && setCommitProviderOpen(!commitProviderOpen)}
              disabled={lockCommitProvider}
            >
              <span
                className="provider-icon"
                style={{
                  maskImage: `url('${PROVIDER_OPTIONS.find(p => p.id === commitMessageProvider)!.svg}')`,
                  WebkitMaskImage: `url('${PROVIDER_OPTIONS.find(p => p.id === commitMessageProvider)!.svg}')`,
                  backgroundColor: PROVIDER_OPTIONS.find(p => p.id === commitMessageProvider)!.color,
                }}
              />
              <span>{PROVIDER_OPTIONS.find(p => p.id === commitMessageProvider)!.label}</span>
              <ChevronDown size={11} style={{ opacity: 0.5 }} />
            </button>
            {commitProviderOpen && !lockCommitProvider && (
              <div className="provider-dropdown">
                {PROVIDER_OPTIONS.map(opt => (
                  <button
                    key={opt.id}
                    className={`provider-dropdown-item ${opt.id === commitMessageProvider ? 'active' : ''}`}
                    onClick={() => { handleCommitProviderChange(opt.id); setCommitProviderOpen(false); }}
                  >
                    <span
                      className="provider-icon"
                      style={{
                        maskImage: `url('${opt.svg}')`,
                        WebkitMaskImage: `url('${opt.svg}')`,
                        backgroundColor: opt.color,
                      }}
                    />
                    <span>{opt.label}</span>
                    {opt.id === commitMessageProvider && <Check size={13} style={{ marginLeft: 'auto', color: 'var(--accent)' }} />}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <div className="settings-row-name">Same as chat provider</div>
            <div className="settings-row-desc">Keep the commit message provider in sync with the chat provider</div>
          </div>
          <button
            className={`settings-toggle ${lockCommitProvider ? 'on' : 'off'}`}
            onClick={() => handleLockCommitProviderChange(!lockCommitProvider)}
            role="switch"
            aria-checked={lockCommitProvider}
          >
            <span className="settings-toggle-thumb" />
          </button>
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <div className="settings-row-name">AI conversation titles</div>
            <div className="settings-row-desc">Use a lightweight AI call to generate better conversation titles (uses the cheapest model)</div>
          </div>
          <button
            className={`settings-toggle ${aiTitleGeneration ? 'on' : 'off'}`}
            onClick={() => handleAiTitleGenerationChange(!aiTitleGeneration)}
          >
            <span className="settings-toggle-thumb" />
          </button>
        </div>
      </section>
    </>
  );

  const handleMcpConfigChange = (value: string) => {
    setMcpConfigPath(value);
    window.sai.settingsSet('mcpConfigPath', value || '');
    onSettingChange?.('mcpConfigPath', value || '');
  };

  const handleDefaultProjectDirChange = (v: string) => {
    setDefaultProjectDir(v);
    window.sai.settingsSet('defaultProjectDir', v);
  };

  const renderClaudePage = () => (
    <section className="settings-section">
      <div className="settings-section-label">General</div>
      <div className="settings-row">
        <div className="settings-row-info">
          <div className="settings-row-name">Default project directory</div>
          <div className="settings-row-desc">New projects are created here. Also used as the starting folder when browsing.</div>
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input
            type="text"
            className="settings-input"
            placeholder="~/projects"
            value={defaultProjectDir}
            onChange={e => handleDefaultProjectDirChange(e.target.value)}
            style={{ width: 180, fontSize: 12, padding: '4px 8px', background: 'var(--surface-1)', border: '1px solid var(--border-hairline)', borderRadius: 6, color: 'var(--text)' }}
          />
          <button
            onClick={async () => {
              const folder = await window.sai.selectFolder(defaultProjectDir || undefined);
              if (folder) handleDefaultProjectDirChange(folder);
            }}
            style={{ fontSize: 11, padding: '4px 8px', background: 'var(--surface-1)', border: '1px solid var(--border-hairline)', borderRadius: 5, color: 'var(--text-secondary)', cursor: 'pointer', whiteSpace: 'nowrap' }}
          >
            Browse
          </button>
        </div>
      </div>
      <div className="settings-row settings-row-spaced">
        <div className="settings-row-info">
          <div className="settings-row-name">Subagent progress summaries</div>
          <div className="settings-row-desc">Generate periodic AI summaries while subagents run. Disable to avoid this extra model usage. SDK backend only.</div>
        </div>
        <button
          className={`settings-toggle${claudeAgentProgressSummaries ? ' on' : ''}`}
          onClick={() => handleClaudeAgentProgressSummariesChange(!claudeAgentProgressSummaries)}
          role="switch"
          aria-checked={claudeAgentProgressSummaries}
          disabled={claudeBackend !== 'sdk'}
          style={claudeBackend !== 'sdk' ? { opacity: 0.4, pointerEvents: 'none' } : undefined}
        >
          <span className="settings-toggle-thumb" />
        </button>
      </div>
      <div className="settings-row">
        <div className="settings-row-info">
          <div className="settings-row-name">MCP config path</div>
          <div className="settings-row-desc">Path to an MCP server config JSON file (passed as --mcp-config to Claude CLI). Restart the session after changing.</div>
        </div>
        <input
          type="text"
          className="settings-input"
          placeholder="~/.claude/mcp.json"
          value={mcpConfigPath}
          onChange={e => handleMcpConfigChange(e.target.value)}
          style={{ width: 220, fontSize: 12, padding: '4px 8px', background: 'var(--surface-1)', border: '1px solid var(--border-hairline)', borderRadius: 6, color: 'var(--text)' }}
        />
      </div>

      <div className="settings-divider" />

      <div className="settings-section-label">Claude</div>
      <div className="settings-row settings-row-spaced">
        <div className="settings-row-info">
          <div className="settings-row-name">Low token mode</div>
          <div className="settings-row-desc">Use Sonnet with medium effort, compact context sooner, and disable extra Claude output. Turning it off restores your saved Claude defaults.</div>
        </div>
        <button className={`settings-toggle${lowTokenMode ? ' on' : ''}`} onClick={() => { void handleLowTokenModeChange(!lowTokenMode); }} role="switch" aria-checked={lowTokenMode}><span className="settings-toggle-thumb" /></button>
      </div>
      <div className="settings-row">
        <div className="settings-row-info">
          <div className="settings-row-name">Backend</div>
          <div className="settings-row-desc">How SAI talks to Claude: the <b>CLI</b> (spawns the <code>claude</code> binary) or the <b>SDK</b> (@anthropic-ai/claude-agent-sdk). The SDK adds live typing, reasoning display, pause insights, and accurate context accounting. Requires app restart to take effect.</div>
        </div>
        <select
          className="settings-select"
          value={claudeBackend}
          onChange={e => handleClaudeBackendChange(e.target.value as 'cli' | 'sdk')}
        >
          <option value="cli">CLI (legacy)</option>
          <option value="sdk">SDK (default)</option>
        </select>
      </div>
      <div className="settings-row settings-row-spaced">
        <div className="settings-row-info">
          <div className="settings-row-name">Show reasoning</div>
          <div className="settings-row-desc">Stream the model's summarized reasoning while it thinks and keep it as a collapsible on each reply. SDK backend only. Reasoning tokens bill as output tokens (or count toward plan limits).</div>
        </div>
        <button
          className={`settings-toggle${claudeShowReasoning ? ' on' : ''}`}
          onClick={() => handleClaudeShowReasoningChange(!claudeShowReasoning)}
          role="switch"
          aria-checked={claudeShowReasoning}
          disabled={claudeBackend !== 'sdk'}
          style={claudeBackend !== 'sdk' ? { opacity: 0.4, pointerEvents: 'none' } : undefined}
        >
          <span className="settings-toggle-thumb" />
        </button>
      </div>
      <div className="settings-row">
        <div className="settings-row-info">
          <div className="settings-row-name">Session budget cap</div>
          <div className="settings-row-desc">Hard per-session spend limit — the turn stops with a budget error when exceeded. SDK backend only. Applies to new sessions.</div>
        </div>
        <select
          className="settings-select"
          value={claudeMaxBudgetUsd}
          onChange={e => handleClaudeMaxBudgetChange(Number(e.target.value))}
          disabled={claudeBackend !== 'sdk'}
        >
          <option value={0}>Off</option>
          <option value={1}>$1</option>
          <option value={2}>$2</option>
          <option value={5}>$5</option>
          <option value={10}>$10</option>
          <option value={25}>$25</option>
        </select>
      </div>
      <div className="settings-row settings-row-spaced">
        <div className="settings-row-info">
          <div className="settings-row-name">1M context window</div>
          <div className="settings-row-desc">Opt into the 1M-token context beta for long sessions. SDK backend only; requires account access to 1M context.</div>
        </div>
        <button
          className={`settings-toggle${claude1MContext ? ' on' : ''}`}
          onClick={() => handleClaude1MContextChange(!claude1MContext)}
          role="switch"
          aria-checked={claude1MContext}
          disabled={claudeBackend !== 'sdk'}
          style={claudeBackend !== 'sdk' ? { opacity: 0.4, pointerEvents: 'none' } : undefined}
        >
          <span className="settings-toggle-thumb" />
        </button>
      </div>
      <div className="settings-row">
        <div className="settings-row-info">
          <div className="settings-row-name">Auto-compact context</div>
          <div className="settings-row-desc">Automatically compact when context reaches this threshold to reduce token costs</div>
        </div>
        <select
          className="settings-select"
          value={autoCompactThreshold}
          onChange={e => handleAutoCompactChange(Number(e.target.value))}
        >
          {AUTO_COMPACT_OPTIONS.map(opt => (
            <option key={opt.value} value={opt.value}>{opt.label}</option>
          ))}
        </select>
      </div>
      <div className="settings-row">
        <div className="settings-row-info">
          <div className="settings-row-name">Subprocess memory cap</div>
          <div className="settings-row-desc">Cap heap for the Claude CLI and node-based grandchildren it spawns (vitest, tsc, vite, etc.) via NODE_OPTIONS=--max-old-space-size. Non-node tools unaffected.</div>
        </div>
        <select
          className="settings-select"
          value={subprocessMemoryCapMB}
          onChange={e => handleSubprocessMemoryCapChange(Number(e.target.value))}
        >
          {SUBPROCESS_MEM_CAP_OPTIONS.map(opt => (
            <option key={opt.value} value={opt.value}>{opt.label}</option>
          ))}
        </select>
      </div>
    </section>
  );

  const renderCodexPage = () => {
    const selectedCodexModel = codexAvailableModels.find(model => model.id === codexDefaultModel);
    const supportedCodexEfforts = effortsForCodexModel(selectedCodexModel);
    return (
    <section className="settings-section">
      <div className="settings-section-label">Codex</div>
      <div className="settings-row settings-row-spaced">
        <div className="settings-row-info">
          <div className="settings-row-name">Low token mode</div>
          <div className="settings-row-desc">Keep your selected model and use its lowest supported reasoning effort. Turning it off restores your previous Codex defaults.</div>
        </div>
        <button className={`settings-toggle${codexLowTokenMode ? ' on' : ''}`} onClick={() => { void handleCodexLowTokenModeChange(!codexLowTokenMode); }} role="switch" aria-checked={codexLowTokenMode}><span className="settings-toggle-thumb" /></button>
      </div>
      <div className="settings-row">
        <div className="settings-row-info">
          <div className="settings-row-name">Backend</div>
          <div className="settings-row-desc">
            {codexBackendMode === 'app-server'
              ? codexAppServerStatus.available
                ? 'App Server is a preview transport. Active turns keep their current backend.'
                : `${codexAppServerStatus.reason || 'App Server preview is unavailable; new work uses the SDK backend.'} You can retry it for new work.`
              : 'SDK is the stable default backend.'}
          </div>
        </div>
        <select aria-label="Codex backend" className="settings-select" value={codexBackendMode} onChange={e => handleCodexBackendModeChange(e.target.value as 'sdk' | 'app-server')}>
          <option value="sdk">SDK (default)</option>
          <option value="app-server">App Server (preview)</option>
        </select>
        {codexBackendMode === 'app-server' && !codexAppServerStatus.available && (
          <button className="settings-button" onClick={retryCodexAppServer}>Retry App Server</button>
        )}
      </div>
      {codexAvailableModels.length > 0 && (
        <div className="settings-row">
          <div className="settings-row-info">
            <div className="settings-row-name">Default model</div>
            <div className="settings-row-desc">Pre-selected model when starting a new Codex session</div>
          </div>
          <select
            className="settings-select"
            value={codexDefaultModel}
            onChange={e => handleCodexDefaultModelChange(e.target.value)}
          >
            {codexAvailableModels.map(m => (
              <option key={m.id} value={m.id}>{m.name || m.id}</option>
            ))}
          </select>
        </div>
      )}
      {codexAvailableModels.length === 0 && (
        <div className="settings-row">
          <div className="settings-row-info"><div className="settings-row-name">Default model</div><div className="settings-row-desc">No models were returned by Codex</div></div>
          <button className="settings-btn" onClick={() => {
            refreshCodexCatalog(true);
          }}>Retry models</button>
        </div>
      )}
      <div className="settings-row">
        <div className="settings-row-info">
          <div className="settings-row-name">Default permission mode</div>
          <div className="settings-row-desc">How Codex handles file system and shell access</div>
        </div>
        <select
          className="settings-select"
          value={codexDefaultPermission}
          onChange={e => handleCodexDefaultPermissionChange(e.target.value as any)}
        >
          <option value="auto">Auto (sandboxed)</option>
          <option value="read-only">Read-only</option>
          <option value="full-access">Full access</option>
        </select>
      </div>
      {supportedCodexEfforts.length > 0 && <div className="settings-row">
        <div className="settings-row-info">
          <div className="settings-row-name">Default reasoning effort</div>
          <div className="settings-row-desc">How much reasoning Codex applies to new turns</div>
        </div>
        <select aria-label="Codex effort" className="settings-select" value={normalizeCodexEffort(codexDefaultEffort, selectedCodexModel)} onChange={e => handleCodexDefaultEffortChange(e.target.value as CodexEffort)}>
          {supportedCodexEfforts.map(effort => (
            <option key={effort} value={effort}>{({ minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'X-High', max: 'Max', ultra: 'Ultra' } as const)[effort]}</option>
          ))}
        </select>
      </div>}
    </section>
    );
  };

  const renderGeminiPage = () => (
    <section className="settings-section">
      <div className="settings-section-label">Antigravity</div>
      <div className="settings-row settings-row-spaced">
        <div className="settings-row-info">
          <div className="settings-row-name">Low token mode</div>
          <div className="settings-row-desc">Use Antigravity's first available model and Fast mode. Turning it off restores your previous Antigravity defaults.</div>
        </div>
        <button className={`settings-toggle${geminiLowTokenMode ? ' on' : ''}`} onClick={() => { void handleGeminiLowTokenModeChange(!geminiLowTokenMode); }} role="switch" aria-checked={geminiLowTokenMode}><span className="settings-toggle-thumb" /></button>
      </div>
      {geminiAvailableModels.length > 0 && (
        <div className="settings-row">
          <div className="settings-row-info">
            <div className="settings-row-name">Default model</div>
            <div className="settings-row-desc">Pre-selected model when starting a new Antigravity session</div>
          </div>
          <select
            className="settings-select"
            value={geminiDefaultModel}
            onChange={e => handleGeminiDefaultModelChange(e.target.value)}
          >
            {geminiAvailableModels.map(m => (
              <option key={m.id} value={m.id}>{m.name || m.id}</option>
            ))}
          </select>
        </div>
      )}
      <div className="settings-row">
        <div className="settings-row-info">
          <div className="settings-row-name">Default approval mode</div>
          <div className="settings-row-desc">How Antigravity handles file edits and tool calls</div>
        </div>
        <select
          className="settings-select"
          value={geminiDefaultApprovalMode}
          onChange={e => handleGeminiDefaultApprovalModeChange(e.target.value as any)}
        >
          <option value="default">Default</option>
          <option value="auto_edit">Auto Edit</option>
          <option value="yolo">Yolo</option>
          <option value="plan">Plan</option>
        </select>
      </div>
      <div className="settings-row">
        <div className="settings-row-info">
          <div className="settings-row-name">Default conversation mode</div>
          <div className="settings-row-desc">Planning uses extended thinking; Fast is quicker</div>
        </div>
        <select
          className="settings-select"
          value={geminiDefaultConversationMode}
          onChange={e => handleGeminiDefaultConversationModeChange(e.target.value as any)}
        >
          <option value="planning">Planning</option>
          <option value="fast">Fast</option>
        </select>
      </div>
    </section>
  );

  const renderKimiPage = () => (
    <section className="settings-section">
      <div className="settings-section-label">Kimi</div>
      <div className="settings-row settings-row-spaced">
        <div className="settings-row-info">
          <div className="settings-row-name">Low token mode</div>
          <div className="settings-row-desc">Kimi CLI currently exposes only Kimi K3, so there is no lower-token preset to apply yet.</div>
        </div>
      </div>
      <div className="settings-row">
        <div className="settings-row-info">
          <div className="settings-row-name">Default model</div>
          <div className="settings-row-desc">Pre-selected model when starting a new Kimi session</div>
        </div>
        <select
          className="settings-select"
          value={kimiDefaultModel}
          onChange={e => handleKimiDefaultModelChange(e.target.value)}
        >
          {[{ id: 'kimi-k3', name: 'Kimi K3' }].map(m => (
            <option key={m.id} value={m.id}>{m.name || m.id}</option>
          ))}
        </select>
      </div>
      <div className="settings-row">
        <div className="settings-row-info">
          <div className="settings-row-name">Default approval mode</div>
          <div className="settings-row-desc">How Kimi handles file edits and tool calls</div>
        </div>
        <select
          className="settings-select"
          value={kimiDefaultApprovalMode}
          onChange={e => handleKimiDefaultApprovalModeChange(e.target.value as any)}
        >
          <option value="default">Default</option>
          <option value="auto_edit">Auto Edit</option>
          <option value="yolo">Yolo</option>
          <option value="plan">Plan</option>
        </select>
      </div>
      <p className="settings-hint">Kimi runs through kimi-cli's ACP mode. Install kimi-cli and run <code>kimi</code> once in a terminal to <code>/login</code> before first use.</p>
    </section>
  );

  const renderStoragePage = () => (
    <div className="settings-section">
      <h3>Data & Storage</h3>
      <label className="settings-label">Chat History Retention</label>
      <p className="settings-hint">How long to keep chat history before automatically deleting. Pinned chats are never deleted.</p>
      <select
        className="settings-select"
        value={historyRetention === null ? 'null' : String(historyRetention)}
        onChange={e => {
          const val = e.target.value === 'null' ? null : Number(e.target.value);
          setHistoryRetention(val);
          window.sai.settingsSet('historyRetention', val);
          onHistoryRetentionChange?.(val);
        }}
      >
        {RETENTION_OPTIONS.map(opt => (
          <option key={String(opt.value)} value={opt.value === null ? 'null' : String(opt.value)}>
            {opt.label}
          </option>
        ))}
      </select>
    </div>
  );

  const renderActivePage = () => {
    switch (activePage) {
      case 'general': return renderGeneralPage();
      case 'editor': return renderEditorPage();
      case 'layout': return renderLayoutPage();
      case 'style': return renderStylePage();
      case 'storage': return renderStoragePage();
      case 'provider': return renderProviderPage();
      case 'claude': return renderClaudePage();
      case 'codex': return renderCodexPage();
      case 'gemini': return renderGeminiPage();
      case 'kimi': return renderKimiPage();
      case 'remote': return <RemoteSettings />;
      case 'browser': return <BrowserSettings />;
      case 'keybindings': return <KeybindingsPage />;
      case 'integrations': return <IntegrationsPage onSettingChange={onSettingChange} />;
    }
  };

  return (
    <div className="settings-overlay sai-overlay-in" onClick={onClose}>
      <div className="settings-modal sai-modal-in" onClick={e => e.stopPropagation()}>
        <div className="settings-header">
          <span className="settings-title">Settings</span>
          <div className="settings-header-right">
            {isAuthed && (
              <button
                className={`sync-dot sync-dot-${syncStatus}`}
                onClick={handleSyncNow}
                title={
                  syncStatus === 'syncing' ? 'Syncing to GitHub…' :
                  syncStatus === 'synced' ? `Synced ${lastSynced ? formatRelative(lastSynced) : ''}` :
                  syncStatus === 'error' ? 'Sync failed — click to retry' :
                  'Click to sync settings'
                }
              />
            )}
            <button className="settings-close" onClick={onClose}><X size={16} /></button>
          </div>
        </div>

        <div className="settings-layout">
          <nav className="settings-sidebar">
            <button
              className={`settings-nav-item${activePage === 'general' ? ' active' : ''}`}
              onClick={() => setActivePage('general')}
            >
              <SettingsIcon size={14} />
              <span>General</span>
            </button>
            <button
              className={`settings-nav-item${activePage === 'editor' ? ' active' : ''}`}
              onClick={() => setActivePage('editor')}
            >
              <Type size={14} />
              <span>Editor</span>
            </button>
            <button
              className={`settings-nav-item${activePage === 'keybindings' ? ' active' : ''}`}
              onClick={() => setActivePage('keybindings')}
            >
              <Keyboard size={14} />
              <span>Keybindings</span>
            </button>
            <button
              className={`settings-nav-item${activePage === 'layout' ? ' active' : ''}`}
              onClick={() => setActivePage('layout')}
            >
              <PanelLeft size={14} />
              <span>Layout</span>
            </button>
            <button
              className={`settings-nav-item${activePage === 'style' ? ' active' : ''}`}
              onClick={() => setActivePage('style')}
            >
              <Palette size={14} />
              <span>Style</span>
            </button>
            <button
              className={`settings-nav-item${activePage === 'storage' ? ' active' : ''}`}
              onClick={() => setActivePage('storage')}
            >
              <HardDrive size={14} />
              <span>Data & Storage</span>
            </button>
            <button
              className={`settings-nav-item${activePage === 'provider' ? ' active' : ''}`}
              onClick={() => setActivePage('provider')}
            >
              <Monitor size={14} />
              <span>Provider</span>
            </button>
            {PROVIDER_OPTIONS.map(p => (
              <button
                key={p.id}
                className={`settings-nav-sub${activePage === p.id ? ' active' : ''}`}
                onClick={() => setActivePage(p.id)}
                style={activePage === p.id ? { borderLeftColor: p.color } as React.CSSProperties : undefined}
              >
                <span
                  className="provider-icon"
                  style={{
                    maskImage: `url('${p.svg}')`,
                    WebkitMaskImage: `url('${p.svg}')`,
                    backgroundColor: activePage === p.id ? p.color : 'var(--text-muted)',
                    width: 14,
                    height: 14,
                  }}
                />
                <span>{p.label}</span>
              </button>
            ))}
            <button
              className={`settings-nav-item${activePage === 'remote' ? ' active' : ''}`}
              onClick={() => setActivePage('remote')}
            >
              <Smartphone size={14} />
              <span>Mobile Remote</span>
            </button>
            <button
              className={`settings-nav-item${activePage === 'browser' ? ' active' : ''}`}
              onClick={() => setActivePage('browser')}
            >
              <Globe size={14} />
              <span>Browser</span>
            </button>
            <button
              className={`settings-nav-item${activePage === 'integrations' ? ' active' : ''}`}
              onClick={() => setActivePage('integrations')}
            >
              <Link size={14} />
              <span>Integrations</span>
            </button>
          </nav>

          <div className="settings-content">
            {renderActivePage()}
          </div>
        </div>

        <SharedStyle css={`
          .settings-overlay {
            position: fixed;
            inset: 0;
            background: rgba(0,0,0,0.55);
            display: flex;
            align-items: center;
            justify-content: center;
            z-index: 3000;
            backdrop-filter: blur(4px);
          }
          .settings-modal {
            background: var(--surface-3);
            border: 1px solid var(--border-subtle);
            border-radius: 10px;
            width: 720px;
            box-shadow: 0 24px 64px rgba(0,0,0,0.5);
            overflow: hidden;
          }
          .settings-header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding: 16px 20px;
            border-bottom: 1px solid var(--border-hairline);
          }
          .settings-header-right {
            display: flex;
            align-items: center;
            gap: 8px;
          }
          .settings-title { font-size: 14px; font-weight: 600; color: var(--text); }
          .settings-close {
            background: none;
            border: none;
            color: var(--text-muted);
            cursor: pointer;
            padding: 4px;
            border-radius: 4px;
            display: flex;
          }
          .settings-close:hover { color: var(--text); background: var(--surface-4); }
          .sync-dot {
            width: 7px;
            height: 7px;
            border-radius: 50%;
            border: none;
            padding: 0;
            cursor: pointer;
            background: var(--text-muted);
            opacity: 0.3;
            transition: opacity 0.3s, background 0.3s, box-shadow 0.3s;
            flex-shrink: 0;
          }
          .sync-dot:hover { opacity: 0.8; }
          .sync-dot-syncing {
            background: var(--accent);
            opacity: 1;
            animation: sync-pulse 1s ease-in-out infinite;
          }
          .sync-dot-synced {
            background: var(--green);
            opacity: 1;
            animation: sync-fade 2s ease-out forwards;
          }
          .sync-dot-error {
            background: #f87171;
            opacity: 1;
          }
          @keyframes sync-pulse {
            0%, 100% { opacity: 0.4; }
            50% { opacity: 1; }
          }
          @keyframes sync-fade {
            0% { opacity: 1; }
            60% { opacity: 1; }
            100% { opacity: 0.3; }
          }
          .settings-layout {
            display: flex;
            min-height: 400px;
            max-height: calc(100vh - 120px);
          }
          .settings-sidebar {
            width: 185px;
            min-width: 185px;
            background: var(--surface-1);
            border-right: 1px solid var(--border-subtle);
            padding: 12px 0;
            display: flex;
            flex-direction: column;
          }
          .settings-nav-item {
            display: flex;
            align-items: center;
            gap: 8px;
            padding: 9px 16px;
            font-size: 12px;
            color: var(--text-muted);
            background: none;
            border: none;
            border-left: 2px solid transparent;
            cursor: pointer;
            text-align: left;
            width: 100%;
          }
          .settings-nav-item:hover { color: var(--text); background: var(--surface-4); }
          .settings-nav-item.active {
            color: var(--accent);
            background: var(--accent-dim);
            border-left-color: var(--accent);
          }
          .settings-nav-sub {
            display: flex;
            align-items: center;
            gap: 8px;
            padding: 7px 16px 7px 36px;
            font-size: 11px;
            color: var(--text-muted);
            background: none;
            border: none;
            border-left: 2px solid transparent;
            cursor: pointer;
            text-align: left;
            width: 100%;
          }
          .settings-nav-sub:hover { color: var(--text); background: var(--surface-4); }
          .settings-nav-sub.active {
            color: var(--accent);
            background: var(--accent-dim);
          }
          .settings-content {
            flex: 1;
            overflow-y: auto;
            padding: 20px;
          }
          .settings-section-label {
            font-size: 10px;
            font-weight: 600;
            text-transform: uppercase;
            letter-spacing: 0.6px;
            color: var(--text-muted);
            margin-bottom: 14px;
          }
          .settings-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
          }
          .settings-row-spaced { margin-top: 12px; }
          .settings-row-name { font-size: 13px; font-weight: 500; color: var(--text); }
          .settings-row-desc { font-size: 11px; color: var(--text-muted); margin-top: 2px; }
          .settings-divider { height: 1px; background: var(--border-hairline); margin: 16px 0; }
          .settings-toggle {
            width: 36px;
            height: 20px;
            border-radius: 10px;
            border: 1px solid var(--border-hairline);
            background: var(--surface-1);
            cursor: pointer;
            position: relative;
            flex-shrink: 0;
            transition: background 0.15s, border-color 0.15s;
          }
          .settings-toggle.on { background: var(--accent); border-color: var(--accent); }
          .settings-toggle-thumb {
            position: absolute;
            top: 2px;
            left: 2px;
            width: 14px;
            height: 14px;
            border-radius: 50%;
            background: var(--text-muted);
            transition: transform 0.15s, background 0.15s;
          }
          .settings-toggle.on .settings-toggle-thumb { transform: translateX(16px); background: #000; }
          .settings-select {
            background: var(--surface-1);
            border: 1px solid var(--border-hairline);
            border-radius: 5px;
            color: var(--text);
            font-size: 12px;
            padding: 5px 8px;
            cursor: pointer;
            outline: none;
            width: 140px;
          }
          .settings-select:focus { border-color: var(--accent); }
          .provider-select {
            position: relative;
          }
          .provider-select-btn {
            display: flex;
            align-items: center;
            gap: 8px;
            background: var(--surface-1);
            border: 1px solid var(--border-hairline);
            border-radius: 5px;
            color: var(--text);
            font-size: 12px;
            padding: 5px 10px;
            cursor: pointer;
            min-width: 140px;
          }
          .provider-select-btn:hover { border-color: var(--accent); }
          .provider-select.disabled { opacity: 0.5; cursor: not-allowed; }
          .provider-select.disabled .provider-select-btn { cursor: not-allowed; pointer-events: none; }
          .provider-icon {
            display: inline-block;
            width: 14px;
            height: 14px;
            mask-size: contain;
            -webkit-mask-size: contain;
            mask-repeat: no-repeat;
            -webkit-mask-repeat: no-repeat;
            flex-shrink: 0;
          }
          .provider-dropdown {
            position: absolute;
            top: calc(100% + 4px);
            right: 0;
            background: var(--surface-3);
            border: 1px solid var(--border-subtle);
            border-radius: 6px;
            box-shadow: 0 8px 24px rgba(0,0,0,0.4);
            overflow: hidden;
            z-index: 10;
            min-width: 160px;
          }
          .provider-dropdown-item {
            display: flex;
            align-items: center;
            gap: 8px;
            width: 100%;
            padding: 8px 12px;
            background: none;
            border: none;
            color: var(--text);
            font-size: 12px;
            cursor: pointer;
            text-align: left;
          }
          .provider-dropdown-item:hover { background: var(--surface-4); }
          .provider-dropdown-item.active { background: var(--accent-dim); }
          .settings-sync-note {
            font-size: 11px;
            color: var(--text-muted);
            line-height: 1.5;
          }
          .settings-sync-note code {
            font-family: 'Geist Mono', 'JetBrains Mono', monospace;
            background: var(--surface-1);
            padding: 1px 4px;
            border-radius: 3px;
            color: var(--accent);
          }
          .theme-grid {
            display: flex;
            gap: 12px;
          }
          .theme-card {
            background: none;
            border: none;
            cursor: pointer;
            display: flex;
            flex-direction: column;
            align-items: center;
            gap: 8px;
            position: relative;
            padding: 0;
          }
          .theme-preview {
            width: 120px;
            height: 80px;
            border-radius: 6px;
            border: 2px solid;
            display: flex;
            flex-direction: column;
            overflow: hidden;
            transition: border-color 0.15s;
          }
          .theme-preview-accent {
            height: 3px;
            flex-shrink: 0;
            width: 100%;
          }
          .theme-card:hover .theme-preview {
            border-color: var(--accent) !important;
          }
          .theme-preview-sidebar {
            width: 24px;
            min-width: 24px;
            height: 100%;
          }
          .theme-preview-content {
            flex: 1;
            padding: 8px 6px;
            display: flex;
            flex-direction: column;
            gap: 5px;
          }
          .theme-preview-bar {
            height: 8px;
            border-radius: 2px;
            width: 100%;
          }
          .theme-preview-line {
            height: 4px;
            border-radius: 1px;
          }
          .theme-card-label {
            font-size: 11px;
            color: var(--text-muted);
            transition: color 0.15s;
          }
          .theme-card.active .theme-card-label {
            color: var(--text);
          }
          .theme-check {
            position: absolute;
            top: 4px;
            right: 4px;
            color: var(--accent);
          }
          .accent-row {
            display: flex;
            gap: 10px;
          }
          .accent-swatch {
            width: 30px;
            height: 30px;
            border-radius: 50%;
            border: 2px solid transparent;
            box-shadow: 0 0 0 1px var(--border);
            cursor: pointer;
            padding: 0;
            display: flex;
            align-items: center;
            justify-content: center;
            color: #0c0f11;
            transition: transform 0.12s, box-shadow 0.15s;
          }
          .accent-swatch:hover {
            transform: scale(1.08);
          }
          .accent-swatch.active {
            border-color: var(--bg-primary);
            box-shadow: 0 0 0 2px var(--accent);
          }
          .highlight-preview {
            margin-top: 12px;
            border-radius: 6px;
            overflow: hidden;
            font-size: 12px;
            line-height: 1.5;
          }
          .highlight-preview pre {
            margin: 0 !important;
            border-radius: 6px !important;
            padding: 12px 14px !important;
          }
          .highlight-preview code {
            font-family: 'Geist Mono', 'JetBrains Mono', 'Fira Code', monospace !important;
            font-size: 12px !important;
          }
        `} />
      </div>
    </div>
  );
}
