/**
 * Per-appointment card payments (owner-approved 2026-12-02, step 6). Staff press, for ONE appointment of a booking:
 * Pre-authorize (a hold for that appointment's price on the booking's saved card) → Charge (capture it) or Release.
 * Nothing is automatic and nothing is sent. Every appointment works the same, the booking's first one included
 * (owner, 2026-12-07); the booking's own Place hold / Charge buttons no longer take new payments.
 *
 * Safeguards:
 * - Customers still billed through Launch27 are refused (billing switch, Settings → Migration).
 * - Same locks and order as invoice issuance (booking row, then the appointment row), and an appointment that belongs to
 *   an invoice or is marked paid by staff is refused; the invoice side in turn skips appointments with a card payment.
 * - One active payment per appointment; a local "pending" record is written before Stripe is called, and Stripe is called
 *   with a fixed idempotency key, so a retry can never place a second hold.
 * - These records never carry the booking-payment metadata, so Stripe notifications don't change the booking's payment
 *   status (the booking-level buttons and webhooks ignore them). The booking's payment status is never changed here.
 */
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { bookingPaymentProfiles, bookings, cleanerJobs, leadflowJobs, paymentAuthorizations } from "../drizzle/schema";
import type { getDb } from "./db";
import { billedThroughLaunch27, LAUNCH27_BILLED_MESSAGE } from "./launch27CardMigration";
import { parseVisitNotes, VISIT_PAYMENT_NOTES_LIKE, visitNotes, visitNotesPrefix, withoutStripeIds } from "./visitPaymentNotes";
import { NATIVE_BOOKING_OPERATIONAL_ORIGIN } from "./bookingLifecycleService";
import { releaseDeclinedBookingPayment } from "./bookingPaymentDeclineRetry";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type PaymentRow = typeof paymentAuthorizations.$inferSelect;

/** The Stripe calls used here (the real client fits; tests pass a fake). */
export type VisitStripe = {
  paymentIntents: {
    create(params: Record<string, unknown>, options: { idempotencyKey: string }): Promise<StripeIntent>;
    retrieve(id: string): Promise<StripeIntent>;
    capture(id: string, params: { amount_to_capture: number }, options?: { idempotencyKey: string }): Promise<StripeIntent>;
    cancel(id: string): Promise<StripeIntent>;
    search(params: { query: string; limit: number }): Promise<{ data: StripeIntent[] }>;
  };
};
type StripeIntent = { id: string; status: string; amount?: number; amount_received?: number | null; payment_method_options?: { card?: { capture_before?: number } } | null; last_payment_error?: { message?: string } | null };

export class VisitPaymentError extends Error {
  constructor(public code: "NOT_FOUND" | "BAD_REQUEST" | "CONFLICT" | "PRECONDITION_FAILED", message: string) { super(message); }
}
const refuse = (code: VisitPaymentError["code"], message: string): never => { throw new VisitPaymentError(code, message); };

const INACTIVE = new Set(["cancelled", "canceled", "rescheduled", "missing_from_launch27", "skipped"]);
const ACTIVE_PAYMENT = ["pending_card", "authorized", "captured"];
const CARD_STATUSES = new Set(["card_on_file", "authorized", "captured"]);
/** Shown with Pre-authorize: also a card whose last booking-button payment was declined. Pre-authorize then runs the existing
 * "Try again after a decline" check first, as the booking's Place hold did (owner, 2026-12-04 and 2026-12-07). */
const CARD_SHOWN = new Set(["card_on_file", "authorized", "captured", "failed"]);
const DAY = 24 * 60 * 60 * 1000;

const visitKey = (jobId: number, pendingId: number) => `leadflow:visit:${jobId}:authorization:a${pendingId}`;
/** The fixed Stripe key of a charge made because the price rose above the hold (one per record). */
const priceRiseKey = (jobId: number, pendingId: number) => `leadflow:visit:${jobId}:price-rise-charge:a${pendingId}`;
const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/** A definitive "Stripe refused" (no hold was placed); anything else may have reached Stripe. */
function definitiveFailure(error: unknown): boolean {
  const { statusCode, type, code } = (error ?? {}) as { statusCode?: number; type?: string; code?: string };
  // A clash with an earlier request under the same key says nothing about whether that request placed a hold.
  if (type === "StripeIdempotencyError" || type === "idempotency_error" || code === "idempotency_key_in_use") return false;
  return typeof statusCode === "number" && statusCode >= 400 && statusCode < 500 && statusCode !== 409 && statusCode !== 429;
}
const errorText = (error: unknown, fallback: string) => withoutStripeIds((error as { message?: string } | null)?.message || fallback);
const captureBeforeOf = (intent: StripeIntent) => typeof intent.payment_method_options?.card?.capture_before === "number" ? intent.payment_method_options.card.capture_before * 1000 : null;

async function rowsOf(tx: Tx, query: ReturnType<typeof sql>): Promise<unknown[]> {
  const [rows] = await tx.execute(query) as unknown as [unknown];
  if (!Array.isArray(rows)) refuse("CONFLICT", "Invoice ownership of this appointment could not be verified.");
  return rows as unknown[];
}
async function visitPaymentsOf(q: Db | Tx, bookingId: number, lock = false): Promise<Array<PaymentRow & { jobId: number }>> {
  const query = q.select().from(paymentAuthorizations).where(like(paymentAuthorizations.notes, `${visitNotesPrefix(bookingId)}%`));
  const rows = lock ? await (query as unknown as { for(mode: "update"): Promise<PaymentRow[]> }).for("update") : await query;
  return rows.flatMap(row => { const parsed = parseVisitNotes(row.notes); return parsed?.bookingId === bookingId ? [{ ...row, jobId: parsed.jobId }] : []; });
}

/**
 * Legacy duplicate-charge check only (owner, 2026-12-07). A payment taken from the booking's own buttons before every
 * appointment had its own (Place hold / Capture / Charge, a Cash App payment, or an invoice / "marked paid" on the
 * booking's line) names no appointment: it covered the appointment created with the booking (its creation tag, which a
 * move does not change). While such a payment is pending, held or was taken, that one appointment can't be held or charged
 * again. A released or failed one doesn't count. Returns why, or null. Every other appointment is never affected.
 */
export async function bookingLevelPaymentFor(q: Db | Tx, bookingId: number, lock = false): Promise<string | null> {
  const locked = <T>(query: T): T => (lock ? (query as unknown as { for(mode: "update"): T }).for("update") : query);
  const [profile] = await locked(q.select({ id: bookingPaymentProfiles.id, paymentStatus: bookingPaymentProfiles.paymentStatus })
    .from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, bookingId)).limit(1));
  if (profile) {
    const rows = await locked(q.select({ status: paymentAuthorizations.status }).from(paymentAuthorizations)
      .where(and(eq(paymentAuthorizations.bookingPaymentProfileId, profile.id), inArray(paymentAuthorizations.status, ACTIVE_PAYMENT))));
    if (rows.some(row => row.status === "captured") || ["captured", "charge_pending"].includes(profile.paymentStatus))
      return "This cleaning was already paid from the booking's payment section.";
    if (rows.length) return "This cleaning has a hold from the booking's payment section. Capture or cancel that hold there.";
  }
  const key = `booking:${bookingId}:first:%`;
  const forUpdate = lock ? sql` FOR UPDATE` : sql``;
  if ((await rowsOf(q as Tx, sql`SELECT id FROM payable_invoice_lines WHERE occurrenceKey LIKE ${key} LIMIT 1${forUpdate}`)).length)
    return "This cleaning belongs to an invoice. Collect payment through that invoice.";
  if ((await rowsOf(q as Tx, sql`SELECT occurrenceKey FROM payable_invoice_manual_payments WHERE occurrenceKey LIKE ${key} LIMIT 1${forUpdate}`)).length)
    return "This cleaning is already marked paid by staff.";
  return null;
}
const createdWithBooking = (job: { origin: string | null }) => job.origin === NATIVE_BOOKING_OPERATIONAL_ORIGIN;
export const isInactiveVisitStatus = (status: string) => INACTIVE.has(status.trim().toLowerCase());

/** Whether this appointment already has its own card payment (pending, held or charged). For the booking's hold capture. */
export async function visitHasOwnPayment(tx: Tx, bookingId: number, jobId: number): Promise<boolean> {
  return (await visitPaymentsOf(tx, bookingId, true)).some(row => row.jobId === jobId && ACTIVE_PAYMENT.includes(row.status));
}

/** Locks the booking and the appointment (invoice issuance's order) and checks the appointment can take a card payment. */
async function lockVisit(tx: Tx, bookingId: number, jobId: number) {
  const [booking] = await tx.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1).for("update");
  if (!booking) return refuse("NOT_FOUND", "Booking not found.");
  const [job] = await tx.select().from(leadflowJobs).where(eq(leadflowJobs.id, jobId)).limit(1).for("update");
  if (!job || job.bookingId !== bookingId) return refuse("NOT_FOUND", "This appointment isn't part of the booking.");
  return { booking, job };
}

export type VisitPaymentView = {
  jobId: number; date: string; amountCents: number; inactive: boolean;
  /** Only for the appointment created with the booking, when a payment from the booking's own buttons covers it. */
  paidFromBooking: string | null;
  payment: { id: number; status: string; amountCents: number; error: string | null; authorizedAt: number | null; captureBefore: number | null; capturedAt: number | null; cancelledAt: number | null; by: string | null; releasable: boolean } | null;
  /** After a price-rise charge: the earlier hold, if Stripe couldn't release it then, so staff can release it (owner, 2026-12-11). */
  leftoverHold: { id: number; amountCents: number } | null;
};

/** Read: each appointment of the booking with its latest card payment, and whether staff can collect. */
export async function visitPaymentState(db: Db, bookingId: number) {
  const [booking] = await db.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1);
  if (!booking) return refuse("NOT_FOUND", "Booking not found.");
  const [profile] = await db.select().from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, bookingId)).limit(1);
  const jobs = await db.select({ id: leadflowJobs.id, jobDate: leadflowJobs.jobDate, jobTotalCents: leadflowJobs.jobTotalCents, bookingStatus: leadflowJobs.bookingStatus, origin: leadflowJobs.origin })
    .from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId));
  const legacy = jobs.some(createdWithBooking) ? await bookingLevelPaymentFor(db, bookingId) : null;
  const payments = (await visitPaymentsOf(db, bookingId)).sort((a, b) => b.id - a.id);
  const card = profile && CARD_SHOWN.has(profile.paymentStatus) && profile.stripePaymentMethodId && profile.cardLast4 ? { brand: profile.cardBrand, last4: profile.cardLast4 } : null;
  const launch27 = await billedThroughLaunch27(db, booking);
  return {
    card, billedThroughLaunch27: launch27,
    visits: jobs.map(job => {
      // The latest active record (pending, held or charged), else the latest. Only a price-rise charge (owner, 2026-12-11)
      // ever sits beside an earlier active hold: while it is pending it shows; if it fails, the hold shows again.
      const own = payments.filter(payment => payment.jobId === job.id);
      const latest = own.find(payment => ACTIVE_PAYMENT.includes(payment.status)) ?? own[0] ?? null;
      const leftover = latest?.status === "captured" ? own.find(payment => payment.id !== latest.id && payment.status === "authorized") ?? null : null;
      return { jobId: job.id, date: job.jobDate, amountCents: job.jobTotalCents,
        inactive: INACTIVE.has(job.bookingStatus.trim().toLowerCase()), paidFromBooking: createdWithBooking(job) ? legacy : null,
        payment: latest ? { id: latest.id, status: latest.status, amountCents: latest.amountCents, error: latest.errorMessage, authorizedAt: latest.authorizedAt,
          captureBefore: latest.captureBefore, capturedAt: latest.capturedAt, cancelledAt: latest.cancelledAt, by: latest.actionBy ?? latest.createdBy,
          // A hold, or a Stripe payment that never became one (e.g. the bank wants confirmation), can be released from here.
          releasable: latest.status === "authorized" || (latest.status === "pending_card" && !!latest.stripePaymentIntentId) } : null,
        leftoverHold: leftover ? { id: leftover.id, amountCents: leftover.amountCents } : null } satisfies VisitPaymentView;
    }),
  };
}

type Actor = { agentName: string };

/** Why this appointment can't take a new card hold right now (null = it can). Runs under lockVisit's locks. */
async function holdBlocker(tx: Tx, booking: typeof bookings.$inferSelect, job: typeof leadflowJobs.$inferSelect, ignorePaymentId?: number): Promise<{ code: VisitPaymentError["code"]; message: string } | null> {
  if (await billedThroughLaunch27(tx, booking)) return { code: "PRECONDITION_FAILED", message: LAUNCH27_BILLED_MESSAGE };
  if (INACTIVE.has(job.bookingStatus.trim().toLowerCase())) return { code: "BAD_REQUEST", message: "This appointment is cancelled or skipped." };
  if (createdWithBooking(job)) {
    const legacy = await bookingLevelPaymentFor(tx, booking.id, true);
    if (legacy) return { code: "CONFLICT", message: legacy };
  }
  const key = `job:${job.id}`;
  if ((await rowsOf(tx, sql`SELECT id FROM payable_invoice_lines WHERE occurrenceKey = ${key} LIMIT 1 FOR UPDATE`)).length)
    return { code: "CONFLICT", message: "This appointment belongs to an invoice. Collect payment through that invoice." };
  if ((await rowsOf(tx, sql`SELECT occurrenceKey FROM payable_invoice_manual_payments WHERE occurrenceKey = ${key} LIMIT 1 FOR UPDATE`)).length)
    return { code: "CONFLICT", message: "This appointment is already marked paid by staff." };
  // A hold placed for this appointment's Day Board copy on the Payments page counts too.
  const [mirror] = await tx.select({ id: cleanerJobs.id }).from(cleanerJobs).where(eq(cleanerJobs.bookingId, -job.id)).limit(1);
  if (mirror) {
    const paymentsPage = await tx.select({ id: paymentAuthorizations.id, notes: paymentAuthorizations.notes }).from(paymentAuthorizations)
      .where(and(eq(paymentAuthorizations.cleanerJobId, mirror.id), inArray(paymentAuthorizations.status, ACTIVE_PAYMENT))).for("update");
    // (This screen's own records are checked separately, with their own message.)
    if (paymentsPage.some(row => row.id !== ignorePaymentId && !parseVisitNotes(row.notes))) return { code: "CONFLICT", message: "This appointment already has a hold or charge on the Payments page." };
  }
  return null;
}

/** Pre-authorize one appointment at its price. Returns the record's final status. */
export async function preauthorizeVisit(db: Db, stripe: VisitStripe, input: { bookingId: number; jobId: number; expectedAmountCents: number }, actor: Actor) {
  // After a declined booking-button payment, first confirm the decline with Stripe (does nothing otherwise).
  await releaseDeclinedBookingPayment(db, input.bookingId, actor.agentName);
  const reserved = await db.transaction(async tx => {
    const { booking, job } = await lockVisit(tx, input.bookingId, input.jobId);
    const amountCents = job.jobTotalCents;
    if (!Number.isSafeInteger(amountCents) || amountCents < 50) refuse("BAD_REQUEST", "This appointment has no price to pre-authorize.");
    if (amountCents !== input.expectedAmountCents) refuse("CONFLICT", "The appointment's price changed. Refresh and confirm the current amount.");
    const blocked = await holdBlocker(tx, booking, job);
    if (blocked) refuse(blocked.code, blocked.message);
    const [profile] = await tx.select().from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, booking.id)).limit(1).for("update");
    if (!profile || !CARD_STATUSES.has(profile.paymentStatus) || !profile.stripeCustomerId || !profile.stripePaymentMethodId)
      refuse("BAD_REQUEST", "This booking has no saved card.");
    const active = (await visitPaymentsOf(tx, booking.id, true)).find(row => row.jobId === job.id && ACTIVE_PAYMENT.includes(row.status));
    if (active) refuse("CONFLICT", active.status === "captured" ? "This appointment is already charged." : "This appointment already has a pre-authorization.");
    const [mirror] = await tx.select({ id: cleanerJobs.id }).from(cleanerJobs).where(eq(cleanerJobs.bookingId, -job.id)).limit(1);
    const [pending] = await tx.insert(paymentAuthorizations).values({
      cleanerJobId: mirror?.id ?? null, bookingPaymentProfileId: null, customerPortalServiceRequestId: null,
      jobLabel: `Visit ${booking.publicBookingNumber} · ${job.jobDate}`, customerPhone: booking.customerPhone, customerName: booking.customerName,
      stripeCustomerId: profile!.stripeCustomerId!, stripePaymentMethodId: profile!.stripePaymentMethodId!, stripePaymentIntentId: null,
      amountCents, currency: "usd", operation: "authorization", status: "pending_card", errorMessage: null, createdBy: actor.agentName, authorizedAt: null,
      notes: visitNotes(booking.id, job.id, { visitDate: job.jobDate }),
    }).$returningId();
    const id = Number(pending.id);
    const idempotencyKey = visitKey(job.id, id);
    await tx.update(paymentAuthorizations).set({ notes: visitNotes(booking.id, job.id, { visitDate: job.jobDate, idempotencyKey }) }).where(eq(paymentAuthorizations.id, id));
    return { id, idempotencyKey, booking, job, amountCents, customer: profile!.stripeCustomerId!, paymentMethod: profile!.stripePaymentMethodId!, label: `Visit ${booking.publicBookingNumber} · ${job.jobDate}` };
  });
  const params = holdParams({ id: reserved.id, bookingId: reserved.booking.id, jobId: reserved.job.id, visitDate: reserved.job.jobDate, amountCents: reserved.amountCents,
    stripeCustomerId: reserved.customer, stripePaymentMethodId: reserved.paymentMethod, jobLabel: reserved.label, createdBy: actor.agentName });
  return settleAuthorization(db, reserved.id, () => stripe.paymentIntents.create(params, { idempotencyKey: reserved.idempotencyKey }));
}

/** The exact hold request, built only from what the local record stores, so "Check again" can repeat it byte for byte
 * (Stripe rejects a repeated idempotency key with different parameters). */
function holdParams(record: { id: number; bookingId: number; jobId: number; visitDate: string; amountCents: number; stripeCustomerId: string; stripePaymentMethodId: string; jobLabel: string; createdBy: string }) {
  return {
    amount: record.amountCents, currency: "usd", customer: record.stripeCustomerId, payment_method: record.stripePaymentMethodId, capture_method: "manual", confirm: true, off_session: true,
    description: `LeadFlow ${record.jobLabel}`,
    // Deliberately NOT the booking-payment metadata: Stripe notifications must not change the booking's payment status.
    metadata: { source: "leadflow_visit", visitBookingId: String(record.bookingId), visitJobId: String(record.jobId), visitDate: record.visitDate,
      visitPaymentId: String(record.id), operation: "visit_authorization", createdBy: record.createdBy },
  };
}

/** Records Stripe's answer to a hold request. An unclear answer leaves the record pending for "Check again". */
async function settleAuthorization(db: Db, id: number, call: () => Promise<StripeIntent>) {
  let intent: StripeIntent;
  try { intent = await call(); }
  catch (error) {
    const message = errorText(error, "Stripe pre-authorization failed");
    if (definitiveFailure(error)) {
      await db.update(paymentAuthorizations).set({ status: "failed", errorMessage: message }).where(and(eq(paymentAuthorizations.id, id), eq(paymentAuthorizations.status, "pending_card")));
      return { id, status: "failed" as const, message };
    }
    await db.update(paymentAuthorizations).set({ errorMessage: `Stripe's answer is unknown; press Check again. ${message}` }).where(and(eq(paymentAuthorizations.id, id), eq(paymentAuthorizations.status, "pending_card")));
    return { id, status: "pending_card" as const, message: "Stripe didn't confirm the outcome. Press Check again; no second hold will be placed." };
  }
  return recordIntent(db, id, intent);
}
async function recordIntent(db: Db, id: number, intent: StripeIntent) {
  if (intent.status === "requires_capture") {
    await db.update(paymentAuthorizations).set({ status: "authorized", stripePaymentIntentId: intent.id, errorMessage: null, authorizedAt: Date.now(), captureBefore: captureBeforeOf(intent) })
      .where(and(eq(paymentAuthorizations.id, id), eq(paymentAuthorizations.status, "pending_card")));
    return { id, status: "authorized" as const, message: null };
  }
  if (intent.status === "succeeded") {
    await db.update(paymentAuthorizations).set({ status: "captured", stripePaymentIntentId: intent.id, errorMessage: null, capturedAt: Date.now() })
      .where(and(eq(paymentAuthorizations.id, id), inArray(paymentAuthorizations.status, ["pending_card", "authorized"])));
    return { id, status: "captured" as const, message: null };
  }
  if (intent.status === "canceled" || intent.status === "requires_payment_method") {
    const message = withoutStripeIds(intent.last_payment_error?.message ?? "The card was declined.");
    await db.update(paymentAuthorizations).set({ status: "failed", stripePaymentIntentId: intent.id, errorMessage: message })
      .where(and(eq(paymentAuthorizations.id, id), eq(paymentAuthorizations.status, "pending_card")));
    return { id, status: "failed" as const, message };
  }
  // requires_action (the bank wants the customer to confirm) or processing: not a hold; staff decide (Check again or release).
  const message = intent.status === "requires_action" ? "The bank wants the customer to confirm this payment; send them a card link." : `Stripe status: ${intent.status}. Press Check again.`;
  await db.update(paymentAuthorizations).set({ stripePaymentIntentId: intent.id, errorMessage: message })
    .where(and(eq(paymentAuthorizations.id, id), eq(paymentAuthorizations.status, "pending_card")));
  return { id, status: "pending_card" as const, message };
}

async function paymentOf(db: Db | Tx, bookingId: number, paymentId: number, lock = false) {
  const row = (await visitPaymentsOf(db, bookingId, lock)).find(item => item.id === paymentId);
  if (!row) return refuse("NOT_FOUND", "This appointment payment wasn't found.");
  return row;
}

/** "Check again" for a pending record: asks Stripe (same request within 24 hours, else a search by this record's id). */
export async function recheckVisitPayment(db: Db, stripe: VisitStripe, input: { bookingId: number; paymentId: number }, actor?: Actor) {
  const row = await paymentOf(db, input.bookingId, input.paymentId);
  if (row.status !== "pending_card") return { id: row.id, status: row.status, message: null };
  const replacesPaymentId = parseVisitNotes(row.notes)?.replacesPaymentId;
  if (replacesPaymentId != null) return recheckPriceRiseCharge(db, stripe, input.bookingId, row, replacesPaymentId, actor?.agentName ?? row.createdBy ?? "admin");
  if (row.stripePaymentIntentId) return settleAuthorization(db, row.id, () => stripe.paymentIntents.retrieve(row.stripePaymentIntentId!));
  const notes = parseVisitNotes(row.notes);
  const idempotencyKey = notes?.idempotencyKey;
  const recent = Date.now() - new Date(row.createdAt).getTime() < DAY - 60 * 60 * 1000;
  // Repeating the request could place the hold now (if the first never reached Stripe), so it is only repeated while the
  // appointment can still take a hold with the same card; otherwise Stripe is only searched.
  const stillAllowed = recent && await db.transaction(async tx => {
    const { booking, job } = await lockVisit(tx, input.bookingId, row.jobId);
    const [profile] = await tx.select().from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, booking.id)).limit(1).for("update");
    const sameCard = !!profile && CARD_STATUSES.has(profile.paymentStatus) && profile.stripeCustomerId === row.stripeCustomerId && profile.stripePaymentMethodId === row.stripePaymentMethodId;
    const otherActive = (await visitPaymentsOf(tx, booking.id, true)).some(other => other.id !== row.id && other.jobId === row.jobId && ACTIVE_PAYMENT.includes(other.status));
    return sameCard && !otherActive && job.jobTotalCents === row.amountCents && !(await holdBlocker(tx, booking, job, row.id));
  });
  if (stillAllowed && idempotencyKey && notes?.visitDate && row.jobLabel && row.createdBy) {
    // Within Stripe's idempotency window the same request returns the original answer (or places the hold once).
    const params = holdParams({ id: row.id, bookingId: input.bookingId, jobId: row.jobId, visitDate: notes.visitDate, amountCents: row.amountCents,
      stripeCustomerId: row.stripeCustomerId, stripePaymentMethodId: row.stripePaymentMethodId, jobLabel: row.jobLabel, createdBy: row.createdBy });
    return settleAuthorization(db, row.id, () => stripe.paymentIntents.create(params, { idempotencyKey }));
  }
  const found = (await stripe.paymentIntents.search({
    query: `metadata['visitPaymentId']:'${row.id}' AND metadata['visitJobId']:'${row.jobId}' AND customer:'${row.stripeCustomerId}'`, limit: 2 })).data;
  if (found.length === 1) return settleAuthorization(db, row.id, async () => found[0]);
  if (found.length > 1) return { id: row.id, status: "pending_card", message: "Stripe has more than one payment for this record; check Stripe." };
  if (recent) {
    // Stripe's search can lag by a few minutes, so a recent request isn't declared "nothing held" yet.
    return { id: row.id, status: "pending_card", message: "Not found in Stripe yet. Press Check again in a few minutes." };
  }
  await db.update(paymentAuthorizations).set({ status: "failed", errorMessage: "No payment was found in Stripe for this request." })
    .where(and(eq(paymentAuthorizations.id, row.id), eq(paymentAuthorizations.status, "pending_card")));
  return { id: row.id, status: "failed", message: "No payment was found in Stripe; nothing was held." };
}

/** "Check again" for a price-rise charge (owner, 2026-12-11): as for a hold, then releases the hold once charged. */
async function recheckPriceRiseCharge(db: Db, stripe: VisitStripe, bookingId: number, row: PaymentRow & { jobId: number }, replacesPaymentId: number, by: string) {
  const done = async (result: { id: number; status: string; message: string | null }) =>
    afterPriceRiseCharge(db, stripe, { id: row.id, amountCents: row.amountCents, replacesPaymentId }, result, by);
  if (row.stripePaymentIntentId) return done(await settlePriceRiseCharge(db, row.id, () => stripe.paymentIntents.retrieve(row.stripePaymentIntentId!)));
  const notes = parseVisitNotes(row.notes);
  const recent = Date.now() - new Date(row.createdAt).getTime() < DAY - 60 * 60 * 1000;
  // Repeating the request could make the charge now, so only while the hold is still there and the price is unchanged.
  const stillAllowed = recent && await db.transaction(async tx => {
    const { booking, job } = await lockVisit(tx, bookingId, row.jobId);
    const all = await visitPaymentsOf(tx, booking.id, true);
    const hold = all.find(other => other.id === replacesPaymentId);
    const otherActive = all.some(other => other.id !== row.id && other.id !== replacesPaymentId && other.jobId === row.jobId && ACTIVE_PAYMENT.includes(other.status));
    return hold?.status === "authorized" && !otherActive && job.jobTotalCents === row.amountCents && !INACTIVE.has(job.bookingStatus.trim().toLowerCase()) && !(await billedThroughLaunch27(tx, booking));
  });
  if (stillAllowed && notes?.idempotencyKey && notes.visitDate && row.jobLabel && row.createdBy) {
    const params = priceRiseParams({ id: row.id, bookingId, jobId: row.jobId, visitDate: notes.visitDate, amountCents: row.amountCents, replacesPaymentId,
      stripeCustomerId: row.stripeCustomerId, stripePaymentMethodId: row.stripePaymentMethodId, jobLabel: row.jobLabel, createdBy: row.createdBy });
    const idempotencyKey = notes.idempotencyKey;
    return done(await settlePriceRiseCharge(db, row.id, () => stripe.paymentIntents.create(params, { idempotencyKey })));
  }
  const found = (await stripe.paymentIntents.search({
    query: `metadata['visitPaymentId']:'${row.id}' AND metadata['visitJobId']:'${row.jobId}' AND customer:'${row.stripeCustomerId}'`, limit: 2 })).data;
  if (found.length === 1) return done(await settlePriceRiseCharge(db, row.id, async () => found[0]));
  if (found.length > 1) return { id: row.id, status: "pending_card", message: "Stripe has more than one payment for this record; check Stripe." };
  if (recent) return { id: row.id, status: "pending_card", message: "Not found in Stripe yet. Press Check again in a few minutes." };
  await db.update(paymentAuthorizations).set({ status: "failed", errorMessage: "No charge was found in Stripe for this request." })
    .where(and(eq(paymentAuthorizations.id, row.id), eq(paymentAuthorizations.status, "pending_card")));
  return done({ id: row.id, status: "failed", message: "No charge was found in Stripe; nothing was charged" });
}

/**
 * Charge: captures the appointment's hold at the appointment's current price. When the price has risen above the hold
 * (owner-approved 2026-12-11), a hold can't be charged for more than it holds, so the same press charges the full current
 * price to the booking's saved card as a new payment, and only once that charge succeeded releases the hold. If the
 * card is declined the hold stays as it was.
 */
export async function chargeVisit(db: Db, stripe: VisitStripe, input: { bookingId: number; paymentId: number; expectedAmountCents: number }, actor: Actor) {
  const target = await db.transaction(async (tx): Promise<{ kind: "capture"; row: PaymentRow & { jobId: number }; amountCents: number } | { kind: "price_rise"; row: PaymentRow & { jobId: number }; amountCents: number; charge: PriceRiseCharge }> => {
    const { booking, job } = await lockVisit(tx, input.bookingId, (await paymentOf(tx, input.bookingId, input.paymentId)).jobId);
    const row = await paymentOf(tx, booking.id, input.paymentId, true);
    if (row.status !== "authorized" || !row.stripePaymentIntentId) refuse("BAD_REQUEST", "There's no pre-authorization to charge for this appointment.");
    if (await billedThroughLaunch27(tx, booking)) refuse("PRECONDITION_FAILED", LAUNCH27_BILLED_MESSAGE);
    if (INACTIVE.has(job.bookingStatus.trim().toLowerCase())) refuse("BAD_REQUEST", "This appointment is cancelled or skipped. Release the hold, or review it in Payments.");
    // A hold placed here before 2026-12-07 while the booking's own buttons also held or charged this same cleaning.
    const legacy = createdWithBooking(job) ? await bookingLevelPaymentFor(tx, booking.id, true) : null;
    if (legacy) refuse("CONFLICT", `${legacy} Release this appointment's pre-authorization instead.`);
    // Only a price-rise charge ever sits beside a hold; while it is pending or done, this hold is never charged too.
    const newer = (await visitPaymentsOf(tx, booking.id, true)).find(other => other.id !== row.id && other.jobId === row.jobId && ACTIVE_PAYMENT.includes(other.status));
    if (newer) refuse("CONFLICT", newer.status === "captured" ? "This appointment was already charged. Release this earlier hold instead." : "A charge for this appointment is already in progress. Refresh and press Check again.");
    const amountCents = job.jobTotalCents;
    if (amountCents !== input.expectedAmountCents) refuse("CONFLICT", "The appointment's price changed. Refresh and confirm the current amount.");
    if (amountCents < 50) refuse("BAD_REQUEST", "This appointment has no price to charge.");
    if (amountCents <= row.amountCents) return { kind: "capture" as const, row, amountCents };
    // The price rose above the hold: a new charge for the full price on the booking's saved card.
    const [profile] = await tx.select().from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, booking.id)).limit(1).for("update");
    if (!profile || !CARD_STATUSES.has(profile.paymentStatus) || !profile.stripeCustomerId || !profile.stripePaymentMethodId)
      refuse("BAD_REQUEST", "The price is higher than the pre-authorization and this booking has no saved card to charge.");
    const jobLabel = `Visit ${booking.publicBookingNumber} · ${job.jobDate}`;
    const [pending] = await tx.insert(paymentAuthorizations).values({
      cleanerJobId: row.cleanerJobId ?? null, bookingPaymentProfileId: null, customerPortalServiceRequestId: null,
      jobLabel, customerPhone: booking.customerPhone, customerName: booking.customerName,
      stripeCustomerId: profile!.stripeCustomerId!, stripePaymentMethodId: profile!.stripePaymentMethodId!, stripePaymentIntentId: null,
      amountCents, currency: "usd", operation: "charge", status: "pending_card", errorMessage: null, createdBy: actor.agentName, authorizedAt: null,
      notes: visitNotes(booking.id, job.id, { visitDate: job.jobDate, replacesPaymentId: row.id }),
    }).$returningId();
    const id = Number(pending.id);
    const idempotencyKey = priceRiseKey(job.id, id);
    await tx.update(paymentAuthorizations).set({ notes: visitNotes(booking.id, job.id, { visitDate: job.jobDate, idempotencyKey, replacesPaymentId: row.id }) }).where(eq(paymentAuthorizations.id, id));
    return { kind: "price_rise" as const, row, amountCents, charge: { id, bookingId: booking.id, jobId: job.id, visitDate: job.jobDate, amountCents, replacesPaymentId: row.id,
      stripeCustomerId: profile!.stripeCustomerId!, stripePaymentMethodId: profile!.stripePaymentMethodId!, jobLabel, createdBy: actor.agentName, idempotencyKey } };
  });
  if (target.kind === "price_rise") {
    const charge = target.charge;
    const result = await settlePriceRiseCharge(db, charge.id, () => stripe.paymentIntents.create(priceRiseParams(charge), { idempotencyKey: charge.idempotencyKey }));
    return afterPriceRiseCharge(db, stripe, { id: charge.id, amountCents: charge.amountCents, replacesPaymentId: charge.replacesPaymentId }, result, actor.agentName);
  }
  let captured: StripeIntent | null = null;
  try {
    captured = await stripe.paymentIntents.capture(target.row.stripePaymentIntentId!, { amount_to_capture: target.amountCents }, { idempotencyKey: `leadflow:visit:${target.row.jobId}:capture:a${target.row.id}:${target.amountCents}` });
  } catch (error) {
    // The hold stays until Stripe's answer is known.
    const intent = await stripe.paymentIntents.retrieve(target.row.stripePaymentIntentId!).catch(() => null);
    captured = intent;
    if (intent?.status !== "succeeded") {
      const message = errorText(error, "Stripe charge failed");
      await db.update(paymentAuthorizations).set({ errorMessage: message, actionBy: actor.agentName }).where(eq(paymentAuthorizations.id, target.row.id));
      return { id: target.row.id, status: intent?.status === "canceled" ? "cancelled" : "authorized", message: `Stripe charge failed: ${message}` };
    }
  }
  // Record what Stripe actually charged (an earlier, unconfirmed charge may have been for a different amount).
  const chargedCents = typeof captured?.amount_received === "number" && captured.amount_received > 0 ? captured.amount_received : target.amountCents;
  await db.update(paymentAuthorizations).set({ status: "captured", capturedAt: Date.now(), actionBy: actor.agentName, amountCents: chargedCents, errorMessage: null })
    .where(and(eq(paymentAuthorizations.id, target.row.id), eq(paymentAuthorizations.status, "authorized")));
  return { id: target.row.id, status: "captured", message: chargedCents === target.amountCents ? null : `Stripe charged ${(chargedCents / 100).toFixed(2)} (an earlier charge request went through).` };
}

type PriceRiseCharge = { id: number; bookingId: number; jobId: number; visitDate: string; amountCents: number; replacesPaymentId: number;
  stripeCustomerId: string; stripePaymentMethodId: string; jobLabel: string; createdBy: string; idempotencyKey: string };

/** The exact price-rise charge request, built only from what its record stores, so "Check again" can repeat it byte for byte. */
function priceRiseParams(record: Omit<PriceRiseCharge, "idempotencyKey">) {
  return {
    amount: record.amountCents, currency: "usd", customer: record.stripeCustomerId, payment_method: record.stripePaymentMethodId, capture_method: "automatic", confirm: true, off_session: true,
    description: `LeadFlow ${record.jobLabel} (price changed after the pre-authorization)`,
    // Deliberately NOT the booking-payment metadata (as holdParams).
    metadata: { source: "leadflow_visit", visitBookingId: String(record.bookingId), visitJobId: String(record.jobId), visitDate: record.visitDate,
      visitPaymentId: String(record.id), replacesVisitPaymentId: String(record.replacesPaymentId), operation: "visit_price_rise_charge", createdBy: record.createdBy },
  };
}

/** Records Stripe's answer to a price-rise charge (as settleAuthorization, in charge wording). */
async function settlePriceRiseCharge(db: Db, id: number, call: () => Promise<StripeIntent>): Promise<{ id: number; status: string; message: string | null }> {
  let intent: StripeIntent;
  try { intent = await call(); }
  catch (error) {
    const message = errorText(error, "Stripe charge failed");
    if (definitiveFailure(error)) {
      await db.update(paymentAuthorizations).set({ status: "failed", errorMessage: message }).where(and(eq(paymentAuthorizations.id, id), eq(paymentAuthorizations.status, "pending_card")));
      return { id, status: "failed", message };
    }
    await db.update(paymentAuthorizations).set({ errorMessage: `Stripe's answer is unknown; press Check again. ${message}` }).where(and(eq(paymentAuthorizations.id, id), eq(paymentAuthorizations.status, "pending_card")));
    return { id, status: "pending_card", message: "Stripe didn't confirm the charge. Press Check again; the customer can't be charged twice." };
  }
  if (intent.status === "requires_capture") {
    // Not expected (this charge is captured at once); never left as an unseen second hold.
    await db.update(paymentAuthorizations).set({ stripePaymentIntentId: intent.id, errorMessage: "Stripe placed a hold instead of charging. Release it and try again." })
      .where(and(eq(paymentAuthorizations.id, id), eq(paymentAuthorizations.status, "pending_card")));
    return { id, status: "pending_card", message: "Stripe placed a hold instead of charging. Release it and try again." };
  }
  return recordIntent(db, id, intent);
}

/** After a price-rise charge: once charged, releases the earlier hold; if declined, the hold stays and says why. */
async function afterPriceRiseCharge(db: Db, stripe: VisitStripe, charge: { id: number; amountCents: number; replacesPaymentId: number }, result: { id: number; status: string; message: string | null }, by: string) {
  const [hold] = await db.select().from(paymentAuthorizations).where(eq(paymentAuthorizations.id, charge.replacesPaymentId)).limit(1);
  if (result.status === "failed") {
    const why = (result.message || "the card was declined").replace(/[.\s]+$/, "");
    if (hold?.status === "authorized")
      await db.update(paymentAuthorizations).set({ errorMessage: `Charging ${dollars(charge.amountCents)} failed: ${why}. This hold is still in place.`, actionBy: by })
        .where(and(eq(paymentAuthorizations.id, hold.id), eq(paymentAuthorizations.status, "authorized")));
    return { ...result, message: `Charging ${dollars(charge.amountCents)} failed: ${why}.${hold?.status === "authorized" ? ` The ${dollars(hold.amountCents)} pre-authorization is still in place.` : ""}` };
  }
  if (result.status !== "captured" || !hold || hold.status !== "authorized" || !hold.stripePaymentIntentId) return result;
  try { await stripe.paymentIntents.cancel(hold.stripePaymentIntentId); }
  catch (error) {
    const intent = await stripe.paymentIntents.retrieve(hold.stripePaymentIntentId).catch(() => null);
    if (intent?.status !== "canceled") {
      const message = `The appointment was charged ${dollars(charge.amountCents)} separately; this hold couldn't be released: ${errorText(error, "unknown error")}`;
      await db.update(paymentAuthorizations).set({ errorMessage: message, actionBy: by }).where(and(eq(paymentAuthorizations.id, hold.id), eq(paymentAuthorizations.status, "authorized")));
      return { ...result, message: `Charged ${dollars(charge.amountCents)}. The earlier ${dollars(hold.amountCents)} pre-authorization couldn't be released; press Release on it.` };
    }
  }
  await db.update(paymentAuthorizations).set({ status: "cancelled", cancelledAt: Date.now(), actionBy: by, errorMessage: `Replaced by a ${dollars(charge.amountCents)} charge after the price changed.` })
    .where(and(eq(paymentAuthorizations.id, hold.id), eq(paymentAuthorizations.status, "authorized")));
  return result;
}

/** Release: cancels the appointment's hold in Stripe (the customer is not charged). Also clears a payment Stripe left
 * waiting (e.g. the bank wanted the customer to confirm), so the appointment isn't stuck. */
export async function releaseVisit(db: Db, stripe: VisitStripe, input: { bookingId: number; paymentId: number }, actor: Actor) {
  const row = await paymentOf(db, input.bookingId, input.paymentId);
  const releasable = row.status === "authorized" || row.status === "pending_card";
  if (!releasable || !row.stripePaymentIntentId) return refuse("BAD_REQUEST", "There's no pre-authorization to release for this appointment.");
  try { await stripe.paymentIntents.cancel(row.stripePaymentIntentId); }
  catch (error) {
    const intent = await stripe.paymentIntents.retrieve(row.stripePaymentIntentId).catch(() => null);
    if (intent?.status !== "canceled") return refuse("CONFLICT", `Stripe couldn't release the hold: ${errorText(error, "unknown error")}`);
  }
  await db.update(paymentAuthorizations).set({ status: "cancelled", cancelledAt: Date.now(), actionBy: actor.agentName })
    .where(and(eq(paymentAuthorizations.id, row.id), inArray(paymentAuthorizations.status, ["authorized", "pending_card"])));
  return { id: row.id, status: "cancelled", message: null };
}

/** For the invoice screen and cancellation notices: appointment ids with an active card payment → its status. */
export async function activeVisitPaymentsByJob(q: Db | Tx, jobIds: number[]): Promise<Map<number, string>> {
  const result = new Map<number, string>();
  if (!jobIds.length) return result;
  const rows = await q.select({ notes: paymentAuthorizations.notes, status: paymentAuthorizations.status }).from(paymentAuthorizations)
    .where(and(like(paymentAuthorizations.notes, VISIT_PAYMENT_NOTES_LIKE), inArray(paymentAuthorizations.status, ACTIVE_PAYMENT)));
  const wanted = new Set(jobIds);
  for (const row of rows) { const parsed = parseVisitNotes(row.notes); if (parsed && wanted.has(parsed.jobId)) result.set(parsed.jobId, row.status); }
  return result;
}

export const _testing = { visitNotes, definitiveFailure, visitKey, priceRiseKey };
