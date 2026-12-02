import { isPhone } from '../platform';

/**
 * The desktop names chats in IndexedDB (smart title, AI title, renames), but
 * the phone lists chats from main's log. Every title the desktop saves is
 * mirrored onto the log's list row so the phone sees the same name.
 */
const lastSent = new Map<string, string>();

export function syncTitleToLog(chatId: string, title: string | undefined): void {
  const t = title?.trim();
  if (!chatId || !t || isPhone()) return;
  if (lastSent.get(chatId) === t) return;
  const patchMeta = window.sai?.chatlog?.patchMeta;
  if (!patchMeta) return;
  lastSent.set(chatId, t);
  // A chat the log doesn't hold yet is a no-op in main: it takes the title
  // from IndexedDB when it's imported, or names itself from its first message.
  Promise.resolve(patchMeta(chatId, { title: t })).catch(() => {
    if (lastSent.get(chatId) === t) lastSent.delete(chatId);
  });
}

export const BACKFILL_FLAG = 'sai.chatlog.titlesBackfilled.v1';

/** One-shot: copies every IndexedDB title onto the log (chats titled before titles were mirrored). */
export async function backfillLogTitles(
  getSessions: () => Promise<Array<{ id: string; title?: string }>>,
): Promise<number> {
  if (isPhone()) return 0;
  try { if (localStorage.getItem(BACKFILL_FLAG)) return 0; } catch { return 0; }
  const patchMeta = window.sai?.chatlog?.patchMeta;
  if (!patchMeta) return 0;
  let patched = 0;
  for (const s of await getSessions()) {
    const t = s.title?.trim();
    if (!t) continue;
    await patchMeta(s.id, { title: t });
    lastSent.set(s.id, t);
    patched++;
  }
  localStorage.setItem(BACKFILL_FLAG, '1');
  return patched;
}

/** Test hook. */
export function _resetTitleSyncForTests(): void {
  lastSent.clear();
}
