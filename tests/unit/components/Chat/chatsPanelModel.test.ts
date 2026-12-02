import { describe, it, expect } from 'vitest';
import {
  buildPanelSections, lastUsed, formatElapsed, formatLastUsed, fromTag, describeTool,
  type ChatLiveInfo,
} from '../../../../src/components/Chat/chatsPanelModel';
import type { ChatSession } from '../../../../src/types';

const H = 3_600_000;
const D = 24 * H;
// Local Wed 2026-12-02 15:00
const NOW = new Date(2026, 11, 2, 15, 0, 0).getTime();

function s(id: string, over: Partial<ChatSession> = {}): ChatSession {
  return { id, title: id, messages: [], createdAt: NOW - H, updatedAt: NOW - H, ...over } as ChatSession;
}

function build(sessions: ChatSession[], opts: {
  streaming?: string[]; awaiting?: string[]; question?: string[]; live?: Record<string, ChatLiveInfo>;
  active?: string[];
} = {}) {
  return buildPanelSections({
    sessions,
    streaming: new Set(opts.streaming ?? []),
    awaiting: new Set(opts.awaiting ?? []),
    question: new Set(opts.question ?? []),
    live: new Map(Object.entries(opts.live ?? {})),
    now: NOW,
    activeIds: opts.active ? new Set(opts.active) : undefined,
  });
}

describe('buildPanelSections', () => {
  it('puts the open chat in Active, ahead of pinned/older', () => {
    const r = build([s('a', { pinned: true }), s('b'), s('old', { updatedAt: NOW - 30 * D })], { active: ['a'] });
    expect(r.active.map(x => x.id)).toEqual(['a']);
    expect(r.pinned).toEqual([]);
    expect(build([s('old', { updatedAt: NOW - 30 * D })], { active: ['old'] }).active.map(x => x.id)).toEqual(['old']);
  });

  it('lists every running chat in Active, keeping recency order', () => {
    const r = build([s('x', { updatedAt: NOW - 1000 }), s('y'), s('z', { updatedAt: NOW - 500 })], { active: ['x', 'z'] });
    expect(r.active.map(x => x.id).sort()).toEqual(['x', 'z']);
    expect(r.recent.map(x => x.id)).toEqual(['y']);
  });

  it('keeps the open chat in In progress while it is live', () => {
    const r = build([s('a')], { active: ['a'], streaming: ['a'] });
    expect(r.inProgress.map(i => i.session.id)).toEqual(['a']);
    expect(r.active).toEqual([]);
  });

  it('inProgress dedupes and prioritises', () => {
    const r = build([s('c'), s('d'), s('a'), s('b'), s('e')], {
      streaming: ['a', 'c', 'd'], awaiting: ['a'], question: ['b'],
      live: { c: { startedAt: 100 }, d: { startedAt: 50 } },
    });
    expect(r.inProgress.map(i => [i.session.id, i.state])).toEqual([
      ['a', 'approval'], ['b', 'question'], ['d', 'working'], ['c', 'working'],
    ]);
    const rest = [...r.recent, ...r.pinned, ...r.older].map(x => x.id);
    expect(rest).toEqual(['e']);
  });

  it('fills detail per state', () => {
    const r = build([s('a'), s('b'), s('c')], {
      streaming: ['a', 'c'], awaiting: ['a'], question: ['b'],
      live: {
        a: { activity: 'Running x' },
        b: { question: 'Which one?' },
        c: { startedAt: 7, activity: 'Editing a.ts' },
      },
    });
    const byId = Object.fromEntries(r.inProgress.map(i => [i.session.id, i]));
    expect(byId.a.detail).toBeNull();
    expect(byId.b.detail).toBe('Which one?');
    expect(byId.c.detail).toBe('Editing a.ts');
    expect(byId.c.startedAt).toBe(7);
  });

  it('recent sorts by last use, not creation', () => {
    const r = build([
      s('y', { createdAt: NOW - 2 * H, updatedAt: NOW - 2 * H }),
      s('x', { createdAt: NOW - 14 * D, updatedAt: NOW - H }),
    ]);
    expect(r.recent.map(x => x.id)).toEqual(['x', 'y']);
  });

  it('older folds after 7 days', () => {
    const r = build([s('old', { createdAt: NOW - 9 * D, updatedAt: NOW - 8 * D })]);
    expect(r.older.map(x => x.id)).toEqual(['old']);
    expect(r.recent).toEqual([]);
  });

  it('pinned stays pinned unless live', () => {
    const r = build([s('p', { pinned: true }), s('q', { pinned: true })], { streaming: ['q'] });
    expect(r.pinned.map(x => x.id)).toEqual(['p']);
    expect(r.inProgress.map(i => i.session.id)).toEqual(['q']);
  });
});

describe('lastUsed', () => {
  it('falls back to createdAt', () => {
    expect(lastUsed(s('a', { updatedAt: 0, createdAt: 5 }))).toBe(5);
    expect(lastUsed(s('a', { updatedAt: 9, createdAt: 5 }))).toBe(9);
  });
});

describe('formatElapsed', () => {
  it('formats seconds, minutes, hours', () => {
    expect(formatElapsed(12_000)).toBe('12s');
    expect(formatElapsed(125_000)).toBe('2m');
    expect(formatElapsed(3_900_000)).toBe('1h 5m');
  });
});

describe('formatLastUsed', () => {
  it('formats relative to now', () => {
    expect(formatLastUsed(NOW - 30_000, NOW)).toBe('now');
    expect(formatLastUsed(NOW - 8 * 60_000, NOW)).toBe('8m');
    expect(formatLastUsed(NOW - 3 * H, NOW)).toBe('3h');
    expect(formatLastUsed(new Date(2026, 11, 1, 10).getTime(), NOW)).toBe('Yesterday');
    expect(formatLastUsed(new Date(2026, 10, 30, 10).getTime(), NOW)).toBe('Mon');
    expect(formatLastUsed(new Date(2026, 10, 18, 10).getTime(), NOW)).toBe('Nov 18');
  });
});

describe('fromTag', () => {
  it('tags threads started over a day before last use', () => {
    expect(fromTag(s('a', {
      createdAt: new Date(2026, 10, 18, 9).getTime(), updatedAt: NOW,
    }))).toBe('from Nov 18');
    expect(fromTag(s('a', { createdAt: NOW - 2 * H, updatedAt: NOW }))).toBeNull();
  });
});

describe('describeTool', () => {
  it('describes common tools', () => {
    expect(describeTool('Edit', { file_path: '/a/b/Store.ts' })).toBe('Editing Store.ts');
    expect(describeTool('Write', { file_path: '/a/x.md' })).toBe('Writing x.md');
    expect(describeTool('Read', { file_path: '/a/y.ts' })).toBe('Reading y.ts');
    expect(describeTool('Bash', { command: 'npm test -- x' })).toBe('Running npm test -- x');
    const long = describeTool('Bash', { command: 'x'.repeat(100) });
    expect(long.length).toBe('Running '.length + 60);
    expect(long.endsWith('…')).toBe(true);
    expect(describeTool('Grep', {})).toBe('Searching');
    expect(describeTool('Glob', {})).toBe('Searching');
    expect(describeTool('Agent', {})).toBe('Running a subagent');
    expect(describeTool('Task', {})).toBe('Running a subagent');
    expect(describeTool('WebFetch', {})).toBe('Browsing the web');
    expect(describeTool('WebSearch', {})).toBe('Browsing the web');
    expect(describeTool('mcp__x__y', {})).toBe('Using mcp__x__y');
  });
});
