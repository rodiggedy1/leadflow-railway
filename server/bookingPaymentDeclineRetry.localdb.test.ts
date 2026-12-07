// Try again after a decline (owner-approved 2026-12-04, booking MIB-B73D5236B752): "Place hold" / "Charge" refused every new
// try with "A verified card on file is required" after Stripe declined the card once. Since Phase 1 (owner, 2026-12-07) new
// holds are made from each appointment's own Pre-authorize, which runs the same check first. Through the real procedures.
// Real local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1), invented data, a FAKE Stripe (no network), nothing sent.
// Skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { bookingPaymentProfiles, bookings, leadflowJobs, paymentAuthorizations } from "../drizzle/schema";

// ── Fake Stripe: the same request key gives the same answer (as Stripe does); a decline creates the payment
// (needing a new card) and then answers with an error, as Stripe does for a declined card. ──
const fake = vi.hoisted(() => {
  const state = {
    calls: [] as Array<{ op: string; args: any[] }>,
    intents: new Map<string, any>(),
    byKey: new Map<string, { params: string; intent?: any; error?: any }>(),
    next: [] as Array<"decline" | "succeed_then_drop" | "drop_before_stripe">,
    seq: 0,
  };
  const missing = () => Object.assign(new Error("No such object"), { statusCode: 404 });
  const stripe = {
    paymentIntents: {
      create: async (params: any, options: { idempotencyKey: string }) => {
        state.calls.push({ op: "paymentIntents.create", args: [params, options] });
        const prior = state.byKey.get(options.idempotencyKey);
        if (prior) {
          if (prior.params !== JSON.stringify(params)) throw Object.assign(new Error("Keys for idempotent requests can only be used with the same parameters"), { statusCode: 400 });
          if (prior.error) throw prior.error;
          return prior.intent;
        }
        const mode = state.next.shift();
        if (mode === "drop_before_stripe") throw Object.assign(new Error("socket hang up"), { type: "StripeConnectionError" });
        const intent: any = { id: `pi_fake_${++state.seq}`, amount: params.amount, customer: params.customer, metadata: params.metadata,
          created: Math.floor(Date.now() / 1000), payment_method_options: { card: { capture_before: 1_900_000_000 } },
          status: params.capture_method === "manual" ? "requires_capture" : "succeeded" };
        if (mode === "decline") {
          intent.status = "requires_payment_method"; intent.last_payment_error = { code: "card_declined" };
          const error = Object.assign(new Error("Your card was declined."), { statusCode: 402, type: "StripeCardError", code: "card_declined", payment_intent: intent });
          state.intents.set(intent.id, intent); state.byKey.set(options.idempotencyKey, { params: JSON.stringify(params), error });
          throw error;
        }
        state.intents.set(intent.id, intent); state.byKey.set(options.idempotencyKey, { params: JSON.stringify(params), intent });
        if (mode === "succeed_then_drop") throw Object.assign(new Error("socket hang up"), { type: "StripeConnectionError" });
        return intent;
      },
      list: async (params: { customer: string; limit: number }) => { state.calls.push({ op: "paymentIntents.list", args: [params] });
        return { data: [...state.intents.values()].filter(i => i.customer === params.customer).reverse(), has_more: false }; },
      retrieve: async (id: string) => { state.calls.push({ op: "paymentIntents.retrieve", args: [id] }); const i = state.intents.get(id); if (!i) throw missing(); return i; },
      cancel: async (id: string) => { state.calls.push({ op: "paymentIntents.cancel", args: [id] }); const i = state.intents.get(id); if (!i) throw missing(); i.status = "canceled"; return i; },
    },
  };
  return { state, stripe };
});
vi.mock("./stripeClient", () => ({ getStripeClient: () => fake.stripe }));
const network = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock("./openphone", async importOriginal => ({ ...(await importOriginal<object>()), sendSms: async (...args: unknown[]) => { network.calls.push(args); return { success: false }; } }));
vi.mock("./_core/agentAuth", async importOriginal => ({ ...(await importOriginal<object>()),
  getAgentFromRequest: async () => ({ agentId: 7, agentName: "Jane Office (fictional)", agentEmail: "jane@example.invalid", isAdmin: true }) }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, seq = 0;
const ctx = { req: { headers: {}, originalUrl: "/test" }, res: {} } as any;
const payments = async () => (await import("./bookingPaymentAdminRouter")).bookingPaymentAdminRouter.createCaller(ctx);
const linkApi = async () => (await import("./bookingPaymentLinkRouter")).bookingPaymentLinkRouter.createCaller(ctx);
const profileOf = async (bookingId: number) => (await db.select().from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, bookingId)))[0];
const bookingOf = async (id: number) => (await db.select().from(bookings).where(eq(bookings.id, id)))[0];
const attemptsOf = async (profileId: number) => db.select().from(paymentAuthorizations).where(eq(paymentAuthorizations.bookingPaymentProfileId, profileId));
const creates = () => fake.state.calls.filter(call => call.op === "paymentIntents.create");
const lists = () => fake.state.calls.filter(call => call.op === "paymentIntents.list");
/** Makes the booking's attempts look older (the retry waits 2 minutes after an attempt started). */
const age = async (profileId: number, minutes = 5) => pool.query("UPDATE payment_authorizations SET createdAt = DATE_SUB(createdAt, INTERVAL ? MINUTE) WHERE bookingPaymentProfileId = ?", [minutes, profileId]);

/** An invented booked card booking ($200 first cleaning) with a saved card, like Nicole's. */
async function cardBooking() {
  const n = ++seq, now = new Date(), date = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-D${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "a".repeat(64), source: "public", status: "needs_attention", availabilityStatus: "requested", assignmentStatus: "unassigned",
    paymentStatus: "card_on_file", paymentMethod: "card", customerName: `Fictional Declined ${n}`, customerPhone: `+1302556${String(1000 + n)}`, customerEmail: "d@example.invalid",
    serviceId: "standard", serviceName: "Standard cleaning", bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: `${n} Invented Way`,
    requestedLocalDate: date, requestedLocalTime: "10:00", requestedTimeZone: "America/New_York", requestedStartAt: Date.now() + 5 * 86_400_000, recurrence: "one_time",
    pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: 20000, priceSnapshot: { immutable: true, originalTotalCents: 20000 }, createdAt: now, updatedAt: now } as any);
  const bookingId = Number(inserted.insertId);
  await db.insert(bookingPaymentProfiles).values({ bookingId, funnelRecordId: 700_000 + n, paymentStatus: "card_on_file", version: 1, stripeCustomerId: `cus_declined_${n}`,
    stripePaymentMethodId: `pm_declined_${n}`, cardBrand: "mastercard", cardLast4: "8032", cardExpMonth: 12, cardExpYear: new Date().getFullYear() + 3, createdAt: now, updatedAt: now } as any);
  const profile = await profileOf(bookingId);
  const { NATIVE_BOOKING_OPERATIONAL_ORIGIN } = await import("./bookingLifecycleService");
  const [job] = await db.insert(leadflowJobs).values({ origin: NATIVE_BOOKING_OPERATIONAL_ORIGIN, bookingId, jobDate: date, serviceDateTime: `${date}T15:00:00.000Z`,
    customerName: `Fictional Declined ${n}`, customerPhone: `+1302556${String(1000 + n)}`, jobAddress: `${n} Invented Way`, serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: "[]", bookingStatus: "assigned", jobTotalCents: 20000 } as any);
  return { bookingId, profileId: profile.id as number, jobId: Number((job as any).insertId), customer: `cus_declined_${n}` };
}
/** A booking-button attempt made BEFORE Phase 1 that Stripe declined (or whose answer was lost), left as the old code left it. */
async function earlierAttempt(c: Awaited<ReturnType<typeof cardBooking>>, mode: "decline" | "succeed_then_drop" | "drop_before_stripe", operation: "authorization" | "direct_charge" = "authorization") {
  const booking = await bookingOf(c.bookingId);
  const [row] = await db.insert(paymentAuthorizations).values({ bookingPaymentProfileId: c.profileId, customerName: booking.customerName, customerPhone: booking.customerPhone,
    stripeCustomerId: c.customer, stripePaymentMethodId: (await profileOf(c.bookingId)).stripePaymentMethodId, amountCents: 20000, operation, status: "pending_card" } as any);
  const attemptId = Number((row as any).insertId);
  fake.state.next.push(mode);
  const intent = await fake.stripe.paymentIntents.create({ amount: 20000, customer: c.customer, capture_method: operation === "authorization" ? "manual" : undefined,
    metadata: { source: "leadflow_booking", bookingId: String(c.bookingId), bookingPaymentProfileId: String(c.profileId), operation, leadflowAuthorizationAttemptId: String(attemptId) } },
    { idempotencyKey: `leadflow:booking:${c.bookingId}:${operation}:v1` }).catch((error: any) => error.payment_intent ?? null);
  if (intent && mode === "decline") await db.update(paymentAuthorizations).set({ stripePaymentIntentId: intent.id }).where(eq(paymentAuthorizations.id, attemptId));
  await db.update(bookingPaymentProfiles).set({ paymentStatus: "failed" }).where(eq(bookingPaymentProfiles.id, c.profileId));
  fake.state.calls.length = 0;
}
const preauthorize = async (c: Awaited<ReturnType<typeof cardBooking>>) =>
  (await payments()).visits.preauthorize({ bookingId: c.bookingId, jobId: c.jobId, expectedAmountCents: 20000, confirmed: true });

run("Try again after a decline (owner, 2026-12-04)", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool); process.env.DATABASE_URL = url;
    // The invoice tables the hold/charge guard reads (same definitions as launch27Cards.localdb.test.ts).
    await pool.query("CREATE TABLE IF NOT EXISTS payable_invoices (id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, accountId INT NOT NULL DEFAULT 0, status VARCHAR(32) NOT NULL DEFAULT 'open')");
    await pool.query(`CREATE TABLE IF NOT EXISTS payable_invoice_lines (id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, invoiceId INT UNSIGNED NOT NULL, sourceServiceId VARCHAR(100) NOT NULL,
      occurrenceKey VARCHAR(100) NOT NULL UNIQUE, serviceDate VARCHAR(10) NOT NULL, description VARCHAR(500) NOT NULL, address VARCHAR(500) NOT NULL, amountCents INT UNSIGNED NOT NULL,
      paidCents INT UNSIGNED NOT NULL DEFAULT 0, manualPaidCents INT UNSIGNED NOT NULL DEFAULT 0)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS payable_invoice_manual_payments (occurrenceKey VARCHAR(100) NOT NULL PRIMARY KEY, sourceServiceId VARCHAR(100) NOT NULL, accountId INT NOT NULL,
      serviceDate VARCHAR(10) NOT NULL, amountCents INT UNSIGNED NOT NULL, requestId CHAR(36) NOT NULL, payloadHash CHAR(64) NOT NULL, reviewHash CHAR(64) NOT NULL, recordedByAgentId INT NOT NULL, recordedAtMs BIGINT UNSIGNED NOT NULL)`);
    for (const table of ["bookings", "leadflow_jobs", "booking_payment_profiles", "payment_authorizations", "payable_invoice_lines", "payable_invoice_manual_payments", "agents", "card_auth_tokens"])
      await pool.query(`DELETE FROM \`${table}\``);
    await pool.query("INSERT INTO agents (id, name, email, passwordHash, isActive, isAdmin) VALUES (7, 'Jane Office (fictional)', 'jane@example.invalid', 'x', 1, 1)");
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; fake.state.calls.length = 0; fake.state.next.length = 0; network.calls.length = 0; });

  it("declined earlier, then the appointment's Pre-authorize: Stripe confirms the decline, the hold is placed once; a card link can be sent after the decline", async () => {
    const c = await cardBooking();
    await earlierAttempt(c, "decline");
    expect(await linkApi().then(api => api.state({ bookingId: c.bookingId }))).toMatchObject({ eligible: true, reason: "declined", card: { last4: "8032" } });
    // The appointment still offers Pre-authorize with the saved card.
    expect((await (await payments()).visits.forBooking({ bookingId: c.bookingId })).card).toMatchObject({ last4: "8032" });
    // Right after the decline (under 2 minutes) it still waits.
    await expect(preauthorize(c)).rejects.toThrow(/less than 2 minutes/);
    await age(c.profileId);
    expect(await preauthorize(c)).toMatchObject({ status: "authorized" });
    expect(await profileOf(c.bookingId)).toMatchObject({ paymentStatus: "card_on_file", version: 2 });
    const attempts = await attemptsOf(c.profileId);
    expect(attempts.map((a: any) => a.status)).toEqual(["failed"]);
    expect(attempts[0].errorMessage).toMatch(/^Declined by Stripe \(checked when Jane Office \(fictional\) tried again\)/);
    expect(creates().map(call => call.args[0].amount)).toEqual([20000]);
    expect(network.calls).toEqual([]);
  });

  it("unclear: the charge went through at Stripe but the answer was lost → refused, nothing changed, no new hold", async () => {
    const c = await cardBooking();
    await earlierAttempt(c, "succeed_then_drop", "direct_charge");
    await age(c.profileId);
    const before = { profile: await profileOf(c.bookingId), attempts: await attemptsOf(c.profileId) };
    await expect(preauthorize(c)).rejects.toThrow(/already went through/);
    expect(creates()).toEqual([]);
    expect(await profileOf(c.bookingId)).toEqual(before.profile);
    expect(await attemptsOf(c.profileId)).toEqual(before.attempts);
  });

  it("unclear: Stripe has no record of the earlier attempt → refused, nothing changed", async () => {
    const c = await cardBooking();
    await earlierAttempt(c, "drop_before_stripe", "direct_charge");
    await age(c.profileId);
    const before = await profileOf(c.bookingId);
    await expect(preauthorize(c)).rejects.toThrow(/no declined payment|no record/);
    expect(creates()).toEqual([]);
    expect(await profileOf(c.bookingId)).toEqual(before);
  });

  it("unclear: a hold still open in Stripe → refused", async () => {
    const c = await cardBooking();
    await earlierAttempt(c, "decline");
    await age(c.profileId);
    fake.state.intents.set("pi_open_hold", { id: "pi_open_hold", status: "requires_capture", amount: 20000, customer: c.customer, created: Math.floor(Date.now() / 1000),
      metadata: { source: "leadflow_booking", bookingId: String(c.bookingId), bookingPaymentProfileId: String(c.profileId), operation: "authorization" } });
    await expect(preauthorize(c)).rejects.toThrow(/still open/);
    expect(creates()).toEqual([]);
    expect(await profileOf(c.bookingId)).toMatchObject({ paymentStatus: "failed", version: 1 });
  });

  it("a booking that was not declined: Pre-authorize works as before, Stripe is not asked anything extra; the booking's own buttons take no new payment", async () => {
    const c = await cardBooking();
    expect(await preauthorize(c)).toMatchObject({ status: "authorized" });
    expect(lists()).toEqual([]);
    expect(await profileOf(c.bookingId)).toMatchObject({ version: 1, paymentStatus: "card_on_file" });
    const pay = await payments();
    await expect(pay.placeHold({ bookingId: c.bookingId, confirmed: true })).rejects.toThrow(/each appointment has its own Pre-authorize button/);
    await expect(pay.chargeSavedCard({ bookingId: c.bookingId, confirmed: true })).rejects.toThrow(/each appointment has its own Pre-authorize button/);
  });
});
