// Saved board feed (owner, 2026-12-18: "Build speed plan"). The same approach as Slack and WhatsApp Web: the
// boards keep a copy of the feed in this browser's own storage (IndexedDB), show it the moment a board opens,
// even after a reload, and replace it with the fresh feed from the server as soon as that arrives.
// - One copy, for the person signed in on this browser; saving it removes anyone else's.
// - Cleared when you sign out, and when the page finds you are signed out.
// - Used by the boards only; the old Command Chat page never reads it.
// Every storage call is wrapped: if the browser blocks storage (private window, full disk), boards load as before.
import { forgetSavedPages } from "./savedPages";

const DB_NAME = "leadflow-board-feed";
const STORE = "feeds";
const DB_VERSION = 1;
/** Clearing on sign-out waits at most this long, so signing out never hangs. */
export const FORGET_WAIT_MS = 1_000;

export type SavedBoardFeedRecord = { key: string; userId: string; channel: string; savedAt: number; messages: unknown[] };

export function savedFeedKey(userId: string, channel: string) { return `${userId}:${channel}`; }

/** The saved copy for this person and channel, or nothing. */
export function pickSavedFeed(records: readonly SavedBoardFeedRecord[], userId: string, channel: string): unknown[] | null {
  const record = records.find((item) => item.key === savedFeedKey(userId, channel));
  return record && Array.isArray(record.messages) && record.messages.length > 0 ? record.messages : null;
}

/** Only real messages are saved: not ones still being sent (they have no id from the server yet). */
export function messagesToSave(messages: readonly unknown[]): unknown[] {
  return messages.filter((message) => {
    const id = (message as { id?: unknown } | null)?.id;
    return typeof id === "number" && id > 0;
  });
}

let dbPromise: Promise<IDBDatabase | null> | null = null;
function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      if (typeof indexedDB === "undefined") { resolve(null); return; }
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: "key" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function readAll(): Promise<SavedBoardFeedRecord[]> {
  return openDb().then((db) => new Promise<SavedBoardFeedRecord[]>((resolve) => {
    if (!db) { resolve([]); return; }
    try {
      const request = db.transaction(STORE, "readonly").objectStore(STORE).getAll();
      request.onsuccess = () => resolve((request.result ?? []) as SavedBoardFeedRecord[]);
      request.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  }));
}

// The newest copy this tab knows about: read once as soon as this file loads (in parallel with the sign-in
// check), then kept up to date by every save, so opening another board never waits for storage again.
let latest: Promise<SavedBoardFeedRecord[]> | null = typeof indexedDB === "undefined" ? null : readAll();

export function savedBoardFeed(userId: string, channel: string): Promise<unknown[] | null> {
  if (!latest) latest = readAll();
  return latest.then((records) => pickSavedFeed(records, userId, channel)).catch(() => null);
}

// Team texts open instantly too (owner-approved 2026-12-19): Command Chat keeps the team text list and the team texts
// in the same saved copy, under these two names, and shows them at once until the fresh ones arrive.
export const SAVED_TEAM_CONVERSATIONS = "__team-conversations";
export const SAVED_TEAM_TEXTS = "__team-texts";
/** Team conversations and team texts are saved as they are (their ids are not chat message ids). */
export const keepAllRows = (rows: readonly unknown[]): unknown[] => rows.filter((row) => row !== null && typeof row === "object");

export function saveBoardFeed(userId: string, channel: string, messages: readonly unknown[], keep: (rows: readonly unknown[]) => unknown[] = messagesToSave): Promise<void> {
  const record: SavedBoardFeedRecord = { key: savedFeedKey(userId, channel), userId, channel, savedAt: Date.now(), messages: keep(messages) };
  if (record.messages.length === 0) return Promise.resolve();
  latest = (latest ?? Promise.resolve([])).then((records) => [...records.filter((item) => item.userId === userId && item.key !== record.key), record]).catch(() => [record]);
  return openDb().then((db) => new Promise<void>((resolve) => {
    if (!db) { resolve(); return; }
    try {
      const transaction = db.transaction(STORE, "readwrite");
      const store = transaction.objectStore(STORE);
      const others = store.getAll();
      others.onsuccess = () => {
        for (const item of (others.result ?? []) as SavedBoardFeedRecord[]) if (item.userId !== userId) store.delete(item.key);
        store.put(record);
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => resolve();
      transaction.onabort = () => resolve();
    } catch {
      resolve();
    }
  }));
}

/** Removes every saved feed from this browser (sign-out, or signed out), and the saved page data (savedPages.ts).
 *  Never takes longer than FORGET_WAIT_MS. */
export function forgetBoardFeeds(): Promise<void> {
  latest = Promise.resolve([]);
  const pages = forgetSavedPages();
  const cleared = openDb().then((db) => new Promise<void>((resolve) => {
    if (!db) { resolve(); return; }
    try {
      const transaction = db.transaction(STORE, "readwrite");
      transaction.objectStore(STORE).clear();
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => resolve();
      transaction.onabort = () => resolve();
    } catch {
      resolve();
    }
  }));
  return Promise.race([Promise.all([cleared, pages]).then(() => undefined), new Promise<void>((resolve) => setTimeout(resolve, FORGET_WAIT_MS))]);
}
