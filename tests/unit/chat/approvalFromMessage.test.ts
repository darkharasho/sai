import { describe, it, expect } from 'vitest';
import { approvalFromMessage } from '../../../src/lib/chat/approvalFromMessage';
import { canApproveFromSidebar } from '../../../src/lib/chat/approveFromSidebar';

describe('approvalFromMessage', () => {
  it('copies the base fields of a Claude approval', () => {
    const a = approvalFromMessage({
      type: 'approval_needed', projectPath: '/p', scope: 's', toolName: 'Bash', toolUseId: 't1',
      command: 'ls', description: 'list', input: { command: 'ls' },
    });
    expect(a).toEqual({ toolName: 'Bash', toolUseId: 't1', command: 'ls', description: 'list', input: { command: 'ls' } });
    expect(canApproveFromSidebar(a)).toBe(true);
  });

  it('keeps the Codex fields so the panel knows it is a Codex approval', () => {
    const a = approvalFromMessage({
      type: 'approval_needed', projectPath: '/p', toolName: 'shell', toolUseId: 't2', command: 'x', description: '', input: {},
      provider: 'codex', requestHandle: 'h1', kind: 'permissions', availableDecisions: ['accept'],
      requestedPermissions: [{ a: 1 }],
    });
    expect(a).toMatchObject({ provider: 'codex', requestHandle: 'h1', kind: 'permissions', availableDecisions: ['accept'], requestedPermissions: [{ a: 1 }] });
    expect(canApproveFromSidebar(a)).toBe(false);
  });
});
