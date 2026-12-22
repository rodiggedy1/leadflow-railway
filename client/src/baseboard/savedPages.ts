// Saved page data (owner, 2026-12-21: "i want everything"). The sidebar pages (Home, Metrics, Inbox, Tasks, Leads,
// Customers, Calls, Emails, Schedule, Bookings, Invoices, Payroll) work like the boards' saved feed (boardFeedStore.ts):
// what a page last showed is kept in this browser's own storage (IndexedDB), shown the moment the page opens, even after
// a reload, and replaced by fresh data from the server as soon as that arrives (the page asks for it as it always did).
// - Only for the person signed in on this browser; saving removes anyone else's copy.
// - Cleared when you sign out (forgetBoardFeeds calls forgetSavedPages) and when the page finds you are signed out.
// - Copies older than SAVED_PAGE_MAX_AGE_MS are never shown and are removed.
// - Nothing about signing in is saved (agents.*, login, session, token, password, secret, credential, key lookups).
// - Display only: nothing here sends anything to the server or changes any record.
// Every storage call is wrapped: if the browser blocks storage (private window, full disk), pages load as before.
import { hashKey, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { BB_NAV_ITEMS } from "./shellModel";

const DB_NAME = "leadflow-page-data";
const STORE = "queries";
const DB_VERSION = 1;
export const SAVED_PAGE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const SAVED_PAGE_MAX_RECORDS = 300;
/** A single answer bigger than this (as text) is not kept: it would slow the browser more than it saves. */
export const SAVED_PAGE_MAX_CHARS = 1_500_000;
const SAVE_DELAY_MS = 800;
const FORGET_WAIT_MS = 1_000;

export type SavedPageRecord = { key: string; userId: string; queryKey: QueryKey; savedAt: number; data: unknown };

/** The sidebar pages whose data is kept. */
export const SAVED_PAGE_PATHS: readonly string[] = BB_NAV_ITEMS.map((item) => item.href);

export function isSavedPagePath(pathname: string): boolean {
  const path = pathname.replace(/\/$/, "") || "/";
  return SAVED_PAGE_PATHS.includes(path);
}

const NEVER_SAVED = /^agents\.|auth|login|logout|session|token|password|secret|credential|apikey|api_key/i;

/** The tRPC procedure a query belongs to ("leadflowSchedule.getSchedule"), or null for anything else. */
export function queryProcedure(queryKey: QueryKey): string | null {
  const path = Array.isArray(queryKey) ? queryKey[0] : null;
  if (!Array.isArray(path) || path.length === 0 || !path.every((part) => typeof part === "string")) return null;
  return path.join(".");
}

/** Whether a fresh answer to this query, received while this page is open, is kept. */
export function shouldSaveQuery(queryKey: QueryKey, pathname: string): boolean {
  if (!isSavedPagePath(pathname)) return false;
  const procedure = queryProcedure(queryKey);
  return procedure !== null && !NEVER_SAVED.test(procedure);
}

export function savedRecordKey(userId: string, queryKey: QueryKey): string {
  return `${userId}|${hashKey(queryKey)}`;
}

/** Whether data is small enough, and plain enough, to keep. */
export function fitsToSave(data: unknown): boolean {
  if (data === undefined) return false;
  try {
    const text = JSON.stringify(data);
    return typeof text === "string" && text.length <= SAVED_PAGE_MAX_CHARS;
  } catch {
    return false;
  }
}

/** This person's copies that may still be shown: newest first, not too old, at most SAVED_PAGE_MAX_RECORDS. */
export function usableRecords(records: readonly SavedPageRecord[], userId: string, now: number): SavedPageRecord[] {
  return records
    .filter((record) => record && record.userId === userId && typeof record.savedAt === "number" && now - record.savedAt <= SAVED_PAGE_MAX_AGE_MS && record.savedAt <= now + 60_000 && record.data !== undefined)
    .sort((a, b) => b.savedAt - a.savedAt)
    .slice(0, SAVED_PAGE_MAX_RECORDS);
}

/** Puts saved copies into the page cache, only where the page has nothing yet (fresh data always wins). */
export function seedQueries(client: Pick<QueryClient, "getQueryData" | "setQueryData">, records: readonly SavedPageRecord[]): number {
  let seeded = 0;
  for (const record of records) {
    if (client.getQueryData(record.queryKey) !== undefined) continue;
    // Marked with the time it was saved, so the page still asks the server for fresh data as it always did.
    client.setQueryData(record.queryKey, record.data, { updatedAt: record.savedAt });
    seeded += 1;
  }
  return seeded;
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

function readAll(): Promise<SavedPageRecord[]> {
  return openDb().then((db) => new Promise<SavedPageRecord[]>((resolve) => {
    if (!db) { resolve([]); return; }
    try {
      const request = db.transaction(STORE, "readonly").objectStore(STORE).getAll();
      request.onsuccess = () => resolve((request.result ?? []) as SavedPageRecord[]);
      request.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  }));
}

function writeRecords(userId: string, records: readonly SavedPageRecord[], keep: ReadonlySet<string>): Promise<void> {
  return openDb().then((db) => new Promise<void>((resolve) => {
    if (!db) { resolve(); return; }
    try {
      const transaction = db.transaction(STORE, "readwrite");
      const store = transaction.objectStore(STORE);
      for (const record of records) {
        try { store.put(record); } catch { /* this answer cannot be stored (unusual data): the page simply loads it next time */ }
      }
      const all = store.getAll();
      all.onsuccess = () => {
        // Anyone else's copies, and copies that are too old or beyond the limit, are removed.
        for (const item of (all.result ?? []) as SavedPageRecord[]) if (item.userId !== userId || !keep.has(item.key)) store.delete(item.key);
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => resolve();
      transaction.onabort = () => resolve();
    } catch {
      resolve();
    }
  }));
}

// Read once as soon as this file loads (in parallel with the sign-in check), like the boards' saved feed.
let stored: Promise<SavedPageRecord[]> | null = typeof indexedDB === "undefined" ? null : readAll();
let current: { userId: string; client: QueryClient; records: Map<string, SavedPageRecord>; loaded: boolean; stop: () => void } | null = null;
let pending = new Map<string, SavedPageRecord>();
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function flush() {
  saveTimer = null;
  const session = current;
  if (!session || pending.size === 0) return;
  // Wait until this browser's earlier copies are read, so a quick first save never removes them.
  if (!session.loaded) { saveTimer = setTimeout(flush, SAVE_DELAY_MS); return; }
  const batch = Array.from(pending.values());
  pending = new Map();
  const keep = new Set(usableRecords(Array.from(session.records.values()), session.userId, Date.now()).map((record) => record.key));
  for (const key of Array.from(session.records.keys())) if (!keep.has(key)) session.records.delete(key);
  void writeRecords(session.userId, batch.filter((record) => keep.has(record.key)), keep);
}

/** Starts keeping page data for this person, and shows their saved copies at once. Safe to call on every page. */
export function startSavedPages(client: QueryClient, userId: string): void {
  if (current && current.userId === userId && current.client === client) { seedSavedPages(); return; }
  current?.stop();
  const records = new Map<string, SavedPageRecord>();
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success" || event.action.manual) return;
    if (typeof window === "undefined" || !current || current.userId !== userId) return;
    const { query } = event;
    if (query.getObserversCount() === 0 || !shouldSaveQuery(query.queryKey, window.location.pathname)) return;
    const data = query.state.data;
    if (!fitsToSave(data)) return;
    const record: SavedPageRecord = { key: savedRecordKey(userId, query.queryKey), userId, queryKey: query.queryKey, savedAt: query.state.dataUpdatedAt || Date.now(), data };
    records.set(record.key, record);
    pending.set(record.key, record);
    if (!saveTimer) saveTimer = setTimeout(flush, SAVE_DELAY_MS);
  });
  current = { userId, client, records, loaded: false, stop: unsubscribe };
  const session = current;
  void (stored ?? (stored = readAll())).then((all) => {
    if (current !== session) return;
    for (const record of usableRecords(all, userId, Date.now())) if (!records.has(record.key)) records.set(record.key, record);
    session.loaded = true;
    seedSavedPages();
  }).catch(() => { session.loaded = true; });
}

/** Shows saved copies for anything the open (or about-to-open) page has not loaded yet. Instant: no storage read. */
export function seedSavedPages(): void {
  const session = current;
  if (!session) return;
  try {
    seedQueries(session.client, usableRecords(Array.from(session.records.values()), session.userId, Date.now()));
  } catch {
    // Never let a saved copy get in the way of the page loading normally.
  }
}

/** Removes every saved page copy from this browser (sign-out, or signed out). Never takes longer than a second. */
export function forgetSavedPages(): Promise<void> {
  current?.stop();
  current = null;
  pending = new Map();
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  stored = Promise.resolve([]);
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
  return Promise.race([cleared, new Promise<void>((resolve) => setTimeout(resolve, FORGET_WAIT_MS))]);
}
