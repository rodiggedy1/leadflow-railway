/**
 * Per-appointment Pre-authorize → Charge / Release (owner-approved 2026-12-02). Staff only, one appointment at a time,
 * each press confirmed in the booking. See visitPaymentService for the safeguards.
 */
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { agentProcedure, router } from "./_core/trpc";
import { getDb } from "./db";
import { getStripeClient } from "./stripeClient";
import { chargeVisit, preauthorizeVisit, recheckVisitPayment, releaseVisit, VisitPaymentError, visitPaymentState, type VisitStripe } from "./visitPaymentService";
import { explainFailedPreauthorization, RemovedCardError, removedCardCheck, useCurrentCard, type RemovedCardStripe } from "./removedCardHelp";

async function dbRequired() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable." });
  return db;
}
const stripe = () => getStripeClient() as unknown as VisitStripe;
const cardStripe = () => getStripeClient() as unknown as RemovedCardStripe;
const actorOf = (ctx: { agent?: { agentName: string } | null }) => ({ agentName: ctx.agent?.agentName ?? "admin" });
async function run<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); }
  catch (error) {
    if (error instanceof VisitPaymentError || error instanceof RemovedCardError) throw new TRPCError({ code: error.code, message: error.message });
    throw error;
  }
}
const ids = { bookingId: z.number().int().positive(), paymentId: z.number().int().positive() };
/** A failed pre-authorization whose card was removed in Stripe gets a plain message (owner-approved 2026-12-24). Never throws. */
async function explained<T extends { id: number; status: string; message: string | null }>(result: T): Promise<T> {
  if (result.status !== "failed") return result;
  try {
    const message = await explainFailedPreauthorization(await dbRequired(), cardStripe(), result.id);
    return message ? { ...result, message } : result;
  } catch { return result; }
}

/** After a pre-authorization's answer is recorded: a decline opens (or updates) the Command Chat "Payment declined" card; a
 * success closes it (owner, 2026-12-16). Never changes the answer staff see, except that a failure whose card was removed in
 * Stripe first gets the plain message (owner-approved 2026-12-24), so the card and the Payments page show it too. */
async function followUp<T extends { id: number; status: string; message: string | null }>(answer: T, ctx: { agent?: { agentId?: number | string; agentName: string } | null }): Promise<T> {
  const result = await explained(answer);
  try {
    const { notePreauthOutcome } = await import("./paymentRecovery");
    const actor = ctx.agent?.agentId !== undefined && ctx.agent?.agentName ? { id: String(ctx.agent.agentId), name: ctx.agent.agentName } : null;
    await notePreauthOutcome(await dbRequired(), result.id, actor);
  } catch { /* the pre-authorization's answer stands */ }
  return result;
}
export const visitPaymentRouter = router({
  forBooking: agentProcedure.input(z.object({ bookingId: z.number().int().positive() })).query(({ input }) => run(async () => visitPaymentState(await dbRequired(), input.bookingId))),
  preauthorize: agentProcedure
    .input(z.object({ bookingId: z.number().int().positive(), jobId: z.number().int().positive(), expectedAmountCents: z.number().int().positive().safe(), confirmed: z.literal(true) }))
    .mutation(({ input, ctx }) => run(async () => followUp(await preauthorizeVisit(await dbRequired(), stripe(), input, actorOf(ctx as never)), ctx as never))),
  checkAgain: agentProcedure.input(z.object(ids)).mutation(({ input, ctx }) => run(async () => followUp(await recheckVisitPayment(await dbRequired(), stripe(), input), ctx as never))),
  charge: agentProcedure
    .input(z.object({ ...ids, expectedAmountCents: z.number().int().positive().safe(), confirmed: z.literal(true) }))
    .mutation(({ input, ctx }) => run(async () => chargeVisit(await dbRequired(), stripe(), input, actorOf(ctx as never)))),
  // Removed saved card (owner-approved 2026-12-24): is the booking's card still on its Stripe customer, and their current card.
  cardCheck: agentProcedure.input(z.object({ bookingId: z.number().int().positive() })).query(({ input }) => run(async () => removedCardCheck(await dbRequired(), cardStripe(), input.bookingId))),
  useCurrentCard: agentProcedure
    .input(z.object({ bookingId: z.number().int().positive(), last4: z.string().regex(/^\d{4}$/), expMonth: z.number().int().nullable(), expYear: z.number().int().nullable(), confirmed: z.literal(true) }))
    .mutation(({ input, ctx }) => run(async () => useCurrentCard(await dbRequired(), cardStripe(), input, actorOf(ctx as never)))),
  release: agentProcedure
    .input(z.object({ ...ids, confirmed: z.literal(true) }))
    .mutation(({ input, ctx }) => run(async () => releaseVisit(await dbRequired(), stripe(), input, actorOf(ctx as never)))),
});
