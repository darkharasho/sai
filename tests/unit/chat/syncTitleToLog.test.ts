import { describe, it, expect, beforeEach, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { dbSaveSession, dbPatchSessionMeta, dbGetAllSessions, clearDb } from '@/chatDb';
import { syncTitleToLog, backfillLogTitles, BACKFILL_FLAG, _resetTitleSyncForTests } from '@/lib/chat/syncTitleToLog';
import type { ChatSession } from '@/types';

let patchMeta: ReturnType<typeof vi.fn>;

function session(id: string, over: Partial<ChatSession> = {}): ChatSession {
  return { id, title: `t-${id}`, messages: [{ id: `${id}-m`, role: 'user', content: 'hi', timestamp: 1 }], createdAt: 1, updatedAt: 2, ...over };
}

beforeEach(async () => {
  await clearDb();
  localStorage.clear();
  _resetTitleSyncForTests();
  delete document.documentElement.dataset.saiPhone;
  patchMeta = vi.fn(async () => {});
  (window as any).sai = { ...(window as any).sai, chatlog: { patchMeta } };
});

describe('syncTitleToLog', () => {
  it('sends a title once and skips repeats', () => {
    syncTitleToLog('c1', 'Hello');
    syncTitleToLog('c1', ' Hello ');
    expect(patchMeta).toHaveBeenCalledTimes(1);
    expect(patchMeta).toHaveBeenCalledWith('c1', { title: 'Hello' });
    syncTitleToLog('c1', 'Renamed');
    expect(patchMeta).toHaveBeenLastCalledWith('c1', { title: 'Renamed' });
  });

  it('ignores empty titles and the phone', () => {
    syncTitleToLog('c1', '');
    syncTitleToLog('c1', undefined);
    document.documentElement.dataset.saiPhone = '1';
    syncTitleToLog('c1', 'Hello');
    expect(patchMeta).not.toHaveBeenCalled();
  });

  it('retries after a failed send', async () => {
    patchMeta.mockRejectedValueOnce(new Error('nope'));
    syncTitleToLog('c1', 'Hello');
    await new Promise(r => setTimeout(r, 0));
    syncTitleToLog('c1', 'Hello');
    expect(patchMeta).toHaveBeenCalledTimes(2);
  });
});

describe('IndexedDB writes mirror titles', () => {
  it('dbSaveSession and dbPatchSessionMeta push the title to the log', async () => {
    await dbSaveSession('/p', session('c1', { title: 'Smart title' }));
    expect(patchMeta).toHaveBeenCalledWith('c1', { title: 'Smart title' });
    await dbPatchSessionMeta('/p', 'c1', { title: 'Renamed', titleEdited: true });
    expect(patchMeta).toHaveBeenLastCalledWith('c1', { title: 'Renamed' });
  });

  it('a meta patch without a title sends nothing', async () => {
    await dbSaveSession('/p', session('c1', { title: '' }));
    await dbPatchSessionMeta('/p', 'c1', { lastViewedAt: 5 });
    expect(patchMeta).not.toHaveBeenCalled();
  });
});

describe('backfillLogTitles', () => {
  it('copies every titled session once', async () => {
    const sessions = [{ id: 'a', title: 'A' }, { id: 'b', title: '' }, { id: 'c', title: 'C' }];
    expect(await backfillLogTitles(async () => sessions)).toBe(2);
    expect(patchMeta.mock.calls).toEqual([['a', { title: 'A' }], ['c', { title: 'C' }]]);
    expect(localStorage.getItem(BACKFILL_FLAG)).toBe('1');
    expect(await backfillLogTitles(async () => sessions)).toBe(0);
    expect(patchMeta).toHaveBeenCalledTimes(2);
  });

  it('leaves the flag unset when a patch fails, so it retries next launch', async () => {
    patchMeta.mockRejectedValueOnce(new Error('ipc'));
    await expect(backfillLogTitles(async () => [{ id: 'a', title: 'A' }])).rejects.toThrow();
    expect(localStorage.getItem(BACKFILL_FLAG)).toBeNull();
  });

  it('reads real IndexedDB sessions', async () => {
    await dbSaveSession('/p', session('x', { title: 'X' }));
    patchMeta.mockClear(); _resetTitleSyncForTests();
    await backfillLogTitles(dbGetAllSessions);
    expect(patchMeta).toHaveBeenCalledWith('x', { title: 'X' });
  });
});
