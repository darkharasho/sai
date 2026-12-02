import { describeTool, type ChatLiveInfo } from '../../components/Chat/chatsPanelModel';

/**
 * Per-chat "what is it doing" for the chats panel, keyed like streamingScopes
 * (`${projectPath}:${scope}`). Fed from App's message listener; App drops a key
 * wherever it clears that scope from streamingScopes (stale turn-ends are
 * filtered there, so they never wipe a live chat).
 */

function keyOf(msg: any): string | null {
  if (!msg || typeof msg.projectPath !== 'string' || !msg.projectPath) return null;
  return `${msg.projectPath}:${msg.scope || 'chat'}`;
}

function patch(prev: Map<string, ChatLiveInfo>, key: string, p: Partial<ChatLiveInfo>): Map<string, ChatLiveInfo> {
  const cur = prev.get(key) ?? { activity: null, question: null };
  const next = new Map(prev);
  next.set(key, { ...cur, ...p });
  return next;
}

export function applyLiveEvent(prev: Map<string, ChatLiveInfo>, msg: any, now: number): Map<string, ChatLiveInfo> {
  const key = keyOf(msg);
  if (!key) return prev;
  switch (msg.type) {
    case 'streaming_start': {
      if (prev.get(key)?.startedAt !== undefined) return prev;
      // A fresh turn: drop any tool step or question that leaked in after the
      // previous turn's entry was cleared.
      const next = new Map(prev);
      next.set(key, { startedAt: now, activity: null, question: null });
      return next;
    }
    case 'assistant': {
      const content = msg.message?.content;
      if (!Array.isArray(content)) return prev;
      let last: { name?: unknown; input?: unknown } | null = null;
      for (const block of content) if (block?.type === 'tool_use') last = block;
      if (!last || typeof last.name !== 'string') return prev;
      const activity = describeTool(last.name, last.input);
      if (prev.get(key)?.activity === activity) return prev;
      return patch(prev, key, { activity });
    }
    case 'question_needed':
    case 'plan_review_needed': {
      const question = msg.type === 'plan_review_needed'
        ? 'Plan ready for your review'
        : typeof msg.question === 'string' ? msg.question : null;
      return patch(prev, key, { question });
    }
    case 'question_answered':
    case 'plan_review_answered':
      if (!prev.get(key)?.question) return prev;
      return patch(prev, key, { question: null });
    default:
      return prev;
  }
}

export function dropLive(prev: Map<string, ChatLiveInfo>, keys: Iterable<string>): Map<string, ChatLiveInfo> {
  let next: Map<string, ChatLiveInfo> | null = null;
  for (const k of keys) {
    if (!(next ?? prev).has(k)) continue;
    next ??= new Map(prev);
    next.delete(k);
  }
  return next ?? prev;
}

export function liveInfoForProject(all: Map<string, ChatLiveInfo>, projectPath: string): Map<string, ChatLiveInfo> {
  const prefix = `${projectPath}:`;
  const out = new Map<string, ChatLiveInfo>();
  for (const [k, v] of all) {
    if (k.startsWith(prefix)) out.set(k.slice(prefix.length), v);
  }
  return out;
}
