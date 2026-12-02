import { describe, it, expect } from 'vitest';
import { applyLiveEvent, dropLive, liveInfoForProject } from '../../../src/lib/chat/chatLiveTracker';
import type { ChatLiveInfo } from '../../../src/components/Chat/chatsPanelModel';

const empty = () => new Map<string, ChatLiveInfo>();

describe('applyLiveEvent', () => {
  it('streaming_start sets startedAt and keeps the first one', () => {
    let m = applyLiveEvent(empty(), { type: 'streaming_start', projectPath: '/p', scope: 's1' }, 1000);
    expect(m.get('/p:s1')).toEqual({ startedAt: 1000, activity: null, question: null });
    m = applyLiveEvent(m, { type: 'streaming_start', projectPath: '/p', scope: 's1' }, 2000);
    expect(m.get('/p:s1')?.startedAt).toBe(1000);
  });

  it('a new turn starts with a clean activity line and question', () => {
    // Late tool step after the previous turn's entry was dropped.
    let m = applyLiveEvent(empty(), {
      type: 'assistant', projectPath: '/p', scope: 's1',
      message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'old' } }] },
    }, 1);
    m = applyLiveEvent(m, { type: 'streaming_start', projectPath: '/p', scope: 's1' }, 50);
    expect(m.get('/p:s1')).toEqual({ startedAt: 50, activity: null, question: null });
  });

  it('scope defaults to chat', () => {
    const m = applyLiveEvent(empty(), { type: 'streaming_start', projectPath: '/p' }, 5);
    expect(m.has('/p:chat')).toBe(true);
  });

  it('assistant tool_use sets activity from the last tool block', () => {
    const m = applyLiveEvent(empty(), {
      type: 'assistant', projectPath: '/p', scope: 's1',
      message: { content: [
        { type: 'text', text: 'hi' },
        { type: 'tool_use', name: 'Read', input: { file_path: '/x/a.ts' } },
        { type: 'tool_use', name: 'Bash', input: { command: 'ls' } },
      ] },
    }, 1);
    expect(m.get('/p:s1')?.activity).toBe('Running ls');
  });

  it('assistant text only leaves the map untouched', () => {
    const prev = empty();
    const m = applyLiveEvent(prev, {
      type: 'assistant', projectPath: '/p', scope: 's1', message: { content: [{ type: 'text', text: 'x' }] },
    }, 1);
    expect(m).toBe(prev);
  });

  it('question_needed stores the text; question_answered clears it', () => {
    let m = applyLiveEvent(empty(), { type: 'question_needed', projectPath: '/p', scope: 's1', question: 'Which?' }, 1);
    expect(m.get('/p:s1')?.question).toBe('Which?');
    m = applyLiveEvent(m, { type: 'question_answered', projectPath: '/p', scope: 's1' }, 2);
    expect(m.get('/p:s1')?.question).toBeNull();
  });

  it('unrelated message returns the same map', () => {
    const prev = empty();
    expect(applyLiveEvent(prev, { type: 'session_id', projectPath: '/p' }, 1)).toBe(prev);
    expect(applyLiveEvent(prev, { type: 'streaming_start' }, 1)).toBe(prev);
  });
});

describe('dropLive', () => {
  it('removes keys, returning the same map when none are present', () => {
    const m = applyLiveEvent(empty(), { type: 'streaming_start', projectPath: '/p', scope: 's1' }, 1);
    const after = dropLive(m, ['/p:s1']);
    expect(after.has('/p:s1')).toBe(false);
    expect(dropLive(after, ['/p:s1'])).toBe(after);
  });
});

describe('liveInfoForProject', () => {
  it('strips the project prefix and ignores other projects', () => {
    const all = new Map<string, ChatLiveInfo>([
      ['/p:s1', { startedAt: 1 }], ['/q:s2', { startedAt: 2 }], ['/p/sub:s3', { startedAt: 3 }],
    ]);
    const r = liveInfoForProject(all, '/p');
    expect([...r.keys()]).toEqual(['s1']);
  });
});
