/**
 * The Cancel button under an AI teammate's timer (owner-approved 2026-12-20, server/maya/timers.ts). Anyone in the chat
 * can cancel a timer that is still waiting; the card then says who cancelled it.
 */
import { z } from "zod";
import { getDb } from "./db";
import { opsChatProcedure, router } from "./_core/trpc";
import { cancelTimer } from "./maya/timers";

export const agentTimerRouter = router({
  cancel: opsChatProcedure.input(z.object({ messageId: z.number().int().positive(), timerId: z.string().min(1).max(64) })).mutation(async ({ input, ctx }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const by = (ctx as { opsCaller?: { name?: string } }).opsCaller?.name || "Someone";
    const cancelled = await cancelTimer(db, input.messageId, input.timerId, by);
    if (!cancelled) return { cancelled: false as const, reason: "This timer isn't waiting any more (it already ran or was cancelled)." };
    try {
      const { broadcastOpsUpdate } = await import("./sseBroadcast");
      broadcastOpsUpdate("new_message" as never, { channel: cancelled.row.channel ?? "command", threadParentId: cancelled.row.threadParentId ?? undefined } as never);
    } catch { /* a screen refresh only */ }
    return { cancelled: true as const };
  }),
});
