// Booking changes against a REAL local TiDB (test data only), with the real booking functions, the real
// Instinct verifier and concurrent connections. Runs only when BOOKING_ACTIONS_TEST_DB points at a local
// throwaway database (for example mysql://root@127.0.0.1:4012/leadflow_test); skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq, sql } from "drizzle-orm";
import { bookingPaymentProfiles, bookings, bookingSeries, leadflowJobs, opsChatMessages, paymentAuthorizations } from "../../drizzle/schema";
import { customerTaskSchema } from "../../shared/claudeCustomerTasks";
import { createPublicBookingPriceSnapshot } from "../../shared/publicBookingPricing";
import { createBookingArrivalPreference } from "../../shared/bookingArrival";
import { getEasternBusinessDate } from "../leadflowJobsService";
import { nativeBookingFrequency, NATIVE_BOOKING_OPERATIONAL_ORIGIN } from "../bookingLifecycleService";
import { businessLocalDateTimeToUtcMs } from "../utils/businessTime";
import { createLazyReadDb } from "./readDb";
import { createClaudeCustomerTaskPersistence } from "./claudeCustomerTasksStore";
import * as actions from "./claudeBookingActions";

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;

let pool: mysql.Pool, db: actions.BookingActionDb;
const readDb = local ? createLazyReadDb({ databaseUrl: () => url }) : undefined;
const verifyOptions = () => ({ readDb, env: { DATABASE_URL: url } });
const ana = { id: "11", name: "Ana" }, ben = { id: "12", name: "Ben" };
let seq = 0;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = () => getEasternBusinessDate();
const iso = (date: string, time: string) => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();

async function booking(options: { phone: string; email?: string; date: string; time: string; recurrence?: "one-time" | "weekly"; paymentStatus?: string; window?: "morning" }) {
  const n = ++seq, recurrence = options.recurrence ?? "one-time";
  const arrival = options.window ? createBookingArrivalPreference("preferred", "morning") : undefined;
  const snapshot = createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: "standard", bedrooms: 2, bathrooms: 1, homeType: "House",
    condition: 5, maidCount: 1, hourCount: 1, extras: [], recurrence: recurrence === "one-time" ? "one-time" : "weekly", ...(arrival ? { arrivalPreference: arrival } : {}) } as any);
  const now = new Date();
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-T${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "a".repeat(64), source: "public", status: "needs_attention", availabilityStatus: "requested", assignmentStatus: "assigned",
    paymentStatus: options.paymentStatus ?? "card_on_file", customerName: "Maya Lane", customerPhone: options.phone, customerEmail: options.email ?? "maya@example.com",
    serviceId: "standard", serviceName: "Standard cleaning", bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: "123 Main St",
    requestedLocalDate: options.date, requestedLocalTime: options.time, requestedTimeZone: "America/New_York",
    requestedStartAt: businessLocalDateTimeToUtcMs(options.date, options.time, "America/New_York"), recurrence,
    pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: recurrence === "one-time" ? null : 18000,
    priceSnapshot: snapshot, createdAt: now, updatedAt: now });
  const id = Number((inserted as any).insertId);
  if (recurrence !== "one-time") await db.insert(bookingSeries).values({ bookingId: id, status: "intent_pending", frequency: recurrence,
    anchorLocalDate: options.date, anchorLocalTime: options.time, timeZone: "America/New_York", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, createdAt: now, updatedAt: now });
  return id;
}
async function visit(bookingId: number, date: string, time: string, extra: Partial<typeof leadflowJobs.$inferInsert> = {}) {
  const [row] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
  const [inserted] = await db.insert(leadflowJobs).values({ origin: NATIVE_BOOKING_OPERATIONAL_ORIGIN, bookingId, jobDate: date, serviceDateTime: iso(date, time),
    customerName: row.customerName, customerPhone: row.customerPhone, customerEmail: row.customerEmail, jobAddress: row.address, serviceName: row.serviceName,
    bedrooms: 2, bathrooms: 1, extras: "[]", frequency: nativeBookingFrequency(row.recurrence), bookingStatus: "assigned", teamName: "Team A", teamId: 1,
    jobTotalCents: 20000, ...extra });
  return Number((inserted as any).insertId);
}
async function task(phone: string, inboundText: string, proposal: unknown, items = [{ title: "Move the cleaning", evidenceQuote: inboundText }]) {
  const persistence = createClaudeCustomerTaskPersistence();
  return db.transaction(async tx => {
    const n = ++seq;
    const id = await persistence.createTask(tx, { sessionId: 900 + n, customerName: "Maya Lane", customerPhone: phone, sourceMessageId: `AC-msg-${Date.now()}-${n}`,
      sourceText: inboundText, receivedAt: Date.now(), receivingPhoneNumberId: "PN-test", receivingPhoneNumber: "+13025550100" },
      { replyText: "We'll take care of it and confirm once it's done.", task: { title: "Booking request", items, bookingAction: proposal } }, `test-task:${Date.now()}:${n}`);
    await actions.attachProposedBookingAction(tx, { id: id!, items: items.map((item, index) => ({ id: `item-${index + 1}`, evidenceQuote: item.evidenceQuote })) }, proposal, inboundText);
    return id!;
  });
}
const jobOf = async (id: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, id)))[0];
const bookingOf = async (id: number) => (await db.select().from(bookings).where(eq(bookings.id, id)))[0];
const taskOf = async (id: number) => customerTaskSchema.parse(JSON.parse((await db.select().from(opsChatMessages).where(eq(opsChatMessages.id, id)))[0].metadata!).task);
const localTime = (value: string | null) => new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(value!));
let phoneSeq = 100;
const newPhone = () => `+1302555${String(++phoneSeq).padStart(4, "0")}`;

run("booking changes on a real local TiDB", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! });
    db = drizzle(pool) as unknown as actions.BookingActionDb;
    // Local throwaway test database only (the address check above refuses anything but 127.0.0.1).
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "ops_chat_messages", "booking_payment_profiles", "payment_authorizations",
      "booking_cash_app_payments", "cleaner_portal_job_progress"]) await pool.query(`DELETE FROM \`${table}\``);
  });
  afterAll(async () => { await pool?.end(); await (readDb as any)?.close?.(); });
  beforeEach(() => { process.env.DATABASE_URL = url; });

  it("reschedules the booking's own visit: booking and visit move together, once, then verify; task stays in its existing format", async () => {
    const phone = newPhone(), date = addDays(today(), 10), newDate = addDays(today(), 12);
    const b = await booking({ phone, date, time: "10:00" }); const j = await visit(b, date, "10:00");
    const id = await task(phone, "Can we move it to Friday at 2pm?", { type: "reschedule_visit", visitDate: date, newDate, newTime: "14:00", evidenceQuote: "move it to Friday at 2pm" });
    const view = await actions.getBookingActionView(db, id);
    expect(view!.assessment).toMatchObject({ executable: true, manualReasons: [], visit: { jobId: j, canonicalVisit: true }, effectiveNewTime: "14:00" });
    expect(view!.record.itemId).toBe("item-1");
    await expect(actions.executeBookingAction(db, id, { revision: 1, jobId: j, availabilityConfirmed: false }, ana)).rejects.toThrow(/availability/);
    const first = await actions.executeBookingAction(db, id, { revision: 1, jobId: j, availabilityConfirmed: true }, ana);
    expect(first.executedNow).toBe(true);
    const again = await actions.executeBookingAction(db, id, { revision: 1, jobId: j, availabilityConfirmed: true }, ana);
    expect(again.executedNow).toBe(false);
    expect(await bookingOf(b)).toMatchObject({ requestedLocalDate: newDate, requestedLocalTime: "14:00" });
    const job = await jobOf(j); expect(job.jobDate).toBe(newDate); expect(localTime(job.serviceDateTime)).toBe("14:00");
    expect((await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, b))).length).toBe(1);
    const verified = await actions.verifyBookingAction(db, id, ana, verifyOptions());
    expect(verified.status).toBe("verified");
    expect(verified.confirmation!.text).toContain("you're all set! Your cleaning has been moved to");
    const saved = await taskOf(id);
    expect(saved.status).toBe("claimed"); expect(saved.owner).toEqual(ana);
    expect(saved.items[0].completedBy).toEqual(ana);
    expect(Object.keys(saved)).not.toContain("bookingAction");
  });

  it("keeps an existing arrival window: the date moves, the window start and the stored window stay", async () => {
    const phone = newPhone(), date = addDays(today(), 10), newDate = addDays(today(), 13);
    const b = await booking({ phone, date, time: "08:00", window: "morning" }); const j = await visit(b, date, "08:00");
    const before = await bookingOf(b);
    const id = await task(phone, "Please move it to Saturday", { type: "reschedule_visit", visitDate: date, newDate, newTime: null, evidenceQuote: "move it to Saturday" });
    const view = await actions.getBookingActionView(db, id);
    expect(view!.assessment!.effectiveNewTime).toBe("08:00");
    expect(view!.assessment!.warnings.join(" ")).toContain("arrival window (8:00 AM–12:00 PM)");
    await actions.executeBookingAction(db, id, { revision: 1, jobId: j, availabilityConfirmed: true }, ana);
    const after = await bookingOf(b);
    expect(after).toMatchObject({ requestedLocalDate: newDate, requestedLocalTime: "08:00" });
    expect(after.priceSnapshot).toEqual(before.priceSnapshot);
    expect(after.firstCleaningTotalCents).toBe(before.firstCleaningTotalCents);
    const verified = await actions.verifyBookingAction(db, id, ana, verifyOptions());
    expect(verified.status).toBe("verified");
    expect(verified.confirmation!.text).toContain("with your arrival window of 8:00 AM–12:00 PM");
    // Owner, 2026-12-01 (#6): a different time than the arrival window is done. The cleaning moves to exactly that time,
    // the confirmation states that time, and the booking's stored price record is left untouched.
    const id2 = await task(phone, "move it to 3pm", { type: "reschedule_visit", visitDate: newDate, newDate: addDays(newDate, 1), newTime: "15:00", evidenceQuote: "move it to 3pm" });
    const view2 = await actions.getBookingActionView(db, id2);
    expect(view2!.assessment).toMatchObject({ executable: true, manualReasons: [], effectiveNewTime: "15:00" });
    expect(view2!.assessment!.warnings.join(" ")).toContain("The customer asked for 3:00 PM: the cleaning moves to exactly that time");
    await actions.executeBookingAction(db, id2, { revision: 1, jobId: j, availabilityConfirmed: true }, ana);
    expect(await bookingOf(b)).toMatchObject({ requestedLocalDate: addDays(newDate, 1), requestedLocalTime: "15:00" });
    expect((await bookingOf(b)).priceSnapshot).toEqual(before.priceSnapshot);
    const verified2 = await actions.verifyBookingAction(db, id2, ana, verifyOptions());
    expect(verified2.status).toBe("verified");
    expect(verified2.confirmation!.text).toContain("3:00 PM"); expect(verified2.confirmation!.text).not.toContain("arrival window");
    // Wherever the appointment is shown (Instinct, task cards), it now shows the exact time, not the old window.
    const visits = await actions.taskUpcomingVisits(db, id2);
    expect(visits.find(row => row.jobId === j)).toMatchObject({ time: "15:00", arrivalWindow: null });
  });

  it("moves a later recurring visit with the existing visit-only path; the series continues", async () => {
    const phone = newPhone(), first = addDays(today(), 7), second = addDays(today(), 14), moved = addDays(today(), 16);
    const b = await booking({ phone, date: first, time: "09:00", recurrence: "weekly" });
    await visit(b, first, "09:00"); const j2 = await visit(b, second, "09:00");
    const id = await task(phone, "Can you do the one after on Thursday instead?", { type: "reschedule_visit", visitDate: second, newDate: moved, newTime: null, evidenceQuote: "Thursday instead" });
    const view = await actions.getBookingActionView(db, id);
    expect(view!.assessment).toMatchObject({ executable: true, visit: { jobId: j2, canonicalVisit: false } });
    await actions.executeBookingAction(db, id, { revision: 1, jobId: j2, availabilityConfirmed: true }, ana);
    expect((await jobOf(j2)).jobDate).toBe(moved);
    expect(await bookingOf(b)).toMatchObject({ requestedLocalDate: first });
    const jobs = await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, b));
    expect(jobs.map(job => job.jobDate).sort()).toEqual([first, moved, addDays(second, 7)].sort());
    expect((await actions.verifyBookingAction(db, id, ana, verifyOptions())).status).toBe("verified");
  });

  // Owner, 2026-12-01: money on the booking no longer stops a cancellation. The booking is cancelled, the money is left
  // exactly as it is (nothing refunded, released or charged) and noted for staff.
  // Owner-approved 2026-12-01: a conversation with no saved name uses the name on the customer's LeadFlow booking.
  it("no name on the conversation: the card, the confirmation text and Instinct's customer card use the booking's name", async () => {
    const { createClaudeCustomerTasksStore } = await import("./claudeCustomerTasksStore");
    const { readCustomerCard } = await import("./customerCard");
    const phone = newPhone(), date = addDays(today(), 8);
    const b = await booking({ phone, date, time: "11:00" }); const j = await visit(b, date, "11:00");
    await db.update(bookings).set({ customerName: "Sarah Quinn" }).where(eq(bookings.id, b));
    const persistence = createClaudeCustomerTaskPersistence(), n = ++seq, inbound = "Please cancel my cleaning";
    const proposal = { type: "cancel_visit", visitDate: date, newDate: null, newTime: null, evidenceQuote: "cancel my cleaning" };
    const unnamed = await db.transaction(async tx => {
      const id = await persistence.createTask(tx, { sessionId: 950 + n, customerName: null, customerPhone: phone, sourceMessageId: `NM-msg-${Date.now()}-${n}`,
        sourceText: inbound, receivedAt: Date.now(), receivingPhoneNumberId: "PN-test", receivingPhoneNumber: "+13025550100" },
        { replyText: "We'll take care of it.", task: { title: "Cancel", items: [{ title: "Cancel", evidenceQuote: inbound }], bookingAction: proposal } }, `nm-task:${Date.now()}:${n}`);
      await actions.attachProposedBookingAction(tx, { id: id!, items: [{ id: "item-1", evidenceQuote: inbound }] }, proposal, inbound);
      return id!;
    });
    const named = await task(phone, inbound, null);                 // a conversation with its own saved name keeps it
    const stranger = await db.transaction(async tx => (await persistence.createTask(tx, { sessionId: 990 + n, customerName: null, customerPhone: newPhone(),
      sourceMessageId: `NM-msg2-${Date.now()}-${n}`, sourceText: "hi", receivedAt: Date.now(), receivingPhoneNumberId: "PN-test", receivingPhoneNumber: "+13025550100" },
      { replyText: "Hi!", task: { title: "New lead", items: [{ title: "Reply", evidenceQuote: "hi" }] } }, `nm-task2:${Date.now()}:${n}`))!);
    // 1. The cards: the list and a single task.
    const store = createClaudeCustomerTasksStore(db as any), list = await store.list();
    expect(list.find(row => row.id === unnamed)!.customerName).toBe("Sarah Quinn");
    expect(list.find(row => row.id === named)!.customerName).toBe("Maya Lane");
    expect(list.find(row => row.id === stranger)!.customerName).toBeNull();   // no booking: still "Customer" on the card
    expect((await store.get(unnamed))!.customerName).toBe("Sarah Quinn");
    // Display only: the stored task keeps no name.
    const [stored] = await db.select().from(opsChatMessages).where(eq(opsChatMessages.id, unnamed));
    expect(JSON.parse(String(stored.metadata)).customerName ?? null).toBeNull();
    // 3. The confirmation text greets them by first name.
    await actions.executeBookingAction(db, unnamed, { revision: 1, jobId: j, availabilityConfirmed: false }, ana);
    const verified = await actions.verifyBookingAction(db, unnamed, ana, verifyOptions());
    expect(verified.confirmation!.text).toMatch(/^Hi Sarah,/);
    // 2. Instinct's customer card carries the name.
    expect((await readCustomerCard(db as any, phone))!.name).toBe("Sarah Quinn");
  });

  it("cancels a one-time booking; with a payment, a card hold or Cash App it still cancels and leaves the money untouched", async () => {
    const phone = newPhone(), date = addDays(today(), 9);
    const b = await booking({ phone, date, time: "11:00" }); const j = await visit(b, date, "11:00");
    const id = await task(phone, "Please cancel my cleaning", { type: "cancel_visit", visitDate: date, newDate: null, newTime: null, evidenceQuote: "cancel my cleaning" });
    expect((await actions.getBookingActionView(db, id))!.assessment!.executable).toBe(true);
    await actions.executeBookingAction(db, id, { revision: 1, jobId: j, availabilityConfirmed: false }, ana);
    expect((await bookingOf(b)).status).toBe("cancelled"); expect((await jobOf(j)).bookingStatus).toBe("cancelled");
    const verified = await actions.verifyBookingAction(db, id, ana, verifyOptions());
    expect(verified.status).toBe("verified");
    expect(verified.confirmation!.text).toMatch(/has been cancelled\. If you'd like to book again, just reply here\. – Maids in Black$/);

    const money = async () => ({
      holds: ((await pool.query("SELECT id, status, amountCents FROM payment_authorizations ORDER BY id")) as any)[0],
      cashApp: ((await pool.query("SELECT id, status, amountCents FROM booking_cash_app_payments ORDER BY id")) as any)[0] });
    const reasons = async (setup: (bookingId: number) => Promise<void>, options: Parameters<typeof booking>[0]) => {
      const bookingId = await booking(options); const jobId = await visit(bookingId, options.date, options.time);
      await setup(bookingId);
      const t = await task(options.phone, "Please cancel my cleaning", { type: "cancel_visit", visitDate: options.date, newDate: null, newTime: null, evidenceQuote: "cancel my cleaning" });
      const v = await actions.getBookingActionView(db, t);
      expect(v!.assessment).toMatchObject({ executable: true, manualReasons: [] });
      const paymentBefore = (await bookingOf(bookingId)).paymentStatus, moneyBefore = await money();
      await actions.executeBookingAction(db, t, { revision: 1, jobId, availabilityConfirmed: false }, ana);
      expect((await bookingOf(bookingId)).status).toBe("cancelled");
      expect((await bookingOf(bookingId)).paymentStatus).toBe(paymentBefore); // nothing refunded, released or charged
      expect(await money()).toEqual(moneyBefore);
      return v!.assessment!.warnings.join(" ");
    };
    // Owner, 2026-12-01: cancelling one appointment of a recurring booking (its first one too) is that appointment's skip,
    // the same step as staff's "Cancel this appointment only"; it is executable.
    const weeklyPhone = newPhone(), weekly = await booking({ phone: weeklyPhone, date, time: "11:00", recurrence: "weekly" }); await visit(weekly, date, "11:00");
    const asSkip = await actions.getBookingActionView(db, await task(weeklyPhone, "Please cancel my cleaning", { type: "cancel_visit", visitDate: date, newDate: null, newTime: null, evidenceQuote: "cancel my cleaning" }));
    expect(asSkip!.record.request.type).toBe("skip_visit");
    expect(asSkip!.assessment).toMatchObject({ executable: true, manualReasons: [] });
    expect(await reasons(async () => {}, { phone: newPhone(), date, time: "11:00", paymentStatus: "captured" })).toContain('Money on this booking: payment status is "captured"');
    expect(await reasons(async bookingId => {
      const now = new Date();
      const [profile] = await db.insert(bookingPaymentProfiles).values({ bookingId, funnelRecordId: 700000 + ++seq, paymentStatus: "card_on_file", createdAt: now, updatedAt: now });
      await db.insert(paymentAuthorizations).values({ bookingPaymentProfileId: Number((profile as any).insertId), customerPhone: "+13025550000", stripeCustomerId: "cus_test",
        stripePaymentMethodId: "pm_test", amountCents: 20000, status: "authorized" });
    }, { phone: newPhone(), date, time: "11:00" })).toContain("Money on this booking: the card is pre-authorized (a card hold exists).");
    expect(await reasons(async bookingId => {
      await db.execute(sql`INSERT INTO booking_cash_app_payments (bookingId, bookingPaymentProfileId, attempt, status, amountCents, idempotencyKey, returnToken, createdAt, updatedAt)
        VALUES (${bookingId}, 1, 1, 'paid', 20000, ${`idem-${bookingId}`}, ${`ret-${bookingId}`}, NOW(3), NOW(3))`).catch(() => undefined);
      await db.update(bookings).set({ paymentStatus: "paid" }).where(eq(bookings.id, bookingId));
    }, { phone: newPhone(), date, time: "11:00" })).toMatch(/Money on this booking: (payment status is "paid"|a Cash App payment)/);
  });

  it("stopping service (owner, 2026-12-06): words like \"not interested\" never cancel or skip one cleaning of a recurring booking", async () => {
    const date = addDays(today(), 7);
    const cancel = (quote: string) => ({ type: "cancel_visit", visitDate: date, newDate: null, newTime: null, evidenceQuote: quote });
    // Marguerite's case: a weekly booking, "Not interested" → nothing is proposed, the booking is untouched, staff see why.
    for (const [text, proposal] of [["Not interested", cancel("Not interested")], ["Please stop the service", cancel("stop the service")],
      ["Cancel all my future cleanings", cancel("Cancel all my future cleanings")], ["We don't need you anymore", { ...cancel("don't need you anymore"), type: "skip_visit" }]] as const) {
      const phone = newPhone(), weekly = await booking({ phone, date, time: "15:00", recurrence: "weekly" }), job = await visit(weekly, date, "15:00");
      const id = await task(phone, text, proposal);
      expect(await actions.getBookingActionView(db, id)).toBeNull();
      const check = (await taskOf(id)).items.find(item => item.id === "stop-service-check");
      expect(check!.title).toBe("The customer may want to stop all their cleanings, so nothing was cancelled or skipped. Check with them; if so, cancel the booking in Booking CRM.");
      expect(check!.evidenceQuote).toBe(text);
      expect((await bookingOf(weekly)).status).not.toBe("cancelled");
      expect((await jobOf(job)).bookingStatus).toBe("assigned");
    }
    // One cleaning clearly meant: unchanged (a skip of that cleaning; the schedule continues).
    const clearPhone = newPhone(), clear = await booking({ phone: clearPhone, date, time: "15:00", recurrence: "weekly" }); await visit(clear, date, "15:00");
    const clearTask = await task(clearPhone, "Please cancel Friday's cleaning", cancel("cancel Friday's cleaning"));
    expect((await actions.getBookingActionView(db, clearTask))!.record.request.type).toBe("skip_visit");
    expect((await taskOf(clearTask)).items.some(item => item.id === "stop-service-check")).toBe(false);
    // A one-time booking: cancelling it is the whole service, so "not interested" still cancels it (unchanged).
    const onePhone = newPhone(), once = await booking({ phone: onePhone, date, time: "15:00" }); await visit(once, date, "15:00");
    const onceView = await actions.getBookingActionView(db, await task(onePhone, "Not interested", cancel("Not interested")));
    expect(onceView!.record.request.type).toBe("cancel_visit");
  });

  it("native bookings only: a Launch27 visit on the same phone and date is never selected", async () => {
    const phone = newPhone(), date = addDays(today(), 8);
    await booking({ phone, date: addDays(date, 30), time: "10:00" });
    await db.insert(leadflowJobs).values({ origin: "launch27_manual_import", launch27BookingId: 900000 + ++seq, jobDate: date, serviceDateTime: iso(date, "10:00"),
      customerName: "Maya Lane", customerPhone: phone, bookingStatus: "assigned", jobTotalCents: 1 });
    const id = await task(phone, "Can we move it to Friday?", { type: "reschedule_visit", visitDate: date, newDate: addDays(date, 2), newTime: null, evidenceQuote: "move it to Friday" });
    const view = await actions.getBookingActionView(db, id);
    expect(view!.assessment!.executable).toBe(false);
    expect(view!.assessment!.manualReasons[0]).toContain("No native booking visit was found");
  });

  it("Launch27 stays manual: native-only choices, Launch27 visits never executed, Launch27-only customers keep their task", async () => {
    const launch27Visit = async (phone: string, date: string) => {
      const [inserted] = await db.insert(leadflowJobs).values({ origin: "launch27_manual_import", launch27BookingId: 900000 + ++seq, jobDate: date,
        serviceDateTime: iso(date, "09:00"), customerName: "Maya Lane", customerPhone: phone, bookingStatus: "assigned", jobTotalCents: 1 });
      return Number((inserted as any).insertId);
    };
    // Customer with both a native booking and a Launch27 booking (the Launch27 visit comes first).
    const phone = newPhone(), nativeDate = addDays(today(), 9), l27Date = addDays(today(), 6);
    const b = await booking({ phone, date: nativeDate, time: "10:00" }); const j = await visit(b, nativeDate, "10:00");
    const l27 = await launch27Visit(phone, l27Date); const l27Before = await jobOf(l27);
    const mixed = await task(phone, "Can we move my cleaning?", null);
    expect((await actions.taskUpcomingVisits(db, mixed)).map(v => v.jobId)).toEqual([j]);
    // Staff point a change at the Launch27 visit anyway: it is not executable and executing is refused.
    const staff = await actions.setupBookingAction(db, mixed, { request: { type: "reschedule_visit", visitDate: l27Date, jobId: l27,
      newDate: addDays(l27Date, 2), newTime: null, evidenceQuote: null }, itemId: null }, ana);
    expect((await actions.getBookingActionView(db, mixed))!.assessment!.executable).toBe(false);
    await expect(actions.executeBookingAction(db, mixed, { revision: staff.revision, jobId: l27, availabilityConfirmed: true }, ana)).rejects.toThrow(/No native booking visit/);
    // A native proposal executed with the Launch27 visit's id is refused too.
    const nativeTask = await task(phone, "Please move my cleaning", { type: "reschedule_visit", visitDate: nativeDate, newDate: addDays(nativeDate, 1), newTime: null, evidenceQuote: "move my cleaning" });
    await expect(actions.executeBookingAction(db, nativeTask, { revision: 1, jobId: l27, availabilityConfirmed: true }, ana)).rejects.toThrow(/visit for this booking change has changed/);
    expect(await jobOf(l27)).toEqual(l27Before);
    expect(await bookingOf(b)).toMatchObject({ requestedLocalDate: nativeDate, requestedLocalTime: "10:00" });
    // Same customer (both systems): LeadFlow first (owner, 2026-12-01); the native appointment, identified unambiguously,
    // executes and verifies automatically, and the Launch27 visit is untouched.
    expect((await actions.taskBookingSource(db, nativeTask)).source).toBe("native");
    expect((await actions.getBookingActionView(db, nativeTask))!.assessment).toMatchObject({ executable: true, visit: { jobId: j } });
    expect((await actions.executeBookingAction(db, nativeTask, { revision: 1, jobId: j, availabilityConfirmed: true }, ana)).executedNow).toBe(true);
    const mixedVerified = await actions.verifyBookingAction(db, nativeTask, ana, verifyOptions());
    expect(mixedVerified.status).toBe("verified");
    expect(mixedVerified.confirmation!.text).toContain("you're all set! Your cleaning has been moved to");
    expect(await bookingOf(b)).toMatchObject({ requestedLocalDate: addDays(nativeDate, 1) });
    expect(await jobOf(l27)).toEqual(l27Before);
    // Customer with only a Launch27 booking: the task and its reply are created as usual; the change stays manual.
    const onlyPhone = newPhone(), onlyDate = addDays(today(), 7); const only = await launch27Visit(onlyPhone, onlyDate); const onlyBefore = await jobOf(only);
    const onlyTask = await task(onlyPhone, "Could you move my cleaning to Friday?", { type: "reschedule_visit", visitDate: onlyDate, newDate: addDays(onlyDate, 2), newTime: null, evidenceQuote: "move my cleaning to Friday" });
    expect(await taskOf(onlyTask)).toMatchObject({ status: "unclaimed", items: [{ title: "Move the cleaning" }] });
    expect(await actions.taskUpcomingVisits(db, onlyTask)).toEqual([]);
    const onlyView = await actions.getBookingActionView(db, onlyTask);
    expect(onlyView!.assessment).toMatchObject({ executable: false, visit: null });
    expect(onlyView!.assessment!.manualReasons[0]).toContain("No LeadFlow booking was found");
    await expect(actions.executeBookingAction(db, onlyTask, { revision: 1, jobId: only, availabilityConfirmed: true }, ana)).rejects.toThrow(/No LeadFlow booking was found/);
    expect(await jobOf(only)).toEqual(onlyBefore);
  });

  it("booking source: native, Launch27 (with its booking link id), both, or none = manual; read-only", async () => {
    const l27Job = async (phone: string, date: string, l27Id: number | null, origin = "launch27_import", bookingStatus = "assigned") => {
      const [inserted] = await db.insert(leadflowJobs).values({ origin, launch27BookingId: l27Id, jobDate: date, serviceDateTime: iso(date, "09:00"),
        customerName: "Maya Lane", customerPhone: phone, bookingStatus, jobTotalCents: 1 });
      return Number((inserted as any).insertId);
    };
    const ask = "Please cancel my cleaning next week";
    // Native only
    const nativePhone = newPhone(), nativeDate = addDays(today(), 5);
    const nb = await booking({ phone: nativePhone, date: nativeDate, time: "10:00" }); await visit(nb, nativeDate, "10:00");
    expect(await actions.taskBookingSource(db, await task(nativePhone, ask, null))).toEqual({ source: "native", launch27BookingIds: [] });
    // Launch27 only, stored in another phone format; a recent completed visit also counts, a cancelled one does not
    const l27Phone = newPhone(), digits = l27Phone.slice(2);
    const upcoming = 800000 + ++seq, recent = 800000 + ++seq, cancelled = 800000 + ++seq;
    await l27Job(`(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`, addDays(today(), 4), upcoming);
    await l27Job(l27Phone, addDays(today(), -3), recent, "launch27_import", "completed");
    await l27Job(l27Phone, addDays(today(), 8), cancelled, "launch27_import", "cancelled");
    const l27Task = await task(l27Phone, ask, null);
    const before = await db.select().from(leadflowJobs).where(sql`customerPhone LIKE ${`%${digits.slice(6)}%`}`);
    const l27Source = await actions.taskBookingSource(db, l27Task);
    expect(l27Source.source).toBe("launch27");
    expect([...l27Source.launch27BookingIds].sort()).toEqual([upcoming, recent].sort());
    expect(await db.select().from(leadflowJobs).where(sql`customerPhone LIKE ${`%${digits.slice(6)}%`}`)).toEqual(before); // read-only
    // Imported recurrence row without a booking id (no Launch27 id stored) is still Launch27
    const recPhone = newPhone(); await l27Job(recPhone, addDays(today(), 3), null, "leadflow_recurrence");
    expect(await actions.taskBookingSource(db, await task(recPhone, ask, null))).toEqual({ source: "launch27", launch27BookingIds: [] });
    // Both systems, no appointment identified yet: by customer, as before (the appointment decides once it is known)
    const bothPhone = newPhone(), bothDate = addDays(today(), 6), bothL27 = 800000 + ++seq;
    const bb = await booking({ phone: bothPhone, date: bothDate, time: "10:00" }); await visit(bb, bothDate, "10:00");
    await l27Job(bothPhone, addDays(today(), 2), bothL27);
    expect(await actions.taskBookingSource(db, await task(bothPhone, ask, null))).toEqual({ source: "both", launch27BookingIds: [bothL27] });
    // LeadFlow first at the appointment level (owner, 2026-12-01): the requested appointment decides.
    expect(await actions.taskBookingSource(db, await task(bothPhone, "Please move my cleaning", { type: "reschedule_visit", visitDate: bothDate, newDate: addDays(bothDate, 1), newTime: null, evidenceQuote: "move my cleaning" })))
      .toEqual({ source: "native", launch27BookingIds: [] });
    expect(await actions.taskBookingSource(db, await task(bothPhone, "Please move my cleaning", { type: "reschedule_visit", visitDate: addDays(today(), 2), newDate: addDays(today(), 4), newTime: null, evidenceQuote: "move my cleaning" })))
      .toEqual({ source: "launch27", launch27BookingIds: [bothL27] });
    // No bookings anywhere: unknown (manual)
    expect(await actions.taskBookingSource(db, await task(newPhone(), ask, null))).toEqual({ source: "unknown", launch27BookingIds: [] });
    // One shared answer for every card: same results as one-by-one; completed and non-booking tasks are never looked up.
    const l27Again = await task(l27Phone, ask, null), notBooking = await task(l27Phone, "Thanks, great job!", null, [{ title: "Say thanks", evidenceQuote: "Thanks, great job!" }]);
    const doneTask = await task(l27Phone, ask, null);
    await db.execute(sql`UPDATE ops_chat_messages SET metadata = JSON_SET(metadata, '$.task.status', 'done', '$.task.owner', JSON_OBJECT('id', '11', 'name', 'Ana'),
      '$.task.claimedAt', 1, '$.task.completedBy', JSON_OBJECT('id', '11', 'name', 'Ana'), '$.task.completedAt', 2,
      '$.task.items[0].completedBy', JSON_OBJECT('id', '11', 'name', 'Ana'), '$.task.items[0].completedAt', 2) WHERE id = ${doneTask}`);
    const shared = await actions.taskBookingSources(db);
    expect(shared[String(l27Again)]).toEqual(await actions.taskBookingSource(db, l27Again));
    expect(shared[String(l27Task)].source).toBe("launch27");
    expect(shared[String(doneTask)]).toBeUndefined();
    expect(shared[String(notBooking)]).toBeUndefined();
  });

  it("simultaneous approvals execute exactly once", async () => {
    const phone = newPhone(), date = addDays(today(), 11), newDate = addDays(today(), 15);
    const b = await booking({ phone, date, time: "13:00" }); const j = await visit(b, date, "13:00");
    const id = await task(phone, "move it please", { type: "reschedule_visit", visitDate: date, newDate, newTime: "15:00", evidenceQuote: "move it please" });
    const results = await Promise.allSettled([1, 2, 3, 4].map(() => actions.executeBookingAction(db, id, { revision: 1, jobId: j, availabilityConfirmed: true }, ana)));
    const executed = results.filter(result => result.status === "fulfilled" && result.value.executedNow);
    expect(executed).toHaveLength(1);
    expect(results.every(result => result.status === "fulfilled")).toBe(true);
    expect((await jobOf(j)).jobDate).toBe(newDate);
    const record = (await actions.getBookingActionView(db, id))!.record;
    expect(record.history.filter(entry => entry.action === "executed")).toHaveLength(1);
  });

  it("a failure after the booking write rolls back everything (booking functions share the transaction); a retry then executes once", async () => {
    const phone = newPhone(), date = addDays(today(), 12), newDate = addDays(today(), 14);
    const b = await booking({ phone, date, time: "10:00" }); const j = await visit(b, date, "10:00");
    const id = await task(phone, "move it please", { type: "reschedule_visit", visitDate: date, newDate, newTime: "10:00", evidenceQuote: "move it please" });
    const { updateCanonicalBookingDetails } = await import("../bookingsRouter");
    await expect(actions.executeBookingAction(db, id, { revision: 1, jobId: j, availabilityConfirmed: true }, ana, {
      updateCanonicalBookingDetails: async (tx, input) => { await updateCanonicalBookingDetails(tx as any, input); throw new Error("Simulated crash after the booking write"); },
    })).rejects.toThrow("Simulated crash");
    expect(await bookingOf(b)).toMatchObject({ requestedLocalDate: date, requestedLocalTime: "10:00" });
    expect((await jobOf(j)).jobDate).toBe(date);
    const record = (await actions.getBookingActionView(db, id))!.record;
    expect(record.status).toBe("proposed");
    expect(record.history.at(-1)).toMatchObject({ action: "execution_failed", note: "Simulated crash after the booking write" });
    expect((await actions.executeBookingAction(db, id, { revision: 1, jobId: j, availabilityConfirmed: true }, ana)).executedNow).toBe(true);
    expect((await jobOf(j)).jobDate).toBe(newDate);
  });

  it("a failed verification never re-executes; verification can be retried on its own", async () => {
    const phone = newPhone(), date = addDays(today(), 10), newDate = addDays(today(), 11);
    const b = await booking({ phone, date, time: "10:00" }); const j = await visit(b, date, "10:00");
    const id = await task(phone, "move it please", { type: "reschedule_visit", visitDate: date, newDate, newTime: "12:00", evidenceQuote: "move it please" });
    await actions.executeBookingAction(db, id, { revision: 1, jobId: j, availabilityConfirmed: true }, ana);
    const elsewhere = addDays(today(), 20);
    await db.update(leadflowJobs).set({ jobDate: elsewhere }).where(eq(leadflowJobs.id, j)); // someone changes it before verification
    const failed = await actions.verifyBookingAction(db, id, ana, verifyOptions());
    expect(failed.status).toBe("verification_failed");
    expect((await taskOf(id)).items[0].completedBy).toBeNull();
    expect((await actions.executeBookingAction(db, id, { revision: 1, jobId: j, availabilityConfirmed: true }, ana)).executedNow).toBe(false);
    expect((await jobOf(j)).jobDate).toBe(elsewhere);
    await db.update(leadflowJobs).set({ jobDate: newDate }).where(eq(leadflowJobs.id, j));
    const retried = await actions.verifyBookingAction(db, id, ben, verifyOptions());
    expect(retried.status).toBe("verified"); expect(retried.verification!.attempts).toBe(2);
  });

  it("falls back to an exact re-read when the Instinct verifier can't decide (customer with several emails)", async () => {
    const phone = newPhone(), date = addDays(today(), 10), newDate = addDays(today(), 12);
    await booking({ phone, email: "other@example.com", date: addDays(today(), 40), time: "09:00" });
    const b = await booking({ phone, date, time: "10:00" }); const j = await visit(b, date, "10:00");
    const id = await task(phone, "move it please", { type: "reschedule_visit", visitDate: date, newDate, newTime: "10:00", evidenceQuote: "move it please" });
    await actions.executeBookingAction(db, id, { revision: 1, jobId: j, availabilityConfirmed: true }, ana);
    const verified = await actions.verifyBookingAction(db, id, ana, verifyOptions());
    expect(verified.status).toBe("verified");
    expect(verified.verification).toMatchObject({ method: "direct_readback" });
    expect(verified.verification!.explanation).toContain("Instinct verifier could not decide");
  });

  it("any authorized staff member can execute; confirmation sends once and never closes the task (owner, 2026-11-29)", async () => {
    const phone = newPhone(), date = addDays(today(), 10), newDate = addDays(today(), 12);
    const b = await booking({ phone, date, time: "10:00" }); const j = await visit(b, date, "10:00");
    const id = await task(phone, "move it please", { type: "reschedule_visit", visitDate: date, newDate, newTime: "10:00", evidenceQuote: "move it please" });
    const persistence = createClaudeCustomerTaskPersistence();
    await db.transaction(async tx => { const t = persistence.parseTask(await persistence.taskRow(tx, id)); t.status = "claimed"; t.owner = ben; t.claimedAt = Date.now();
      t.activity.push({ action: "claimed", actor: ben, at: Date.now(), note: null }); await persistence.saveTask(tx, t); });
    await actions.executeBookingAction(db, id, { revision: 1, jobId: j, availabilityConfirmed: true }, ana);
    expect((await taskOf(id)).owner).toEqual(ben);
    await actions.verifyBookingAction(db, id, ana, verifyOptions());
    const begun = await actions.beginBookingConfirmation(db, id, "Hi Maya, you're all set!", ana);
    expect(begun).toMatchObject({ text: "Hi Maya, you're all set!", sessionId: expect.any(Number) });
    await expect(actions.beginBookingConfirmation(db, id, "again", ana)).rejects.toThrow(/not ready/);
    const closed = await actions.finishBookingConfirmation(db, id, "sent", ana);
    expect(closed.status).toBe("closed"); expect(closed.confirmation).toMatchObject({ status: "sent", by: ana });
    expect(closed.history.at(-1)).toMatchObject({ action: "closed", note: "Task left open for staff to mark done." });
    // Every checklist item is complete, yet the task stays open with its owner: only Mark done closes it.
    const open = await taskOf(id);
    expect(open).toMatchObject({ status: "claimed", owner: ben, completedBy: null, completedAt: null, completionNote: null });
    expect(open.items.every(item => Boolean(item.completedBy))).toBe(true);
    expect(open.activity.some(entry => entry.action === "completed" || entry.note?.includes("to close after the booking change"))).toBe(false);
    // Repeating the finish changes nothing.
    await expect(actions.finishBookingConfirmation(db, id, "sent", ana)).resolves.toMatchObject({ status: "closed" });
    expect(await taskOf(id)).toMatchObject({ status: "claimed", owner: ben, completedBy: null });
    await expect(actions.executeBookingAction(db, id, { revision: 1, jobId: j, availabilityConfirmed: true }, ana)).resolves.toMatchObject({ executedNow: false });
  });

  it("staff set-up, edits with revision checks, and skip-confirmation; other checklist items keep the task open", async () => {
    const phone = newPhone(), date = addDays(today(), 10), newDate = addDays(today(), 12);
    const b = await booking({ phone, date, time: "10:00" }); const j = await visit(b, date, "10:00");
    const id = await task(phone, "move it and add fridge", null, [{ title: "Move the cleaning", evidenceQuote: "move it" }, { title: "Add fridge", evidenceQuote: "add fridge" }]);
    expect(await actions.getBookingActionView(db, id)).toBeNull();
    expect((await actions.taskUpcomingVisits(db, id)).map(v => v.jobId)).toContain(j);
    const setUp = await actions.setupBookingAction(db, id, { request: { type: "reschedule_visit", visitDate: date, jobId: j, newDate: null, newTime: null, evidenceQuote: null }, itemId: "item-1" }, ana);
    expect(setUp).toMatchObject({ source: "staff", revision: 1, itemId: "item-1" });
    await expect(actions.setupBookingAction(db, id, { request: setUp.request, itemId: null }, ana)).rejects.toThrow(/already has/);
    expect((await actions.getBookingActionView(db, id))!.assessment!.manualReasons).toContain("Choose the new date.");
    const edited = await actions.editBookingAction(db, id, { revision: 1, request: { ...setUp.request, newDate } }, ben);
    expect(edited.revision).toBe(2);
    await expect(actions.editBookingAction(db, id, { revision: 1, request: setUp.request }, ana)).rejects.toThrow(/edited by someone else/);
    await expect(actions.executeBookingAction(db, id, { revision: 1, jobId: j, availabilityConfirmed: true }, ana)).rejects.toThrow(/was edited/);
    await actions.executeBookingAction(db, id, { revision: 2, jobId: j, availabilityConfirmed: true }, ana);
    await actions.verifyBookingAction(db, id, ana, verifyOptions());
    const closed = await actions.finishBookingConfirmation(db, id, "skipped", ana);
    expect(closed.history.at(-1)).toMatchObject({ action: "closed", note: "Task left open for staff to mark done." });
    const open = await taskOf(id);
    expect(open.status).toBe("claimed"); expect(open.items.map(item => Boolean(item.completedBy))).toEqual([true, false]);
  });

  it("one shared query lists exactly the tasks that have a booking change, however many ordinary tasks exist", async () => {
    const date = addDays(today(), 10);
    const proposed = await task(newPhone(), "Can we move it to Friday?", { type: "reschedule_visit", visitDate: date, newDate: addDays(date, 2), newTime: null, evidenceQuote: "move it to Friday" });
    const staff = await task(newPhone(), "Please cancel it", null);
    await actions.setupBookingAction(db, staff, { request: { type: "cancel_visit", visitDate: date, jobId: null, newDate: null, newTime: null, evidenceQuote: null }, itemId: "item-1" }, ana);
    const ordinary: number[] = [];
    for (let n = 0; n < 25; n++) ordinary.push(await task(newPhone(), "What time is my cleaning?", null));
    await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, cardStatus) VALUES ('command', 'Staff', 'admin', 'claude-booking-action:v1:999999', 'active')");
    const counted = db as unknown as { execute: (...args: unknown[]) => unknown };
    const execute = counted.execute.bind(db); let queries = 0;
    counted.execute = (...args: unknown[]) => { queries++; return execute(...args); };
    const versions = await actions.bookingActionVersions(db);
    counted.execute = execute;
    expect(queries).toBe(1);
    expect(Object.keys(versions)).toEqual(expect.arrayContaining([String(proposed), String(staff)]));
    for (const id of [...ordinary, 999999]) expect(versions).not.toHaveProperty(String(id));
    // The fingerprint changes on every write to that record only.
    await actions.editBookingAction(db, staff, { revision: 1, request: { type: "cancel_visit", visitDate: addDays(date, 1), jobId: null, newDate: null, newTime: null, evidenceQuote: null } }, ben);
    const after = await actions.bookingActionVersions(db);
    expect(after[String(staff)]).not.toBe(versions[String(staff)]);
    expect(after[String(proposed)]).toBe(versions[String(proposed)]);
  });

  it("dismissing a proposal keeps the task open, archives the record, and allows a new booking change later", async () => {
    const phone = newPhone(), date = addDays(today(), 10), newDate = addDays(today(), 12);
    const b = await booking({ phone, date, time: "10:00" }); const j = await visit(b, date, "10:00");
    const id = await task(phone, "Can we move it to Friday at 2pm?", { type: "reschedule_visit", visitDate: date, newDate, newTime: "14:00", evidenceQuote: "move it to Friday at 2pm" });
    const before = (await actions.getBookingActionView(db, id))!.record;
    await expect(actions.dismissBookingAction(db, id, { revision: before.revision + 1 }, ana)).rejects.toThrow(/edited by someone else/);
    expect(await actions.dismissBookingAction(db, id, { revision: before.revision }, ana)).toEqual({ dismissed: true });
    // The task is untouched and open; the booking is untouched; no booking change is shown any more.
    const t = await taskOf(id);
    expect(t.status).not.toBe("done"); expect(t.items.every(item => !item.completedBy)).toBe(true);
    expect((await bookingOf(b)).requestedLocalDate).toBe(date); expect((await jobOf(j)).jobDate).toBe(date);
    expect(await actions.getBookingActionView(db, id)).toBeNull();
    expect(Object.keys(await actions.bookingActionVersions(db))).not.toContain(String(id));
    // The record and its history stay on file under the archive key (older code only looks at the active key).
    const [[row]] = await pool.query("SELECT activeDedupKey, cardStatus, metadata FROM ops_chat_messages WHERE activeDedupKey LIKE ?", [`claude-booking-action:v1:${id}:dismissed:%`]) as any;
    expect(row.cardStatus).toBe("dismissed");
    expect(JSON.parse(row.metadata).history.at(-1)).toMatchObject({ action: "dismissed", actor: ana });
    // Activity history reads the archived record: the dismissal stays visible on the task card.
    const dismissed = await actions.dismissedBookingActions(db, id);
    expect(dismissed).toHaveLength(1);
    expect(dismissed[0].history.at(-1)).toMatchObject({ action: "dismissed", actor: ana });
    expect(await actions.dismissedBookingActions(db, id + 100000)).toEqual([]);
    await expect(actions.dismissBookingAction(db, id, { revision: 1 }, ana)).rejects.toThrow(/not found/);
    // Staff can still set up a booking change by hand afterwards.
    const setUp = await actions.setupBookingAction(db, id, { request: { type: "reschedule_visit", visitDate: date, jobId: j, newDate, newTime: null, evidenceQuote: null }, itemId: "item-1" }, ben);
    expect(setUp).toMatchObject({ source: "staff", status: "proposed" });
    // An executed change can't be dismissed.
    await actions.executeBookingAction(db, id, { revision: setUp.revision, jobId: j, availabilityConfirmed: true }, ana);
    await expect(actions.dismissBookingAction(db, id, { revision: setUp.revision }, ana)).rejects.toThrow(/already executed/);
  });

  it("invalid proposals are dropped silently and the task stays manual", async () => {
    const phone = newPhone();
    for (const proposal of [{ type: "reschedule_visit" }, { type: "move", visitDate: "2026-12-01", newDate: null, newTime: null, evidenceQuote: "x" }, "garbage"]) {
      const id = await task(phone, "Please cancel", proposal);
      expect(await actions.getBookingActionView(db, id)).toBeNull();
      expect((await taskOf(id)).status).toBe("unclaimed");
    }
    // Owner, 2026-12-01: a valid proposal whose quote isn't word for word in the message is kept, never dropped.
    const kept = await task(phone, "Please cancel", { type: "cancel_visit", visitDate: "2026-12-01", newDate: null, newTime: null, evidenceQuote: "not in the message" });
    expect((await actions.getBookingActionView(db, kept))!.record.request.type).toBe("cancel_visit");
  });
});
