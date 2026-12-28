// Declined pre-authorization follow-up (owner-approved 2026-12-16), through the real procedures on a REAL local throwaway
// TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1). Invented data, a FAKE Stripe (no network), nothing sent. Skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { bookingPaymentProfiles, cardAuthTokens, leadflowJobs, opsChatMessages, paymentAuthorizations, stripeCustomers } from "../drizzle/schema";
import { getEasternBusinessDate } from "./leadflowJobsService";

vi.hoisted(() => { process.env.STRIPE_SECRET_KEY = "sk_test_fake_not_real"; });
const fake = vi.hoisted(() => {
  const state = { calls: [] as Array<{ op: string; args: unknown[] }>, intents: new Map<string, any>(), byKey: new Map<string, any>(), decline: false, seq: 0,
    methods: new Map<string, any>(), setupIntents: [] as any[] };
  const declined = () => Object.assign(new Error("Your card was declined."), { statusCode: 402, type: "StripeCardError", code: "card_declined" });
  const missing = () => Object.assign(new Error("No such object"), { statusCode: 404 });
  const stripe = {
    paymentIntents: {
      create: async (params: any, options?: { idempotencyKey: string }) => {
        state.calls.push({ op: "paymentIntents.create", args: [params, options] });
        if (options?.idempotencyKey && state.byKey.has(options.idempotencyKey)) return state.byKey.get(options.idempotencyKey);
        if (state.decline) throw declined();
        const intent = { id: `pi_fake_${++state.seq}`, status: "requires_capture", amount: params.amount, metadata: params.metadata, payment_method: params.payment_method,
          payment_method_options: { card: { capture_before: 1_900_000_000 } } };
        state.intents.set(intent.id, intent); if (options?.idempotencyKey) state.byKey.set(options.idempotencyKey, intent);
        return intent;
      },
      retrieve: async (id: string) => { const intent = state.intents.get(id); if (!intent) throw missing(); return intent; },
      capture: async () => { throw new Error("not used"); },
      cancel: async () => { throw new Error("not used"); },
      search: async () => ({ data: [] }),
    },
    // Only what the real card-save code reads back (the customer already entered the card on Stripe's page).
    paymentMethods: {
      retrieve: async (id: string) => { const method = state.methods.get(id); if (!method) throw missing(); return method; },
      attach: async (id: string) => ({ id }),
    },
    setupIntents: { list: async () => ({ data: state.setupIntents }) },
  };
  return { state, stripe };
});
vi.mock("./stripeClient", () => ({ getStripeClient: () => fake.stripe }));
vi.mock("stripe", () => ({ default: class FakeStripe { constructor() { return fake.stripe as never; } } }));
const network = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock("./openphone", async importOriginal => ({ ...(await importOriginal<object>()), sendSms: async (...args: unknown[]) => { network.calls.push(args); return { success: false }; } }));
vi.mock("./_core/agentAuth", async importOriginal => ({ ...(await importOriginal<object>()),
  getAgentFromRequest: async () => ({ agentId: 7, agentName: "Jane Office (fictional)", agentEmail: "jane@example.invalid", isAdmin: true }) }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, seq = 0, phoneSeq = 700;
const ctx = { req: { headers: {}, originalUrl: "/test" }, res: {} } as any;
const newPhone = () => `+1302556${String(++phoneSeq).padStart(4, "0")}`;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const payments = async () => (await import("./bookingPaymentAdminRouter")).bookingPaymentAdminRouter.createCaller(ctx);
const stripeApi = async () => (await import("./stripeRouter")).stripeRouter.createCaller(ctx);
const recoveryApi = async () => (await import("./paymentRecoveryRouter")).paymentRecoveryRouter.createCaller(ctx);
const cards = async () => db.select().from(opsChatMessages).where(eq(opsChatMessages.quickAction, "payment_recovery"));
const metaOf = (row: any) => JSON.parse(row.metadata);
const taskById = async (id: number) => { const [row] = await db.select().from(opsChatMessages).where(eq(opsChatMessages.id, id)); return row ? JSON.parse(row.metadata).task : null; };
const firstVisit = async (bookingId: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId))).sort((a: any, b: any) => a.jobDate.localeCompare(b.jobDate) || a.id - b.id)[0];

/** An ordinary LeadFlow booking with a saved card (Visa ••4242), made through the real booking code. Invented data. */
async function bookingWithCard(withConversation = true) {
  const { createCanonicalBookingInput, createCanonicalPricingInput } = await import("../shared/canonicalBooking");
  const { calculatePublicBookingPrice, PUBLIC_BOOKING_PRICING_VERSION } = await import("../shared/publicBookingPricing");
  const { createBookingArrivalPreference } = await import("../shared/bookingArrival");
  const { buildPreparedCanonicalBooking } = await import("./bookingsService");
  const { persistCanonicalBooking } = await import("./canonicalBookingPersistence");
  const n = ++seq, phone = newPhone();
  const draft: any = { serviceId: "standard", pricingMode: "home", bedrooms: 2, bathrooms: 1, homeType: "House", maidCount: 1, hourCount: 1, condition: 6, frequency: "biweekly",
    extras: {}, customerName: `Dana Decline${n}`, customerPhone: phone, customerEmail: `dana${n}@example.invalid`, address: `${n} Decline Ln, Testville, DE`,
    requestedLocalDate: addDays(getEasternBusinessDate(), 4), requestedLocalTime: "10:30", specialRequestNotes: [], arrivalPreference: createBookingArrivalPreference("exact", undefined, "10:30") };
  const pricing = createCanonicalPricingInput(draft);
  const key = `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`;
  const { idempotencyKey: _k, ...canonical } = createCanonicalBookingInput(draft, { idempotencyKey: key, surface: "popup", acceptedPricingVersion: PUBLIC_BOOKING_PRICING_VERSION,
    acceptedTotalCents: calculatePublicBookingPrice(pricing).firstCleaningTotalCents });
  const built = buildPreparedCanonicalBooking({ ...canonical, idempotencyKey: key, pricing: { ...pricing, extras: [...pricing.extras], arrivalPreference: draft.arrivalPreference } } as never,
    { nowMs: Date.now(), timeZone: "America/New_York" });
  if (built.type !== "ready") throw new Error("not ready");
  const { bookingId } = await persistCanonicalBooking(db, built.prepared, { paymentMethod: "card", funnelSource: "internal", bookingSource: "popup", funnelStage: "booked",
    initialBookingStatus: "needs_attention", bookedByAgentId: 7, bookedByAgentName: "Jane Office (fictional)" } as never);
  await db.update(bookingPaymentProfiles).set({ paymentStatus: "card_on_file", stripeCustomerId: `cus_dec${n}`, stripePaymentMethodId: `pm_old${n}`, cardBrand: "visa", cardLast4: "4242" })
    .where(eq(bookingPaymentProfiles.bookingId, bookingId));
  // On the schedule, as booking does (the real placement step).
  const { placeNativeBookingOnSchedule } = await import("./bookingLifecycleService");
  await db.transaction((tx: any) => placeNativeBookingOnSchedule(tx, bookingId));
  if (withConversation) await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, ?, '[]')", [phone, `Dana (fictional)`]);
  const visit = await firstVisit(bookingId);
  return { b: bookingId, phone, n, visit, name: `Dana Decline${n}` };
}
const preauth = async (c: { b: number; visit: any }) => {
  const visit = await firstVisit(c.b);
  return (await payments()).visits.preauthorize({ bookingId: c.b, jobId: c.visit.id, expectedAmountCents: visit.jobTotalCents, confirmed: true });
};
const saveNewBookingCard = (c: { b: number; n: number }, last4 = "1111") => db.update(bookingPaymentProfiles)
  .set({ paymentStatus: "card_on_file", stripePaymentMethodId: `pm_new${c.n}_${last4}`, cardBrand: "mastercard", cardLast4: last4 }).where(eq(bookingPaymentProfiles.bookingId, c.b));
const cardFor = async (jobId: number) => (await cards()).find((row: any) => metaOf(row).target.jobId === jobId);
// Since 2026-12-27 a card makes no task of its own (one card per event). Cards made before still have one; this makes such
// a card (the old code's task, linked the same way) so the tests can check the card still closes it.
const legacyTask = async (card: any) => {
  const meta = metaOf(card);
  const { createRecoveryTask } = await import("./paymentRecovery");
  const taskId = await createRecoveryTask(db, card.id, `payrec-task:legacy:${card.id}`, meta.customerName ?? "", meta.customerPhone ?? meta.target?.customerPhone ?? null, card.body, Date.now());
  expect(taskId).toBeGreaterThan(0);
  await pool.query("UPDATE ops_chat_messages SET metadata = ? WHERE id = ?", [JSON.stringify({ ...meta, taskId }), card.id]);
  return (await cards()).find((row: any) => row.id === card.id);
};

run("Payment declined card: real local TiDB", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool); process.env.DATABASE_URL = url;
    await pool.query("CREATE TABLE IF NOT EXISTS payable_invoices (id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, accountId INT NOT NULL DEFAULT 0, status VARCHAR(32) NOT NULL DEFAULT 'open')");
    await pool.query(`CREATE TABLE IF NOT EXISTS payable_invoice_lines (id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, invoiceId INT UNSIGNED NOT NULL, sourceServiceId VARCHAR(100) NOT NULL,
      occurrenceKey VARCHAR(100) NOT NULL UNIQUE, serviceDate VARCHAR(10) NOT NULL, description VARCHAR(500) NOT NULL, address VARCHAR(500) NOT NULL, amountCents INT UNSIGNED NOT NULL,
      paidCents INT UNSIGNED NOT NULL DEFAULT 0, manualPaidCents INT UNSIGNED NOT NULL DEFAULT 0)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS payable_invoice_manual_payments (occurrenceKey VARCHAR(100) NOT NULL PRIMARY KEY, sourceServiceId VARCHAR(100) NOT NULL, accountId INT NOT NULL,
      serviceDate VARCHAR(10) NOT NULL, amountCents INT UNSIGNED NOT NULL, requestId CHAR(36) NOT NULL, payloadHash CHAR(64) NOT NULL, reviewHash CHAR(64) NOT NULL, recordedByAgentId INT NOT NULL, recordedAtMs BIGINT UNSIGNED NOT NULL)`);
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "booking_funnel_records", "booking_payment_profiles", "booking_notification_deliveries",
      "ops_chat_messages", "app_settings", "payment_authorizations", "booking_cash_app_payments", "stripe_customers", "agents", "cleaner_jobs", "conversation_sessions",
      "payable_invoice_lines", "payable_invoice_manual_payments", "payable_invoices"]) await pool.query(`DELETE FROM \`${table}\``);
    await pool.query("INSERT INTO agents (id, name, email, passwordHash, isActive, isAdmin) VALUES (7, 'Jane Office (fictional)', 'jane@example.invalid', 'x', 1, 1)");
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; fake.state.decline = false; });

  it("appointment: decline → card + task; declined again → same card updated; new card → Ready to retry; retry succeeds → closed", async () => {
    const c = await bookingWithCard();
    fake.state.decline = true;
    const first = await preauth(c);
    expect(first.status).toBe("failed");
    let [card] = (await cards()).filter((row: any) => metaOf(row).target.jobId === c.visit.id);
    expect(card).toBeTruthy();
    expect(card.cardStatus).toBe("active");
    expect(card.authorRole).toBe("system");
    let meta = metaOf(card);
    expect(meta).toMatchObject({ target: { kind: "visit", bookingId: c.b, jobId: c.visit.id }, customerName: c.name, amountCents: c.visit.jobTotalCents,
      declinedCard: { brand: "visa", last4: "4242" }, failure: "Your card was declined.", declines: 1, newCard: null });
    expect(card.body).toContain("was declined (Visa ••4242: Your card was declined.)");
    // No task card with it (owner, 2026-12-27: one card per event).
    expect(meta.taskId).toBeUndefined();
    // A card made before keeps its staff task, kept from Instinct (its own source prefix), nothing sent.
    card = await legacyTask(card);
    meta = metaOf(card);
    const task = await taskById(meta.taskId);
    expect(task.sourceMessageId).toBe(`payment-recovery:${card.id}`);
    expect(task.title).toBe(`Payment declined: ${c.name}`);
    expect(task.reply.status).toBe("suppressed");
    expect(task.status).toBe("unclaimed");

    // Still waiting: the check changes nothing.
    let checked = await (await recoveryApi()).check({ messageId: card.id });
    expect(checked.status).toBe("active");
    expect(checked.meta.newCard).toBeNull();

    // Retry on the same card declines again: one card, updated with the new failure.
    await preauth(c);
    const again = (await cards()).filter((row: any) => metaOf(row).target.jobId === c.visit.id);
    expect(again).toHaveLength(1);
    expect(metaOf(again[0]).declines).toBe(2);
    expect(metaOf(again[0]).taskId).toBe(meta.taskId);

    // The customer saves a new card (as the booking payment link does) → Ready to retry, moved to the newest spot.
    const before = new Date(again[0].createdAt).getTime();
    await new Promise(resolve => setTimeout(resolve, 1100));
    await saveNewBookingCard(c);
    checked = await (await recoveryApi()).check({ messageId: card.id });
    expect(checked.meta.newCard).toMatchObject({ brand: "mastercard", last4: "1111" });
    [card] = (await cards()).filter((row: any) => row.id === card.id);
    expect(new Date(card.createdAt).getTime()).toBeGreaterThan(before);
    // Checking again doesn't move it again.
    const movedAt = new Date(card.createdAt).getTime();
    await (await recoveryApi()).check({ messageId: card.id });
    [card] = (await cards()).filter((row: any) => row.id === card.id);
    expect(new Date(card.createdAt).getTime()).toBe(movedAt);

    // Retry = a new pre-authorization through the existing action, on the new card → closed, task done by Jane.
    fake.state.decline = false;
    const ok = await preauth(c);
    expect(ok.status).toBe("authorized");
    const [hold] = await db.select().from(paymentAuthorizations).where(eq(paymentAuthorizations.id, ok.id));
    expect(hold.stripePaymentMethodId).toBe(`pm_new${c.n}_1111`);
    [card] = (await cards()).filter((row: any) => row.id === card.id);
    expect(card.cardStatus).toBe("resolved");
    expect(card.activeDedupKey).toBeNull();
    meta = metaOf(card);
    expect(meta.resolution).toMatchObject({ outcome: "authorized", by: "Jane Office (fictional)" });
    const done = await taskById(meta.taskId);
    expect(done.status).toBe("done");
    expect(done.completedBy.name).toBe("Jane Office (fictional)");
    expect(network.calls).toHaveLength(0);
  });

  it("a later decline after a closed card opens a new card; another new card while open updates it", async () => {
    const c = await bookingWithCard();
    fake.state.decline = true;
    await preauth(c);
    fake.state.decline = false;
    await saveNewBookingCard(c);
    const okCard = await cardFor(c.visit.id);
    await (await recoveryApi()).check({ messageId: okCard.id });
    // A second new card while still open: the same card shows the latest one.
    await saveNewBookingCard(c, "2222");
    const checked = await (await recoveryApi()).check({ messageId: okCard.id });
    expect(checked.meta.newCard.last4).toBe("2222");
    expect((await cards()).filter((row: any) => metaOf(row).target.jobId === c.visit.id && row.cardStatus === "active")).toHaveLength(1);
  });

  it("closes itself when the cleaning is set to $0, or cancelled/skipped", async () => {
    const waived = await bookingWithCard(false);
    const cancelled = await bookingWithCard(false);
    fake.state.decline = true;
    await preauth(waived); await preauth(cancelled);
    const waivedCard = await cardFor(waived.visit.id);
    const cancelledCard = await cardFor(cancelled.visit.id);
    // No task card with it (owner, 2026-12-27). A card made before with no text conversation has its task, just not linked
    // to a conversation (owner, 2026-12-16).
    expect(metaOf(waivedCard).taskId).toBeUndefined();
    const lonely = await taskById(metaOf(await legacyTask(waivedCard)).taskId);
    expect(lonely).toMatchObject({ sessionId: null, customerPhone: waived.phone, title: `Payment declined: ${waived.name}`, status: "unclaimed", reply: { status: "suppressed" } });
    const { customerTaskSchema } = await import("../shared/claudeCustomerTasks");
    expect(customerTaskSchema.safeParse(lonely).success).toBe(true);
    // It shows in the staff task list like any other task.
    const { createClaudeCustomerTaskPersistence } = await import("./instinct/claudeCustomerTasksStore");
    const [lonelyRow] = await db.select().from(opsChatMessages).where(eq(opsChatMessages.id, lonely.id));
    expect(lonelyRow).toMatchObject({ channel: "command", quickAction: "claude_customer_task", cardStatus: "active", sessionId: null });
    expect(createClaudeCustomerTaskPersistence().parseTask(lonelyRow).id).toBe(lonely.id);
    await db.update(leadflowJobs).set({ jobTotalCents: 0 }).where(eq(leadflowJobs.id, waived.visit.id));
    await db.update(leadflowJobs).set({ bookingStatus: "cancelled" }).where(eq(leadflowJobs.id, cancelled.visit.id));
    expect((await (await recoveryApi()).check({ messageId: waivedCard.id })).meta.resolution).toMatchObject({ outcome: "waived", by: "LeadFlow" });
    expect((await (await recoveryApi()).check({ messageId: cancelledCard.id })).meta.resolution).toMatchObject({ outcome: "cancelled" });
  });

  it("a successful pre-authorization with no open card makes nothing; a decline on a booking-wide check that throws makes nothing", async () => {
    const c = await bookingWithCard();
    const ok = await preauth(c);
    expect(ok.status).toBe("authorized");
    expect(await cardFor(c.visit.id)).toBeUndefined();
    // A refusal before any hold (e.g. price changed) records nothing and opens no card.
    await expect((await payments()).visits.preauthorize({ bookingId: c.b, jobId: c.visit.id, expectedAmountCents: 1, confirmed: true })).rejects.toThrow();
    expect(await cardFor(c.visit.id)).toBeUndefined();
  });

  it("Payments page Place hold: decline → card; new card on file → Ready to retry; retry with the same details succeeds → closed", async () => {
    const phone = newPhone();
    await db.insert(stripeCustomers).values({ phone, name: "Pat Payments (fictional)", stripeCustomerId: "cus_pp", stripePaymentMethodId: "pm_pp_old", cardBrand: "visa", cardLast4: "0002" } as any);
    await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, 'Pat (fictional)', '[]')", [phone]);
    fake.state.decline = true;
    await expect((await stripeApi()).createPreauth({ customerPhone: phone, amountCents: 26_900, jobLabel: "Deep clean Dec 18", notes: "gate code on file" })).rejects.toThrow(/declined/);
    let card = (await cards()).find((row: any) => metaOf(row).target.kind === "payments_page" && metaOf(row).customerPhone === phone);
    expect(metaOf(card)).toMatchObject({ target: { kind: "payments_page", customerPhone: phone, jobLabel: "Deep clean Dec 18" }, amountCents: 26_900, notes: "gate code on file",
      declinedCard: { brand: "visa", last4: "0002" }, customerName: "Pat Payments (fictional)" });
    expect(metaOf(card).taskId).toBeUndefined(); // no task card with it (2026-12-27)
    card = await legacyTask(card); // a card made before: the retry below still closes its task
    // A hold for something else for this customer doesn't close it.
    fake.state.decline = false;
    await (await stripeApi()).createPreauth({ customerPhone: phone, amountCents: 5_000, jobLabel: "Other job" });
    expect((await (await recoveryApi()).check({ messageId: card.id })).status).toBe("active");
    // The customer saves a new card through the real card link (/pay): the card turns Ready to retry right away,
    // with nobody looking at Command Chat (no check call), and moves to the newest spot.
    const beforeSave = new Date(card.createdAt).getTime();
    await new Promise(resolve => setTimeout(resolve, 1100));
    await db.insert(cardAuthTokens).values({ token: `tok_pp_${phone.slice(-4)}`, customerPhone: phone, customerName: "Pat Payments (fictional)", used: 0, expiresAt: Date.now() + 3_600_000 } as any);
    fake.state.methods.set("pm_pp_new", { id: "pm_pp_new", type: "card", customer: "cus_pp", card: { brand: "amex", last4: "0005", exp_month: 4, exp_year: 2031 } });
    await (await stripeApi()).confirmCardSaved({ token: `tok_pp_${phone.slice(-4)}`, paymentMethodId: "pm_pp_new" });
    card = (await cards()).find((row: any) => row.id === card.id);
    expect(metaOf(card).newCard).toMatchObject({ brand: "amex", last4: "0005" });
    expect(new Date(card.createdAt).getTime()).toBeGreaterThan(beforeSave);
    expect((await (await recoveryApi()).check({ messageId: card.id })).meta.newCard).toMatchObject({ brand: "amex", last4: "0005" });
    // Retry exactly as the card sends it.
    const meta = metaOf(card);
    const ok = await (await stripeApi()).createPreauth({ customerPhone: meta.target.customerPhone, amountCents: meta.amountCents, jobLabel: meta.target.jobLabel, notes: meta.notes });
    expect(ok.status).toBe("authorized");
    card = (await cards()).find((row: any) => row.id === card.id);
    expect(card.cardStatus).toBe("resolved");
    expect((await taskById(metaOf(card).taskId)).status).toBe("done");
    expect(network.calls).toHaveLength(0);
  });

  it("appointment: the customer saves a new card through the booking card link → Ready to retry at once (no one has to look)", async () => {
    const c = await bookingWithCard(false);
    fake.state.decline = true;
    await preauth(c);
    let card = await cardFor(c.visit.id);
    expect(metaOf(card).newCard).toBeNull();
    const beforeSave = new Date(card.createdAt).getTime();
    await new Promise(resolve => setTimeout(resolve, 1100));
    const link = await import("./bookingPaymentLink");
    const { token } = await link.createPaymentLink(db, c.b);
    const [profile] = await db.select().from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, c.b));
    const pm = `pm_link${c.n}`;
    fake.state.methods.set(pm, { id: pm, type: "card", customer: `cus_link${c.n}`, card: { brand: "mastercard", last4: "4444", exp_month: 12, exp_year: 2031, wallet: null } });
    fake.state.setupIntents = [{ status: "succeeded", payment_method: pm, customer: `cus_link${c.n}`,
      metadata: { bookingPaymentLink: token, linkBookingId: String(c.b), linkProfileId: String(profile.id) } }];
    await link.confirmPaymentLink(db, fake.stripe as never, { token, paymentMethodId: pm });
    card = (await cards()).find((row: any) => row.id === card.id);
    expect(metaOf(card).newCard).toMatchObject({ paymentMethodId: pm, brand: "mastercard", last4: "4444" });
    expect(new Date(card.createdAt).getTime()).toBeGreaterThan(beforeSave);
    expect(card.cardStatus).toBe("active");
    // Retry uses that card and closes the card.
    fake.state.decline = false;
    const ok = await preauth(c);
    expect(ok.status).toBe("authorized");
    const [hold] = await db.select().from(paymentAuthorizations).where(eq(paymentAuthorizations.id, ok.id));
    expect(hold.stripePaymentMethodId).toBe(pm);
    expect((await cards()).find((row: any) => row.id === card.id).cardStatus).toBe("resolved");
    // A card saved for a different customer changes nothing on another open card.
    const other = await bookingWithCard(false);
    fake.state.decline = true;
    await preauth(other);
    const otherCard = await cardFor(other.visit.id);
    const { notePaymentRecoveryCardSaved } = await import("./paymentRecovery");
    await notePaymentRecoveryCardSaved(db, { bookingId: c.b, customerPhone: c.phone });
    expect(metaOf((await cards()).find((row: any) => row.id === otherCard.id)).newCard).toBeNull();
    expect(network.calls).toHaveLength(0);
  });

  it("the Instinct customer record leaves these tasks out", async () => {
    const c = await bookingWithCard();
    fake.state.decline = true;
    await preauth(c);
    const card = await legacyTask(await cardFor(c.visit.id)); // a card made before 2026-12-27
    const [taskRow] = await db.select().from(opsChatMessages).where(eq(opsChatMessages.id, metaOf(card).taskId));
    expect(JSON.parse(taskRow.metadata).task.title).toContain("Payment declined");
    const { openStaffTasksFromRows } = await import("./instinct/smsCustomerRecords");
    expect(openStaffTasksFromRows([taskRow])).toEqual([]);
  });
});
