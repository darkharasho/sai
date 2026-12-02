import type { ChatSession } from '../../types';

/**
 * Pure layout for the chats panel: which chats sit in "In progress" (working
 * or waiting on you), which are "Active" (running backend sessions plus the
 * open chat, when not in progress — the green status), which are pinned, which are recent by last use, and
 * which fold into "Older".
 */

export type LiveState = 'approval' | 'question' | 'working';

/** What a chat is doing right now, tracked by App from its message stream. */
export interface ChatLiveInfo {
  startedAt?: number;
  activity?: string | null;
  question?: string | null;
}

export interface PanelInput {
  sessions: ChatSession[];
  streaming: Set<string>;
  awaiting: Set<string>;
  question: Set<string>;
  live: Map<string, ChatLiveInfo>;
  now: number;
  /** Chats with a running backend session, plus the open chat (the green dot).
   *  They get their own "Active" section unless they're in progress. */
  activeIds?: ReadonlySet<string>;
}

export interface InProgressItem {
  session: ChatSession;
  state: LiveState;
  startedAt?: number;
  detail: string | null;
}

export interface PanelSections {
  inProgress: InProgressItem[];
  active: ChatSession[];
  pinned: ChatSession[];
  recent: ChatSession[];
  older: ChatSession[];
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const OLDER_AFTER = 7 * DAY;

export function lastUsed(s: ChatSession): number {
  return s.updatedAt || s.createdAt;
}

const STATE_RANK: Record<LiveState, number> = { approval: 0, question: 1, working: 2 };

export function buildPanelSections({ sessions, streaming, awaiting, question, live, now, activeIds }: PanelInput): PanelSections {
  const inProgress: InProgressItem[] = [];
  const active: ChatSession[] = [];
  const pinned: ChatSession[] = [];
  const recent: ChatSession[] = [];
  const older: ChatSession[] = [];

  for (const session of sessions) {
    const info = live.get(session.id);
    const state: LiveState | null = awaiting.has(session.id) ? 'approval'
      : question.has(session.id) ? 'question'
      : streaming.has(session.id) ? 'working'
      : null;
    if (state) {
      inProgress.push({
        session,
        state,
        startedAt: info?.startedAt,
        detail: state === 'question' ? info?.question ?? null
          : state === 'working' ? info?.activity ?? null
          : null,
      });
    } else if (activeIds?.has(session.id)) {
      active.push(session);
    } else if (session.pinned) {
      pinned.push(session);
    } else if (now - lastUsed(session) > OLDER_AFTER) {
      older.push(session);
    } else {
      recent.push(session);
    }
  }

  inProgress.sort((a, b) =>
    STATE_RANK[a.state] - STATE_RANK[b.state]
    || (a.startedAt ?? Infinity) - (b.startedAt ?? Infinity));
  const byUse = (a: ChatSession, b: ChatSession) => lastUsed(b) - lastUsed(a);
  pinned.sort(byUse);
  recent.sort(byUse);
  older.sort(byUse);
  return { inProgress, active, pinned, recent, older };
}

export function formatElapsed(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  return `${Math.floor(min / 60)}h ${min % 60}m`;
}

function startOfDay(ts: number): number {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function shortDate(ts: number): string {
  return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function formatLastUsed(ts: number, now: number): string {
  const ago = now - ts;
  if (ago < 60_000) return 'now';
  if (ago < HOUR) return `${Math.floor(ago / 60_000)}m`;
  const days = Math.round((startOfDay(now) - startOfDay(ts)) / DAY);
  if (days <= 0) return `${Math.floor(ago / HOUR)}h`;
  if (days === 1) return 'Yesterday';
  if (days < 7) return new Date(ts).toLocaleDateString('en-US', { weekday: 'short' });
  return shortDate(ts);
}

/** "from Nov 18" for a thread picked up well after it started. */
export function fromTag(s: ChatSession): string | null {
  return lastUsed(s) - s.createdAt > DAY ? `from ${shortDate(s.createdAt)}` : null;
}

const MAX_COMMAND = 60;

function baseName(p: unknown): string {
  const str = typeof p === 'string' ? p : '';
  return str.split(/[\\/]/).filter(Boolean).pop() ?? '';
}

/** One-line description of a tool step for the activity line. */
export function describeTool(name: string, input: unknown): string {
  const inp = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  switch (name) {
    case 'Edit': case 'MultiEdit': case 'NotebookEdit':
      return `Editing ${baseName(inp.file_path ?? inp.notebook_path)}`.trimEnd();
    case 'Write':
      return `Writing ${baseName(inp.file_path)}`.trimEnd();
    case 'Read':
      return `Reading ${baseName(inp.file_path)}`.trimEnd();
    case 'Bash': {
      const cmd = typeof inp.command === 'string' ? inp.command.replace(/\s+/g, ' ').trim() : '';
      const short = cmd.length > MAX_COMMAND ? `${cmd.slice(0, MAX_COMMAND - 1)}…` : cmd;
      return `Running ${short}`.trimEnd();
    }
    case 'Grep': case 'Glob':
      return 'Searching';
    case 'Agent': case 'Task':
      return 'Running a subagent';
    case 'WebFetch': case 'WebSearch':
      return 'Browsing the web';
    default:
      return `Using ${name}`;
  }
}
