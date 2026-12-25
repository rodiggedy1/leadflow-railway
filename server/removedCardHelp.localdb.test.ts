// Removed saved card (owner-approved 2026-12-24, fixes 1 and 2), through the real procedures.
// Real local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1), invented data, a FAKE Stripe (no network), nothing sent.
// Skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { bookingFunnelRecords, bookingPaymentProfiles, bookings, leadflowJobs, opsChatMessages, paymentAuthorizations, schedulingTeams } from "../drizzle/schema";
import type { Launch27Booking } from "./launch27";
import { getEasternBusinessDate } from "./leadflowJobsService";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";

const fake = vi.hoisted(() => {
  const state = { calls: [] as Array<{ op: string; args: unknown[] }>, customers: new Map<string, any>(), methods: new Map<string, any>(), intents: new Map<string, any>(), seq: 0 };
  const missing = () => Object.assign(new Error("No such object"), { statusCode: 404, code: "resource_missing" });
  const detached = () => Object.assign(new Error("The provided PaymentMethod was previously used with a PaymentIntent or SetupIntent without Customer attachment, shared with a connected account without Customer attachment, or was detached from a Customer. It may not be used again. To use a PaymentMethod multiple times, you must attach it to a Customer first."),
    { statusCode: 400, type: "StripeInvalidRequestError", code: "payment_method_unexpected_state" });
  const stripe = {
    customers: {
      retrieve: async (id: string) => { state.calls.push({ op: "customers.retrieve", args: [id] }); const c = state.customers.get(id); if (!c) throw missing(); return c; },
      listPaymentMethods: async (id: string, params: unknown) => { state.calls.push({ op: "customers.listPaymentMethods", args: [id, params] });
        return { data: [...state.methods.values()].filter(m => m.customer === id) }; },
    },
    paymentMethods: { retrieve: async (id: string) => { state.calls.push({ op: "paymentMethods.retrieve", args: [id] }); const m = state.methods.get(id); if (!m) throw missing(); return m; } },
    paymentIntents: {
      create: async (params: any, options: unknown) => {
        state.calls.push({ op: "paymentIntents.create", args: [params, options] });
        const m = state.methods.get(params.payment_method);
        if (!m || m.customer !== params.customer) throw detached();
        const intent = { id: `pi_fake_${++state.seq}`, status: "requires_capture", amount: params.amount, metadata: params.metadata, payment_method_options: { card: { capture_before: Math.floor(Date.now() / 1000) + 6 * 86_400 } } };
        state.intents.set(intent.id, intent); return intent;
      },
      retrieve: async (id: string) => { state.calls.push({ op: "paymentIntents.retrieve", args: [id] }); return state.intents.get(id); },
      capture: async (id: string) => { state.calls.push({ op: "paymentIntents.capture", args: [id] }); throw new Error("not in this test"); },
      cancel: async (id: string) => { state.calls.push({ op: "paymentIntents.cancel", args: [id] }); throw new Error("not in this test"); },
      search: async () => { state.calls.push({ op: "paymentIntents.search", args: [] }); return { data: [] }; },
    },
  };
  const card = (id: string, customer: string | null, last4: string, created: number, expYear = new Date().getFullYear() + 3, brand = "visa") =>
    state.methods.set(id, { id, type: "card", customer, created, card: { brand, last4, exp_month: 8, exp_year: expYear } });
  return { state, stripe, card };
});
vi.mock("./stripeClient", () => ({ getStripeClient: () => fake.stripe }));
const network = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock("./openphone", async importOriginal => ({ ...(await importOriginal<object>()), sendSms: async (...args: unknown[]) => { network.calls.push(args); return { success: true }; } }));
vi.mock("./_core/agentAuth", async importOriginal => ({ ...(await importOriginal<object>()),
  getAgentFromRequest: async () => ({ agentId: 7, agentName: "Jane Office (fictional)", agentEmail: "jane@example.invalid", isAdmin: true }) }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, seq = 0, phoneSeq = 700;
const L27_TEAM = { id: 880951, title: "L27 Removed Team", share: 50, bgColor: "#888" };
const ctx = { req: { headers: {}, originalUrl: "/test" }, res: {} } as any;
const newPhone = () => `+1302559${String(++phoneSeq).padStart(4, "0")}`;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = () => getEasternBusinessDate();
const iso = (date: string, time: string) => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
const profileOf = async (bookingId: number) => (await db.select().from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, bookingId)))[0];
const bookingOf = async (id: number) => (await db.select().from(bookings).where(eq(bookings.id, id)))[0];
const visitsOf = async (bookingId: number) => db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId));
const api = async () => (await import("./visitPaymentRouter")).visitPaymentRouter.createCaller(ctx);
const stripeWrites = () => fake.state.calls.filter(call => !/retrieve|list|search/i.test(call.op));
const holdsOf = async (bookingId: number) => (await db.select().from(paymentAuthorizations)).filter((row: any) => JSON.parse(row.notes ?? "{}").bookingId === bookingId);

/** A customer migrated from Launch27 (visits at +2, +9 and +16 days, $180 each), with no card in LeadFlow. */
async function booking() {
  const n = ++seq, phone = newPhone(), name = `Rita Removed${n}`;
  const M = await import("./launch27MigrationService");
  const window = M.migrationWindow({ days: 60 }, today());
  const rows: Launch27Booking[] = [2, 9, 16].map(offset => ({ id: 9_900_000 + (++seq), phone, firstName: name, lastName: "Fictional", fullName: `${name} Fictional`, email: `rita${n}@example.invalid`,
    serviceDate: iso(addDays(today(), offset), "10:00"), frequency: "Weekly", address: `${n} Removed Ave, Testville, DE 19901`, city: "", state: "", zip: "",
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


/** A brought-over Launch27 card on Launch27's Stripe customer, billed by LeadFlow. */
async function withCard(customer: string, pm: string, last4: string) {
  const c = await booking();
  fake.state.customers.set(customer, { id: customer, invoice_settings: { default_payment_method: null }, default_source: null });
  fake.card(pm, customer, last4, 1_600_000_000);
  await db.update(bookingPaymentProfiles).set({ paymentStatus: "card_on_file", stripeCustomerId: customer, stripePaymentMethodId: pm, cardBrand: "visa", cardLast4: last4,
    cardExpMonth: 8, cardExpYear: new Date().getFullYear() + 3, consentVersion: "launch27_existing_card" }).where(eq(bookingPaymentProfiles.bookingId, c.b));
  await db.update(bookings).set({ paymentStatus: "card_on_file", paymentMethod: "card" }).where(eq(bookings.id, c.b));
  await db.update(bookingFunnelRecords).set({ stripeCustomerId: customer, stripePaymentMethodId: pm, paymentLast4: last4 }).where(eq(bookingFunnelRecords.bookingId, c.b));
  const visit = (await visitsOf(c.b)).sort((a: any, b: any) => a.jobDate.localeCompare(b.jobDate))[0];
  return { ...c, jobId: visit.id as number, amount: visit.jobTotalCents as number };
}

run("Removed saved card", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool); process.env.DATABASE_URL = url;
    // The invoice tables the hold check reads (forward-only migrations 0072-0077, not in the base test schema).
    const { readFileSync } = await import("node:fs");
    for (const file of ["0072_create_payable_invoices", "0073_create_payable_invoice_lines", "0074_create_payable_invoice_attempts", "0075_create_payable_invoice_allocations", "0076_create_payable_invoice_manual_payments", "0077_create_payable_invoice_deliveries"])
      await pool.query(readFileSync(new URL(`./versioned-migrations/${file}.sql`, import.meta.url), "utf8").replace(/^--.*$/gm, ""));
    await pool.query("CREATE TABLE IF NOT EXISTS leadflow_launch27_visit_notes (launch27BookingId INT NOT NULL PRIMARY KEY, staffNotes TEXT NULL)");
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "booking_funnel_records", "booking_payment_profiles", "booking_notification_deliveries",
      "ops_chat_messages", "scheduling_teams", "cleaner_profiles", "app_settings", "leadflow_launch27_visit_notes", "payment_authorizations", "stripe_customers", "agents",
      "cleaner_jobs", "card_auth_tokens"]) await pool.query(`DELETE FROM \`${table}\``);
    await pool.query("INSERT INTO agents (id, name, email, passwordHash, isActive, isAdmin) VALUES (7, 'Jane Office (fictional)', 'jane@example.invalid', 'x', 1, 1)");
    await db.insert(schedulingTeams).values({ name: "Removed Team (fictional)", launch27TeamId: L27_TEAM.id } as any);
    await pool.query("INSERT INTO app_settings (`key`, value, label, fieldType) VALUES ('nativeRecurrenceHorizon', 'true', 't', 'toggle'), ('nativeRecurrenceHorizonLastRun', '', 't', 'text')");
    // Billing for migrated customers switched to LeadFlow (Settings → Migration), as in production.
    await (await import("./launch27CardMigration")).setLaunch27BillingSwitch(db, true, { agentId: 7, agentName: "Jane Office (fictional)" } as any);
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; fake.state.calls.length = 0; network.calls.length = 0; });

  it("a card that still works: nothing changes (no removed message, Pre-authorize places the hold as before)", async () => {
    const c = await withCard("cus_ok", "pm_ok", "4242");
    const visits = await api();
    expect(await visits.cardCheck({ bookingId: c.b })).toEqual({ removed: false });
    const out = await visits.preauthorize({ bookingId: c.b, jobId: c.jobId, expectedAmountCents: c.amount, confirmed: true });
    expect(out).toMatchObject({ status: "authorized", message: null });
    expect(stripeWrites().map(call => call.op)).toEqual(["paymentIntents.create"]);
    expect(network.calls).toEqual([]);
  });

  it("card removed in Stripe: plain message on the record, the customer's current card offered, switched only on confirm, nothing charged", async () => {
    const c = await withCard("cus_rm", "pm_rm_old", "1881");
    fake.state.methods.get("pm_rm_old").customer = null; // taken off the customer outside LeadFlow
    fake.card("pm_rm_older", "cus_rm", "3003", 1_500_000_000, 2020); // an old expired card
    fake.card("pm_rm_new", "cus_rm", "5005", 1_700_000_000, new Date().getFullYear() + 4, "mastercard"); // the customer's newest card
    const visits = await api();
    const failed = await visits.preauthorize({ bookingId: c.b, jobId: c.jobId, expectedAmountCents: c.amount, confirmed: true });
    expect(failed).toMatchObject({ status: "failed", message: "This card was removed from the customer in Stripe, so it can't be charged again." });
    const [record] = await holdsOf(c.b);
    expect(record).toMatchObject({ status: "failed", errorMessage: "This card was removed from the customer in Stripe, so it can't be charged again." });
    expect((await visits.forBooking({ bookingId: c.b })).visits.find(v => v.jobId === c.jobId)!.payment).toMatchObject({ status: "failed", error: "This card was removed from the customer in Stripe, so it can't be charged again." });

    const check = await visits.cardCheck({ bookingId: c.b });
    expect(check).toEqual({ removed: true, message: expect.any(String), currentCard: { brand: "mastercard", last4: "5005", expMonth: 8, expYear: new Date().getFullYear() + 4 } });
    expect(JSON.stringify(check)).not.toMatch(/pm_|cus_/); // no Stripe ids on the screen
    expect(await profileOf(c.b)).toMatchObject({ stripePaymentMethodId: "pm_rm_old", cardLast4: "1881" }); // looking changes nothing

    // A stale screen (Stripe's card changed since) is refused.
    await expect(visits.useCurrentCard({ bookingId: c.b, last4: "3003", expMonth: 8, expYear: 2020, confirmed: true })).rejects.toThrow(/changed/);
    const bookingBefore = await bookingOf(c.b);
    expect(await visits.useCurrentCard({ bookingId: c.b, last4: "5005", expMonth: 8, expYear: new Date().getFullYear() + 4, confirmed: true }))
      .toEqual({ brand: "mastercard", last4: "5005", expMonth: 8, expYear: new Date().getFullYear() + 4 });
    expect(await profileOf(c.b)).toMatchObject({ stripeCustomerId: "cus_rm", stripePaymentMethodId: "pm_rm_new", cardBrand: "mastercard", cardLast4: "5005",
      paymentStatus: "card_on_file", consentVersion: "launch27_existing_card", failureCode: null });
    expect(await bookingOf(c.b)).toMatchObject({ paymentStatus: bookingBefore.paymentStatus, status: bookingBefore.status, paymentMethod: "card" });
    for (const visit of await visitsOf(c.b)) expect(visit).toMatchObject({ hasStripeCard: 1, paymentLast4: "5005" });
    expect((await db.select().from(bookingFunnelRecords).where(eq(bookingFunnelRecords.bookingId, c.b)))[0]).toMatchObject({ stripePaymentMethodId: "pm_rm_new", paymentLast4: "5005" });
    const [note] = await db.select().from(opsChatMessages).where(eq(opsChatMessages.channel, "booking_payment_card"));
    expect(note.body).toMatch(/Jane Office \(fictional\) switched .* from ending 1881 \(removed in Stripe\) to mastercard ending 5005\. Nothing was charged\./);
    expect(note.body).not.toMatch(/pm_|cus_/);
    // Nothing was charged or held by the switch, and nothing was changed in Stripe.
    expect(stripeWrites().map(call => call.op)).toEqual(["paymentIntents.create"]);
    expect((await holdsOf(c.b)).map((row: any) => row.status)).toEqual(["failed"]);
    // The card is fine now: no removed message; pressing again is refused (nothing to switch).
    expect(await visits.cardCheck({ bookingId: c.b })).toEqual({ removed: false });
    await expect(visits.useCurrentCard({ bookingId: c.b, last4: "5005", expMonth: 8, expYear: new Date().getFullYear() + 4, confirmed: true })).rejects.toThrow(/still on the customer/);
    // Staff then press Pre-authorize as usual: the hold uses the new card.
    const retry = await visits.preauthorize({ bookingId: c.b, jobId: c.jobId, expectedAmountCents: c.amount, confirmed: true });
    expect(retry).toMatchObject({ status: "authorized" });
    expect((fake.state.calls.filter(call => call.op === "paymentIntents.create").at(-1)!.args[0] as any).payment_method).toBe("pm_rm_new");
    expect(network.calls).toEqual([]);
  });

  it("the customer's default card in Stripe wins over a newer one", async () => {
    const c = await withCard("cus_def", "pm_def_old", "1111");
    fake.state.methods.get("pm_def_old").customer = null;
    fake.card("pm_def_main", "cus_def", "2222", 1_650_000_000);
    fake.card("pm_def_newer", "cus_def", "3333", 1_750_000_000);
    fake.state.customers.get("cus_def").invoice_settings.default_payment_method = "pm_def_main";
    expect(await (await api()).cardCheck({ bookingId: c.b })).toMatchObject({ removed: true, currentCard: { last4: "2222" } });
  });

  it("card deleted in Stripe and no other card: plain message, no switch offered; switching is refused", async () => {
    const c = await withCard("cus_none", "pm_none_old", "4444");
    fake.state.methods.delete("pm_none_old");
    const visits = await api();
    expect(await visits.preauthorize({ bookingId: c.b, jobId: c.jobId, expectedAmountCents: c.amount, confirmed: true }))
      .toMatchObject({ status: "failed", message: "This card was removed from the customer in Stripe, so it can't be charged again." });
    expect(await visits.cardCheck({ bookingId: c.b })).toEqual({ removed: true, message: expect.any(String), currentCard: null });
    await expect(visits.useCurrentCard({ bookingId: c.b, last4: "4444", expMonth: 8, expYear: new Date().getFullYear() + 3, confirmed: true })).rejects.toThrow(/changed/);
    expect(await profileOf(c.b)).toMatchObject({ stripePaymentMethodId: "pm_none_old", cardLast4: "4444" });
  });

  it("a card moved to ANOTHER Stripe customer counts as removed; that other customer's cards are never offered", async () => {
    const c = await withCard("cus_a", "pm_a_old", "6666");
    fake.state.customers.set("cus_b", { id: "cus_b" });
    fake.state.methods.get("pm_a_old").customer = "cus_b";
    fake.card("pm_b_other", "cus_b", "7777", 1_800_000_000);
    expect(await (await api()).cardCheck({ bookingId: c.b })).toEqual({ removed: true, message: expect.any(String), currentCard: null });
  });

  it("an ordinary decline keeps Stripe's own message", async () => {
    const c = await withCard("cus_dec", "pm_dec", "8888");
    const original = fake.stripe.paymentIntents.create;
    fake.stripe.paymentIntents.create = async () => { throw Object.assign(new Error("Your card was declined."), { statusCode: 402, type: "StripeCardError" }); };
    try {
      const visits = await api();
      expect(await visits.preauthorize({ bookingId: c.b, jobId: c.jobId, expectedAmountCents: c.amount, confirmed: true })).toMatchObject({ status: "failed", message: "Your card was declined." });
      expect((await holdsOf(c.b))[0]).toMatchObject({ errorMessage: "Your card was declined." });
      expect(await visits.cardCheck({ bookingId: c.b })).toEqual({ removed: false });
    } finally { fake.stripe.paymentIntents.create = original; }
  });

  it("Stripe unreachable while checking: the decline answer stands, no switch", async () => {
    const c = await withCard("cus_down", "pm_down", "9999");
    fake.state.methods.get("pm_down").customer = null;
    const original = fake.stripe.paymentMethods.retrieve;
    fake.stripe.paymentMethods.retrieve = async () => { throw Object.assign(new Error("connection reset"), { type: "StripeConnectionError" }); };
    try {
      const visits = await api();
      const out = await visits.preauthorize({ bookingId: c.b, jobId: c.jobId, expectedAmountCents: c.amount, confirmed: true });
      expect(out.status).toBe("failed");
      expect(out.message).toMatch(/detached from a Customer/);
      expect(await visits.cardCheck({ bookingId: c.b })).toEqual({ removed: false });
      await expect(visits.useCurrentCard({ bookingId: c.b, last4: "9999", expMonth: 8, expYear: new Date().getFullYear() + 3, confirmed: true })).rejects.toThrow(/didn't answer/);
    } finally { fake.stripe.paymentMethods.retrieve = original; }
  });
});
