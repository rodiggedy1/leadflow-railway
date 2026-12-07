import { eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { agents } from "../drizzle/schema";
import { agentProcedure, publicProcedure, router } from "./_core/trpc";
import { getDb } from "./db";
import { getStripeClient } from "./stripeClient";
import { confirmPaymentLink, createPaymentLink, getPaymentLink, paymentLinkState, sendPaymentLink, startPaymentLinkSetup, toTrpc, type LinkStripe } from "./bookingPaymentLink";

/** Booking payment link (owner-approved 2026-12-03): staff copy/text it from the Booking CRM; the customer adds a card. */
async function requireDb() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  return db;
}
async function activeStaffDb(agentId: number) {
  const db = await requireDb();
  const [agent] = await db.select({ isActive: agents.isActive }).from(agents).where(eq(agents.id, agentId)).limit(1);
  if (!agent || agent.isActive !== 1) throw new TRPCError({ code: "UNAUTHORIZED", message: "An active staff session is required." });
  return db;
}
const run = <T>(work: () => Promise<T>) => work().catch(toTrpc);
const stripe = () => getStripeClient() as unknown as LinkStripe;
const bookingInput = z.object({ bookingId: z.number().int().positive() });
const tokenInput = z.object({ token: z.string().min(1).max(64) });

export const bookingPaymentLinkRouter = router({
  state: agentProcedure.input(bookingInput).query(({ input, ctx }) => run(async () => paymentLinkState(await activeStaffDb(ctx.agent.agentId), input.bookingId))),
  create: agentProcedure.input(bookingInput).mutation(({ input, ctx }) => run(async () => createPaymentLink(await activeStaffDb(ctx.agent.agentId), input.bookingId))),
  send: agentProcedure.input(bookingInput.extend({ token: z.string().min(1).max(64), message: z.string().trim().min(1).max(1600), confirmed: z.literal(true) }))
    .mutation(({ input, ctx }) => run(async () => {
      const db = await activeStaffDb(ctx.agent.agentId);
      const { sendSms } = await import("./openphone");
      return sendPaymentLink(db, input, sendSms);
    })),
  // Customer page (public; the link itself is the permission).
  open: publicProcedure.input(tokenInput).query(({ input }) => run(async () => getPaymentLink(await requireDb(), input.token))),
  startSetup: publicProcedure.input(tokenInput).mutation(({ input }) => run(async () => startPaymentLinkSetup(await requireDb(), stripe(), input.token))),
  confirm: publicProcedure.input(tokenInput.extend({ paymentMethodId: z.string().regex(/^pm_[A-Za-z0-9_]{1,60}$/) }))
    .mutation(({ input }) => run(async () => confirmPaymentLink(await requireDb(), stripe(), input))),
});
