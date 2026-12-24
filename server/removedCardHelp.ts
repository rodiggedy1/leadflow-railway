/**
 * Removed saved card (owner-approved 2026-12-24, fixes 1 and 2).
 *
 * Cards brought over from Launch27 stay on Launch27's Stripe customers (same Stripe account). When a card is taken off its
 * Stripe customer outside LeadFlow, Stripe refuses every later payment with it ("...was detached from a Customer. It may not
 * be used again."). LeadFlow never removes cards itself.
 *
 * 1. Plain message: when a pre-authorization fails, LeadFlow asks Stripe whether the saved card is still on its customer.
 *    If not, the record's error becomes a plain sentence and staff are pointed to Send card link.
 * 2. The customer's current card: if the same Stripe customer has another card (their default, else the newest), staff see
 *    it and can press "Use this card". Only that press switches the booking's saved card; nothing is charged here.
 *
 * Reads Stripe only; never changes anything in Stripe.
 */
import { and, eq, sql } from "drizzle-orm";
import { bookingFunnelRecords, bookingPaymentProfiles, bookings, opsChatMessages, paymentAuthorizations } from "../drizzle/schema";
import { syncNativeBookingPaymentState } from "./bookingLifecycleService";
import type { getDb } from "./db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/** The Stripe reads used here (the real client fits; tests pass a fake). Reads only. */
export type RemovedCardStripe = {
  paymentMethods: { retrieve(id: string): Promise<unknown> };
  customers: {
    retrieve(id: string): Promise<unknown>;
    listPaymentMethods(id: string, params: { type: "card"; limit: number }): Promise<{ data: unknown[] }>;
  };
};

export class RemovedCardError extends Error {
  constructor(public code: "NOT_FOUND" | "BAD_REQUEST" | "CONFLICT", message: string) { super(message); }
}
const refuse = (code: RemovedCardError["code"], message: string): never => { throw new RemovedCardError(code, message); };

export const REMOVED_CARD_MESSAGE = "This card was removed from the customer in Stripe, so it can't be charged again.";
export const CARD_CHANGE_CHANNEL = "booking_payment_card";

export type CurrentCard = { brand: string | null; last4: string; expMonth: number | null; expYear: number | null };
type FoundCard = CurrentCard & { paymentMethodId: string; created: number };

const idOf = (value: unknown): string | null => typeof value === "string" ? value : (value as { id?: string } | null)?.id ?? null;
const missing = (error: unknown) => {
  const { statusCode, code } = (error ?? {}) as { statusCode?: number; code?: string };
  return statusCode === 404 || code === "resource_missing";
};
function cardOf(value: unknown, customerId: string): FoundCard | null {
  const method = value as { id?: string; type?: string; customer?: unknown; created?: number; card?: { brand?: string; last4?: string; exp_month?: number; exp_year?: number } } | null;
  if (!method?.id || !method.card?.last4 || idOf(method.customer) !== customerId) return null;
  return { paymentMethodId: method.id, brand: method.card.brand ?? null, last4: method.card.last4, expMonth: method.card.exp_month ?? null,
    expYear: method.card.exp_year ?? null, created: Number(method.created ?? 0) };
}
const expired = (card: CurrentCard, now: Date) => {
  if (!card.expMonth || !card.expYear) return true;
  const year = now.getUTCFullYear(), month = now.getUTCMonth() + 1;
  return card.expYear < year || (card.expYear === year && card.expMonth < month);
};

/** true = the card is no longer on this Stripe customer; false = it is; null = Stripe couldn't say. */
export async function cardRemovedFromCustomer(stripe: RemovedCardStripe, customerId: string, paymentMethodId: string): Promise<boolean | null> {
  try { return idOf((await stripe.paymentMethods.retrieve(paymentMethodId) as { customer?: unknown } | null)?.customer) !== customerId; }
  catch (error) { return missing(error) ? true : null; }
}

/** The customer's current card on the same Stripe customer: the default card, else the newest unexpired one, else the newest. */
async function currentCard(stripe: RemovedCardStripe, customerId: string, removedId: string, now: Date): Promise<FoundCard | null> {
  const customer = await stripe.customers.retrieve(customerId) as { deleted?: boolean; default_source?: unknown; invoice_settings?: { default_payment_method?: unknown } | null } | null;
  if (!customer || customer.deleted) return null;
  const cards = (await stripe.customers.listPaymentMethods(customerId, { type: "card", limit: 10 })).data
    .map(item => cardOf(item, customerId)).filter((card): card is FoundCard => !!card && card.paymentMethodId !== removedId);
  const defaultId = idOf(customer.invoice_settings?.default_payment_method) ?? idOf(customer.default_source);
  const byDefault = cards.find(card => card.paymentMethodId === defaultId);
  if (byDefault) return byDefault;
  const newestFirst = [...cards].sort((a, b) => b.created - a.created);
  return newestFirst.find(card => !expired(card, now)) ?? newestFirst[0] ?? null;
}

async function savedCardOf(db: Db, bookingId: number) {
  const [profile] = await db.select().from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, bookingId)).limit(1);
  return profile?.stripeCustomerId && profile.stripePaymentMethodId ? profile : null;
}
const visible = (card: FoundCard): CurrentCard => ({ brand: card.brand, last4: card.last4, expMonth: card.expMonth, expYear: card.expYear });

/** Read for the Booking CRM: is the booking's saved card still on its Stripe customer, and if not, their current card. */
export async function removedCardCheck(db: Db, stripe: RemovedCardStripe, bookingId: number, now = new Date()):
  Promise<{ removed: false } | { removed: true; message: string; currentCard: CurrentCard | null }> {
  const profile = await savedCardOf(db, bookingId);
  if (!profile) return { removed: false };
  if (await cardRemovedFromCustomer(stripe, profile.stripeCustomerId!, profile.stripePaymentMethodId!) !== true) return { removed: false };
  const card = await currentCard(stripe, profile.stripeCustomerId!, profile.stripePaymentMethodId!, now).catch(() => null);
  return { removed: true, message: REMOVED_CARD_MESSAGE, currentCard: card ? visible(card) : null };
}

/** After a failed pre-authorization: if its card was removed in Stripe, the record's error becomes the plain sentence.
 * Never throws; returns the message to show (or null to keep Stripe's). */
export async function explainFailedPreauthorization(db: Db, stripe: RemovedCardStripe, paymentId: number): Promise<string | null> {
  try {
    const [row] = await db.select().from(paymentAuthorizations).where(eq(paymentAuthorizations.id, paymentId)).limit(1);
    if (!row || row.status !== "failed" || !row.stripeCustomerId || !row.stripePaymentMethodId) return null;
    if (await cardRemovedFromCustomer(stripe, row.stripeCustomerId, row.stripePaymentMethodId) !== true) return null;
    await db.update(paymentAuthorizations).set({ errorMessage: REMOVED_CARD_MESSAGE })
      .where(and(eq(paymentAuthorizations.id, row.id), eq(paymentAuthorizations.status, "failed")));
    return REMOVED_CARD_MESSAGE;
  } catch { return null; }
}

/** Staff pressed "Use this card": the booking's saved card becomes the customer's current card on the same Stripe customer.
 * The card staff saw must still be the one Stripe has. Nothing is charged; the booking's payment status is unchanged. */
export async function useCurrentCard(db: Db, stripe: RemovedCardStripe, input: { bookingId: number; last4: string; expMonth: number | null; expYear: number | null },
  actor: { agentName: string }, now = new Date()): Promise<CurrentCard> {
  const before = await savedCardOf(db, input.bookingId);
  if (!before) return refuse("NOT_FOUND", "This booking has no saved card.");
  const removed = await cardRemovedFromCustomer(stripe, before.stripeCustomerId!, before.stripePaymentMethodId!);
  if (removed === false) return refuse("CONFLICT", "The saved card is still on the customer in Stripe; nothing was changed.");
  if (removed === null) return refuse("CONFLICT", "Stripe didn't answer. Try again in a moment.");
  const card = await currentCard(stripe, before.stripeCustomerId!, before.stripePaymentMethodId!, now);
  if (!card || card.last4 !== input.last4 || card.expMonth !== input.expMonth || card.expYear !== input.expYear)
    return refuse("CONFLICT", "The customer's card in Stripe changed. Refresh and check again.");
  await db.transaction(async tx => {
    const [profile] = await tx.select().from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.id, before.id)).limit(1).for("update");
    if (!profile || profile.version !== before.version || profile.stripePaymentMethodId !== before.stripePaymentMethodId || profile.stripeCustomerId !== before.stripeCustomerId)
      refuse("CONFLICT", "The booking's card changed while you were looking. Refresh and check again.");
    const [booking] = await tx.select().from(bookings).where(eq(bookings.id, input.bookingId)).limit(1).for("update");
    if (!booking) refuse("NOT_FOUND", "Booking not found.");
    const at = new Date(now);
    await tx.update(bookingPaymentProfiles).set({ stripePaymentMethodId: card.paymentMethodId, cardBrand: card.brand, cardLast4: card.last4,
      cardExpMonth: card.expMonth, cardExpYear: card.expYear, failureCode: null, failureMessage: null,
      version: sql`${bookingPaymentProfiles.version} + 1`, updatedAt: at }).where(eq(bookingPaymentProfiles.id, profile!.id));
    // The booking's payment status stays as it is; only the card shown on it changes.
    await syncNativeBookingPaymentState(tx, { bookingId: booking!.id, paymentStatus: booking!.paymentStatus, paymentBrand: card.brand, paymentLast4: card.last4 });
    await tx.update(bookingFunnelRecords).set({ stripePaymentMethodId: card.paymentMethodId, paymentBrand: card.brand, paymentLast4: card.last4, updatedAt: at })
      .where(eq(bookingFunnelRecords.bookingId, booking!.id));
    // Who switched the card, from which to which (no Stripe ids in the text).
    await tx.insert(opsChatMessages).values({ channel: CARD_CHANGE_CHANNEL, quickAction: "card_replaced", authorName: actor.agentName.slice(0, 128), authorRole: "office",
      body: `${actor.agentName} switched ${booking!.customerName}'s card (${booking!.publicBookingNumber}) from ending ${profile!.cardLast4 ?? "?"} (removed in Stripe) to ${card.brand ?? "card"} ending ${card.last4}. Nothing was charged.`.slice(0, 500),
      cardStatus: "resolved", metadata: JSON.stringify({ version: 1, bookingId: booking!.id, profileId: profile!.id, before: { stripePaymentMethodId: profile!.stripePaymentMethodId, last4: profile!.cardLast4 },
        after: { stripePaymentMethodId: card.paymentMethodId, last4: card.last4 }, at: at.getTime(), by: actor.agentName }), lastActivityAt: at.getTime() });
  });
  return visible(card);
}
