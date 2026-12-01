import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { opsChatProcedure, router } from "./_core/trpc";

/** "What Instinct knows" (owner-approved 2026-12-01): the AI's own booking information and customer card for one SMS
 * conversation, read-only, for the panel in the conversation. Same staff access as the conversation itself. */
export const instinctCustomerCardRouter = router({
  get: opsChatProcedure.input(z.object({ sessionId: z.number().int().positive() }).strict()).query(async ({ input }) => {
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable." });
    return (await import("./instinct/customerCardView")).conversationCustomerCard(db, input.sessionId);
  }),
});
