// Instant texts (owner-approved 2026-12-22, "Approve instant texts"). A text window's history is fetched on its own (it
// never waits for the customer's booking history, team or AI-pause lookups), kept for 30 minutes so a conversation opened
// again shows at once (then refreshes quietly), and loaded ahead when the mouse rests on a text. Read only: nothing here
// sends a text, saves anything or changes a conversation.
import { useCallback, useEffect, useRef } from "react";
import { trpc } from "@/lib/trpc";

/** How long an opened (or pre-loaded) conversation's history stays ready in this tab. */
export const TEXT_HISTORY_KEEP_MS = 30 * 60_000;
/** A pre-loaded history younger than this is not fetched again by another pre-load. */
export const TEXT_PRELOAD_FRESH_MS = 30_000;
/** The mouse must rest this long on a text before it is pre-loaded (passing over the list loads nothing). */
export const TEXT_PRELOAD_DELAY_MS = 120;

/** Shared by the text window's own query and the pre-load, so both use the same request on its own. */
export const TEXT_HISTORY_OPTIONS = { gcTime: TEXT_HISTORY_KEEP_MS, trpc: { context: { batch: "none" } } } as const;

/** Pre-loads a conversation's text history after the mouse rests on it. Returns start/cancel for hover handlers. */
export function usePreloadTextHistory() {
  const utils = trpc.useUtils();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const preload = useCallback((sessionId: number) => {
    cancel();
    if (!Number.isSafeInteger(sessionId) || sessionId <= 0) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      void utils.leads.getCsConversation.prefetch({ sessionId }, { staleTime: TEXT_PRELOAD_FRESH_MS, ...TEXT_HISTORY_OPTIONS }).catch(() => undefined);
    }, TEXT_PRELOAD_DELAY_MS);
  }, [cancel, utils]);
  useEffect(() => cancel, [cancel]);
  return { preload, cancel };
}
