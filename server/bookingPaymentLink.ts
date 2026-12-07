/**
 * Booking payment link (owner-approved 2026-12-03). Staff copy or text a link from the Booking CRM for a booking with no
 * card or an expired card; the customer adds a card (or Apple Pay / Google Pay) on one page and it becomes THAT booking's
 * card on file. Nothing is charged. No schema change: links are rows in card_auth_tokens with their own "bp1_" prefix.
 *
 * Safeguards:
 *  - The link carries the booking and payment-record ids plus 24 random bytes; it works only while its stored row exists,
 *    is unused and unexpired, and the booking's phone still matches.
 *  - Only booked appointments (needs_attention / confirmed / completed) paid by card, with no card or an expired card, and
 *    no hold or charge in progress. A working card is never replaced. Bookings marked Check (invoice) can get a link too
 *    (owner, 2026-12-04: Check is sometimes chosen to book first and collect the card later); once the card is saved the
 *    booking is a card booking, as for any card saved through this link. Cash App bookings cannot. A card Stripe declined
 *    can be replaced through the link too (owner, 2026-12-04).
 *  - Stripe objects carry their own labels (never bookingId / bookingPaymentProfileId), so the Stripe webhook's booking
 *    handler ignores them: no booking status change and no booking-confirmation messages.
 *  - The card is saved only after Stripe proves the SetupIntent for THIS link succeeded with THIS card.
 *  - Launch27's Stripe customer is never reused: a migrated booking gets a LeadFlow-owned Stripe customer.
 */
import { randomBytes } from "node:crypto";
import { and, eq, gt, like, sql } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { bookingFunnelRecords, bookingPaymentProfiles, bookings, cardAuthTokens, leadflowJobs, paymentAuthorizations, stripeCustomers } from "../drizzle/schema";
import { ENV } from "./_core/env";
import { syncNativeBookingPaymentState } from "./bookingLifecycleService";
import { cardExpired, LAUNCH27_CARD_CONSENT_VERSION } from "./launch27CardMigration";
import { parseVisitNotes, visitNotesPrefix } from "./visitPaymentNotes";

type Db = NonNullable<Awaited<ReturnType<typeof import("./db").getDb>>>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Booking = typeof bookings.$inferSelect;
type Profile = typeof bookingPaymentProfiles.$inferSelect;

export const PAYMENT_LINK_PREFIX = "bp1_";
export const PAYMENT_LINK_SOURCE = "leadflow_booking_payment_link";
const TTL_MS = 7 * 24 * 60 * 60 * 1000;
const REUSE_MIN_LEFT_MS = 24 * 60 * 60 * 1000;
const BOOKED = new Set(["needs_attention", "confirmed", "completed"]);
const IN_PROGRESS = new Set(["authorized", "charge_pending", "authorization_pending", "capture_pending", "action_required"]);
const NO_CARD_STATUSES = new Set(["not_started", "failed", "setup_pending"]);
// "invoice" is the Check option (owner, 2026-12-04): book first, collect the card later with this link.
const CARD_METHODS = new Set(["card", "apple_pay", "google_pay", "invoice"]);

export class PaymentLinkError extends Error {
  constructor(public code: "NOT_FOUND" | "BAD_REQUEST" | "CONFLICT" | "FORBIDDEN", message: string) { super(message); }
}
const refuse = (code: PaymentLinkError["code"], message: string): never => { throw new PaymentLinkError(code, message); };
export const toTrpc = (error: unknown): never => {
  if (error instanceof PaymentLinkError) throw new TRPCError({ code: error.code, message: error.message });
  throw error;
};

// ── Link token ────────────────────────────────────────────────────────────────
export const isPaymentLinkToken = (token: string) => /^bp1_/i.test(token);
function head(bookingId: number, profileId: number): Buffer {
  const bytes = Buffer.alloc(9);
  bytes.writeUInt32BE(bookingId, 0);
  bytes.writeUInt32BE(profileId, 4);
  bytes[8] = 1;
  return bytes;
}
/** The fixed start of every link for one booking's payment record (used to reuse an open link). */
export const linkTokenStart = (bookingId: number, profileId: number) => PAYMENT_LINK_PREFIX + head(bookingId, profileId).toString("base64url");
export function issueLinkToken(bookingId: number, profileId: number, random = randomBytes(24)): string {
  if (![bookingId, profileId].every(id => Number.isSafeInteger(id) && id > 0 && id <= 0xffffffff) || random.length !== 24) refuse("BAD_REQUEST", "Invalid booking for a payment link.");
  return PAYMENT_LINK_PREFIX + Buffer.concat([head(bookingId, profileId), random]).toString("base64url");
}
export function decodeLinkToken(token: string): { bookingId: number; profileId: number } | null {
  if (!/^bp1_[A-Za-z0-9_-]{44}$/.test(token)) return null;
  const bytes = Buffer.from(token.slice(4), "base64url");
  if (bytes.length !== 33 || bytes.toString("base64url") !== token.slice(4) || bytes[8] !== 1) return null;
  const bookingId = bytes.readUInt32BE(0), profileId = bytes.readUInt32BE(4);
  return bookingId > 0 && profileId > 0 ? { bookingId, profileId } : null;
}

export function paymentLinkOrigin(): string {
  // Same rule as the existing booking hand-off links: this app's own domain (the staging/preview domain there).
  const domain = ENV.isPreviewMode ? process.env.RAILWAY_PUBLIC_DOMAIN : undefined;
  return domain ? `https://${domain}` : "https://quote.maidinblack.com";
}
export const paymentLinkUrl = (token: string) => `${paymentLinkOrigin()}/add-payment/${token}`;

// ── Who can get a link ────────────────────────────────────────────────────────
export type LinkEligibility = { ok: true; reason: "no_card" | "expired" | "declined" } | { ok: false; reason: string };
export function linkEligibility(booking: Pick<Booking, "status" | "paymentStatus" | "paymentMethod">, profile: Profile | null | undefined, activeVisitPayment: boolean, now = new Date()): LinkEligibility {
  if (!profile) return { ok: false, reason: "This booking has no payment record; it needs review." };
  if (!BOOKED.has(booking.status)) return { ok: false, reason: booking.status === "pending_payment" ? "The customer never finished this booking." : "Only active bookings can get a payment link." };
  if (!CARD_METHODS.has(booking.paymentMethod)) return { ok: false, reason: "This booking is paid with Cash App." };
  if (IN_PROGRESS.has(profile.paymentStatus) || IN_PROGRESS.has(booking.paymentStatus)) return { ok: false, reason: "A hold or charge is in progress on this booking." };
  if (activeVisitPayment) return { ok: false, reason: "An appointment of this booking has a hold or charge in progress." };
  if (profile.stripePaymentMethodId) {
    // Owner, 2026-12-04: after a decline the customer can be sent a link to put in another card.
    if (profile.paymentStatus === "failed") return { ok: true, reason: "declined" };
    if (!cardExpired({ expMonth: profile.cardExpMonth, expYear: profile.cardExpYear }, now)) return { ok: false, reason: "This booking already has a working card." };
    return profile.paymentStatus === "card_on_file" || profile.paymentStatus === "captured" ? { ok: true, reason: "expired" } : { ok: false, reason: "The booking's payment record needs review." };
  }
  return NO_CARD_STATUSES.has(profile.paymentStatus) ? { ok: true, reason: "no_card" } : { ok: false, reason: "The booking's payment record needs review." };
}

async function hasActiveVisitPayment(q: Db | Tx, bookingId: number): Promise<boolean> {
  const rows = await q.select({ notes: paymentAuthorizations.notes, status: paymentAuthorizations.status }).from(paymentAuthorizations)
    .where(like(paymentAuthorizations.notes, `${visitNotesPrefix(bookingId)}%`));
  return rows.some(row => parseVisitNotes(row.notes)?.bookingId === bookingId && (row.status === "pending_card" || row.status === "authorized"));
}
async function loadTarget(q: Db | Tx, bookingId: number, lock = false) {
  const bookingQuery = q.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1);
  const [booking] = await (lock ? bookingQuery.for("update") : bookingQuery);
  if (!booking) return refuse("NOT_FOUND", "Booking not found.");
  const profileQuery = q.select().from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, bookingId)).limit(1);
  const [profile] = await (lock ? profileQuery.for("update") : profileQuery);
  return { booking, profile: profile ?? null, activeVisitPayment: await hasActiveVisitPayment(q, bookingId) };
}

/** Staff view: can this booking get a link, and why not. */
export async function paymentLinkState(db: Db, bookingId: number, now = new Date()) {
  const target = await loadTarget(db, bookingId);
  const eligibility = linkEligibility(target.booking, target.profile, target.activeVisitPayment, now);
  return { bookingId, eligible: eligibility.ok, reason: eligibility.reason,
    card: target.profile?.stripePaymentMethodId && target.profile.cardLast4 ? { brand: target.profile.cardBrand, last4: target.profile.cardLast4 } : null };
}

// ── Staff: create (or reuse) and send ─────────────────────────────────────────
export function paymentLinkMessage(customerName: string, url: string): string {
  // The existing, approved card-link text (Command chat / booking hand-off), unchanged.
  const firstName = customerName.trim().split(/\s+/)[0] || "there";
  return [
    `Hi ${firstName}! 👋`,
    `Everything's all set for your service, we just need a card on file before the day of service via our secure Stripe link (Keeps things super simple and it's so our crew doesn't have to travel around the DC area with loads of cash): ${url}`,
    "",
    "🔒 100% secure – no one on our team sees your card info",
    "✅ Pre-auth only – you're NOT charged until after service.",
    "💳 Your card is not saved on our servers and is processed by Stripe.",
    "",
    "Reply if you have any questions! Look forward to seeing you soon and it has been lovely chatting with you.  🧹✨",
  ].join("\n");
}

export async function createPaymentLink(db: Db, bookingId: number, now = Date.now()) {
  const target = await loadTarget(db, bookingId);
  const eligibility = linkEligibility(target.booking, target.profile, target.activeVisitPayment, new Date(now));
  if (!eligibility.ok) return refuse("CONFLICT", eligibility.reason);
  const { booking, profile } = target as { booking: Booking; profile: Profile };
  const start = linkTokenStart(booking.id, profile.id);
  const open = (await db.select().from(cardAuthTokens).where(and(like(cardAuthTokens.token, `${start}%`),
    eq(cardAuthTokens.used, 0), gt(cardAuthTokens.expiresAt, now + REUSE_MIN_LEFT_MS), eq(cardAuthTokens.customerPhone, booking.customerPhone))).limit(5))
    .find(row => row.token.startsWith(start)); // exact case: the database may compare text without case
  let token = open?.token ?? null;
  let expiresAt = open?.expiresAt ?? 0;
  if (!token) {
    token = issueLinkToken(booking.id, profile.id);
    expiresAt = now + TTL_MS;
    await db.insert(cardAuthTokens).values({ token, customerPhone: booking.customerPhone, customerName: booking.customerName, jobDate: booking.requestedLocalDate,
      jobAddress: booking.address.slice(0, 512), used: 0, expiresAt });
  }
  const url = paymentLinkUrl(token);
  return { token, url, expiresAt, reason: eligibility.reason, customerName: booking.customerName, customerPhone: booking.customerPhone, message: paymentLinkMessage(booking.customerName, url) };
}

type SendSms = (input: { to: string; content: string; fromNumberId?: string }) => Promise<{ success: boolean }>;
export async function sendPaymentLink(db: Db, input: { bookingId: number; token: string; message: string }, send: SendSms, now = Date.now()) {
  const decoded = decodeLinkToken(input.token);
  if (!decoded || decoded.bookingId !== input.bookingId) return refuse("BAD_REQUEST", "This link doesn't belong to this booking.");
  const [row] = await db.select().from(cardAuthTokens).where(eq(cardAuthTokens.token, input.token)).limit(1);
  if (!row || row.token !== input.token) return refuse("NOT_FOUND", "Link not found. Create it again.");
  if (row.used) return refuse("CONFLICT", "The customer already used this link.");
  if (row.expiresAt <= now) return refuse("CONFLICT", "This link has expired. Create it again.");
  const target = await loadTarget(db, input.bookingId);
  if (target.profile?.id !== decoded.profileId || target.booking.customerPhone !== row.customerPhone) return refuse("CONFLICT", "The booking's customer or payment record changed. Create the link again.");
  const eligibility = linkEligibility(target.booking, target.profile, target.activeVisitPayment, new Date(now));
  if (!eligibility.ok) return refuse("CONFLICT", eligibility.reason);
  const { assertReviewedHandoffMessage, submitReviewedHandoffSms } = await import("./internalBookingHandoffRouter");
  try { assertReviewedHandoffMessage(input.message, paymentLinkUrl(input.token)); }
  catch (error) { return refuse("BAD_REQUEST", (error as Error).message); }
  try { return await submitReviewedHandoffSms(target.booking.customerPhone, input.message, send as never); }
  catch (error) { return refuse("BAD_REQUEST", (error as Error).message); }
}

// ── Customer: open, start setup, confirm ──────────────────────────────────────
export type LinkStripe = {
  customers: { retrieve(id: string): Promise<{ id: string; deleted?: boolean }>; create(params: Record<string, unknown>, options?: { idempotencyKey?: string }): Promise<{ id: string }> };
  setupIntents: {
    create(params: Record<string, unknown>, options?: { idempotencyKey?: string }): Promise<{ id: string; client_secret: string | null; status: string; metadata: Record<string, string> | null }>;
    list(params: { customer: string; payment_method: string; limit: number }): Promise<{ data: Array<{ id: string; status: string; customer: string | { id: string } | null; payment_method: string | { id: string } | null; metadata: Record<string, string> | null }> }>;
  };
  paymentMethods: { retrieve(id: string): Promise<{ id: string; type: string; customer: string | { id: string } | null; card?: { brand: string; last4: string; exp_month: number; exp_year: number; wallet?: { type?: string } | null } | null }> };
};

async function openLink(q: Db | Tx, token: string, lock = false) {
  const decoded = decodeLinkToken(token);
  if (!decoded) return refuse("NOT_FOUND", "This link isn't valid.");
  const tokenQuery = q.select().from(cardAuthTokens).where(eq(cardAuthTokens.token, token)).limit(1);
  const [row] = await (lock ? tokenQuery.for("update") : tokenQuery);
  if (!row || row.token !== token) return refuse("NOT_FOUND", "This link isn't valid.");
  const target = await loadTarget(q, decoded.bookingId, lock);
  if (!target.profile || target.profile.id !== decoded.profileId || target.booking.customerPhone !== row.customerPhone) return refuse("CONFLICT", "This link no longer matches the booking. Please ask us for a new link.");
  return { row, ...target, profile: target.profile };
}
function assertUsable(link: Awaited<ReturnType<typeof openLink>>, now: number) {
  if (link.row.used) return refuse("CONFLICT", "This link has already been used. Your card is saved.");
  if (link.row.expiresAt <= now) return refuse("FORBIDDEN", "This link has expired. Please ask us for a new link.");
  const eligibility = linkEligibility(link.booking, link.profile, link.activeVisitPayment, new Date(now));
  if (!eligibility.ok) return refuse("CONFLICT", "This booking doesn't need a card right now. Please contact us if you think this is wrong.");
  return eligibility;
}
const todayEastern = (now: number) => new Date(now).toLocaleDateString("en-CA", { timeZone: "America/New_York" });

export async function getPaymentLink(db: Db, token: string, now = Date.now()) {
  const link = await openLink(db, token);
  if (link.row.used) return { status: "done" as const, customerFirstName: link.booking.customerName.split(" ")[0] ?? "", card: link.profile.cardLast4 ? { brand: link.profile.cardBrand, last4: link.profile.cardLast4 } : null };
  const eligibility = assertUsable(link, now);
  const [next] = await db.select({ jobDate: leadflowJobs.jobDate }).from(leadflowJobs)
    .where(and(eq(leadflowJobs.bookingId, link.booking.id), sql`${leadflowJobs.jobDate} >= ${todayEastern(now)}`, sql`LOWER(${leadflowJobs.bookingStatus}) NOT IN ('cancelled','canceled','skipped','rescheduled','missing_from_launch27')`))
    .orderBy(leadflowJobs.jobDate).limit(1);
  return { status: "open" as const, reason: eligibility.reason, customerFirstName: link.booking.customerName.split(" ")[0] ?? "", customerName: link.booking.customerName,
    publicBookingNumber: link.booking.publicBookingNumber, address: link.booking.address, nextCleaningDate: next?.jobDate ?? null,
    amountCents: link.booking.futureVisitTotalCents ?? link.booking.firstCleaningTotalCents ?? 0 };
}

const stripeKey = (token: string) => `leadflow:booking-payment-link:${token}`;
const idOf = (value: string | { id: string } | null | undefined) => typeof value === "string" ? value : value?.id ?? null;

export async function startPaymentLinkSetup(db: Db, stripe: LinkStripe, token: string, now = Date.now()) {
  const link = await openLink(db, token);
  assertUsable(link, now);
  const { booking, profile } = link;
  // Reuse the booking's own LeadFlow Stripe customer; never Launch27's (a brought-over card's customer).
  const ownCustomer = profile.stripeCustomerId && profile.consentVersion !== LAUNCH27_CARD_CONSENT_VERSION ? profile.stripeCustomerId : null;
  let customerId: string | null = null;
  if (ownCustomer) {
    const existing = await stripe.customers.retrieve(ownCustomer);
    if (!existing.deleted) customerId = existing.id;
  }
  if (!customerId) {
    const created = await stripe.customers.create({ name: booking.customerName, phone: booking.customerPhone, email: booking.customerEmail || undefined,
      metadata: { source: PAYMENT_LINK_SOURCE, linkBookingId: String(booking.id) } }, { idempotencyKey: `${stripeKey(token)}:customer` });
    customerId = created.id;
  }
  const intent = await stripe.setupIntents.create({ customer: customerId, usage: "off_session", payment_method_types: ["card"],
    metadata: { source: PAYMENT_LINK_SOURCE, bookingPaymentLink: token, linkBookingId: String(booking.id), linkProfileId: String(profile.id) } },
    { idempotencyKey: `${stripeKey(token)}:setup:${customerId}` });
  if (!intent.client_secret || intent.status === "canceled" || intent.metadata?.bookingPaymentLink !== token) return refuse("CONFLICT", "Secure card entry couldn't start. Please try again.");
  return { clientSecret: intent.client_secret };
}

export async function confirmPaymentLink(db: Db, stripe: LinkStripe, input: { token: string; paymentMethodId: string }, now = Date.now()) {
  const before = await openLink(db, input.token);
  if (before.row.used) {
    if (before.profile.stripePaymentMethodId === input.paymentMethodId) return { cardBrand: before.profile.cardBrand ?? "card", cardLast4: before.profile.cardLast4 ?? "" };
    return refuse("CONFLICT", "This link has already been used.");
  }
  assertUsable(before, now);
  // Stripe must prove: this card belongs to a customer whose SetupIntent for THIS link and THIS booking succeeded with it.
  const pm = await stripe.paymentMethods.retrieve(input.paymentMethodId);
  const customerId = idOf(pm.customer);
  if (pm.type !== "card" || !pm.card || !customerId) return refuse("BAD_REQUEST", "The card couldn't be verified. Please try again.");
  const intents = await stripe.setupIntents.list({ customer: customerId, payment_method: pm.id, limit: 10 });
  const proven = intents.data.find(intent => intent.status === "succeeded" && idOf(intent.payment_method) === pm.id && idOf(intent.customer) === customerId
    && intent.metadata?.bookingPaymentLink === input.token && intent.metadata?.linkBookingId === String(before.booking.id) && intent.metadata?.linkProfileId === String(before.profile.id));
  if (!proven) return refuse("CONFLICT", "Stripe hasn't confirmed this card yet. Please try again.");
  const card = pm.card;
  const wallet = card.wallet?.type === "apple_pay" || card.wallet?.type === "google_pay" ? card.wallet.type : "card";
  await db.transaction(async tx => {
    const link = await openLink(tx, input.token, true);
    assertUsable(link, now);
    const { booking, profile } = link;
    const paymentStatus = profile.paymentStatus === "captured" ? "captured" : "card_on_file";
    const at = new Date(now);
    // Like the /pay card link, this page shows no booking agreement, so none is recorded. A replaced Launch27 card's label is cleared.
    const consent = profile.consentVersion === LAUNCH27_CARD_CONSENT_VERSION ? { consentVersion: null, consentText: null, consentAcceptedAt: null } : {};
    const updated = await tx.update(bookingPaymentProfiles).set({ paymentStatus, stripeCustomerId: customerId, stripePaymentMethodId: pm.id,
      cardBrand: card.brand, cardLast4: card.last4, cardExpMonth: card.exp_month, cardExpYear: card.exp_year,
      ...consent, failureCode: null, failureMessage: null,
      version: sql`${bookingPaymentProfiles.version} + 1`, updatedAt: at }).where(and(eq(bookingPaymentProfiles.id, profile.id), eq(bookingPaymentProfiles.version, profile.version)));
    if (Number((updated as unknown as [{ affectedRows?: number }])[0]?.affectedRows ?? (updated as unknown as { affectedRows?: number }).affectedRows ?? 0) !== 1)
      refuse("CONFLICT", "The booking changed while saving. Please try again.");
    await syncNativeBookingPaymentState(tx, { bookingId: booking.id, paymentStatus, paymentBrand: card.brand, paymentLast4: card.last4 });
    if (booking.paymentMethod !== wallet) await tx.update(bookings).set({ paymentMethod: wallet, updatedAt: at }).where(eq(bookings.id, booking.id));
    await tx.update(bookingFunnelRecords).set({ stripeCustomerId: customerId, stripePaymentMethodId: pm.id, paymentBrand: card.brand, paymentLast4: card.last4, updatedAt: at })
      .where(eq(bookingFunnelRecords.bookingId, booking.id));
    const saved = { phone: booking.customerPhone, name: booking.customerName, stripeCustomerId: customerId, stripePaymentMethodId: pm.id,
      cardBrand: card.brand, cardLast4: card.last4, cardExpMonth: card.exp_month, cardExpYear: card.exp_year, cardSavedAt: now };
    await tx.insert(stripeCustomers).values(saved).onDuplicateKeyUpdate({ set: saved });
    await tx.update(cardAuthTokens).set({ used: 1, completedAt: now }).where(eq(cardAuthTokens.id, link.row.id));
  });
  try { (await import("./sseBroadcast")).broadcastOpsUpdate("booking_funnel_update"); } catch { /* refresh only */ }
  return { cardBrand: card.brand, cardLast4: card.last4 };
}
