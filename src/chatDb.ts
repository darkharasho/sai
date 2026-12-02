import type { ChatSession, ChatMessage } from './types';
import { extractModelResult } from './model3d/modelResult';
import { externalizeMessageImages, type StoreImageFn } from './lib/externalizeImages';
import { syncTitleToLog } from './lib/chat/syncTitleToLog';

const DB_NAME = 'sai-chat';
const DB_VERSION = 2;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = request.result;
      const transaction = request.transaction!;
      if (!db.objectStoreNames.contains('sessions')) {
        const sessions = db.createObjectStore('sessions', { keyPath: 'id' });
        sessions.createIndex('projectPath', 'projectPath', { unique: false });
        sessions.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains('messages')) {
        db.createObjectStore('messages', { keyPath: 'sessionId' });
      }
      // Add `kind` and `swarmTaskId` indexes to sessions store when upgrading to v2
      if (event.oldVersion < 2) {
        const sessions = transaction.objectStore('sessions');
        if (!sessions.indexNames.contains('kind')) {
          sessions.createIndex('kind', 'kind', { unique: false });
        }
        if (!sessions.indexNames.contains('swarmTaskId')) {
          sessions.createIndex('swarmTaskId', 'swarmTaskId', { unique: false });
        }
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      dbPromise = null;
      reject(request.error);
    };
    request.onblocked = () => {
      dbPromise = null;
      reject(new Error('IndexedDB open blocked by another connection'));
    };
  });

  return dbPromise;
}

/** True for normal chat rows (kind undefined or 'chat'); false for legacy swarm 'task'/'orchestrator' rows. */
export function isChatSessionRow(s: { kind?: unknown }): boolean {
  return s.kind === undefined || s.kind === 'chat';
}

export async function dbGetSessions(projectPath: string): Promise<ChatSession[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sessions', 'readonly');
    const store = tx.objectStore('sessions');
    const index = store.index('projectPath');
    const request = index.getAll(projectPath);

    request.onsuccess = () => {
      // Raw rows may still carry a legacy non-chat `kind`; filter before typing them.
      const sessions = (request.result as Array<{ kind?: unknown }>).filter(isChatSessionRow) as ChatSession[];
      sessions.sort((a, b) => b.createdAt - a.createdAt);
      resolve(sessions);
    };
    request.onerror = () => reject(request.error);
  });
}

/**
 * Return every session row across every workspace. Only used for the
 * one-shot launch sweep that normalizes stale `lastViewedAt` rows left
 * behind by earlier app versions / save paths. Avoid in hot code paths.
 */
export async function dbGetAllSessions(): Promise<ChatSession[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sessions', 'readonly');
    const request = tx.objectStore('sessions').getAll();
    request.onsuccess = () => resolve((request.result as Array<{ kind?: unknown }>).filter(isChatSessionRow) as ChatSession[]);
    request.onerror = () => reject(request.error);
  });
}

/** One session row by id (no messages); undefined if missing or not a chat row. */
export async function dbGetSession(sessionId: string): Promise<ChatSession | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction('sessions', 'readonly').objectStore('sessions').get(sessionId);
    request.onsuccess = () => {
      const row = request.result as { kind?: unknown } | undefined;
      resolve(row && isChatSessionRow(row) ? (row as ChatSession) : undefined);
    };
    request.onerror = () => reject(request.error);
  });
}

export async function dbGetMessages(sessionId: string): Promise<ChatMessage[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('messages', 'readonly');
    const store = tx.objectStore('messages');
    const request = store.get(sessionId);

    request.onsuccess = () => {
      resolve(request.result?.messages ?? []);
    };
    request.onerror = () => reject(request.error);
  });
}

export async function dbGetMessagesTail(
  sessionId: string,
  count: number,
): Promise<{ messages: ChatMessage[]; totalCount: number }> {
  const all = await dbGetMessages(sessionId);
  const start = Math.max(0, all.length - count);
  return { messages: all.slice(start), totalCount: all.length };
}

export async function dbGetMessagesRange(
  sessionId: string,
  fromIdx: number,
  count: number,
): Promise<ChatMessage[]> {
  const all = await dbGetMessages(sessionId);
  const start = Math.max(0, fromIdx);
  return all.slice(start, start + count);
}

// When `fromIdx` is provided, replace messages [fromIdx, end) with `session.messages`
// and keep the existing prefix [0, fromIdx) intact. Used to save a paginated tail
// without clobbering the older messages still in the DB.
/**
 * Patch metadata fields on a session row without touching its messages.
 * Used for cheap updates like stamping lastViewedAt on swap — using
 * dbSaveSession with an empty messages array would clobber the persisted
 * tail.
 */
export async function dbPatchSessionMeta(
  projectPath: string,
  sessionId: string,
  patch: Partial<ChatSession>,
): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['sessions'], 'readwrite');
    const store = tx.objectStore('sessions');
    const getReq = store.get(sessionId);
    getReq.onsuccess = () => {
      const existing = getReq.result;
      if (!existing) { resolve(); return; }
      store.put({ ...existing, ...patch, projectPath });
    };
    getReq.onerror = () => reject(getReq.error);
    tx.oncomplete = () => { if (patch.title !== undefined) syncTitleToLog(sessionId, patch.title); resolve(); };
    tx.onerror = () => reject(tx.error);
  });
}

export async function dbSaveSession(
  projectPath: string,
  session: ChatSession,
  fromIdx?: number,
): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['sessions', 'messages'], 'readwrite');
    const sessionsStore = tx.objectStore('sessions');
    const messagesStore = tx.objectStore('messages');

    const writeMerged = (merged: ChatMessage[]) => {
      const sessionData = {
        ...session,
        messages: [],
        messageCount: merged.length,
        projectPath,
      };
      sessionsStore.put(sessionData);
      messagesStore.put({ sessionId: session.id, messages: merged });
    };

    if (fromIdx != null && fromIdx > 0) {
      const getReq = messagesStore.get(session.id);
      getReq.onsuccess = () => {
        const existing: ChatMessage[] = getReq.result?.messages ?? [];
        const prefix = existing.slice(0, Math.min(fromIdx, existing.length));
        writeMerged([...prefix, ...session.messages]);
      };
      getReq.onerror = () => reject(getReq.error);
    } else {
      writeMerged(session.messages);
    }

    tx.oncomplete = () => { syncTitleToLog(session.id, session.title); resolve(); };
    tx.onerror = () => reject(tx.error);
  });
}

export async function dbDeleteSession(sessionId: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['sessions', 'messages'], 'readwrite');
    tx.objectStore('sessions').delete(sessionId);
    tx.objectStore('messages').delete(sessionId);

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/** Deletes unpinned sessions older than the retention window; `onPurged` gets their ids. */
export async function dbPurgeExpired(retentionDays: number | null, onPurged?: (ids: string[]) => void): Promise<number> {
  if (retentionDays === null || retentionDays <= 0) return 0;

  const db = await openDb();
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;

  return new Promise((resolve, reject) => {
    const tx = db.transaction(['sessions', 'messages'], 'readwrite');
    const store = tx.objectStore('sessions');
    const request = store.openCursor();
    let deleted = 0;
    const ids: string[] = [];

    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return; // transaction will complete

      const session = cursor.value as ChatSession & { projectPath: string };
      if (!session.pinned && session.updatedAt < cutoff) {
        cursor.delete();
        tx.objectStore('messages').delete(session.id);
        ids.push(session.id);
        deleted++;
      }
      cursor.continue();
    };

    request.onerror = () => reject(request.error);
    tx.oncomplete = () => {
      if (ids.length > 0) onPurged?.(ids);
      resolve(deleted);
    };
    tx.onerror = () => reject(tx.error);
  });
}

let migrated = false;

export function _resetMigrationFlag(): void {
  migrated = false;
}

export async function migrateFromLocalStorage(): Promise<void> {
  if (migrated) return;
  migrated = true;

  try {
    const keysToRemove: string[] = [];
    const saves: Array<{ projectPath: string; session: ChatSession }> = [];

    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key) continue;

      // Current format: sai-sessions-index-{projectPath}
      if (key.startsWith('sai-sessions-index-')) {
        const projectPath = key.slice('sai-sessions-index-'.length);
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        const sessions: ChatSession[] = JSON.parse(raw);
        keysToRemove.push(key);

        for (const session of sessions) {
          const msgKey = `sai-session-msgs-${session.id}`;
          const msgRaw = localStorage.getItem(msgKey);
          const messages: ChatMessage[] = msgRaw ? JSON.parse(msgRaw) : [];
          keysToRemove.push(msgKey);
          saves.push({ projectPath, session: { ...session, messages } });
        }
        continue;
      }

      // Legacy single-key format: sai-chat-sessions (exact match)
      if (key === 'sai-chat-sessions') {
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        const sessions: ChatSession[] = JSON.parse(raw);
        keysToRemove.push(key);

        for (const session of sessions) {
          saves.push({ projectPath: '', session });
        }
        continue;
      }

      // Old per-path format: sai-chat-sessions-{projectPath}
      if (key.startsWith('sai-chat-sessions-')) {
        const projectPath = key.slice('sai-chat-sessions-'.length);
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        const sessions: ChatSession[] = JSON.parse(raw);
        keysToRemove.push(key);

        for (const session of sessions) {
          saves.push({ projectPath, session });
        }
        continue;
      }
    }

    // Write all to IndexedDB
    for (const { projectPath, session } of saves) {
      await dbSaveSession(projectPath, session);
    }

    // Remove localStorage keys only after successful writes
    for (const key of keysToRemove) {
      localStorage.removeItem(key);
    }
  } catch (error) {
    console.warn('migrateFromLocalStorage failed:', error);
    migrated = false;
  }
}

/**
 * One-shot rewrite of stored transcripts that still carry inline `dataUrl`
 * tool-result images (see lib/externalizeImages). Records are converted one
 * at a time — the conversion awaits IPC, which can't happen inside an IDB
 * transaction. Run before sessions load so no save can race the rewrite.
 * Returns how many records were rewritten.
 */
export async function dbExternalizeStoredImages(store?: StoreImageFn): Promise<number> {
  const db = await openDb();
  const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
    const req = db.transaction('messages', 'readonly').objectStore('messages').getAllKeys();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  let rewritten = 0;
  for (const key of keys) {
    const messages = await dbGetMessages(key as string);
    const next = await externalizeMessageImages(messages, store);
    if (next === messages) continue;
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('messages', 'readwrite');
      tx.objectStore('messages').put({ sessionId: key, messages: next });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    rewritten++;
  }
  return rewritten;
}

/**
 * Collect every on-disk tool-result image path referenced by any persisted
 * message, across all sessions. This is the authoritative reference set for the
 * image orphan GC: a file survives iff some surviving chat points at it (so
 * pinned and in-retention chats keep their images). Run AFTER dbPurgeExpired so
 * purged sessions no longer contribute references.
 */
export async function dbCollectReferencedImagePaths(): Promise<string[]> {
  const db = await openDb();
  const records = await new Promise<Array<{ messages?: ChatMessage[] }>>((resolve, reject) => {
    const req = db.transaction('messages', 'readonly').objectStore('messages').getAll();
    req.onsuccess = () => resolve(req.result as Array<{ messages?: ChatMessage[] }>);
    req.onerror = () => reject(req.error);
  });
  const paths = new Set<string>();
  for (const rec of records) {
    for (const msg of rec.messages ?? []) {
      for (const tc of msg.toolCalls ?? []) {
        for (const img of tc.resultImages ?? []) {
          if (img.filePath) paths.add(img.filePath);
        }
      }
    }
  }
  return [...paths];
}

/**
 * Version keys of every render_model result still referenced by a stored chat.
 * Callers must NOT prune the model cache if this throws (an empty list would
 * wipe it). Run AFTER dbPurgeExpired.
 */
export async function dbCollectReferencedModelKeys(): Promise<string[]> {
  const db = await openDb();
  const records = await new Promise<Array<{ messages?: ChatMessage[] }>>((resolve, reject) => {
    const req = db.transaction('messages', 'readonly').objectStore('messages').getAll();
    req.onsuccess = () => resolve(req.result as Array<{ messages?: ChatMessage[] }>);
    req.onerror = () => reject(req.error);
  });
  const keys = new Set<string>();
  for (const rec of records) {
    for (const msg of rec.messages ?? []) {
      for (const tc of msg.toolCalls ?? []) {
        if (!(tc.name || '').endsWith('sai_render_model')) continue;
        const r = extractModelResult(tc.output);
        if (r) keys.add(r.versionKey);
      }
    }
  }
  return [...keys];
}

export async function clearDb(): Promise<void> {
  // Close existing connection so we can delete the DB
  if (dbPromise) {
    const db = await dbPromise;
    db.close();
    dbPromise = null;
  }

  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}
