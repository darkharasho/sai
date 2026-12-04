import { useState, useRef, KeyboardEvent, useEffect, useMemo } from 'react';
import { isPhone } from '../../lib/platform';
import { resizeImageToJpegDataUrl } from '../../lib/imageResize';
import type { PendingApproval, PendingSudoPrompt, TerminalTab, ChatMessage as ChatMessageType, QueuedMessage, MetaWorkspaceRuntime, EffortLevel, CodexEffort, CodexModelOption, ModelChoice, AIProvider } from '../../types';
import TodoProgress, { type Todo } from './TodoProgress';
import MessageQueue, { QueueStrip } from './MessageQueue';
import { providerIconUrl } from '../../lib/providerIcons';
import LoadGuardPill from './LoadGuardPill';
import type { LoadGuardPublicState } from '../../../electron/services/loadGuard';
import { basename } from '../../utils/pathUtils';
import { isIntactPng } from '../../lib/pngIntegrity';
import { fileBadge, shortDir } from './userAttachments';
import ApprovalPanel from './ApprovalPanel';
import { SudoPromptCard } from './SudoPromptCard';
import {
  SquarePlus, Slash, SquareSlash, AtSign, FileText, GitBranch, Terminal as TerminalIcon, Settings,
  MessageSquare, Zap, Send, Square, ShieldCheck, ShieldOff,
  Paperclip, Image, ChevronDown, Minus, ChevronUp, ChevronsUp, Clock, Check, EyeOff,
  PictureInPicture2, Settings2,
} from 'lucide-react';
import {
  getTerminalContent, getTerminalLastCommand, getLastCommandName,
  getTerminalById, getTerminalByName, getTerminalByIndex,
  getTerminalLastCommandById, getTerminalLastCommandByIndex,
} from '../../terminalBuffer';
import { getCapabilities } from '../../providers/capabilities';
import { effortsForCodexModel, normalizeCodexEffort } from '../../lib/codexEffort';
import type { SlashCommandInfo } from '../../lib/slashCommands';
import type { ContextUsageView, UsageLimitView } from '../../lib/composerTelemetry';
import { SharedStyle } from '../SharedStyle';

type ModelOption = { id: string; label: string; description: string; recommended?: boolean; oneM?: boolean; extra?: boolean };

export type OverlayMode = 'on' | 'off' | 'persist';

interface ChatInputProps {
  /** Workspace root — file tabs omit the folder hint for root-level files. */
  projectPath?: string;
  onSend: (message: string, images?: string[]) => void;
  /** Focus-overlay mode cycler (icon button in the toolbar); present only
   *  while the overlay setting is enabled. */
  overlayControl?: { mode: OverlayMode; onChange: (m: OverlayMode) => void };
  onBeforeSend?: (composerRect: DOMRect) => void;
  disabled?: boolean;
  slashCommands?: SlashCommandInfo[];
  /** Fired when the user starts a slash token or opens the slash menu, so the
   *  host can re-pull the live command list. Expected to be throttled there. */
  onSlashRefresh?: () => void;
  isStreaming?: boolean;
  /** Backend is idle but waiting on a scheduled wakeup / background work —
   *  keep the stop button in the send slot so the wait can be cancelled. */
  waiting?: boolean;
  /** A Claude AskUserQuestion card is awaiting an answer; a typed message is
   *  routed as the free-text answer rather than a new turn. */
  awaitingQuestion?: boolean;
  messages?: ChatMessageType[];
  /** Overrides the todo ring's derivation from `messages` when not undefined. */
  todos?: Todo[] | null;
  onStop?: () => void;
  /** Sends are being queued even though idle (system load guard paused); placeholder only. */
  sendsQueued?: boolean;
  /** System load guard state; drives the always-visible load pill in the toolbar. */
  loadGuard?: LoadGuardPublicState;
  onQueue?: (text: string, fullText: string, images?: string[], attachments?: { images: number; files: number; terminal: boolean }) => void;
  queueCount?: number;
  permissionMode: 'default' | 'bypass';
  onPermissionChange: (mode: 'default' | 'bypass') => void;
  effortLevel: EffortLevel;
  onEffortChange: (level: EffortLevel | null) => void;
  modelChoice: ModelChoice;
  onModelChange: (model: ModelChoice | null) => void;
  claudeOverrideState?: {
    modelOverridden: boolean;
    effortOverridden: boolean;
    globalModel: ModelChoice;
    globalEffort: EffortLevel;
  };
  availableModels?: ModelOption[];
  contextUsage?: ContextUsageView;
  sessionUsage?: { inputTokens: number; outputTokens: number };
  sessionCost?: number;
  usageLimits?: UsageLimitView[];
  billingMode?: 'subscription' | 'api';
  activeFilePath?: string | null;
  fileContextEnabled?: boolean;
  onFileContextToggle?: () => void;
  aiProvider?: AIProvider;
  pendingApproval?: PendingApproval | null;
  pendingSudoPrompt?: PendingSudoPrompt | null;
  onApprove?: (modifiedCommand?: string) => void;
  onDeny?: () => void;
  onAlwaysAllow?: () => void;
  onAmend?: (execpolicyAmendment: string[]) => void;
  codexModel?: string;
  codexModels?: CodexModelOption[];
  onCodexModelChange?: (model: string) => void;
  onCodexModelsRefresh?: () => void;
  codexPermission?: 'auto' | 'read-only' | 'full-access';
  onCodexPermissionChange?: (perm: 'auto' | 'read-only' | 'full-access') => void;
  codexEffort?: CodexEffort;
  onCodexEffortChange?: (effort: CodexEffort) => void;
  geminiModel?: string;
  geminiModels?: { id: string; name: string }[];
  onGeminiModelChange?: (model: string) => void;
  geminiApprovalMode?: 'default' | 'auto_edit' | 'yolo' | 'plan';
  onGeminiApprovalModeChange?: (mode: 'default' | 'auto_edit' | 'yolo' | 'plan') => void;
  geminiConversationMode?: 'planning' | 'fast';
  onGeminiConversationModeChange?: (mode: 'planning' | 'fast') => void;
  kimiModel?: string;
  kimiModels?: { id: string; name: string }[];
  onKimiModelChange?: (model: string) => void;
  kimiApprovalMode?: 'default' | 'auto_edit' | 'yolo' | 'plan';
  onKimiApprovalModeChange?: (mode: 'default' | 'auto_edit' | 'yolo' | 'plan') => void;
  terminalTabs?: TerminalTab[];
  messageQueue?: QueuedMessage[];
  onQueueRemove?: (id: string) => void;
  onQueuePromote?: (id: string) => void;
  onQueueSendNow?: (id: string) => void;
  initialDraft?: string;
  onDraftChange?: (draft: string) => void;
  initialContextItems?: ContextItem[];
  onContextItemsChange?: (items: ContextItem[]) => void;
  metaRuntime?: MetaWorkspaceRuntime | null;
  mentionInsertRef?: React.MutableRefObject<((linkName: string) => void) | null>;
  /** Filled with a callback that puts text back into the composer (a send that failed after it cleared). */
  draftRestoreRef?: React.MutableRefObject<((text: string) => void) | null>;
}

interface AutocompleteItem {
  label: string;
  value: string;
  description: string;
  icon: React.ReactNode;
}

export interface ContextItem {
  label: string;
  type: 'file' | 'url' | 'image' | 'terminal';
  data?: string; // base64 data for images, path for files, content for terminal
}

function FileTabBadge({ path }: { path: string }) {
  const badge = fileBadge(path);
  return (
    <span className="context-chip-badge" style={{ color: badge.color, background: `color-mix(in srgb, ${badge.color} 16%, transparent)` }}>
      {badge.label}
    </span>
  );
}

function getCommandIcon(name: string): React.ReactNode {
  if (name.includes('commit') || name.includes('git') || name.includes('pr') || name.includes('review') || name.includes('clean_gone')) return <GitBranch size={14} />;
  if (name.includes('terminal') || name.includes('debug') || name.includes('bash')) return <TerminalIcon size={14} />;
  if (name.includes('file') || name.includes('init') || name.includes('claude-md') || name.includes('revise')) return <FileText size={14} />;
  if (name.includes('config') || name.includes('setting') || name.includes('cost')) return <Settings size={14} />;
  return <Slash size={14} />;
}

/** Names are stored bare, so exactly one `/` is added here. The description
 *  is the provider's own; only when it has none do we fall back to the
 *  namespace prefix, which is all the old name-only cache could ever show. */
function toAutocompleteItem(cmd: SlashCommandInfo): AutocompleteItem {
  const description = cmd.description
    || (cmd.argumentHint ? '' : (cmd.name.includes(':') ? cmd.name.split(':')[0] : ''));
  return {
    label: cmd.argumentHint ? `/${cmd.name} ${cmd.argumentHint}` : `/${cmd.name}`,
    value: `/${cmd.name}`,
    description,
    icon: getCommandIcon(cmd.name),
  };
}

const BUILTIN_COMMANDS: AutocompleteItem[] = [
  { label: '/help', value: '/help', description: 'Show available commands', icon: <MessageSquare size={14} /> },
  { label: '/clear', value: '/clear', description: 'Clear conversation', icon: <Zap size={14} /> },
];

const ADD_MENU_ITEMS: AutocompleteItem[] = [
  { label: 'Add Terminal', value: '__TERMINAL__', description: 'Attach terminal output', icon: <TerminalIcon size={14} /> },
  { label: 'Add Last Command', value: '__TERMINAL_LAST__', description: 'Attach output from last terminal command', icon: <Clock size={14} /> },
  { label: 'Add File', value: '__FILE__', description: 'Attach a file', icon: <FileText size={14} /> },
  { label: 'Add Image', value: '__IMAGE__', description: 'Attach an image', icon: <Image size={14} /> },
  { label: 'Add URL', value: '@url ', description: 'Reference a URL', icon: <AtSign size={14} /> },
];

const EFFORT_CONFIG: Record<EffortLevel, { icon: typeof ChevronDown; label: string; color: string; next: EffortLevel }> = {
  low:    { icon: ChevronDown, label: 'Lo', color: 'var(--text-muted)', next: 'medium' },
  medium: { icon: Minus,       label: 'Med', color: 'var(--text-secondary)', next: 'high' },
  high:   { icon: ChevronUp,   label: 'Hi', color: 'var(--accent)', next: 'xhigh' },
  xhigh:  { icon: ChevronsUp,  label: 'XHi', color: 'var(--accent)', next: 'max' },
  max:    { icon: ChevronsUp,  label: 'Max', color: 'var(--orange)', next: 'low' },
};

// Offline fallback, used only when claude:models can't detect the account's
// allowed set (e.g. not logged in). The live list comes from `availableModels`.
const MODEL_OPTIONS: { id: ModelChoice; label: string; description: string; color: string; recommended?: boolean }[] = [
  { id: 'default',    label: 'Default',    description: 'Your account\u2019s recommended model',                                 color: 'var(--text-secondary)', recommended: true },
  { id: 'sonnet',     label: 'Sonnet',     description: 'Claude Sonnet 4.6 \u00b7 Efficient for routine tasks',                  color: 'var(--accent)' },
  { id: 'opus',       label: 'Opus',       description: 'Claude Opus 4.8 \u00b7 Most capable for complex work',                  color: 'var(--orange)' },
  { id: 'haiku',      label: 'Haiku',      description: 'Claude Haiku 4.5 \u00b7 Fastest for quick answers',                     color: 'var(--green)' },
  { id: 'best',       label: 'Best',       description: 'Most capable available (currently Opus 4.8)',                           color: 'var(--orange)' },
  { id: 'opusplan',   label: 'Opus Plan',  description: 'Opus in plan mode, Sonnet for execution',                               color: 'var(--orange)' },
  { id: 'sonnet[1m]', label: 'Sonnet 1M',  description: 'Sonnet with 1M token context for long sessions',                        color: 'var(--accent)' },
  { id: 'opus[1m]',   label: 'Opus 1M',    description: 'Opus with 1M token context for long sessions',                          color: 'var(--orange)' },
];

// Maps a model id to a toolbar accent color (live models from claude:models
// don't carry one).
function modelColor(id: string): string {
  if (id.includes('fable')) return 'var(--purple, var(--orange))';
  if (id.startsWith('opus')) return 'var(--orange)';
  if (id.startsWith('sonnet')) return 'var(--accent)';
  if (id.startsWith('haiku')) return 'var(--green)';
  return 'var(--text-secondary)';
}


function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return `${n}`;
}

function ContextRing({ used, total, compactable, onClick }: { used: number; total: number; compactable: boolean; onClick?: () => void }) {
  const pct = Math.min((used / total) * 100, 100);
  const radius = 9;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (pct / 100) * circumference;
  const color = pct > 80 ? 'var(--red)' : pct > 50 ? 'var(--orange)' : 'var(--accent)';
  const label = compactable
    ? `Context ${Math.round(pct)}% — Click to compact`
    : `Context ${Math.round(pct)}% — ${formatTokens(used)} / ${formatTokens(total)} tokens`;

  return (
    <button
      className="context-ring"
      title={label}
      aria-label={label}
      aria-disabled={compactable ? undefined : 'true'}
      onClick={compactable ? onClick : undefined}
    >
      <svg width="24" height="24" viewBox="0 0 24 24">
        <circle cx="12" cy="12" r={radius} fill="none" stroke="var(--bg-hover)" strokeWidth="2.5" />
        <circle
          cx="12" cy="12" r={radius} fill="none"
          stroke={color} strokeWidth="2.5"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          strokeLinecap="round"
          transform="rotate(-90 12 12)"
          style={{ transition: 'stroke-dashoffset 0.5s ease' }}
        />
      </svg>
      <span className="context-ring-label">{Math.round(pct)}%</span>
    </button>
  );
}

function formatResetTime(resetsAt: number, style: 'relative' | 'absolute' = 'relative'): string {
  const resetDate = new Date(resetsAt * 1000);
  if (style === 'absolute') {
    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const day = days[resetDate.getDay()];
    const h = resetDate.getHours();
    const m = resetDate.getMinutes();
    const ampm = h >= 12 ? 'PM' : 'AM';
    const h12 = h % 12 || 12;
    return `${day} ${h12}:${m.toString().padStart(2, '0')} ${ampm}`;
  }
  const diffMs = resetsAt * 1000 - Date.now();
  const diffH = Math.max(0, Math.floor(diffMs / 3600000));
  const diffM = Math.max(0, Math.floor((diffMs % 3600000) / 60000));
  if (diffH > 0) return `${diffH} hr ${diffM} min`;
  return `${diffM} min`;
}

function UsageBar({ pct, color, label, sublabel, tag }: { pct: number; color: string; label: string; sublabel: string; tag?: string }) {
  const isUnknown = pct < 0;
  return (
    <div className="usage-bar-row">
      <div className="usage-bar-info">
        <span className="usage-bar-label">{label}{tag && <span className="usage-bar-tag" style={{ color }}>{tag}</span>}</span>
        <span className="usage-bar-sublabel">{sublabel}</span>
      </div>
      <div className="usage-bar-track">
        {!isUnknown && (
          <div
            className="usage-bar-fill"
            style={{ width: `${Math.min(pct, 100)}%`, background: color }}
          />
        )}
      </div>
      {!isUnknown && <span className="usage-bar-pct">{Math.round(pct)}% used</span>}
    </div>
  );
}

function getBarColor(pct: number, isOverage: boolean): string {
  if (isOverage) return 'var(--orange)';
  if (pct > 80) return 'var(--red)';
  if (pct > 50) return 'var(--orange)';
  return 'var(--accent)';
}

export default function ChatInput({ projectPath, onSend, overlayControl, onBeforeSend, disabled, slashCommands = [], onSlashRefresh, isStreaming, waiting, awaitingQuestion, messages = [], todos, onStop, onQueue, sendsQueued, loadGuard, queueCount, permissionMode, onPermissionChange, effortLevel, onEffortChange, modelChoice, onModelChange, availableModels, claudeOverrideState, contextUsage, sessionUsage, sessionCost, usageLimits = [], billingMode = 'subscription', activeFilePath, fileContextEnabled = true, onFileContextToggle, aiProvider = 'claude', pendingApproval, pendingSudoPrompt, onApprove, onDeny, onAlwaysAllow, onAmend, codexModel = 'o3', codexModels = [], onCodexModelChange, onCodexModelsRefresh, codexPermission = 'auto', onCodexPermissionChange, codexEffort = 'high', onCodexEffortChange, geminiModel = 'auto-gemini-3', geminiModels = [], onGeminiModelChange, geminiApprovalMode = 'default', onGeminiApprovalModeChange, geminiConversationMode = 'planning', onGeminiConversationModeChange, kimiModel = 'kimi-k3', kimiModels = [], onKimiModelChange, kimiApprovalMode = 'default', onKimiApprovalModeChange, terminalTabs = [], messageQueue = [], onQueueRemove, onQueuePromote, onQueueSendNow, initialDraft = '', onDraftChange, initialContextItems = [], onContextItemsChange, metaRuntime, mentionInsertRef, draftRestoreRef }: ChatInputProps) {
  const selectedCodexModel = codexModels.find(model => model.id === codexModel);
  const supportedCodexEfforts = effortsForCodexModel(selectedCodexModel);
  const effectiveCodexEffort = normalizeCodexEffort(codexEffort, selectedCodexModel);
  // Live model list (account/org-aware) when available, else the static fallback.
  const modelOptions = useMemo<{ id: ModelChoice; label: string; description: string; color: string; recommended?: boolean }[]>(() => {
    if (availableModels && availableModels.length) {
      return availableModels.map(m => ({ id: m.id, label: m.label, description: m.description, recommended: m.recommended, color: modelColor(m.id) }));
    }
    return MODEL_OPTIONS;
  }, [availableModels]);

  const [value, setValue] = useState(initialDraft);
  const [suggestions, setSuggestions] = useState<AutocompleteItem[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [showAddMenu, setShowAddMenu] = useState(false);
  const [contextItems, setContextItems] = useState<ContextItem[]>(initialContextItems);
  const [pasteError, setPasteError] = useState<string | null>(null);
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [tickerDir, setTickerDir] = useState<'up' | 'down' | null>(null);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [slashMenuOpen, setSlashMenuOpen] = useState(false);
  const draftRef = useRef('');
  const sendingRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);

  // Expose imperative mention-insert so IncludedProjectsControl chips can inject text at cursor.
  // We do this via a stable effect so the ref value is always fresh.
  useEffect(() => {
    if (!mentionInsertRef) return;
    mentionInsertRef.current = (linkName: string) => {
      const ta = textareaRef.current;
      if (!ta) return;
      const pos = ta.selectionStart ?? ta.value.length;
      const before = ta.value.slice(0, pos);
      const after = ta.value.slice(pos);
      const insert = `@${linkName} `;
      setValue(before + insert + after);
      // Restore cursor position after the inserted text
      requestAnimationFrame(() => {
        ta.focus();
        ta.setSelectionRange(pos + insert.length, pos + insert.length);
      });
    };
    return () => { mentionInsertRef.current = null; };
  // mentionInsertRef identity is stable; we only want this to run once
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mentionInsertRef]);

  // A failed send hands its text back: restored in front of anything typed since.
  useEffect(() => {
    if (!draftRestoreRef) return;
    draftRestoreRef.current = (text: string) => {
      setValue(prev => (prev.trim() ? `${text}\n${prev}` : text));
    };
    return () => { draftRestoreRef.current = null; };
  }, [draftRestoreRef]);

  const fireBeforeSend = () => {
    if (!onBeforeSend) return;
    const node = wrapperRef.current;
    if (!node) return;
    onBeforeSend(node.getBoundingClientRect());
  };
  const modelMenuRef = useRef<HTMLDivElement>(null);
  const [cursorPos, setCursorPos] = useState(0);
  // Use a ref to hold the latest terminalTabs to avoid re-render loops when the
  // default [] creates a new array identity on every render.
  const terminalTabsRef = useRef(terminalTabs);
  terminalTabsRef.current = terminalTabs;
  // Derive a stable key for the useEffect dependency so it only re-runs when
  // tabs are actually added, removed, or renamed.
  const terminalTabsKey = terminalTabs.map(t => `${t.uid}:${t.name ?? ''}`).join(',');

  // Close menus on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setSuggestions([]);
        setShowAddMenu(false);
        setSlashMenuOpen(false);
      }
      if (modelMenuRef.current && !modelMenuRef.current.contains(e.target as Node)) {
        setModelMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  // Type-to-focus: rather than grabbing focus automatically, only pull focus
  // into the chat input when the user actually starts typing. A plain printable
  // keystroke (no Ctrl/Meta/Alt — so keyboard shortcuts are excluded) made while
  // no other editable element is focused focuses the textarea and lets the
  // character fall through into it.
  useEffect(() => {
    if (isPhone()) return; // no hardware keyboard: don't steal focus (and pop the keyboard)
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (disabled) return;
      // Keybindings all use a modifier, so requiring none excludes shortcuts.
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      // Printable characters produce a single-character key ("a", "1", " ", …);
      // this skips Enter/Tab/Backspace/arrows/etc.
      if (e.key.length !== 1) return;
      const ta = textareaRef.current;
      if (!ta || ta === document.activeElement) return;
      const active = document.activeElement as HTMLElement | null;
      if (active && active !== document.body) {
        const tag = active.tagName;
        const editable = active.isContentEditable
          || tag === 'INPUT'
          || tag === 'TEXTAREA'
          || tag === 'SELECT'
          || !!active.closest('.monaco-editor')
          || !!active.closest('.xterm');
        if (editable) return;
      }
      // Focus and place the caret at the end so the in-flight keystroke (and any
      // restored draft text) stay in order.
      ta.focus();
      const len = ta.value.length;
      try { ta.setSelectionRange(len, len); } catch { /* ignore */ }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [disabled]);

  // Persist draft text and attached context to the parent so they survive
  // workspace switches and session-key remounts.
  useEffect(() => {
    onDraftChange?.(value);
  }, [value, onDraftChange]);
  useEffect(() => {
    onContextItemsChange?.(contextItems);
  }, [contextItems, onContextItemsChange]);

  // Ask the host for a fresh command list the moment a slash token starts —
  // a command added while the app was running is otherwise invisible until
  // the next turn.
  const slashTriggerActive = slashMenuOpen || /(^|\s)\/[^\s]*$/.test(value);
  useEffect(() => {
    if (slashTriggerActive) onSlashRefresh?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slashTriggerActive]);

  // Autocomplete
  useEffect(() => {
    if (showAddMenu) { setSuggestions([]); return; }

    const dynamicCommands: AutocompleteItem[] = slashCommands.map(toAutocompleteItem);
    const all = [...BUILTIN_COMMANDS, ...dynamicCommands];
    const seen = new Set<string>();
    const unique = all.filter(c => { if (seen.has(c.label)) return false; seen.add(c.label); return true; });

    // Slash menu button was clicked — show all commands
    if (slashMenuOpen) {
      setSuggestions(unique);
      setSelectedIndex(0);
      return;
    }

    const cursorPos = textareaRef.current?.selectionStart ?? value.length;
    const textBeforeCursor = value.slice(0, cursorPos);
    const lastSpace = textBeforeCursor.lastIndexOf(' ');
    const lastNewline = textBeforeCursor.lastIndexOf('\n');
    const wordStart = Math.max(lastSpace, lastNewline) + 1;
    const currentWord = textBeforeCursor.slice(wordStart).toLowerCase();

    if (currentWord.startsWith('@')) {
      const query = currentWord.slice(1);
      const atItems: AutocompleteItem[] = [];

      // Meta workspace project mentions — appear at top of @ suggestions
      if (metaRuntime) {
        for (const p of metaRuntime.projects) {
          if (p.status === 'unavailable') continue;
          if (p.linkName.toLowerCase().startsWith(query) || query === '') {
            atItems.push({
              label: `@${p.linkName}`,
              value: `__META_PROJECT_${p.linkName}__`,
              description: p.path,
              icon: <AtSign size={14} />,
            });
          }
        }
      }

      if ('terminal'.startsWith(query)) {
        atItems.push({ label: '@terminal', value: '__TERMINAL__', description: 'Attach terminal output', icon: <TerminalIcon size={14} /> });
      }
      if ('terminal:last'.startsWith(query)) {
        atItems.push({ label: '@terminal:last', value: '__TERMINAL_LAST__', description: 'Attach output from last terminal command', icon: <Clock size={14} /> });
      }
      // Add dynamic @terminal:<command> based on last command in buffer
      const cmdName = getLastCommandName();
      if (cmdName) {
        const procLabel = `terminal:${cmdName}`;
        if (procLabel.startsWith(query)) {
          atItems.push({ label: `@${procLabel}`, value: '__TERMINAL_LAST__', description: `Attach output from ${cmdName}`, icon: <TerminalIcon size={14} /> });
        }
      }
      // Add tab-specific suggestions when user types @terminal:
      const tabs = terminalTabsRef.current;
      if (tabs.length > 0 && query.startsWith('terminal:')) {
        const tabQuery = query.slice('terminal:'.length); // e.g. '' or '1' or 'server' or '1:last'
        void tabQuery; // used implicitly via byOrderLabel.startsWith(query)
        for (const tab of tabs) {
          const orderStr = String(tab.order);
          // @terminal:{order} (full buffer)
          const byOrderLabel = `terminal:${orderStr}`;
          if (byOrderLabel.startsWith(query)) {
            atItems.push({
              label: `@terminal:${orderStr}`,
              value: `__TERMINAL_TAB_${orderStr}__`,
              description: tab.name ? `Tab ${orderStr} (${tab.name}) — full buffer` : `Tab ${orderStr} — full buffer`,
              icon: <TerminalIcon size={14} />,
            });
          }
          // @terminal:{order}:last
          const byOrderLastLabel = `terminal:${orderStr}:last`;
          if (byOrderLastLabel.startsWith(query)) {
            atItems.push({
              label: `@terminal:${orderStr}:last`,
              value: `__TERMINAL_TAB_${orderStr}__LAST`,
              description: tab.name ? `Tab ${orderStr} (${tab.name}) — last command` : `Tab ${orderStr} — last command`,
              icon: <Clock size={14} />,
            });
          }
          // @terminal:{name} and @terminal:{name}:last (only if tab has a name)
          if (tab.name) {
            const byNameLabel = `terminal:${tab.name}`;
            if (byNameLabel.startsWith(query)) {
              atItems.push({
                label: `@terminal:${tab.name}`,
                value: `__TERMINAL_TAB_NAME_${tab.name}__`,
                description: `Tab "${tab.name}" — full buffer`,
                icon: <TerminalIcon size={14} />,
              });
            }
            const byNameLastLabel = `terminal:${tab.name}:last`;
            if (byNameLastLabel.startsWith(query)) {
              atItems.push({
                label: `@terminal:${tab.name}:last`,
                value: `__TERMINAL_TAB_NAME_${tab.name}__LAST`,
                description: `Tab "${tab.name}" — last command`,
                icon: <Clock size={14} />,
              });
            }
          }
        }
      }
      setSuggestions(atItems);
      setSelectedIndex(0);
    } else if (currentWord.startsWith('/')) {
      const query = currentWord.slice(1); // without the leading /
      setSuggestions(unique.filter(c => {
        const full = c.label.toLowerCase();
        if (full.startsWith(currentWord)) return true;
        // Match against short name after `:` (e.g., /brainstorm matches /superpowers:brainstorming)
        const colonIdx = full.indexOf(':');
        if (colonIdx !== -1 && full.slice(colonIdx + 1).startsWith(query)) return true;
        // Also fuzzy: match anywhere in the label
        if (query.length >= 2 && full.includes(query)) return true;
        return false;
      }));
      setSelectedIndex(0);
    } else {
      setSuggestions([]);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, slashCommands, showAddMenu, slashMenuOpen, terminalTabsKey, metaRuntime]);

  const handleAddTerminal = () => {
    const content = getTerminalContent();
    if (content) {
      setContextItems(prev => {
        // Replace existing terminal context if any
        const filtered = prev.filter(c => c.type !== 'terminal');
        const lines = content.split('\n').length;
        return [...filtered, {
          label: `Terminal (${lines} lines)`,
          type: 'terminal',
          data: content,
        }];
      });
    }
  };

  const handleAddTerminalLast = () => {
    const content = getTerminalLastCommand();
    if (content) {
      setContextItems(prev => {
        const filtered = prev.filter(c => c.type !== 'terminal');
        const lines = content.split('\n').length;
        return [...filtered, {
          label: `Terminal: last cmd (${lines} lines)`,
          type: 'terminal',
          data: content,
        }];
      });
    }
  };

  const applySuggestion = (item: AutocompleteItem) => {
    // Meta workspace project mention: replace typed @<partial> with @<linkName><space>
    if (item.value.startsWith('__META_PROJECT_') && item.value.endsWith('__')) {
      const linkName = item.value.slice('__META_PROJECT_'.length, -'__'.length);
      const cursorPos = textareaRef.current?.selectionStart ?? value.length;
      const textBeforeCursor = value.slice(0, cursorPos);
      const lastSpace = textBeforeCursor.lastIndexOf(' ');
      const lastNewline = textBeforeCursor.lastIndexOf('\n');
      const wordStart = Math.max(lastSpace, lastNewline) + 1;
      const before = value.slice(0, wordStart);
      const after = value.slice(cursorPos);
      setValue(before + `@${linkName} ` + after);
      setSuggestions([]);
      setShowAddMenu(false);
      textareaRef.current?.focus();
      return;
    }
    if (item.value === '__TERMINAL__') {
      // Remove the @terminal text the user typed
      if (!showAddMenu) {
        const cursorPos = textareaRef.current?.selectionStart ?? value.length;
        const textBeforeCursor = value.slice(0, cursorPos);
        const lastSpace = textBeforeCursor.lastIndexOf(' ');
        const lastNewline = textBeforeCursor.lastIndexOf('\n');
        const wordStart = Math.max(lastSpace, lastNewline) + 1;
        const before = value.slice(0, wordStart);
        const after = value.slice(cursorPos);
        setValue((before + after).trim() ? before + after : '');
      }
      handleAddTerminal();
      setSuggestions([]);
      setShowAddMenu(false);
      setSlashMenuOpen(false);
      return;
    }
    if (item.value === '__TERMINAL_LAST__') {
      if (!showAddMenu) {
        const cursorPos = textareaRef.current?.selectionStart ?? value.length;
        const textBeforeCursor = value.slice(0, cursorPos);
        const lastSpace = textBeforeCursor.lastIndexOf(' ');
        const lastNewline = textBeforeCursor.lastIndexOf('\n');
        const wordStart = Math.max(lastSpace, lastNewline) + 1;
        const before = value.slice(0, wordStart);
        const after = value.slice(cursorPos);
        setValue((before + after).trim() ? before + after : '');
      }
      handleAddTerminalLast();
      setSuggestions([]);
      setShowAddMenu(false);
      setSlashMenuOpen(false);
      return;
    }
    // Tab-specific terminal mentions: __TERMINAL_TAB_{order}__ or __TERMINAL_TAB_NAME_{name}__
    // with optional __LAST suffix
    if (item.value.startsWith('__TERMINAL_TAB_')) {
      const isLast = item.value.endsWith('__LAST');
      const inner = isLast ? item.value.slice('__TERMINAL_TAB_'.length, -'__LAST'.length) : item.value.slice('__TERMINAL_TAB_'.length, -'__'.length);
      const isName = inner.startsWith('NAME_');
      let content: string | null = null;
      if (isName) {
        const tabName = inner.slice('NAME_'.length);
        const matchingTab = terminalTabs.find(t => t.name === tabName);
        if (matchingTab) {
          content = isLast
            ? getTerminalLastCommandById(matchingTab.id)
            : getTerminalById(matchingTab.id);
        }
      } else {
        const index = parseInt(inner, 10);
        const orderedIds = terminalTabs.map(t => t.id);
        content = isLast
          ? getTerminalLastCommandByIndex(index, orderedIds)
          : getTerminalByIndex(index, orderedIds);
      }
      // Remove the @terminal:... text the user typed
      const cursorPos = textareaRef.current?.selectionStart ?? value.length;
      const textBeforeCursor = value.slice(0, cursorPos);
      const lastSpace = textBeforeCursor.lastIndexOf(' ');
      const lastNewline = textBeforeCursor.lastIndexOf('\n');
      const wordStart = Math.max(lastSpace, lastNewline) + 1;
      const before = value.slice(0, wordStart);
      const after = value.slice(cursorPos);
      setValue((before + after).trim() ? before + after : '');
      if (content) {
        setContextItems(prev => {
          const filtered = prev.filter(c => c.type !== 'terminal');
          const lines = content!.split('\n').length;
          return [...filtered, {
            label: item.label.replace(/^@/, '') + ` (${lines} lines)`,
            type: 'terminal' as const,
            data: content!,
          }];
        });
      }
      setSuggestions([]);
      setShowAddMenu(false);
      setSlashMenuOpen(false);
      return;
    }
    if (item.value === '__FILE__') { handleAddFile(); setSuggestions([]); setShowAddMenu(false); setSlashMenuOpen(false); return; }
    if (item.value === '__IMAGE__') { handleAddImage(); setSuggestions([]); setShowAddMenu(false); setSlashMenuOpen(false); return; }
    if (!item.value) { setSuggestions([]); setShowAddMenu(false); setSlashMenuOpen(false); return; }

    // If opened via slash menu button (no `/` typed), insert the full command
    if (slashMenuOpen) {
      setValue(item.value + ' ');
      setSuggestions([]);
      setSlashMenuOpen(false);
      textareaRef.current?.focus();
      return;
    }

    const cursorPos = textareaRef.current?.selectionStart ?? value.length;
    const textBeforeCursor = value.slice(0, cursorPos);
    const lastSpace = textBeforeCursor.lastIndexOf(' ');
    const lastNewline = textBeforeCursor.lastIndexOf('\n');
    const wordStart = Math.max(lastSpace, lastNewline) + 1;
    const before = value.slice(0, wordStart);
    const after = value.slice(cursorPos);
    setValue(before + item.value + ' ' + after);
    setSuggestions([]);
    setShowAddMenu(false);
    textareaRef.current?.focus();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const items = showAddMenu ? ADD_MENU_ITEMS : suggestions;
    if (items.length > 0) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setSelectedIndex(p => Math.min(p + 1, items.length - 1)); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setSelectedIndex(p => Math.max(p - 1, 0)); return; }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        applySuggestion(items[selectedIndex]);
        return;
      }
      if (e.key === 'Escape') { setSuggestions([]); setShowAddMenu(false); setSlashMenuOpen(false); return; }
    }
    // Tab completion for slash commands even when suggestions haven't rendered yet
    if (e.key === 'Tab' && items.length === 0) {
      const cursorPos = textareaRef.current?.selectionStart ?? value.length;
      const textBeforeCursor = value.slice(0, cursorPos);
      const lastSep = Math.max(textBeforeCursor.lastIndexOf(' '), textBeforeCursor.lastIndexOf('\n'));
      const currentWord = textBeforeCursor.slice(lastSep + 1).toLowerCase();
      if (currentWord.startsWith('/') && currentWord.length > 1) {
        const query = currentWord.slice(1);
        const dynamicCommands: AutocompleteItem[] = slashCommands.map(toAutocompleteItem);
        const all = [...BUILTIN_COMMANDS, ...dynamicCommands];
        const matches = all.filter(c => {
          const full = c.label.toLowerCase();
          if (full.startsWith(currentWord)) return true;
          const colonIdx = full.indexOf(':');
          if (colonIdx !== -1 && full.slice(colonIdx + 1).startsWith(query)) return true;
          if (query.length >= 2 && full.includes(query)) return true;
          return false;
        });
        if (matches.length > 0) {
          e.preventDefault();
          if (matches.length === 1) {
            applySuggestion(matches[0]);
          } else {
            setSuggestions(matches);
            setSelectedIndex(0);
          }
          return;
        }
      }
    }
    // History navigation (only when no dropdown is open)
    if (e.key === 'ArrowUp' && items.length === 0) {
      const ta = textareaRef.current;
      const atFirstLine = !ta || ta.selectionStart === 0 || !value.slice(0, ta.selectionStart).includes('\n');
      if (atFirstLine && history.length > 0) {
        e.preventDefault();
        if (historyIndex === -1) draftRef.current = value;
        const next = historyIndex === -1 ? history.length - 1 : Math.max(historyIndex - 1, 0);
        setHistoryIndex(next);
        setValue(history[next]);
        setTickerDir('up');
        setTimeout(() => setTickerDir(null), 200);
        // Linux/Electron: textarea's prior cursor index can survive the
        // controlled re-render and leave the viewport scrolled to a position
        // where the recalled content looks blank. Snap cursor to end and
        // reset scrollTop so the new value is visible from the top.
        requestAnimationFrame(() => {
          const t = textareaRef.current;
          if (!t) return;
          t.setSelectionRange(t.value.length, t.value.length);
          t.scrollTop = 0;
        });
        return;
      }
    }
    if (e.key === 'ArrowDown' && items.length === 0) {
      const ta = textareaRef.current;
      const atLastLine = !ta || ta.selectionEnd === value.length || !value.slice(ta.selectionEnd).includes('\n');
      if (atLastLine && historyIndex !== -1) {
        e.preventDefault();
        const next = historyIndex + 1;
        if (next >= history.length) {
          setHistoryIndex(-1);
          setValue(draftRef.current);
        } else {
          setHistoryIndex(next);
          setValue(history[next]);
        }
        setTickerDir('down');
        setTimeout(() => setTickerDir(null), 200);
        // See ArrowUp branch above — keep the recalled value visible.
        requestAnimationFrame(() => {
          const t = textareaRef.current;
          if (!t) return;
          t.setSelectionRange(t.value.length, t.value.length);
          t.scrollTop = 0;
        });
        return;
      }
    }
    // Phone: Enter is a newline; only the send button sends.
    if (isPhone() && e.key === 'Enter') return;
    if (e.key === 'Enter' && e.ctrlKey) {
      e.preventDefault();
      const trimmed = value.trim();
      if (trimmed && isStreaming && onQueue && (queueCount ?? 0) < 5) {
        const queueImages = contextItems.filter(c => c.type === 'image' && c.data).map(c => c.data!);
        const attachments = {
          images: queueImages.length,
          files: contextItems.filter(c => c.type === 'file').length,
          terminal: contextItems.some(c => c.type === 'terminal'),
        };
        const hasAttachments = attachments.images > 0 || attachments.files > 0 || attachments.terminal;
        onQueue(
          trimmed,
          buildMessage(trimmed),
          queueImages.length > 0 ? queueImages : undefined,
          hasAttachments ? attachments : undefined,
        );
        setValue('');
        setContextItems([]);
      }
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (sendingRef.current) return;
      if (sendsQueued && queueWhilePaused()) return;
      const sendValue = value;
      if (sendValue.trim()) {
        sendingRef.current = true;
        setHistory(prev => {
          const trimmed = sendValue.trim();
          if (prev[prev.length - 1] === trimmed) return prev;
          return [...prev, trimmed];
        });
        setHistoryIndex(-1);
        draftRef.current = '';
        const images = contextItems.filter(c => c.type === 'image' && c.data).map(c => c.data!);
        fireBeforeSend();
        onSend(buildMessage(sendValue.trim()), images.length > 0 ? images : undefined);
        setValue('');
        setContextItems([]);
        setSuggestions([]);
        // Reset guard after React re-renders with cleared value
        requestAnimationFrame(() => { sendingRef.current = false; });
      }
    }
  };

  const sendFromButton = () => {
    if (sendingRef.current) return;
    if (sendsQueued && queueWhilePaused()) return;
    if (!value.trim()) return;
    sendingRef.current = true;
    setHistory(prev => {
      const trimmed = value.trim();
      if (prev[prev.length - 1] === trimmed) return prev;
      return [...prev, trimmed];
    });
    setHistoryIndex(-1);
    draftRef.current = '';
    const images = contextItems.filter(c => c.type === 'image' && c.data).map(c => c.data!);
    fireBeforeSend();
    onSend(buildMessage(value.trim()), images.length > 0 ? images : undefined);
    setValue('');
    setContextItems([]);
    requestAnimationFrame(() => { sendingRef.current = false; });
  };

  // Paused: queue the composer like a busy send. Returns true when it handled
  // the Enter/click (including a full queue, which keeps the text, as Ctrl+Enter does).
  const queueWhilePaused = (): boolean => {
    const trimmed = value.trim();
    if (!trimmed || !onQueue) return false;
    if ((queueCount ?? 0) >= 5) return true;
    const queueImages = contextItems.filter(c => c.type === 'image' && c.data).map(c => c.data!);
    const attachments = {
      images: queueImages.length,
      files: contextItems.filter(c => c.type === 'file').length,
      terminal: contextItems.some(c => c.type === 'terminal'),
    };
    const hasAttachments = attachments.images > 0 || attachments.files > 0 || attachments.terminal;
    onQueue(trimmed, buildMessage(trimmed), queueImages.length > 0 ? queueImages : undefined, hasAttachments ? attachments : undefined);
    setValue('');
    setContextItems([]);
    return true;
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    for (const item of e.clipboardData.items) {
      if (item.type.startsWith('image/')) {
        e.preventDefault();
        const blob = item.getAsFile();
        if (blob) void attachPastedImage(blob);
        return;
      }
    }
  };

  // On Wayland, Chromium's clipboard transfer intermittently hands us a corrupt
  // PNG for large images (cut off, or with spliced-in runs) — it renders as
  // "top of the image, then black" and the model can't read it. CRC-check the
  // bytes and, if broken, re-read the clipboard from the main process.
  const attachPastedImage = async (blob: Blob) => {
    setPasteError(null);
    let data: string | null = null;
    let size = blob.size;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (blob.type !== 'image/png' || isIntactPng(bytes)) {
      data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
    } else {
      data = await window.sai.clipboardReadImage?.().catch(() => null) ?? null;
      if (data) size = Math.floor(((data.length - data.indexOf(',') - 1) * 3) / 4);
    }
    if (!data) {
      setPasteError('The pasted image arrived corrupted — try pasting again.');
      return;
    }
    const url = data;
    setContextItems(prev => [...prev, {
      label: `Image (${Math.round(size / 1024)}KB)`,
      type: 'image',
      data: url,
    }]);
  };

  const buildMessage = (text: string): string => {
    const parts: string[] = [];
    const termCtx = contextItems.find(c => c.type === 'terminal' && c.data);
    if (termCtx) {
      parts.push(`[Terminal output]\n\`\`\`\n${termCtx.data}\n\`\`\``);
    }
    const filePaths = contextItems.filter(c => c.type === 'file' && c.data).map(c => c.data!);
    if (filePaths.length > 0) {
      parts.push(filePaths.map(p => `@${p}`).join(' '));
    }
    parts.push(text);
    return parts.join('\n\n');
  };

  const handleAddFile = async () => {
    if (isPhone()) { handleAddPhoneImages(); return; }
    const filePath = await (window.sai as any).selectFile();
    if (filePath) {
      setContextItems(prev => [...prev, {
        label: basename(filePath),
        type: 'file',
        data: filePath,
      }]);
    }
  };

  // Phone: the native picker (camera / library on iOS). Each image is shrunk to
  // <= 2048px JPEG before joining the same pending-images list pasted images use.
  const handleAddPhoneImages = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.multiple = true;
    input.onchange = async () => {
      const files = Array.from(input.files ?? []);
      for (const file of files) {
        try {
          const data = await resizeImageToJpegDataUrl(file);
          const size = Math.floor(((data.length - data.indexOf(',') - 1) * 3) / 4);
          setContextItems(prev => [...prev, { label: `Image (${Math.round(size / 1024)}KB)`, type: 'image', data }]);
        } catch {
          setPasteError('That image could not be read.');
        }
      }
    };
    input.click();
  };

  const handleAddImage = () => {
    if (isPhone()) { handleAddPhoneImages(); return; }
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.onchange = () => {
      const file = input.files?.[0];
      if (file) {
        const reader = new FileReader();
        reader.onload = () => {
          const base64 = reader.result as string;
          setContextItems(prev => [...prev, {
            label: file.name,
            type: 'image',
            data: base64,
          }]);
        };
        reader.readAsDataURL(file);
      }
    };
    input.click();
  };

  const removeContext = (index: number) => {
    setContextItems(prev => prev.filter((_, i) => i !== index));
  };

  const dropdownItems = showAddMenu ? ADD_MENU_ITEMS : suggestions;
  const inputBlocked = !!pendingApproval || !!pendingSudoPrompt;

  return (
    <div className="input-wrapper" ref={wrapperRef}>
      {/* Autocomplete / Add Menu dropdown */}
      {dropdownItems.length > 0 && (
        <div className="autocomplete-dropdown">
          {dropdownItems.map((item, i) => (
            <div
              key={item.label}
              className={`autocomplete-item ${i === selectedIndex ? 'selected' : ''}`}
              onClick={() => applySuggestion(item)}
              onMouseEnter={() => setSelectedIndex(i)}
            >
              <span className="ac-icon">{item.icon}</span>
              <span className="ac-label">{item.label}</span>
              <span className="ac-desc">{item.description}</span>
            </div>
          ))}
        </div>
      )}

      {pendingApproval && onApprove && onDeny && onAlwaysAllow && (
        <ApprovalPanel
          approval={pendingApproval}
          onApprove={onApprove}
          onDeny={onDeny}
          onAlwaysAllow={onAlwaysAllow}
          onAmend={onAmend}
        />
      )}

      {pendingSudoPrompt && (
        <SudoPromptCard prompt={pendingSudoPrompt} />
      )}

      {pasteError && (
        <div className="context-row" role="alert" onClick={() => setPasteError(null)}>
          <span className="context-chip" style={{ color: 'var(--red, #e5534b)' }}>{pasteError}</span>
        </div>
      )}

      {/* Context pills - tabs poking out above input-box */}
      {contextItems.length > 0 && (
        <div className="context-row">
          {contextItems.map((ctx, i) => (
            <span key={i} className="context-chip" title={ctx.type === 'file' ? ctx.data : undefined}>
              <span className="chip-ear-l" />
              <span className="chip-ear-r" />
              {ctx.type === 'image' && ctx.data ? (
                <img src={ctx.data} alt={ctx.label} className="context-thumb" />
              ) : ctx.type === 'terminal' ? (
                <TerminalIcon size={12} />
              ) : ctx.type === 'file' && ctx.data ? (
                <FileTabBadge path={ctx.data} />
              ) : (
                <FileText size={12} />
              )}
              <span className="context-chip-label">{ctx.label}</span>
              {ctx.type === 'file' && ctx.data && (() => {
                const dir = shortDir(ctx.data, projectPath);
                return dir ? <span className="context-chip-dir">{dir}</span> : null;
              })()}
              <button className="context-remove" onClick={() => removeContext(i)}>&times;</button>
            </span>
          ))}
        </div>
      )}

      {/* Main input area */}
      {isPhone() && (
        <QueueStrip queue={messageQueue} onRemove={onQueueRemove ?? (() => {})} onSendNow={onQueueSendNow} />
      )}
      <div className={`input-box ${tickerDir ? `ticker-${tickerDir}` : ''}`} style={{ opacity: inputBlocked ? 0.4 : 1, pointerEvents: inputBlocked ? 'none' as const : 'auto' as const }}>
        {!value && (
          <div className="chat-placeholder" onClick={() => textareaRef.current?.focus()}>
            {!isStreaming && (
              <span className="chat-placeholder-icon" style={{
                maskImage: `url("${providerIconUrl(aiProvider)}")`,
                WebkitMaskImage: `url("${providerIconUrl(aiProvider)}")`,
                backgroundColor: 'var(--text-muted)',
              }} />
            )}
            <span>{awaitingQuestion && aiProvider === 'claude' ? 'Type to answer, or use the buttons above…' : isStreaming ? (aiProvider === 'claude' ? (isPhone() ? 'Message Claude mid-turn…' : 'Message Claude mid-turn… (Ctrl+Enter queues)') : 'Queue another message...') : sendsQueued ? 'Message… (queued until resume)' : `Message ${aiProvider === 'codex' ? 'Codex' : aiProvider === 'gemini' ? 'Antigravity' : aiProvider === 'kimi' ? 'Kimi' : 'Claude'}...`}</span>
          </div>
        )}
        <textarea
          ref={textareaRef}
          className="chat-textarea"
          value={value}
          onChange={(e) => { setValue(e.target.value); setCursorPos(e.target.selectionStart ?? e.target.value.length); setSlashMenuOpen(false); }}
          onSelect={(e) => { setCursorPos((e.target as HTMLTextAreaElement).selectionStart ?? 0); }}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          rows={2}
          disabled={disabled}
        />
      </div>

      {/* Toolbar row */}
      <div className="input-toolbar">
        <div className="toolbar-left">
          <button className="toolbar-btn" onClick={() => { if (isPhone()) { handleAddPhoneImages(); return; } setShowAddMenu(!showAddMenu); setSelectedIndex(0); }} title="Add context">
            <SquarePlus size={18} />
          </button>
          <button className="toolbar-btn" onClick={() => { setSlashMenuOpen(prev => !prev); setShowAddMenu(false); }} title="Slash commands">
            <SquareSlash size={18} />
          </button>
          {overlayControl && (() => {
            const next: OverlayMode = overlayControl.mode === 'on' ? 'persist' : overlayControl.mode === 'persist' ? 'off' : 'on';
            return (
              <button
                className={`toolbar-btn overlay-mode-btn overlay-mode-${overlayControl.mode}`}
                onClick={() => overlayControl.onChange(next)}
                title={`Focus overlay: ${overlayControl.mode} — click for ${next}`}
                aria-label={`Focus overlay mode: ${overlayControl.mode}`}
              >
                <PictureInPicture2 size={18} />
                {overlayControl.mode === 'persist' && <span className="overlay-mode-pin" />}
              </button>
            );
          })()}
          {contextUsage && contextUsage.total != null && contextUsage.total > 0 && (
            <ContextRing
              used={contextUsage.used}
              total={contextUsage.total}
              compactable={aiProvider === 'claude'}
              onClick={aiProvider === 'claude' ? () => onSend('/compact') : undefined}
            />
          )}
          <TodoProgress messages={messages} isStreaming={!!isStreaming} todos={todos} />
          {!isPhone() && (
            <MessageQueue
              queue={messageQueue}
              onRemove={onQueueRemove ?? (() => {})}
              onPromote={onQueuePromote ?? (() => {})}
              onSendNow={onQueueSendNow}
            />
          )}
          {loadGuard && <LoadGuardPill state={loadGuard} />}
          {activeFilePath && (
            <span
              className={`active-file-chip${!fileContextEnabled ? ' disabled' : ''}`}
              title={fileContextEnabled ? activeFilePath : `${activeFilePath} (excluded from context)`}
              onClick={onFileContextToggle}
              style={{ cursor: 'pointer' }}
            >
              {fileContextEnabled ? <FileText size={11} /> : <EyeOff size={11} />}
              {basename(activeFilePath)}
            </span>
          )}
        </div>

        <div className="toolbar-center">
          {contextItems.map((ctx, i) => (
            <span key={i} className="toolbar-context-chip">
              <Paperclip size={12} />
              {ctx.label}
            </span>
          ))}
        </div>

        <div className="toolbar-right">
          {/* Usage & rate limit — availability-gated, not provider-gated */}
          {(usageLimits.length > 0 || !!sessionUsage || !!contextUsage) && (() => {
            const anyOverage = usageLimits.some(l => !!l.isUsingOverage);
            const sessionLimits = usageLimits.filter(l => l.group === 'session');
            const weeklyLimits = usageLimits.filter(l => l.group === 'weekly');
            const overageSource = usageLimits.find(l => (l.overageResetsAt ?? 0) > 0);

            // Inline text — pick the limit with the highest usedPercent across all groups.
            let inlineText = '';
            if (anyOverage) {
              inlineText = 'Overage';
            } else if (usageLimits.length > 0) {
              const highest = usageLimits.reduce((max, l) => (l.usedPercent > max.usedPercent ? l : max), usageLimits[0]);
              inlineText = `${Math.round(highest.usedPercent)}% used`;
            } else if (billingMode === 'subscription') {
              // No limits known yet — avoid rendering a misleading 0% used.
              inlineText = 'Usage';
            } else {
              // API mode: show cost or token count
              const costStr = (sessionCost ?? 0) > 0 ? `$${sessionCost!.toFixed(2)}` : '';
              if (costStr) {
                inlineText = costStr;
              } else if (sessionUsage) {
                inlineText = formatTokens(sessionUsage.inputTokens + sessionUsage.outputTokens);
              }
            }

            // Provider-correct input accounting (Codex reports raw vs. cached input
            // tokens directly; Claude reports input + cache-read + cache-creation).
            const totalInput = contextUsage
              ? (aiProvider === 'codex'
                ? contextUsage.inputTokens
                : contextUsage.inputTokens + contextUsage.cachedInputTokens + contextUsage.cacheCreationTokens)
              : 0;
            const newInputTokens = contextUsage
              ? (aiProvider === 'codex'
                ? Math.max(0, contextUsage.inputTokens - contextUsage.cachedInputTokens)
                : contextUsage.inputTokens + contextUsage.cacheCreationTokens)
              : 0;
            const cacheHitPct = contextUsage && totalInput > 0
              ? Math.round((contextUsage.cachedInputTokens / totalInput) * 100)
              : 0;
            const contextPct = contextUsage && contextUsage.total != null && contextUsage.total > 0
              ? Math.min((contextUsage.used / contextUsage.total) * 100, 100)
              : null;

            return (
              <div className="usage-wrapper">
                <span className={`toolbar-usage${anyOverage ? ' usage-overage' : ''}`}>
                  <Clock size={13} />
                  <span>{inlineText}</span>
                  {anyOverage && <span className="overage-dot" />}
                </span>
                <div className="usage-tooltip">
                  {/* Plan usage limits — session-level (Current session, Overage) */}
                  {billingMode === 'subscription' && (sessionLimits.length > 0 || overageSource) && (
                    <div className="usage-tooltip-section">
                      <div className="usage-tooltip-heading">Plan usage limits</div>
                      {sessionLimits.map(limit => (
                        <div key={limit.id} style={limit.stale ? { opacity: 0.5 } : undefined}>
                          <UsageBar
                            pct={limit.usedPercent}
                            color={getBarColor(limit.usedPercent, false)}
                            label={limit.label}
                            sublabel={limit.stale ? 'Data may be stale' : (limit.resetsAt ? `Resets in ${formatResetTime(limit.resetsAt)}` : '')}
                          />
                        </div>
                      ))}
                      {overageSource && (() => {
                        const active = !!overageSource.isUsingOverage;
                        return (
                          <UsageBar
                            pct={active ? 100 : 0}
                            color={active ? 'var(--orange)' : 'var(--text-muted)'}
                            label="Overage"
                            sublabel={active && overageSource.overageResetsAt ? `Resets in ${formatResetTime(overageSource.overageResetsAt)}` : 'Not active'}
                            tag={active ? 'ACTIVE' : undefined}
                          />
                        );
                      })()}
                    </div>
                  )}
                  {/* Weekly limits */}
                  {billingMode === 'subscription' && weeklyLimits.length > 0 && (
                    <div className="usage-tooltip-section">
                      <div className="usage-tooltip-heading">Weekly limits</div>
                      {weeklyLimits.map(limit => (
                        <div key={limit.id} style={limit.stale ? { opacity: 0.5 } : undefined}>
                          <UsageBar
                            pct={limit.usedPercent}
                            color={getBarColor(limit.usedPercent, false)}
                            label={limit.label}
                            sublabel={limit.stale ? 'Data may be stale' : (limit.resetsAt ? `Resets ${formatResetTime(limit.resetsAt, 'absolute')}` : '')}
                          />
                        </div>
                      ))}
                    </div>
                  )}
                  {/* Context */}
                  {contextUsage && (
                    <div className="usage-tooltip-section">
                      {contextPct != null && (
                        <UsageBar
                          pct={contextPct}
                          color={getBarColor(contextPct, false)}
                          label="Context"
                          sublabel={`${formatTokens(contextUsage.used)} / ${formatTokens(contextUsage.total ?? 0)}`}
                        />
                      )}
                      {contextUsage.used > 0 && (
                        <div className="context-breakdown">
                          <div className="context-breakdown-row">
                            <span className="context-breakdown-label">Cache hit</span>
                            <span className="context-breakdown-value">{formatTokens(contextUsage.cachedInputTokens)}</span>
                            <span className="context-breakdown-pct">({cacheHitPct}%)</span>
                          </div>
                          <div className="context-breakdown-row">
                            <span className="context-breakdown-label">New input</span>
                            <span className="context-breakdown-value">{formatTokens(newInputTokens)}</span>
                          </div>
                          <div className="context-breakdown-row">
                            <span className="context-breakdown-label">Output</span>
                            <span className="context-breakdown-value">{formatTokens(contextUsage.outputTokens)}</span>
                          </div>
                          {!!contextUsage.reasoningOutputTokens && contextUsage.reasoningOutputTokens > 0 && (
                            <div className="context-breakdown-row">
                              <span className="context-breakdown-label">Reasoning output</span>
                              <span className="context-breakdown-value">{formatTokens(contextUsage.reasoningOutputTokens)}</span>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                  {/* Session totals */}
                  {sessionUsage && (
                    <div className="usage-tooltip-section">
                      <div className="usage-tooltip-heading">Session totals</div>
                      <div className="context-breakdown">
                        <div className="context-breakdown-row">
                          <span className="context-breakdown-label">Input</span>
                          <span className="context-breakdown-value">{formatTokens(sessionUsage.inputTokens)}</span>
                        </div>
                        <div className="context-breakdown-row">
                          <span className="context-breakdown-label">Output</span>
                          <span className="context-breakdown-value">{formatTokens(sessionUsage.outputTokens)}</span>
                        </div>
                      </div>
                    </div>
                  )}
                  {/* Session cost */}
                  {billingMode === 'api' && (sessionCost ?? 0) > 0 && (
                    <div className="usage-tooltip-section">
                      <div className="usage-tooltip-heading">Session cost</div>
                      <div className="session-cost-value">${sessionCost!.toFixed(4)}</div>
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {/* Effort level — Claude only */}
          {aiProvider === 'claude' && getCapabilities(aiProvider).hasEffortMode && (() => {
            const ov = claudeOverrideState;
            const onDefault = ov ? !ov.effortOverridden : false;
            const cfg = EFFORT_CONFIG[effortLevel];
            const Icon = onDefault ? Settings2 : cfg.icon;
            // Cycle: low → medium → high → max → Default(clear) → low …
            const next: EffortLevel | null = onDefault ? 'low' : cfg.next === 'low' ? (ov ? null : 'low') : cfg.next;
            return (
              <button
                className="toolbar-btn effort-btn"
                onClick={() => onEffortChange(next)}
                title={onDefault
                  ? `Effort: follows Settings (${ov!.globalEffort}) — Click to override`
                  : `Effort: ${effortLevel}${ov ? ' (workspace override)' : ''} — Click to cycle`}
                style={{ color: onDefault ? 'var(--text-muted)' : cfg.color }}
              >
                <Icon size={15} />
                <span className="effort-label">{onDefault ? `Def·${EFFORT_CONFIG[ov!.globalEffort].label}` : cfg.label}</span>
                {!onDefault && ov && <span className="override-dot" aria-hidden />}
              </button>
            );
          })()}

          {aiProvider === 'codex' && effectiveCodexEffort && supportedCodexEfforts.length > 0 && (
            <button
              aria-label={`Codex effort: ${effectiveCodexEffort}`}
              className="toolbar-btn effort-btn"
              onClick={() => onCodexEffortChange?.(supportedCodexEfforts[(supportedCodexEfforts.indexOf(effectiveCodexEffort) + 1) % supportedCodexEfforts.length])}
              title={`Codex effort: ${effectiveCodexEffort} — Click to cycle`}
            >
              <ChevronsUp size={15} />
              <span className="effort-label">{{ minimal: 'Min', low: 'Lo', medium: 'Med', high: 'Hi', xhigh: 'XHi', max: 'Max', ultra: 'Ultra' }[effectiveCodexEffort]}</span>
            </button>
          )}

          {/* Model selector — Claude only */}
          {aiProvider === 'claude' && (
          <div className="model-selector" ref={modelMenuRef}>
            <button
              className="toolbar-btn model-btn"
              onClick={() => setModelMenuOpen(!modelMenuOpen)}
              style={{ color: modelOptions.find(m => m.id === modelChoice)?.color }}
            >
              <span className="model-label">{modelOptions.find(m => m.id === modelChoice)?.label ?? modelChoice}</span>
              {claudeOverrideState?.modelOverridden && <span className="override-dot" aria-hidden />}
              <ChevronDown size={11} style={{ opacity: 0.5 }} />
            </button>
            {modelMenuOpen && (
              <div className="model-dropdown">
                <div className="model-dropdown-header">Select a model</div>
                {claudeOverrideState && (
                  <button
                    className={`model-dropdown-item ${!claudeOverrideState.modelOverridden ? 'active' : ''}`}
                    onClick={() => { onModelChange(null); setModelMenuOpen(false); }}
                  >
                    <div className="model-dropdown-item-info">
                      <span className="model-dropdown-item-name">
                        Follow Settings
                        <span className="model-recommended">
                          ({modelOptions.find(m => m.id === claudeOverrideState.globalModel)?.label ?? claudeOverrideState.globalModel})
                        </span>
                      </span>
                      <span className="model-dropdown-item-desc">Use the app-wide default for this workspace</span>
                    </div>
                    {!claudeOverrideState.modelOverridden && <Check size={14} style={{ flexShrink: 0 }} />}
                  </button>
                )}
                {modelOptions.map(opt => (
                  <button
                    key={opt.id}
                    className={`model-dropdown-item ${opt.id === modelChoice && (claudeOverrideState?.modelOverridden ?? true) ? 'active' : ''}`}
                    onClick={() => { onModelChange(opt.id); setModelMenuOpen(false); }}
                  >
                    <div className="model-dropdown-item-info">
                      <span className="model-dropdown-item-name" style={{ color: opt.id === modelChoice && (claudeOverrideState?.modelOverridden ?? true) ? opt.color : undefined }}>
                        {opt.label}
                        {opt.recommended && <span className="model-recommended">(recommended)</span>}
                      </span>
                      <span className="model-dropdown-item-desc">{opt.description}</span>
                    </div>
                    {opt.id === modelChoice && (claudeOverrideState?.modelOverridden ?? true) && <Check size={14} style={{ color: opt.color, flexShrink: 0 }} />}
                  </button>
                ))}
              </div>
            )}
          </div>
          )}

          {/* Model selector — Codex */}
          {aiProvider === 'codex' && (
          <div className="model-selector" ref={modelMenuRef}>
            <button
              className="toolbar-btn model-btn"
              onClick={() => {
                if (!modelMenuOpen) onCodexModelsRefresh?.();
                setModelMenuOpen(!modelMenuOpen);
              }}
              style={{ color: 'var(--accent)' }}
            >
              <span className="model-label">{codexModel || 'Model'}</span>
              <ChevronDown size={11} style={{ opacity: 0.5 }} />
            </button>
            {modelMenuOpen && (
              <div className="model-dropdown">
                <div className="model-dropdown-header">Select a model</div>
                {codexModels.map(m => (
                  <button
                    key={m.id}
                    className={`model-dropdown-item ${m.id === codexModel ? 'active' : ''}`}
                    onClick={() => { onCodexModelChange?.(m.id); setModelMenuOpen(false); }}
                  >
                    <div className="model-dropdown-item-info">
                      <span className="model-dropdown-item-name" style={{ color: m.id === codexModel ? 'var(--accent)' : undefined }}>
                        {m.name}
                      </span>
                    </div>
                    {m.id === codexModel && <Check size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />}
                  </button>
                ))}
                {codexModels.length === 0 && (
                  <button className="model-dropdown-item" onClick={() => onCodexModelsRefresh?.()}>
                    <div className="model-dropdown-item-info">
                      <span className="model-dropdown-item-name">Retry loading models</span>
                    </div>
                  </button>
                )}
              </div>
            )}
          </div>
          )}

          {/* Model selector — Gemini */}
          {aiProvider === 'gemini' && (
          <div className="model-selector" ref={modelMenuRef}>
            <button
              className="toolbar-btn model-btn"
              onClick={() => setModelMenuOpen(!modelMenuOpen)}
              style={{ color: '#4285f4' }}
            >
              <span className="model-label">{geminiModels.find(m => m.id === geminiModel)?.name || geminiModel}</span>
              <ChevronDown size={11} style={{ opacity: 0.5 }} />
            </button>
            {modelMenuOpen && (
              <div className="model-dropdown">
                <div className="model-dropdown-header">Select a model</div>
                {geminiModels.map(m => (
                  <button
                    key={m.id}
                    className={`model-dropdown-item ${m.id === geminiModel ? 'active' : ''}`}
                    onClick={() => { onGeminiModelChange?.(m.id); setModelMenuOpen(false); }}
                  >
                    <div className="model-dropdown-item-info">
                      <span className="model-dropdown-item-name" style={{ color: m.id === geminiModel ? '#4285f4' : undefined }}>
                        {m.name}
                      </span>
                    </div>
                    {m.id === geminiModel && <Check size={14} style={{ color: '#4285f4', flexShrink: 0 }} />}
                  </button>
                ))}
              </div>
            )}
          </div>
          )}

          {/* Model selector — Kimi */}
          {aiProvider === 'kimi' && kimiModels.length > 0 && (
          <div className="model-selector" ref={modelMenuRef}>
            <button
              className="toolbar-btn model-btn"
              onClick={() => setModelMenuOpen(!modelMenuOpen)}
              style={{ color: 'var(--text)' }}
            >
              <span className="model-label">{kimiModels.find(m => m.id === kimiModel)?.name || kimiModel}</span>
              <ChevronDown size={11} style={{ opacity: 0.5 }} />
            </button>
            {modelMenuOpen && (
              <div className="model-dropdown">
                <div className="model-dropdown-header">Select a model</div>
                {kimiModels.map(m => (
                  <button
                    key={m.id}
                    className={`model-dropdown-item ${m.id === kimiModel ? 'active' : ''}`}
                    onClick={() => { onKimiModelChange?.(m.id); setModelMenuOpen(false); }}
                  >
                    <div className="model-dropdown-item-info">
                      <span className="model-dropdown-item-name" style={{ color: m.id === kimiModel ? 'var(--text)' : undefined }}>
                        {m.name}
                      </span>
                    </div>
                    {m.id === kimiModel && <Check size={14} style={{ color: 'var(--text)', flexShrink: 0 }} />}
                  </button>
                ))}
              </div>
            )}
          </div>
          )}

          {/* Conversation mode — Gemini */}
          {getCapabilities(aiProvider).hasConversationMode && (
          <button
            className="toolbar-btn"
            onClick={() => {
              const next = geminiConversationMode === 'planning' ? 'fast' : 'planning';
              onGeminiConversationModeChange?.(next);
            }}
            title={`Conversation mode: ${geminiConversationMode}`}
            style={{ color: '#4285f4' }}
          >
            {geminiConversationMode === 'planning'
              ? <><Settings size={14} /> <span className="permission-label">Planning</span></>
              : <><Zap size={14} /> <span className="permission-label">Fast</span></>
            }
          </button>
          )}

          {aiProvider === 'claude' ? (
          <button
            className={`toolbar-btn permission-btn ${permissionMode === 'bypass' ? 'bypass-active' : ''}`}
            onClick={() => onPermissionChange(permissionMode === 'default' ? 'bypass' : 'default')}
            title={permissionMode === 'default' ? 'Default permissions' : 'Bypass permissions'}
          >
            {permissionMode === 'default'
              ? <><ShieldCheck size={14} /> <span className="permission-label">Default Approvals</span></>
              : <><ShieldOff size={14} /> <span className="permission-label">Bypass</span></>
            }
          </button>
          ) : aiProvider === 'gemini' ? (
          <button
            className={`toolbar-btn permission-btn ${geminiApprovalMode === 'yolo' ? 'bypass-active' : ''}`}
            onClick={() => {
              const modes: Array<'default' | 'auto_edit' | 'yolo' | 'plan'> = ['default', 'auto_edit', 'yolo', 'plan'];
              const idx = modes.indexOf(geminiApprovalMode);
              onGeminiApprovalModeChange?.(modes[(idx + 1) % modes.length]);
            }}
            title={`Approval: ${geminiApprovalMode}`}
          >
            {geminiApprovalMode === 'default'
              ? <><ShieldCheck size={14} /> <span className="permission-label">Default</span></>
              : geminiApprovalMode === 'auto_edit'
              ? <><ShieldCheck size={14} /> <span className="permission-label">Auto Edit</span></>
              : geminiApprovalMode === 'yolo'
              ? <><ShieldOff size={14} /> <span className="permission-label">Yolo</span></>
              : <><ShieldCheck size={14} /> <span className="permission-label">Plan</span></>
            }
          </button>
          ) : aiProvider === 'kimi' ? (
          <button
            className={`toolbar-btn permission-btn ${kimiApprovalMode === 'yolo' ? 'bypass-active' : ''}`}
            onClick={() => {
              const modes: Array<'default' | 'auto_edit' | 'yolo' | 'plan'> = ['default', 'auto_edit', 'yolo', 'plan'];
              const idx = modes.indexOf(kimiApprovalMode);
              onKimiApprovalModeChange?.(modes[(idx + 1) % modes.length]);
            }}
            title={`Approval: ${kimiApprovalMode}`}
          >
            {kimiApprovalMode === 'default'
              ? <><ShieldCheck size={14} /> <span className="permission-label">Default</span></>
              : kimiApprovalMode === 'auto_edit'
              ? <><ShieldCheck size={14} /> <span className="permission-label">Auto Edit</span></>
              : kimiApprovalMode === 'yolo'
              ? <><ShieldOff size={14} /> <span className="permission-label">Yolo</span></>
              : <><ShieldCheck size={14} /> <span className="permission-label">Plan</span></>
            }
          </button>
          ) : (
          <button
            className={`toolbar-btn permission-btn ${codexPermission === 'full-access' ? 'bypass-active' : ''}`}
            onClick={() => {
              const next = codexPermission === 'auto' ? 'read-only' : codexPermission === 'read-only' ? 'full-access' : 'auto';
              onCodexPermissionChange?.(next);
            }}
            title={`Permissions: ${codexPermission}`}
          >
            {codexPermission === 'auto'
              ? <><ShieldCheck size={14} /> <span className="permission-label">Auto</span></>
              : codexPermission === 'read-only'
              ? <><ShieldCheck size={14} /> <span className="permission-label">Read-only</span></>
              : <><ShieldOff size={14} /> <span className="permission-label">Full Access</span></>
            }
          </button>
          )}

          {(isStreaming || waiting) && (
            <button className="send-btn stop-btn" onClick={onStop} title={waiting && !isStreaming ? 'Cancel wait' : 'Stop'}>
              <Square size={16} fill="currentColor" />
            </button>
          )}
          {/* Phone: no Enter-to-send, so Send stays beside Stop while there's text. Like the desktop's Enter, Claude takes it mid-turn; other providers queue it. */}
          {(!(isStreaming || waiting) || (isPhone() && value.trim())) && (
            <button
              className="send-btn"
              onClick={sendFromButton}
              disabled={disabled || !value.trim()}
              title={(isStreaming || waiting) && aiProvider !== 'claude' ? 'Send (queued)' : 'Send'}
            >
              <Send size={16} />
            </button>
          )}
        </div>
      </div>

      <SharedStyle css={`
        .input-wrapper {
          padding: 16px 15% 12px;
          position: relative;
        }
        .autocomplete-dropdown {
          position: absolute;
          bottom: 100%;
          left: 16px;
          right: 16px;
          background: var(--surface-3);
          border: 1px solid var(--border-subtle);
          border-radius: var(--radius-md);
          margin-bottom: 4px;
          max-height: 400px;
          overflow-y: auto;
          box-shadow: 0 -4px 16px rgba(0,0,0,0.3);
          z-index: 50;
        }
        .autocomplete-item {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 7px 12px;
          cursor: pointer;
          font-size: 13px;
        }
        .autocomplete-item:hover, .autocomplete-item.selected {
          background: var(--surface-4);
        }
        .ac-icon { color: var(--accent); flex-shrink: 0; display: flex; }
        .ac-label { font-family: 'Geist Mono', 'JetBrains Mono', monospace; font-size: 12px; color: var(--text); }
        .ac-desc { font-size: 11px; color: var(--text-muted); flex: 1; text-align: right; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

        @keyframes chip-sprout {
          from {
            opacity: 0;
            transform: translateY(8px) scaleY(0);
          }
          to {
            opacity: 1;
            transform: translateY(0) scaleY(1);
          }
        }
        .context-row {
          display: flex;
          flex-wrap: wrap;
          gap: 6px;
          padding: 0 20px;
          margin-bottom: -2px;
          position: relative;
          z-index: 2;
        }
        .context-chip {
          display: flex;
          align-items: center;
          gap: 5px;
          background: var(--bg-input);
          border-radius: 10px 10px 0 0;
          padding: 5px 10px 4px 9px;
          font-size: 11px;
          font-weight: 500;
          color: var(--text-secondary);
          letter-spacing: 0.01em;
          position: relative;
          transition: color 0.2s ease;
          animation: chip-sprout 0.25s ease-out both;
          transform-origin: bottom center;
        }
        /* Gradient border on top + sides only */
        .context-chip::before {
          content: '';
          position: absolute;
          top: -2px;
          left: -2px;
          right: -2px;
          bottom: 0;
          border-radius: 12px 12px 0 0;
          padding: 2px 2px 0 2px;
          background: linear-gradient(135deg, var(--accent) 0%, var(--accent-2) 20%, var(--accent-3) 50%, var(--accent-2) 80%, var(--accent) 100%);
          background-size: 300% 300%;
          /* steps(): background-position isn't compositable, so a continuous
             sweep re-rasters this masked ring every vsync forever and pins the
             viz compositor (100% CPU on software rendering). 80 steps = one
             cheap repaint per 250ms, visually identical for a soft gradient. */
          animation: gradient-sweep 20s steps(80) infinite alternate;
          -webkit-mask: linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0);
          -webkit-mask-composite: xor;
          mask: linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0);
          mask-composite: exclude;
          pointer-events: none;
          z-index: -1;
          opacity: 0.7;
        }
        .context-chip:hover::before {
          opacity: 1;
        }
        .context-chip:hover {
          color: var(--text);
        }
        .context-chip svg {
          color: var(--accent);
          flex-shrink: 0;
        }
        .context-chip-badge {
          flex-shrink: 0;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          min-width: 16px;
          height: 16px;
          padding: 0 3px;
          border-radius: 4px;
          font-family: 'Geist Mono', monospace;
          font-size: 7.5px;
          font-weight: 700;
          letter-spacing: 0;
        }
        .context-chip-label {
          max-width: 180px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .context-chip-dir {
          color: var(--text-muted);
          font-size: 10px;
          white-space: nowrap;
        }
        /* Inverse rounded ears at bottom corners */
        .chip-ear-l, .chip-ear-r {
          position: absolute;
          bottom: -1px;
          width: 10px;
          height: 10px;
          pointer-events: none;
          background: transparent;
        }
        .chip-ear-l {
          left: -10px;
          border-bottom-right-radius: 10px;
          box-shadow: 5px 0 0 0 var(--bg-input);
        }
        .chip-ear-r {
          right: -10px;
          border-bottom-left-radius: 10px;
          box-shadow: -5px 0 0 0 var(--bg-input);
        }
        .context-thumb {
          width: 18px;
          height: 18px;
          object-fit: cover;
          border-radius: 3px;
          flex-shrink: 0;
        }
        .context-remove {
          background: none;
          border: none;
          color: var(--text-muted);
          cursor: pointer;
          padding: 0 2px;
          font-size: 13px;
          line-height: 1;
          opacity: 0.5;
          transition: opacity 0.15s, color 0.15s;
          margin-left: 2px;
        }
        .context-remove:hover {
          opacity: 1;
          color: var(--accent-hover);
        }

        .input-box {
          background: var(--surface-2);
          border: 1px solid var(--border-subtle);
          border-radius: var(--radius-md);
          overflow: visible;
          position: relative;
        }
        .input-box::before {
          content: '';
          position: absolute;
          inset: -2px;
          border-radius: calc(var(--radius-md) + 2px);
          padding: 2px;
          background: linear-gradient(135deg, var(--accent) 0%, var(--accent-2) 20%, var(--accent-3) 50%, var(--accent-2) 80%, var(--accent) 100%);
          background-size: 300% 300%;
          /* steps(): see .context-chip::before — continuous background-position
             animation re-rasters every frame and pins the viz compositor. */
          animation: gradient-sweep 20s steps(80) infinite alternate;
          -webkit-mask: linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0);
          -webkit-mask-composite: xor;
          mask: linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0);
          mask-composite: exclude;
          pointer-events: none;
          z-index: 0;
          opacity: 0.7;
          transition: opacity 0.2s ease;
        }
        .input-box:focus-within {
          border-color: var(--border-strong);
        }
        .input-box:focus-within::before {
          opacity: 1;
        }
        .chat-placeholder {
          position: absolute;
          top: 0;
          left: 0;
          right: 0;
          bottom: 0;
          display: flex;
          align-items: flex-start;
          padding: 10px 14px;
          gap: 6px;
          pointer-events: none;
          color: var(--text-muted);
          font-family: inherit;
          font-size: 13px;
          line-height: 17px;
          z-index: 1;
          cursor: text;
          pointer-events: auto;
        }
        .chat-placeholder-icon {
          display: inline-block;
          width: 16px;
          height: 16px;
          flex-shrink: 0;
          margin-top: 1px;
          mask-size: contain;
          -webkit-mask-size: contain;
          mask-repeat: no-repeat;
          -webkit-mask-repeat: no-repeat;
          mask-position: center;
          -webkit-mask-position: center;
        }
        .input-box.ticker-up .chat-textarea {
          animation: ticker-slide-up 0.2s ease-out;
        }
        .input-box.ticker-down .chat-textarea {
          animation: ticker-slide-down 0.2s ease-out;
        }
        @keyframes gradient-sweep {
          0% { background-position: 0% 0%; }
          100% { background-position: 100% 100%; }
        }
        @media (prefers-reduced-motion: reduce) {
          .input-box::before, .context-chip::before { animation: none; }
        }
        @keyframes ticker-slide-up {
          0% { transform: translateY(8px); opacity: 0.3; }
          100% { transform: translateY(0); opacity: 1; }
        }
        @keyframes ticker-slide-down {
          0% { transform: translateY(-8px); opacity: 0.3; }
          100% { transform: translateY(0); opacity: 1; }
        }
        .chat-textarea {
          width: 100%;
          background: transparent;
          border: none;
          color: var(--text);
          padding: 10px 14px;
          font-family: inherit;
          font-size: 13px;
          line-height: 17px;
          resize: none;
          outline: none;
          min-height: 44px;
          max-height: 200px;
          position: relative;
          z-index: 1;
        }
        .chat-textarea:disabled { opacity: 0.5; }
        .input-toolbar {
          display: flex;
          align-items: center;
          padding: 6px 4px 0;
          gap: 4px;
        }
        .toolbar-left, .toolbar-right {
          display: flex;
          align-items: center;
          gap: 2px;
        }
        .toolbar-center {
          flex: 1;
          display: flex;
          gap: 4px;
          overflow-x: auto;
        }
        .toolbar-context-chip {
          display: flex;
          align-items: center;
          gap: 4px;
          font-size: 11px;
          font-weight: 500;
          color: var(--text-muted);
          background: rgba(199, 145, 12, 0.06);
          border: 1px solid rgba(199, 145, 12, 0.1);
          padding: 2px 8px;
          border-radius: 6px;
          white-space: nowrap;
          transition: all 0.15s ease;
        }
        .toolbar-context-chip svg {
          color: var(--accent);
          opacity: 0.6;
        }
        .toolbar-context-chip:hover {
          background: rgba(199, 145, 12, 0.1);
          color: var(--text-secondary);
        }
        .active-file-chip {
          display: flex;
          align-items: center;
          gap: 4px;
          margin-left: 4px;
          padding: 2px 7px;
          background: var(--bg-hover);
          border: 1px solid var(--border-subtle);
          border-radius: 4px;
          font-family: 'Geist Mono', 'JetBrains Mono', monospace;
          font-size: 11px;
          color: var(--text-muted);
          white-space: nowrap;
          max-width: 180px;
          overflow: hidden;
          text-overflow: ellipsis;
          transition: opacity 0.15s;
        }
        .active-file-chip:hover { border-color: var(--text-muted); }
        .active-file-chip.disabled {
          opacity: 0.4;
          text-decoration: line-through;
        }
        .context-ring {
          display: flex;
          align-items: center;
          gap: 4px;
          margin-left: 4px;
          background: none;
          border: none;
          padding: 2px;
          border-radius: 4px;
          cursor: pointer;
        }
        .context-ring:hover {
          background: var(--bg-hover);
        }
        .context-ring-label {
          font-size: 11px;
          color: var(--text-muted);
          font-family: 'Geist Mono', 'JetBrains Mono', monospace;
          font-weight: 500;
        }
        .overlay-mode-btn { position: relative; }
        .overlay-mode-off { opacity: 0.4; }
        .overlay-mode-persist { color: var(--accent); }
        .overlay-mode-pin {
          position: absolute;
          top: 3px;
          right: 2px;
          width: 5px;
          height: 5px;
          border-radius: 50%;
          background: var(--accent);
        }
        .toolbar-btn {
          background: none;
          border: none;
          color: var(--text-muted);
          cursor: pointer;
          padding: 4px;
          border-radius: 4px;
          display: flex;
          align-items: center;
          gap: 4px;
        }
        .toolbar-btn:hover {
          color: var(--text);
          background: var(--bg-hover);
        }
        .usage-wrapper {
          position: relative;
        }
        .usage-wrapper:hover .usage-tooltip {
          display: flex;
        }
        .toolbar-usage {
          display: flex;
          align-items: center;
          gap: 4px;
          font-size: 11px;
          font-family: 'Geist Mono', 'JetBrains Mono', monospace;
          color: var(--text-muted);
          padding: 3px 8px;
          border-radius: 4px;
          user-select: none;
          cursor: default;
        }
        .toolbar-usage:hover {
          background: var(--bg-hover);
        }
        .toolbar-usage.usage-overage {
          color: var(--orange);
        }
        .overage-dot {
          width: 6px;
          height: 6px;
          border-radius: 50%;
          background: var(--orange);
          flex-shrink: 0;
        }
        .usage-tooltip {
          display: none;
          flex-direction: column;
          gap: 0;
          position: absolute;
          bottom: calc(100% + 8px);
          right: 0;
          min-width: 380px;
          background: var(--surface-3);
          border: 1px solid var(--border-subtle);
          border-radius: var(--radius-md);
          box-shadow: 0 -4px 16px rgba(0,0,0,0.3);
          z-index: 60;
          overflow: hidden;
        }
        .usage-tooltip-section {
          padding: 8px 12px;
        }
        .usage-tooltip-section + .usage-tooltip-section {
          border-top: 1px solid var(--border-hairline);
        }
        .usage-tooltip-title {
          display: flex;
          align-items: center;
          gap: 5px;
          font-size: 10px;
          font-weight: 600;
          text-transform: uppercase;
          letter-spacing: 0.5px;
          color: var(--text-muted);
          margin-bottom: 6px;
        }
        .usage-tooltip-row {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 2px 0;
          font-size: 12px;
        }
        .usage-tooltip-label {
          color: var(--text-muted);
        }
        .usage-tooltip-value {
          font-family: 'Geist Mono', 'JetBrains Mono', monospace;
          font-size: 11px;
          color: var(--text);
        }
        .usage-tooltip-warn .usage-tooltip-value {
          color: var(--orange);
        }
        .usage-tooltip-heading {
          font-size: 13px;
          font-weight: 600;
          color: var(--text);
          margin-bottom: 10px;
        }
        .usage-bar-row {
          display: grid;
          grid-template-columns: 120px 1fr auto;
          align-items: center;
          gap: 12px;
        }
        .usage-bar-info {
          display: flex;
          flex-direction: column;
          gap: 2px;
          min-width: 0;
        }
        .usage-bar-label {
          font-size: 12px;
          color: var(--text);
          font-weight: 500;
          white-space: nowrap;
        }
        .usage-bar-tag {
          font-size: 9px;
          font-weight: 700;
          letter-spacing: 0.5px;
          margin-left: 6px;
          padding: 1px 5px;
          border-radius: 3px;
          background: rgba(255,255,255,0.06);
        }
        .usage-bar-sublabel {
          font-size: 10px;
          color: var(--text-muted);
          white-space: nowrap;
        }
        .usage-bar-track {
          height: 6px;
          border-radius: 3px;
          background: var(--bg-hover);
          overflow: hidden;
          min-width: 100px;
        }
        .usage-bar-fill {
          height: 100%;
          border-radius: 3px;
          transition: width 0.4s ease;
        }
        .usage-bar-pct {
          font-size: 11px;
          font-family: 'Geist Mono', 'JetBrains Mono', monospace;
          color: var(--text-muted);
          white-space: nowrap;
        }
        .context-breakdown {
          margin-top: 8px;
          padding-top: 6px;
          border-top: 1px solid var(--border-hairline);
          display: flex;
          flex-direction: column;
          gap: 3px;
        }
        .context-breakdown-row {
          display: flex;
          align-items: center;
          gap: 8px;
          font-size: 11px;
          color: var(--text-muted);
        }
        .context-breakdown-label {
          width: 70px;
          flex-shrink: 0;
        }
        .context-breakdown-value {
          font-family: 'Geist Mono', 'JetBrains Mono', monospace;
          font-size: 10px;
        }
        .context-breakdown-pct {
          font-family: 'Geist Mono', 'JetBrains Mono', monospace;
          font-size: 10px;
          color: var(--text-muted);
        }
        .session-cost-value {
          font-family: 'Geist Mono', 'JetBrains Mono', monospace;
          font-size: 12px;
          font-weight: 600;
          color: var(--text);
        }
        .effort-btn {
          font-size: 11px;
          padding: 3px 8px;
          border: 1px solid transparent;
          transition: all 0.15s;
        }
        .effort-btn:hover {
          border-color: var(--border-subtle);
        }
        .effort-label {
          font-size: 11px;
          font-family: 'Geist Mono', 'JetBrains Mono', monospace;
        }
        .override-dot { width: 4px; height: 4px; border-radius: 50%; background: currentColor; display: inline-block; margin-left: 2px; }
        .model-selector {
          position: relative;
        }
        .model-btn {
          font-size: 11px;
          padding: 3px 8px;
          border: 1px solid transparent;
          transition: all 0.15s;
        }
        .model-btn:hover {
          border-color: var(--border-subtle);
        }
        .model-label {
          font-size: 11px;
          font-family: 'Geist Mono', 'JetBrains Mono', monospace;
          font-weight: 600;
        }
        .model-dropdown {
          position: absolute;
          bottom: calc(100% + 8px);
          right: 0;
          min-width: 320px;
          background: var(--surface-3);
          border: 1px solid var(--border-subtle);
          border-radius: var(--radius-md);
          box-shadow: 0 -4px 16px rgba(0,0,0,0.3);
          z-index: 60;
          overflow: hidden;
        }
        .model-dropdown-header {
          padding: 10px 14px 6px;
          font-size: 11px;
          color: var(--text-muted);
        }
        .model-dropdown-item {
          display: flex;
          align-items: center;
          gap: 10px;
          width: 100%;
          padding: 10px 14px;
          background: none;
          border: none;
          cursor: pointer;
          text-align: left;
        }
        .model-dropdown-item:hover {
          background: var(--bg-hover);
        }
        .model-dropdown-item.active {
          background: rgba(255,255,255,0.03);
        }
        .model-dropdown-item-info {
          display: flex;
          flex-direction: column;
          gap: 2px;
          flex: 1;
          min-width: 0;
        }
        .model-dropdown-item-name {
          font-size: 13px;
          font-weight: 600;
          color: var(--text);
        }
        .model-recommended {
          font-weight: 400;
          color: var(--text-muted);
          margin-left: 6px;
          font-size: 12px;
        }
        .model-dropdown-item-desc {
          font-size: 11px;
          color: var(--text-muted);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .permission-btn {
          font-size: 11px;
          padding: 3px 8px;
          border: 1px solid transparent;
          transition: all 0.15s;
        }
        .permission-btn.bypass-active {
          color: var(--red);
          border-color: var(--red);
          background: rgba(227, 85, 53, 0.1);
        }
        .permission-btn.bypass-active:hover {
          background: rgba(227, 85, 53, 0.2);
        }
        .permission-label {
          font-size: 11px;
        }

        .send-btn {
          background: var(--accent);
          border: none;
          color: #000;
          cursor: pointer;
          padding: 6px;
          border-radius: var(--radius-sm);
          font-weight: 600;
          display: flex;
          align-items: center;
          justify-content: center;
          margin-left: 4px;
        }
        .send-btn:hover { background: var(--accent-hover); }
        .send-btn:disabled { opacity: 0.3; cursor: not-allowed; }
        .stop-btn {
          background: var(--red);
          color: #fff;
        }
        .stop-btn:hover { background: #ff6b4f; }

      `} />
    </div>
  );
}
