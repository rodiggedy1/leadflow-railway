// Faster Inbox (owner-approved 2026-12-18): a copy of the first page of the Inbox list kept in this browser, so the
// page shows the list the moment it opens and then refreshes quietly. Only the default view (open conversations,
// no search, first 50) is kept. It expires after 6 hours, and the page always replaces it with fresh data.
// Reading or writing it can fail (private window, storage off): the page then simply loads normally.

export const INBOX_PAGE_SIZE = 50;
export const INBOX_CACHE_KEY = "bb-inbox-list-v1";
export const INBOX_CACHE_MAX_AGE_MS = 6 * 60 * 60 * 1000;

export type InboxCacheEntry<Row> = { savedAt: number; rows: Row[]; names: Record<string, string> };

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function storage(): StorageLike | null {
  try { return typeof window !== "undefined" ? window.localStorage : null; } catch { return null; }
}

export function readInboxCache<Row>(now = Date.now(), store: StorageLike | null = storage()): InboxCacheEntry<Row> | null {
  if (!store) return null;
  try {
    const raw = store.getItem(INBOX_CACHE_KEY);
    if (!raw) return null;
    const entry = JSON.parse(raw) as InboxCacheEntry<Row>;
    if (!entry || !Array.isArray(entry.rows) || typeof entry.savedAt !== "number") return null;
    if (now - entry.savedAt > INBOX_CACHE_MAX_AGE_MS || entry.savedAt > now + 60_000) { store.removeItem(INBOX_CACHE_KEY); return null; }
    return { savedAt: entry.savedAt, rows: entry.rows, names: entry.names && typeof entry.names === "object" ? entry.names : {} };
  } catch {
    return null;
  }
}

export function writeInboxCache<Row>(rows: Row[], names: Record<string, string>, now = Date.now(), store: StorageLike | null = storage()): void {
  if (!store) return;
  try {
    store.setItem(INBOX_CACHE_KEY, JSON.stringify({ savedAt: now, rows: rows.slice(0, INBOX_PAGE_SIZE), names }));
  } catch { /* storage full or blocked: skip */ }
}
