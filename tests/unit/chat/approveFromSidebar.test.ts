import { describe, it, expect, vi, afterEach } from 'vitest';
import { approveFromSidebar, canApproveFromSidebar } from '../../../src/lib/chat/approveFromSidebar';
import type { PendingApproval } from '../../../src/types';

const approval = { toolName: 'Bash', toolUseId: 't1', command: 'ls', description: '', input: {} } as PendingApproval;
const prevSai = (window as any).sai;

afterEach(() => { (window as any).sai = prevSai; });

describe('approveFromSidebar', () => {
  it('sends the chat-log approve command', async () => {
    const command = vi.fn().mockResolvedValue({ ok: true });
    (window as any).sai = { chatlog: { command } };
    await expect(approveFromSidebar('chat-1', approval)).resolves.toBe(true);
    expect(command).toHaveBeenCalledTimes(1);
    const cmd = command.mock.calls[0][0];
    expect(cmd).toMatchObject({ kind: 'approve', chatId: 'chat-1', toolUseId: 't1', approved: true });
    expect(typeof cmd.clientId).toBe('string');
  });

  it('returns false without throwing when the command fails or chatlog is missing', async () => {
    (window as any).sai = { chatlog: { command: vi.fn().mockResolvedValue({ ok: false, error: 'x' }) } };
    await expect(approveFromSidebar('c', approval)).resolves.toBe(false);
    (window as any).sai = { chatlog: { command: vi.fn().mockRejectedValue(new Error('boom')) } };
    await expect(approveFromSidebar('c', approval)).resolves.toBe(false);
    (window as any).sai = {};
    await expect(approveFromSidebar('c', approval)).resolves.toBe(false);
  });
});

describe('canApproveFromSidebar', () => {
  it('only allows log-path approvals', () => {
    expect(canApproveFromSidebar(approval)).toBe(true);
    expect(canApproveFromSidebar({ ...approval, provider: 'codex' })).toBe(false);
  });
});
