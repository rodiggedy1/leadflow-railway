// Launch27 cards → LeadFlow and per-appointment card payments (owner-approved 2026-12-02), through the real procedures.
// Real local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1), invented data, a FAKE Stripe (no network), nothing sent.
// Skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { bookingFunnelRecords, bookingPaymentProfiles, bookings, leadflowJobs, opsChatMessages, paymentAuthorizations, schedulingTeams, stripeCustomers } from "../drizzle/schema";
import type { Launch27Booking } from "./launch27";
import { getEasternBusinessDate } from "./leadflowJobsService";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";

// ── Fake Stripe: records every call; the same idempotency key returns the same answer (as Stripe does). ──
const fake = vi.hoisted(() => {
  const state = {
    calls: [] as Array<{ op: string; args: unknown[] }>,
    customers: new Map<string, any>(),
    methods: new Map<string, any>(),
    intents: new Map<string, any>(),
    byKey: new Map<string, { params: string; intent: any }>(),
    nextCreate: null as null | ((params: any) => any),
    seq: 0,
  };
  const missing = () => Object.assign(new Error("No such object"), { statusCode: 404, code: "resource_missing", type: "StripeInvalidRequestError" });
  const stripe = {
    customers: {
      retrieve: async (id: string) => { state.calls.push({ op: "customers.retrieve", args: [id] }); const c = state.customers.get(id); if (!c) throw missing(); return c; },
      listPaymentMethods: async (id: string, params: unknown) => { state.calls.push({ op: "customers.listPaymentMethods", args: [id, params] });
        return { data: [...state.methods.values()].filter(m => m.customer === id) }; },
      retrievePaymentMethod: async (customer: string, id: string) => { state.calls.push({ op: "customers.retrievePaymentMethod", args: [customer, id] });
        const m = state.methods.get(id); if (!m || m.customer !== customer) throw missing(); return m; },
      // Like Stripe: exact email match.
      list: async (params: { email: string; limit: number }) => { state.calls.push({ op: "customers.list", args: [params] });
        return { data: [...state.customers.values()].filter(c => c.email === params.email) }; },
    },
    paymentMethods: { retrieve: async (id: string) => { state.calls.push({ op: "paymentMethods.retrieve", args: [id] }); const m = state.methods.get(id); if (!m) throw missing(); return m; } },
    paymentIntents: {
      create: async (params: any, options: { idempotencyKey: string }) => {
        state.calls.push({ op: "paymentIntents.create", args: [params, options] });
        const prior = state.byKey.get(options.idempotencyKey);
        if (prior) { if (prior.params !== JSON.stringify(params)) throw Object.assign(new Error("Keys for idempotent requests can only be used with the same parameters"), { statusCode: 400, type: "StripeIdempotencyError" }); return prior.intent; }
        const custom = state.nextCreate; state.nextCreate = null;
        let extra = {};
        if (custom) { const out = custom(params); if (out instanceof Error) throw out; if (out && typeof out === "object") extra = out; }
        // A charge made at once (capture_method automatic, the price-rise charge) succeeds; a hold waits for capture.
        const now = params.capture_method === "automatic" ? { status: "succeeded", amount_received: params.amount } : {};
        const intent = { id: `pi_fake_${++state.seq}`, status: "requires_capture", amount: params.amount, metadata: params.metadata, payment_method_options: { card: { capture_before: 1_900_000_000 } }, ...now, ...extra };
        state.intents.set(intent.id, intent); state.byKey.set(options.idempotencyKey, { params: JSON.stringify(params), intent });
        return intent;
      },
      retrieve: async (id: string) => { state.calls.push({ op: "paymentIntents.retrieve", args: [id] }); const i = state.intents.get(id); if (!i) throw missing(); return i; },
      capture: async (id: string, params: { amount_to_capture: number }) => { state.calls.push({ op: "paymentIntents.capture", args: [id, params] });
        const i = state.intents.get(id); if (!i || i.status !== "requires_capture") throw Object.assign(new Error("Cannot capture"), { statusCode: 400 });
        if (params.amount_to_capture > i.amount) throw Object.assign(new Error("Amount too large"), { statusCode: 400 }); i.status = "succeeded"; i.amount_received = params.amount_to_capture; return i; },
      cancel: async (id: string) => { state.calls.push({ op: "paymentIntents.cancel", args: [id] }); const i = state.intents.get(id); if (!i) throw missing(); i.status = "canceled"; return i; },
      search: async (params: unknown) => { state.calls.push({ op: "paymentIntents.search", args: [params] }); return { data: [] }; },
      list: async (params: { customer: string }) => { state.calls.push({ op: "paymentIntents.list", args: [params] });
        return { data: [...state.intents.values()].filter(i => i.customer === params.customer).reverse(), has_more: false }; },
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
let pool: mysql.Pool, db: any, seq = 0, phoneSeq = 300;
const L27_TEAM = { id: 880801, title: "L27 Card Team", share: 50, bgColor: "#888" };
const ctx = { req: { headers: {}, originalUrl: "/test" }, res: {} } as any;
const newPhone = () => `+1302559${String(++phoneSeq).padStart(4, "0")}`;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = () => getEasternBusinessDate();
const iso = (date: string, time: string) => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
const visitsOf = async (bookingId: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId))).sort((a: any, b: any) => a.jobDate.localeCompare(b.jobDate) || a.id - b.id);
const profileOf = async (bookingId: number) => (await db.select().from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, bookingId)))[0];
const bookingOf = async (id: number) => (await db.select().from(bookings).where(eq(bookings.id, id)))[0];
const migration = async () => (await import("./launch27MigrationRouter")).launch27MigrationRouter.createCaller(ctx);
const payments = async () => (await import("./bookingPaymentAdminRouter")).bookingPaymentAdminRouter.createCaller(ctx);
const bookingsApi = async () => (await import("./bookingsRouter")).bookingsRouter.createCaller(ctx);
const stripeWrites = () => fake.state.calls.filter(call => !/retrieve|list|search/.test(call.op));

/** A customer migrated from Launch27 through the real migration: visits at +2, +9 and +16 days, $180 each. */
async function migratedCustomer(stripeCustomerId: string | null) {
  const n = ++seq, phone = newPhone(), name = `Carla Card${n}`;
  const M = await import("./launch27MigrationService");
  const window = M.migrationWindow({ days: 60 }, today());
  const rows: Launch27Booking[] = [2, 9, 16].map(offset => ({ id: 9_800_000 + (++seq), phone, firstName: name, lastName: "Fictional", fullName: `${name} Fictional`, email: `carla${n}@example.invalid`,
    serviceDate: iso(addDays(today(), offset), "10:00"), frequency: "Weekly", address: `${n} Card Ave, Testville, DE 19901`, city: "", state: "", zip: "",
    totalRevenue: 180, baseRevenue: 180, bookingStatus: "assigned", completed: false, teams: [L27_TEAM], serviceNames: ["2 bedrooms"], bedrooms: 2, bathrooms: 1, extras: [],
    customerNotes: "", staffNotes: "", requestedTeam: null, hasStripeCard: true, stripeCustomerId: stripeCustomerId as never,
    paymentBrand: "visa", paymentLast4: "1111", chargesOnHoldCents: 0, chargesOutstandingCents: 0 }));
  const entries = rows.map(booking => ({ date: new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(booking.serviceDate)), booking }));
  const preview = await M.previewLaunch27Migration(db, entries, window, "launch27");
  const schedule = preview.schedules.find((row: any) => row.customerName === `${name} Fictional`)!;
  const out = await M.migrateLaunch27Schedules(db, { entries, window, source: "launch27", actor: { agentId: 7, agentName: "Jane Office (fictional)" }, scheduleKeys: [schedule.key], confirmDuplicates: [] });
  expect(out.outcomes[0].result).toBe("migrated");
  const b = out.outcomes[0].bookingId!;
  return { b, phone, name: `${name} Fictional`, visits: (await visitsOf(b)).map((row: any) => row.id) as number[] };
}
const card = (id: string, customer: string, last4: string, exp: [number, number], created = 0) => fake.state.methods.set(id, { id, type: "card", customer, created, card: { brand: "visa", last4, exp_month: exp[0], exp_year: exp[1] } });
/** An ordinary LeadFlow booking (not from the migration), made through the real booking code. Invented data. */
async function nativeBooking(paymentMethod: "card" | "invoice" | "cashapp" = "card") {
  const { createCanonicalBookingInput, createCanonicalPricingInput } = await import("../shared/canonicalBooking");
  const { calculatePublicBookingPrice, PUBLIC_BOOKING_PRICING_VERSION } = await import("../shared/publicBookingPricing");
  const { createBookingArrivalPreference } = await import("../shared/bookingArrival");
  const { buildPreparedCanonicalBooking } = await import("./bookingsService");
  const { persistCanonicalBooking } = await import("./canonicalBookingPersistence");
  const n = ++seq, phone = newPhone();
  const draft: any = { serviceId: "standard", pricingMode: "home", bedrooms: 2, bathrooms: 1, homeType: "House", maidCount: 1, hourCount: 1, condition: 6, frequency: "biweekly",
    extras: {}, customerName: `Nina Native${n}`, customerPhone: phone, customerEmail: `nina${n}@example.invalid`, address: `${n} Native Ln, Testville, DE`,
    requestedLocalDate: addDays(today(), 4), requestedLocalTime: "10:30", specialRequestNotes: [], arrivalPreference: createBookingArrivalPreference("exact", undefined, "10:30") };
  const pricing = createCanonicalPricingInput(draft);
  const key = `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`;
  const { idempotencyKey: _k, ...canonical } = createCanonicalBookingInput(draft, { idempotencyKey: key, surface: "popup", acceptedPricingVersion: PUBLIC_BOOKING_PRICING_VERSION,
    acceptedTotalCents: calculatePublicBookingPrice(pricing).firstCleaningTotalCents });
  const built = buildPreparedCanonicalBooking({ ...canonical, idempotencyKey: key, pricing: { ...pricing, extras: [...pricing.extras], arrivalPreference: draft.arrivalPreference } } as never,
    { nowMs: Date.now(), timeZone: "America/New_York" });
  if (built.type !== "ready") throw new Error("not ready");
  const { bookingId } = await persistCanonicalBooking(db, built.prepared, { paymentMethod, funnelSource: "internal", bookingSource: "popup", funnelStage: "booked",
    initialBookingStatus: "needs_attention", bookedByAgentId: 7, bookedByAgentName: "Jane Office (fictional)" } as never);
  return { b: bookingId, phone, email: `nina${n}@example.invalid` };
}
const FUTURE: [number, number] = [12, new Date().getFullYear() + 3];
const PAST: [number, number] = [1, new Date().getFullYear() - 1];

run("Launch27 cards → LeadFlow and per-appointment payments", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool); process.env.DATABASE_URL = url;
    await pool.query("CREATE TABLE IF NOT EXISTS leadflow_launch27_visit_notes (launch27BookingId INT NOT NULL PRIMARY KEY, staffNotes TEXT NULL)");
    await pool.query("CREATE TABLE IF NOT EXISTS payable_invoices (id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, accountId INT NOT NULL DEFAULT 0, status VARCHAR(32) NOT NULL DEFAULT 'open')");
    await pool.query(`CREATE TABLE IF NOT EXISTS payable_invoice_lines (id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, invoiceId INT UNSIGNED NOT NULL, sourceServiceId VARCHAR(100) NOT NULL,
      occurrenceKey VARCHAR(100) NOT NULL UNIQUE, serviceDate VARCHAR(10) NOT NULL, description VARCHAR(500) NOT NULL, address VARCHAR(500) NOT NULL, amountCents INT UNSIGNED NOT NULL,
      paidCents INT UNSIGNED NOT NULL DEFAULT 0, manualPaidCents INT UNSIGNED NOT NULL DEFAULT 0)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS payable_invoice_manual_payments (occurrenceKey VARCHAR(100) NOT NULL PRIMARY KEY, sourceServiceId VARCHAR(100) NOT NULL, accountId INT NOT NULL,
      serviceDate VARCHAR(10) NOT NULL, amountCents INT UNSIGNED NOT NULL, requestId CHAR(36) NOT NULL, payloadHash CHAR(64) NOT NULL, reviewHash CHAR(64) NOT NULL, recordedByAgentId INT NOT NULL, recordedAtMs BIGINT UNSIGNED NOT NULL)`);
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "booking_funnel_records", "booking_payment_profiles", "booking_notification_deliveries",
      "ops_chat_messages", "scheduling_teams", "cleaner_profiles", "app_settings", "leadflow_launch27_visit_notes", "payment_authorizations", "booking_cash_app_payments",
      "stripe_customers", "agents", "cleaner_jobs", "payable_invoice_lines", "payable_invoice_manual_payments", "payable_invoices"]) await pool.query(`DELETE FROM \`${table}\``);
    await pool.query("INSERT INTO agents (id, name, email, passwordHash, isActive, isAdmin) VALUES (7, 'Jane Office (fictional)', 'jane@example.invalid', 'x', 1, 1)");
    await db.insert(schedulingTeams).values({ name: "Card Team (fictional)", launch27TeamId: L27_TEAM.id } as any);
    await pool.query("INSERT INTO app_settings (`key`, value, label, fieldType) VALUES ('nativeRecurrenceHorizon', 'true', 't', 'toggle'), ('nativeRecurrenceHorizonLastRun', '', 't', 'text')");
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; fake.state.calls.length = 0; });

  it("Check cards reads only, and gives each customer the right status", async () => {
    const ready = await migratedCustomer("cus_ready");           // Launch27 default card
    fake.state.customers.set("cus_ready", { id: "cus_ready", invoice_settings: { default_payment_method: "pm_ready" } }); card("pm_ready", "cus_ready", "4242", FUTURE);
    const legacy = await migratedCustomer("cus_legacy");         // old-style default source (card_…), no invoice default
    fake.state.customers.set("cus_legacy", { id: "cus_legacy", default_source: "card_legacy", invoice_settings: { default_payment_method: null } }); card("card_legacy", "cus_legacy", "0005", FUTURE);
    const expired = await migratedCustomer("cus_expired");
    fake.state.customers.set("cus_expired", { id: "cus_expired", invoice_settings: { default_payment_method: "pm_expired" } }); card("pm_expired", "cus_expired", "0001", PAST);
    const none = await migratedCustomer("cus_none");
    fake.state.customers.set("cus_none", { id: "cus_none", invoice_settings: {} });
    const gone = await migratedCustomer("cus_gone");             // not in Stripe
    const two = await migratedCustomer("cus_two");               // two cards, no default → the newest (owner, 2026-12-11)
    fake.state.customers.set("cus_two", { id: "cus_two", invoice_settings: {} }); card("pm_two_a", "cus_two", "1000", FUTURE, 100); card("pm_two_b", "cus_two", "2000", FUTURE, 200);
    const own = await migratedCustomer("cus_own_l27");           // a card the customer saved in LeadFlow wins over Launch27's
    fake.state.customers.set("cus_own_l27", { id: "cus_own_l27", invoice_settings: { default_payment_method: "pm_own_l27" } }); card("pm_own_l27", "cus_own_l27", "7777", FUTURE);
    card("pm_own_lf", "cus_own_lf", "8888", FUTURE);
    await db.insert(stripeCustomers).values({ phone: own.phone, name: "x", stripeCustomerId: "cus_own_lf", stripePaymentMethodId: "pm_own_lf", cardBrand: "visa", cardLast4: "8888", cardExpMonth: FUTURE[0], cardExpYear: FUTURE[1] } as any);
    const stranger = await migratedCustomer("cus_stranger");     // default card belongs to another Stripe customer: never used
    fake.state.customers.set("cus_stranger", { id: "cus_stranger", invoice_settings: { default_payment_method: "pm_elsewhere" } }); card("pm_elsewhere", "cus_other", "9999", FUTURE);

    const before = JSON.stringify(await db.select().from(bookingPaymentProfiles));
    const result = await (await migration()).checkCards();
    const status = (b: number) => result.rows.find((row: any) => row.bookingId === b);
    expect(status(ready.b)).toMatchObject({ status: "ready", card: { last4: "4242", from: "launch27" } });
    expect(status(legacy.b)).toMatchObject({ status: "ready", card: { last4: "0005" } });
    // A card whose saved expiry date has passed is still used (owner, 2026-12-10): Stripe is the real test.
    expect(status(expired.b)).toMatchObject({ status: "ready", expiryPassed: true, card: { last4: "0001" } });
    expect(status(ready.b)?.expiryPassed).toBe(false);
    expect(status(none.b)?.status).toBe("no_card");
    expect(status(gone.b)?.status).toBe("not_found");
    expect(status(two.b)).toMatchObject({ status: "ready", reason: "Newest of 2 cards on the Launch27 Stripe record (none is marked default).", card: { last4: "2000" } });
    expect(status(own.b)).toMatchObject({ status: "ready", card: { last4: "8888", from: "leadflow" } });
    expect(status(stranger.b)?.status).toBe("no_card");
    // Stripe ids never leave the server; nothing was written anywhere.
    expect(JSON.stringify(result)).not.toMatch(/pm_|cus_/);
    expect(stripeWrites()).toEqual([]);
    expect(JSON.stringify(await db.select().from(bookingPaymentProfiles))).toBe(before);
    expect(network.calls).toEqual([]);
  });

  it("Owner, 2026-12-11: a customer with a card is never skipped: several cards → the newest; Launch27's Stripe record empty or missing → a card on her other Stripe record with the same email", async () => {
    const emailOf = async (b: number) => (await bookingOf(b)).customerEmail as string;
    // Like Nancy: Launch27's Stripe record has no card; her card is on another Stripe record with her email (any letter case).
    const nancy = await migratedCustomer("cus_l27_empty");
    fake.state.customers.set("cus_l27_empty", { id: "cus_l27_empty", email: await emailOf(nancy.b), invoice_settings: {} });
    fake.state.customers.set("cus_same_email", { id: "cus_same_email", email: (await emailOf(nancy.b)).toUpperCase(), invoice_settings: {} });
    fake.state.customers.set("cus_same_email_lc", { id: "cus_same_email_lc", email: await emailOf(nancy.b), invoice_settings: { default_payment_method: "pm_same_email" } });
    card("pm_same_email", "cus_same_email_lc", "6161", FUTURE, 500);
    // Launch27 gave no Stripe record at all, but one exists with her email.
    const noId = await migratedCustomer(null);
    fake.state.customers.set("cus_noid_email", { id: "cus_noid_email", email: await emailOf(noId.b), invoice_settings: {} });
    card("pm_noid", "cus_noid_email", "7171", FUTURE, 10);
    // Three cards, none default: the newest one whose saved date hasn't passed wins over a newer one whose date passed.
    const three = await migratedCustomer("cus_three");
    fake.state.customers.set("cus_three", { id: "cus_three", invoice_settings: {} });
    card("pm_three_old", "cus_three", "3001", FUTURE, 100); card("pm_three_mid", "cus_three", "3002", FUTURE, 200); card("pm_three_newest_pastdate", "cus_three", "3003", PAST, 300);
    // Every card's date passed: still the newest.
    const allPast = await migratedCustomer("cus_allpast");
    fake.state.customers.set("cus_allpast", { id: "cus_allpast", invoice_settings: {} });
    card("pm_allpast_a", "cus_allpast", "4001", PAST, 100); card("pm_allpast_b", "cus_allpast", "4002", PAST, 200);
    // Nobody with her email has a card: still "No card".
    const nobody = await migratedCustomer("cus_nobody");
    fake.state.customers.set("cus_nobody", { id: "cus_nobody", invoice_settings: {} });

    const api = await migration();
    const checked = await api.checkCards();
    const row = (b: number) => checked.rows.find((item: any) => item.bookingId === b)!;
    expect(row(nancy.b)).toMatchObject({ status: "ready", card: { last4: "6161", from: "launch27" }, reason: "Card on another Stripe record with the same email (the one Launch27 gave had no card)." });
    expect(row(noId.b)).toMatchObject({ status: "ready", card: { last4: "7171" } });
    expect(row(three.b)).toMatchObject({ status: "ready", expiryPassed: false, card: { last4: "3002" }, reason: "Newest of 3 cards on the Launch27 Stripe record (none is marked default)." });
    expect(row(allPast.b)).toMatchObject({ status: "ready", expiryPassed: true, card: { last4: "4002" } });
    expect(row(nobody.b)).toMatchObject({ status: "no_card", card: null });
    expect(JSON.stringify(checked)).not.toMatch(/pm_|cus_/);
    expect(stripeWrites()).toEqual([]);

    // Bring over: the booking keeps the Stripe record that owns the card, so later charges go to the right place.
    const outcomes = await api.bringOverCards({ bookingIds: [nancy.b, noId.b, three.b], confirmed: true });
    expect(outcomes.map((outcome: any) => outcome.result)).toEqual(["brought_over", "brought_over", "brought_over"]);
    expect(await profileOf(nancy.b)).toMatchObject({ paymentStatus: "card_on_file", stripeCustomerId: "cus_same_email_lc", stripePaymentMethodId: "pm_same_email", cardLast4: "6161" });
    expect(await profileOf(noId.b)).toMatchObject({ stripeCustomerId: "cus_noid_email", stripePaymentMethodId: "pm_noid" });
    expect(await profileOf(three.b)).toMatchObject({ stripeCustomerId: "cus_three", stripePaymentMethodId: "pm_three_mid" });
    await api.setBilling({ inLeadflow: true, confirmed: true });
    const [, visit2] = await visitsOf(nancy.b);
    const held = await (await payments()).visits.preauthorize({ bookingId: nancy.b, jobId: visit2.id, expectedAmountCents: visit2.jobTotalCents, confirmed: true });
    expect(held.status).toBe("authorized");
    expect(fake.state.calls.filter(call => call.op === "paymentIntents.create").at(-1)!.args[0]).toMatchObject({ payment_method: "pm_same_email", customer: "cus_same_email_lc" });
    await (await payments()).visits.release({ bookingId: nancy.b, paymentId: held.id, confirmed: true });
    await api.setBilling({ inLeadflow: false, confirmed: true });
    // Undo still works for a card found this way.
    expect((await api.undoCards({ bookingIds: [noId.b], confirmed: true }))[0]).toMatchObject({ result: "undone" });
    expect(await profileOf(noId.b)).toMatchObject({ paymentStatus: "not_started", stripeCustomerId: null, stripePaymentMethodId: null });
    expect(network.calls).toEqual([]);
  });

  it("Owner, 2026-12-11: every LeadFlow card booking without a card is checked too, not only migrated ones (like Nancy): found by email, brought over, undone exactly", async () => {
    // A LeadFlow booking with no card; her card is on a Stripe record with her email.
    const plain = await nativeBooking();
    fake.state.customers.set("cus_native_plain", { id: "cus_native_plain", email: plain.email, invoice_settings: { default_payment_method: "pm_native_plain" } });
    card("pm_native_plain", "cus_native_plain", "5151", FUTURE, 10);
    // A LeadFlow booking whose card link was sent but never finished (setup started): it can take the card too.
    const linkSent = await nativeBooking();
    await db.update(bookingPaymentProfiles).set({ paymentStatus: "setup_pending", stripeCustomerId: "cus_lf_setup", stripeSetupIntentId: "seti_unfinished" }).where(eq(bookingPaymentProfiles.bookingId, linkSent.b));
    fake.state.customers.set("cus_native_link", { id: "cus_native_link", email: linkSent.email, invoice_settings: {} });
    card("pm_native_link", "cus_native_link", "5252", FUTURE, 10);
    const linkSentBefore = await profileOf(linkSent.b);
    // Not listed: a LeadFlow booking that already has its card, a cancelled booking.
    const hasCard = await nativeBooking();
    await db.update(bookingPaymentProfiles).set({ paymentStatus: "card_on_file", stripeCustomerId: "cus_has", stripePaymentMethodId: "pm_has", cardLast4: "1212" }).where(eq(bookingPaymentProfiles.bookingId, hasCard.b));
    const cancelled = await nativeBooking();
    await db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, cancelled.b));

    const api = await migration();
    const checked = await api.checkCards();
    const row = (b: number) => checked.rows.find((item: any) => item.bookingId === b);
    expect(row(plain.b)).toMatchObject({ status: "ready", card: { last4: "5151" } });
    expect(row(linkSent.b)).toMatchObject({ status: "ready", card: { last4: "5252" } });
    for (const b of [hasCard.b, cancelled.b]) expect(row(b)).toBeUndefined();
    expect(JSON.stringify(checked)).not.toMatch(/pm_|cus_|seti_/);
    expect(stripeWrites()).toEqual([]);

    const outcomes = await api.bringOverCards({ bookingIds: [plain.b, linkSent.b, hasCard.b, cancelled.b], confirmed: true });
    expect(outcomes.map((outcome: any) => [outcome.bookingId, outcome.result])).toEqual([[plain.b, "brought_over"], [linkSent.b, "brought_over"]]);
    expect(await profileOf(plain.b)).toMatchObject({ paymentStatus: "card_on_file", stripeCustomerId: "cus_native_plain", stripePaymentMethodId: "pm_native_plain", cardLast4: "5151" });
    expect(await bookingOf(plain.b)).toMatchObject({ paymentStatus: "card_on_file" });
    expect(await profileOf(hasCard.b)).toMatchObject({ stripePaymentMethodId: "pm_has" }); // untouched
    // Brought-over LeadFlow bookings stay on the list (with Undo), as on file.
    const after = await api.checkCards();
    expect(after.rows.find((item: any) => item.bookingId === plain.b)).toMatchObject({ status: "on_file", card: { last4: "5151" } });

    // An ordinary LeadFlow booking isn't billed through Launch27: its card can be pre-authorized right away.
    const { billedThroughLaunch27 } = await import("./launch27CardMigration");
    expect(await billedThroughLaunch27(db, await bookingOf(plain.b))).toBe(false);

    // Undo puts the unfinished card link back exactly.
    expect((await api.undoCards({ bookingIds: [linkSent.b], confirmed: true }))[0]).toMatchObject({ result: "undone" });
    const restored = await profileOf(linkSent.b);
    for (const field of ["paymentStatus", "stripeCustomerId", "stripeSetupIntentId", "stripePaymentMethodId", "cardLast4", "consentVersion"])
      expect([field, restored[field]]).toEqual([field, linkSentBefore[field]]);
    expect(network.calls).toEqual([]);
  });

  it("Owner, 2026-12-11 (Nancy, MIB-…, still missing): a LeadFlow booking set to invoice, or missing its payment record, is listed and takes the card; Cash App is listed for review, never changed", async () => {
    // Like Nancy: booked in LeadFlow while LeadFlow had no card for her, so the booking is set to invoice; her card is in Stripe under her email.
    const invoice = await nativeBooking("invoice");
    fake.state.customers.set("cus_native_invoice", { id: "cus_native_invoice", email: invoice.email, invoice_settings: {} });
    card("pm_inv_a", "cus_native_invoice", "1111", FUTURE, 100); card("pm_inv_b", "cus_native_invoice", "2222", FUTURE, 200);
    // A LeadFlow booking missing its payment record (every booking normally has one).
    const noProfile = await nativeBooking();
    await db.delete(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, noProfile.b));
    fake.state.customers.set("cus_native_noprofile", { id: "cus_native_noprofile", email: noProfile.email, invoice_settings: { default_payment_method: "pm_noprofile" } });
    card("pm_noprofile", "cus_native_noprofile", "3333", FUTURE, 10);
    // Paid by Cash App: shown with the reason, nothing looked up or changed.
    const cashApp = await nativeBooking("cashapp");
    fake.state.customers.set("cus_native_cash", { id: "cus_native_cash", email: cashApp.email, invoice_settings: { default_payment_method: "pm_cash" } });
    card("pm_cash", "cus_native_cash", "4444", FUTURE, 10);
    const invoiceBefore = { booking: await bookingOf(invoice.b), profile: await profileOf(invoice.b) };

    const api = await migration();
    const checked = await api.checkCards();
    const row = (b: number) => checked.rows.find((item: any) => item.bookingId === b);
    expect(row(invoice.b)).toMatchObject({ status: "ready", card: { last4: "2222" } });
    expect(row(noProfile.b)).toMatchObject({ status: "ready", card: { last4: "3333" } });
    expect(row(cashApp.b)).toMatchObject({ status: "review", card: null, reason: "This booking is paid by Cash App, so no card is brought over to it." });
    expect(await profileOf(noProfile.b)).toBeUndefined(); // Check cards writes nothing
    expect(stripeWrites()).toEqual([]);

    const outcomes = await api.bringOverCards({ bookingIds: [invoice.b, noProfile.b, cashApp.b], confirmed: true });
    expect(outcomes.map((outcome: any) => [outcome.bookingId, outcome.result])).toEqual([[invoice.b, "brought_over"], [noProfile.b, "brought_over"], [cashApp.b, "skipped"]]);
    expect(await bookingOf(invoice.b)).toMatchObject({ paymentMethod: "card", paymentStatus: "card_on_file" });
    expect(await profileOf(invoice.b)).toMatchObject({ paymentStatus: "card_on_file", stripeCustomerId: "cus_native_invoice", stripePaymentMethodId: "pm_inv_b", cardLast4: "2222" });
    expect(await profileOf(noProfile.b)).toMatchObject({ paymentStatus: "card_on_file", stripeCustomerId: "cus_native_noprofile", stripePaymentMethodId: "pm_noprofile" });
    expect(await bookingOf(cashApp.b)).toMatchObject({ paymentMethod: "cashapp" });
    expect(await profileOf(cashApp.b)).toMatchObject({ paymentStatus: "not_started", stripePaymentMethodId: null });
    expect((await api.checkCards()).rows.find((item: any) => item.bookingId === invoice.b)).toMatchObject({ status: "on_file", card: { last4: "2222" } });

    // Undo: the invoice booking is exactly as before (set to invoice again, no card); the created payment record is back to its starting state.
    expect((await api.undoCards({ bookingIds: [invoice.b, noProfile.b], confirmed: true })).map((outcome: any) => outcome.result)).toEqual(["undone", "undone"]);
    const invoiceAfter = await bookingOf(invoice.b), invoiceProfileAfter = await profileOf(invoice.b);
    for (const field of ["paymentMethod", "paymentStatus", "status"]) expect([field, invoiceAfter[field]]).toEqual([field, invoiceBefore.booking[field]]);
    for (const field of ["paymentStatus", "stripeCustomerId", "stripePaymentMethodId", "cardLast4", "consentVersion"]) expect([field, invoiceProfileAfter[field]]).toEqual([field, invoiceBefore.profile[field]]);
    expect(await profileOf(noProfile.b)).toMatchObject({ paymentStatus: "not_started", stripeCustomerId: null, stripePaymentMethodId: null });
    expect(network.calls).toEqual([]);
  });

  it("An old or missing expiry date doesn't stop a card: it is brought over with a warning; a current card is still preferred; a real decline is recorded like any decline", async () => {
    const yy = String(PAST[1]).slice(-2);
    const old = await migratedCustomer("cus_olddate");                // Launch27 default card, saved date passed
    fake.state.customers.set("cus_olddate", { id: "cus_olddate", invoice_settings: { default_payment_method: "pm_olddate" } }); card("pm_olddate", "cus_olddate", "1018", PAST);
    const nodate = await migratedCustomer("cus_nodate");               // Stripe has no expiry date at all
    fake.state.customers.set("cus_nodate", { id: "cus_nodate", invoice_settings: { default_payment_method: "pm_nodate" } });
    fake.state.methods.set("pm_nodate", { id: "pm_nodate", type: "card", customer: "cus_nodate", card: { brand: "amex", last4: "2020" } });
    const ownOld = await migratedCustomer(null);                       // only a LeadFlow-saved card, date passed
    card("pm_own_old", "cus_own_old", "3030", PAST);
    await db.insert(stripeCustomers).values({ phone: ownOld.phone, name: "x", stripeCustomerId: "cus_own_old", stripePaymentMethodId: "pm_own_old", cardBrand: "visa", cardLast4: "3030", cardExpMonth: PAST[0], cardExpYear: PAST[1] } as any);
    const prefer = await migratedCustomer("cus_prefer_l27");          // LeadFlow card date passed, Launch27 card current → Launch27's
    fake.state.customers.set("cus_prefer_l27", { id: "cus_prefer_l27", invoice_settings: { default_payment_method: "pm_prefer_l27" } }); card("pm_prefer_l27", "cus_prefer_l27", "4040", FUTURE);
    card("pm_prefer_own", "cus_prefer_own", "5050", PAST);
    await db.insert(stripeCustomers).values({ phone: prefer.phone, name: "x", stripeCustomerId: "cus_prefer_own", stripePaymentMethodId: "pm_prefer_own", cardBrand: "visa", cardLast4: "5050", cardExpMonth: PAST[0], cardExpYear: PAST[1] } as any);

    const api = await migration();
    const checked = await api.checkCards();
    const row = (b: number) => checked.rows.find((item: any) => item.bookingId === b)!;
    expect(row(old.b)).toMatchObject({ status: "ready", expiryPassed: true, card: { last4: "1018", from: "launch27" } });
    expect(row(old.b).reason).toContain(`(01/${yy}) has passed; Stripe may still charge it.`);
    expect(row(nodate.b)).toMatchObject({ status: "ready", expiryPassed: true, card: { last4: "2020" } });
    expect(row(nodate.b).reason).toContain("Stripe has no expiry date for it");
    expect(row(ownOld.b)).toMatchObject({ status: "ready", expiryPassed: true, card: { last4: "3030", from: "leadflow" } });
    expect(row(prefer.b)).toMatchObject({ status: "ready", expiryPassed: false, card: { last4: "4040", from: "launch27" } });
    expect(checked.totals.expired).toBe(0);
    expect(stripeWrites()).toEqual([]);

    // Bring over works for all of them (nothing charged, nothing sent); Check cards then shows them on file with the warning.
    const outcomes = await api.bringOverCards({ bookingIds: [old.b, nodate.b, ownOld.b], confirmed: true });
    expect(outcomes.map((outcome: any) => outcome.result)).toEqual(["brought_over", "brought_over", "brought_over"]);
    expect(await profileOf(old.b)).toMatchObject({ paymentStatus: "card_on_file", stripePaymentMethodId: "pm_olddate", cardLast4: "1018", cardExpMonth: PAST[0], cardExpYear: PAST[1] });
    expect(await profileOf(nodate.b)).toMatchObject({ paymentStatus: "card_on_file", stripePaymentMethodId: "pm_nodate", cardExpMonth: null, cardExpYear: null });
    const after = await api.checkCards();
    const onFile = after.rows.find((item: any) => item.bookingId === old.b)!;
    expect(onFile).toMatchObject({ status: "on_file", expiryPassed: true, card: { last4: "1018" } });
    expect(onFile.reason).toContain("has passed; Stripe may still charge it.");
    expect(stripeWrites()).toEqual([]);
    expect(network.calls).toEqual([]);

    // Charging it: Stripe decides. Approved → a normal hold; a real decline → recorded as failed, nothing held or charged.
    await api.setBilling({ inLeadflow: true, confirmed: true });
    const pay = await payments();
    const [, visit2, visit3] = await visitsOf(old.b);
    const held = await pay.visits.preauthorize({ bookingId: old.b, jobId: visit2.id, expectedAmountCents: visit2.jobTotalCents, confirmed: true });
    expect(held.status).toBe("authorized");
    expect(fake.state.calls.filter(call => call.op === "paymentIntents.create").at(-1)!.args[0]).toMatchObject({ payment_method: "pm_olddate", customer: "cus_olddate" });
    await pay.visits.release({ bookingId: old.b, paymentId: held.id, confirmed: true });
    fake.state.nextCreate = () => Object.assign(new Error("Your card has expired."), { statusCode: 402, type: "StripeCardError", code: "expired_card" });
    const declined = await pay.visits.preauthorize({ bookingId: old.b, jobId: visit3.id, expectedAmountCents: visit3.jobTotalCents, confirmed: true });
    expect(declined).toMatchObject({ status: "failed" });
    expect((await pay.visits.forBooking({ bookingId: old.b })).visits.find((v: any) => v.jobId === visit3.id)?.payment).toMatchObject({ status: "failed" });
    expect(fake.state.calls.filter(call => call.op === "paymentIntents.capture")).toHaveLength(0);
    expect(network.calls).toEqual([]);
    await api.setBilling({ inLeadflow: false, confirmed: true });

    // Undo still works for a brought-over old-date card that was never charged.
    expect((await api.undoCards({ bookingIds: [nodate.b], confirmed: true }))[0].result).toBe("undone");
    expect((await profileOf(nodate.b)).paymentStatus).toBe("not_started");
  });

  it("Bring over: the ready card becomes the booking's card on file (nothing charged, nothing sent); undo puts everything back exactly", async () => {
    const c = await migratedCustomer("cus_bring");
    fake.state.customers.set("cus_bring", { id: "cus_bring", invoice_settings: { default_payment_method: "pm_bring" } }); card("pm_bring", "cus_bring", "4343", FUTURE);
    const visitsBefore = await visitsOf(c.b), bookingBefore = await bookingOf(c.b), profileBefore = await profileOf(c.b);
    const funnelBefore = (await db.select().from(bookingFunnelRecords).where(eq(bookingFunnelRecords.bookingId, c.b)))[0];
    const api = await migration();
    const [outcome] = await api.bringOverCards({ bookingIds: [c.b], confirmed: true });
    expect(outcome).toMatchObject({ result: "brought_over", last4: "4343" });
    expect(await profileOf(c.b)).toMatchObject({ paymentStatus: "card_on_file", stripeCustomerId: "cus_bring", stripePaymentMethodId: "pm_bring", cardLast4: "4343", consentVersion: "launch27_existing_card" });
    expect((await bookingOf(c.b)).paymentStatus).toBe("card_on_file");
    for (const visit of await visitsOf(c.b)) expect(visit).toMatchObject({ hasStripeCard: 1, paymentLast4: "4343" });
    expect(stripeWrites()).toEqual([]);
    expect(network.calls).toEqual([]);
    // A second press does nothing more (the booking already has a card).
    expect((await api.bringOverCards({ bookingIds: [c.b], confirmed: true }))[0].result).toBe("skipped");
    // Undo restores the booking, profile, funnel record and every visit's card fields exactly.
    expect((await api.undoCards({ bookingIds: [c.b], confirmed: true }))[0].result).toBe("undone");
    const strip = (row: any) => { const { updatedAt, version, ...rest } = row; return rest; };
    expect(strip(await profileOf(c.b))).toEqual(strip(profileBefore));
    expect(strip(await bookingOf(c.b))).toEqual(strip(bookingBefore));
    expect(strip((await db.select().from(bookingFunnelRecords).where(eq(bookingFunnelRecords.bookingId, c.b)))[0])).toEqual(strip(funnelBefore));
    expect((await visitsOf(c.b)).map(strip)).toEqual(visitsBefore.map(strip));
    expect((await api.undoCards({ bookingIds: [c.b], confirmed: true }))[0].result).toBe("already_undone");
    // ...so the booking migration's own undo still works afterwards.
    const undone = await api.undo({ bookingIds: [c.b] });
    expect(undone[0].result).toBe("undone");
  });

  it("While billed through Launch27, LeadFlow refuses every new hold or charge (booking and appointment); after the switch it allows them", async () => {
    const c = await migratedCustomer("cus_switch");
    fake.state.customers.set("cus_switch", { id: "cus_switch", invoice_settings: { default_payment_method: "pm_switch" } }); card("pm_switch", "cus_switch", "5555", FUTURE);
    const api = await migration();
    await api.bringOverCards({ bookingIds: [c.b], confirmed: true });
    const pay = await payments();
    const visit2 = (await visitsOf(c.b))[1];
    // The booking's own buttons take no new payment at all since Phase 1 (owner, 2026-12-07).
    await expect(pay.placeHold({ bookingId: c.b, confirmed: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(pay.chargeSavedCard({ bookingId: c.b, confirmed: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(pay.visits.preauthorize({ bookingId: c.b, jobId: visit2.id, expectedAmountCents: visit2.jobTotalCents, confirmed: true })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(stripeWrites()).toEqual([]);
    expect((await (await bookingsApi()).get({ id: c.b } as any)).billedThroughLaunch27).toBe(true);
    expect((await pay.visits.forBooking({ bookingId: c.b })).billedThroughLaunch27).toBe(true);

    expect((await api.setBilling({ inLeadflow: true, confirmed: true })).on).toBe(true);
    expect((await (await bookingsApi()).get({ id: c.b } as any)).billedThroughLaunch27).toBe(false);
    const hold = await pay.visits.preauthorize({ bookingId: c.b, jobId: visit2.id, expectedAmountCents: visit2.jobTotalCents, confirmed: true });
    expect(hold.status).toBe("authorized");
    await pay.visits.release({ bookingId: c.b, paymentId: hold.id, confirmed: true });
    // Switching back refuses new holds again; nothing else changes.
    expect((await api.setBilling({ inLeadflow: false, confirmed: true })).on).toBe(false);
    await expect(pay.visits.preauthorize({ bookingId: c.b, jobId: visit2.id, expectedAmountCents: visit2.jobTotalCents, confirmed: true })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await api.setBilling({ inLeadflow: true, confirmed: true });
  });

  it("Per appointment: pre-authorize at the appointment's price → charge; one at a time; invoices and the booking's status untouched; the first appointment works the same", async () => {
    const c = await migratedCustomer("cus_visit");
    fake.state.customers.set("cus_visit", { id: "cus_visit", invoice_settings: { default_payment_method: "pm_visit" } }); card("pm_visit", "cus_visit", "6666", FUTURE);
    const api = await migration();
    await api.bringOverCards({ bookingIds: [c.b], confirmed: true });
    await api.setBilling({ inLeadflow: true, confirmed: true });
    const pay = await payments();
    const [first, second, third] = await visitsOf(c.b);
    const bookingBefore = await bookingOf(c.b), profileBefore = await profileOf(c.b);

    await expect(pay.visits.preauthorize({ bookingId: c.b, jobId: second.id, expectedAmountCents: second.jobTotalCents + 1, confirmed: true })).rejects.toMatchObject({ code: "CONFLICT" });
    const held = await pay.visits.preauthorize({ bookingId: c.b, jobId: second.id, expectedAmountCents: second.jobTotalCents, confirmed: true });
    expect(held.status).toBe("authorized");
    const [create] = fake.state.calls.filter(call => call.op === "paymentIntents.create");
    const params = create.args[0] as any;
    expect(params).toMatchObject({ amount: 18000, customer: "cus_visit", payment_method: "pm_visit", capture_method: "manual", off_session: true });
    // Never the booking-payment metadata, so Stripe notifications can't touch the booking.
    expect(params.metadata).not.toHaveProperty("bookingId");
    expect(params.metadata).not.toHaveProperty("bookingPaymentProfileId");
    expect(params.metadata).not.toHaveProperty("leadflowAuthorizationAttempt");
    await expect(pay.visits.preauthorize({ bookingId: c.b, jobId: second.id, expectedAmountCents: second.jobTotalCents, confirmed: true })).rejects.toMatchObject({ code: "CONFLICT" });

    // The invoice screen won't offer this appointment while it has a card hold.
    const { MysqlInvoiceRepository } = await import("./payableInvoiceRepository");
    const invoices = new MysqlInvoiceRepository(async () => pool as any);
    const lookup = await invoices.contactServices(c.phone, "", addDays(today(), 1), addDays(today(), 20));
    const serviceOf = (jobId: number) => lookup.services.find(service => service.occurrenceKey === `job:${jobId}`);
    expect(serviceOf(second.id)).toMatchObject({ eligible: false });
    expect(serviceOf(second.id)?.reason).toContain("pre-authorization");

    // The day list shows that appointment's own hold (the first visit shows none of it).
    const dayRow = async (jobId: number, date: string) => (await (await bookingsApi()).dayAppointments({ date })).appointments.find((a: any) => a.jobId === jobId);
    expect((await dayRow(second.id, second.jobDate))?.payment).toEqual({ status: "authorized", amountCents: 18000 });
    expect((await dayRow(first.id, first.jobDate))?.payment).toBeNull();
    expect((await dayRow(third.id, third.jobDate))?.payment).toBeNull();

    // Charge at the appointment's price.
    const charged = await pay.visits.charge({ bookingId: c.b, paymentId: held.id, expectedAmountCents: 18000, confirmed: true });
    expect(charged.status).toBe("captured");
    expect((await dayRow(second.id, second.jobDate))?.payment).toEqual({ status: "captured", amountCents: 18000 });
    expect(fake.state.calls.filter(call => call.op === "paymentIntents.capture")).toHaveLength(1);
    const afterCharge = await invoices.contactServices(c.phone, "", addDays(today(), 1), addDays(today(), 20));
    expect(afterCharge.services.find(service => service.occurrenceKey === `job:${second.id}`)).toMatchObject({ eligible: false, paidCents: 18000, paymentSource: "stripe" });
    // The booking and its card profile are exactly as before (per-appointment payments are separate).
    expect((await bookingOf(c.b)).paymentStatus).toBe(bookingBefore.paymentStatus);
    expect((await profileOf(c.b)).paymentStatus).toBe(profileBefore.paymentStatus);
    const view = await pay.visits.forBooking({ bookingId: c.b });
    expect(view.visits.find((v: any) => v.jobId === second.id)?.payment).toMatchObject({ status: "captured", amountCents: 18000 });
    // A charged appointment's card can't be undone.
    expect((await api.undoCards({ bookingIds: [c.b], confirmed: true }))[0].result).toBe("refused");

    // Release a hold on another appointment.
    const held3 = await pay.visits.preauthorize({ bookingId: c.b, jobId: third.id, expectedAmountCents: third.jobTotalCents, confirmed: true });
    expect((await pay.visits.release({ bookingId: c.b, paymentId: held3.id, confirmed: true })).status).toBe("cancelled");
    expect((await pay.visits.forBooking({ bookingId: c.b })).visits.find((v: any) => v.jobId === third.id)?.payment?.status).toBe("cancelled");
    // The first appointment works the same way (owner, 2026-12-07).
    const held1 = await pay.visits.preauthorize({ bookingId: c.b, jobId: first.id, expectedAmountCents: first.jobTotalCents, confirmed: true });
    expect(held1.status).toBe("authorized");
    expect((await pay.visits.release({ bookingId: c.b, paymentId: held1.id, confirmed: true })).status).toBe("cancelled");
    expect(network.calls).toEqual([]);
  });

  it("An appointment already on an invoice, or marked paid, is refused; an unclear Stripe answer stays pending and Check again never places a second hold", async () => {
    const c = await migratedCustomer("cus_safe");
    fake.state.customers.set("cus_safe", { id: "cus_safe", invoice_settings: { default_payment_method: "pm_safe" } }); card("pm_safe", "cus_safe", "7070", FUTURE);
    await (await migration()).bringOverCards({ bookingIds: [c.b], confirmed: true });
    await (await migration()).setBilling({ inLeadflow: true, confirmed: true });
    const pay = await payments();
    const [, second, third] = await visitsOf(c.b);
    await pool.query("INSERT INTO payable_invoices (id, accountId, status) VALUES (9001, 0, 'open')");
    await pool.query("INSERT INTO payable_invoice_lines (invoiceId, sourceServiceId, occurrenceKey, serviceDate, description, address, amountCents) VALUES (9001, ?, ?, ?, 'x', 'x', 18000)", [`job:${second.id}`, `job:${second.id}`, second.jobDate]);
    await expect(pay.visits.preauthorize({ bookingId: c.b, jobId: second.id, expectedAmountCents: 18000, confirmed: true })).rejects.toMatchObject({ code: "CONFLICT" });
    await pool.query("INSERT INTO payable_invoice_manual_payments VALUES (?, ?, 0, ?, 18000, '00000000-0000-4000-8000-000000000001', REPEAT('a',64), REPEAT('b',64), 7, 1)", [`job:${third.id}`, `job:${third.id}`, third.jobDate]);
    await expect(pay.visits.preauthorize({ bookingId: c.b, jobId: third.id, expectedAmountCents: 18000, confirmed: true })).rejects.toMatchObject({ code: "CONFLICT" });
    await pool.query("DELETE FROM payable_invoice_manual_payments");

    // Network drop after Stripe placed the hold: LeadFlow can't tell, keeps it pending.
    fake.state.nextCreate = () => null;
    const realCreate = fake.stripe.paymentIntents.create;
    let dropped = false;
    fake.stripe.paymentIntents.create = (async (params: any, options: any) => { const intent = await realCreate(params, options); if (!dropped) { dropped = true; throw Object.assign(new Error("socket hang up"), { type: "StripeConnectionError" }); } return intent; }) as never;
    try {
      const pending = await pay.visits.preauthorize({ bookingId: c.b, jobId: third.id, expectedAmountCents: 18000, confirmed: true });
      expect(pending.status).toBe("pending_card");
      await expect(pay.visits.preauthorize({ bookingId: c.b, jobId: third.id, expectedAmountCents: 18000, confirmed: true })).rejects.toMatchObject({ code: "CONFLICT" });
      const checked = await pay.visits.checkAgain({ bookingId: c.b, paymentId: pending.id });
      expect(checked.status).toBe("authorized");
      // Exactly one hold exists in (fake) Stripe for this appointment.
      expect([...fake.state.intents.values()].filter(intent => intent.metadata?.visitJobId === String(third.id))).toHaveLength(1);
    } finally { fake.stripe.paymentIntents.create = realCreate; }

    // A cancelled appointment with a hold is flagged to staff on cancellation; nothing is released automatically.
    const preview = await (await bookingsApi()).cancellationPreview({ bookingId: c.b, jobId: third.id });
    expect(JSON.stringify(preview)).toContain("A card hold exists for a cancelled appointment");
    expect(fake.state.calls.filter(call => call.op === "paymentIntents.cancel")).toHaveLength(0);
  });

  it("Review fixes: holds stay releasable, Check again re-checks before repeating, Payments-page holds count, exact undo", async () => {
    const c = await migratedCustomer("cus_review");
    fake.state.customers.set("cus_review", { id: "cus_review", invoice_settings: { default_payment_method: "pm_review" } }); card("pm_review", "cus_review", "8181", FUTURE);
    // A consent note on the untouched payment record comes back exactly after undo.
    await db.update(bookingPaymentProfiles).set({ consentVersion: "old_v1", consentText: "Earlier consent (fictional)", consentAcceptedAt: 1_700_000_000_000 } as any).where(eq(bookingPaymentProfiles.bookingId, c.b));
    const api = await migration();
    await api.bringOverCards({ bookingIds: [c.b], confirmed: true });
    expect((await api.undoCards({ bookingIds: [c.b], confirmed: true }))[0].result).toBe("undone");
    expect(await profileOf(c.b)).toMatchObject({ paymentStatus: "not_started", consentVersion: "old_v1", consentText: "Earlier consent (fictional)", consentAcceptedAt: 1_700_000_000_000 });
    await api.bringOverCards({ bookingIds: [c.b], confirmed: true });
    await api.setBilling({ inLeadflow: true, confirmed: true });
    const pay = await payments();
    const [, second, third] = await visitsOf(c.b);

    // Stripe leaves a payment waiting (bank wants confirmation): it stays pending but can be released, and a new hold is then allowed.
    fake.state.nextCreate = () => ({ status: "requires_action" });
    const waiting = await pay.visits.preauthorize({ bookingId: c.b, jobId: second.id, expectedAmountCents: 18000, confirmed: true });
    expect(waiting.status).toBe("pending_card");
    expect((await pay.visits.forBooking({ bookingId: c.b })).visits.find((v: any) => v.jobId === second.id)?.payment).toMatchObject({ status: "pending_card", releasable: true });
    expect((await pay.visits.release({ bookingId: c.b, paymentId: waiting.id, confirmed: true })).status).toBe("cancelled");
    const held = await pay.visits.preauthorize({ bookingId: c.b, jobId: second.id, expectedAmountCents: 18000, confirmed: true });
    expect(held.status).toBe("authorized");

    // The booking's card changes later: the hold is still listed with Release (the screen keeps showing it).
    await db.update(bookingPaymentProfiles).set({ paymentStatus: "failed" } as any).where(eq(bookingPaymentProfiles.bookingId, c.b));
    const view = await pay.visits.forBooking({ bookingId: c.b });
    // Since Phase 1 (owner, 2026-12-07) the card still shows, and Pre-authorize first runs the existing "Try again after a
    // decline" check (as the booking's Place hold did): with no decline at Stripe it refuses and places nothing.
    expect(view.card).toEqual({ brand: "visa", last4: "8181" });
    const createsBefore = fake.state.calls.filter(call => call.op === "paymentIntents.create").length;
    await expect(pay.visits.preauthorize({ bookingId: c.b, jobId: third.id, expectedAmountCents: 18000, confirmed: true })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(fake.state.calls.filter(call => call.op === "paymentIntents.create")).toHaveLength(createsBefore);
    expect(view.visits.find((v: any) => v.jobId === second.id)?.payment).toMatchObject({ status: "authorized", releasable: true });
    expect((await pay.visits.release({ bookingId: c.b, paymentId: held.id, confirmed: true })).status).toBe("cancelled");
    await db.update(bookingPaymentProfiles).set({ paymentStatus: "card_on_file" } as any).where(eq(bookingPaymentProfiles.bookingId, c.b));

    // The Payments page can't charge an appointment hold (price, switch and invoices are checked only in the booking).
    const again = await pay.visits.preauthorize({ bookingId: c.b, jobId: second.id, expectedAmountCents: 18000, confirmed: true });
    const stripeApi = (await import("./stripeRouter")).stripeRouter.createCaller(ctx);
    await expect(stripeApi.capturePayment({ authorizationId: again.id })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(fake.state.calls.filter(call => call.op === "paymentIntents.capture")).toHaveLength(0);
    await pay.visits.release({ bookingId: c.b, paymentId: again.id, confirmed: true });

    // A hold placed on the Payments page for this appointment's Day Board copy blocks a second hold here.
    await pool.query("INSERT INTO cleaner_jobs (completedJobId, cleanerProfileId, cleanerName, jobDate, bookingId) VALUES (0, 0, 'Fictional Cleaner', ?, ?)", [third.jobDate, -third.id]);
    const [[mirror]] = await pool.query("SELECT id FROM cleaner_jobs WHERE bookingId = ?", [-third.id]) as any;
    await pool.query("INSERT INTO payment_authorizations (cleanerJobId, customerPhone, stripeCustomerId, stripePaymentMethodId, amountCents, currency, operation, status, createdBy) VALUES (?, ?, 'cus_review', 'pm_review', 18000, 'usd', 'authorization', 'authorized', 'Payments page')", [mirror.id, c.phone]);
    await expect(pay.visits.preauthorize({ bookingId: c.b, jobId: third.id, expectedAmountCents: 18000, confirmed: true })).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("Payments page") });
    await pool.query("DELETE FROM payment_authorizations WHERE cleanerJobId = ? AND createdBy = 'Payments page'", [mirror.id]);

    // Unclear answer, then billing is switched back to Launch27: Check again does NOT repeat the request (it only searches Stripe).
    const realCreate = fake.stripe.paymentIntents.create;
    fake.stripe.paymentIntents.create = (async () => { throw Object.assign(new Error("socket hang up"), { type: "StripeConnectionError" }); }) as never;
    let pending: any;
    try { pending = await pay.visits.preauthorize({ bookingId: c.b, jobId: third.id, expectedAmountCents: 18000, confirmed: true }); }
    finally { fake.stripe.paymentIntents.create = realCreate; }
    expect(pending.status).toBe("pending_card");
    await api.setBilling({ inLeadflow: false, confirmed: true });
    fake.state.calls.length = 0;
    const checked = await pay.visits.checkAgain({ bookingId: c.b, paymentId: pending.id });
    expect(checked.status).toBe("pending_card");
    expect(fake.state.calls.map(call => call.op)).toEqual(["paymentIntents.search"]);
    expect(JSON.stringify((fake.state.calls[0].args[0] as any).query)).toContain(`visitJobId']:'${third.id}'`);
    await api.setBilling({ inLeadflow: true, confirmed: true });
    // Back on LeadFlow billing, Check again repeats the identical request once and the hold is recorded.
    expect((await pay.visits.checkAgain({ bookingId: c.b, paymentId: pending.id })).status).toBe("authorized");
    expect(network.calls).toEqual([]);
  });

  it("Owner, 2026-12-11: the price rose above the hold → Charge takes the full new price, then releases the hold; a decline keeps the hold; never charged twice", async () => {
    const c = await migratedCustomer("cus_rise");
    fake.state.customers.set("cus_rise", { id: "cus_rise", invoice_settings: { default_payment_method: "pm_rise" } }); card("pm_rise", "cus_rise", "9711", FUTURE);
    await (await migration()).bringOverCards({ bookingIds: [c.b], confirmed: true });
    await (await migration()).setBilling({ inLeadflow: true, confirmed: true });
    const pay = await payments();
    const [first, second, third] = await visitsOf(c.b);
    const priceTo = async (jobId: number, cents: number) => db.update(leadflowJobs).set({ jobTotalCents: cents } as any).where(eq(leadflowJobs.id, jobId));
    const shown = async (jobId: number) => (await pay.visits.forBooking({ bookingId: c.b })).visits.find((v: any) => v.jobId === jobId)!;
    const rowsFor = async (jobId: number) => (await db.select().from(paymentAuthorizations)).filter((row: any) => row.notes?.includes(`"jobId":${jobId},`) || row.notes?.endsWith(`"jobId":${jobId}}`));
    const dayRow = async (jobId: number, date: string) => (await (await bookingsApi()).dayAppointments({ date })).appointments.find((a: any) => a.jobId === jobId);
    const charges = () => [...fake.state.intents.values()].filter(intent => intent.status === "succeeded");

    // 1. Held at $180, the price became $240 (Heather's case): one press charges $240 and releases the $180 hold.
    const held = await pay.visits.preauthorize({ bookingId: c.b, jobId: second.id, expectedAmountCents: 18000, confirmed: true });
    await priceTo(second.id, 24000);
    fake.state.calls.length = 0;
    // A stale screen still showing the old price is refused, nothing sent to Stripe.
    await expect(pay.visits.charge({ bookingId: c.b, paymentId: held.id, expectedAmountCents: 18000, confirmed: true })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(stripeWrites()).toEqual([]);
    const charged = await pay.visits.charge({ bookingId: c.b, paymentId: held.id, expectedAmountCents: 24000, confirmed: true });
    expect(charged).toMatchObject({ status: "captured", message: null });
    const [create, cancel] = stripeWrites();
    expect(create.op).toBe("paymentIntents.create");
    expect(create.args[0]).toMatchObject({ amount: 24000, customer: "cus_rise", payment_method: "pm_rise", capture_method: "automatic", confirm: true, off_session: true });
    expect((create.args[0] as any).metadata).toMatchObject({ source: "leadflow_visit", visitJobId: String(second.id), replacesVisitPaymentId: String(held.id), operation: "visit_price_rise_charge" });
    expect((create.args[0] as any).metadata).not.toHaveProperty("bookingId");
    expect((create.args[1] as any).idempotencyKey).toMatch(new RegExp(`^leadflow:visit:${second.id}:price-rise-charge:a\\d+$`));
    expect(cancel).toMatchObject({ op: "paymentIntents.cancel", args: [fake.state.intents.get((await rowsFor(second.id)).find((r: any) => r.id === held.id)!.stripePaymentIntentId!).id] });
    expect(stripeWrites().filter(call => call.op === "paymentIntents.capture")).toEqual([]);
    expect(stripeWrites()).toHaveLength(2);
    const rows2 = await rowsFor(second.id);
    expect(rows2.map((r: any) => [r.status, r.amountCents]).sort()).toEqual([["cancelled", 18000], ["captured", 24000]]);
    expect(rows2.find((r: any) => r.status === "cancelled").errorMessage).toContain("Replaced by a $240.00 charge");
    expect(rows2.every((r: any) => r.bookingPaymentProfileId === null)).toBe(true);
    expect((await shown(second.id))).toMatchObject({ payment: { status: "captured", amountCents: 24000 }, leftoverHold: null });
    expect((await dayRow(second.id, second.jobDate))?.payment).toEqual({ status: "captured", amountCents: 24000 });
    // Invoices see it as paid by card; pressing again never charges twice.
    const { MysqlInvoiceRepository } = await import("./payableInvoiceRepository");
    const lookup = await new MysqlInvoiceRepository(async () => pool as any).contactServices(c.phone, "", addDays(today(), 1), addDays(today(), 20));
    expect(lookup.services.find(service => service.occurrenceKey === `job:${second.id}`)).toMatchObject({ eligible: false, paymentSource: "stripe" });
    await expect(pay.visits.charge({ bookingId: c.b, paymentId: held.id, expectedAmountCents: 24000, confirmed: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(pay.visits.preauthorize({ bookingId: c.b, jobId: second.id, expectedAmountCents: 24000, confirmed: true })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(charges().filter(intent => intent.metadata?.visitJobId === String(second.id))).toHaveLength(1);

    // 2. Declined: the $180 hold stays, says why, and can still be charged later.
    const held3 = await pay.visits.preauthorize({ bookingId: c.b, jobId: third.id, expectedAmountCents: 18000, confirmed: true });
    await priceTo(third.id, 20500);
    fake.state.calls.length = 0;
    fake.state.nextCreate = () => Object.assign(new Error("Your card was declined."), { statusCode: 402, type: "StripeCardError" });
    const declined = await pay.visits.charge({ bookingId: c.b, paymentId: held3.id, expectedAmountCents: 20500, confirmed: true });
    expect(declined.status).toBe("failed");
    expect(declined.message).toBe("Charging $205.00 failed: Your card was declined. The $180.00 pre-authorization is still in place.");
    expect(declined.message).toContain("The $180.00 pre-authorization is still in place.");
    expect(stripeWrites().map(call => call.op)).toEqual(["paymentIntents.create"]);
    const afterDecline = await shown(third.id);
    expect(afterDecline.payment).toMatchObject({ id: held3.id, status: "authorized", amountCents: 18000, releasable: true });
    expect(afterDecline.payment!.error).toBe("Charging $205.00 failed: Your card was declined. This hold is still in place.");
    expect((await dayRow(third.id, third.jobDate))?.payment).toEqual({ status: "authorized", amountCents: 18000 });
    expect((await pay.visits.charge({ bookingId: c.b, paymentId: held3.id, expectedAmountCents: 20500, confirmed: true })).status).toBe("captured");
    expect((await shown(third.id)).payment).toMatchObject({ status: "captured", amountCents: 20500 });

    // 3. Charged, but Stripe couldn't release the hold: shown with its own Release, and never charged too.
    const held1 = await pay.visits.preauthorize({ bookingId: c.b, jobId: first.id, expectedAmountCents: first.jobTotalCents, confirmed: true });
    await priceTo(first.id, first.jobTotalCents + 3000);
    const realCancel = fake.stripe.paymentIntents.cancel;
    fake.stripe.paymentIntents.cancel = (async () => { throw Object.assign(new Error("Stripe is down"), { statusCode: 500 }); }) as never;
    try {
      const out = await pay.visits.charge({ bookingId: c.b, paymentId: held1.id, expectedAmountCents: first.jobTotalCents + 3000, confirmed: true });
      expect(out.status).toBe("captured");
      expect(out.message).toContain("couldn't be released; press Release on it");
    } finally { fake.stripe.paymentIntents.cancel = realCancel; }
    expect(await shown(first.id)).toMatchObject({ payment: { status: "captured" }, leftoverHold: { id: held1.id, amountCents: first.jobTotalCents } });
    await expect(pay.visits.charge({ bookingId: c.b, paymentId: held1.id, expectedAmountCents: first.jobTotalCents + 3000, confirmed: true })).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("already charged") });
    expect((await pay.visits.release({ bookingId: c.b, paymentId: held1.id, confirmed: true })).status).toBe("cancelled");
    expect((await shown(first.id)).leftoverHold).toBeNull();
    expect(network.calls).toEqual([]);
  });

  it("Owner, 2026-12-11: a price-rise charge whose answer was lost stays pending, blocks a second charge, and Check again finishes it once (hold released)", async () => {
    const c = await migratedCustomer("cus_rise2");
    fake.state.customers.set("cus_rise2", { id: "cus_rise2", invoice_settings: { default_payment_method: "pm_rise2" } }); card("pm_rise2", "cus_rise2", "9712", FUTURE);
    await (await migration()).bringOverCards({ bookingIds: [c.b], confirmed: true });
    await (await migration()).setBilling({ inLeadflow: true, confirmed: true });
    const pay = await payments();
    const [, second] = await visitsOf(c.b);
    const held = await pay.visits.preauthorize({ bookingId: c.b, jobId: second.id, expectedAmountCents: 18000, confirmed: true });
    await db.update(leadflowJobs).set({ jobTotalCents: 33400 } as any).where(eq(leadflowJobs.id, second.id));
    const realCreate = fake.stripe.paymentIntents.create;
    let dropped = false;
    fake.stripe.paymentIntents.create = (async (params: any, options: any) => { const intent = await realCreate(params, options); if (!dropped) { dropped = true; throw Object.assign(new Error("socket hang up"), { type: "StripeConnectionError" }); } return intent; }) as never;
    try {
      const pending = await pay.visits.charge({ bookingId: c.b, paymentId: held.id, expectedAmountCents: 33400, confirmed: true });
      expect(pending.status).toBe("pending_card");
      expect(pending.message).toContain("can't be charged twice");
      const view = (await pay.visits.forBooking({ bookingId: c.b })).visits.find((v: any) => v.jobId === second.id)!;
      expect(view.payment).toMatchObject({ id: pending.id, status: "pending_card", amountCents: 33400 });
      // The hold can't be charged meanwhile.
      await expect(pay.visits.charge({ bookingId: c.b, paymentId: held.id, expectedAmountCents: 33400, confirmed: true })).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("in progress") });
      fake.state.calls.length = 0;
      const checked = await pay.visits.checkAgain({ bookingId: c.b, paymentId: pending.id });
      expect(checked.status).toBe("captured");
      // The identical request with the same key (Stripe answers with the first charge), then the hold released.
      expect(stripeWrites().map(call => call.op)).toEqual(["paymentIntents.create", "paymentIntents.cancel"]);
    } finally { fake.stripe.paymentIntents.create = realCreate; }
    expect([...fake.state.intents.values()].filter(intent => intent.metadata?.visitJobId === String(second.id) && intent.status === "succeeded")).toHaveLength(1);
    const view = (await pay.visits.forBooking({ bookingId: c.b })).visits.find((v: any) => v.jobId === second.id)!;
    expect(view).toMatchObject({ payment: { status: "captured", amountCents: 33400 }, leftoverHold: null });
    expect(network.calls).toEqual([]);
  });

  it("Records who switched billing and every brought-over card (Settings history)", async () => {
    const rows = await db.select().from(opsChatMessages).where(eq(opsChatMessages.channel, "launch27_migration"));
    expect(rows.some((row: any) => row.quickAction === "launch27_billing_switch" && /switched to LeadFlow by Jane Office/.test(row.body))).toBe(true);
    expect(rows.some((row: any) => row.quickAction === "launch27_card_link" && /Nothing was charged/.test(row.body))).toBe(true);
    // No per-appointment record ever reached the booking-level hold lookups.
    expect((await db.select().from(paymentAuthorizations)).filter((row: any) => row.notes?.startsWith('{"kind":"native_visit"')).every((row: any) => row.bookingPaymentProfileId === null)).toBe(true);
  });
});
