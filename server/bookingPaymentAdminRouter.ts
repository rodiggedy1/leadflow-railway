import Stripe from "stripe";
import { and, desc, eq, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  bookingFunnelRecords,
  bookingPaymentProfiles,
  bookings,
  customerPortalServiceRequests,
  paymentAuthorizations,
  stripeCustomers,
} from "../drizzle/schema";
import { agentProcedure, router } from "./_core/trpc";
import { getDb } from "./db";
import { getStripeClient } from "./stripeClient";
import {
  bookingPaymentIdempotencyKey,
  bookingPaymentMetadata,
} from "./bookingPaymentService";
import {
  BOOKING_PAYMENT_CONSENT_TEXT,
  BOOKING_PAYMENT_CONSENT_VERSION,
} from "../shared/bookingPayment";
import { createCanonicalBookingPortalHandoff } from "./customerPortalService";
import { TRPCError } from "@trpc/server";
import { syncNativeBookingPaymentState } from "./bookingLifecycleService";
import { broadcastOpsUpdate } from "./sseBroadcast";
import { finalizeCanonicalBooking, finalizeCanonicalCardOnFile, startCanonicalCardSetup } from "./bookingPaymentEngine";
import { verifyCanonicalCardSetup } from "./bookingPaymentVerification";
import { authorizeCanonicalBookingHold, captureCanonicalPaymentIntent, cancelCanonicalPaymentIntent, chargeCanonicalSavedCard } from "./bookingPaymentActionsEngine";
import { withUnclaimedNativeFirstVisit } from "./payableInvoiceBookingGuard";
import { releaseDeclinedBookingPayment } from "./bookingPaymentDeclineRetry";
import { internalBookingHandoffRouter } from "./internalBookingHandoffRouter";
import { effectiveNativeVisitAmount } from "../shared/nativeBookingManualAmounts";
import { billedThroughLaunch27, LAUNCH27_BILLED_MESSAGE } from "./launch27CardMigration";
import { visitPaymentRouter } from "./visitPaymentRouter";

const confirmedBookingInput = z.object({
  bookingId: z.number().int().positive(),
  confirmed: z.literal(true),
});
const confirmedPortalRequestInput = z.object({
  requestId: z.number().int().positive(),
  confirmed: z.literal(true),
});
type PortalRequest = typeof customerPortalServiceRequests.$inferSelect;

async function paymentTargetOrThrow(bookingId: number, collecting = false) {
  const db = await getDb();
  if (!db)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Database unavailable",
    });
  const [booking] = await db
    .select()
    .from(bookings)
    .where(eq(bookings.id, bookingId))
    .limit(1);
  if (!booking)
    throw new TRPCError({ code: "NOT_FOUND", message: "Booking not found" });
  // Owner rule (2026-12-02): no new hold or charge for a migrated Launch27 customer until billing is switched to LeadFlow.
  if (collecting && await billedThroughLaunch27(db, booking))
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: LAUNCH27_BILLED_MESSAGE });
  const [profile] = await db
    .select()
    .from(bookingPaymentProfiles)
    .where(eq(bookingPaymentProfiles.bookingId, bookingId))
    .limit(1);
  if (!profile || !profile.stripeCustomerId || !profile.stripePaymentMethodId) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "No booking-bound saved card found.",
    });
  }
  return { db, booking, profile };
}

function stripeFailureMessage(error: unknown, fallback: string) {
  return (error as Stripe.StripeRawError)?.message ?? fallback;
}
function affectedRows(result: unknown): number {
  const candidate = result as { affectedRows?: number };
  if (typeof candidate.affectedRows === "number") return candidate.affectedRows;
  if (Array.isArray(result) && typeof result[0]?.affectedRows === "number")
    return result[0].affectedRows;
  return 0;
}

async function portalRequestPaymentTargetOrThrow(requestId: number) {
  const db = await getDb();
  if (!db)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Database unavailable",
    });
  const [request] = await db
    .select()
    .from(customerPortalServiceRequests)
    .where(eq(customerPortalServiceRequests.id, requestId))
    .limit(1);
  if (!request)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Service request not found",
    });
  if (!request.stripePaymentMethodId || !request.paymentLast4) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "No saved card was selected for this service request.",
    });
  }
  return { db, request };
}

async function portalRequestStripeCardOrThrow(request: PortalRequest) {
  const stripe = getStripeClient();
  const paymentMethod = await stripe.paymentMethods.retrieve(
    request.stripePaymentMethodId!
  );
  if (
    paymentMethod.type !== "card" ||
    !paymentMethod.card ||
    !paymentMethod.customer ||
    paymentMethod.card.last4 !== request.paymentLast4
  ) {
    throw new TRPCError({
      code: "CONFLICT",
      message: "The selected request card is no longer available for charging.",
    });
  }
  return {
    stripe,
    customerId:
      typeof paymentMethod.customer === "string"
        ? paymentMethod.customer
        : paymentMethod.customer.id,
  };
}

async function activePortalRequestHold(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  requestId: number
) {
  const [authorization] = await db
    .select()
    .from(paymentAuthorizations)
    .where(
      and(
        eq(paymentAuthorizations.customerPortalServiceRequestId, requestId),
        or(
          eq(paymentAuthorizations.status, "authorized"),
          eq(paymentAuthorizations.status, "pending_card")
        )
      )
    )
    .orderBy(desc(paymentAuthorizations.createdAt))
    .limit(1);
  return authorization ?? null;
}

export const bookingPaymentAdminRouter = router({
  handoff: internalBookingHandoffRouter,
  // Per-appointment Pre-authorize → Charge / Release (owner-approved 2026-12-02).
  visits: visitPaymentRouter,
  startInternalCardSetup: agentProcedure
    .input(z.object({ bookingId: z.number().int().positive() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Database unavailable",
        });
      const [booking] = await db
        .select()
        .from(bookings)
        .where(eq(bookings.id, input.bookingId))
        .limit(1);
      if (!booking)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Booking not found",
        });
      const [funnel] = await db
        .select()
        .from(bookingFunnelRecords)
        .where(eq(bookingFunnelRecords.bookingId, booking.id))
        .limit(1);
      if (!funnel)
        throw new TRPCError({
          code: "CONFLICT",
          message: "This booking is missing its payment funnel.",
        });
      let [profile] = await db
        .select()
        .from(bookingPaymentProfiles)
        .where(eq(bookingPaymentProfiles.bookingId, booking.id))
        .limit(1);
      if (!profile) {
        const now = new Date();
        try {
          await db.insert(bookingPaymentProfiles).values({
            bookingId: booking.id,
            funnelRecordId: funnel.id,
            paymentStatus: "not_started",
            version: 1,
            createdAt: now,
            updatedAt: now,
          });
        } catch (error) {
          const candidate = error as {
            code?: string;
            errno?: number;
            message?: string;
          };
          const duplicate =
            candidate.code === "ER_DUP_ENTRY" ||
            candidate.errno === 1062 ||
            candidate.message?.includes("Duplicate entry") === true;
          if (!duplicate) throw error;
        }
        [profile] = await db
          .select()
          .from(bookingPaymentProfiles)
          .where(eq(bookingPaymentProfiles.bookingId, booking.id))
          .limit(1);
      }
      if (!profile)
        throw new TRPCError({
          code: "CONFLICT",
          message: "This booking is missing its payment profile.",
        });
      const setup = await startCanonicalCardSetup(db, {
        bookingId: booking.id,
        customerName: booking.customerName,
        profile,
      });
      if (setup.alreadyComplete) {
        await finalizeCanonicalBooking(db, {
          bookingId: booking.id,
          funnelId: funnel.id,
        });
      }
      return setup;
    }),
  switchInternalPaymentMethod: agentProcedure
    .input(
      z.object({
        bookingId: z.number().int().positive(),
        paymentMethod: z.enum(["card", "cashapp", "invoice"]),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Database unavailable",
        });
      const [booking] = await db
        .select()
        .from(bookings)
        .where(eq(bookings.id, input.bookingId))
        .limit(1);
      if (!booking)
        throw new TRPCError({ code: "NOT_FOUND", message: "Booking not found" });
      const [profile] = await db
        .select()
        .from(bookingPaymentProfiles)
        .where(eq(bookingPaymentProfiles.bookingId, input.bookingId))
        .limit(1);
      if (!profile)
        throw new TRPCError({
          code: "CONFLICT",
          message: "This booking is missing its payment profile.",
        });
      if (profile.paymentStatus === "card_on_file" || profile.stripePaymentMethodId)
        throw new TRPCError({
          code: "CONFLICT",
          message: "The payment method cannot be changed after the card is saved.",
        });
      if (profile.stripeSetupIntentId) {
        const stripe = getStripeClient();
        const setupIntent = await stripe.setupIntents.retrieve(profile.stripeSetupIntentId);
        if (setupIntent.status !== "canceled" && setupIntent.status !== "succeeded")
          await stripe.setupIntents.cancel(profile.stripeSetupIntentId);
      }
      const [funnel] = await db
        .select()
        .from(bookingFunnelRecords)
        .where(eq(bookingFunnelRecords.bookingId, input.bookingId))
        .limit(1);
      await db.transaction(async tx => {
        await tx
          .update(bookingPaymentProfiles)
          .set({
            paymentStatus: "not_started",
            stripeCustomerId: null,
            stripeSetupIntentId: null,
            stripePaymentIntentId: null,
            cardBrand: null,
            cardLast4: null,
            cardExpMonth: null,
            cardExpYear: null,
            version: sql`${bookingPaymentProfiles.version} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(bookingPaymentProfiles.id, profile.id));
        await tx.execute(
          sql`UPDATE ${bookings} SET paymentMethod = ${input.paymentMethod}, status = 'needs_attention', updatedAt = NOW(3) WHERE id = ${input.bookingId}`
        );
        await syncNativeBookingPaymentState(tx, {
          bookingId: input.bookingId,
          paymentStatus: "not_started",
          paymentBrand: null,
          paymentLast4: null,
        });
        if (funnel)
          await tx
            .update(bookingFunnelRecords)
            .set({
              stripeCustomerId: null,
              stripePaymentMethodId: null,
              paymentBrand: null,
              paymentLast4: null,
              updatedAt: new Date(),
            })
            .where(eq(bookingFunnelRecords.id, funnel.id));
      });
      broadcastOpsUpdate("booking_funnel_update");
      return { bookingId: input.bookingId, paymentMethod: input.paymentMethod };
    }),
  confirmInternalCardSetup: agentProcedure
    .input(
      z.object({
        bookingId: z.number().int().positive(),
        setupIntentId: z.string().min(1),
        paymentMethodId: z.string().min(1),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Database unavailable",
        });
      const [booking] = await db
        .select()
        .from(bookings)
        .where(eq(bookings.id, input.bookingId))
        .limit(1);
      if (!booking)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Booking not found",
        });
      const [profile] = await db
        .select()
        .from(bookingPaymentProfiles)
        .where(eq(bookingPaymentProfiles.bookingId, booking.id))
        .limit(1);
      if (!profile)
        throw new TRPCError({
          code: "CONFLICT",
          message: "This booking is missing its payment profile.",
        });
      const [funnel] = await db
        .select()
        .from(bookingFunnelRecords)
        .where(eq(bookingFunnelRecords.bookingId, booking.id))
        .limit(1);
      if (!funnel)
        throw new TRPCError({
          code: "CONFLICT",
          message: "This booking is missing its payment funnel.",
        });
      const stripe = getStripeClient();
      const paymentMethod = await verifyCanonicalCardSetup(stripe, {
        setupIntentId: input.setupIntentId,
        paymentMethodId: input.paymentMethodId,
        bookingId: booking.id,
        bookingPaymentProfileId: profile.id,
        stripeCustomerId: profile.stripeCustomerId!,
      });
      await finalizeCanonicalCardOnFile(db, {
        bookingId: booking.id,
        profileId: profile.id,
        profileVersion: profile.version,
        funnelId: funnel.id,
        stripeCustomerId: profile.stripeCustomerId!,
        customerName: booking.customerName,
        customerPhone: booking.customerPhone,
        paymentMethod: { id: paymentMethod.id, brand: paymentMethod.card.brand, last4: paymentMethod.card.last4, exp_month: paymentMethod.card.exp_month, exp_year: paymentMethod.card.exp_year },
      });
      await finalizeCanonicalBooking(db, { bookingId: booking.id, funnelId: funnel.id });
      let portalAccessCode: string | null = null;
      try {
        portalAccessCode = await createCanonicalBookingPortalHandoff(db, {
          customerName: booking.customerName,
          customerPhone: booking.customerPhone,
          customerEmail: booking.customerEmail,
        });
      } catch (error) {
        console.error(
          "[BookingPaymentAdminRouter] Customer portal handoff creation failed:",
          error
        );
      }
      return {
        cardBrand: paymentMethod.card.brand,
        cardLast4: paymentMethod.card.last4,
        portalAccessCode,
        directPortalSessionReady: false as const,
      };
    }),

  getForBooking: agentProcedure
    .input(z.object({ bookingId: z.number().int().positive() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Database unavailable",
        });
      const [profile] = await db
        .select()
        .from(bookingPaymentProfiles)
        .where(eq(bookingPaymentProfiles.bookingId, input.bookingId))
        .limit(1);
      const authorizations = profile
        ? await db
            .select()
            .from(paymentAuthorizations)
            .where(
              eq(paymentAuthorizations.bookingPaymentProfileId, profile.id)
            )
            .orderBy(desc(paymentAuthorizations.createdAt))
            .limit(10)
        : [];
      return { profile: profile ?? null, authorizations };
    }),

  getForPortalRequest: agentProcedure
    .input(z.object({ requestId: z.number().int().positive() }))
    .query(async ({ input }) => {
      const { db, request } = await portalRequestPaymentTargetOrThrow(
        input.requestId
      );
      const activeHold = await activePortalRequestHold(db, request.id);
      return {
        requestId: request.id,
        paymentStatus: request.paymentChargedAt
          ? ("captured" as const)
          : ("card_on_file" as const),
        cardBrand: request.paymentBrand,
        cardLast4: request.paymentLast4,
        paymentChargedAt: request.paymentChargedAt,
        activeHold: activeHold
          ? {
              authorizationId: activeHold.id,
              captureBefore: activeHold.captureBefore,
            }
          : null,
      };
    }),

  placeHold: agentProcedure
    .input(confirmedBookingInput.extend({ expectedAmountCents: z.number().int().nonnegative().safe().optional() }))
    .mutation(async ({ input, ctx }) => {
      const { db } = await paymentTargetOrThrow(input.bookingId, true);
      const agentName = ctx.agent?.agentName ?? "admin";
      // Owner, 2026-12-04: after a decline, try again once Stripe confirms the earlier attempt was declined.
      await releaseDeclinedBookingPayment(db, input.bookingId, agentName);
      const { booking, profile, pending, amountCents } = await withUnclaimedNativeFirstVisit(db, input.bookingId, async (tx, { booking, profile }) => {
        if (profile.paymentStatus !== "card_on_file")
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "A verified card on file is required before placing a hold.",
          });
        const amountCents = effectiveNativeVisitAmount(booking, booking.requestedLocalDate, { firstVisit: true });
        if (input.expectedAmountCents !== undefined && input.expectedAmountCents !== amountCents)
          throw new TRPCError({ code: "CONFLICT", message: "The booking amount changed. Refresh the booking and confirm the current hold amount." });
        const existing = await tx
          .select()
          .from(paymentAuthorizations)
          .where(
            and(
              eq(paymentAuthorizations.bookingPaymentProfileId, profile.id),
              or(
                eq(paymentAuthorizations.status, "authorized"),
                eq(paymentAuthorizations.status, "pending_card")
              )
            )
          )
          .limit(1).for("update");
        if (existing[0])
          throw new TRPCError({
            code: "CONFLICT",
            message: "An active hold already exists for this booking.",
          });
        const [pending] = await tx.insert(paymentAuthorizations).values({
          bookingPaymentProfileId: profile.id,
          cleanerJobId: null,
          jobLabel: `Booking ${booking.publicBookingNumber}`,
          customerPhone: booking.customerPhone,
          customerName: booking.customerName,
          stripeCustomerId: profile.stripeCustomerId,
          stripePaymentMethodId: profile.stripePaymentMethodId,
          stripePaymentIntentId: null,
          amountCents,
          currency: "usd",
          operation: "authorization",
          status: "pending_card",
          errorMessage: null,
          createdBy: agentName,
          authorizedAt: null,
          notes: null,
        }).$returningId();
        return { booking, profile, pending, amountCents };
      });
      const stripe = getStripeClient();
      let intent: Stripe.PaymentIntent;
      try {
        intent = await authorizeCanonicalBookingHold(stripe, {
          bookingId: booking.id,
          profileId: profile.id,
          customerId: profile.stripeCustomerId,
          paymentMethodId: profile.stripePaymentMethodId,
          amountCents,
          publicBookingNumber: booking.publicBookingNumber,
          agentName,
          attempt: profile.version,
          authorizationAttemptId: Number(pending.id),
        });
      } catch (error) {
        const message = stripeFailureMessage(error, "Stripe hold failed");
        const statusCode = (error as Stripe.StripeRawError | undefined)?.statusCode;
        const definitiveProviderFailure = typeof statusCode === "number" && statusCode >= 400 && statusCode < 500 && statusCode !== 409 && statusCode !== 429;
        await db.update(paymentAuthorizations).set(
          definitiveProviderFailure
            ? { status: "failed", errorMessage: message }
            : { errorMessage: `Stripe outcome is unknown; awaiting a signed webhook or explicit review. ${message}` }
        ).where(eq(paymentAuthorizations.id, Number(pending.id)));
        if (definitiveProviderFailure) {
          await db.transaction(async tx => {
            await tx.update(bookingPaymentProfiles).set({ paymentStatus: "failed", failureMessage: message, updatedAt: new Date() }).where(eq(bookingPaymentProfiles.id, profile.id));
            await syncNativeBookingPaymentState(tx, { bookingId: booking.id, paymentStatus: "failed" });
          });
        }
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: definitiveProviderFailure
            ? `Stripe hold failed: ${message}`
            : "Stripe did not confirm the hold outcome. The local attempt remains in review to prevent a duplicate charge.",
        });
      }
      if (intent.status !== "requires_capture") {
        await db.update(paymentAuthorizations).set({
          status: intent.status === "canceled" || intent.status === "requires_payment_method" ? "failed" : "pending_card",
          stripePaymentIntentId: intent.id,
          errorMessage: "PaymentIntent did not reach requires_capture",
        }).where(eq(paymentAuthorizations.id, Number(pending.id)));
        await db.transaction(async tx => {
          await tx.update(bookingPaymentProfiles).set({ paymentStatus: "failed", failureMessage: "PaymentIntent did not reach requires_capture", updatedAt: new Date() }).where(eq(bookingPaymentProfiles.id, profile.id));
          await syncNativeBookingPaymentState(tx, { bookingId: booking.id, paymentStatus: "failed" });
        });
        throw new TRPCError({
          code: "CONFLICT",
          message: "Stripe did not authorize this hold.",
        });
      }
      const now = Date.now();
      const captureBefore =
        typeof intent.payment_method_options?.card?.capture_before === "number"
          ? intent.payment_method_options.card.capture_before * 1000
          : null;
      await db.update(paymentAuthorizations).set({
        stripePaymentIntentId: intent.id,
        status: "authorized",
        errorMessage: null,
        authorizedAt: now,
        captureBefore,
      }).where(eq(paymentAuthorizations.id, Number(pending.id)));
      await db
        .update(bookingPaymentProfiles)
        .set({
          paymentStatus: "authorized",
          stripePaymentIntentId: intent.id,
          authorizedAt: now,
          authorizationExpiresAt: captureBefore,
          failureMessage: null,
          updatedAt: new Date(),
        })
        .where(eq(bookingPaymentProfiles.id, profile.id));
      await db.transaction(async tx => {
        await syncNativeBookingPaymentState(tx, {
          bookingId: booking.id,
          paymentStatus: "authorized",
          stripePaymentIntentId: intent.id,
        });
      });
      return {
        authorizationId: Number(pending.id),
        paymentStatus: "authorized" as const,
        captureBefore,
      };
    }),

  captureHold: agentProcedure
    .input(confirmedBookingInput)
    .mutation(async ({ input, ctx }) => {
      const { db } = await paymentTargetOrThrow(input.bookingId);
      const { booking, profile, authorization } = await withUnclaimedNativeFirstVisit(db, input.bookingId, async (tx, { booking, profile }) => {
        const [authorization] = await tx
          .select()
          .from(paymentAuthorizations)
          .where(
            and(
              eq(paymentAuthorizations.bookingPaymentProfileId, profile.id),
              eq(paymentAuthorizations.status, "authorized")
            )
          )
          .orderBy(desc(paymentAuthorizations.createdAt))
          .limit(1).for("update");
        if (!authorization?.stripePaymentIntentId)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "No active booking hold is available to capture.",
          });
        return { booking, profile, authorization: { ...authorization, stripePaymentIntentId: authorization.stripePaymentIntentId } };
      });
      const stripe = getStripeClient();
      const agentName = ctx.agent?.agentName ?? "admin";
      try {
        await captureCanonicalPaymentIntent(stripe, authorization.stripePaymentIntentId, authorization.amountCents);
      } catch (error) {
        const message = stripeFailureMessage(error, "Stripe capture failed");
        await db.transaction(async tx => {
          // Keep the durable hold active until provider outcome is verified;
          // a failed HTTP request cannot grant invoice collection ownership.
          await tx.update(paymentAuthorizations).set({ errorMessage: message, actionBy: agentName }).where(eq(paymentAuthorizations.id, authorization.id));
          await tx.update(bookingPaymentProfiles).set({ paymentStatus: "failed", failureMessage: message, updatedAt: new Date() }).where(eq(bookingPaymentProfiles.id, profile.id));
          await syncNativeBookingPaymentState(tx, { bookingId: booking.id, paymentStatus: "failed" });
        });
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Stripe capture failed: ${message}`,
        });
      }
      const now = Date.now();
      await db.transaction(async tx => {
        await tx
          .update(paymentAuthorizations)
          .set({
            status: "captured",
            capturedAt: now,
            actionBy: agentName,
            amountCents: authorization.amountCents,
          })
          .where(eq(paymentAuthorizations.id, authorization.id));
        await tx
          .update(bookingPaymentProfiles)
          .set({
            paymentStatus: "captured",
            capturedAt: now,
            failureMessage: null,
            updatedAt: new Date(),
          })
          .where(eq(bookingPaymentProfiles.id, profile.id));
        await syncNativeBookingPaymentState(tx, {
          bookingId: booking.id,
          paymentStatus: "captured",
          stripePaymentIntentId: authorization.stripePaymentIntentId,
        });
      });
      return { success: true, paymentStatus: "captured" as const };
    }),

  cancelHold: agentProcedure
    .input(confirmedBookingInput)
    .mutation(async ({ input, ctx }) => {
      const { db, profile } = await paymentTargetOrThrow(input.bookingId);
      const [authorization] = await db
        .select()
        .from(paymentAuthorizations)
        .where(
          and(
            eq(paymentAuthorizations.bookingPaymentProfileId, profile.id),
            eq(paymentAuthorizations.status, "authorized")
          )
        )
        .orderBy(desc(paymentAuthorizations.createdAt))
        .limit(1);
      if (!authorization?.stripePaymentIntentId)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "No active booking hold is available to cancel.",
        });
      const stripe = getStripeClient();
      const agentName = ctx.agent?.agentName ?? "admin";
      try {
        await cancelCanonicalPaymentIntent(stripe, authorization.stripePaymentIntentId);
      } catch (error) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Stripe cancellation failed: ${stripeFailureMessage(error, "Unknown error")}`,
        });
      }
      const now = Date.now();
      await db.transaction(async tx => {
        await tx
          .update(paymentAuthorizations)
          .set({ status: "cancelled", cancelledAt: now, actionBy: agentName })
          .where(eq(paymentAuthorizations.id, authorization.id));
        await tx
          .update(bookingPaymentProfiles)
          .set({
            paymentStatus: "card_on_file",
            stripePaymentIntentId: null,
            authorizationExpiresAt: null,
            updatedAt: new Date(),
          })
          .where(eq(bookingPaymentProfiles.id, profile.id));
        await syncNativeBookingPaymentState(tx, {
          bookingId: input.bookingId,
          paymentStatus: "card_on_file",
        });
      });
      return { success: true, paymentStatus: "card_on_file" as const };
    }),

  chargeSavedCard: agentProcedure
    .input(confirmedBookingInput)
    .mutation(async ({ input, ctx }) => {
      const { db } = await paymentTargetOrThrow(input.bookingId, true);
      const agentName = ctx.agent?.agentName ?? "admin";
      // Owner, 2026-12-04: after a decline, try again once Stripe confirms the earlier attempt was declined.
      await releaseDeclinedBookingPayment(db, input.bookingId, agentName);
      const { booking, profile, pending } = await withUnclaimedNativeFirstVisit(db, input.bookingId, async (tx, { booking, profile }) => {
        if (profile.paymentStatus !== "card_on_file")
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "A verified card on file is required before charging.",
          });
        const [active] = await tx.select().from(paymentAuthorizations).where(and(
          eq(paymentAuthorizations.bookingPaymentProfileId, profile.id),
          or(eq(paymentAuthorizations.status, "authorized"), eq(paymentAuthorizations.status, "pending_card"))
        )).limit(1).for("update");
        if (active) throw new TRPCError({ code: "CONFLICT", message: "An active payment attempt already exists for this booking. Review it before charging again." });
        const [pending] = await tx.insert(paymentAuthorizations).values({
          bookingPaymentProfileId: profile.id,
          cleanerJobId: null,
          jobLabel: `Booking ${booking.publicBookingNumber}`,
          customerPhone: booking.customerPhone,
          customerName: booking.customerName,
          stripeCustomerId: profile.stripeCustomerId!,
          stripePaymentMethodId: profile.stripePaymentMethodId!,
          stripePaymentIntentId: null,
          amountCents: booking.firstCleaningTotalCents,
          currency: "usd",
          operation: "direct_charge",
          status: "pending_card",
          errorMessage: null,
          createdBy: agentName,
          authorizedAt: null,
          notes: JSON.stringify({ bookingId: booking.id, profileId: profile.id, profileVersion: profile.version, idempotencyKey: bookingPaymentIdempotencyKey(booking.id, "direct_charge", profile.version) }),
        }).$returningId();
        return { booking, profile, pending };
      });
      const stripe = getStripeClient();
      let intent: Stripe.PaymentIntent;
      try {
        intent = await chargeCanonicalSavedCard(stripe, {
          bookingId: booking.id,
          profileId: profile.id,
          customerId: profile.stripeCustomerId,
          paymentMethodId: profile.stripePaymentMethodId,
          amountCents: booking.firstCleaningTotalCents,
          publicBookingNumber: booking.publicBookingNumber,
          agentName,
          profileVersion: profile.version,
        });
      } catch (error) {
        const message = stripeFailureMessage(error, "Stripe charge failed");
        // No new idempotency key or attempt may replace an unverified outcome.
        // Explicit review/signed provider evidence is required to release it.
        await db.update(paymentAuthorizations).set({ errorMessage: `Stripe outcome requires review. ${message}` }).where(eq(paymentAuthorizations.id, Number(pending.id)));
        await db.transaction(async tx => {
          await tx.update(bookingPaymentProfiles).set({ paymentStatus: "failed", failureMessage: message, updatedAt: new Date() }).where(eq(bookingPaymentProfiles.id, profile.id));
          await syncNativeBookingPaymentState(tx, { bookingId: booking.id, paymentStatus: "failed" });
        });
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Stripe charge failed: ${message}`,
        });
      }
      if (intent.status !== "succeeded") {
        await db.update(paymentAuthorizations).set({ stripePaymentIntentId: intent.id, errorMessage: "Stripe requires further action; payment outcome requires review." }).where(eq(paymentAuthorizations.id, Number(pending.id)));
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "Stripe requires further action before this card can be charged.",
        });
      }
      const now = Date.now();
      await db.transaction(async tx => {
        await tx.update(paymentAuthorizations).set({
          stripePaymentIntentId: intent.id,
          status: "captured",
          errorMessage: null,
          actionBy: agentName,
          authorizedAt: now,
          capturedAt: now,
        }).where(eq(paymentAuthorizations.id, Number(pending.id)));
        await tx
          .update(bookingPaymentProfiles)
          .set({
            paymentStatus: "captured",
            stripePaymentIntentId: intent.id,
            capturedAt: now,
            failureMessage: null,
            updatedAt: new Date(),
          })
          .where(eq(bookingPaymentProfiles.id, profile.id));
        await syncNativeBookingPaymentState(tx, {
          bookingId: booking.id,
          paymentStatus: "captured",
          stripePaymentIntentId: intent.id,
        });
      });
      return { success: true, paymentStatus: "captured" as const };
    }),

  placePortalRequestHold: agentProcedure
    .input(confirmedPortalRequestInput)
    .mutation(async ({ input, ctx }) => {
      const { db, request } = await portalRequestPaymentTargetOrThrow(
        input.requestId
      );
      if (request.paymentChargedAt || request.stripePaymentIntentId)
        throw new TRPCError({
          code: "CONFLICT",
          message: "This service request has already been charged.",
        });
      if (await activePortalRequestHold(db, request.id))
        throw new TRPCError({
          code: "CONFLICT",
          message: "An active hold already exists for this service request.",
        });
      const priorAttempts = await db
        .select({ id: paymentAuthorizations.id })
        .from(paymentAuthorizations)
        .where(
          eq(paymentAuthorizations.customerPortalServiceRequestId, request.id)
        );
      const { stripe, customerId } =
        await portalRequestStripeCardOrThrow(request);
      const agentName = ctx.agent?.agentName ?? "admin";
      const [pending] = await db.insert(paymentAuthorizations).values({
        cleanerJobId: null,
        bookingPaymentProfileId: null,
        customerPortalServiceRequestId: request.id,
        jobLabel: `Service request ${request.publicRequestNumber}`,
        customerPhone: request.customerPhone,
        customerName: request.customerName,
        stripeCustomerId: customerId,
        stripePaymentMethodId: request.stripePaymentMethodId,
        stripePaymentIntentId: null,
        amountCents: request.estimatedTotalCents,
        currency: "usd",
        operation: "authorization",
        status: "pending_card",
        errorMessage: null,
        createdBy: agentName,
        authorizedAt: null,
        notes: null,
      }).$returningId();
      let intent: Stripe.PaymentIntent;
      try {
        intent = await stripe.paymentIntents.create(
          {
            amount: request.estimatedTotalCents,
            currency: "usd",
            customer: customerId,
            payment_method: request.stripePaymentMethodId,
            capture_method: "manual",
            confirm: true,
            off_session: true,
            description: `LeadFlow service request ${request.publicRequestNumber}`,
            metadata: {
              source: "customer_portal_service_request",
              customerPortalServiceRequestId: String(request.id),
              operation: "authorization",
              createdBy: agentName,
              leadflowAuthorizationAttempt: "v1",
              leadflowAuthorizationAttemptId: String(pending.id),
            },
          },
          {
            idempotencyKey: `leadflow:portal-request:${request.id}:authorization:v${priorAttempts.length + 1}`,
          }
        );
      } catch (error) {
        const message = stripeFailureMessage(error, "Stripe hold failed");
        const definitiveProviderFailure = typeof (error as Stripe.StripeRawError | undefined)?.statusCode === "number";
        await db.update(paymentAuthorizations).set(
          definitiveProviderFailure
            ? { status: "failed", errorMessage: message }
            : { errorMessage: `Stripe outcome is unknown; awaiting a signed webhook or explicit review. ${message}` }
        ).where(eq(paymentAuthorizations.id, Number(pending.id)));
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: definitiveProviderFailure
            ? `Stripe hold failed: ${message}`
            : "Stripe did not confirm the hold outcome. The local attempt remains in review to prevent a duplicate charge.",
        });
      }
      if (intent.status !== "requires_capture") {
        await db.update(paymentAuthorizations).set({
          status: "failed",
          stripePaymentIntentId: intent.id,
          errorMessage: "PaymentIntent did not reach requires_capture",
        }).where(eq(paymentAuthorizations.id, Number(pending.id)));
        throw new TRPCError({
          code: "CONFLICT",
          message: "Stripe did not authorize this hold.",
        });
      }
      const now = Date.now();
      const captureBefore =
        typeof intent.payment_method_options?.card?.capture_before === "number"
          ? intent.payment_method_options.card.capture_before * 1000
          : null;
      await db.update(paymentAuthorizations).set({
        stripePaymentIntentId: intent.id,
        status: "authorized",
        errorMessage: null,
        authorizedAt: now,
        captureBefore,
      }).where(eq(paymentAuthorizations.id, Number(pending.id)));
      return {
        authorizationId: Number(pending.id),
        paymentStatus: "authorized" as const,
        captureBefore,
      };
    }),

  capturePortalRequestHold: agentProcedure
    .input(confirmedPortalRequestInput)
    .mutation(async ({ input, ctx }) => {
      const { db, request } = await portalRequestPaymentTargetOrThrow(
        input.requestId
      );
      const authorization = await activePortalRequestHold(db, request.id);
      if (!authorization?.stripePaymentIntentId)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "No active service request hold is available to capture.",
        });
      const stripe = getStripeClient();
      const agentName = ctx.agent?.agentName ?? "admin";
      try {
        await stripe.paymentIntents.capture(
          authorization.stripePaymentIntentId,
          { amount_to_capture: request.estimatedTotalCents }
        );
      } catch (error) {
        const message = stripeFailureMessage(error, "Stripe capture failed");
        await db
          .update(paymentAuthorizations)
          .set({ status: "failed", errorMessage: message, actionBy: agentName })
          .where(eq(paymentAuthorizations.id, authorization.id));
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Stripe capture failed: ${message}`,
        });
      }
      const paymentChargedAt = Date.now();
      await db.transaction(async tx => {
        await tx
          .update(paymentAuthorizations)
          .set({
            status: "captured",
            capturedAt: paymentChargedAt,
            actionBy: agentName,
            amountCents: request.estimatedTotalCents,
          })
          .where(eq(paymentAuthorizations.id, authorization.id));
        await tx
          .update(customerPortalServiceRequests)
          .set({
            stripePaymentIntentId: authorization.stripePaymentIntentId,
            paymentChargedAt,
            updatedAt: new Date(),
          })
          .where(eq(customerPortalServiceRequests.id, request.id));
      });
      return { success: true, paymentStatus: "captured" as const };
    }),

  cancelPortalRequestHold: agentProcedure
    .input(confirmedPortalRequestInput)
    .mutation(async ({ input, ctx }) => {
      const { db, request } = await portalRequestPaymentTargetOrThrow(
        input.requestId
      );
      const authorization = await activePortalRequestHold(db, request.id);
      if (!authorization?.stripePaymentIntentId)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "No active service request hold is available to cancel.",
        });
      const stripe = getStripeClient();
      const agentName = ctx.agent?.agentName ?? "admin";
      try {
        await cancelCanonicalPaymentIntent(stripe, authorization.stripePaymentIntentId);
      } catch (error) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Stripe cancellation failed: ${stripeFailureMessage(error, "Unknown error")}`,
        });
      }
      await db
        .update(paymentAuthorizations)
        .set({
          status: "cancelled",
          cancelledAt: Date.now(),
          actionBy: agentName,
        })
        .where(eq(paymentAuthorizations.id, authorization.id));
      return { success: true, paymentStatus: "card_on_file" as const };
    }),

  chargePortalRequestSavedCard: agentProcedure
    .input(confirmedPortalRequestInput)
    .mutation(async ({ input, ctx }) => {
      const { db, request } = await portalRequestPaymentTargetOrThrow(
        input.requestId
      );
      if (request.paymentChargedAt || request.stripePaymentIntentId) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "This service request has already been charged.",
        });
      }
      if (await activePortalRequestHold(db, request.id))
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "Capture or cancel the active hold before charging this service request.",
        });
      const priorAttempts = await db
        .select({ id: paymentAuthorizations.id })
        .from(paymentAuthorizations)
        .where(
          eq(paymentAuthorizations.customerPortalServiceRequestId, request.id)
        );
      const { stripe, customerId } =
        await portalRequestStripeCardOrThrow(request);
      const agentName = ctx.agent?.agentName ?? "admin";
      let intent: Stripe.PaymentIntent;
      try {
        intent = await stripe.paymentIntents.create(
          {
            amount: request.estimatedTotalCents,
            currency: "usd",
            customer: customerId,
            payment_method: request.stripePaymentMethodId,
            confirm: true,
            off_session: true,
            description: `LeadFlow service request ${request.publicRequestNumber}`,
            metadata: {
              source: "customer_portal_service_request",
              customerPortalServiceRequestId: String(request.id),
              operation: "direct_charge",
              createdBy: agentName,
            },
          },
          {
            idempotencyKey: `leadflow:portal-request:${request.id}:direct_charge:v${priorAttempts.length + 1}`,
          }
        );
      } catch (error) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Stripe charge failed: ${stripeFailureMessage(error, "Stripe charge failed")}`,
        });
      }
      if (intent.status !== "succeeded") {
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "Stripe requires further action before this card can be charged.",
        });
      }
      const paymentChargedAt = Date.now();
      await db.transaction(async tx => {
        await tx.insert(paymentAuthorizations).values({
          cleanerJobId: null,
          bookingPaymentProfileId: null,
          customerPortalServiceRequestId: request.id,
          jobLabel: `Service request ${request.publicRequestNumber}`,
          customerPhone: request.customerPhone,
          customerName: request.customerName,
          stripeCustomerId: customerId,
          stripePaymentMethodId: request.stripePaymentMethodId,
          stripePaymentIntentId: intent.id,
          amountCents: request.estimatedTotalCents,
          currency: "usd",
          operation: "direct_charge",
          status: "captured",
          errorMessage: null,
          createdBy: agentName,
          actionBy: agentName,
          authorizedAt: paymentChargedAt,
          capturedAt: paymentChargedAt,
          notes: null,
        });
        await tx
          .update(customerPortalServiceRequests)
          .set({
            stripePaymentIntentId: intent.id,
            paymentChargedAt,
            updatedAt: new Date(),
          })
          .where(eq(customerPortalServiceRequests.id, request.id));
      });
      return {
        success: true,
        paymentStatus: "captured" as const,
        paymentChargedAt,
      };
    }),
});
