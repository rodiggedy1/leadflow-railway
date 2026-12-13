// Lead review on a REAL local TiDB (invented people and 555 phone numbers only; nothing is sent, nothing is written by the review).
// Runs only when LEAD_CALLS_TEST_DB points at a local throwaway database (mysql://root@127.0.0.1:<port>/<db>) that already has
// the base schema; the test creates lead_call_attempts / lead_followup_texts from migrations 0086 / 0087 (no new table or column).
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { runLeadReview } from "./leadReview";

const url = process.env.LEAD_CALLS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
const NOW = Date.now();
const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;

async function session(name: string, phone: string, extra: Record<string, unknown> = {}): Promise<number> {
  const row = { leadName: name, leadPhone: phone, stage: "QUOTE_SENT", messageHistory: "[]", leadSource: "form", createdAt: new Date(NOW - 2 * DAY), updatedAt: new Date(NOW - DAY), ...extra };
  const columns = Object.keys(row);
  const [result] = await pool.query(`INSERT INTO conversation_sessions (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, Object.values(row)) as any;
  return Number(result.insertId);
}
const history = (...items: Array<[string, number, string]>) => JSON.stringify(items.map(([role, ts, content]) => ({ role, ts, content })));

async function snapshot(): Promise<string> {
  const parts: unknown[] = [];
  for (const table of ["conversation_sessions", "bookings", "booking_funnel_records", "lead_call_attempts", "lead_followup_texts"]) {
    const [rows] = await pool.query(`SELECT * FROM ${table} ORDER BY 1`);
    parts.push(rows);
  }
  return JSON.stringify(parts);
}

run("lead review on a real local TiDB", () => {
  const T0 = NOW - 2 * DAY;
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 8 });
    db = drizzle(pool);
    for (const [table, file] of [["lead_call_attempts", "0086_create_lead_call_attempts"], ["lead_followup_texts", "0087_create_lead_followup_texts"]]) {
      await pool.query(`DROP TABLE IF EXISTS ${table}`);
      await pool.query(readFileSync(`server/versioned-migrations/${file}.sql`, "utf8"));
    }
    await pool.query("DELETE FROM conversation_sessions WHERE leadPhone LIKE '+1610555%'");
    await pool.query("DELETE FROM booking_funnel_records WHERE customerPhone LIKE '+1610555%'");
    await pool.query("DELETE FROM bookings WHERE customerPhone LIKE '+1610555%'");

    // Ana: replied, got the booking link (text + link record that she started), then silence.
    await session("Ana Test", "+16105550101", { createdAt: new Date(T0), messageHistory: history(
      ["assistant", T0 + 2 * MIN, "Hi Ana! Your 2 bed cleaning is $180."], ["user", T0 + 20 * MIN, "Sounds good, how do I book?"],
      ["assistant", T0 + 21 * MIN, "Here you go: https://quote.maidinblack.com/book/mib-ana-1a2b3c4d5e"]) });
    await pool.query(`INSERT INTO booking_funnel_records (publicFunnelNumber, idempotencyKey, commandHash, source, stage, customerName, customerPhone, firstCleaningTotalCents, createdAt, updatedAt)
      VALUES ('mib-ana-1a2b3c4d5e', 'idem-ana-000000000000000000000000001', REPEAT('a', 64), 'customer-booking-link', 'payment_incomplete', 'Ana Test', '+16105550101', 18000, ?, ?)`,
      [new Date(T0 + 21 * MIN), new Date(T0 + 30 * MIN)]);
    // Ben: Thumbtack, booked (a booking row after the lead), and an older conversation from last year (returning customer).
    await session("Ben Test", "+16105550102", { leadSource: "inbound-sms", createdAt: new Date(NOW - 400 * DAY), updatedAt: new Date(NOW - 400 * DAY) });
    await session("Ben Test", "+16105550102", { leadSource: "thumbtack", createdAt: new Date(T0 + HOUR), messageHistory: history(["assistant", T0 + HOUR + 3 * MIN, "Hi Ben, it's $210"]) });
    await pool.query(`INSERT INTO bookings (publicBookingNumber, idempotencyKey, commandHash, source, customerName, customerPhone, customerEmail, serviceId, serviceName,
        bedrooms, bathrooms, extras, specialRequestNotes, address, requestedLocalDate, requestedLocalTime, requestedTimeZone, requestedStartAt, pricingVersion,
        firstCleaningTotalCents, priceSnapshot, createdAt, updatedAt)
      VALUES ('LR-TEST-1', 'idem-ben-000000000000000000000000001', REPEAT('b', 64), 'test', 'Ben Test', '+16105550102', 'ben@example.com', 'standard', 'Standard',
        2, 1, '[]', '[]', '1 Test St', '2026-12-20', '10:00', 'America/New_York', ?, 'test', 21000, '{}', ?, ?)`,
      [NOW + 7 * DAY, new Date(T0 + 2 * HOUR), new Date(T0 + 2 * HOUR)]);
    // Cy: a form lead we called twice and texted, never replied.
    await session("Cy Test", "+16105550103", { createdAt: new Date(T0 + 3 * HOUR), messageHistory: history(["assistant", T0 + 3 * HOUR + 4 * MIN, "Hi Cy, your price is $150"]) });
    for (const [i, at] of [T0 + 3 * HOUR + 5 * MIN, T0 + DAY].entries()) {
      await pool.query(`INSERT INTO lead_call_attempts (callKey, source, sessionId, leadPhone, direction, agentName, startedAtMs, durationSec, outcome, createdAtMs, updatedAtMs)
        VALUES (?, 'quo', NULL, '6105550103', 'outgoing', 'Maria Test', ?, 0, 'no_answer', ?, ?)`, [`quo:lr-${i}`, at, at, at]);
    }
    // An existing-customer conversation (not a lead source) is never listed.
    await session("Dee Customer", "+16105550104", { leadSource: "existing-customer", createdAt: new Date(NOW - HOUR) });
  });
  afterAll(async () => {
    await pool.query("DELETE FROM conversation_sessions WHERE leadPhone LIKE '+1610555%'");
    await pool.query("DELETE FROM booking_funnel_records WHERE customerPhone LIKE '+1610555%'");
    await pool.query("DELETE FROM bookings WHERE customerPhone LIKE '+1610555%'");
    await pool.query("DROP TABLE IF EXISTS lead_call_attempts");
    await pool.query("DROP TABLE IF EXISTS lead_followup_texts");
    await pool.end();
  });

  it("reads the newest leads (one per phone) and says where each stopped, without changing anything", async () => {
    const before = await snapshot();
    const review = await runLeadReview(db, 30, NOW);
    expect(await snapshot()).toBe(before);

    const mine = review.rows.filter(r => ["Ana", "Ben", "Cy", "Dee"].includes(r.firstName));
    expect(mine.map(r => [r.firstName, r.source, r.outcome, r.returning])).toEqual([
      ["Cy", "form", "never_replied", false],
      ["Ben", "thumbtack", "booked", true],
      ["Ana", "form", "quiet_after_link", false],
    ]);
    const ana = mine.find(r => r.firstName === "Ana")!;
    expect(ana).toMatchObject({ firstContactMin: 2, replies: 1, linkKind: "book", linkStage: "payment_incomplete", repliedAfterLink: false, chasesAfterLink: 0 });
    expect(mine.find(r => r.firstName === "Cy")).toMatchObject({ callsOut: 2, firstContactMin: 4, replies: 0 });
    expect(review.text).toContain("BOOKING LINK made (book), now at stage \"payment_incomplete\", first cleaning $180");
    expect(review.text).toContain("CALL — We called (Maria Test): no_answer");
    expect(review.text).not.toMatch(/6105550101|ben@example\.com|mib-ana-1a2b3c4d5e/);
  });
});
