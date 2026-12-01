// Step 1 (owner-approved 2026-12-01): Instinct sees the customer's LeadFlow appointments when it answers a text.
// A REAL local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1), the real lookups, invented customers. Read-only checks
// plus one booking-change assessment; nothing is sent.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { bookingAssignments, bookings, leadflowJobs, schedulingTeams } from "../../drizzle/schema";
import { createPublicBookingPriceSnapshot } from "../../shared/publicBookingPricing";
import { getEasternBusinessDate } from "../leadflowJobsService";
import { businessLocalDateTimeToUtcMs } from "../utils/businessTime";
import { readVoiceCustomerBookingContext } from "./voiceCustomerBookingLookup";
import { createSmsCustomerRecordsReader } from "./smsCustomerRecords";
import * as actions from "./claudeBookingActions";
import { createClaudeCustomerTaskPersistence } from "./claudeCustomerTasksStore";

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, seq = 0, team = 0;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = () => getEasternBusinessDate();
const iso = (date: string, time: string) => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();

/** A LeadFlow booking as it really sits: status "needs_attention" (booked) or "completed" (after a signed-off cleaning). */
async function customer(options: { status: string; recurrence: "weekly" | "one-time"; visits: Array<{ in: number; status: string }> }) {
  const n = ++seq, phone = `+1302559${String(n).padStart(4, "0")}`, now = new Date(), first = addDays(today(), options.visits[0].in);
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `MIB-SEE${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "c".repeat(64), source: "popup", status: options.status, availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "card_on_file",
    customerName: `Nicholas Fictional ${n}`, customerPhone: phone, customerEmail: `see${n}@example.invalid`, serviceId: "standard", serviceName: "Standard Cleaning",
    bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: `${n} Weldon Test Ave`, requestedLocalDate: first, requestedLocalTime: "08:30",
    requestedTimeZone: "America/New_York", requestedStartAt: businessLocalDateTimeToUtcMs(first, "08:30", "America/New_York"), recurrence: options.recurrence,
    pricingVersion: "public-book-v2", firstCleaningTotalCents: 18000, futureVisitTotalCents: options.recurrence === "one-time" ? null : 16000,
    priceSnapshot: createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: "standard", bedrooms: 2, bathrooms: 1, homeType: "House", condition: 5, maidCount: 1, hourCount: 1,
      extras: [], recurrence: options.recurrence, arrivalPreference: { mode: "exact", startLocalTime: "08:30", endLocalTime: "10:30" } } as any), createdAt: now, updatedAt: now } as any);
  const bookingId = Number((inserted as any).insertId);
  await db.insert(bookingAssignments).values({ bookingId, teamId: team, teamName: "Fictional Team See", status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
  for (const [index, visit] of options.visits.entries()) {
    const date = addDays(today(), visit.in);
    await db.insert(leadflowJobs).values({ origin: index === 0 ? "native_booking" : "leadflow_recurrence", bookingId, jobDate: date, serviceDateTime: iso(date, "08:30"),
      customerName: `Nicholas Fictional ${n}`, customerPhone: phone, jobAddress: `${n} Weldon Test Ave`, serviceName: "Standard Cleaning", bookingStatus: visit.status,
      teamId: team, teamName: "Fictional Team See", jobTotalCents: 18000, frequency: options.recurrence === "one-time" ? "One time" : "Weekly" } as any);
  }
  return { phone, bookingId };
}
const recordsFor = (phone: string) => createSmsCustomerRecordsReader(db, readVoiceCustomerBookingContext)({ sessionId: 1, fromPhone: phone } as any);

run("Step 1: Instinct sees LeadFlow appointments (local TiDB)", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool);
    for (const table of ["bookings", "booking_assignments", "leadflow_jobs", "scheduling_teams", "ops_chat_messages", "conversation_sessions", "booking_series"]) await pool.query(`DELETE FROM \`${table}\``);
    team = Number(((await db.insert(schedulingTeams).values({ name: "Fictional Team See" } as any))[0] as any).insertId);
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; });

  it("the cause: the older lookup shows NO upcoming booking for a booked LeadFlow customer (status “needs attention”)", async () => {
    const c = await customer({ status: "needs_attention", recurrence: "one-time", visits: [{ in: 4, status: "assigned" }] });
    const old = await readVoiceCustomerBookingContext(db, c.phone);
    expect(old.upcomingBooking).toBeNull();
  });

  it("the fix: “Do I have a cleaning booked?” — the AI is told the next appointment: date, time, arrival window, address, service, team", async () => {
    const c = await customer({ status: "needs_attention", recurrence: "weekly", visits: [{ in: 4, status: "assigned" }, { in: 11, status: "assigned" }] });
    const records = await recordsFor(c.phone);
    expect(records.bookingContext).toMatchObject({ customerFound: true, upcomingBooking: { status: "confirmed", timing: "upcoming", date: addDays(today(), 4), time: "08:30",
      arrivalWindow: "08:30-10:30", service: "Standard Cleaning", address: expect.stringContaining("Weldon Test Ave"), team: "Fictional Team See", frequency: "weekly" } });
    expect((records.bookingContext as any).scheduledVisits).toEqual([
      expect.objectContaining({ date: addDays(today(), 4), time: "08:30", arrivalWindow: "08:30-10:30", team: "Fictional Team See" }),
      expect.objectContaining({ date: addDays(today(), 11), time: "08:30" })]);
  });

  it("a regular customer marked “completed” after a cleaning: their next cleanings are still seen, and can still be changed", async () => {
    const c = await customer({ status: "completed", recurrence: "weekly", visits: [{ in: -3, status: "completed" }, { in: 4, status: "assigned" }, { in: 11, status: "assigned" }] });
    expect((await actions.upcomingVisits(db, c.phone, undefined, { includeContinuations: true })).map(visit => visit.date)).toEqual([addDays(today(), 4), addDays(today(), 11)]);
    expect((await recordsFor(c.phone)).bookingContext).toMatchObject({ upcomingBooking: { date: addDays(today(), 4) } });
    // A booking change on it is not refused as "The booking is completed".
    const persistence = createClaudeCustomerTaskPersistence(), quote = "Can we skip next week's cleaning?";
    const id = await db.transaction(async (tx: any) => {
      const taskId = await persistence.createTask(tx, { sessionId: 1, customerName: "Nicholas", customerPhone: c.phone, sourceMessageId: `see-${Date.now()}`, sourceText: quote,
        receivedAt: Date.now(), receivingPhoneNumberId: "PN-1", receivingPhoneNumber: "+13025550100" },
        { replyText: "We'll take care of it.", task: { title: "Skip", items: [{ title: "Skip", evidenceQuote: quote }], bookingAction: null } }, `see:${Date.now()}`);
      await actions.attachProposedBookingAction(tx, { id: taskId!, items: [{ id: "item-1", evidenceQuote: quote }] },
        { type: "skip_visit", visitDate: addDays(today(), 4), newDate: null, newTime: null, evidenceQuote: quote }, quote);
      return taskId!;
    });
    const assessment = (await actions.getBookingActionView(db, id))!.assessment!;
    expect(assessment.manualReasons.join(" ")).not.toMatch(/The booking is completed/);
    expect(assessment.visit?.date).toBe(addDays(today(), 4));
  });

  it("a finished one-time booking and a cancelled booking stay closed (nothing upcoming)", async () => {
    const done = await customer({ status: "completed", recurrence: "one-time", visits: [{ in: 2, status: "assigned" }] });
    const cancelled = await customer({ status: "cancelled", recurrence: "weekly", visits: [{ in: 5, status: "assigned" }] });
    for (const c of [done, cancelled]) {
      expect(await actions.upcomingVisits(db, c.phone, undefined, { includeContinuations: true })).toEqual([]);
      expect((await recordsFor(c.phone)).bookingContext).toMatchObject({ upcomingBooking: null });
    }
  });

  it("a cancelled or skipped appointment is never shown; the next active one is", async () => {
    const c = await customer({ status: "needs_attention", recurrence: "weekly", visits: [{ in: 3, status: "cancelled" }, { in: 10, status: "assigned" }] });
    expect((await recordsFor(c.phone)).bookingContext).toMatchObject({ upcomingBooking: { date: addDays(today(), 10) } });
  });
});
