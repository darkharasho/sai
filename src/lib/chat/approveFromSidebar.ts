import type { PendingApproval } from '../../types';
import { newClientId } from '../clientId';

/**
 * Approve a pending tool call from the chats panel without opening the chat.
 * Same chat-log `approve` command ChatPanel sends. Codex approvals carry
 * decisions only the open chat can offer, so the panel just links to them.
 */
export function canApproveFromSidebar(a: PendingApproval): boolean {
  return a.provider !== 'codex';
}

export async function approveFromSidebar(chatId: string, a: PendingApproval): Promise<boolean> {
  const api = window.sai?.chatlog;
  if (!api?.command) return false;
  try {
    const res = await api.command({
      kind: 'approve', chatId, clientId: newClientId(), toolUseId: a.toolUseId, approved: true,
    });
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}
