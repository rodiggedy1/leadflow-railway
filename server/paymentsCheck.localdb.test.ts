// Payments check on a REAL local TiDB (owner-approved 2026-12-20): every agent's read-only payments_check over LeadFlow's own
// payment records. Runs only when AGENT_PLANS_TEST_DB points at a local throwaway database (mysql://root@127.0.0.1:<port>/<db>).
// Nothing leaves this machine: no Stripe, no texts. Invented customers, phones and amounts.
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

const fakes = vi.hoisted(() => ({ sendSms: vi.fn(async () => ({ success: true, messageId: "MSG_INVENTED" })) }));
vi.mock("./openphone", () => ({ sendSms: fakes.sendSms }));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED" } }));
vi.mock("./sms/appendCsOutboundMessage", () => ({ appendCsOutboundMessage: vi.fn(async () => undefined) }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { MAYA_TEAMMATE, type ChatRow, type Teammate } from "./maya/chat";
import { createMayaTools } from "./maya/tools";
import { paymentsCheck } from "./maya/paymentsCheck";
import { visitNotes } from "./visitPaymentNotes";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
// Sunday 2026-12-20, 7:00 AM in New York.
const NOW = Date.parse("2026-12-20T12:00:00Z");
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const FELIX: Teammate = { name: "Felix", role: "Operations", channel: "same-day-operations", place: "the Same day operations board" };
const TABLES = ["bookings", "leadflow_jobs", "booking_payment_profiles", "payment_authorizations", "cleaner_jobs", "cleaner_portal_job_progress",
  "booking_cash_app_payments", "payable_invoices", "payable_invoice_lines", "payable_invoice_manual_payments", "app_settings"];

const phoneOf = (id: number) => `(202) 555-${String(1000 + id).padStart(4, "0")}`;
async function booking(id: number, name: string, options: { source?: string; paymentMethod?: string } = {}) {
  await pool.query(`INSERT INTO bookings (id, publicBookingNumber, idempotencyKey, commandHash, source, paymentMethod, customerName, customerPhone, customerEmail, serviceId, serviceName,
    bedrooms, bathrooms, extras, specialRequestNotes, address, requestedLocalDate, requestedLocalTime, requestedTimeZone, requestedStartAt, pricingVersion, firstCleaningTotalCents,
    priceSnapshot, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'std', 'Standard', 2, 1, '[]', '[]', '1 Invented St', '2026-12-01', '09:00', 'America/New_York', 0, 'v1',
    18000, '{}', NOW(), NOW())`, [id, `MIB-${id}`, `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`, "c".repeat(64), options.source ?? "staff",
    options.paymentMethod ?? "card", name, phoneOf(id), `c${id}@example.invalid`]);
}
async function job(id: number, bookingId: number | null, date: string, name: string, options: { status?: string; totalCents?: number; origin?: string } = {}) {
  await pool.query("INSERT INTO leadflow_jobs (id, origin, bookingId, jobDate, serviceDateTime, customerName, customerPhone, bookingStatus, jobTotalCents) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [id, options.origin ?? "native_schedule", bookingId, date, `${date} 09:00`, name, phoneOf(bookingId ?? id), options.status ?? "scheduled", options.totalCents ?? 18000]);
}
async function card(bookingId: number, expMonth: number | null, expYear: number | null, status = "card_on_file") {
  await pool.query(`INSERT INTO booking_payment_profiles (bookingId, funnelRecordId, paymentStatus, stripePaymentMethodId, cardBrand, cardLast4, cardExpMonth, cardExpYear, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, 'visa', '4242', ?, ?, NOW(), NOW())`, [bookingId, bookingId, status, expMonth ? "pm_invented" : null, expMonth, expYear]);
}
async function visitPayment(bookingId: number, jobId: number, status: string, options: { amountCents?: number; at?: number; capturedAt?: number; error?: string } = {}) {
  await pool.query(`INSERT INTO payment_authorizations (customerPhone, customerName, stripeCustomerId, stripePaymentMethodId, amountCents, status, errorMessage, notes, capturedAt, createdAt)
    VALUES (?, ?, 'cus_invented', 'pm_invented', ?, ?, ?, ?, ?, ?)`, [phoneOf(bookingId), `Customer ${bookingId}`, options.amountCents ?? 18000, status, options.error ?? null,
    visitNotes(bookingId, jobId, { visitDate: "x" }), options.capturedAt ?? null, new Date(options.at ?? NOW - HOUR)]);
}
async function completed(jobId: number) {
  await pool.query("INSERT INTO cleaner_portal_job_progress (leadflowJobId, cleanerProfileId, teamId, jobStatus, createdAt, updatedAt) VALUES (?, 1, 1, 'completed', NOW(), NOW())", [jobId]);
}
async function counts() {
  const result: Record<string, number> = {};
  for (const table of TABLES) { const [rows]: any = await pool.query(`SELECT COUNT(*) AS n FROM \`${table}\``); result[table] = Number(rows[0].n); }
  return result;
}
const row = (channel: string, authorName: string): ChatRow => ({ id: 1, channel, cleanerJobId: null, dmThread: null, authorName, authorRole: "office",
  body: "payments?", quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date(NOW) });

run("payments check on a real local TiDB", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 8, timezone: "Z" });
    db = drizzle(pool);
    await pool.query("CREATE TABLE IF NOT EXISTS payable_invoices (id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, accountId INT NOT NULL DEFAULT 0, status VARCHAR(32) NOT NULL DEFAULT 'open')");
    await pool.query(`CREATE TABLE IF NOT EXISTS payable_invoice_lines (id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, invoiceId INT UNSIGNED NOT NULL, sourceServiceId VARCHAR(100) NOT NULL,
      occurrenceKey VARCHAR(100) NOT NULL UNIQUE, serviceDate VARCHAR(10) NOT NULL, description VARCHAR(500) NOT NULL, address VARCHAR(500) NOT NULL, amountCents INT UNSIGNED NOT NULL,
      paidCents INT UNSIGNED NOT NULL DEFAULT 0, manualPaidCents INT UNSIGNED NOT NULL DEFAULT 0)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS payable_invoice_manual_payments (occurrenceKey VARCHAR(100) NOT NULL PRIMARY KEY, sourceServiceId VARCHAR(100) NOT NULL, accountId INT NOT NULL,
      serviceDate VARCHAR(10) NOT NULL, amountCents INT UNSIGNED NOT NULL, requestId CHAR(36) NOT NULL, payloadHash CHAR(64) NOT NULL, reviewHash CHAR(64) NOT NULL, recordedByAgentId INT NOT NULL, recordedAtMs BIGINT UNSIGNED NOT NULL)`);
    for (const table of TABLES) await pool.query(`DELETE FROM \`${table}\``);
    const markedPaid = (jobId: number, date: string, cents: number) => pool.query("INSERT INTO payable_invoice_manual_payments VALUES (?, ?, 0, ?, ?, '00000000-0000-4000-8000-000000000001', REPEAT('a',64), REPEAT('b',64), 7, 1)",
      [`job:${jobId}`, `job:${jobId}`, date, cents]);

    // Today, 2026-12-20.
    await booking(1, "Ada Invented"); await card(1, 4, 2028); await job(1, 1, "2026-12-20", "Ada Invented"); await visitPayment(1, 1, "authorized");
    await booking(2, "Ben Invented"); await card(2, 4, 2028); await job(2, 2, "2026-12-20", "Ben Invented");
    await booking(3, "Cy Invented"); await card(3, 4, 2028); await job(3, 3, "2026-12-20", "Cy Invented");
    await visitPayment(3, 3, "failed", { error: "Your card was declined. (pi_3InventedRef)", at: NOW - 3 * HOUR });
    await booking(4, "Dee Invented", { source: "launch27_migration" }); await job(4, 4, "2026-12-20", "Dee Invented");
    await booking(5, "Eve Invented", { paymentMethod: "invoice" }); await job(5, 5, "2026-12-20", "Eve Invented");
    await booking(6, "Fay Invented"); await job(6, 6, "2026-12-20", "Fay Invented", { status: "cancelled" });
    await booking(7, "Gus Invented"); await card(7, 4, 2028); await job(7, 7, "2026-12-20", "Gus Invented");
    const [mirror]: any = await pool.query("INSERT INTO cleaner_jobs (completedJobId, cleanerProfileId, cleanerName, jobDate, bookingId) VALUES (0, 0, 'Invented Cleaner', '2026-12-20', -7)");
    await pool.query("INSERT INTO payment_authorizations (cleanerJobId, customerPhone, stripeCustomerId, stripePaymentMethodId, amountCents, status, createdBy) VALUES (?, ?, 'cus_x', 'pm_x', 18000, 'authorized', 'Payments page')",
      [mirror.insertId, phoneOf(7)]);
    await job(8, null, "2026-12-20", "Launch27 Import Invented");
    await booking(9, "Hal Invented"); await job(9, 9, "2026-12-20", "Hal Invented"); await markedPaid(9, "2026-12-20", 18000);

    // Tomorrow, 2026-12-21.
    await booking(10, "Ivy Invented"); await card(10, null, null, "setup_pending"); await job(10, 10, "2026-12-21", "Ivy Invented");
    await booking(11, "Jon Invented"); await card(11, 11, 2026); await job(11, 11, "2026-12-21", "Jon Invented");
    await booking(12, "Kim Invented"); await card(12, 12, 2027); await job(12, 12, "2026-12-21", "Kim Invented");
    await booking(13, "Lu Invented"); await card(13, 4, 2028); await job(13, 13, "2026-12-21", "Lu Invented");
    await visitPayment(13, 13, "failed", { at: NOW - 2 * DAY }); await visitPayment(13, 13, "authorized", { at: NOW - DAY });
    await booking(14, "Mo Invented"); await card(14, 4, 2028); await job(14, 14, "2026-12-21", "Mo Invented");
    await visitPayment(14, 14, "failed", { at: NOW - 2 * DAY - HOUR, error: "Insufficient funds." });

    // Yesterday, 2026-12-19: five completed, one charged, so four not charged (more than 3: the whole day).
    for (const id of [20, 21, 22, 23, 24]) { await booking(id, `Day Customer ${id}`); await job(id, id, "2026-12-19", `Day Customer ${id}`, { status: id === 20 ? "scheduled" : "completed" }); }
    await completed(20);
    await visitPayment(24, 24, "captured", { at: NOW - 30 * HOUR, capturedAt: NOW - 20 * HOUR });

    // 2026-12-18: a hold not charged (listed), a charge taken twice, an invoice customer, one not completed.
    await booking(30, "Nia Invented"); await job(30, 30, "2026-12-18", "Nia Invented", { status: "completed" }); await visitPayment(30, 30, "authorized", { at: NOW - 3 * DAY });
    await booking(31, "Oz Invented"); await job(31, 31, "2026-12-18", "Oz Invented", { status: "completed" });
    await visitPayment(31, 31, "captured", { at: NOW - 2 * DAY, capturedAt: NOW - 40 * HOUR }); await visitPayment(31, 31, "captured", { at: NOW - 2 * DAY, capturedAt: NOW - 39 * HOUR });
    await booking(32, "Pia Invented", { paymentMethod: "invoice" }); await job(32, 32, "2026-12-18", "Pia Invented", { status: "completed" });
    await booking(33, "Quin Invented"); await job(33, 33, "2026-12-18", "Quin Invented");

    // Earlier cleanings charged in the last 3 days: a wrong amount and more collected than the price.
    await booking(40, "Rae Invented"); await job(40, 40, "2026-12-17", "Rae Invented"); await visitPayment(40, 40, "captured", { amountCents: 15000, capturedAt: NOW - 2 * DAY });
    await booking(41, "Sol Invented"); await job(41, 41, "2026-12-16", "Sol Invented"); await visitPayment(41, 41, "captured", { capturedAt: NOW - DAY }); await markedPaid(41, "2026-12-16", 18000);
    // Two booking-section charges of the same amount to the same phone, 2 hours apart (no appointment named), and an old pair (5 days ago).
    for (const at of [NOW - 30 * HOUR, NOW - 28 * HOUR, NOW - 5 * DAY, NOW - 5 * DAY + HOUR])
      await pool.query("INSERT INTO payment_authorizations (bookingPaymentProfileId, customerPhone, customerName, stripeCustomerId, stripePaymentMethodId, amountCents, status, capturedAt) VALUES (99, '(202) 555-0199', 'Tess Invented', 'cus_x', 'pm_x', 9900, 'captured', ?)", [at]);
  });
  afterAll(async () => { await pool?.end(); });

  it("card holds: today's card appointments without a hold or charge, with Launch27-billed and otherwise-paid counted, not checked", async () => {
    const report: any = await paymentsCheck(db, NOW, ["card_holds"]);
    expect(Object.keys(report)).toEqual(["today", "note", "card_holds"]);
    expect(report.card_holds).toMatchObject({ date: "2026-12-20", appointmentsNeedingAHold: 4, holdOrChargeInPlace: 2,
      skipped: { billedThroughLaunch27: 2, paidOrHeldAnotherWay: 1, notPaidByCard: 1 } });
    expect(report.card_holds.problems).toEqual([
      expect.objectContaining({ customer: "Ben Invented", bookingNumber: "MIB-2", time: "09:00", price: "$180.00", problem: "no hold placed" }),
      expect.objectContaining({ customer: "Cy Invented", problem: "hold declined: Your card was declined. ([Stripe reference])" }),
    ]);
  });

  it("uncharged: more than 3 on a day means the whole day; 3 or fewer are listed (a hold not charged counts)", async () => {
    const report: any = await paymentsCheck(db, NOW, ["uncharged"]);
    const [yesterday, before] = report.uncharged.days;
    expect(yesterday).toMatchObject({ date: "2026-12-19", completed: 5, notCharged: 4, notChargedTotal: "$720.00", wholeDayNotCharged: true });
    expect(yesterday.list).toBeUndefined();
    expect(before).toMatchObject({ date: "2026-12-18", completed: 3, notCharged: 1 });
    expect(before.list).toEqual([expect.objectContaining({ customer: "Nia Invented", note: "hold placed, not charged yet" })]);
  });

  it("declined: today's and tomorrow's, with amount and days outstanding; a later successful hold clears it", async () => {
    const report: any = await paymentsCheck(db, NOW, ["declined"]);
    expect(report.declined.items).toEqual([
      expect.objectContaining({ customer: "Cy Invented", amount: "$180.00", declinedOn: "2026-12-20", daysOutstanding: 0, reason: "Your card was declined. ([Stripe reference])" }),
      expect.objectContaining({ customer: "Mo Invented", date: "2026-12-21", daysOutstanding: 2, reason: "Insufficient funds." }),
    ]);
  });

  it("missing cards: tomorrow's card appointments with no card, or a card that expires before the cleaning", async () => {
    const report: any = await paymentsCheck(db, NOW, ["missing_cards"]);
    expect(report.missing_cards).toMatchObject({ date: "2026-12-21", cardAppointments: 5 });
    expect(report.missing_cards.items).toEqual([
      expect.objectContaining({ customer: "Ivy Invented", problem: "no card on file" }),
      expect.objectContaining({ customer: "Jon Invented", problem: "card expires before the cleaning: visa •4242 (exp 11/26)" }),
    ]);
  });

  it("discrepancies: charges of the last 3 days only", async () => {
    const report: any = await paymentsCheck(db, NOW, ["discrepancies"]);
    const items = report.discrepancies.items;
    expect(items).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "two or more charges for one appointment", customer: "Oz Invented", charges: ["$180.00", "$180.00"] }),
      expect.objectContaining({ kind: "charge differs from the appointment price", customer: "Rae Invented", price: "$180.00", charged: "$150.00" }),
      expect.objectContaining({ kind: "collected more than the price", customer: "Sol Invented", collected: "$360.00" }),
      expect.objectContaining({ kind: "possible duplicate charge", customer: "Tess Invented", amount: "$99.00" }),
    ]));
    expect(items).toHaveLength(4);
  });

  it("every agent has payments_check; it reads only (no rows change, no texts) and never calls Stripe", async () => {
    const before = await counts();
    for (const [teammate, channel] of [[MAYA_TEAMMATE, "command"], [FELIX, "same-day-operations"]] as const) {
      const tools = await createMayaTools(db, row(channel, "Jo Park"), { teammate, nowMs: () => NOW });
      expect(tools.definitions.some((tool) => tool.name === "payments_check")).toBe(true);
      const all: any = (await tools.run("payments_check", {})).output;
      expect(Object.keys(all)).toEqual(["today", "note", "card_holds", "uncharged", "declined", "missing_cards", "discrepancies"]);
      const one: any = (await tools.run("payments_check", { checks: ["missing_cards", "not_a_check"] })).output;
      expect(Object.keys(one)).toEqual(["today", "note", "missing_cards"]);
    }
    expect(await counts()).toEqual(before);
    expect(fakes.sendSms).not.toHaveBeenCalled();
    const source = readFileSync(new URL("./maya/paymentsCheck.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/from ["'][^"']*stripe[^"']*["']|import\(["'][^"']*stripe/i);
    expect(source).not.toMatch(/\.(insert|update|delete)\(/);
  });
});
