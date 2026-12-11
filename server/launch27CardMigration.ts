/**
 * Launch27 cards → LeadFlow (owner-approved 2026-12-02). Admin-only steps on Settings → Migration:
 *
 * 1. Check cards (reads only): for each migrated booking, and (owner, 2026-12-11) every other active LeadFlow booking
 *    that has no card yet (paid by card or set to invoice; Cash App is only listed), the card LeadFlow could use: a card the customer already saved in
 *    LeadFlow (by phone), else the default (or newest) card on their Launch27 Stripe customer, else on another Stripe customer
 *    with the same email (same Stripe account). Nothing is changed.
 * 2. Bring over: a "ready" card becomes the booking's card on file, exactly as a card saved in LeadFlow (no Stripe write,
 *    nothing charged, no message). Each one leaves an undo record (ops_chat_messages, channel "launch27_migration").
 * 3. Billing switch: one LeadFlow setting. While it is off, LeadFlow refuses to pre-authorize or charge a migrated booking
 *    (the customer is still billed by Launch27). The migration label on the bookings is never rewritten.
 * 5. Undo: puts a brought-over booking back exactly as it was, while no payment has been started with the card.
 * Nothing here changes anything in Stripe.
 */
import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import { appSettings, bookingFunnelRecords, bookingPaymentProfiles, bookings, leadflowJobs, opsChatMessages, paymentAuthorizations } from "../drizzle/schema";
import { syncNativeBookingPaymentState } from "./bookingLifecycleService";
import { getCustomerPortalSavedCard } from "./customerPortalPaymentService";
import type { getDb } from "./db";
import { getLaunch27MigrationMarker, LAUNCH27_MIGRATION_SOURCE } from "./launch27MigrationRegistry";
import { visitNotesPrefix, withoutStripeIds } from "./visitPaymentNotes";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Actor = { agentId: number; agentName: string };

export const LAUNCH27_CARD_CHANNEL = "launch27_migration";
export const LAUNCH27_CARD_LINK_ACTION = "launch27_card_link";
export const LAUNCH27_BILLING_ACTION = "launch27_billing_switch";
/** Empty or missing = off (Launch27 still bills). When on: JSON { since, by }. */
export const LAUNCH27_BILLING_SETTING = "launch27BillingInLeadflow";
/** Marks a profile whose card was brought over from Launch27 (also how undo recognises it). */
export const LAUNCH27_CARD_CONSENT_VERSION = "launch27_existing_card";
const ENDED = ["cancelled", "canceled", "expired"];
const LIVE_PAYMENT = ["pending_card", "authorized", "captured"];

/** The few Stripe reads used here (the real Stripe client fits; tests pass a fake). Reads only. */
export type CardStripe = {
  customers: {
    retrieve(id: string): Promise<unknown>;
    listPaymentMethods(id: string, params: { type: "card"; limit: number }): Promise<{ data: unknown[] }>;
    retrievePaymentMethod(customerId: string, paymentMethodId: string): Promise<unknown>;
    list(params: { email: string; limit: number }): Promise<{ data: unknown[] }>;
  };
  paymentMethods: { retrieve(id: string): Promise<unknown> };
};

export type FoundCard = {
  from: "leadflow" | "launch27"; stripeCustomerId: string; stripePaymentMethodId: string;
  brand: string | null; last4: string; expMonth: number | null; expYear: number | null;
};
export type CardStatus = "on_file" | "ready" | "expired" | "no_card" | "not_found" | "review";
export type CardCheckRow = {
  bookingId: number; publicBookingNumber: string; customerName: string; customerPhone: string; status: CardStatus; reason: string;
  card: Omit<FoundCard, "stripeCustomerId" | "stripePaymentMethodId"> | null; broughtOverAt: string | null;
  /** The card's saved expiry date has passed (or is missing). It is still used: Stripe is the real test (owner, 2026-12-10). */
  expiryPassed: boolean;
};
type LinkRecord = {
  version: 1; bookingId: number; publicBookingNumber: string; customerName: string; linkedAt: string; linkedBy: Actor; card: FoundCard;
  profileId: number; bookingPaymentStatusBefore: string;
  /** Since 2026-12-11: the booking's payment method before (e.g. "invoice"); bring-over makes it "card", undo puts it back. */
  bookingPaymentMethodBefore?: string;
  /** Since 2026-12-11: bring-over created the booking's missing payment record (undo leaves it in its starting state). */
  profileCreated?: boolean;
  visitsBefore: Array<{ jobId: number; hasStripeCard: number; paymentBrand: string | null; paymentLast4: string | null }>;
  funnelBefore: { stripeCustomerId: string | null; stripePaymentMethodId: string | null; paymentBrand: string | null; paymentLast4: string | null } | null;
  /** The payment record's own fields that bring-over overwrites, for an exact undo. */
  profileBefore?: { consentVersion: string | null; consentText: string | null; consentAcceptedAt: number | null; failureCode: string | null; failureMessage: string | null;
    /** Since 2026-12-11 (a booking with an unfinished card link can take a card too): its own earlier state, for an exact undo. */
    paymentStatus?: string; stripeCustomerId?: string | null; stripeSetupIntentId?: string | null };
  undoneAt?: string; undoneBy?: Actor;
};

export class Launch27CardError extends Error {}

const affected = (result: unknown) => {
  const value = result as { affectedRows?: number } | Array<{ affectedRows?: number }>;
  return Array.isArray(value) ? value[0]?.affectedRows ?? 0 : value?.affectedRows ?? 0;
};
const easternMonth = (now: Date) => {
  const [year, month] = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit" }).format(now).split("-").map(Number);
  return { year, month };
};
/** A card works through the last day of its expiry month. Unknown expiry counts as expired (staff check it). */
export function cardExpired(card: { expMonth: number | null; expYear: number | null }, now = new Date()): boolean {
  if (!card.expMonth || !card.expYear) return true;
  const { year, month } = easternMonth(now);
  return card.expYear < year || (card.expYear === year && card.expMonth < month);
}
const stripeCode = (error: unknown) => (error as { code?: string; statusCode?: number })?.code ?? null;
const stripeMissing = (error: unknown) => stripeCode(error) === "resource_missing" || (error as { statusCode?: number })?.statusCode === 404;
/** A Stripe card payment method (pm_… or a legacy card_… id, which Stripe also returns as a payment method). */
function cardOf(value: unknown, stripeCustomerId: string, from: FoundCard["from"]): FoundCard | null {
  const method = value as { id?: string; type?: string; customer?: string | { id?: string } | null; card?: { brand?: string; last4?: string; exp_month?: number; exp_year?: number } } | null;
  if (!method?.id || !method.card?.last4) return null;
  const owner = typeof method.customer === "string" ? method.customer : method.customer?.id ?? null;
  // Only a card attached to this exact Stripe customer can be used for later payments.
  if (owner !== stripeCustomerId) return null;
  return { from, stripeCustomerId, stripePaymentMethodId: method.id, brand: method.card.brand ?? null, last4: method.card.last4,
    expMonth: method.card.exp_month ?? null, expYear: method.card.exp_year ?? null };
}

type Launch27CardResult = { card: FoundCard | null; status: CardStatus; reason: string; created?: number };
const createdOf = (value: unknown) => Number((value as { created?: number } | null)?.created ?? 0);
/** Newest card, preferring one whose saved expiry date hasn't passed (owner, 2026-12-11: never skip a customer who has a card). */
function newestCard<T extends { card: FoundCard; created: number }>(cards: T[], now: Date): T | null {
  const newestFirst = [...cards].sort((a, b) => b.created - a.created);
  return newestFirst.find(item => !cardExpired(item.card, now)) ?? newestFirst[0] ?? null;
}

/** The customer's Launch27 card: their Stripe customer's default card; with no default, their newest card. */
async function launch27Card(stripe: CardStripe, stripeCustomerId: string, now = new Date()): Promise<Launch27CardResult> {
  let customer: { deleted?: boolean; default_source?: string | { id?: string } | null; invoice_settings?: { default_payment_method?: string | { id?: string } | null } | null };
  try { customer = await stripe.customers.retrieve(stripeCustomerId) as typeof customer; }
  catch (error) { if (stripeMissing(error)) return { card: null, status: "not_found", reason: "This customer's Launch27 Stripe record wasn't found in Stripe." }; throw error; }
  if (!customer || customer.deleted) return { card: null, status: "not_found", reason: "This customer's Launch27 Stripe record was deleted in Stripe." };
  const idOf = (value: string | { id?: string } | null | undefined) => typeof value === "string" ? value : value?.id ?? null;
  const defaultId = idOf(customer.invoice_settings?.default_payment_method) ?? idOf(customer.default_source);
  if (defaultId) {
    try {
      const method = await stripe.customers.retrievePaymentMethod(stripeCustomerId, defaultId);
      const card = cardOf(method, stripeCustomerId, "launch27");
      if (card) return { card, status: "ready", reason: "Default card on the Launch27 Stripe record.", created: createdOf(method) };
    } catch (error) { if (!stripeMissing(error)) throw error; }
  }
  const listed = (await stripe.customers.listPaymentMethods(stripeCustomerId, { type: "card", limit: 10 })).data
    .map(item => ({ card: cardOf(item, stripeCustomerId, "launch27"), created: createdOf(item) }))
    .filter((item): item is { card: FoundCard; created: number } => Boolean(item.card));
  if (listed.length === 1) return { ...listed[0], status: "ready", reason: "The only card on the Launch27 Stripe record." };
  // Several cards and none marked default: the newest one (owner, 2026-12-11), not none.
  const newest = newestCard(listed, now);
  if (newest) return { ...newest, status: "ready", reason: `Newest of ${listed.length} cards on the Launch27 Stripe record (none is marked default).` };
  return { card: null, status: "no_card", reason: "No card on the Launch27 Stripe record." };
}

/**
 * Owner, 2026-12-11: when the Stripe record Launch27 gave has no card (or Launch27 gave none), the customer's card can sit on
 * another Stripe record with the same email. Use the newest card found there. Reads only.
 */
async function cardOnSameEmail(stripe: CardStripe, email: string | null | undefined, skip: string | null, now: Date): Promise<Launch27CardResult | null> {
  const address = (email ?? "").trim();
  if (!/^[^@\s]+@[^@\s]+$/.test(address)) return null;
  const ids = new Set<string>();
  for (const value of Array.from(new Set([address, address.toLowerCase()]))) {
    for (const item of (await stripe.customers.list({ email: value, limit: 10 })).data) {
      const customer = item as { id?: string; deleted?: boolean } | null;
      if (customer?.id && !customer.deleted && customer.id !== skip) ids.add(customer.id);
    }
  }
  const found: Array<{ card: FoundCard; created: number }> = [];
  for (const id of Array.from(ids)) {
    const result = await launch27Card(stripe, id, now);
    if (result.card) found.push({ card: result.card, created: result.created ?? 0 });
  }
  const newest = newestCard(found, now);
  return newest ? { card: newest.card, status: "ready", reason: "Card on another Stripe record with the same email (the one Launch27 gave had no card)." } : null;
}

/** A card the customer saved in LeadFlow, confirmed in Stripe (still on that Stripe customer). */
async function leadflowCard(db: Db, stripe: CardStripe, phone: string): Promise<FoundCard | null> {
  const saved = await getCustomerPortalSavedCard(db, phone);
  if (!saved) return null;
  try {
    return cardOf(await stripe.paymentMethods.retrieve(saved.stripePaymentMethodId), saved.stripeCustomerId, "leadflow");
  } catch (error) { if (stripeMissing(error)) return null; throw error; }
}

type MigratedBooking = typeof bookings.$inferSelect;
/**
 * LeadFlow bookings that can take a card here: paid by card, or set to invoice (e.g. booked again while LeadFlow had no card
 * for the customer). The booking still says "No card on file" either way (owner, 2026-12-11: Nancy's booking was missed).
 */
const TAKES_CARD_METHODS = ["card", "invoice"];
/**
 * The bookings Check cards covers: every migrated Launch27 booking, and (owner, 2026-12-11: a customer with a card is never
 * skipped) every other active LeadFlow booking with no card yet (or whose card came from here), whatever its payment method;
 * one paid another way (Cash App) is listed for review, never changed.
 */
async function migratedBookings(db: Db | Tx, bookingIds?: number[]): Promise<MigratedBooking[]> {
  const rows = await db.select().from(bookings).where(and(notInArray(bookings.status, ENDED as never),
    ...(bookingIds ? [inArray(bookings.id, bookingIds.length ? bookingIds : [-1])] : [])));
  const native = rows.filter(row => row.source !== LAUNCH27_MIGRATION_SOURCE);
  const profiles = native.length ? await db.select({ bookingId: bookingPaymentProfiles.bookingId, stripePaymentMethodId: bookingPaymentProfiles.stripePaymentMethodId,
    consentVersion: bookingPaymentProfiles.consentVersion }).from(bookingPaymentProfiles).where(inArray(bookingPaymentProfiles.bookingId, native.map(row => row.id))) : [];
  const hasOwnCard = new Set(profiles.filter(profile => profile.stripePaymentMethodId && profile.consentVersion !== LAUNCH27_CARD_CONSENT_VERSION).map(profile => profile.bookingId));
  // A booking missing its payment record (every booking normally has one) counts as having no card.
  return rows.filter(row => row.source === LAUNCH27_MIGRATION_SOURCE ? Boolean(getLaunch27MigrationMarker(row.priceSnapshot)) : !hasOwnCard.has(row.id));
}
/** A payment record that can take a card here: no card and no payment on it. An unfinished card link (setup) is fine. */
const TAKES_CARD = ["not_started", "setup_pending", "failed"];
function takesCard(profile: typeof bookingPaymentProfiles.$inferSelect | undefined): boolean {
  return Boolean(profile && TAKES_CARD.includes(profile.paymentStatus) && !profile.stripePaymentMethodId && !profile.stripePaymentIntentId);
}

/**
 * The card LeadFlow would use for one migrated booking (reads only).
 * A card whose saved expiry date has passed (or has no date) is still used (owner, 2026-12-10): banks often keep approving
 * saved-card charges after a reissue, so the date Stripe shows is not the test; a real decline is handled like any decline.
 * A card with a current date is still preferred over one whose date has passed.
 */
export async function evaluateCard(db: Db, stripe: CardStripe, booking: MigratedBooking, now = new Date()): Promise<{ status: CardStatus; reason: string; card: FoundCard | null }> {
  const [profile] = await db.select().from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, booking.id)).limit(1);
  if (profile && profile.paymentStatus !== "not_started" && profile.stripePaymentMethodId && profile.cardLast4) {
    const fromLaunch27 = profile.consentVersion === LAUNCH27_CARD_CONSENT_VERSION;
    const card: FoundCard = { from: fromLaunch27 ? "launch27" : "leadflow", stripeCustomerId: profile.stripeCustomerId ?? "",
      stripePaymentMethodId: profile.stripePaymentMethodId, brand: profile.cardBrand, last4: profile.cardLast4, expMonth: profile.cardExpMonth, expYear: profile.cardExpYear };
    return { status: "on_file", reason: (fromLaunch27 ? "Card brought over from Launch27." : "Card already saved in LeadFlow.") + oldDateNote(card, now), card };
  }
  if (booking.source !== LAUNCH27_MIGRATION_SOURCE && !TAKES_CARD_METHODS.includes(booking.paymentMethod))
    return { status: "review", reason: `This booking is paid by ${booking.paymentMethod === "cashapp" ? "Cash App" : booking.paymentMethod}, so no card is brought over to it.`, card: null };
  if (profile ? !takesCard(profile) : booking.source === LAUNCH27_MIGRATION_SOURCE)
    return { status: "review", reason: "This booking's LeadFlow payment record isn't in its starting state; check it in the booking.", card: null };
  const own = await leadflowCard(db, stripe, booking.customerPhone);
  if (own && !cardExpired(own, now)) return { status: "ready", reason: "Card the customer saved in LeadFlow.", card: own };
  const marker = getLaunch27MigrationMarker(booking.priceSnapshot);
  let fromLaunch27: Launch27CardResult = marker?.stripeCustomerId ? await launch27Card(stripe, marker.stripeCustomerId, now)
    : { card: null, status: "not_found", reason: "Launch27 had no Stripe customer for this customer." };
  if (!fromLaunch27.card) fromLaunch27 = await cardOnSameEmail(stripe, booking.customerEmail, marker?.stripeCustomerId ?? null, now) ?? fromLaunch27;
  if (fromLaunch27.card && !cardExpired(fromLaunch27.card, now)) return { status: fromLaunch27.status, reason: fromLaunch27.reason, card: fromLaunch27.card };
  const oldDate = fromLaunch27.card ?? own;
  if (oldDate) return { status: "ready", reason: `${oldDate.from === "leadflow" ? "Card the customer saved in LeadFlow." : fromLaunch27.reason}${oldDateNote(oldDate, now)}`, card: oldDate };
  return { status: fromLaunch27.status, reason: fromLaunch27.reason, card: fromLaunch27.card };
}

/** " Its saved expiry date (06/26) has passed; Stripe may still charge it." — empty for a card with a current date. */
function oldDateNote(card: { expMonth: number | null; expYear: number | null }, now: Date): string {
  if (!cardExpired(card, now)) return "";
  return card.expMonth && card.expYear
    ? ` Its saved expiry date (${String(card.expMonth).padStart(2, "0")}/${String(card.expYear).slice(-2)}) has passed; Stripe may still charge it.`
    : " Stripe has no expiry date for it; Stripe may still charge it.";
}

async function linkRecords(db: Db | Tx, bookingIds?: number[]): Promise<Array<{ id: number; record: LinkRecord }>> {
  const rows = await db.select({ id: opsChatMessages.id, metadata: opsChatMessages.metadata }).from(opsChatMessages)
    .where(and(eq(opsChatMessages.channel, LAUNCH27_CARD_CHANNEL), eq(opsChatMessages.quickAction, LAUNCH27_CARD_LINK_ACTION)));
  return rows.flatMap(row => {
    try {
      const record = JSON.parse(row.metadata ?? "") as LinkRecord;
      if (record?.version !== 1 || !Number.isInteger(record.bookingId)) return [];
      return bookingIds && !bookingIds.includes(record.bookingId) ? [] : [{ id: row.id, record }];
    } catch { return []; }
  });
}

async function eachLimited<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const index = next++; results[index] = await work(items[index]); }
  }));
  return results;
}

/** Step 1: every active migrated booking and the card LeadFlow could use. Reads only. */
export async function checkLaunch27Cards(db: Db, stripe: CardStripe, now = new Date()): Promise<{ rows: CardCheckRow[]; totals: Record<CardStatus, number> }> {
  const list = await migratedBookings(db);
  const linked = new Map((await linkRecords(db)).filter(item => !item.record.undoneAt).map(item => [item.record.bookingId, item.record.linkedAt]));
  const rows = await eachLimited(list, 5, async booking => {
    let result: Awaited<ReturnType<typeof evaluateCard>>;
    try { result = await evaluateCard(db, stripe, booking, now); }
    catch (error) { result = { status: "review", reason: `Stripe couldn't be read for this customer (${withoutStripeIds((error as Error).message)}). Try again.`, card: null }; }
    const { stripeCustomerId: _c, stripePaymentMethodId: _p, ...card } = result.card ?? ({} as FoundCard);
    return { bookingId: booking.id, publicBookingNumber: booking.publicBookingNumber, customerName: booking.customerName, customerPhone: booking.customerPhone,
      status: result.status, reason: result.reason, card: result.card ? card as CardCheckRow["card"] : null, broughtOverAt: linked.get(booking.id) ?? null,
      expiryPassed: result.card ? cardExpired(result.card, now) : false } satisfies CardCheckRow;
  });
  rows.sort((a, b) => a.customerName.localeCompare(b.customerName));
  const totals = { on_file: 0, ready: 0, expired: 0, no_card: 0, not_found: 0, review: 0 } as Record<CardStatus, number>;
  for (const row of rows) totals[row.status]++;
  return { rows, totals };
}

export type LinkOutcome = { bookingId: number; publicBookingNumber: string; customerName: string; result: "brought_over" | "skipped"; reason?: string; last4?: string };

/** Step 2: the chosen bookings' ready cards become their card on file. Each booking is re-checked in Stripe first. */
export async function bringOverLaunch27Cards(db: Db, stripe: CardStripe, bookingIds: number[], actor: Actor, now = new Date()): Promise<LinkOutcome[]> {
  const outcomes: LinkOutcome[] = [];
  for (const booking of await migratedBookings(db, bookingIds)) {
    const base = { bookingId: booking.id, publicBookingNumber: booking.publicBookingNumber, customerName: booking.customerName };
    let found: Awaited<ReturnType<typeof evaluateCard>>;
    try { found = await evaluateCard(db, stripe, booking, now); }
    catch (error) { outcomes.push({ ...base, result: "skipped", reason: `Stripe couldn't be read (${withoutStripeIds((error as Error).message)}).` }); continue; }
    if (found.status !== "ready" || !found.card) { outcomes.push({ ...base, result: "skipped", reason: found.reason }); continue; }
    const card = found.card;
    try {
      await db.transaction(async tx => {
        const [locked] = await tx.select().from(bookings).where(eq(bookings.id, booking.id)).limit(1).for("update");
        const migrated = locked?.source === LAUNCH27_MIGRATION_SOURCE;
        if (!locked || ENDED.includes(locked.status) || (migrated ? !getLaunch27MigrationMarker(locked.priceSnapshot) : !TAKES_CARD_METHODS.includes(locked.paymentMethod)))
          throw new Launch27CardError("The booking can't take a card now (cancelled, or paid another way).");
        const profileQuery = () => tx.select().from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, booking.id)).limit(1).for("update");
        let [profile] = await profileQuery();
        let profileCreated = false;
        if (!profile && !migrated) {
          // Missing payment record: created in its starting state, the same way the booking's payment buttons do.
          const [funnelRow] = await tx.select({ id: bookingFunnelRecords.id }).from(bookingFunnelRecords).where(eq(bookingFunnelRecords.bookingId, booking.id)).limit(1);
          if (!funnelRow) throw new Launch27CardError("This booking is missing its payment record. Please tell the developer which booking this is.");
          const created = new Date();
          await tx.insert(bookingPaymentProfiles).values({ bookingId: booking.id, funnelRecordId: funnelRow.id, paymentStatus: "not_started", version: 1, createdAt: created, updatedAt: created });
          [profile] = await profileQuery();
          profileCreated = true;
        }
        if (!profile || !takesCard(profile)) throw new Launch27CardError("The booking's payment record changed; check cards again.");
        const visits = await tx.select({ jobId: leadflowJobs.id, hasStripeCard: leadflowJobs.hasStripeCard, paymentBrand: leadflowJobs.paymentBrand, paymentLast4: leadflowJobs.paymentLast4 })
          .from(leadflowJobs).where(eq(leadflowJobs.bookingId, booking.id)).for("update");
        const [funnel] = await tx.select({ stripeCustomerId: bookingFunnelRecords.stripeCustomerId, stripePaymentMethodId: bookingFunnelRecords.stripePaymentMethodId,
          paymentBrand: bookingFunnelRecords.paymentBrand, paymentLast4: bookingFunnelRecords.paymentLast4 }).from(bookingFunnelRecords).where(eq(bookingFunnelRecords.bookingId, booking.id)).limit(1);
        const at = new Date();
        const updated = await tx.update(bookingPaymentProfiles).set({ paymentStatus: "card_on_file", stripeCustomerId: card.stripeCustomerId, stripePaymentMethodId: card.stripePaymentMethodId,
          cardBrand: card.brand, cardLast4: card.last4, cardExpMonth: card.expMonth, cardExpYear: card.expYear,
          consentVersion: LAUNCH27_CARD_CONSENT_VERSION, consentText: null, consentAcceptedAt: null,
          version: sql`${bookingPaymentProfiles.version} + 1`, updatedAt: at }).where(and(eq(bookingPaymentProfiles.id, profile.id), eq(bookingPaymentProfiles.version, profile.version)));
        if (affected(updated) !== 1) throw new Launch27CardError("The booking's payment record changed; check cards again.");
        await syncNativeBookingPaymentState(tx, { bookingId: booking.id, paymentStatus: "card_on_file", paymentBrand: card.brand, paymentLast4: card.last4 });
        // An invoice booking now has a card: it is paid by card, as when Book again finds a saved card.
        if (locked.paymentMethod !== "card") await tx.update(bookings).set({ paymentMethod: "card", updatedAt: at }).where(eq(bookings.id, booking.id));
        await tx.update(bookingFunnelRecords).set({ stripeCustomerId: card.stripeCustomerId, stripePaymentMethodId: card.stripePaymentMethodId,
          paymentBrand: card.brand, paymentLast4: card.last4, updatedAt: at }).where(eq(bookingFunnelRecords.bookingId, booking.id));
        const record: LinkRecord = { version: 1, ...base, linkedAt: at.toISOString(), linkedBy: actor, card, profileId: profile.id,
          bookingPaymentStatusBefore: locked.paymentStatus,
          ...(locked.paymentMethod !== "card" ? { bookingPaymentMethodBefore: locked.paymentMethod } : {}), ...(profileCreated ? { profileCreated } : {}),
          profileBefore: { consentVersion: profile.consentVersion, consentText: profile.consentText, consentAcceptedAt: profile.consentAcceptedAt, failureCode: profile.failureCode, failureMessage: profile.failureMessage,
            paymentStatus: profile.paymentStatus, stripeCustomerId: profile.stripeCustomerId, stripeSetupIntentId: profile.stripeSetupIntentId },
          visitsBefore: visits.map(visit => ({ ...visit, hasStripeCard: Number(visit.hasStripeCard) })), funnelBefore: funnel ?? null };
        await tx.insert(opsChatMessages).values({ channel: LAUNCH27_CARD_CHANNEL, quickAction: LAUNCH27_CARD_LINK_ACTION, authorName: actor.agentName, authorRole: "system",
          body: `Card ending ${card.last4} brought over from ${card.from === "leadflow" ? "LeadFlow" : "Launch27"} for ${booking.customerName} (${booking.publicBookingNumber}). Nothing was charged.`,
          cardStatus: "resolved", metadata: JSON.stringify(record), lastActivityAt: Date.now() });
      });
      outcomes.push({ ...base, result: "brought_over", last4: card.last4 });
    } catch (error) {
      if (!(error instanceof Launch27CardError)) throw error;
      outcomes.push({ ...base, result: "skipped", reason: error.message });
    }
  }
  return outcomes;
}

export type UndoCardOutcome = { bookingId: number; publicBookingNumber: string; customerName: string; result: "undone" | "already_undone" | "refused"; reason?: string };

/** Step 5: puts brought-over bookings back exactly as before, while the card hasn't been used. Nothing in Stripe changes. */
export async function undoLaunch27CardLinks(db: Db, bookingIds: number[], actor: Actor): Promise<UndoCardOutcome[]> {
  const outcomes: UndoCardOutcome[] = [];
  const latest = new Map<number, { id: number; record: LinkRecord }>();
  for (const item of await linkRecords(db, bookingIds)) if ((latest.get(item.record.bookingId)?.id ?? 0) < item.id) latest.set(item.record.bookingId, item);
  for (const bookingId of bookingIds) {
    const item = latest.get(bookingId);
    if (!item) { outcomes.push({ bookingId, publicBookingNumber: "", customerName: "", result: "refused", reason: "No card was brought over for this booking." }); continue; }
    const { record } = item;
    const base = { bookingId, publicBookingNumber: record.publicBookingNumber, customerName: record.customerName };
    if (record.undoneAt) { outcomes.push({ ...base, result: "already_undone" }); continue; }
    try {
      await db.transaction(async tx => {
        const [locked] = await tx.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1).for("update");
        if (!locked) throw new Launch27CardError("The booking no longer exists.");
        const [profile] = await tx.select().from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, bookingId)).limit(1).for("update");
        if (!profile || profile.id !== record.profileId || profile.paymentStatus !== "card_on_file" || profile.consentVersion !== LAUNCH27_CARD_CONSENT_VERSION
          || profile.stripePaymentMethodId !== record.card.stripePaymentMethodId || profile.stripePaymentIntentId || profile.stripeSetupIntentId !== (record.profileBefore?.stripeSetupIntentId ?? null))
          throw new Launch27CardError("The booking's card changed or was used since it was brought over.");
        const visitIds = (await tx.select({ id: leadflowJobs.id }).from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId))).map(row => row.id);
        const used = await tx.select({ id: paymentAuthorizations.id }).from(paymentAuthorizations).where(and(inArray(paymentAuthorizations.status, LIVE_PAYMENT),
          sql`(${paymentAuthorizations.bookingPaymentProfileId} = ${profile.id} OR ${paymentAuthorizations.notes} LIKE ${`${visitNotesPrefix(bookingId)}%`})`)).limit(1);
        if (used.length) throw new Launch27CardError("A pre-authorization or charge was made with this card; it stays.");
        const at = new Date();
        await tx.update(bookingPaymentProfiles).set({ paymentStatus: "not_started", stripeCustomerId: null, stripePaymentMethodId: null, cardBrand: null, cardLast4: null,
          cardExpMonth: null, cardExpYear: null, consentVersion: null, consentText: null, consentAcceptedAt: null, failureCode: null, failureMessage: null, ...record.profileBefore,
          version: sql`${bookingPaymentProfiles.version} + 1`, updatedAt: at }).where(eq(bookingPaymentProfiles.id, profile.id));
        await syncNativeBookingPaymentState(tx, { bookingId, paymentStatus: record.bookingPaymentStatusBefore, paymentBrand: null, paymentLast4: null });
        if (record.bookingPaymentMethodBefore && locked.paymentMethod === "card")
          await tx.update(bookings).set({ paymentMethod: record.bookingPaymentMethodBefore, updatedAt: at }).where(eq(bookings.id, bookingId));
        // Visits that existed before get their own earlier card details back (Launch27 showed its card on them).
        for (const visit of record.visitsBefore.filter(visit => visitIds.includes(visit.jobId)))
          await tx.update(leadflowJobs).set({ hasStripeCard: visit.hasStripeCard, paymentBrand: visit.paymentBrand, paymentLast4: visit.paymentLast4, updatedAt: at })
            .where(and(eq(leadflowJobs.id, visit.jobId), eq(leadflowJobs.bookingId, bookingId)));
        if (record.funnelBefore) await tx.update(bookingFunnelRecords).set({ ...record.funnelBefore, updatedAt: at }).where(eq(bookingFunnelRecords.bookingId, bookingId));
        const done: LinkRecord = { ...record, undoneAt: at.toISOString(), undoneBy: actor };
        await tx.update(opsChatMessages).set({ metadata: JSON.stringify(done) }).where(eq(opsChatMessages.id, item.id));
      });
      outcomes.push({ ...base, result: "undone" });
    } catch (error) {
      if (!(error instanceof Launch27CardError)) throw error;
      outcomes.push({ ...base, result: "refused", reason: error.message });
    }
  }
  return outcomes;
}

// ── Billing switch (step 3) ──────────────────────────────────────────────────────────────────────────────────────────
export type BillingSwitch = { on: boolean; since: string | null; by: string | null };
export async function launch27BillingSwitch(db: Db | Tx): Promise<BillingSwitch> {
  const [row] = await db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, LAUNCH27_BILLING_SETTING)).limit(1);
  try {
    const value = row?.value ? JSON.parse(row.value) as { since?: unknown; by?: unknown } : null;
    if (value && typeof value.since === "string") return { on: true, since: value.since, by: typeof value.by === "string" ? value.by : null };
  } catch { /* unreadable = off */ }
  return { on: false, since: null, by: null };
}
/** True while LeadFlow must not pre-authorize or charge this booking: migrated and billing not switched to LeadFlow. */
export async function billedThroughLaunch27(db: Db | Tx, booking: { source: string | null }): Promise<boolean> {
  return booking.source === LAUNCH27_MIGRATION_SOURCE && !(await launch27BillingSwitch(db)).on;
}
export const LAUNCH27_BILLED_MESSAGE = "This customer is still billed through Launch27. Switch billing to LeadFlow (Settings → Migration) before pre-authorizing or charging.";

export async function setLaunch27BillingSwitch(db: Db, on: boolean, actor: Actor): Promise<BillingSwitch> {
  const value = on ? JSON.stringify({ since: new Date().toISOString(), by: actor.agentName }) : "";
  await db.insert(appSettings).values({ key: LAUNCH27_BILLING_SETTING, value, label: "Launch27 customers billed in LeadFlow",
    description: "Set from Settings → Migration. Empty: migrated customers are still billed through Launch27.", fieldType: "text" })
    .onDuplicateKeyUpdate({ set: { value } });
  await db.insert(opsChatMessages).values({ channel: LAUNCH27_CARD_CHANNEL, quickAction: LAUNCH27_BILLING_ACTION, authorName: actor.agentName, authorRole: "system",
    body: on ? `Billing for migrated Launch27 customers switched to LeadFlow by ${actor.agentName}.` : `Billing for migrated Launch27 customers switched back to Launch27 by ${actor.agentName}.`,
    cardStatus: "resolved", metadata: JSON.stringify({ version: 1, on, at: new Date().toISOString(), by: actor }), lastActivityAt: Date.now() });
  return launch27BillingSwitch(db);
}

export const _testing = { cardOf, launch27Card, leadflowCard, linkRecords };
