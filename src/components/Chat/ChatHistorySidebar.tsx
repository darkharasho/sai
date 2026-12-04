import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { Search, X, Plus, Pin } from 'lucide-react';
import { WorkspaceSquircle, StatusSlot } from '../shared/WorkspaceSquircle';
import SaiLogo from '../SaiLogo';
import { exportSessionAsMarkdown } from '../../sessions';
import { dbDeleteSession, dbPatchSessionMeta } from '../../chatDb';
import { readChatMessages } from '../../lib/chat/readChat';
import ChatHistoryContextMenu from './ChatHistoryContextMenu';
import type { ChatSession, AIProvider, PendingApproval } from '../../types';
import {
  buildPanelSections, lastUsed, formatElapsed, formatLastUsed, fromTag,
  type ChatLiveInfo, type InProgressItem, type LiveState,
} from './chatsPanelModel';
import { approveFromSidebar, canApproveFromSidebar } from '../../lib/chat/approveFromSidebar';
import { inferSessionProvider } from '../../lib/sessionProvider';
import { SharedStyle } from '../SharedStyle';

interface ChatHistorySidebarProps {
  sessions: ChatSession[];
  activeSessionId: string;
  aiProvider: AIProvider;
  onSelectSession: (id: string) => void;
  onNewChat: () => void;
  onUpdateSessions: (sessions: ChatSession[]) => void;
  projectPath: string;
  titleGeneratingIds?: Set<string>;
  streamingSessionIds?: Set<string>;
  awaitingSessionIds?: Set<string>;
  /** Sessions blocked on an AskUserQuestion answer or plan review. */
  questionSessionIds?: Set<string>;
  errorSessionIds?: Set<string>;
  /** Sessions whose backing Claude process has been reaped by the idle sweep.
   *  Renders the yellow squircle (matches the suspended-workspace pattern in
   *  TitleBar). */
  suspendedSessionIds?: Set<string>;
  /** Sessions currently in a scheduled-wakeup wait (waiting to resume).
   *  Takes precedence over suspendedSessionIds when both are present. */
  waitingSessionIds?: Set<string>;
  /** Chats whose backend session is still running (not suspended). They show
   *  the green dot and sit in the "Active" section with the open chat. */
  liveChatIds?: Set<string>;
  /** What each live chat is doing (turn start, latest step, question text), by session id. */
  live?: Map<string, ChatLiveInfo>;
  /** Pending tool approvals, by session id. */
  approvals?: Map<string, PendingApproval>;
  /** When a scheduled wakeup resumes (epoch ms), by session id. */
  waitResumeAt?: Map<string, number>;
}

const EMPTY_LIVE = new Map<string, ChatLiveInfo>();
const EMPTY_IDS = new Set<string>();
const EMPTY_APPROVALS = new Map<string, PendingApproval>();
const EMPTY_RESUME = new Map<string, number>();

const LIVE_COLOR: Record<LiveState, string> = {
  approval: '#f97316',
  question: '#60a5fa',
  working: '#d4a72c',
};

function formatResumeTime(ts: number): string {
  return new Date(ts)
    .toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    .replace(/\s?[AP]M$/i, '');
}

/** Extract a snippet around the first match, returning { before, match, after } */
function getMatchSnippet(text: string, query: string, contextChars = 30): { before: string; match: string; after: string } | null {
  if (!query) return null;
  const lower = text.toLowerCase();
  const idx = lower.indexOf(query.toLowerCase());
  if (idx === -1) return null;

  const matchText = text.slice(idx, idx + query.length);
  let start = Math.max(0, idx - contextChars);
  let end = Math.min(text.length, idx + query.length + contextChars);

  // Snap to word boundaries
  if (start > 0) {
    const spaceIdx = text.indexOf(' ', start);
    if (spaceIdx !== -1 && spaceIdx < idx) start = spaceIdx + 1;
  }
  if (end < text.length) {
    const spaceIdx = text.lastIndexOf(' ', end);
    if (spaceIdx > idx + query.length) end = spaceIdx;
  }

  const before = (start > 0 ? '...' : '') + text.slice(start, idx);
  const after = text.slice(idx + query.length, end) + (end < text.length ? '...' : '');
  return { before, match: matchText, after };
}

export default function ChatHistorySidebar({
  sessions,
  activeSessionId,
  aiProvider,
  onSelectSession,
  onNewChat,
  onUpdateSessions,
  projectPath,
  titleGeneratingIds,
  streamingSessionIds = new Set<string>(),
  awaitingSessionIds = new Set<string>(),
  questionSessionIds = new Set<string>(),
  errorSessionIds = new Set<string>(),
  suspendedSessionIds = new Set<string>(),
  waitingSessionIds = new Set<string>(),
  liveChatIds = EMPTY_IDS,
  live = EMPTY_LIVE,
  approvals = EMPTY_APPROVALS,
  waitResumeAt = EMPTY_RESUME,
}: ChatHistorySidebarProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; sessionId: string } | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const renameRef = useRef<HTMLInputElement>(null);
  const [searchCache, setSearchCache] = useState<Map<string, { raw: string; lower: string }>>(new Map());

  // Debounce search input
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(searchQuery), 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Focus rename input when editing
  useEffect(() => {
    if (renamingId && renameRef.current) {
      renameRef.current.focus();
      renameRef.current.select();
    }
  }, [renamingId]);

  // Filter sessions by provider
  const providerSessions = useMemo(
    () => sessions.filter(s => inferSessionProvider(s) === aiProvider),
    [sessions, aiProvider]
  );

  // Build search cache asynchronously
  useEffect(() => {
    if (!debouncedQuery) return;
    let cancelled = false;
    (async () => {
      // We'll load all sessions and merge in the setter to avoid stale closure
      const toLoad = providerSessions;
      const newEntries = new Map<string, { raw: string; lower: string }>();
      for (const session of toLoad) {
        if (cancelled) return;
        // Content lives in the durable log (IndexedDB is only a mirror).
        const messages = await readChatMessages(session.id).catch(() => []);
        const raw = messages.map(m => m.content).join(' ');
        newEntries.set(session.id, { raw, lower: raw.toLowerCase() });
      }
      if (!cancelled) setSearchCache(prev => {
        const merged = new Map(prev);
        for (const [id, entry] of newEntries) {
          merged.set(id, entry);
        }
        return merged;
      });
    })();
    return () => { cancelled = true; };
  }, [debouncedQuery, providerSessions]);

  const getSearchContent = useCallback((sessionId: string): string => {
    return searchCache.get(sessionId)?.lower || '';
  }, [searchCache]);

  const getRawSearchContent = useCallback((sessionId: string): string => {
    return searchCache.get(sessionId)?.raw || '';
  }, [searchCache]);

  // Filter by search query
  const filteredSessions = useMemo(() => {
    if (!debouncedQuery.trim()) return providerSessions;
    const q = debouncedQuery.toLowerCase();
    return providerSessions.filter(s => {
      if (s.title.toLowerCase().includes(q)) return true;
      return getSearchContent(s.id).includes(q);
    });
  }, [providerSessions, debouncedQuery, getSearchContent]);

  const isSearching = debouncedQuery.trim().length > 0;
  const [now, setNow] = useState(() => Date.now());
  const [olderOpen, setOlderOpen] = useState(false);
  // Keyed by the approval (toolUseId), so a chat's next approval starts fresh.
  const [approvingKey, setApprovingKey] = useState<string | null>(null);

  // Green dot ⇔ Active section: running sessions plus the open chat.
  const activeIds = useMemo(() => {
    const ids = new Set(liveChatIds);
    for (const id of suspendedSessionIds) ids.delete(id);
    if (activeSessionId) ids.add(activeSessionId);
    return ids;
  }, [liveChatIds, suspendedSessionIds, activeSessionId]);

  const sections = useMemo(() => buildPanelSections({
    sessions: providerSessions,
    streaming: streamingSessionIds,
    awaiting: awaitingSessionIds,
    question: questionSessionIds,
    live,
    now,
    activeIds,
  }), [providerSessions, streamingSessionIds, awaitingSessionIds, questionSessionIds, live, now, activeIds]);

  // Elapsed "Working · 2m" ticks every second while anything is live; the
  // relative times in Recent only need a slow refresh.
  const hasLive = sections.inProgress.length > 0;
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), hasLive ? 1000 : 30_000);
    return () => clearInterval(t);
  }, [hasLive]);

  const handleAllow = async (e: React.MouseEvent, sessionId: string, approval: PendingApproval) => {
    e.stopPropagation();
    const key = approval.toolUseId;
    setApprovingKey(key);
    await approveFromSidebar(sessionId, approval);
    // Success clears the approval upstream and the card moves on; on failure
    // the button comes back so it can be retried (or the chat opened).
    setApprovingKey(cur => (cur === key ? null : cur));
  };

  // Get a search snippet for the session when searching
  const getSearchSnippet = useCallback((sessionId: string): { before: string; match: string; after: string } | null => {
    if (!debouncedQuery.trim()) return null;
    // Try title first
    const session = providerSessions.find(s => s.id === sessionId);
    if (session) {
      const titleSnippet = getMatchSnippet(session.title, debouncedQuery);
      if (titleSnippet) return titleSnippet;
    }
    // Try message content
    const raw = getRawSearchContent(sessionId);
    return getMatchSnippet(raw, debouncedQuery);
  }, [debouncedQuery, providerSessions, getRawSearchContent]);

  const handleContextMenu = (e: React.MouseEvent, sessionId: string) => {
    e.preventDefault();
    setContextMenu({ x: e.clientX, y: e.clientY, sessionId });
  };

  const handleContextAction = (action: string) => {
    if (!contextMenu) return;
    const { sessionId } = contextMenu;

    switch (action) {
      case 'rename': {
        const session = sessions.find(s => s.id === sessionId);
        setRenamingId(sessionId);
        setRenameValue(session?.title || '');
        break;
      }
      case 'pin': {
        const toggled = sessions.map(s =>
          s.id === sessionId ? { ...s, pinned: !s.pinned } : s
        );
        onUpdateSessions(toggled);
        const session = toggled.find(s => s.id === sessionId);
        if (session) {
          // Meta-only patch: list rows are messageless, so a full
          // dbSaveSession here would overwrite the persisted messages
          // with an empty array.
          dbPatchSessionMeta(projectPath, sessionId, { pinned: session.pinned }).catch(() => {});
        }
        break;
      }
      case 'export': {
        const session = sessions.find(s => s.id === sessionId);
        if (session) {
          readChatMessages(sessionId).then(messages => {
            const md = exportSessionAsMarkdown(session.title || 'Untitled', messages);
            const blob = new Blob([md], { type: 'text/markdown' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `${session.title || 'chat'}.md`;
            a.click();
            URL.revokeObjectURL(url);
          });
        }
        break;
      }
      case 'delete': {
        const updated = sessions.filter(s => s.id !== sessionId);
        onUpdateSessions(updated);
        try { window.sai.claudeStop?.(projectPath, sessionId); } catch {}
        dbDeleteSession(sessionId).catch(() => {});
        break;
      }
    }
    setContextMenu(null);
  };

  const handleRenameSubmit = (sessionId: string) => {
    if (renameValue.trim()) {
      const title = renameValue.trim();
      const updated = sessions.map(s =>
        s.id === sessionId ? { ...s, title, titleEdited: true } : s
      );
      onUpdateSessions(updated);
      // Meta-only patch — see the pin handler for why a full save is unsafe.
      dbPatchSessionMeta(projectPath, sessionId, { title, titleEdited: true }).catch(() => {});
    }
    setRenamingId(null);
  };

  const statusFor = (session: ChatSession) => {
    const isRunning = streamingSessionIds.has(session.id);
    const isAwaiting = awaitingSessionIds.has(session.id);
    const isQuestion = questionSessionIds.has(session.id);
    const isError = errorSessionIds.has(session.id);
    const isSuspended = suspendedSessionIds.has(session.id);
    const isWaiting = waitingSessionIds.has(session.id);
    const isActive = session.id === activeSessionId;
    const isLive = liveChatIds.has(session.id);
    const isUnread = !isActive && session.updatedAt > (session.lastViewedAt ?? session.updatedAt);
    // Priority: blocked-on-you states first, then live activity, then passive markers.
    const state = isAwaiting ? 'approval'
      : isQuestion ? 'question'
      : isRunning ? 'busy'
      : isError ? 'error'
      : isWaiting ? 'waiting'
      : isUnread ? 'done'
      : isSuspended ? 'suspended'
      : isActive || isLive ? 'alive'
      : 'inactive';
    const title = isAwaiting ? 'Approval needed'
      : isQuestion ? 'Waiting for your answer'
      : isRunning ? 'Working...'
      : isError ? 'Last turn ended in an error'
      : isWaiting ? 'Waiting to resume — Claude scheduled a wakeup'
      : isUnread ? 'Response complete'
      : isSuspended ? 'Suspended after 30 min idle — send a message to resume'
      : undefined;
    const testState = state === 'approval' ? 'awaiting' : state;
    const testId = state === 'inactive' ? undefined : `sidebar-status-${session.id}-${testState}`;
    return { state, title, testId, isUnread, isWaiting } as const;
  };

  const renderRename = (session: ChatSession) => (
    <input
      ref={renameRef}
      className="chat-history-rename-input"
      value={renameValue}
      onChange={e => setRenameValue(e.target.value)}
      onBlur={() => handleRenameSubmit(session.id)}
      onKeyDown={e => {
        if (e.key === 'Enter') handleRenameSubmit(session.id);
        if (e.key === 'Escape') setRenamingId(null);
      }}
      onClick={e => e.stopPropagation()}
    />
  );

  const titleSpinner = (session: ChatSession) => titleGeneratingIds?.has(session.id) && (
    <SaiLogo mode="scanner" size={12} className="chat-history-title-spinner" ariaLabel="Generating title" />
  );

  const renderLiveCard = (item: InProgressItem) => {
    const { session, state } = item;
    const status = statusFor(session);
    const approval = state === 'approval' ? approvals.get(session.id) : undefined;
    const detail = state === 'approval'
      ? (approval ? (approval.command || approval.description || approval.toolName) : null)
      : state === 'question' ? (item.detail ?? 'Waiting for your answer')
      : item.detail;
    const label = state === 'approval' ? 'Needs approval'
      : state === 'question' ? 'Asked you'
      : item.startedAt !== undefined ? `Working · ${formatElapsed(now - item.startedAt)}` : 'Working';
    const isCurrent = session.id === activeSessionId;
    return (
      <div
        key={session.id}
        className={`chat-live-card chat-live-${state}${isCurrent ? ' history-card-active' : ''}`}
        style={{ ['--c' as string]: LIVE_COLOR[state] } as React.CSSProperties}
        onClick={() => onSelectSession(session.id)}
        onContextMenu={e => handleContextMenu(e, session.id)}
      >
        {renamingId === session.id ? renderRename(session) : (
          <>
            <div className="chat-live-head">
              <span className="chat-live-title">{session.title || 'Untitled'}</span>
              {titleSpinner(session)}
              <span className="chat-live-chip" data-testid={status.testId} title={status.title}>{label}</span>
            </div>
            {detail && <div className="chat-live-detail" title={detail}>{detail}</div>}
            {state === 'approval' && (
              <div className="chat-live-actions">
                {approval && canApproveFromSidebar(approval) && (
                  <button
                    className="chat-live-btn chat-live-allow"
                    disabled={approvingKey === approval.toolUseId}
                    onClick={e => handleAllow(e, session.id, approval)}
                  >Allow</button>
                )}
                <button
                  className="chat-live-btn"
                  onClick={e => { e.stopPropagation(); onSelectSession(session.id); }}
                >Open</button>
              </div>
            )}
            {state === 'working' && <div className="chat-live-bar" />}
          </>
        )}
      </div>
    );
  };

  const renderRow = (session: ChatSession, searching = false) => {
    const status = statusFor(session);
    const resumeAt = status.isWaiting ? waitResumeAt.get(session.id) : undefined;
    const tag = fromTag(session);
    const snippet = searching ? getSearchSnippet(session.id) : null;
    return (
      <div
        key={session.id}
        className={`chat-row${session.id === activeSessionId ? ' history-card-active' : ''}`}
        onClick={() => onSelectSession(session.id)}
        onContextMenu={e => handleContextMenu(e, session.id)}
      >
        {renamingId === session.id ? renderRename(session) : (
          <>
            <div className="chat-row-main">
              <StatusSlot>
                {status.state !== 'inactive' && (
                  <WorkspaceSquircle state={status.state} title={status.title} data-testid={status.testId} />
                )}
              </StatusSlot>
              <span className={`chat-row-title${status.isUnread ? ' unread' : ''}`}>{session.title || 'Untitled'}</span>
              {tag && <span className="chat-row-from">{tag}</span>}
              {titleSpinner(session)}
              <span className="chat-row-when">
                {resumeAt !== undefined ? `resumes ${formatResumeTime(resumeAt)}` : formatLastUsed(lastUsed(session), now)}
              </span>
            </div>
            {snippet && (
              <div className="chat-history-card-preview">
                {snippet.before}<mark className="chat-history-match">{snippet.match}</mark>{snippet.after}
              </div>
            )}
          </>
        )}
      </div>
    );
  };

  return (
    <div className="chat-history-sidebar sidebar-mount">
      {/* Search bar */}
      <div className="chat-history-search">
        <Search size={12} className="chat-history-search-icon" />
        <input
          type="text"
          placeholder="Search conversations..."
          value={searchQuery}
          onChange={e => setSearchQuery(e.target.value)}
          className="chat-history-search-input"
        />
        {searchQuery && (
          <button className="chat-history-search-clear" onClick={() => setSearchQuery('')}>
            <X size={12} />
          </button>
        )}
      </div>

      {/* New Chat button */}
      <button className="chat-history-new-btn" onClick={onNewChat}>
        <Plus size={14} />
        New Chat
      </button>

      {/* Session list */}
      <div className="chat-history-list">
        {filteredSessions.length === 0 ? (
          <div className="chat-history-empty">
            {debouncedQuery
              ? <SaiLogo mode="static" size={44} className="sai-fallen" ariaLabel="" />
              : <SaiLogo mode="idle" size={44} ariaLabel="" />}
            <span>{debouncedQuery ? 'No matching conversations' : 'No conversations yet'}</span>
          </div>
        ) : (
          <>
            {isSearching ? (
              <>
                <div className="chat-history-group-label">Results</div>
                {filteredSessions.map(s => renderRow(s, true))}
              </>
            ) : (
              <>
                {sections.inProgress.length > 0 && (
                  <>
                    <div className="chat-history-group-label chat-section-label">
                      In progress <span className="chat-section-count">{sections.inProgress.length}</span>
                    </div>
                    <div className="chat-live-list">
                      {sections.inProgress.map(renderLiveCard)}
                    </div>
                  </>
                )}
                {sections.active.length > 0 && (
                  <>
                    <div className="chat-history-group-label">Active</div>
                    {sections.active.map(s => renderRow(s))}
                  </>
                )}
                {sections.pinned.length > 0 && (
                  <>
                    <div className="chat-history-group-label"><Pin size={10} />Pinned</div>
                    {sections.pinned.map(s => renderRow(s))}
                  </>
                )}
                {sections.recent.length > 0 && (
                  <>
                    <div className="chat-history-group-label">Recent</div>
                    {sections.recent.map(s => renderRow(s))}
                  </>
                )}
                {sections.older.length > 0 && (
                  <>
                    <button className="chat-older-toggle" onClick={() => setOlderOpen(o => !o)}>
                      <span className={`chat-older-caret${olderOpen ? ' open' : ''}`}>▸</span>
                      {`Older · ${sections.older.length} chats`}
                    </button>
                    {olderOpen && sections.older.map(s => renderRow(s))}
                  </>
                )}
              </>
            )}
          </>
        )}
      </div>

      {/* Context menu */}
      {contextMenu && (
        <ChatHistoryContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          pinned={sessions.find(s => s.id === contextMenu.sessionId)?.pinned || false}
          onAction={handleContextAction}
          onClose={() => setContextMenu(null)}
        />
      )}

      <SharedStyle css={`
        .chat-history-sidebar {
          width: var(--sidebar-width);
          background: var(--surface-1);
          border-right: 1px solid var(--border-subtle);
          display: flex;
          flex-direction: column;
          flex-shrink: 0;
          overflow: hidden;
        }
        .chat-history-search {
          padding: 8px 10px;
          border-bottom: 1px solid var(--border-hairline);
          display: flex;
          align-items: center;
          gap: 6px;
          position: relative;
        }
        .chat-history-search-icon {
          color: var(--text-muted);
          flex-shrink: 0;
        }
        .chat-history-search-input {
          flex: 1;
          background: none;
          border: none;
          color: var(--text);
          font-size: 12px;
          font-family: inherit;
          outline: none;
        }
        .chat-history-search-input::placeholder {
          color: var(--text-muted);
        }
        .chat-history-search-clear {
          background: none;
          border: none;
          color: var(--text-muted);
          cursor: pointer;
          padding: 2px;
          display: flex;
        }
        .chat-history-search-clear:hover {
          color: var(--text);
        }
        .chat-history-new-btn {
          margin: 6px 10px;
          padding: 5px 10px;
          background: var(--surface-4);
          border: 1px solid var(--border-subtle);
          border-radius: var(--radius-sm);
          color: var(--text);
          cursor: pointer;
          font-size: 12px;
          display: flex;
          align-items: center;
          gap: 6px;
          font-family: inherit;
          transition: background 0.15s;
        }
        .chat-history-new-btn:hover {
          background: var(--surface-3);
        }
        .chat-history-list {
          flex: 1;
          overflow-y: auto;
          padding: 4px 0;
        }
        .chat-history-empty {
          padding: 32px 16px;
          text-align: center;
          color: var(--text-muted);
          font-size: 12px;
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 14px;
        }
        .chat-history-group-label {
          padding: var(--sp-2) var(--sp-3) var(--sp-1);
          font-size: var(--text-xs);
          font-weight: 600;
          text-transform: uppercase;
          letter-spacing: 0.06em;
          color: var(--text-secondary);
          display: flex;
          align-items: center;
          gap: 4px;
        }
        .chat-section-label {
          justify-content: space-between;
        }
        .chat-section-count {
          background: var(--surface-4);
          border-radius: 8px;
          padding: 0 6px;
          font-size: 10px;
          letter-spacing: 0;
          color: var(--text-secondary);
        }
        .chat-live-list {
          display: flex;
          flex-direction: column;
          gap: 5px;
          margin: 0 6px 6px;
        }
        .chat-live-card {
          position: relative;
          overflow: hidden;
          padding: 7px 9px 8px 12px;
          border-radius: 7px;
          background: var(--surface-3);
          border: 1px solid var(--border-subtle);
          cursor: pointer;
          transition: background 0.15s;
        }
        .chat-live-card::before {
          content: '';
          position: absolute;
          left: 0; top: 0; bottom: 0;
          width: 3px;
          background: var(--c);
        }
        .chat-live-card:hover { background: var(--surface-4); }
        .chat-live-card.history-card-active {
          box-shadow: inset 0 0 0 1px var(--accent);
        }
        .chat-live-head {
          display: flex;
          align-items: center;
          gap: 6px;
          min-width: 0;
        }
        .chat-live-title {
          flex: 1;
          min-width: 0;
          font-weight: 500;
          font-size: 13px;
          color: var(--text);
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .chat-live-chip {
          flex-shrink: 0;
          font-size: 10.5px;
          font-weight: 600;
          padding: 1px 7px;
          border-radius: 10px;
          color: var(--c);
          background: color-mix(in srgb, var(--c) 16%, transparent);
          white-space: nowrap;
          font-variant-numeric: tabular-nums;
        }
        .chat-live-detail {
          margin-top: 3px;
          font-size: 11.5px;
          color: var(--text-muted);
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .chat-live-actions {
          display: flex;
          gap: 6px;
          margin-top: 6px;
        }
        .chat-live-btn {
          font: inherit;
          font-size: 11px;
          padding: 2px 9px;
          border-radius: 5px;
          background: var(--surface-4);
          border: 1px solid var(--border-subtle);
          color: var(--text);
          cursor: pointer;
        }
        .chat-live-btn:hover { background: var(--surface-2); }
        .chat-live-allow {
          background: #f97316;
          border-color: #f97316;
          color: #1a1000;
          font-weight: 600;
        }
        .chat-live-allow:hover { background: #fb8a3c; }
        .chat-live-allow:disabled { opacity: 0.55; cursor: default; }
        .chat-live-bar {
          position: absolute;
          left: 3px; right: 0; bottom: 0;
          height: 2px;
          background: linear-gradient(90deg, transparent, var(--c), transparent);
          background-size: 40% 100%;
          background-repeat: no-repeat;
          animation: chat-live-sweep 1.6s linear infinite;
        }
        @keyframes chat-live-sweep {
          from { background-position: -40% 0; }
          to { background-position: 140% 0; }
        }
        @media (prefers-reduced-motion: reduce) {
          .chat-live-bar { animation: none; background-size: 100% 100%; opacity: 0.5; }
        }
        .chat-row {
          padding: 5px 8px;
          margin: 0 6px;
          border-radius: 6px;
          cursor: pointer;
          transition: background 0.15s;
        }
        .chat-row:hover { background: var(--surface-4); }
        .chat-row.history-card-active {
          background: rgba(var(--accent-rgb), 0.12);
          box-shadow: inset 2px 0 0 var(--accent);
        }
        .chat-row.history-card-active:hover { background: rgba(var(--accent-rgb), 0.18); }
        .chat-row-main {
          display: flex;
          align-items: center;
          gap: 6px;
          min-width: 0;
        }
        .chat-row-title {
          flex: 0 1 auto;
          min-width: 0;
          font-size: 13px;
          color: var(--text-secondary);
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .chat-row.history-card-active .chat-row-title { color: var(--text); }
        .chat-row-title.unread {
          color: var(--text);
          font-weight: 600;
        }
        .chat-row-from {
          flex: none;
          white-space: nowrap;
          font-size: 10px;
          color: var(--text-muted);
          background: var(--surface-4);
          border-radius: 4px;
          padding: 0 5px;
        }
        .chat-row-when {
          margin-left: auto;
          padding-left: 6px;
          flex-shrink: 0;
          font-size: 11px;
          color: var(--text-muted);
          white-space: nowrap;
        }
        .chat-row .chat-history-card-preview {
          margin: 2px 0 0 22px;
        }
        .chat-older-toggle {
          display: flex;
          align-items: center;
          gap: 6px;
          width: calc(100% - 12px);
          margin: 6px 6px 2px;
          padding: 5px 8px;
          background: none;
          border: none;
          border-radius: 6px;
          color: var(--text-muted);
          font: inherit;
          font-size: 11.5px;
          cursor: pointer;
          text-align: left;
        }
        .chat-older-toggle:hover { background: var(--surface-4); color: var(--text-secondary); }
        .chat-older-caret { display: inline-block; transition: transform 0.15s; }
        .chat-older-caret.open { transform: rotate(90deg); }
        .chat-history-card-preview {
          font-size: 11px;
          color: var(--text-muted);
          line-height: 1.4;
          margin-bottom: 4px;
          overflow: hidden;
          display: -webkit-box;
          -webkit-line-clamp: 2;
          -webkit-box-orient: vertical;
        }
        .chat-history-rename-input {
          width: 100%;
          background: var(--surface-2);
          border: 1px solid var(--accent);
          border-radius: 4px;
          padding: 4px 8px;
          color: var(--text);
          font-size: 13px;
          font-family: inherit;
          outline: none;
        }
        .chat-history-title-spinner {
          flex-shrink: 0;
        }
        .chat-history-match {
          background: rgba(199, 145, 12, 0.3);
          color: var(--accent);
          border-radius: 2px;
          padding: 0 1px;
        }
      `} />
    </div>
  );
}
