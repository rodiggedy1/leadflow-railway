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

    // Pressing Save again (double tap) is harmless; the link is now used; the CRM stops offering it.
    expect(await api.confirm({ token: link.token, paymentMethodId: "pm_link_1" })).toEqual({ cardBrand: "visa", cardLast4: "4242" });
    await expect(api.confirm({ token: link.token, paymentMethodId: "pm_other" })).rejects.toThrow(/already been used/);
    expect(await api.open({ token: link.token })).toMatchObject({ status: "done", card: { last4: "4242" } });
    await expect(api.startSetup({ token: link.token })).rejects.toThrow(/already been used/);
    expect(await api.state({ bookingId: c.b })).toMatchObject({ eligible: false });
    await expect(api.create({ bookingId: c.b })).rejects.toThrow(/working card/);
    // Launch27 "Undo" has nothing to undo here (this card wasn't brought over).
    expect((await (await migration()).undoCards({ bookingIds: [c.b], confirmed: true }))[0].result).toBe("refused");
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
    expect(await api.state({ bookingId: c.b })).toMatchObject({ eligible: false }); // a working card is never replaced
  });

  it("refuses: working card, Cash App, a hold in progress, unfinished booking, wrong/expired/changed links, and Stripe proof for another link", async () => {
    const api = await linkApi();
    const cashApp = await booking();
    await db.update(bookings).set({ paymentMethod: "cashapp" }).where(eq(bookings.id, cashApp.b));
    await expect(api.create({ bookingId: cashApp.b })).rejects.toThrow(/Cash App/);
    const unfinished = await booking();
    await db.update(bookings).set({ status: "pending_payment" }).where(eq(bookings.id, unfinished.b));
    expect(await api.state({ bookingId: unfinished.b })).toMatchObject({ eligible: false });
    const held = await booking();
    const visit = (await visitsOf(held.b))[1];
    const { visitNotes } = await import("./visitPaymentNotes");
    await db.insert(paymentAuthorizations).values({ customerPhone: held.phone, stripeCustomerId: "cus_held", stripePaymentMethodId: "pm_held", amountCents: 18000, status: "authorized",
      notes: visitNotes(held.b, visit.id, {}) } as any);
    expect(await api.state({ bookingId: held.b })).toMatchObject({ eligible: false, reason: expect.stringContaining("hold or charge") });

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
    // Customer phone changed on the booking: the old link stops working.
    await db.update(bookings).set({ customerPhone: newPhone() }).where(eq(bookings.id, c.b));
    await expect(api.open({ token: link.token })).rejects.toThrow(/no longer matches/);
    // Expired.
    const d = await booking();
    const late = await api.create({ bookingId: d.b });
    await db.update(cardAuthTokens).set({ expiresAt: Date.now() - 1000 }).where(eq(cardAuthTokens.token, late.token));
    await expect(api.open({ token: late.token })).rejects.toThrow(/expired/);
    expect((await api.create({ bookingId: d.b })).token).not.toBe(late.token); // a fresh link is made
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
