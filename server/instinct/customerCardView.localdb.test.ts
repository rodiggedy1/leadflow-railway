// "What Instinct knows" in the conversation (owner-approved 2026-12-01, option 1). A REAL local throwaway TiDB
// (BOOKING_ACTIONS_TEST_DB on 127.0.0.1), invented customers and fictional card details. Read-only; nothing is sent.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { CLAUDE_CUSTOMER_TASK_ACTION } from "../../shared/claudeCustomerTasks";
import { bookingPaymentProfiles, bookings, leadflowJobs } from "../../drizzle/schema";
import { getEasternBusinessDate } from "../leadflowJobsService";
import { businessLocalDateTimeToUtcMs } from "../utils/businessTime";
import { readCustomerCard } from "./customerCard";
import { conversationCustomerCard } from "./customerCardView";

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, seq = 0;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = () => getEasternBusinessDate();

async function session(phone: string) {
  const [result] = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, ?, ?)", [phone, "View Fictional", "[]"]) as any;
  return Number(result.insertId);
}
async function task(sessionId: number, title: string, status: "unclaimed" | "claimed" | "done") {
  await pool.query("INSERT INTO ops_chat_messages (channel, quickAction, sessionId, authorName, authorRole, body, metadata) VALUES ('command', ?, ?, 'Instinct', 'office', ?, ?)",
    [CLAUDE_CUSTOMER_TASK_ACTION, sessionId, title, JSON.stringify({ task: { title, status, items: [{ title, completedAt: null }] } })]);
}
async function booking(phone: string) {
  const n = ++seq, now = new Date(), date = addDays(today(), 4);
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `MIB-VIEW${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "e".repeat(64), source: "popup", status: "needs_attention", availabilityStatus: "requested", assignmentStatus: "assigned",
    paymentStatus: "card_on_file", paymentMethod: "card", customerName: "View Fictional", customerPhone: phone, customerEmail: "view@example.invalid",
    serviceId: "standard", serviceName: "Standard Cleaning", bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: `${n} View Test Ln, Columbia, MD`,
    requestedLocalDate: date, requestedLocalTime: "09:00", requestedTimeZone: "America/New_York", requestedStartAt: businessLocalDateTimeToUtcMs(date, "09:00", "America/New_York"),
    recurrence: "weekly", pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: 15000, priceSnapshot: {}, createdAt: now, updatedAt: now } as any);
  const bookingId = Number((inserted as any).insertId);
  await db.insert(bookingPaymentProfiles).values({ bookingId, funnelRecordId: 910000 + n, paymentStatus: "card_on_file", version: 1, cardBrand: "visa", cardLast4: "1881",
    stripeCustomerId: `cus_view${n}`, stripePaymentMethodId: `pm_view${n}`, createdAt: now, updatedAt: now } as any);
  await db.insert(leadflowJobs).values({ origin: "native_booking", bookingId, jobDate: date, serviceDateTime: new Date(businessLocalDateTimeToUtcMs(date, "09:00", "America/New_York")).toISOString(),
    customerName: "View Fictional", customerPhone: phone, jobAddress: "x", serviceName: "Standard Cleaning", bookingStatus: "assigned", teamName: "Fictional Team View", jobTotalCents: 20000 } as any);
}

run("What Instinct knows: the panel in the conversation (local TiDB, read-only)", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool);
    for (const table of ["bookings", "booking_payment_profiles", "booking_assignments", "leadflow_jobs", "ops_chat_messages", "conversation_sessions"]) await pool.query(`DELETE FROM \`${table}\``);
  });
  afterAll(async () => { await pool?.end(); });

  it("a customer's conversation shows the same card Instinct reads, their next cleaning and only THIS conversation's open requests", async () => {
    const phone = "+13025562001";
    await booking(phone);
    const sessionId = await session(phone), other = await session("+13025562002");
    await task(sessionId, "Confirm the gate code", "claimed");
    await task(sessionId, "Already finished", "done");
    await task(other, "Someone else's request", "unclaimed");
    const view = await conversationCustomerCard(db, sessionId);
    expect(view!.customerCard).toEqual(await readCustomerCard(db, phone)); // exactly what the AI is given
    expect(view!.customerCard!.bookings[0]).toMatchObject({ service: "Standard Cleaning", howOften: "every week", payment: "Visa ending 1881 on file (charged after the cleaning)" });
    expect(view!.scheduledVisits).toEqual([expect.objectContaining({ date: addDays(today(), 4), team: "Fictional Team View" })]);
    expect(view!.openRequests).toEqual([{ title: "Confirm the gate code", status: "claimed" }]);
    expect(JSON.stringify(view)).not.toMatch(/pm_view|cus_view/); // never a payment-system id
  });

  it("a new lead (no LeadFlow booking) and a missing conversation show nothing", async () => {
    expect(await conversationCustomerCard(db, await session("+13025562999"))).toBeNull();
    expect(await conversationCustomerCard(db, 99_999_999)).toBeNull();
  });

  it("reading it changes nothing", async () => {
    const count = async () => Object.fromEntries(await Promise.all(["bookings", "leadflow_jobs", "ops_chat_messages", "conversation_sessions"].map(async table =>
      [table, ((await pool.query(`SELECT COUNT(*) AS n FROM \`${table}\``)) as any)[0][0].n])));
    const before = await count();
    const [first] = ((await pool.query("SELECT id FROM conversation_sessions ORDER BY id LIMIT 1")) as any)[0];
    await conversationCustomerCard(db, Number(first.id));
    expect(await count()).toEqual(before);
  });
});
