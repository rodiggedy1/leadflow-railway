/** One read of the Waiting on reply list serves every board for a minute (each board's top bar asks for it). */
import { listWaitingOnReply, type WaitingRow } from "./waitingOnReply";

export const CACHE_MS = 60_000;
let cached: { atMs: number; rows: WaitingRow[] } | null = null;
let pending: Promise<WaitingRow[]> | null = null;

export async function cachedWaitingOnReply(db: unknown, nowMs: number): Promise<{ rows: WaitingRow[]; generatedAtMs: number }> {
  if (cached && nowMs - cached.atMs < CACHE_MS) return { rows: cached.rows, generatedAtMs: cached.atMs };
  if (!pending) {
    pending = listWaitingOnReply(db, nowMs)
      .then(rows => { cached = { atMs: nowMs, rows }; return rows; })
      .finally(() => { pending = null; });
  }
  const rows = await pending;
  return { rows, generatedAtMs: cached?.atMs ?? nowMs };
}

/** After Done / Not needed, the next read is fresh. */
export function forgetWaitingOnReply(): void {
  cached = null;
}
