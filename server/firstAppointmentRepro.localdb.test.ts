// First-appointment audit (owner, 2026-12-06): reproductions of six reported problems, through the real staff, Day Board,
// payment and team-app procedures. Each test asserts TODAY'S behaviour, so it passes while the problem exists; the fix
// for each problem flips the marked assertions. Real local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1 only),
// invented data, a FAKE Stripe (no network), every text recorded and never sent. Skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { bookingAssignments, bookingPaymentProfiles, bookings, cleanerProfiles, leadflowJobs, paymentAuthorizations, schedulingTeams } from "../drizzle/schema";

// ── Fake Stripe: same idempotency key → same answer; holds wait for capture; captures record what was taken. ──
const fake = vi.hoisted(() => {
  const state = { calls: [] as Array<{ op: string; args: any[] }>, intents: new Map<string, any>(), byKey: new Map<string, any>(), seq: 0 };
  const missing = () => Object.assign(new Error("No such object"), { statusCode: 404 });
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
        intent.status = "succeeded"; intent.amount_received = params.amount_to_capture; return intent;
      },
      retrieve: async (id: string) => { const intent = state.intents.get(id); if (!intent) throw missing(); return intent; },
      cancel: async (id: string) => { const intent = state.intents.get(id); if (!intent) throw missing(); intent.status = "canceled"; return intent; },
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
  beforeEach(() => { process.env.DATABASE_URL = url; fake.state.calls.length = 0; sent.sms.length = 0; });

  it("1. Wrong charge amount: the booking's Charge (and Capture) take the original $200 after staff lowered the first cleaning to $150", async () => {
    // a) Price lowered, then "Charge $…" on the booking.
    const a = await weeklyCardBooking();
    await editPrice(a.b, a.first, 20000, 15000);
    expect((await job(a.firstVisit)).jobTotalCents).toBe(15000); // the appointment's own price is $150
    const pay = await payments();
    await pay.chargeSavedCard({ bookingId: a.b, confirmed: true });
    expect(creates().map(p => p.amount)).toEqual([20000]); // REPRODUCED: Stripe was asked for $200, not $150
    expect(takenFromCard(a.customer)).toBe(20000);

    // b) Hold placed at $200, price then lowered to $150, then "Capture".
    fake.state.calls.length = 0;
    const b = await weeklyCardBooking();
    await pay.placeHold({ bookingId: b.b, confirmed: true });
    expect(creates().map(p => p.amount)).toEqual([20000]);
    await editPrice(b.b, b.first, 20000, 15000);
    await pay.captureHold({ bookingId: b.b, confirmed: true });
    expect(captures()).toEqual([20000]); // REPRODUCED: captured $200 although the appointment now costs $150
    expect(takenFromCard(b.customer)).toBe(20000);

    // For comparison: a LATER appointment's Charge takes that appointment's current price.
    fake.state.calls.length = 0;
    const c = await weeklyCardBooking();
    const held = await pay.visits.preauthorize({ bookingId: c.b, jobId: c.second, expectedAmountCents: 18000, confirmed: true });
    await editPrice(c.b, addDays(c.first, 7), 18000, 15000);
    await pay.visits.charge({ bookingId: c.b, paymentId: held.id, expectedAmountCents: 15000, confirmed: true });
    expect(captures()).toEqual([15000]);
  });

  it("2. Double billing: after the first appointment is moved on the Day Board, the same cleaning can be charged twice and invoiced twice", async () => {
    const s = await weeklyCardBooking();
    const moved = addDays(s.first, 1);
    await (await dayBoard()).update({ jobId: s.firstVisit, jobDate: moved, rescheduleMode: "visit" });
    expect(await job(s.firstVisit)).toMatchObject({ jobDate: moved, bookingStatus: "assigned" });
    expect((await bookingOf(s.b)).requestedLocalDate).toBe(s.first); // the booking's own date did not move with it
    const pay = await payments();
    // The appointment list now offers this same cleaning its own payment buttons ...
    const state = await pay.visits.forBooking({ bookingId: s.b });
    expect(state.visits.find((v: any) => v.jobId === s.firstVisit)).toMatchObject({ firstVisit: false, amountCents: 20000 });

    // ... and BOTH payment systems accept it: the booking's hold (for "the first visit") and the appointment's own hold.
    await pay.placeHold({ bookingId: s.b, confirmed: true });
    const visitHold = await pay.visits.preauthorize({ bookingId: s.b, jobId: s.firstVisit, expectedAmountCents: 20000, confirmed: true });
    expect(visitHold.status).toBe("authorized");
    await pay.captureHold({ bookingId: s.b, confirmed: true });
    await pay.visits.charge({ bookingId: s.b, paymentId: visitHold.id, expectedAmountCents: 20000, confirmed: true });
    expect(captures()).toEqual([20000, 20000]); // REPRODUCED: one $200 cleaning, charged twice
    expect(takenFromCard(s.customer)).toBe(40000);
    const recorded = await db.select().from(paymentAuthorizations).where(eq(paymentAuthorizations.status, "captured"));
    const customerName = (await bookingOf(s.b)).customerName;
    expect(recorded.filter((row: any) => row.customerName === customerName)).toHaveLength(2);

    // Invoicing (a second booking, nothing paid yet): the same cleaning is listed twice, both eligible to bill.
    const t = await weeklyCardBooking();
    await (await dayBoard()).update({ jobId: t.firstVisit, jobDate: addDays(t.first, 1), rescheduleMode: "visit" });
    const { MysqlInvoiceRepository } = await import("./payableInvoiceRepository");
    const listed = await new MysqlInvoiceRepository(async () => pool as any).lookup(t.phone, "", today, addDays(today, 30));
    const lines = listed.services.filter((service: any) => service.date <= addDays(t.first, 1));
    expect(lines.map((line: any) => ({ key: line.occurrenceKey, date: line.date, cents: line.amountCents, eligible: line.eligible }))).toEqual([
      { key: `booking:${t.b}:first:${t.first}`, date: t.first, cents: 20000, eligible: true }, // the booking's "first cleaning", on a day with no appointment
      { key: `job:${t.firstVisit}`, date: addDays(t.first, 1), cents: 20000, eligible: true }, // the same cleaning, on its real day
    ]); // REPRODUCED: two billable lines for one cleaning
  });

  it("3. A cancelled first appointment can still be charged; a cancelled later appointment cannot", async () => {
    const s = await weeklyCardBooking();
    const api = await bookingsApi();
    await api.cancelByStaff({ bookingId: s.b, jobId: s.firstVisit, scope: "visit", reason: "Customer away (fictional)" });
    expect((await job(s.firstVisit)).bookingStatus).toMatch(/skipped|cancelled/);
    const pay = await payments();
    await expect(pay.chargeSavedCard({ bookingId: s.b, confirmed: true })).resolves.toMatchObject({ paymentStatus: "captured" }); // REPRODUCED
    expect(takenFromCard(s.customer)).toBe(20000); // $200 taken for a cleaning that will not happen
    // Place hold is accepted the same way (fresh booking).
    const h = await weeklyCardBooking();
    await api.cancelByStaff({ bookingId: h.b, jobId: h.firstVisit, scope: "visit", reason: null });
    await expect(pay.placeHold({ bookingId: h.b, confirmed: true })).resolves.toMatchObject({ paymentStatus: "authorized" }); // REPRODUCED

    // For comparison: a later appointment, cancelled the same way, is refused.
    await api.cancelByStaff({ bookingId: s.b, jobId: s.second, scope: "visit", reason: null });
    await expect(pay.visits.preauthorize({ bookingId: s.b, jobId: s.second, expectedAmountCents: 18000, confirmed: true })).rejects.toThrow(/cancelled or skipped/);
  });

  it("4. Completing one appointment in the team app marks the whole recurring booking Completed while later appointments remain", async () => {
    const s = await weeklyCardBooking(today);
    const { cleanerPortalSignoffRouter } = await import("./cleanerPortalSignoffRouter");
    const app = cleanerPortalSignoffRouter.createCaller(ctx);
    await app.saveNotHome({ portalJobKey: `leadflow:${s.firstVisit}` });
    await app.completeAfterSignoff({ portalJobKey: `leadflow:${s.firstVisit}` });
    await new Promise(resolve => setTimeout(resolve, 300)); // background work settles (nothing is sent: texts are recorded)
    expect((await bookingOf(s.b)).status).toBe("completed"); // REPRODUCED: the whole booking reads Completed
    expect((await job(s.second)).bookingStatus).toBe("assigned"); // ... while next week's cleaning is still scheduled
    expect((await job(s.third)).bookingStatus).toBe("assigned");

    // Not only the first: a booking that started last week (first cleaning done), completing today's second cleaning.
    const later = await weeklyCardBooking(addDays(today, -7));
    await db.update(leadflowJobs).set({ bookingStatus: "completed" }).where(eq(leadflowJobs.id, later.firstVisit));
    expect((await bookingOf(later.b)).status).toBe("confirmed");
    await app.saveNotHome({ portalJobKey: `leadflow:${later.second}` });
    await app.completeAfterSignoff({ portalJobKey: `leadflow:${later.second}` });
    await new Promise(resolve => setTimeout(resolve, 300));
    expect((await bookingOf(later.b)).status).toBe("completed"); // REPRODUCED
    expect((await job(later.third)).bookingStatus).toBe("assigned");
  });

  it("5. Saving the booking silently puts the first appointment back to the booking's time; a later appointment keeps its own time", async () => {
    const s = await weeklyCardBooking();
    const board = await dayBoard();
    await board.update({ jobId: s.firstVisit, jobTime: "14:00", rescheduleMode: "visit" });
    await board.update({ jobId: s.second, jobTime: "14:00", rescheduleMode: "visit" });
    expect(localTimeOf((await job(s.firstVisit)).serviceDateTime)).toBe("14:00");
    expect((await bookingOf(s.b)).requestedLocalTime).toBe("10:00"); // the booking's own time did not change

    // An unrelated booking save (a new gate code) ...
    await (await bookingsApi()).updateDetails({ bookingId: s.b, companyNotes: "New gate code 4321 (fictional)" });
    expect(localTimeOf((await job(s.firstVisit)).serviceDateTime)).toBe("10:00"); // REPRODUCED: back to 10:00, nobody told
    expect(localTimeOf((await job(s.second)).serviceDateTime)).toBe("14:00"); // the later appointment kept its time

    // Assigning the booking's team does the same.
    await board.update({ jobId: s.firstVisit, jobTime: "15:00", rescheduleMode: "visit" });
    await (await bookingsApi()).assignTeam({ bookingId: s.b, teamId: team });
    expect(localTimeOf((await job(s.firstVisit)).serviceDateTime)).toBe("10:00"); // REPRODUCED
  });

  it("6. After the first appointment is moved on the Day Board, no appointment on the booking can have its price edited", async () => {
    const s = await weeklyCardBooking();
    await (await dayBoard()).update({ jobId: s.firstVisit, jobDate: addDays(s.first, 1), rescheduleMode: "visit" });
    await expect(editPrice(s.b, addDays(s.first, 7), 18000, 17000)).rejects.toThrow(/linked first-cleaning identity needs review/); // REPRODUCED
    await expect(editPrice(s.b, addDays(s.first, 1), 20000, 19000)).rejects.toThrow(); // the moved appointment itself: also refused
    expect((await job(s.second)).jobTotalCents).toBe(18000);

    // For comparison: moving a LATER appointment the same way leaves price edits working.
    const t = await weeklyCardBooking();
    await (await dayBoard()).update({ jobId: t.second, jobDate: addDays(t.first, 8), rescheduleMode: "visit" });
    await expect(editPrice(t.b, addDays(t.first, 14), 18000, 17000)).resolves.toMatchObject({ selectedAmountCents: 17000 });
  });
});
