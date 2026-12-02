import { useEffect, useRef } from "react";

type CleanerPortalUpdateCallbacks = {
  onJobsChanged?: () => void;
};

const MIN_RETRY_MS = 5_000;
const MAX_RETRY_MS = 60_000;
// Owner, 2026-12-02: the portal must stay current without a manual refresh, even when a phone's connection dies silently.
// The server sends a "ping" every 25 s; nothing heard for 70 s means the connection is dead, so the portal reconnects.
const STALE_AFTER_MS = 70_000;
/** Quiet backup reload of the team's jobs while the portal is on screen. */
export const CLEANER_PORTAL_BACKUP_REFRESH_MS = 60_000;
const CHECK_EVERY_MS = 15_000;
/** Coming back to the screen and the backup reload never run twice within this time. */
const MIN_GAP_MS = 2_000;

/**
 * Maintains the Cleaner Portal's dedicated, cookie-authenticated SSE connection.
 * The stream contains only a generic jobs-changed hint. Every connection invokes
 * the same callback once to catch an update before subscription or while disconnected.
 * Safety net (owner, 2026-12-02): the jobs are also re-read when the portal comes back on screen and every minute while it
 * is on screen, and a connection that has gone quiet is replaced. Only the existing team-owned queries are re-read.
 */
export function useCleanerPortalUpdates(
  callbacks: CleanerPortalUpdateCallbacks,
  options?: { enabled?: boolean },
): void {
  const callbacksRef = useRef(callbacks);
  callbacksRef.current = callbacks;
  const connectedOnceRef = useRef(false);
  const enabled = options?.enabled ?? true;

  useEffect(() => {
    if (!enabled) {
      connectedOnceRef.current = false;
      return;
    }
    if (typeof EventSource === "undefined") return;

    let stream: EventSource | null = null;
    let retryDelay = MIN_RETRY_MS;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;
    let lastHeardAt = Date.now();
    let lastRefreshAt = Date.now();

    const refresh = () => {
      lastRefreshAt = Date.now();
      callbacksRef.current.onJobsChanged?.();
    };
    const heard = () => { lastHeardAt = Date.now(); };
    const onScreen = () => typeof document === "undefined" || document.visibilityState !== "hidden";

    const connect = () => {
      if (disposed) return;
      lastHeardAt = Date.now();
      stream = new EventSource("/api/cleaner-portal-stream", { withCredentials: true });

      stream.addEventListener("connected", () => {
        retryDelay = MIN_RETRY_MS;
        heard();
        refresh();
        connectedOnceRef.current = true;
      });

      stream.addEventListener("ping", heard);

      stream.addEventListener("cleaner_portal_update", (event: MessageEvent) => {
        heard();
        try {
          const update = JSON.parse(event.data) as { type?: string };
          if (update.type === "jobs_changed") refresh();
        } catch {
          // Ignore malformed refresh hints. The next valid update or reconnect re-syncs.
        }
      });

      stream.onerror = () => {
        stream?.close();
        stream = null;
        if (disposed) return;
        const jitter = retryDelay * 0.2 * (Math.random() * 2 - 1);
        const delay = Math.round(retryDelay + jitter);
        retryTimer = setTimeout(() => {
          retryTimer = null;
          retryDelay = Math.min(retryDelay * 2, MAX_RETRY_MS);
          connect();
        }, delay);
      };
    };

    /** Replaces a dead or quiet connection at once; the new connection re-reads the jobs when it opens. */
    const reconnectNow = () => {
      if (disposed) return;
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
      stream?.close();
      stream = null;
      retryDelay = MIN_RETRY_MS;
      connect();
    };
    const quiet = () => Date.now() - lastHeardAt > STALE_AFTER_MS;

    // Back on screen (phone unlocked, tab reopened, network back): re-read the jobs now and replace a dead connection.
    const onBack = () => {
      if (disposed || !onScreen()) return;
      if (!stream || quiet()) reconnectNow();
      if (Date.now() - lastRefreshAt >= MIN_GAP_MS) refresh();
    };
    // While on screen: replace a quiet connection, and re-read the jobs at least once a minute.
    const check = () => {
      if (disposed || !onScreen()) return;
      if (stream && quiet()) reconnectNow();
      if (Date.now() - lastRefreshAt >= CLEANER_PORTAL_BACKUP_REFRESH_MS) refresh();
    };

    connect();
    const checkTimer = typeof setInterval === "function" ? setInterval(check, CHECK_EVERY_MS) : null;
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onBack);
    if (typeof window !== "undefined") {
      window.addEventListener("focus", onBack);
      window.addEventListener("online", onBack);
      window.addEventListener("pageshow", onBack);
    }
    return () => {
      disposed = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (checkTimer !== null) clearInterval(checkTimer);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onBack);
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", onBack);
        window.removeEventListener("online", onBack);
        window.removeEventListener("pageshow", onBack);
      }
      stream?.close();
    };
  }, [enabled]);
}
