import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent, act, screen } from '@testing-library/react';
import ChatHistorySidebar from '../../../../src/components/Chat/ChatHistorySidebar';
import type { ChatSession } from '../../../../src/types';
import { createMockChatlog } from '../../../helpers/chatlogMock';

vi.mock('../../../../src/chatDb', () => ({
  dbGetMessages: vi.fn().mockResolvedValue([]),
  dbDeleteSession: vi.fn().mockResolvedValue(undefined),
  dbSaveSession: vi.fn().mockResolvedValue(undefined),
  dbPatchSessionMeta: vi.fn().mockResolvedValue(undefined),
  dbGetSessions: vi.fn().mockResolvedValue([]),
}));

import { dbSaveSession, dbPatchSessionMeta, dbDeleteSession } from '../../../../src/chatDb';

function makeSession(overrides: Partial<ChatSession> = {}): ChatSession {
  const now = Date.now();
  return {
    id: crypto.randomUUID(),
    title: 'Test session',
    messages: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('ChatHistorySidebar', () => {
  const defaultProps = {
    sessions: [] as ChatSession[],
    activeSessionId: '',
    aiProvider: 'claude' as const,
    onSelectSession: vi.fn(),
    onNewChat: vi.fn(),
    onUpdateSessions: vi.fn(),
    projectPath: '/test/project',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('renders without crashing', () => {
    const { container } = render(<ChatHistorySidebar {...defaultProps} />);
    expect(container.firstChild).toBeTruthy();
  });

  it('renders search input', () => {
    const { container } = render(<ChatHistorySidebar {...defaultProps} />);
    expect(container.querySelector('input[placeholder*="Search"]')).toBeTruthy();
  });

  it('renders New Chat button', () => {
    const { getByText } = render(<ChatHistorySidebar {...defaultProps} />);
    expect(getByText('New Chat')).toBeTruthy();
  });

  it('calls onNewChat when New Chat button is clicked', () => {
    const onNewChat = vi.fn();
    const { getByText } = render(<ChatHistorySidebar {...defaultProps} onNewChat={onNewChat} />);
    fireEvent.click(getByText('New Chat'));
    expect(onNewChat).toHaveBeenCalled();
  });

  it('shows "No conversations yet" when sessions list is empty', () => {
    const { getByText } = render(<ChatHistorySidebar {...defaultProps} />);
    expect(getByText('No conversations yet')).toBeTruthy();
  });

  it('renders session cards for provided sessions', () => {
    const sessions = [
      makeSession({ title: 'First chat' }),
      makeSession({ title: 'Second chat' }),
    ];
    const { getByText } = render(<ChatHistorySidebar {...defaultProps} sessions={sessions} />);
    expect(getByText('First chat')).toBeTruthy();
    expect(getByText('Second chat')).toBeTruthy();
  });

  it('highlights the active session', () => {
    const sessions = [makeSession({ title: 'Active one' })];
    const { container } = render(
      <ChatHistorySidebar {...defaultProps} sessions={sessions} activeSessionId={sessions[0].id} />
    );
    const activeCard = container.querySelector('.history-card-active');
    expect(activeCard).toBeTruthy();
  });

  it('calls onSelectSession when a session card is clicked', () => {
    const onSelectSession = vi.fn();
    const sessions = [makeSession({ title: 'Click me' })];
    const { getByText } = render(
      <ChatHistorySidebar {...defaultProps} sessions={sessions} onSelectSession={onSelectSession} />
    );
    fireEvent.click(getByText('Click me'));
    expect(onSelectSession).toHaveBeenCalledWith(sessions[0].id);
  });

  it('shows pinned section when pinned sessions exist', () => {
    const sessions = [makeSession({ title: 'Pinned one', pinned: true })];
    const { getByText } = render(<ChatHistorySidebar {...defaultProps} sessions={sessions} />);
    expect(getByText('Pinned')).toBeTruthy();
  });

  it('filters sessions by search query', async () => {
    const sessions = [
      makeSession({ id: 's1', title: 'Auth middleware' }),
      makeSession({ id: 's2', title: 'Border fix' }),
    ];

    const { container, getByText, queryByText } = render(
      <ChatHistorySidebar {...defaultProps} sessions={sessions} />
    );
    const input = container.querySelector('input')!;

    await act(async () => {
      fireEvent.change(input, { target: { value: 'auth' } });
      await new Promise(r => setTimeout(r, 350));
    });

    expect(getByText('Auth middleware')).toBeTruthy();
    expect(queryByText('Border fix')).toBeNull();
  });

  it('searches message content from the chat log, not the IndexedDB mirror', async () => {
    const chatlog = createMockChatlog();
    chatlog.seed('s1', [{ id: 'u1', role: 'user', content: 'how do I rotate the signing cert', timestamp: 1 }], { projectPath: '/test/project' });
    chatlog.append('s1', { type: 'assistant', message: { content: [{ type: 'text', text: 'use the kubeconfig reload' }] } });
    const prevSai = (window as any).sai;
    (window as any).sai = { ...prevSai, chatlog };
    try {
      const sessions = [
        makeSession({ id: 's1', title: 'Untitled one' }),
        makeSession({ id: 's2', title: 'Untitled two' }),
      ];
      const { container, getByText, queryByText } = render(
        <ChatHistorySidebar {...defaultProps} sessions={sessions} />
      );
      await act(async () => {
        fireEvent.change(container.querySelector('input')!, { target: { value: 'kubeconfig' } });
        await new Promise(r => setTimeout(r, 400));
      });
      expect(getByText('Untitled one')).toBeTruthy();
      expect(queryByText('Untitled two')).toBeNull();
      expect(chatlog.open).toHaveBeenCalledWith('s1', 0);
    } finally {
      (window as any).sai = prevSai;
    }
  });

  it('shows context menu on right-click', () => {
    const sessions = [makeSession({ title: 'Right-click me' })];
    const { getByText } = render(<ChatHistorySidebar {...defaultProps} sessions={sessions} />);
    fireEvent.contextMenu(getByText('Right-click me'));
    expect(getByText('Rename')).toBeTruthy();
  });

  it('renders running state on a streaming session', () => {
    const s = makeSession({ id: 'a' });
    render(<ChatHistorySidebar
      {...defaultProps}
      sessions={[s]}
      streamingSessionIds={new Set(['a'])}
    />);
    expect(screen.getByTestId('sidebar-status-a-busy')).toBeInTheDocument();
  });

  it('renders awaiting state on an approval-pending session', () => {
    const s = makeSession({ id: 'b' });
    render(<ChatHistorySidebar
      {...defaultProps}
      sessions={[s]}
      awaitingSessionIds={new Set(['b'])}
    />);
    expect(screen.getByTestId('sidebar-status-b-awaiting')).toBeInTheDocument();
  });

  it('renders error state on an errored session', () => {
    const s = makeSession({ id: 'c' });
    render(<ChatHistorySidebar
      {...defaultProps}
      sessions={[s]}
      errorSessionIds={new Set(['c'])}
    />);
    expect(screen.getByTestId('sidebar-status-c-error')).toBeInTheDocument();
  });

  it('renders suspended state on a session whose scope was reaped by the idle sweep', () => {
    const s = makeSession({ id: 'd' });
    render(<ChatHistorySidebar
      {...defaultProps}
      sessions={[s]}
      suspendedSessionIds={new Set(['d'])}
    />);
    expect(screen.getByTestId('sidebar-status-d-suspended')).toBeInTheDocument();
  });

  it('prefers higher-priority indicators over suspended', () => {
    // Busy spinner should win over suspended when both apply mid-resume
    const s = makeSession({ id: 'e' });
    render(<ChatHistorySidebar
      {...defaultProps}
      sessions={[s]}
      streamingSessionIds={new Set(['e'])}
      suspendedSessionIds={new Set(['e'])}
    />);
    expect(screen.getByTestId('sidebar-status-e-busy')).toBeInTheDocument();
    expect(screen.queryByTestId('sidebar-status-e-suspended')).not.toBeInTheDocument();
  });

  it('shows running chats green under Active, and leaves suspended ones out', () => {
    const live = makeSession({ id: 'live', title: 'Live one' });
    const idle = makeSession({ id: 'idle', title: 'Idle one' });
    const slept = makeSession({ id: 'slept', title: 'Slept one' });
    const { container } = render(<ChatHistorySidebar
      {...defaultProps}
      sessions={[live, idle, slept]}
      liveChatIds={new Set(['live', 'slept'])}
      suspendedSessionIds={new Set(['slept'])}
    />);
    expect(screen.getByTestId('sidebar-status-live-alive')).toBeInTheDocument();
    expect(screen.getByTestId('sidebar-status-slept-suspended')).toBeInTheDocument();
    const labels = [...container.querySelectorAll('.chat-history-group-label')];
    const activeLabel = labels.find(l => l.textContent === 'Active');
    expect(activeLabel).toBeTruthy();
    const after = (a: Node, b: Node) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    const nextLabel = labels[labels.indexOf(activeLabel!) + 1];
    const liveRow = screen.getByText('Live one');
    expect(after(activeLabel!, liveRow)).toBe(true);
    expect(nextLabel && after(liveRow, nextLabel)).toBe(true);
    // Not running → below the Active section.
    expect(after(nextLabel!, screen.getByText('Idle one'))).toBe(true);
    expect(after(nextLabel!, screen.getByText('Slept one'))).toBe(true);
  });

  const baseProps = defaultProps;

  it('marks a non-active session as unread when updatedAt > lastViewedAt', () => {
    const unread = makeSession({ id: 'u', updatedAt: Date.now(), lastViewedAt: Date.now() - 60_000 });
    render(<ChatHistorySidebar
      {...baseProps}
      activeSessionId="other"
      sessions={[unread]}
    />);
    expect(screen.getByTestId('sidebar-status-u-done')).toBeInTheDocument();
  });

  it('does not mark the active session as unread', () => {
    const unread = makeSession({ id: 'u', updatedAt: Date.now(), lastViewedAt: Date.now() - 60_000 });
    render(<ChatHistorySidebar
      {...baseProps}
      activeSessionId="u"
      sessions={[unread]}
    />);
    expect(screen.queryByTestId('sidebar-status-u-done')).not.toBeInTheDocument();
  });

  it('does not mark a viewed session as unread', () => {
    const viewed = makeSession({ id: 'v', updatedAt: Date.now() - 60_000, lastViewedAt: Date.now() });
    render(<ChatHistorySidebar
      {...baseProps}
      activeSessionId="other"
      sessions={[viewed]}
    />);
    expect(screen.queryByTestId('sidebar-status-v-done')).not.toBeInTheDocument();
  });

  it('renders question state on a session waiting for an answer', () => {
    const s = makeSession({ id: 'q' });
    render(<ChatHistorySidebar
      {...baseProps}
      sessions={[s]}
      questionSessionIds={new Set(['q'])}
    />);
    expect(screen.getByTestId('sidebar-status-q-question')).toBeInTheDocument();
  });

  it('renders waiting state on a session with a scheduled wakeup', () => {
    const s = makeSession({ id: 'w' });
    render(<ChatHistorySidebar
      {...baseProps}
      sessions={[s]}
      waitingSessionIds={new Set(['w'])}
    />);
    expect(screen.getByTestId('sidebar-status-w-waiting')).toBeInTheDocument();
  });

  it('pin persists via a meta patch, never a full save (which would wipe messages)', () => {
    // Regression: sidebar rows are messageless; dbSaveSession(row) rewrote the
    // messages store with [] and zeroed messageCount — silent history loss.
    const s = makeSession({ id: 'p', title: 'Pin me' });
    const { getByText } = render(<ChatHistorySidebar {...baseProps} sessions={[s]} />);
    fireEvent.contextMenu(getByText('Pin me'));
    fireEvent.click(screen.getByText('Pin to top'));
    expect(dbPatchSessionMeta).toHaveBeenCalledWith('/test/project', 'p', { pinned: true });
    expect(dbSaveSession).not.toHaveBeenCalled();
  });

  it('rename persists via a meta patch, never a full save', () => {
    const s = makeSession({ id: 'r', title: 'Old name' });
    const { getByText, container } = render(<ChatHistorySidebar {...baseProps} sessions={[s]} />);
    fireEvent.contextMenu(getByText('Old name'));
    fireEvent.click(screen.getByText('Rename'));
    const input = container.querySelector('.chat-history-rename-input')!;
    fireEvent.change(input, { target: { value: 'New name' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(dbPatchSessionMeta).toHaveBeenCalledWith('/test/project', 'r', { title: 'New name', titleEdited: true });
    expect(dbSaveSession).not.toHaveBeenCalled();
  });

  it('delete removes the session from the DB and stops its scope', () => {
    const claudeStop = vi.fn();
    (window as any).sai = { ...(window as any).sai, claudeStop };
    const s = makeSession({ id: 'd', title: 'Delete me' });
    const onUpdateSessions = vi.fn();
    const { getByText } = render(
      <ChatHistorySidebar {...baseProps} sessions={[s]} onUpdateSessions={onUpdateSessions} />
    );
    fireEvent.contextMenu(getByText('Delete me'));
    fireEvent.click(screen.getByText('Delete'));       // menu item → confirm step
    fireEvent.click(screen.getByText('Delete'));       // confirm button
    expect(onUpdateSessions).toHaveBeenCalledWith([]);
    expect(dbDeleteSession).toHaveBeenCalledWith('d');
    expect(claudeStop).toHaveBeenCalledWith('/test/project', 'd');
  });

  it('shows only sessions matching the active provider, inferring from session IDs for untagged sessions', () => {
    const claudeTagged = makeSession({ title: 'Claude tagged', aiProvider: 'claude' });
    const claudeInferred = makeSession({ title: 'Claude inferred', claudeSessionId: 'c-123' });
    const claudeDefault = makeSession({ title: 'Claude default' }); // no aiProvider, no sessionIds → infers claude
    const geminiTagged = makeSession({ title: 'Gemini tagged', aiProvider: 'gemini' });
    const geminiInferred = makeSession({ title: 'Gemini inferred', geminiSessionId: 'g-123' });

    const { getByText, queryByText } = render(
      <ChatHistorySidebar
        {...baseProps}
        aiProvider="claude"
        sessions={[claudeTagged, claudeInferred, claudeDefault, geminiTagged, geminiInferred]}
      />
    );

    // Claude sessions should be visible
    expect(getByText('Claude tagged')).toBeTruthy();
    expect(getByText('Claude inferred')).toBeTruthy();
    expect(getByText('Claude default')).toBeTruthy();

    // Gemini sessions must NOT appear when filtering for claude
    expect(queryByText('Gemini tagged')).toBeNull();
    expect(queryByText('Gemini inferred')).toBeNull();
  });

  describe('In progress + recent-by-use', () => {
    const NOW = Date.now();
    const H = 3_600_000;

    it('shows an In progress card with worded status', () => {
      const s = makeSession({ id: 'w1', title: 'Busy chat' });
      render(<ChatHistorySidebar {...defaultProps} sessions={[s]}
        streamingSessionIds={new Set(['w1'])}
        live={new Map([['w1', { startedAt: Date.now() - 125_000, activity: 'Editing a.ts' }]])} />);
      expect(screen.getByText('In progress')).toBeInTheDocument();
      expect(screen.getByText('Working · 2m')).toBeInTheDocument();
      expect(screen.getByText('Editing a.ts')).toBeInTheDocument();
      expect(screen.getByTestId('sidebar-status-w1-busy')).toBeInTheDocument();
    });

    it('approval card shows the command, Allow approves without selecting, Open selects', async () => {
      const command = vi.fn().mockResolvedValue({ ok: true });
      const prev = (window as any).sai;
      (window as any).sai = { ...prev, chatlog: { ...(prev?.chatlog ?? {}), command } };
      try {
        const onSelectSession = vi.fn();
        const s = makeSession({ id: 'a1', title: 'Needs ok' });
        render(<ChatHistorySidebar {...defaultProps} sessions={[s]} onSelectSession={onSelectSession}
          streamingSessionIds={new Set(['a1'])} awaitingSessionIds={new Set(['a1'])}
          approvals={new Map([['a1', { toolName: 'Bash', toolUseId: 't1', command: 'npm run x', description: '', input: {} } as any]])} />);
        expect(screen.getByText('Needs approval')).toBeInTheDocument();
        expect(screen.getByText('npm run x')).toBeInTheDocument();
        await act(async () => { fireEvent.click(screen.getByText('Allow')); });
        expect(command).toHaveBeenCalledWith(expect.objectContaining({ kind: 'approve', chatId: 'a1', toolUseId: 't1', approved: true }));
        expect(onSelectSession).not.toHaveBeenCalled();
        fireEvent.click(screen.getByText('Open'));
        expect(onSelectSession).toHaveBeenCalledWith('a1');
      } finally {
        (window as any).sai = prev;
      }
    });

    it('a failed Allow leaves the button usable', async () => {
      const command = vi.fn().mockResolvedValue({ ok: false });
      const prev = (window as any).sai;
      (window as any).sai = { ...prev, chatlog: { command } };
      try {
        const s = makeSession({ id: 'a2' });
        render(<ChatHistorySidebar {...defaultProps} sessions={[s]} awaitingSessionIds={new Set(['a2'])}
          approvals={new Map([['a2', { toolName: 'Bash', toolUseId: 't2', command: 'x', description: '', input: {} } as any]])} />);
        await act(async () => { fireEvent.click(screen.getByText('Allow')); });
        expect((screen.getByText('Allow') as HTMLButtonElement).disabled).toBe(false);
      } finally {
        (window as any).sai = prev;
      }
    });

    it('a later approval on the same chat gets a working Allow after one succeeded', async () => {
      const command = vi.fn().mockResolvedValue({ ok: true });
      const prev = (window as any).sai;
      (window as any).sai = { ...prev, chatlog: { command } };
      try {
        const s = makeSession({ id: 'a3' });
        const mkA = (id: string) => new Map([['a3', { toolName: 'Bash', toolUseId: id, command: 'x', description: '', input: {} } as any]]);
        const { rerender } = render(<ChatHistorySidebar {...defaultProps} sessions={[s]} awaitingSessionIds={new Set(['a3'])} approvals={mkA('t1')} />);
        await act(async () => { fireEvent.click(screen.getByText('Allow')); });
        rerender(<ChatHistorySidebar {...defaultProps} sessions={[s]} awaitingSessionIds={new Set()} approvals={new Map()} />);
        rerender(<ChatHistorySidebar {...defaultProps} sessions={[s]} awaitingSessionIds={new Set(['a3'])} approvals={mkA('t2')} />);
        expect((screen.getByText('Allow') as HTMLButtonElement).disabled).toBe(false);
      } finally {
        (window as any).sai = prev;
      }
    });

    it('a question card with no text says it is waiting for your answer', () => {
      const s = makeSession({ id: 'q2' });
      render(<ChatHistorySidebar {...defaultProps} sessions={[s]} questionSessionIds={new Set(['q2'])} />);
      expect(screen.getByText('Waiting for your answer')).toBeInTheDocument();
    });

    it('codex approval shows Open only', () => {
      const s = makeSession({ id: 'c1' });
      render(<ChatHistorySidebar {...defaultProps} sessions={[s]} awaitingSessionIds={new Set(['c1'])}
        approvals={new Map([['c1', { toolName: 'shell', toolUseId: 't', command: 'ls', description: '', input: {}, provider: 'codex' } as any]])} />);
      expect(screen.queryByText('Allow')).toBeNull();
      expect(screen.getByText('Open')).toBeInTheDocument();
    });

    it('question card shows the question text', () => {
      const s = makeSession({ id: 'q1' });
      render(<ChatHistorySidebar {...defaultProps} sessions={[s]} questionSessionIds={new Set(['q1'])}
        live={new Map([['q1', { question: 'Silent pushes or badge only?' }]])} />);
      expect(screen.getByText('Asked you')).toBeInTheDocument();
      expect(screen.getByText('Silent pushes or badge only?')).toBeInTheDocument();
    });

    it('recent orders by last use and tags old threads', () => {
      const old = makeSession({ id: 'x', title: 'Old thread', createdAt: NOW - 14 * 24 * H, updatedAt: NOW - H });
      const fresh = makeSession({ id: 'y', title: 'Fresh thread', createdAt: NOW - 2 * H, updatedAt: NOW - 2 * H });
      const { container } = render(<ChatHistorySidebar {...defaultProps} sessions={[fresh, old]} />);
      const titles = [...container.querySelectorAll('.chat-row-title')].map(e => e.textContent);
      expect(titles).toEqual(['Old thread', 'Fresh thread']);
      const tag = new Date(NOW - 14 * 24 * H).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      expect(screen.getByText(`from ${tag}`)).toBeInTheDocument();
    });

    it('older chats fold behind a toggle', () => {
      const s = makeSession({ id: 'o', title: 'Ancient', createdAt: NOW - 30 * 24 * H, updatedAt: NOW - 20 * 24 * H });
      render(<ChatHistorySidebar {...defaultProps} sessions={[s]} />);
      expect(screen.queryByText('Ancient')).toBeNull();
      fireEvent.click(screen.getByText('Older · 1 chats'));
      expect(screen.getByText('Ancient')).toBeInTheDocument();
    });

    it('search covers every section', async () => {
      const sessions = [
        makeSession({ id: 'l', title: 'match live' }),
        makeSession({ id: 'o', title: 'match old', createdAt: NOW - 30 * 24 * H, updatedAt: NOW - 20 * 24 * H }),
        makeSession({ id: 'p', title: 'match pinned', pinned: true }),
      ];
      const { container } = render(<ChatHistorySidebar {...defaultProps} sessions={sessions} streamingSessionIds={new Set(['l'])} />);
      await act(async () => {
        fireEvent.change(container.querySelector('input')!, { target: { value: 'match' } });
        await new Promise(r => setTimeout(r, 350));
      });
      expect(screen.getByText('Results')).toBeInTheDocument();
      for (const t of ['match live', 'match old', 'match pinned']) expect(screen.getAllByText((_, el) => el?.textContent === t).length).toBeGreaterThan(0);
    });

    it('scheduled wait shows resume time', () => {
      const at = NOW + 20 * 60_000;
      const s = makeSession({ id: 'z' });
      render(<ChatHistorySidebar {...defaultProps} sessions={[s]} waitingSessionIds={new Set(['z'])} waitResumeAt={new Map([['z', at]])} />);
      const hm = new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(/\s?[AP]M$/i, '');
      expect(screen.getByText(`resumes ${hm}`)).toBeInTheDocument();
    });

    it('no ACTIVE badge', () => {
      const s = makeSession({ id: 'cur' });
      render(<ChatHistorySidebar {...defaultProps} sessions={[s]} activeSessionId="cur" />);
      expect(screen.queryByText('ACTIVE')).toBeNull();
    });
  });
});
