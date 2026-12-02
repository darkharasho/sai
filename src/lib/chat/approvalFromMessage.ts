import type { PendingApproval } from '../../types';

const OPTIONAL_KEYS = [
  'provider', 'requestHandle', 'kind', 'availableDecisions', 'reason', 'cwd', 'network',
  'grantRoot', 'permissionsSummary', 'requestedPermissions', 'proposedExecpolicyAmendment',
] as const;

/**
 * The PendingApproval App keeps per scope from an `approval_needed` message.
 * Codex approvals carry extra fields (provider, kind, decisions…) that the
 * chats panel needs to tell them apart, so those are kept when present.
 */
export function approvalFromMessage(msg: any): PendingApproval {
  const a: PendingApproval = {
    toolName: msg.toolName,
    toolUseId: msg.toolUseId,
    command: msg.command,
    description: msg.description,
    input: msg.input,
  };
  for (const k of OPTIONAL_KEYS) {
    if (msg[k] !== undefined) (a as any)[k] = msg[k];
  }
  return a;
}
