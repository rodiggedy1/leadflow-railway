/**
 * Try again after a decline (owner-approved 2026-12-04, booking MIB-B73D5236B752).
 *
 * When Stripe declines a booking's hold or charge, the booking's payment is marked "failed" and the attempt stays on
 * record, so "Place hold" and "Charge" refused every new try on the same card. When staff press one of them again,
 * this first asks Stripe what happened to this booking's earlier attempts:
 *  - every one of them was declined (or cancelled) and none went through or is still open → the attempts are closed
 *    as declined and the booking is back to "card on file", so the new hold or charge goes ahead (with a new Stripe
 *    request key, so Stripe does not just repeat its old answer);
 *  - anything unclear (a payment that went through or is still open, an attempt Stripe has no record of, an attempt
 *    started less than 2 minutes ago) → refused, nothing changes, the booking stays for review as before.
 * It only reads from Stripe; nothing is charged here and nothing is sent to anyone.
 */
import type Stripe from "stripe";
import { and, eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { bookingPaymentProfiles, paymentAuthorizations } from "../drizzle/schema";
import { syncNativeBookingPaymentState } from "./bookingLifecycleService";
import { getStripeClient } from "./stripeClient";

type Db = NonNullable<Awaited<ReturnType<typeof import("./db").getDb>>>;
type Attempt = typeof paymentAuthorizations.$inferSelect;

/** An attempt younger than this may still be talking to Stripe. */
export const DECLINE_RETRY_MIN_AGE_MS = 2 * 60 * 1000;
/** How far apart a charge attempt's local record and its Stripe payment may be (a charge request carries no attempt id). */
const MATCH_WINDOW_MS = 10 * 60 * 1000;
/** Stripe states in which no money moved and nothing is pending: declined (needs a new payment method) or cancelled. */
const CLOSED = new Set(["requires_payment_method", "canceled"]);

const review = (message: string): never => { throw new TRPCError({ code: "CONFLICT", message }); };
const affected = (result: unknown) => {
  const candidate = result as { affectedRows?: number } | Array<{ affectedRows?: number }>;
  return Array.isArray(candidate) ? Number(candidate[0]?.affectedRows ?? 0) : Number(candidate?.affectedRows ?? 0);
};

function matchIntent(attempt: Attempt, intents: Stripe.PaymentIntent[]): Stripe.PaymentIntent | undefined {
  if (attempt.stripePaymentIntentId) return intents.find(intent => intent.id === attempt.stripePaymentIntentId);
  if (attempt.operation === "authorization") return intents.find(intent => intent.metadata?.leadflowAuthorizationAttemptId === String(attempt.id));
  const startedAt = new Date(attempt.createdAt).getTime();
  return intents.find(intent => intent.metadata?.operation === attempt.operation && intent.amount === attempt.amountCents
    && Math.abs(intent.created * 1000 - startedAt) <= MATCH_WINDOW_MS);
}

/** Called by "Place hold" and "Charge" before they start. Does nothing (and asks Stripe nothing) for a booking that wasn't declined. */
export async function releaseDeclinedBookingPayment(db: Db, bookingId: number, agentName: string, stripeClient: () => Stripe = getStripeClient, now = Date.now()): Promise<"released" | "nothing"> {
  const [profile] = await db.select().from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, bookingId)).limit(1);
  if (!profile?.stripePaymentMethodId) return "nothing";
  const open = await db.select().from(paymentAuthorizations)
    .where(and(eq(paymentAuthorizations.bookingPaymentProfileId, profile.id), eq(paymentAuthorizations.status, "pending_card")));
  const declined = profile.paymentStatus === "failed";
  // A saved card with an attempt left open by an earlier decline (e.g. a new card was saved through the link since).
  const leftOpen = profile.paymentStatus === "card_on_file" && open.length > 0;
  if (!declined && !leftOpen) return "nothing";
  // (An attempt without a readable start time counts as just started.)
  if (open.some(attempt => !(now - new Date(attempt.createdAt).getTime() >= DECLINE_RETRY_MIN_AGE_MS)))
    review("A payment attempt on this booking started less than 2 minutes ago. Wait a moment and try again.");

  // Every Stripe payment made for THIS booking's payment record, on every customer its attempts used.
  const customers = Array.from(new Set([profile.stripeCustomerId, ...open.map(attempt => attempt.stripeCustomerId)].filter((id): id is string => Boolean(id))));
  const intents: Stripe.PaymentIntent[] = [];
  const stripe = stripeClient();
  for (const customer of customers) {
    const page = await stripe.paymentIntents.list({ customer, limit: 100 });
    if (page.has_more) review("This customer has too many Stripe payments to check automatically. Check Stripe; the booking stays for review.");
    intents.push(...page.data.filter(intent => intent.metadata?.bookingId === String(bookingId) && intent.metadata?.bookingPaymentProfileId === String(profile.id)));
  }
  if (intents.some(intent => intent.status === "succeeded"))
    review("Stripe shows a payment already went through for this booking. Check Stripe before charging again.");
  if (intents.some(intent => !CLOSED.has(intent.status)))
    review("Stripe shows a hold or payment still open on this booking. Check Stripe before trying again.");
  if (!intents.some(intent => intent.status === "requires_payment_method"))
    review("Stripe has no declined payment for this booking, so it can't be retried automatically. The booking stays for review.");
  const matches = open.map(attempt => ({ attempt, intent: matchIntent(attempt, intents) }));
  if (matches.some(match => !match.intent))
    review("Stripe has no record of an earlier payment attempt on this booking. Check Stripe; the booking stays for review.");

  await db.transaction(async tx => {
    const [locked] = await tx.select().from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.id, profile.id)).limit(1).for("update");
    if (!locked || locked.version !== profile.version || locked.paymentStatus !== profile.paymentStatus || locked.stripePaymentMethodId !== profile.stripePaymentMethodId)
      review("The booking's payment changed while checking Stripe. Please try again.");
    for (const { attempt, intent } of matches) {
      const closed = await tx.update(paymentAuthorizations).set({ status: "failed", stripePaymentIntentId: intent!.id,
        errorMessage: `Declined by Stripe (checked when ${agentName} tried again). ${attempt.errorMessage ?? ""}`.trim().slice(0, 1000) })
        .where(and(eq(paymentAuthorizations.id, attempt.id), eq(paymentAuthorizations.status, "pending_card")));
      if (affected(closed) !== 1) review("The booking's payment changed while checking Stripe. Please try again.");
    }
    // A new version gives the next hold or charge a new Stripe request key.
    await tx.update(bookingPaymentProfiles).set({ paymentStatus: "card_on_file", failureCode: null, failureMessage: null,
      version: locked!.version + 1, updatedAt: new Date(now) }).where(eq(bookingPaymentProfiles.id, profile.id));
    await syncNativeBookingPaymentState(tx, { bookingId, paymentStatus: "card_on_file" });
  });
  return "released";
}
