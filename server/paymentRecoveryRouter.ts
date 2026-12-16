/**
 * Command Chat "Payment declined" card (owner-approved 2026-12-16): the card asks for its own up-to-date state while it is
 * shown (closes itself when settled, cancelled or set to $0; turns "Ready to retry" when a new card was saved). Retry and
 * the card link use the existing actions; nothing here talks to Stripe or sends anything.
 */
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { agentProcedure, router } from "./_core/trpc";
import { getDb } from "./db";
import { checkPaymentRecoveryCard } from "./paymentRecovery";

export const paymentRecoveryRouter = router({
  check: agentProcedure.input(z.object({ messageId: z.number().int().positive() }).strict()).query(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable." });
    const result = await checkPaymentRecoveryCard(db, input.messageId);
    if (!result) throw new TRPCError({ code: "NOT_FOUND", message: "That Payment declined card was not found." });
    return result;
  }),
});
