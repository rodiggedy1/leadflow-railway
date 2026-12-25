// Booking payment link (owner-approved 2026-12-03), through the real procedures.
// Real local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1), invented data, a FAKE Stripe (no network), nothing sent.
// Skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { bookingFunnelRecords, bookingPaymentProfiles, bookings, cardAuthTokens, leadflowJobs, paymentAuthorizations, schedulingTeams, stripeCustomers } from "../drizzle/schema";
import type { Launch27Booking } from "./launch27";
import { getEasternBusinessDate } from "./leadflowJobsService";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";

const fake = vi.hoisted(() => {
  const state = { calls: [] as Array<{ op: string; args: unknown[] }>, customers: new Map<string, any>(), methods: new Map<string, any>(), intents: new Map<string, any>(),
    byKey: new Map<string, any>(), seq: 0 };
  const missing = () => Object.assign(new Error("No such object"), { statusCode: 404 });
  const stripe = {
    customers: {
      retrieve: async (id: string) => { state.calls.push({ op: "customers.retrieve", args: [id] }); const c = state.customers.get(id); if (!c) throw missing(); return c; },
      create: async (params: any, options: { idempotencyKey: string }) => {
        state.calls.push({ op: "customers.create", args: [params, options] });
        if (state.byKey.has(options.idempotencyKey)) return state.byKey.get(options.idempotencyKey);
        const customer = { id: `cus_link_${++state.seq}`, ...params }; state.customers.set(customer.id, customer); state.byKey.set(options.idempotencyKey, customer); return customer;
      },
    },
    setupIntents: {
      create: async (params: any, options: { idempotencyKey: string }) => {
        state.calls.push({ op: "setupIntents.create", args: [params, options] });
        if (state.byKey.has(options.idempotencyKey)) return state.byKey.get(options.idempotencyKey);
        const intent = { id: `seti_fake_${++state.seq}`, client_secret: `seti_secret_${state.seq}`, status: "requires_payment_method", customer: params.customer, payment_method: null, metadata: params.metadata };
        state.intents.set(intent.id, intent); state.byKey.set(options.idempotencyKey, intent); return intent;
      },
      list: async (params: { customer: string; payment_method: string }) => { state.calls.push({ op: "setupIntents.list", args: [params] });
        return { data: [...state.intents.values()].filter(i => i.customer === params.customer && i.payment_method === params.payment_method) }; },
    },
    paymentMethods: { retrieve: async (id: string) => { state.calls.push({ op: "paymentMethods.retrieve", args: [id] }); const m = state.methods.get(id); if (!m) throw missing(); return m; } },
  };
  /** What Stripe does when the customer finishes the card form or the Apple Pay / Google Pay sheet. */
  const succeed = (clientSecret: string, pm: string, last4: string, wallet?: string) => {
    const intent = [...state.intents.values()].find(i => i.client_secret === clientSecret)!;
    intent.status = "succeeded"; intent.payment_method = pm;
    state.methods.set(pm, { id: pm, type: "card", customer: intent.customer, card: { brand: "visa", last4, exp_month: 12, exp_year: new Date().getFullYear() + 3, wallet: wallet ? { type: wallet } : null } });
    return intent;
  };
  return { state, stripe, succeed };
});
vi.mock("./stripeClient", () => ({ getStripeClient: () => fake.stripe }));
const network = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock("./openphone", async importOriginal => ({ ...(await importOriginal<object>()), sendSms: async (...args: unknown[]) => { network.calls.push(args); return { success: true }; } }));
vi.mock("./_core/agentAuth", async importOriginal => ({ ...(await importOriginal<object>()),
  getAgentFromRequest: async () => ({ agentId: 7, agentName: "Jane Office (fictional)", agentEmail: "jane@example.invalid", isAdmin: true }) }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, seq = 0, phoneSeq = 500;
const L27_TEAM = { id: 880901, title: "L27 Link Team", share: 50, bgColor: "#888" };
const ctx = { req: { headers: {}, originalUrl: "/test" }, res: {} } as any;
const newPhone = () => `+1302558${String(++phoneSeq).padStart(4, "0")}`;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = () => getEasternBusinessDate();
const iso = (date: string, time: string) => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
const profileOf = async (bookingId: number) => (await db.select().from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, bookingId)))[0];
const bookingOf = async (id: number) => (await db.select().from(bookings).where(eq(bookings.id, id)))[0];
const visitsOf = async (bookingId: number) => db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId));
const linkApi = async () => (await import("./bookingPaymentLinkRouter")).bookingPaymentLinkRouter.createCaller(ctx);
const legacyApi = async () => (await import("./stripeRouter")).stripeRouter.createCaller(ctx);
const migration = async () => (await import("./launch27MigrationRouter")).launch27MigrationRouter.createCaller(ctx);
const stripeWrites = () => fake.state.calls.filter(call => !/retrieve|list/.test(call.op));

/** A customer migrated from Launch27 (visits at +2, +9 and +16 days, $180 each), with no card in LeadFlow. */
async function booking() {
  const n = ++seq, phone = newPhone(), name = `Lina Link${n}`;
  const M = await import("./launch27MigrationService");
  const window = M.migrationWindow({ days: 60 }, today());
  const rows: Launch27Booking[] = [2, 9, 16].map(offset => ({ id: 9_900_000 + (++seq), phone, firstName: name, lastName: "Fictional", fullName: `${name} Fictional`, email: `lina${n}@example.invalid`,
    serviceDate: iso(addDays(today(), offset), "10:00"), frequency: "Weekly", address: `${n} Link Ave, Testville, DE 19901`, city: "", state: "", zip: "",
    totalRevenue: 180, baseRevenue: 180, bookingStatus: "assigned", completed: false, teams: [L27_TEAM], serviceNames: ["2 bedrooms"], bedrooms: 2, bathrooms: 1, extras: [],
    customerNotes: "", staffNotes: "", requestedTeam: null, hasStripeCard: false, stripeCustomerId: null as never,
    paymentBrand: "", paymentLast4: "", chargesOnHoldCents: 0, chargesOutstandingCents: 0 }));
  const entries = rows.map(row => ({ date: new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(row.serviceDate)), booking: row }));
  const preview = await M.previewLaunch27Migration(db, entries, window, "launch27");
  const schedule = preview.schedules.find((row: any) => row.customerName === `${name} Fictional`)!;
  const out = await M.migrateLaunch27Schedules(db, { entries, window, source: "launch27", actor: { agentId: 7, agentName: "Jane Office (fictional)" }, scheduleKeys: [schedule.key], confirmDuplicates: [] });
  expect(out.outcomes[0].result).toBe("migrated");
  return { b: out.outcomes[0].bookingId!, phone, name: `${name} Fictional`, firstVisit: addDays(today(), 2) };
}

run("Booking payment link", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool); process.env.DATABASE_URL = url;
    await pool.query("CREATE TABLE IF NOT EXISTS leadflow_launch27_visit_notes (launch27BookingId INT NOT NULL PRIMARY KEY, staffNotes TEXT NULL)");
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "booking_funnel_records", "booking_payment_profiles", "booking_notification_deliveries",
      "ops_chat_messages", "scheduling_teams", "cleaner_profiles", "app_settings", "leadflow_launch27_visit_notes", "payment_authorizations", "stripe_customers", "agents",
      "cleaner_jobs", "card_auth_tokens"]) await pool.query(`DELETE FROM \`${table}\``);
    await pool.query("INSERT INTO agents (id, name, email, passwordHash, isActive, isAdmin) VALUES (7, 'Jane Office (fictional)', 'jane@example.invalid', 'x', 1, 1)");
    await db.insert(schedulingTeams).values({ name: "Link Team (fictional)", launch27TeamId: L27_TEAM.id } as any);
    await pool.query("INSERT INTO app_settings (`key`, value, label, fieldType) VALUES ('nativeRecurrenceHorizon', 'true', 't', 'toggle'), ('nativeRecurrenceHorizonLastRun', '', 't', 'text')");
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; fake.state.calls.length = 0; network.calls.length = 0; });

  it("a booking with no card: link, customer page, card saved onto THAT booking; nothing charged, booking status unchanged", async () => {
    const c = await booking();
    const api = await linkApi();
    expect(await api.state({ bookingId: c.b })).toMatchObject({ eligible: true, reason: "no_card", card: null });
    const bookingBefore = await bookingOf(c.b);
    const link = await api.create({ bookingId: c.b });
    expect(link.url).toBe(`https://quote.maidinblack.com/add-payment/${link.token}`);
    expect((await api.create({ bookingId: c.b })).token).toBe(link.token); // pressing again gives the same open link
    expect(stripeWrites()).toEqual([]);
    expect(network.calls).toEqual([]);

    const page = await api.open({ token: link.token });
    expect(page).toMatchObject({ status: "open", reason: "no_card", customerFirstName: "Lina", nextCleaningDate: c.firstVisit, amountCents: 18000 });
    expect(JSON.stringify(page)).not.toMatch(/cus_|pm_|seti_|\+1302/); // no Stripe ids or phone on the public page

    const { clientSecret } = await api.startSetup({ token: link.token });
    const create = fake.state.calls.find(call => call.op === "setupIntents.create")!.args[0] as any;
    expect(create).toMatchObject({ usage: "off_session", payment_method_types: ["card"], metadata: { source: "leadflow_booking_payment_link", bookingPaymentLink: link.token, linkBookingId: String(c.b) } });
    expect(Object.keys(create.metadata)).not.toContain("bookingId");
    expect(Object.keys(create.metadata)).not.toContain("bookingPaymentProfileId");
    expect(stripeWrites().map(call => call.op)).toEqual(["customers.create", "setupIntents.create"]);
    expect(await api.startSetup({ token: link.token })).toEqual({ clientSecret }); // same Stripe setup on a retry

    // Before Stripe says it succeeded, the card is not accepted.
    await expect(api.confirm({ token: link.token, paymentMethodId: "pm_not_yet" })).rejects.toThrow();
    fake.succeed(clientSecret, "pm_link_1", "4242");
    expect(await api.confirm({ token: link.token, paymentMethodId: "pm_link_1" })).toEqual({ cardBrand: "visa", cardLast4: "4242" });

    expect(await profileOf(c.b)).toMatchObject({ paymentStatus: "card_on_file", stripePaymentMethodId: "pm_link_1", cardLast4: "4242", consentVersion: null, consentAcceptedAt: null });
    const after = await bookingOf(c.b);
    expect(after).toMatchObject({ paymentStatus: "card_on_file", status: bookingBefore.status, paymentMethod: "card", firstCleaningTotalCents: bookingBefore.firstCleaningTotalCents });
    for (const visit of await visitsOf(c.b)) expect(visit).toMatchObject({ hasStripeCard: 1, paymentLast4: "4242" });
    expect((await db.select().from(bookingFunnelRecords).where(eq(bookingFunnelRecords.bookingId, c.b)))[0]).toMatchObject({ stripePaymentMethodId: "pm_link_1", paymentLast4: "4242" });
    expect((await db.select().from(stripeCustomers).where(eq(stripeCustomers.phone, c.phone)))[0]).toMatchObject({ stripePaymentMethodId: "pm_link_1" });
    expect(await db.select().from(paymentAuthorizations)).toEqual([]); // nothing charged or held
    expect(network.calls).toEqual([]);

    // Pressing Save again (double tap) is harmless.
    expect(await api.confirm({ token: link.token, paymentMethodId: "pm_link_1" })).toEqual({ cardBrand: "visa", cardLast4: "4242" });
    // Owner, 2026-12-24: the link is never used up. A card Stripe didn't confirm is still refused...
    await expect(api.confirm({ token: link.token, paymentMethodId: "pm_other" })).rejects.toThrow();
    // ...but the same link opens the card form again and a NEW card replaces the old one on THIS booking.
    expect(await api.open({ token: link.token })).toMatchObject({ status: "open", reason: "card_on_file" });
    const second = await api.startSetup({ token: link.token });
    expect(second.clientSecret).not.toBe(clientSecret); // a fresh secure entry, not the finished one
    fake.succeed(second.clientSecret, "pm_link_2", "1111");
    expect(await api.confirm({ token: link.token, paymentMethodId: "pm_link_2" })).toEqual({ cardBrand: "visa", cardLast4: "1111" });
    expect(await profileOf(c.b)).toMatchObject({ paymentStatus: "card_on_file", stripePaymentMethodId: "pm_link_2", cardLast4: "1111" });
    for (const visit of await visitsOf(c.b)) expect(visit).toMatchObject({ hasStripeCard: 1, paymentLast4: "1111" });
    expect(await db.select().from(paymentAuthorizations)).toEqual([]); // still nothing charged or held
    // Owner, 2026-12-08: the link is still offered with a working card, and a fresh one can be made to replace it.
    expect(await api.state({ bookingId: c.b })).toMatchObject({ eligible: true, reason: "card_on_file", card: { last4: "1111" } });
    expect((await api.create({ bookingId: c.b })).token).not.toBe(link.token);
    // Launch27 "Undo" has nothing to undo here (this card wasn't brought over).
    expect((await (await migration()).undoCards({ bookingIds: [c.b], confirmed: true }))[0].result).toBe("refused");
  });

  it("owner, 2026-12-24: a link never expires, and editing the booking's phone doesn't stop it; the card goes on THAT booking", async () => {
    const c = await booking();
    const api = await linkApi();
    const link = await api.create({ bookingId: c.b });
    // 30 days old (past the old 7-day limit) and the booking's phone number was changed since.
    await db.update(cardAuthTokens).set({ expiresAt: Date.now() - 30 * 86_400_000 }).where(eq(cardAuthTokens.token, link.token));
    await db.update(bookings).set({ customerPhone: newPhone() }).where(eq(bookings.id, c.b));
    expect(await api.open({ token: link.token })).toMatchObject({ status: "open", reason: "no_card" });
    // Staff can still send it from Booking CRM (to the booking's current phone).
    expect(await api.send({ bookingId: c.b, token: link.token, message: `Add your card: ${link.url}`, confirmed: true })).toMatchObject({ success: true });
    expect(network.calls).toHaveLength(1);
    const { clientSecret } = await api.startSetup({ token: link.token });
    fake.succeed(clientSecret, "pm_old_link", "5555");
    expect(await api.confirm({ token: link.token, paymentMethodId: "pm_old_link" })).toEqual({ cardBrand: "visa", cardLast4: "5555" });
    expect(await profileOf(c.b)).toMatchObject({ paymentStatus: "card_on_file", stripePaymentMethodId: "pm_old_link", cardLast4: "5555" });
    expect((await bookingOf(c.b)).paymentStatus).toBe("card_on_file");
    expect(await db.select().from(paymentAuthorizations)).toEqual([]); // nothing charged or held
  });

  it("an expired brought-over Launch27 card: replaced, using a NEW LeadFlow Stripe customer (never Launch27's); Apple Pay recorded", async () => {
    const c = await booking();
    await db.update(bookingPaymentProfiles).set({ paymentStatus: "card_on_file", stripeCustomerId: "cus_l27_old", stripePaymentMethodId: "pm_l27_old", cardBrand: "visa", cardLast4: "0001",
      cardExpMonth: 1, cardExpYear: new Date().getFullYear() - 1, consentVersion: "launch27_existing_card" }).where(eq(bookingPaymentProfiles.bookingId, c.b));
    await db.update(bookings).set({ paymentStatus: "card_on_file" }).where(eq(bookings.id, c.b));
    const api = await linkApi();
    expect(await api.state({ bookingId: c.b })).toMatchObject({ eligible: true, reason: "expired", card: { last4: "0001" } });
    const link = await api.create({ bookingId: c.b });
    expect(await api.open({ token: link.token })).toMatchObject({ reason: "expired" });
    const { clientSecret } = await api.startSetup({ token: link.token });
    const customer = (fake.state.calls.find(call => call.op === "setupIntents.create")!.args[0] as any).customer;
    expect(customer).not.toBe("cus_l27_old");
    expect(fake.state.calls.some(call => JSON.stringify(call.args).includes("cus_l27_old"))).toBe(false);
    fake.succeed(clientSecret, "pm_apple_1", "9999", "apple_pay");
    await api.confirm({ token: link.token, paymentMethodId: "pm_apple_1" });
    expect(await profileOf(c.b)).toMatchObject({ stripeCustomerId: customer, stripePaymentMethodId: "pm_apple_1", cardLast4: "9999", paymentStatus: "card_on_file", consentVersion: null });
    expect((await bookingOf(c.b)).paymentMethod).toBe("apple_pay");
  });

  it("a LeadFlow booking that already has its own Stripe customer reuses it", async () => {
    const c = await booking();
    fake.state.customers.set("cus_own", { id: "cus_own" });
    await db.update(bookingPaymentProfiles).set({ stripeCustomerId: "cus_own", consentVersion: "booking-card-on-file-2026-08-30" }).where(eq(bookingPaymentProfiles.bookingId, c.b));
    const api = await linkApi();
    const link = await api.create({ bookingId: c.b });
    await api.startSetup({ token: link.token });
    expect(stripeWrites().map(call => call.op)).toEqual(["setupIntents.create"]);
    expect((stripeWrites()[0].args[0] as any).customer).toBe("cus_own");
  });

  it("a booking marked Check (owner, 2026-12-04): link offered, card saved onto it, it becomes a card booking; nothing charged", async () => {
    const c = await booking();
    await db.update(bookings).set({ paymentMethod: "invoice" }).where(eq(bookings.id, c.b));
    const api = await linkApi();
    expect(await api.state({ bookingId: c.b })).toMatchObject({ eligible: true, reason: "no_card", card: null });
    const bookingBefore = await bookingOf(c.b);
    const link = await api.create({ bookingId: c.b });
    const { clientSecret } = await api.startSetup({ token: link.token });
    fake.succeed(clientSecret, "pm_check_1", "1881");
    expect(await api.confirm({ token: link.token, paymentMethodId: "pm_check_1" })).toEqual({ cardBrand: "visa", cardLast4: "1881" });
    expect(await profileOf(c.b)).toMatchObject({ paymentStatus: "card_on_file", stripePaymentMethodId: "pm_check_1", cardLast4: "1881" });
    expect(await bookingOf(c.b)).toMatchObject({ paymentStatus: "card_on_file", paymentMethod: "card", status: bookingBefore.status, firstCleaningTotalCents: bookingBefore.firstCleaningTotalCents });
    expect(await db.select().from(paymentAuthorizations)).toEqual([]); // nothing charged or held
    expect(await api.state({ bookingId: c.b })).toMatchObject({ eligible: true, reason: "card_on_file" }); // still offered (owner, 2026-12-08)
  });

  // Owner, 2026-12-08: "a payment link should not be dependent on anything".
  const saveCard = async (bookingId: number, pm: string, last4: string) => {
    const api = await linkApi();
    expect(await api.state({ bookingId })).toMatchObject({ eligible: true });
    const link = await api.create({ bookingId });
    expect(await api.open({ token: link.token })).toMatchObject({ status: "open" });
    const { clientSecret } = await api.startSetup({ token: link.token });
    fake.succeed(clientSecret, pm, last4);
    expect(await api.confirm({ token: link.token, paymentMethodId: pm })).toEqual({ cardBrand: "visa", cardLast4: last4 });
  };
  it("every booking gets a link: working card after a failed hold (Sydney), Cash App, unfinished, cancelled; nothing charged", async () => {
    // Sydney Walker: a working card on file, the appointment's pre-authorization failed. The link replaces the card.
    fake.state.customers.set("cus_syd", { id: "cus_syd" });
    const sydney = await booking();
    await db.update(bookingPaymentProfiles).set({ paymentStatus: "card_on_file", stripeCustomerId: "cus_syd", stripePaymentMethodId: "pm_syd_old", cardBrand: "visa", cardLast4: "9266",
      cardExpMonth: 12, cardExpYear: new Date().getFullYear() + 3 }).where(eq(bookingPaymentProfiles.bookingId, sydney.b));
    await db.update(bookings).set({ paymentStatus: "card_on_file" }).where(eq(bookings.id, sydney.b));
    const { visitNotes } = await import("./visitPaymentNotes");
    const sydneyVisit = (await visitsOf(sydney.b))[0];
    await db.insert(paymentAuthorizations).values({ customerPhone: sydney.phone, stripeCustomerId: "cus_syd", stripePaymentMethodId: "pm_syd_old", amountCents: 15215, status: "failed",
      notes: visitNotes(sydney.b, sydneyVisit.id, {}) } as any);
    expect(await (await linkApi()).state({ bookingId: sydney.b })).toMatchObject({ eligible: true, reason: "card_on_file", card: { last4: "9266" } });
    await saveCard(sydney.b, "pm_syd_new", "4111");
    expect(await profileOf(sydney.b)).toMatchObject({ paymentStatus: "card_on_file", stripePaymentMethodId: "pm_syd_new", cardLast4: "4111" });
    // Cash App, not yet paid: the card is saved and it becomes a card booking.
    const cashApp = await booking();
    await db.update(bookings).set({ paymentMethod: "cashapp" }).where(eq(bookings.id, cashApp.b));
    await saveCard(cashApp.b, "pm_cash_1", "1001");
    expect(await bookingOf(cashApp.b)).toMatchObject({ paymentMethod: "card", paymentStatus: "card_on_file" });
    // Cash App, already paid: the card is saved for later; the booking stays paid by Cash App.
    const paid = await booking();
    await db.update(bookings).set({ paymentMethod: "cashapp", paymentStatus: "captured" }).where(eq(bookings.id, paid.b));
    await saveCard(paid.b, "pm_cash_2", "1002");
    expect(await bookingOf(paid.b)).toMatchObject({ paymentMethod: "cashapp", paymentStatus: "captured" });
    expect(await profileOf(paid.b)).toMatchObject({ stripePaymentMethodId: "pm_cash_2", cardLast4: "1002" });
    // An unfinished or cancelled booking: card saved, the booking's status is never changed.
    for (const status of ["pending_payment", "cancelled"]) {
      const other = await booking();
      await db.update(bookings).set({ status }).where(eq(bookings.id, other.b));
      await saveCard(other.b, `pm_${status}`, "2002");
      expect(await bookingOf(other.b)).toMatchObject({ status, paymentStatus: "card_on_file" });
    }
    expect((await db.select().from(paymentAuthorizations)).map(row => row.status)).toEqual(["failed"]); // nothing charged or held
    expect(network.calls).toEqual([]);
  });

  it("a hold in progress stays exactly as it was when the customer saves a new card", async () => {
    // A held appointment: the hold row is untouched and stays on the card it was placed on.
    for (const id of ["cus_held", "cus_bh"]) fake.state.customers.set(id, { id });
    const held = await booking();
    await db.update(bookingPaymentProfiles).set({ paymentStatus: "card_on_file", stripeCustomerId: "cus_held", stripePaymentMethodId: "pm_held", cardBrand: "visa", cardLast4: "5555",
      cardExpMonth: 12, cardExpYear: new Date().getFullYear() + 3 }).where(eq(bookingPaymentProfiles.bookingId, held.b));
    await db.update(bookings).set({ paymentStatus: "card_on_file" }).where(eq(bookings.id, held.b));
    const visit = (await visitsOf(held.b))[1];
    const { visitNotes } = await import("./visitPaymentNotes");
    await db.insert(paymentAuthorizations).values({ customerPhone: held.phone, stripeCustomerId: "cus_held", stripePaymentMethodId: "pm_held", amountCents: 18000, status: "authorized",
      stripePaymentIntentId: "pi_held", notes: visitNotes(held.b, visit.id, {}) } as any);
    const holdBefore = (await db.select().from(paymentAuthorizations))[0];
    await saveCard(held.b, "pm_after_hold", "6006");
    expect((await db.select().from(paymentAuthorizations))[0]).toEqual(holdBefore);
    expect(await profileOf(held.b)).toMatchObject({ stripePaymentMethodId: "pm_after_hold", cardLast4: "6006", paymentStatus: "card_on_file" });
    // A booking-level hold in progress: the new card's details are saved, the hold's status and the payment method are not touched.
    const bookingHold = await booking();
    await db.update(bookingPaymentProfiles).set({ paymentStatus: "authorized", stripeCustomerId: "cus_bh", stripePaymentMethodId: "pm_bh", stripePaymentIntentId: "pi_bh", cardBrand: "visa",
      cardLast4: "7007", cardExpMonth: 12, cardExpYear: new Date().getFullYear() + 3 }).where(eq(bookingPaymentProfiles.bookingId, bookingHold.b));
    await db.update(bookings).set({ paymentStatus: "authorized", paymentMethod: "apple_pay" }).where(eq(bookings.id, bookingHold.b));
    await saveCard(bookingHold.b, "pm_bh_new", "8008");
    expect(await profileOf(bookingHold.b)).toMatchObject({ paymentStatus: "authorized", stripePaymentIntentId: "pi_bh", stripePaymentMethodId: "pm_bh_new", cardLast4: "8008" });
    expect(await bookingOf(bookingHold.b)).toMatchObject({ paymentStatus: "authorized", paymentMethod: "apple_pay" });
  });

  it("a booking missing its payment record gets one, then a link", async () => {
    const c = await booking();
    await db.delete(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, c.b));
    expect(await (await linkApi()).state({ bookingId: c.b })).toMatchObject({ eligible: true, reason: "no_card" });
    await saveCard(c.b, "pm_new_record", "3003");
    expect(await profileOf(c.b)).toMatchObject({ paymentStatus: "card_on_file", stripePaymentMethodId: "pm_new_record" });
  });

  it("refuses only broken links: tampered or wrong-booking links, and Stripe proof for another link", async () => {
    const api = await linkApi();

    // Links: tampered, another booking's id, expired, phone changed.
    const c = await booking(), other = await booking();
    const link = await api.create({ bookingId: c.b });
    const tampered = link.token.slice(0, -2) + (link.token.endsWith("AA") ? "BB" : "AA");
    await expect(api.open({ token: tampered })).rejects.toThrow(/isn't valid/);
    await expect(api.open({ token: "bp1_" + "A".repeat(44) })).rejects.toThrow(/isn't valid/);
    await expect(api.send({ bookingId: other.b, token: link.token, message: link.message, confirmed: true })).rejects.toThrow(/doesn't belong/);
    // A Stripe success for ANOTHER link's setup doesn't count for this one.
    const otherLink = await api.create({ bookingId: other.b });
    const { clientSecret: otherSecret } = await api.startSetup({ token: otherLink.token });
    const otherIntent = fake.succeed(otherSecret, "pm_for_other", "1234");
    await expect(api.confirm({ token: link.token, paymentMethodId: "pm_for_other" })).rejects.toThrow(/hasn't confirmed/);
    expect(otherIntent.metadata.bookingPaymentLink).toBe(otherLink.token);
    expect((await profileOf(c.b)).stripePaymentMethodId).toBeNull();
    // Owner, 2026-12-24: a changed phone or an old link is NOT broken; the link keeps working.
    await db.update(bookings).set({ customerPhone: newPhone() }).where(eq(bookings.id, c.b));
    expect(await api.open({ token: link.token })).toMatchObject({ status: "open" });
    const d = await booking();
    const late = await api.create({ bookingId: d.b });
    await db.update(cardAuthTokens).set({ expiresAt: Date.now() - 1000 }).where(eq(cardAuthTokens.token, late.token));
    expect(await api.open({ token: late.token })).toMatchObject({ status: "open" });
    expect(network.calls).toEqual([]);
  });

  it("owner, 2026-12-24: a permanent link only ever reaches its own booking; a link rewritten to another booking is refused", async () => {
    const api = await linkApi();
    const a = await booking(), b = await booking();
    const linkA = await api.create({ bookingId: a.b });
    const linkB = await api.create({ bookingId: b.b });
    // Keep A's 24 secret random bytes but point the link at booking B (and B's payment record): no such stored link.
    const bytes = Buffer.from(linkA.token.slice(4), "base64url");
    const profileB = (await profileOf(b.b)).id;
    bytes.writeUInt32BE(b.b, 0); bytes.writeUInt32BE(profileB, 4);
    const forged = "bp1_" + bytes.toString("base64url");
    expect(forged).not.toBe(linkB.token);
    await expect(api.open({ token: forged })).rejects.toThrow(/isn't valid/);
    await expect(api.startSetup({ token: forged })).rejects.toThrow(/isn't valid/);
    await expect(api.confirm({ token: forged, paymentMethodId: "pm_forged" })).rejects.toThrow(/isn't valid/);
    // A's link can't be sent as B's, and B's link can't save a card proven for A's link.
    await expect(api.send({ bookingId: b.b, token: linkA.token, message: linkA.message, confirmed: true })).rejects.toThrow(/doesn't belong/);
    const { clientSecret } = await api.startSetup({ token: linkA.token });
    fake.succeed(clientSecret, "pm_for_a", "4040");
    await expect(api.confirm({ token: linkB.token, paymentMethodId: "pm_for_a" })).rejects.toThrow(/hasn't confirmed/);
    expect((await profileOf(b.b)).stripePaymentMethodId).toBeNull();
    // A's own link puts the card on A only.
    await api.confirm({ token: linkA.token, paymentMethodId: "pm_for_a" });
    expect((await profileOf(a.b)).stripePaymentMethodId).toBe("pm_for_a");
    expect((await profileOf(b.b)).stripePaymentMethodId).toBeNull();
    expect(network.calls).toEqual([]);
  });

  it("the old /pay card link never accepts these links", async () => {
    const c = await booking();
    const link = await (await linkApi()).create({ bookingId: c.b });
    const legacy = await legacyApi();
    await expect(legacy.getCardAuthToken({ token: link.token })).rejects.toThrow(/Invalid link/);
    await expect(legacy.createSetupIntent({ token: link.token })).rejects.toThrow(/Invalid link/);
    await expect(legacy.confirmCardSaved({ token: link.token, paymentMethodId: "pm_x" })).rejects.toThrow(/Invalid link/);
    expect(stripeWrites()).toEqual([]);
  });

  it("Send by text: only the reviewed message with exactly this link, to the booking's phone, once per press", async () => {
    const c = await booking();
    const api = await linkApi();
    const link = await api.create({ bookingId: c.b });
    expect(link.message).toContain(`Hi Lina! 👋`);
    expect(link.message).toContain(link.url);
    await expect(api.send({ bookingId: c.b, token: link.token, message: `${link.message}\nAlso see https://evil.example/x`, confirmed: true })).rejects.toThrow(/exact generated payment URL/);
    await expect(api.send({ bookingId: c.b, token: link.token, message: "Please call us", confirmed: true })).rejects.toThrow(/exact generated payment URL/);
    expect(network.calls).toEqual([]);
    const edited = link.message.replace("Hi Lina!", "Hi Lina, it's Sam!");
    expect(await api.send({ bookingId: c.b, token: link.token, message: edited, confirmed: true })).toMatchObject({ success: true });
    expect(network.calls).toHaveLength(1);
    expect(network.calls[0]).toEqual([expect.objectContaining({ to: c.phone, content: edited })]);
    expect(await bookingOf(c.b)).toMatchObject({ paymentStatus: "not_started" }); // sending changes nothing on the booking
  });
});
