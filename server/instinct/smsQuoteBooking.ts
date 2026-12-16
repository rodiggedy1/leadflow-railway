/**
 * Instinct books new cleanings by text (owner-approved 2026-12-03, ON by default; Settings switch below).
 *
 * When Instinct has every detail of a new-booking quote (a new customer, or a returning one asking for something different) (the same details it needs today for the booking link), it
 * books the cleaning straight away instead of asking the customer to book on the /book page:
 *  - the booking is made by the booking link page's own steps (persistCanonicalBooking with that quote's link record,
 *    exactly as bookingFunnel.submitCustomerLink does), as a booked cleaning (needs_attention, card, no card yet);
 *  - a payment link (/add-payment) is made for it: the customer adds a card, Apple Pay or Google Pay; nothing is charged;
 *  - if the customer changes the details by text, the earlier booking from the same quote is cancelled quietly (no text)
 *    and replaced, but only while no card is saved. Otherwise the change is left for staff (the quote is left out of the
 *    reply and staff get the task, the existing behaviour for a quote that can't be saved). A team on the earlier booking
 *    does not stop the change (owner, 2026-12-10): the new booking keeps that team, and its visit gets it when placed.
 * Runs inside the caller's transaction; nothing is sent here.
 * AI phone calls (owner-approved 2026-12-03) book with this same function (via: "call"); only the office notes say it was a call.
 */
import { TRPCError } from "@trpc/server";
import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import { bookingAssignments, bookingFunnelRecords, bookingPaymentProfiles, bookings, leadflowJobs } from "../../drizzle/schema";
import type { CreateCustomerBookingLinkInput } from "../../shared/bookingFunnel";
import { createPublicBookingPriceSnapshot, isPublicBookingPriceSnapshot, PUBLIC_BOOKING_PRICING_VERSION } from "../../shared/publicBookingPricing";
import { buildPreparedCanonicalBooking } from "../bookingsService";
import { persistCanonicalBooking } from "../canonicalBookingPersistence";
import { cancelCanonicalBookingInTransaction } from "../bookingCancellationService";
import { createPaymentLink } from "../bookingPaymentLink";
import { addOfficeNote } from "../bookingNotesService";

type Db = NonNullable<Awaited<ReturnType<typeof import("../db").getDb>>>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Settings switch (app_settings). ON unless staff turn it off. */
export const INSTINCT_BOOKS_NEW_CUSTOMERS_SETTING = "instinctBooksNewCustomers";
export const INSTINCT_BOOKING_AGENT_NAME = "Instinct · AI SMS";
const ACTOR = { id: "leadflow-ai", name: INSTINCT_BOOKING_AGENT_NAME };
const CLOSED = new Set(["cancelled", "expired"]);
const NO_CARD = new Set(["not_started", "setup_pending", "failed"]);

export type SmsQuoteBooking = { bookingId: number; publicBookingNumber: string; paymentUrl: string; created: boolean; replacedBookingIds: number[];
  /** The cleaning's date (YYYY-MM-DD, New York): today/tomorrow bookings get a staff check task (owner, 2026-12-16). */
  requestedLocalDate?: string };
const fail = (code: string): never => { throw new Error(code); };

async function funnelFor(tx: Tx, token: string) {
  const [funnel] = await tx.select().from(bookingFunnelRecords).where(eq(bookingFunnelRecords.publicFunnelNumber, token)).limit(1).for("update");
  if (!funnel || funnel.publicFunnelNumber !== token || funnel.source !== "customer-booking-link") return fail("SMS_QUOTE_BOOKING_LINK_MISSING");
  return funnel;
}

/** True when this quote link's booking was cancelled (or expired): the quote then needs a fresh link and booking. */
export async function quoteLinkBookingClosed(tx: Tx, token: string): Promise<boolean> {
  const funnel = await funnelFor(tx, token);
  if (!funnel.bookingId) return false;
  const [booking] = await tx.select({ status: bookings.status }).from(bookings).where(eq(bookings.id, funnel.bookingId)).limit(1);
  return !booking || CLOSED.has(booking.status);
}

/** An earlier booking from the same quote may be replaced only while no card is saved (a team does not matter). */
function replaceable(booking: typeof bookings.$inferSelect, profile: typeof bookingPaymentProfiles.$inferSelect | undefined): boolean {
  return booking.status === "needs_attention" && booking.bookedByAgentName === INSTINCT_BOOKING_AGENT_NAME
    && NO_CARD.has(booking.paymentStatus) && !!profile && NO_CARD.has(profile.paymentStatus) && !profile.stripePaymentMethodId && !profile.authorizedAt && !profile.capturedAt;
}

/** Books the quote of `token` (or returns its existing booking) and makes its payment link. */
export async function bookSmsQuote(tx: Tx, input: { token: string; quote: CreateCustomerBookingLinkInput; earlierTokens: string[]; nowMs: number; via?: "call" }): Promise<SmsQuoteBooking> {
  const funnel = await funnelFor(tx, input.token);
  // 1. Earlier bookings from this quote (the customer changed a detail): replace them only while untouched.
  const earlier = input.earlierTokens.filter(token => token !== input.token);
  const earlierFunnels = earlier.length
    ? (await tx.select({ bookingId: bookingFunnelRecords.bookingId, token: bookingFunnelRecords.publicFunnelNumber }).from(bookingFunnelRecords)
      .where(inArray(bookingFunnelRecords.publicFunnelNumber, earlier))).filter(row => row.bookingId !== null && row.bookingId !== funnel.bookingId)
    : [];
  const toReplace: number[] = [];
  let team: { teamId: number; teamName: string } | null = null;
  for (const row of earlierFunnels) {
    const [booking] = await tx.select().from(bookings).where(eq(bookings.id, row.bookingId!)).limit(1).for("update");
    if (!booking || CLOSED.has(booking.status)) continue;
    const [profile] = await tx.select().from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, booking.id)).limit(1).for("update");
    if (!replaceable(booking, profile)) return fail("SMS_QUOTE_BOOKING_IN_USE");
    toReplace.push(booking.id);
    // Its team (the booking's, else the one on its visit) goes to the new booking.
    const [assigned] = await tx.select({ teamId: bookingAssignments.teamId, teamName: bookingAssignments.teamName }).from(bookingAssignments)
      .where(and(eq(bookingAssignments.bookingId, booking.id), eq(bookingAssignments.status, "assigned"))).orderBy(desc(bookingAssignments.assignedAt), desc(bookingAssignments.id)).limit(1);
    const [visit] = assigned?.teamId != null && assigned.teamName ? [] : await tx.select({ teamId: leadflowJobs.teamId, teamName: leadflowJobs.teamName }).from(leadflowJobs)
      .where(and(eq(leadflowJobs.bookingId, booking.id), isNotNull(leadflowJobs.teamId))).orderBy(desc(leadflowJobs.id)).limit(1);
    const found = assigned?.teamId != null && assigned.teamName ? assigned : visit;
    if (found?.teamId != null && found.teamName) team = { teamId: found.teamId, teamName: found.teamName };
  }
  // 2. This quote's booking: the booking link page's own booking step, as a booked cleaning waiting for a card.
  const persisted = await persistCanonicalBooking(tx as unknown as Db, undefined, {
    funnelRecordId: funnel.id, syncFunnelDetails: true, expectedFunnelIdentity: funnel, replayCompletedFunnel: true,
    prepareLockedFunnelDetails: current => {
      if (!isPublicBookingPriceSnapshot(current.priceSnapshot)) throw new TRPCError({ code: "CONFLICT", message: "This quote is no longer valid." });
      const pricing = current.priceSnapshot.input;
      const total = createPublicBookingPriceSnapshot(pricing).breakdown.firstCleaningTotalCents;
      const built = buildPreparedCanonicalBooking({
        idempotencyKey: current.idempotencyKey, surface: "full_page",
        customer: { fullName: input.quote.customerName, phone: input.quote.customerPhone, email: input.quote.customerEmail ?? "" },
        service: { serviceId: pricing.serviceId, bedrooms: pricing.bedrooms, bathrooms: pricing.bathrooms, extras: [...pricing.extras], specialRequestNotes: current.specialRequestNotes ?? [] },
        address: input.quote.address ?? "", requestedSchedule: { localDate: input.quote.requestedLocalDate, localTime: input.quote.requestedLocalTime },
        recurrence: pricing.recurrence, acceptedPricing: { version: PUBLIC_BOOKING_PRICING_VERSION, totalCents: total }, pricing,
      }, { nowMs: input.nowMs, timeZone: "America/New_York" });
      if (built.type === "price_changed") throw new TRPCError({ code: "CONFLICT", message: "The quoted price changed." });
      return built.prepared;
    },
    funnelSource: "customer-booking-link", bookingSource: "full_page", funnelStage: "booked", initialBookingStatus: "needs_attention",
    paymentMethod: "card", bookedByAgentName: INSTINCT_BOOKING_AGENT_NAME,
  });
  const [booking] = await tx.select().from(bookings).where(eq(bookings.id, persisted.bookingId)).limit(1);
  if (!booking || CLOSED.has(booking.status)) return fail("SMS_QUOTE_BOOKING_CLOSED");
  // The new booking keeps the earlier booking's team (owner, 2026-12-10). Its visit is placed after this step with the team.
  if (team && persisted.created) {
    const at = new Date(input.nowMs);
    await tx.insert(bookingAssignments).values({ bookingId: booking.id, teamId: team.teamId, teamName: team.teamName, status: "assigned", assignedByAgentId: null, assignedAt: at, createdAt: at, updatedAt: at });
    await tx.update(bookings).set({ assignmentStatus: "assigned", updatedAt: at }).where(eq(bookings.id, booking.id));
  }
  // 3. Replace the earlier ones (quietly: no text; the customer gets this booking's details in Instinct's reply).
  for (const bookingId of toReplace) {
    await cancelCanonicalBookingInTransaction(tx, bookingId, new Date(input.nowMs));
    await addOfficeNote(tx as never, { bookingId, text: `Replaced by ${booking.publicBookingNumber}: the customer changed the details ${input.via === "call" ? "on the AI phone call" : "by text"} before adding a card.${team && persisted.created ? ` The team (${team.teamName}) is on the new booking.` : ""}`, actor: ACTOR });
  }
  if (persisted.created) {
    await addOfficeNote(tx as never, { bookingId: booking.id, text: input.via === "call"
      ? "Booked by Madison on an AI phone call. The payment link is in the booking confirmation text to the customer."
      : "Booked by Instinct by text. The payment link is in Instinct's reply to the customer.", actor: ACTOR });
  }
  // 4. Its payment link (an open one is reused).
  const link = await createPaymentLink(tx as unknown as Db, booking.id, input.nowMs);
  return { bookingId: booking.id, publicBookingNumber: booking.publicBookingNumber, paymentUrl: link.url, created: persisted.created, replacedBookingIds: toReplace,
    requestedLocalDate: booking.requestedLocalDate };
}
