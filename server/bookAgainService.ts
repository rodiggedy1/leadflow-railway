import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, sql } from "drizzle-orm";
import { bookingAssignments, bookingFunnelRecords, bookingPaymentProfiles, bookings, leadflowJobs } from "../drizzle/schema";
import { createCanonicalBookingInput, createCanonicalPricingInput, type CanonicalBookingDraft } from "../shared/canonicalBooking";
import { calculatePublicBookingPrice, isPublicBookingPriceSnapshot, PUBLIC_BOOKING_PRICED_EXTRAS, PUBLIC_BOOKING_PRICING_VERSION } from "../shared/publicBookingPricing";
import { bookingArrivalPreferenceSchema, type BookingArrivalPreference } from "../shared/bookingArrival";
import { BOOKING_TIME_ZONE } from "../shared/easternTime";
import { buildPreparedCanonicalBooking, NativeBookingInputError } from "./bookingsService";
import { persistCanonicalBooking } from "./canonicalBookingPersistence";
import { placeNativeBookingOnSchedule, syncNativeBookingPaymentState } from "./bookingLifecycleService";
import { getCustomerPortalSavedCard } from "./customerPortalPaymentService";
import { addOfficeNote } from "./bookingNotesService";
import { updateNativeBookingManualAmount } from "./nativeBookingManualAmountService";

/** Book again (owner-approved 2026-12-01): from an existing LeadFlow booking, staff confirm the main details in one popup,
 * choose the date, and the new booking is created with the same booking code as New booking (same prices and checks), with
 * the customer's saved card attached so it can be pre-authorized with the existing step. Nothing is charged here. The
 * customer gets the usual booking confirmation (sent by the caller, as New booking does). */
type Db = NonNullable<Awaited<ReturnType<typeof import("./db").getDb>>>;
/** Staff, or LeadFlow AI (book again by text, owner 2026-12-01: no staff ID). */
type Agent = { agentId: number | null; agentName: string };
const SERVICES = ["standard", "deep", "moveout"] as const;
const FREQUENCIES = ["one-time", "weekly", "biweekly", "monthly"] as const;
const HOME_TYPES = ["House", "Apartment", "Townhome", "Condo"] as const;
const INACTIVE = new Set(["cancelled", "canceled", "rescheduled", "missing_from_launch27", "skipped"]);
const clamp = (value: unknown, min: number, max: number, fallback: number) => Number.isInteger(value) && (value as number) >= min && (value as number) <= max ? value as number : fallback;

export type BookAgainDetails = {
  serviceId: (typeof SERVICES)[number]; pricingMode: "home" | "hourly"; bedrooms: number; bathrooms: number; homeType: (typeof HOME_TYPES)[number];
  condition: number; maidCount: number; hourCount: number; extras: Record<string, number>; frequency: (typeof FREQUENCIES)[number];
  arrivalPreference: BookingArrivalPreference | null; requestedLocalTime: string; address: string; specialRequestNotes: string[];
};
type SavedCard = { stripeCustomerId: string; stripePaymentMethodId: string; brand: string | null; last4: string; expMonth: number | null; expYear: number | null;
  consent: { version: string | null; text: string | null; acceptedAt: number | null } | null; from: "booking" | "customer" };

async function sourceBooking(db: Db, bookingId: number) {
  const [booking] = await db.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1);
  if (!booking) throw new TRPCError({ code: "NOT_FOUND", message: "Booking not found." });
  return booking;
}
/** The card to attach: this booking's own saved card, else the customer's saved card (the customer portal's lookup). */
async function savedCardFor(db: Db, booking: typeof bookings.$inferSelect): Promise<SavedCard | null> {
  const [profile] = await db.select().from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, booking.id)).limit(1);
  if (profile?.paymentStatus === "card_on_file" && profile.stripeCustomerId && profile.stripePaymentMethodId && profile.cardLast4)
    return { stripeCustomerId: profile.stripeCustomerId, stripePaymentMethodId: profile.stripePaymentMethodId, brand: profile.cardBrand, last4: profile.cardLast4,
      expMonth: profile.cardExpMonth, expYear: profile.cardExpYear, consent: { version: profile.consentVersion, text: profile.consentText, acceptedAt: profile.consentAcceptedAt }, from: "booking" };
  const card = await getCustomerPortalSavedCard(db, booking.customerPhone);
  if (!card) return null;
  // The customer's earlier consent for this exact card, when a booking recorded it.
  const [consented] = await db.select({ version: bookingPaymentProfiles.consentVersion, text: bookingPaymentProfiles.consentText, acceptedAt: bookingPaymentProfiles.consentAcceptedAt })
    .from(bookingPaymentProfiles).where(and(eq(bookingPaymentProfiles.stripePaymentMethodId, card.stripePaymentMethodId), eq(bookingPaymentProfiles.paymentStatus, "card_on_file")))
    .orderBy(desc(bookingPaymentProfiles.updatedAt)).limit(1);
  return { ...card, consent: consented?.version ? consented : null, from: "customer" };
}
/** The price the customer had last: their most recent visit (past or, failing that, the next one), else the booking's price. */
async function keptPriceCents(db: Db, booking: typeof bookings.$inferSelect, today: string): Promise<number> {
  const visits = (await db.select({ jobDate: leadflowJobs.jobDate, bookingStatus: leadflowJobs.bookingStatus, jobTotalCents: leadflowJobs.jobTotalCents })
    .from(leadflowJobs).where(eq(leadflowJobs.bookingId, booking.id))).filter(visit => !INACTIVE.has(visit.bookingStatus.trim().toLowerCase()) && visit.jobTotalCents > 0);
  const past = visits.filter(visit => visit.jobDate <= today).sort((a, b) => b.jobDate.localeCompare(a.jobDate))[0];
  const next = visits.filter(visit => visit.jobDate > today).sort((a, b) => a.jobDate.localeCompare(b.jobDate))[0];
  return (past ?? next)?.jobTotalCents ?? booking.firstCleaningTotalCents;
}

/** What the popup starts from: the original booking's details, its price, team and the card that will be attached. Read-only. */
export async function bookAgainDraft(db: Db, bookingId: number, today: string) {
  const booking = await sourceBooking(db, bookingId);
  const snapshot = isPublicBookingPriceSnapshot(booking.priceSnapshot) ? booking.priceSnapshot.input : null;
  const serviceId = (SERVICES as readonly string[]).includes(booking.serviceId) ? booking.serviceId as BookAgainDetails["serviceId"] : "standard";
  const extras: Record<string, number> = {};
  for (const extra of (snapshot?.extras ?? booking.extras ?? []) as Array<{ id: string; quantity: number }>)
    if (PUBLIC_BOOKING_PRICED_EXTRAS[extra.id] && Number.isInteger(extra.quantity) && extra.quantity > 0) extras[extra.id] = Math.min(extra.quantity, 50);
  const arrival = snapshot?.arrivalPreference ? bookingArrivalPreferenceSchema.safeParse(snapshot.arrivalPreference) : null;
  const frequencyKnown = (FREQUENCIES as readonly string[]).includes(booking.recurrence);
  const details: BookAgainDetails = {
    serviceId, pricingMode: snapshot?.pricingMode === "hourly" ? "hourly" : "home",
    bedrooms: clamp(booking.bedrooms, 0, 7, 2), bathrooms: clamp(booking.bathrooms, 1, 7, 1),
    homeType: (HOME_TYPES as readonly string[]).includes(snapshot?.homeType ?? booking.homeType ?? "") ? (snapshot?.homeType ?? booking.homeType) as BookAgainDetails["homeType"] : "House",
    condition: clamp(snapshot?.condition, 1, 10, 5), maidCount: clamp(snapshot?.maidCount, 1, 4, 1), hourCount: clamp(snapshot?.hourCount, 1, 8, 1),
    extras, frequency: frequencyKnown ? booking.recurrence as BookAgainDetails["frequency"] : "one-time",
    arrivalPreference: arrival?.success ? arrival.data : null, requestedLocalTime: booking.requestedLocalTime || "08:30",
    address: booking.address, specialRequestNotes: (booking.specialRequestNotes ?? []).filter(note => typeof note === "string" && note.trim()),
  };
  const [assignment] = await db.select({ teamId: bookingAssignments.teamId, teamName: bookingAssignments.teamName }).from(bookingAssignments)
    .where(and(eq(bookingAssignments.bookingId, booking.id), eq(bookingAssignments.status, "assigned"))).limit(1);
  const card = await savedCardFor(db, booking);
  // Reclean (owner, 2026-12-16): the team of the customer's last cleaning (most recent visit up to today, not cancelled).
  const [last] = (await db.select({ jobDate: leadflowJobs.jobDate, bookingStatus: leadflowJobs.bookingStatus, teamId: leadflowJobs.teamId, teamName: leadflowJobs.teamName })
    .from(leadflowJobs).where(eq(leadflowJobs.bookingId, booking.id)))
    .filter(visit => visit.jobDate <= today && visit.teamId !== null && !INACTIVE.has(visit.bookingStatus.trim().toLowerCase()))
    .sort((a, b) => b.jobDate.localeCompare(a.jobDate));
  return {
    source: { bookingId: booking.id, publicBookingNumber: booking.publicBookingNumber, customerName: booking.customerName, customerPhone: booking.customerPhone,
      customerEmail: booking.customerEmail, status: booking.status, recurrence: booking.recurrence, frequencyAvailable: frequencyKnown },
    details, priceCents: await keptPriceCents(db, booking, today),
    team: assignment ? { id: assignment.teamId, name: assignment.teamName } : null,
    lastTeam: last ? { id: last.teamId!, name: last.teamName } : null,
    card: card ? { brand: card.brand, last4: card.last4, expMonth: card.expMonth, expYear: card.expYear, from: card.from } : null,
  };
}

/** The canonical draft for the new booking: the original customer, the confirmed details and date, and the price. */
function draftFor(booking: typeof bookings.$inferSelect, input: BookAgainInput): CanonicalBookingDraft {
  return {
    serviceId: input.details.serviceId, pricingMode: input.details.pricingMode, bedrooms: input.details.bedrooms, bathrooms: input.details.bathrooms,
    homeType: input.details.homeType, maidCount: input.details.maidCount, hourCount: input.details.hourCount, condition: input.details.condition,
    frequency: input.reclean ? "one-time" : input.details.frequency, extras: input.details.extras,
    ...(input.priceCents !== null ? { customPriceCents: input.priceCents } : {}),
    customerName: booking.customerName, customerPhone: booking.customerPhone, customerEmail: booking.customerEmail ?? "",
    address: input.details.address.trim(), requestedLocalDate: input.requestedLocalDate,
    requestedLocalTime: input.details.arrivalPreference?.startLocalTime ?? input.details.requestedLocalTime,
    specialRequestNotes: input.details.specialRequestNotes.map(note => note.trim()).filter(Boolean),
    ...(input.details.arrivalPreference ? { arrivalPreference: input.details.arrivalPreference } : {}),
  };
}
export type BookAgainInput = { sourceBookingId: number; idempotencyKey: string; requestedLocalDate: string; details: BookAgainDetails;
  /** The first cleaning's price (kept from the original, or edited); null = the standard price. */
  priceCents: number | null; expectedTotalCents: number;
  /** Reclean (owner, 2026-12-16): a one-time cleaning, booked as usual, then given this price ($0 or edited) with the
   * existing Edit price (the same as staff editing the appointment's price by hand). */
  reclean?: { priceCents: number } };

/** The first cleaning's price this request would produce (the popup shows the same number). */
export function bookAgainTotalCents(booking: typeof bookings.$inferSelect, input: BookAgainInput) {
  return calculatePublicBookingPrice(createCanonicalPricingInput(draftFor(booking, input))).firstCleaningTotalCents;
}

export async function bookAgain(db: Db, input: BookAgainInput, agent: Agent) {
  const source = await sourceBooking(db, input.sourceBookingId);
  const draft = draftFor(source, input);
  const pricing = createCanonicalPricingInput(draft);
  const total = calculatePublicBookingPrice(pricing).firstCleaningTotalCents;
  if (total !== input.expectedTotalCents) throw new TRPCError({ code: "CONFLICT", message: "The price changed. Review the total and confirm again." });
  const { idempotencyKey: _key, ...canonical } = createCanonicalBookingInput(draft, { idempotencyKey: input.idempotencyKey, surface: "popup",
    acceptedPricingVersion: PUBLIC_BOOKING_PRICING_VERSION, acceptedTotalCents: total });
  const [existing] = await db.select({ id: bookings.id, publicBookingNumber: bookings.publicBookingNumber }).from(bookings).where(eq(bookings.idempotencyKey, input.idempotencyKey)).limit(1);
  if (existing) return { bookingId: existing.id, publicBookingNumber: existing.publicBookingNumber, created: false, card: null as null | { brand: string | null; last4: string } };
  const built = buildPreparedCanonicalBooking({ ...canonical, idempotencyKey: input.idempotencyKey,
    pricing: { ...pricing, extras: [...pricing.extras], ...(draft.arrivalPreference ? { arrivalPreference: draft.arrivalPreference } : {}) } } as never,
    { nowMs: Date.now(), timeZone: BOOKING_TIME_ZONE });
  if (built.type === "price_changed") throw new NativeBookingInputError("The booking price changed. Please review the displayed total.");
  const card = await savedCardFor(db, source);
  const result = await db.transaction(async tx => {
    const persisted = await persistCanonicalBooking(tx as unknown as Db, built.prepared, {
      paymentMethod: card ? "card" : "invoice", funnelSource: "internal", bookingSource: input.reclean ? "reclean" : "popup", funnelStage: "booked", initialBookingStatus: "needs_attention",
      bookedByAgentId: agent.agentId ?? undefined, bookedByAgentName: agent.agentName, companyNotes: source.companyNotes,
    });
    const bookingId = persisted.bookingId;
    if (!persisted.created) return { bookingId, created: false, card: null };
    await tx.update(bookings).set({ homeType: draft.homeType }).where(eq(bookings.id, bookingId));
    if (card) {
      // The saved card, attached as a card on file (no new card entry, no Stripe call, nothing charged): the same fields a
      // saved card always gets, with the customer's earlier consent for it.
      const now = new Date();
      const [profile] = await tx.select().from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, bookingId)).limit(1).for("update");
      if (!profile) throw new Error("BOOK_AGAIN_PROFILE_MISSING");
      await tx.update(bookingPaymentProfiles).set({ paymentStatus: "card_on_file", stripeCustomerId: card.stripeCustomerId, stripePaymentMethodId: card.stripePaymentMethodId,
        cardBrand: card.brand, cardLast4: card.last4, cardExpMonth: card.expMonth, cardExpYear: card.expYear,
        consentVersion: card.consent?.version ?? null, consentText: card.consent?.text ?? null, consentAcceptedAt: card.consent?.acceptedAt ?? null,
        version: sql`${bookingPaymentProfiles.version} + 1`, updatedAt: now }).where(and(eq(bookingPaymentProfiles.id, profile.id), eq(bookingPaymentProfiles.version, profile.version)));
      await tx.update(bookings).set({ paymentStatus: "card_on_file", paymentMethod: "card", updatedAt: now }).where(eq(bookings.id, bookingId));
      await syncNativeBookingPaymentState(tx, { bookingId, paymentStatus: "card_on_file", paymentBrand: card.brand, paymentLast4: card.last4 });
      await tx.update(bookingFunnelRecords).set({ stripeCustomerId: card.stripeCustomerId, stripePaymentMethodId: card.stripePaymentMethodId,
        paymentBrand: card.brand, paymentLast4: card.last4, updatedAt: now }).where(eq(bookingFunnelRecords.bookingId, bookingId));
    }
    // Both bookings say where the other came from (staff notes: Notes and Activity).
    const [created] = await tx.select({ publicBookingNumber: bookings.publicBookingNumber }).from(bookings).where(eq(bookings.id, bookingId)).limit(1);
    const actor = { id: agent.agentId === null ? "leadflow-ai" : String(agent.agentId), name: agent.agentName };
    const what = input.reclean ? "Reclean" : "Booked again";
    await addOfficeNote(tx as never, { bookingId, text: `${what} from ${source.publicBookingNumber}.`, actor });
    await addOfficeNote(tx as never, { bookingId: source.id, text: `${what} as ${created.publicBookingNumber} for ${input.requestedLocalDate}.`, actor });
    if (input.reclean && input.reclean.priceCents !== total) {
      // As staff would by hand: the appointment on the schedule first (the usual step, which runs again after booking and
      // then finds it there), then Edit price on it.
      await placeNativeBookingOnSchedule(tx as never, bookingId);
      const [made] = await tx.select({ requestedLocalDate: bookings.requestedLocalDate }).from(bookings).where(eq(bookings.id, bookingId)).limit(1);
      await updateNativeBookingManualAmount(tx as never, { bookingId, expectedDate: made.requestedLocalDate, expectedAmountCents: total, expectedRevision: 0,
        amountCents: input.reclean.priceCents, scope: "visit", requestId: randomUUID() }, actor);
    }
    return { bookingId, created: true, card: card ? { brand: card.brand, last4: card.last4 } : null };
  });
  const [row] = await db.select({ publicBookingNumber: bookings.publicBookingNumber }).from(bookings).where(eq(bookings.id, result.bookingId)).limit(1);
  return { ...result, publicBookingNumber: row?.publicBookingNumber ?? "" };
}
