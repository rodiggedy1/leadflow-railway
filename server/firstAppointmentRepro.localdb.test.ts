// First-appointment audit (owner, 2026-12-06): six reported problems, through the real staff, Day Board, payment and
// team-app procedures. Problems 1–3 (payments) are fixed in Phase 1 and problems 4–6 in Phase 2 (owner, 2026-12-07); their
// tests now assert the fixed behaviour (marked FIXED). Real local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1 only),
// invented data, a FAKE Stripe (no network), every text recorded and never sent. Skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { bookingAssignments, bookingPaymentProfiles, bookings, cleanerProfiles, leadflowJobs, paymentAuthorizations, schedulingTeams } from "../drizzle/schema";

// ── Fake Stripe: same idempotency key → same answer; holds wait for capture; captures record what was taken. ──
const fake = vi.hoisted(() => {
  const state = { calls: [] as Array<{ op: string; args: any[] }>, intents: new Map<string, any>(), byKey: new Map<string, any>(), seq: 0, nextError: null as Error | null };
  const missing = () => Object.assign(new Error("No such object"), { statusCode: 404 });
  // Like real Stripe: a hold that already ended (expired after ~7 days, or cancelled in Stripe) can be neither captured nor cancelled.
  const ended = (intent: any) => { if (intent.status === "canceled") throw Object.assign(new Error(`You cannot cancel this PaymentIntent because it has a status of canceled.`), { statusCode: 400, code: "payment_intent_unexpected_state" }); };
  const injected = () => { const error = state.nextError; state.nextError = null; if (error) throw error; };
  const stripe = {
    paymentIntents: {
      create: async (params: any, options: { idempotencyKey: string }) => {
        state.calls.push({ op: "create", args: [params, options] });
        const prior = state.byKey.get(options.idempotencyKey);
        if (prior) return prior;
        const intent: any = { id: `pi_fake_${++state.seq}`, amount: params.amount, amount_received: 0, customer: params.customer, metadata: params.metadata,
          created: Math.floor(Date.now() / 1000), payment_method_options: { card: { capture_before: 1_900_000_000 } },
          status: params.capture_method === "manual" ? "requires_capture" : "succeeded" };
        if (intent.status === "succeeded") intent.amount_received = params.amount;
        state.intents.set(intent.id, intent); state.byKey.set(options.idempotencyKey, intent);
        return intent;
      },
      capture: async (id: string, params: { amount_to_capture: number }) => {
        state.calls.push({ op: "capture", args: [id, params] });
        const intent = state.intents.get(id); if (!intent) throw missing();
        injected(); ended(intent);
        intent.status = "succeeded"; intent.amount_received = params.amount_to_capture; return intent;
      },
      retrieve: async (id: string) => { const intent = state.intents.get(id); if (!intent) throw missing(); return intent; },
      cancel: async (id: string) => { const intent = state.intents.get(id); if (!intent) throw missing(); injected(); ended(intent); intent.status = "canceled"; return intent; },
      list: async (params: { customer: string }) => ({ data: [...state.intents.values()].filter(i => i.customer === params.customer).reverse(), has_more: false }),
      search: async () => ({ data: [] }),
    },
  };
  return { state, stripe };
});
vi.mock("./stripeClient", () => ({ getStripeClient: () => fake.stripe }));
const sent = vi.hoisted(() => ({ sms: [] as unknown[], cleanerId: 0 }));
vi.mock("./openphone", () => ({ sleep: async () => {}, buildQuoteSmsMessage: () => "", estimatePrice: () => 0, fetchCallRecordings: async () => [],
  sendSms: async (input: unknown) => { sent.sms.push(input); return { success: false }; } }));
vi.mock("./_core/agentAuth", async importOriginal => ({ ...(await importOriginal<object>()),
  getAgentFromRequest: async () => ({ agentId: 7, agentName: "Jane Office (fictional)", agentEmail: "jane@example.invalid", isAdmin: true }) }));
vi.mock("./_core/cleanerAuth", async importOriginal => ({ ...(await importOriginal<object>()),
  getCleanerFromRequest: async () => ({ cleanerId: sent.cleanerId, cleanerName: "Repro Team (fictional)", cleanerPhone: "+13025557801" }) }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, team = 0, seq = 0;
const ctx = { req: { headers: {}, originalUrl: "/test" }, res: {} } as any;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
let today = "";
let iso: (date: string, time: string) => string;
let localTimeOf: (serviceDateTime: string | null) => string | null;
const bookingsApi = async () => (await import("./bookingsRouter")).bookingsRouter.createCaller(ctx);
const dayBoard = async () => (await import("./leadflowJobsRouter")).leadflowJobsRouter.createCaller(ctx);
const payments = async () => (await import("./bookingPaymentAdminRouter")).bookingPaymentAdminRouter.createCaller(ctx);
const job = async (id: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, id)))[0];
const bookingOf = async (id: number) => (await db.select().from(bookings).where(eq(bookings.id, id)))[0];
const creates = () => fake.state.calls.filter(call => call.op === "create").map(call => call.args[0]);
const captures = () => fake.state.calls.filter(call => call.op === "capture").map(call => call.args[1].amount_to_capture);
const takenFromCard = (customer: string) => [...fake.state.intents.values()].filter(i => i.customer === customer && i.status === "succeeded").reduce((sum, i) => sum + i.amount_received, 0);

/** An invented weekly booking with a saved card: first cleaning $200 on `first`, later cleanings $180 at +7 and +14 days. */
async function weeklyCardBooking(first = addDays(today, 3)) {
  const n = ++seq, now = new Date(), phone = `+1302557${String(1000 + n)}`, time = "10:00";
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-FA${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "a".repeat(64), source: "public", status: "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "card_on_file", paymentMethod: "card",
    customerName: `Fictional First ${n}`, customerPhone: phone, customerEmail: `first${n}@example.invalid`, serviceId: "standard", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: `${n} Invented Way`, companyNotes: "Gate code on file", requestedLocalDate: first,
    requestedLocalTime: time, requestedTimeZone: "America/New_York", requestedStartAt: Date.parse(iso(first, time)), recurrence: "weekly",
    pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, priceSnapshot: {}, createdAt: now, updatedAt: now } as any);
  const b = Number((inserted as any).insertId);
  await db.insert(bookingAssignments).values({ bookingId: b, teamId: team, teamName: "Repro Team (fictional)", status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
  await db.insert(bookingPaymentProfiles).values({ bookingId: b, funnelRecordId: 800_000 + n, paymentStatus: "card_on_file", version: 1, stripeCustomerId: `cus_first_${n}`,
    stripePaymentMethodId: `pm_first_${n}`, cardBrand: "visa", cardLast4: "4242", cardExpMonth: 12, cardExpYear: new Date().getFullYear() + 3, createdAt: now, updatedAt: now } as any);
  const { nativeBookingFrequency, NATIVE_BOOKING_OPERATIONAL_ORIGIN } = await import("./bookingLifecycleService");
  const { LEADFLOW_JOB_ORIGIN_RECURRENCE } = await import("./leadflowJobsService");
  const visit = async (date: string, cents: number, extra: Record<string, unknown> = {}) => Number(((await db.insert(leadflowJobs).values({
    origin: date === first ? NATIVE_BOOKING_OPERATIONAL_ORIGIN : LEADFLOW_JOB_ORIGIN_RECURRENCE, bookingId: b, jobDate: date, serviceDateTime: iso(date, time),
    customerName: `Fictional First ${n}`, customerPhone: phone, customerEmail: `first${n}@example.invalid`, jobAddress: `${n} Invented Way`, serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: "[]", frequency: nativeBookingFrequency("weekly"), bookingStatus: "assigned", teamName: "Repro Team (fictional)", teamId: team,
    customerNotes: "Gate code on file", jobTotalCents: cents, hasStripeCard: true, ...extra } as any))[0] as any).insertId);
  const firstVisit = await visit(first, 20000, { nextOccurrenceCreatedAt: now });
  const second = await visit(addDays(first, 7), 18000, { nextOccurrenceCreatedAt: now });
  const third = await visit(addDays(first, 14), 18000);
  return { b, phone, customer: `cus_first_${n}`, first, firstVisit, second, third };
}
/** A payment taken BEFORE Phase 1 with the booking's own buttons (they take no new payments now): a hold or a charge,
 * recorded against the booking's payment profile exactly as the old Place hold / Charge did. */
async function legacyBookingPayment(s: { b: number; customer: string }, status: "authorized" | "captured" | "cancelled" | "failed", cents = 20000) {
  const [profile] = await db.select().from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, s.b));
  const intent = status === "failed" ? null : await fake.stripe.paymentIntents.create({ amount: cents, customer: s.customer, capture_method: status === "captured" ? undefined : "manual",
    metadata: { source: "leadflow_booking", bookingId: String(s.b) } }, { idempotencyKey: `legacy:${s.b}:${status}:${randomUUID()}` });
  if (status === "cancelled") await fake.stripe.paymentIntents.cancel(intent!.id);
  const booking = await bookingOf(s.b);
  await db.insert(paymentAuthorizations).values({ bookingPaymentProfileId: profile.id, customerName: booking.customerName, customerPhone: booking.customerPhone,
    stripeCustomerId: s.customer, stripePaymentMethodId: profile.stripePaymentMethodId, stripePaymentIntentId: intent?.id ?? null, amountCents: cents,
    operation: status === "captured" ? "direct_charge" : "authorization", status } as any);
  const profileStatus = status === "cancelled" ? "card_on_file" : status;
  await db.update(bookingPaymentProfiles).set({ paymentStatus: profileStatus }).where(eq(bookingPaymentProfiles.id, profile.id));
  fake.state.calls.length = 0;
}
const visitsOf = async (bookingId: number) => (await (await payments()).visits.forBooking({ bookingId })).visits;
const editPrice = async (bookingId: number, date: string, from: number, to: number, revision = 0) => (await bookingsApi()).updateManualAmount({
  bookingId, expectedDate: date, expectedAmountCents: from, expectedRevision: revision, amountCents: to, scope: "visit", requestId: randomUUID() });

run("First-appointment problems: reproductions on a local database", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 8 }); db = drizzle(pool); process.env.DATABASE_URL = url;
    // The invoice tables the hold/charge guards and invoice listing read (same definitions as launch27Cards.localdb.test.ts).
    await pool.query("CREATE TABLE IF NOT EXISTS payable_invoices (id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, accountId INT NOT NULL DEFAULT 0, status VARCHAR(32) NOT NULL DEFAULT 'open')");
    await pool.query(`CREATE TABLE IF NOT EXISTS payable_invoice_lines (id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, invoiceId INT UNSIGNED NOT NULL, sourceServiceId VARCHAR(100) NOT NULL,
      occurrenceKey VARCHAR(100) NOT NULL UNIQUE, serviceDate VARCHAR(10) NOT NULL, description VARCHAR(500) NOT NULL, address VARCHAR(500) NOT NULL, amountCents INT UNSIGNED NOT NULL,
      paidCents INT UNSIGNED NOT NULL DEFAULT 0, manualPaidCents INT UNSIGNED NOT NULL DEFAULT 0)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS payable_invoice_manual_payments (occurrenceKey VARCHAR(100) NOT NULL PRIMARY KEY, sourceServiceId VARCHAR(100) NOT NULL, accountId INT NOT NULL,
      serviceDate VARCHAR(10) NOT NULL, amountCents INT UNSIGNED NOT NULL, requestId CHAR(36) NOT NULL, payloadHash CHAR(64) NOT NULL, reviewHash CHAR(64) NOT NULL, recordedByAgentId INT NOT NULL, recordedAtMs BIGINT UNSIGNED NOT NULL)`);
    for (const table of ["bookings", "leadflow_jobs", "booking_assignments", "booking_series", "booking_payment_profiles", "payment_authorizations", "payable_invoice_lines",
      "payable_invoice_manual_payments", "agents", "card_auth_tokens", "scheduling_teams", "cleaner_profiles", "cleaner_jobs", "cleaner_portal_job_progress",
      "cleaner_portal_job_signoffs", "ops_chat_messages", "completed_jobs", "completed_job_batches", "app_settings"]) await pool.query(`DELETE FROM \`${table}\``);
    await pool.query("INSERT INTO agents (id, name, email, passwordHash, isActive, isAdmin) VALUES (7, 'Jane Office (fictional)', 'jane@example.invalid', 'x', 1, 1)");
    team = Number(((await db.insert(schedulingTeams).values({ name: "Repro Team (fictional)", launch27TeamId: 990701 } as any))[0] as any).insertId);
    sent.cleanerId = Number(((await db.insert(cleanerProfiles).values({ name: "Repro Team (fictional)", phone: "+13025557801", language: "en", isActive: 1, payPercent: "50", launch27TeamId: 990701 } as any))[0] as any).insertId);
    const { getEasternBusinessDate } = await import("./leadflowJobsService");
    const { businessLocalDateTimeToUtcMs } = await import("./utils/businessTime");
    const { operationalBookingLocalTime } = await import("./bookingRescheduleService");
    today = getEasternBusinessDate();
    iso = (date, time) => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
    localTimeOf = operationalBookingLocalTime;
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; fake.state.calls.length = 0; fake.state.nextError = null; sent.sms.length = 0; });

  it("Owner, 2026-12-11: a booking hold that already ended in Stripe is released by Cancel hold or Capture; nothing is charged and Pre-authorize works again", async () => {
    const pay = await payments();
    const endHoldInStripe = (customer: string) => { for (const intent of fake.state.intents.values()) if (intent.customer === customer) intent.status = "canceled"; };
    const holdRow = async (bookingId: number) => {
      const [profile] = await db.select().from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, bookingId));
      return { profile, authorization: (await db.select().from(paymentAuthorizations).where(eq(paymentAuthorizations.bookingPaymentProfileId, profile.id)))[0] };
    };
    const firstOf = async (s: { b: number; firstVisit: number }) => (await visitsOf(s.b)).find((v: any) => v.jobId === s.firstVisit);

    // Cancel hold: Stripe refuses ("status of canceled"); LeadFlow records the hold as released instead of showing an error.
    const cancelled = await weeklyCardBooking();
    await legacyBookingPayment(cancelled, "authorized");
    expect((await firstOf(cancelled))?.paidFromBooking).not.toBeNull();
    endHoldInStripe(cancelled.customer);
    await expect(pay.cancelHold({ bookingId: cancelled.b, confirmed: true })).resolves.toMatchObject({ success: true, paymentStatus: "card_on_file" });
    expect(await holdRow(cancelled.b)).toMatchObject({ authorization: { status: "cancelled" }, profile: { paymentStatus: "card_on_file", stripePaymentIntentId: null } });
    expect((await pay.getForBooking({ bookingId: cancelled.b })).authorizations.some((a: any) => a.status === "authorized")).toBe(false);
    expect((await firstOf(cancelled))?.paidFromBooking).toBeNull();
    expect((await pay.visits.preauthorize({ bookingId: cancelled.b, jobId: cancelled.firstVisit, expectedAmountCents: 20000, confirmed: true })).status).toBe("authorized");
    expect(takenFromCard(cancelled.customer)).toBe(0);

    // Capture: nothing can be taken from an ended hold. It says so, records the hold as released, and charges nothing.
    const captured = await weeklyCardBooking();
    await legacyBookingPayment(captured, "authorized");
    endHoldInStripe(captured.customer);
    await expect(pay.captureHold({ bookingId: captured.b, confirmed: true })).rejects.toThrow(/already ended in Stripe.*nothing was charged/);
    expect(await holdRow(captured.b)).toMatchObject({ authorization: { status: "cancelled" }, profile: { paymentStatus: "card_on_file", stripePaymentIntentId: null } });
    expect((await firstOf(captured))?.paidFromBooking).toBeNull();
    expect(takenFromCard(captured.customer)).toBe(0);
    expect((await pay.visits.preauthorize({ bookingId: captured.b, jobId: captured.firstVisit, expectedAmountCents: 20000, confirmed: true })).status).toBe("authorized");

    // Unchanged: any other Stripe refusal of a hold that is still active keeps the hold active and shows the error.
    const live = await weeklyCardBooking();
    await legacyBookingPayment(live, "authorized");
    fake.state.nextError = Object.assign(new Error("Stripe is temporarily unavailable"), { statusCode: 500 });
    await expect(pay.cancelHold({ bookingId: live.b, confirmed: true })).rejects.toThrow(/Stripe cancellation failed: Stripe is temporarily unavailable/);
    expect((await holdRow(live.b)).authorization.status).toBe("authorized");
    fake.state.nextError = Object.assign(new Error("Stripe is temporarily unavailable"), { statusCode: 500 });
    await expect(pay.captureHold({ bookingId: live.b, confirmed: true })).rejects.toThrow(/Stripe capture failed: Stripe is temporarily unavailable/);
    expect((await holdRow(live.b)).authorization.status).toBe("authorized");
    expect((await firstOf(live))?.paidFromBooking).not.toBeNull();
    await pay.cancelHold({ bookingId: live.b, confirmed: true });
    expect((await holdRow(live.b)).authorization.status).toBe("cancelled");
  });

  it("1. FIXED: the charge follows the selected appointment's current price; an earlier booking hold captures no more than it", async () => {
    // a) Price lowered to $150, then the first appointment's own Pre-authorize → Charge (the booking's Charge takes no new payment).
    const a = await weeklyCardBooking();
    await editPrice(a.b, a.first, 20000, 15000);
    expect((await job(a.firstVisit)).jobTotalCents).toBe(15000);
    const pay = await payments();
    await expect(pay.chargeSavedCard({ bookingId: a.b, confirmed: true })).rejects.toThrow(/each appointment has its own Pre-authorize button/);
    expect(creates()).toEqual([]);
    const held = await pay.visits.preauthorize({ bookingId: a.b, jobId: a.firstVisit, expectedAmountCents: 15000, confirmed: true });
    await pay.visits.charge({ bookingId: a.b, paymentId: held.id, expectedAmountCents: 15000, confirmed: true });
    expect(creates().map(p => p.amount)).toEqual([15000]); // FIXED
    expect(takenFromCard(a.customer)).toBe(15000);

    // b) A hold placed at $200 from the booking before Phase 1, price then lowered to $150, then "Capture".
    const b = await weeklyCardBooking();
    await legacyBookingPayment(b, "authorized", 20000);
    await editPrice(b.b, b.first, 20000, 15000);
    expect(await pay.getForBooking({ bookingId: b.b })).toMatchObject({ holdCaptureAmountCents: 15000, holdCaptureRefused: null });
    await pay.captureHold({ bookingId: b.b, confirmed: true, expectedAmountCents: 15000 });
    expect(captures()).toEqual([15000]); // FIXED
    expect(takenFromCard(b.customer)).toBe(15000);
    const [recorded] = await db.select().from(paymentAuthorizations).where(eq(paymentAuthorizations.stripeCustomerId, b.customer));
    expect(recorded).toMatchObject({ status: "captured", amountCents: 15000 });
  });

  it("2. FIXED: a cleaning paid or held from the booking's old buttons cannot be paid again from its appointment, even after a Day Board move", async () => {
    const s = await weeklyCardBooking();
    await legacyBookingPayment(s, "authorized", 20000);
    const moved = addDays(s.first, 1);
    await (await dayBoard()).update({ jobId: s.firstVisit, jobDate: moved, rescheduleMode: "visit" });
    const pay = await payments();
    expect((await visitsOf(s.b)).find((v: any) => v.jobId === s.firstVisit)).toMatchObject({ paidFromBooking: expect.stringContaining("hold from the booking's payment section") });
    await expect(pay.visits.preauthorize({ bookingId: s.b, jobId: s.firstVisit, expectedAmountCents: 20000, confirmed: true })).rejects.toThrow(/hold from the booking's payment section/); // FIXED
    await pay.captureHold({ bookingId: s.b, confirmed: true });
    await expect(pay.visits.preauthorize({ bookingId: s.b, jobId: s.firstVisit, expectedAmountCents: 20000, confirmed: true })).rejects.toThrow(/already paid from the booking's payment section/); // FIXED
    expect(captures()).toEqual([20000]);
    expect(takenFromCard(s.customer)).toBe(20000); // one $200 cleaning, charged once
    // The booking's other appointments are not affected by that earlier payment.
    const later = await pay.visits.preauthorize({ bookingId: s.b, jobId: s.second, expectedAmountCents: 18000, confirmed: true });
    expect(later.status).toBe("authorized");

    // Invoicing after a move, nothing paid: REMAINS listed twice in Phase 1 (reported obstacle: existing invoices re-read the
    // booking line, so it is not removed). Once the appointment is paid from its own buttons, neither line can be billed.
    const t = await weeklyCardBooking();
    await (await dayBoard()).update({ jobId: t.firstVisit, jobDate: addDays(t.first, 1), rescheduleMode: "visit" });
    const { MysqlInvoiceRepository } = await import("./payableInvoiceRepository");
    const lines = async () => (await new MysqlInvoiceRepository(async () => pool as any).lookup(t.phone, "", today, addDays(today, 30))).services
      .filter((service: any) => service.date <= addDays(t.first, 1)).map((line: any) => ({ key: line.occurrenceKey, eligible: line.eligible, paid: line.paidCents }));
    expect(await lines()).toEqual([{ key: `booking:${t.b}:first:${t.first}`, eligible: true, paid: 0 }, { key: `job:${t.firstVisit}`, eligible: true, paid: 0 }]); // REMAINS
    const own = await pay.visits.preauthorize({ bookingId: t.b, jobId: t.firstVisit, expectedAmountCents: 20000, confirmed: true });
    expect(await lines()).toEqual([{ key: `booking:${t.b}:first:${t.first}`, eligible: false, paid: 0 }, { key: `job:${t.firstVisit}`, eligible: false, paid: 0 }]);
    await pay.visits.charge({ bookingId: t.b, paymentId: own.id, expectedAmountCents: 20000, confirmed: true });
    expect(await lines()).toEqual([{ key: `booking:${t.b}:first:${t.first}`, eligible: false, paid: 20000 }, { key: `job:${t.firstVisit}`, eligible: false, paid: 20000 }]);
  });

  it("3. FIXED: a cancelled appointment takes no new hold or charge, the first one included; an earlier booking hold on it can only be cancelled", async () => {
    const s = await weeklyCardBooking();
    const api = await bookingsApi();
    await api.cancelByStaff({ bookingId: s.b, jobId: s.firstVisit, scope: "visit", reason: "Customer away (fictional)" });
    expect((await job(s.firstVisit)).bookingStatus).toMatch(/skipped|cancelled/);
    const pay = await payments();
    await expect(pay.chargeSavedCard({ bookingId: s.b, confirmed: true })).rejects.toThrow(/each appointment has its own Pre-authorize button/); // FIXED
    await expect(pay.placeHold({ bookingId: s.b, confirmed: true })).rejects.toThrow(/each appointment has its own Pre-authorize button/); // FIXED
    await expect(pay.visits.preauthorize({ bookingId: s.b, jobId: s.firstVisit, expectedAmountCents: 20000, confirmed: true })).rejects.toThrow(/cancelled or skipped/); // FIXED
    await api.cancelByStaff({ bookingId: s.b, jobId: s.second, scope: "visit", reason: null });
    await expect(pay.visits.preauthorize({ bookingId: s.b, jobId: s.second, expectedAmountCents: 18000, confirmed: true })).rejects.toThrow(/cancelled or skipped/);
    expect(creates()).toEqual([]);

    // An earlier booking hold on a cleaning that was then cancelled: Capture is refused, Cancel hold works; nothing taken.
    const h = await weeklyCardBooking();
    await legacyBookingPayment(h, "authorized", 20000);
    await api.cancelByStaff({ bookingId: h.b, jobId: h.firstVisit, scope: "visit", reason: null });
    expect(await pay.getForBooking({ bookingId: h.b })).toMatchObject({ holdCaptureAmountCents: null, holdCaptureRefused: expect.stringContaining("cancelled or skipped") });
    await expect(pay.captureHold({ bookingId: h.b, confirmed: true })).rejects.toThrow(/Cancel the hold instead/);
    expect(captures()).toEqual([]);
    await pay.cancelHold({ bookingId: h.b, confirmed: true });
    expect(takenFromCard(h.customer)).toBe(0);
  });

  it("Phase 1: every appointment — first, middle, last — pre-authorizes at its displayed amount, charges at its current price and releases the same way", async () => {
    const s = await weeklyCardBooking();
    const pay = await payments();
    const visits = await visitsOf(s.b);
    for (const [jobId, cents] of [[s.firstVisit, 20000], [s.second, 18000], [s.third, 18000]] as const) {
      expect(visits.find((v: any) => v.jobId === jobId)).toMatchObject({ amountCents: cents, inactive: false, paidFromBooking: null, payment: null });
    }
    // Pre-authorize each for the amount shown.
    const holds = new Map<number, number>();
    for (const [jobId, cents] of [[s.firstVisit, 20000], [s.second, 18000], [s.third, 18000]] as const) {
      const held = await pay.visits.preauthorize({ bookingId: s.b, jobId, expectedAmountCents: cents, confirmed: true });
      expect(held.status).toBe("authorized"); holds.set(jobId, held.id);
      // A second hold on the same appointment is refused (no duplicates).
      await expect(pay.visits.preauthorize({ bookingId: s.b, jobId, expectedAmountCents: cents, confirmed: true })).rejects.toThrow();
    }
    expect(creates().map(p => p.amount)).toEqual([20000, 18000, 18000]);
    // A stale displayed amount is refused before Stripe.
    const t = await weeklyCardBooking();
    await editPrice(t.b, t.first, 20000, 19000);
    await expect(pay.visits.preauthorize({ bookingId: t.b, jobId: t.firstVisit, expectedAmountCents: 20000, confirmed: true })).rejects.toThrow();
    // Charge first and last at their current (lowered) prices; release the middle one.
    await editPrice(s.b, s.first, 20000, 17000);
    await editPrice(s.b, addDays(s.first, 14), 18000, 16000, 1);
    await pay.visits.charge({ bookingId: s.b, paymentId: holds.get(s.firstVisit)!, expectedAmountCents: 17000, confirmed: true });
    await pay.visits.charge({ bookingId: s.b, paymentId: holds.get(s.third)!, expectedAmountCents: 16000, confirmed: true });
    await pay.visits.release({ bookingId: s.b, paymentId: holds.get(s.second)!, confirmed: true });
    expect(captures()).toEqual([17000, 16000]);
    expect(takenFromCard(s.customer)).toBe(33000);
    // A charged appointment cannot be charged or held again.
    await expect(pay.visits.charge({ bookingId: s.b, paymentId: holds.get(s.firstVisit)!, expectedAmountCents: 17000, confirmed: true })).rejects.toThrow();
    await expect(pay.visits.preauthorize({ bookingId: s.b, jobId: s.firstVisit, expectedAmountCents: 17000, confirmed: true })).rejects.toThrow();
    // A released appointment can be pre-authorized again.
    expect((await pay.visits.preauthorize({ bookingId: s.b, jobId: s.second, expectedAmountCents: 18000, confirmed: true })).status).toBe("authorized");
  });

  it("Phase 1: the earlier-payment check blocks only real earlier payments — never unpaid, released or failed ones, and never other appointments", async () => {
    const pay = await payments();
    const tryFirst = async (s: { b: number; firstVisit: number }) => pay.visits.preauthorize({ bookingId: s.b, jobId: s.firstVisit, expectedAmountCents: 20000, confirmed: true });
    // Not blocked: no earlier payment; an earlier hold that was released; an earlier attempt that failed.
    const none = await weeklyCardBooking();
    expect((await tryFirst(none)).status).toBe("authorized");
    const released = await weeklyCardBooking();
    await legacyBookingPayment(released, "authorized");
    await pay.cancelHold({ bookingId: released.b, confirmed: true });
    expect((await visitsOf(released.b)).find((v: any) => v.jobId === released.firstVisit)?.paidFromBooking).toBeNull();
    expect((await tryFirst(released)).status).toBe("authorized");
    const releasedEarlier = await weeklyCardBooking();
    await legacyBookingPayment(releasedEarlier, "cancelled");
    expect((await tryFirst(releasedEarlier)).status).toBe("authorized");
    const failed = await weeklyCardBooking();
    await legacyBookingPayment(failed, "failed");
    await db.update(bookingPaymentProfiles).set({ paymentStatus: "card_on_file" }).where(eq(bookingPaymentProfiles.bookingId, failed.b));
    expect((await tryFirst(failed)).status).toBe("authorized");
    // Blocked, the first appointment only: an earlier charge, an invoice line or a staff "marked paid" on the booking's first cleaning.
    const charged = await weeklyCardBooking();
    await legacyBookingPayment(charged, "captured");
    await expect(tryFirst(charged)).rejects.toThrow(/already paid from the booking's payment section/);
    expect((await pay.visits.preauthorize({ bookingId: charged.b, jobId: charged.second, expectedAmountCents: 18000, confirmed: true })).status).toBe("authorized");
    const invoiced = await weeklyCardBooking();
    await pool.query("INSERT INTO payable_invoice_lines (invoiceId, sourceServiceId, occurrenceKey, serviceDate, description, address, amountCents) VALUES (1, ?, ?, ?, 'x', 'x', 20000)",
      [`booking:${invoiced.b}:first:${invoiced.first}`, `booking:${invoiced.b}:first:${invoiced.first}`, invoiced.first]);
    await expect(tryFirst(invoiced)).rejects.toThrow(/belongs to an invoice/);
    const marked = await weeklyCardBooking();
    await pool.query("INSERT INTO payable_invoice_manual_payments (occurrenceKey, sourceServiceId, accountId, serviceDate, amountCents, requestId, payloadHash, reviewHash, recordedByAgentId, recordedAtMs) VALUES (?, ?, 0, ?, 20000, ?, ?, ?, 7, 1)",
      [`booking:${marked.b}:first:${marked.first}`, `booking:${marked.b}:first:${marked.first}`, marked.first, randomUUID(), "a".repeat(64), "b".repeat(64)]);
    await expect(tryFirst(marked)).rejects.toThrow(/marked paid by staff/);
    // The booking's panel takes no new holds or charges in any of these cases.
    for (const s of [none, charged]) {
      await expect(pay.placeHold({ bookingId: s.b, confirmed: true })).rejects.toThrow(/each appointment has its own Pre-authorize button/);
      await expect(pay.chargeSavedCard({ bookingId: s.b, confirmed: true })).rejects.toThrow(/each appointment has its own Pre-authorize button/);
    }
  });

  it("Phase 1: an earlier booking hold captures at no more than its own amount, and never when the appointment already has its own payment", async () => {
    const pay = await payments();
    const raised = await weeklyCardBooking();
    await legacyBookingPayment(raised, "authorized", 20000);
    await editPrice(raised.b, raised.first, 20000, 22000);
    await pay.captureHold({ bookingId: raised.b, confirmed: true });
    expect(captures()).toEqual([20000]); // never more than was held

    // Before Phase 1, a moved first appointment could get its own hold beside a booking hold (problem 2). Capture refuses then.
    const both = await weeklyCardBooking();
    await (await dayBoard()).update({ jobId: both.firstVisit, jobDate: addDays(both.first, 1), rescheduleMode: "visit" });
    const own = await pay.visits.preauthorize({ bookingId: both.b, jobId: both.firstVisit, expectedAmountCents: 20000, confirmed: true });
    await legacyBookingPayment(both, "authorized", 20000);
    await expect(pay.captureHold({ bookingId: both.b, confirmed: true })).rejects.toThrow(/already has its own payment/);
    await expect(pay.visits.charge({ bookingId: both.b, paymentId: own.id, expectedAmountCents: 20000, confirmed: true })).rejects.toThrow(/hold from the booking's payment section/);
    await pay.cancelHold({ bookingId: both.b, confirmed: true });
    await pay.visits.charge({ bookingId: both.b, paymentId: own.id, expectedAmountCents: 20000, confirmed: true });
    expect(takenFromCard(both.customer)).toBe(20000);
  });

  it("Phase 1: two staff pressing at once produce one payment", async () => {
    const pay = await payments();
    const s = await weeklyCardBooking();
    const presses = await Promise.allSettled([1, 2, 3].map(() => pay.visits.preauthorize({ bookingId: s.b, jobId: s.firstVisit, expectedAmountCents: 20000, confirmed: true })));
    const held = presses.filter(p => p.status === "fulfilled" && (p.value as any).status === "authorized") as PromiseFulfilledResult<any>[];
    expect(held).toHaveLength(1);
    const charges = await Promise.allSettled([1, 2].map(() => pay.visits.charge({ bookingId: s.b, paymentId: held[0].value.id, expectedAmountCents: 20000, confirmed: true })));
    expect(charges.filter(c => c.status === "fulfilled" && (c.value as any).status === "captured")).toHaveLength(1);
    expect(takenFromCard(s.customer)).toBe(20000);
    // An earlier booking hold captured twice at once is captured once.
    const h = await weeklyCardBooking();
    await legacyBookingPayment(h, "authorized", 20000);
    await Promise.allSettled([1, 2].map(() => pay.captureHold({ bookingId: h.b, confirmed: true })));
    expect(takenFromCard(h.customer)).toBe(20000);
  });

  it("Phase 1: Book again's optional hold is the new appointment's own Pre-authorize, for the amount shown", async () => {
    // The popup's steps after booking: read the new booking's appointments, pick the one on the booked date, pre-authorize it.
    const s = await weeklyCardBooking(addDays(today, 5));
    const pay = await payments();
    const state = await pay.visits.forBooking({ bookingId: s.b });
    const visit = state.visits.find((item: any) => item.date === s.first && !item.inactive)!;
    expect(visit.jobId).toBe(s.firstVisit);
    const result = await pay.visits.preauthorize({ bookingId: s.b, jobId: visit.jobId, expectedAmountCents: 20000, confirmed: true });
    expect(result.status).toBe("authorized");
    expect(creates().map(p => [p.amount, p.capture_method])).toEqual([[20000, "manual"]]);
    const dialog = (await import("node:fs")).readFileSync(new URL("../client/src/components/BookAgainDialog.tsx", import.meta.url), "utf8");
    expect(dialog).toContain("bookingPaymentAdmin.visits.preauthorize.useMutation");
    expect(dialog).toContain("item.date === done.date && !item.inactive");
    expect(dialog).not.toContain("placeHold");
  });

  it("List (owner, 2026-12-07): every appointment shows only its own hold or charge", async () => {
    const s = await weeklyCardBooking();
    const pay = await payments(), api = await bookingsApi();
    const row = async (jobId: number) => { const j = await job(jobId); return (await api.dayAppointments({ date: j.jobDate })).appointments.find((a: any) => a.jobId === jobId) as any; };
    for (const id of [s.firstVisit, s.second, s.third]) expect((await row(id)).payment).toBeNull();
    for (const [id, cents] of [[s.firstVisit, 20000], [s.second, 18000]] as const) {
      const held = await pay.visits.preauthorize({ bookingId: s.b, jobId: id, expectedAmountCents: cents, confirmed: true });
      expect((await row(id)).payment).toEqual({ status: "authorized", amountCents: cents });
      await pay.visits.charge({ bookingId: s.b, paymentId: held.id, expectedAmountCents: cents, confirmed: true });
      expect((await row(id)).payment).toEqual({ status: "captured", amountCents: cents });
    }
    expect((await row(s.third)).payment).toBeNull();
  });

  it("4. FIXED: completing one appointment in the team app completes that appointment only; a one-time booking still reads Completed", async () => {
    const s = await weeklyCardBooking(today);
    const { cleanerPortalSignoffRouter } = await import("./cleanerPortalSignoffRouter");
    const app = cleanerPortalSignoffRouter.createCaller(ctx);
    await app.saveNotHome({ portalJobKey: `leadflow:${s.firstVisit}` });
    await app.completeAfterSignoff({ portalJobKey: `leadflow:${s.firstVisit}` });
    await new Promise(resolve => setTimeout(resolve, 300)); // background work settles (nothing is sent: texts are recorded)
    expect((await bookingOf(s.b)).status).toBe("confirmed"); // FIXED: the recurring booking goes on
    expect((await job(s.second)).bookingStatus).toBe("assigned");
    expect((await job(s.third)).bookingStatus).toBe("assigned");

    // Not only the first: a booking that started last week (first cleaning done), completing today's second cleaning.
    const later = await weeklyCardBooking(addDays(today, -7));
    await db.update(leadflowJobs).set({ bookingStatus: "completed" }).where(eq(leadflowJobs.id, later.firstVisit));
    await app.saveNotHome({ portalJobKey: `leadflow:${later.second}` });
    await app.completeAfterSignoff({ portalJobKey: `leadflow:${later.second}` });
    await new Promise(resolve => setTimeout(resolve, 300));
    expect((await bookingOf(later.b)).status).toBe("confirmed"); // FIXED
    expect((await job(later.third)).bookingStatus).toBe("assigned");

    // A one-time booking: its only cleaning done, the booking reads Completed as before.
    const once = await weeklyCardBooking(today);
    await db.update(bookings).set({ recurrence: "one-time", futureVisitTotalCents: null }).where(eq(bookings.id, once.b));
    await app.saveNotHome({ portalJobKey: `leadflow:${once.firstVisit}` });
    await app.completeAfterSignoff({ portalJobKey: `leadflow:${once.firstVisit}` });
    await new Promise(resolve => setTimeout(resolve, 300));
    expect((await bookingOf(once.b)).status).toBe("completed");
  });

  it("5. FIXED: saving the booking or assigning its team keeps every appointment's own time", async () => {
    const s = await weeklyCardBooking();
    const board = await dayBoard();
    await board.update({ jobId: s.firstVisit, jobTime: "14:00", rescheduleMode: "visit" });
    await board.update({ jobId: s.second, jobTime: "14:00", rescheduleMode: "visit" });
    expect(localTimeOf((await job(s.firstVisit)).serviceDateTime)).toBe("14:00");
    expect((await bookingOf(s.b)).requestedLocalTime).toBe("10:00"); // the booking's own time did not change

    // An unrelated booking save (a new gate code) ...
    await (await bookingsApi()).updateDetails({ bookingId: s.b, companyNotes: "New gate code 4321 (fictional)" });
    expect(localTimeOf((await job(s.firstVisit)).serviceDateTime)).toBe("14:00"); // FIXED: stays at 14:00
    expect(localTimeOf((await job(s.second)).serviceDateTime)).toBe("14:00");

    // Assigning the booking's team does the same.
    await board.update({ jobId: s.firstVisit, jobTime: "15:00", rescheduleMode: "visit" });
    await (await bookingsApi()).assignTeam({ bookingId: s.b, teamId: team });
    expect(localTimeOf((await job(s.firstVisit)).serviceDateTime)).toBe("15:00"); // FIXED
  });

  it("6. FIXED: after the first appointment is moved on the Day Board, every appointment's price stays editable", async () => {
    const s = await weeklyCardBooking();
    await (await dayBoard()).update({ jobId: s.firstVisit, jobDate: addDays(s.first, 1), rescheduleMode: "visit" });
    await editPrice(s.b, addDays(s.first, 7), 18000, 17000); // FIXED
    expect((await job(s.second)).jobTotalCents).toBe(17000);
    await editPrice(s.b, addDays(s.first, 1), 20000, 19000, 1); // the moved appointment itself
    expect((await job(s.firstVisit)).jobTotalCents).toBe(19000);
    expect((await job(s.third)).jobTotalCents).toBe(18000);

    // Moving a LATER appointment the same way leaves price edits working, as before.
    const t = await weeklyCardBooking();
    await (await dayBoard()).update({ jobId: t.second, jobDate: addDays(t.first, 8), rescheduleMode: "visit" });
    await expect(editPrice(t.b, addDays(t.first, 14), 18000, 17000)).resolves.toMatchObject({ selectedAmountCents: 17000 });
  });
});
