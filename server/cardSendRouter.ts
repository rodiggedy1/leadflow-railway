/**
 * Send it / Don't send (and Call / Don't call) under what an AI teammate wants to send from a card (owner, 2026-12-30,
 * server/maya/cardSends.ts). Anyone in the chat can answer; the card then says who did.
 */
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { getDb } from "./db";
import { opsChatProcedure, router } from "./_core/trpc";

export const cardSendRouter = router({
  answer: opsChatProcedure.input(z.object({ messageId: z.number().int().positive(), send: z.boolean() })).mutation(async ({ input, ctx }) => {
    const db = await getDb();
    if (!db) throw new Error("DB unavailable");
    const caller = (ctx as { opsCaller?: { id?: string; name?: string } }).opsCaller, by = caller?.name || "Someone";
    const [{ answerCardSendLive }, { CardSendError }] = await Promise.all([import("./maya/cardSendsLive"), import("./maya/cardSends")]);
    try { return await answerCardSendLive(db, { ...input, by, ...(caller?.id && caller.name ? { person: { id: caller.id, name: caller.name } } : {}) }); }
    catch (error) {
      if (error instanceof CardSendError) throw new TRPCError({ code: "PRECONDITION_FAILED", message: error.message });
      throw error;
    }
  }),
});
