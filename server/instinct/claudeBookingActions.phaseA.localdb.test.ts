// Phase 2 / Phase A booking changes (skip one recurring visit, add cleaning instructions, reassign the team) against a
// REAL local throwaway TiDB with the real booking functions and the real end-of-day recurrence worker. Invented data only.
// Runs only when BOOKING_ACTIONS_TEST_DB points at 127.0.0.1; skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { and, eq } from "drizzle-orm";
import { bookingAssignments, bookingPaymentProfiles, bookings, bookingSeries, leadflowJobs, opsChatMessages, paymentAuthorizations, schedulingTeams } from "../../drizzle/schema";
import { createPublicBookingPriceSnapshot } from "../../shared/publicBookingPricing";
import { getEasternBusinessDate, LEADFLOW_JOB_ORIGIN_RECURRENCE, runEndOfDayLeadflowJobRecurrence } from "../leadflowJobsService";
import { nativeBookingFrequency, NATIVE_BOOKING_OPERATIONAL_ORIGIN } from "../bookingLifecycleService";
import { businessLocalDateTimeToUtcMs } from "../utils/businessTime";
import { createClaudeCustomerTaskPersistence } from "./claudeCustomerTasksStore";
import * as actions from "./claudeBookingActions";
import { formatBookingDate, isAutomaticSkipConfirmation } from "../../shared/claudeBookingActions";

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: actions.BookingActionDb;
const ana = { id: "11", name: "Ana" };
let seq = 0, teamA = 0, teamB = 0, phoneSeq = 300;
const newPhone = () => `+1302555${String(++phoneSeq).padStart(4, "0")}`;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = () => getEasternBusinessDate();
const iso = (date: string, time: string) => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
const localTime = (value: string | null) => new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(value!));

async function booking(phone: string, first: string, options: { recurrence?: "weekly" | "one-time"; paymentStatus?: string } = {}) {
  const n = ++seq, recurrence = options.recurrence ?? "weekly", now = new Date();
  const snapshot = createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: "standard", bedrooms: 2, bathrooms: 1, homeType: "House",
    condition: 5, maidCount: 1, hourCount: 1, extras: [], recurrence } as any);
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-PA${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "a".repeat(64), source: "public", status: "needs_attention", availabilityStatus: "requested", assignmentStatus: "assigned",
    paymentStatus: options.paymentStatus ?? "captured", customerName: "Fictional Maya Lane", customerPhone: phone, customerEmail: "maya@example.invalid",
    serviceId: "standard", serviceName: "Standard cleaning", bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: "123 Test St",
    companyNotes: "Gate code on file", requestedLocalDate: first, requestedLocalTime: "10:00", requestedTimeZone: "America/New_York",
    requestedStartAt: businessLocalDateTimeToUtcMs(first, "10:00", "America/New_York"), recurrence, pricingVersion: "public-book-v2",
    firstCleaningTotalCents: 20000, futureVisitTotalCents: recurrence === "one-time" ? null : 18000, priceSnapshot: snapshot, createdAt: now, updatedAt: now });
  const id = Number((inserted as any).insertId);
  if (recurrence !== "one-time") await db.insert(bookingSeries).values({ bookingId: id, status: "intent_pending", frequency: recurrence, anchorLocalDate: first,
    anchorLocalTime: "10:00", timeZone: "America/New_York", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, createdAt: now, updatedAt: now });
  await db.insert(bookingAssignments).values({ bookingId: id, teamId: teamA, teamName: "Fictional Team A", status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
  return id;
}
/** status "completed" = already happened; claimed = the recurrence worker already created its next visit. */
async function visit(bookingId: number, date: string, extra: Partial<typeof leadflowJobs.$inferInsert> & { claimed?: boolean } = {}) {
  const [row] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
  const { claimed, ...values } = extra;
  const [inserted] = await db.insert(leadflowJobs).values({ origin: date === row.requestedLocalDate ? NATIVE_BOOKING_OPERATIONAL_ORIGIN : LEADFLOW_JOB_ORIGIN_RECURRENCE,
    bookingId, jobDate: date, serviceDateTime: iso(date, "10:00"), customerName: row.customerName, customerPhone: row.customerPhone, customerEmail: row.customerEmail,
    jobAddress: row.address, serviceName: row.serviceName, bedrooms: 2, bathrooms: 1, extras: "[]", frequency: nativeBookingFrequency(row.recurrence),
    bookingStatus: "assigned", teamName: "Fictional Team A", teamId: teamA, customerNotes: "Gate code on file", jobTotalCents: 18000,
    ...(claimed ? { nextOccurrenceCreatedAt: new Date() } : {}), ...values });
  return Number((inserted as any).insertId);
}
/** A weekly series that started 3 weeks ago: 3 completed visits (one with a one-off price) and the next upcoming visit. */
async function runningSeries(phone: string, nextInDays = 3, extraUpcoming = false) {
  const first = addDays(today(), nextInDays - 21);
  const b = await booking(phone, first);
  const done1 = await visit(b, first, { bookingStatus: "completed", jobTotalCents: 20000, claimed: true });
  const done2 = await visit(b, addDays(first, 7), { bookingStatus: "completed", jobTotalCents: 19500, claimed: true });
  const done3 = await visit(b, addDays(first, 14), { bookingStatus: "completed", claimed: true });
  const next = await visit(b, addDays(today(), nextInDays), { claimed: extraUpcoming });
  const after = extraUpcoming ? await visit(b, addDays(today(), nextInDays + 7)) : null;
  return { b, completed: [done1, done2, done3], next, after, nextDate: addDays(today(), nextInDays) };
}
async function task(phone: string, inboundText: string, proposal: unknown) {
  const persistence = createClaudeCustomerTaskPersistence();
  const items = [{ title: "Booking request", evidenceQuote: inboundText }];
  return db.transaction(async tx => {
    const n = ++seq;
    const id = await persistence.createTask(tx, { sessionId: 1900 + n, customerName: "Fictional Maya Lane", customerPhone: phone, sourceMessageId: `PA-msg-${Date.now()}-${n}`,
      sourceText: inboundText, receivedAt: Date.now(), receivingPhoneNumberId: "PN-test", receivingPhoneNumber: "+13025550100" },
      { replyText: "We'll take care of it and confirm once it's done.", task: { title: "Booking request", items, bookingAction: proposal } }, `pa-task:${Date.now()}:${n}`);
    await actions.attachProposedBookingAction(tx, { id: id!, items: items.map((item, index) => ({ id: `item-${index + 1}`, evidenceQuote: item.evidenceQuote })) }, proposal, inboundText);
    return id!;
  });
}
const jobsOf = async (bookingId: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId))).sort((a, b) => a.jobDate.localeCompare(b.jobDate) || a.id - b.id);
const jobOf = async (id: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, id)))[0];
const snapshot = async (ids: number[]) => Promise.all(ids.map(async id => { const { updatedAt, ...row } = await jobOf(id) as any; return row; }));
const moneyAndStatus = async (bookingId: number) => {
  const [b] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
  const series = await db.select().from(bookingSeries).where(eq(bookingSeries.bookingId, bookingId));
  return { status: b.status, paymentStatus: b.paymentStatus, recurrence: b.recurrence, first: b.firstCleaningTotalCents, future: b.futureVisitTotalCents,
    date: b.requestedLocalDate, series: series.map(s => [s.status, s.frequency, s.futureVisitTotalCents]) };
};
// Team notice (2026-11-29): these fictional teams have no cleaner-portal phone, so the card approves with no team text.
const NO_TEAM_CONTACT = { cleanerProfileId: null, text: null };
const execute = (id: number, jobId: number, availabilityConfirmed = true) => actions.executeBookingAction(db, id, { revision: 1, jobId, availabilityConfirmed, teamNotice: NO_TEAM_CONTACT }, ana);
const verify = (id: number) => actions.verifyBookingAction(db, id, ana, { env: { DATABASE_URL: url } });

run("Phase A booking changes on a real local TiDB", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! });
    db = drizzle(pool) as unknown as actions.BookingActionDb;
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "ops_chat_messages", "booking_payment_profiles",
      "payment_authorizations", "booking_cash_app_payments", "cleaner_portal_job_progress", "scheduling_teams"]) await pool.query(`DELETE FROM \`${table}\``);
    teamA = Number(((await db.insert(schedulingTeams).values({ name: "Fictional Team A" } as any))[0] as any).insertId);
    teamB = Number(((await db.insert(schedulingTeams).values({ name: "Fictional Team B" } as any))[0] as any).insertId);
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; });

  it("SKIP: Claude's proposal skips one visit; the original cadence continues with exactly one next visit; history untouched", async () => {
    const phone = newPhone(), s = await runningSeries(phone);
    const before = await snapshot(s.completed), money = await moneyAndStatus(s.b);
    const id = await task(phone, "Can we skip next week's cleaning? Thanks", { type: "skip_visit", visitDate: s.nextDate, newDate: null, newTime: null, evidenceQuote: "skip next week's cleaning" });
    const view = await actions.getBookingActionView(db, id);
    expect(view!.record.request).toMatchObject({ type: "skip_visit", scope: "visit", instructions: null, teamId: null });
    expect(view!.assessment).toMatchObject({ executable: true, visit: { jobId: s.next, continuation: true }, change: { nextVisit: { date: addDays(s.nextDate, 7), time: "10:00" } } });
    const [first, again] = await Promise.all([execute(id, s.next), execute(id, s.next)]); // a double click / two staff at once
    expect([first.executedNow, again.executedNow].sort()).toEqual([false, true]);
    const rows = await jobsOf(s.b);
    const skipped = rows.find(row => row.id === s.next)!;
    expect(skipped.bookingStatus).toBe("cancelled"); expect(skipped.nextOccurrenceCreatedAt).not.toBeNull();
    const nextRows = rows.filter(row => row.jobDate === addDays(s.nextDate, 7));
    expect(nextRows).toHaveLength(1);
    expect(nextRows[0]).toMatchObject({ bookingStatus: "assigned", teamId: teamA, customerNotes: "Gate code on file", jobTotalCents: 18000, origin: LEADFLOW_JOB_ORIGIN_RECURRENCE });
    expect(localTime(nextRows[0].serviceDateTime)).toBe("10:00");
    expect(rows).toHaveLength(5); // 3 completed + skipped + exactly one next visit
    expect(await snapshot(s.completed)).toEqual(before);
    expect(await moneyAndStatus(s.b)).toEqual(money); // booking not cancelled, series not cancelled, no price or payment change
    const verified = await verify(id);
    expect(verified.status).toBe("verified");
    expect(verified.verification!.method).toBe("direct_readback");
    expect(verified.confirmation!.text).toMatch(/^Hi Fictional, your cleaning on .+ has been skipped\. Your next cleaning is .+ at 10:00 AM\. – Maids in Black$/);
    // The end-of-day recurrence worker: nothing extra on the skipped date; the series continues weekly from the next visit.
    await runEndOfDayLeadflowJobRecurrence(new Date(Date.parse(`${s.nextDate}T23:00:00-05:00`)));
    expect(await jobsOf(s.b)).toHaveLength(5);
    await runEndOfDayLeadflowJobRecurrence(new Date(Date.parse(`${addDays(s.nextDate, 7)}T23:00:00-05:00`)));
    const after = await jobsOf(s.b);
    expect(after.filter(row => row.jobDate === addDays(s.nextDate, 14))).toHaveLength(1);
    expect(after).toHaveLength(6);
  });

  // Owner, 2026-12-30: Instinct said the next cleaning was the 8th, the skip text said the 15th (the schedule's own next date).
  const skipNamed = async (phone: string, s: { nextDate: string; next: number }) => {
    const id = await task(phone, "please skip that one", { type: "skip_visit", visitDate: s.nextDate, newDate: null, newTime: null, evidenceQuote: "skip that one" });
    await execute(id, s.next);
    const verified = await verify(id);
    expect(verified.status).toBe("verified");
    return { id, text: verified.confirmation!.text };
  };
  it("SKIP text names the customer's real next cleaning: an extra visit before the schedule's own next date", async () => {
    const phone = newPhone(), s = await runningSeries(phone);
    await visit(s.b, addDays(s.nextDate, 2)); // e.g. a cleaning moved onto an off-pattern day
    const { text } = await skipNamed(phone, s);
    expect(text).toContain(`Your next cleaning is ${formatBookingDate(addDays(s.nextDate, 2))} at 10:00 AM.`);
    expect(text).not.toContain(formatBookingDate(addDays(s.nextDate, 7)));
    expect((await jobsOf(s.b)).filter(row => row.jobDate === addDays(s.nextDate, 7))).toHaveLength(1); // the schedule itself carries on as before
  });
  it("SKIP text names the customer's real next cleaning: another booking of theirs at the same address", async () => {
    const phone = newPhone(), s = await runningSeries(phone);
    const other = await booking(phone, addDays(s.nextDate, 4), { recurrence: "one-time" });
    await visit(other, addDays(s.nextDate, 4));
    const { text } = await skipNamed(phone, s);
    expect(text).toContain(`Your next cleaning is ${formatBookingDate(addDays(s.nextDate, 4))} at 10:00 AM.`);
  });
  it("SKIP text never names another customer's cleaning at the same address; with nothing sooner it names the schedule's next date as before", async () => {
    const phone = newPhone(), s = await runningSeries(phone);
    const stranger = await booking(newPhone(), addDays(s.nextDate, 2), { recurrence: "one-time" });
    await visit(stranger, addDays(s.nextDate, 2));
    const { text } = await skipNamed(phone, s);
    expect(text).toBe(`Hi Fictional, your cleaning on ${formatBookingDate(s.nextDate)} has been skipped. Your next cleaning is ${formatBookingDate(addDays(s.nextDate, 7))} at 10:00 AM. – Maids in Black`);
  });
  it("SKIP text is brought up to date when the named cleaning moves before it is sent; an edited text is left alone", async () => {
    const phone = newPhone(), s = await runningSeries(phone);
    const extra = await visit(s.b, addDays(s.nextDate, 2));
    const { id } = await skipNamed(phone, s);
    await db.update(leadflowJobs).set({ jobDate: addDays(s.nextDate, 3), serviceDateTime: iso(addDays(s.nextDate, 3), "10:00") }).where(eq(leadflowJobs.id, extra));
    const refreshed = await actions.refreshTextsToFinalState(db, id);
    expect(refreshed!.confirmation!.text).toContain(`Your next cleaning is ${formatBookingDate(addDays(s.nextDate, 3))} at 10:00 AM.`);
    expect(isAutomaticSkipConfirmation("Hi Fictional, your cleaning on Friday, January 1 has been skipped. See you on the 8th! – Maids in Black",
      { customerName: "Fictional Maya Lane", date: "2027-01-01" })).toBe(false);
  });

  it("SKIP: when the next visit already exists it is kept as is (no duplicate)", async () => {
    const phone = newPhone(), s = await runningSeries(phone, 3, true);
    const keep = await snapshot([s.after!]);
    const id = await task(phone, "please skip the 3rd", { type: "skip_visit", visitDate: s.nextDate, newDate: null, newTime: null, evidenceQuote: "skip the 3rd" });
    await execute(id, s.next);
    expect((await jobsOf(s.b)).filter(row => row.jobDate === addDays(s.nextDate, 7))).toHaveLength(1);
    expect(await snapshot([s.after!])).toEqual(keep);
    expect((await verify(id)).status).toBe("verified");
  });

  // Owner, 2026-12-01: a card hold or a Cash App payment no longer stops a skip; it is noted and the money left untouched.
  it("SKIP: a one-time booking stays manual; with a card hold or a Cash App payment it still skips and leaves the money untouched", async () => {
    const reasons = async (id: number) => (await actions.getBookingActionView(db, id))!.assessment!.manualReasons.join(" ");
    const notes = async (id: number) => (await actions.getBookingActionView(db, id))!.assessment!.warnings.join(" ");
    const p1 = newPhone(), firstDate = addDays(today(), 5), b1 = await booking(p1, firstDate); const j1 = await visit(b1, firstDate);
    const t1 = await task(p1, "skip it", { type: "skip_visit", visitDate: firstDate, newDate: null, newTime: null, evidenceQuote: "skip it" });
    // Owner, 2026-12-01: the first appointment too, with the same step as staff's "Cancel this appointment only".
    expect(await reasons(t1)).toBe("");
    await execute(t1, j1);
    expect((await jobOf(j1)).bookingStatus).toBe("cancelled");
    expect((await verify(t1)).status).toBe("verified");
    const p2 = newPhone(), b2 = await booking(p2, firstDate, { recurrence: "one-time" }); await visit(b2, firstDate);
    expect(await reasons(await task(p2, "skip it", { type: "skip_visit", visitDate: firstDate, newDate: null, newTime: null, evidenceQuote: "skip it" }))).toContain("Use Cancel for a one-time booking");
    const p3 = newPhone(), s3 = await runningSeries(p3), now = new Date();
    const [profile] = await db.insert(bookingPaymentProfiles).values({ bookingId: s3.b, funnelRecordId: 800000 + ++seq, paymentStatus: "card_on_file", createdAt: now, updatedAt: now });
    await db.insert(paymentAuthorizations).values({ bookingPaymentProfileId: Number((profile as any).insertId), customerPhone: p3, stripeCustomerId: "cus_test",
      stripePaymentMethodId: "pm_test", stripePaymentIntentId: `pi_test_${seq}`, amountCents: 18000, status: "authorized", createdAt: now, updatedAt: now } as any);
    const t3 = await task(p3, "skip it", { type: "skip_visit", visitDate: s3.nextDate, newDate: null, newTime: null, evidenceQuote: "skip it" });
    expect(await reasons(t3)).toBe("");
    expect(await notes(t3)).toContain("Money on this booking: the card is pre-authorized (a card hold exists).");
    await execute(t3, s3.next);
    expect((await jobOf(s3.next)).bookingStatus).toBe("cancelled");
    expect(((await pool.query("SELECT status FROM payment_authorizations WHERE bookingPaymentProfileId = ?", [Number((profile as any).insertId)])) as any)[0]).toEqual([{ status: "authorized" }]); // hold untouched
    const p4 = newPhone(), s4 = await runningSeries(p4);
    await pool.query(`INSERT INTO booking_cash_app_payments (bookingId, bookingPaymentProfileId, attempt, stripePaymentIntentId, idempotencyKey, returnToken, amountCents, currency, status, createdAt, updatedAt)
      VALUES (?, 1, 1, ?, ?, ?, 18000, 'usd', 'pending', NOW(), NOW())`, [s4.b, `pi_cash_${seq}`, `idem-${seq}-${Date.now()}`, `00000000-0000-4000-8000-${String(Date.now()).slice(-12)}`]);
    const t4 = await task(p4, "skip it", { type: "skip_visit", visitDate: s4.nextDate, newDate: null, newTime: null, evidenceQuote: "skip it" });
    expect(await reasons(t4)).toBe("");
    expect(await notes(t4)).toContain("Money on this booking: a Cash App payment is in progress.");
    // A Cash App payment that is already paid (history) does not block a skip.
    await pool.query("UPDATE booking_cash_app_payments SET status = 'paid' WHERE bookingId = ?", [s4.b]);
    expect((await actions.getBookingActionView(db, (await task(p4, "skip it", { type: "skip_visit", visitDate: s4.nextDate, newDate: null, newTime: null, evidenceQuote: "skip it" }))))!.assessment!.executable).toBe(true);
  });

  it("INSTRUCTIONS, this appointment only: added to that visit; the next visit keeps the original instructions", async () => {
    const phone = newPhone(), s = await runningSeries(phone);
    const before = await snapshot(s.completed);
    const id = await task(phone, "For Friday please skip the garage and focus on the kitchen", { type: "update_instructions", visitDate: s.nextDate, newDate: null, newTime: null,
      evidenceQuote: "skip the garage and focus on the kitchen", scope: "visit", instructions: "Skip the garage; focus on the kitchen." });
    await execute(id, s.next);
    expect((await jobOf(s.next)).customerNotes).toBe("Gate code on file\nSkip the garage; focus on the kitchen.");
    const next = (await jobsOf(s.b)).filter(row => row.jobDate === addDays(s.nextDate, 7));
    expect(next).toHaveLength(1); expect(next[0].customerNotes).toBe("Gate code on file");
    expect((await db.select().from(bookings).where(eq(bookings.id, s.b)))[0].companyNotes).toBe("Gate code on file");
    expect(await snapshot(s.completed)).toEqual(before);
    const verified = await verify(id);
    expect(verified.status).toBe("verified");
    expect(verified.confirmation!.text).toMatch(/^Hi Fictional, thank you! We've added your instructions for your cleaning on [^.]+\. – Maids in Black$/);
    // The worker never copies the one-off instructions forward.
    await runEndOfDayLeadflowJobRecurrence(new Date(Date.parse(`${s.nextDate}T23:00:00-05:00`)));
    expect((await jobsOf(s.b)).filter(row => row.customerNotes?.includes("garage"))).toHaveLength(1);
  });

  it("INSTRUCTIONS, this and future appointments: every later visit and the booking get it; new visits inherit it; history untouched", async () => {
    const phone = newPhone(), s = await runningSeries(phone, 3, true);
    const before = await snapshot(s.completed), money = await moneyAndStatus(s.b);
    const id = await task(phone, "From now on please use the side door", { type: "update_instructions", visitDate: s.nextDate, newDate: null, newTime: null,
      evidenceQuote: "From now on please use the side door", scope: "future", instructions: "Use the side door." });
    expect((await actions.getBookingActionView(db, id))!.assessment!.change).toMatchObject({ scope: "future", laterVisitCount: 1, nextVisit: null });
    await execute(id, s.next);
    for (const jobId of [s.next, s.after!]) expect((await jobOf(jobId)).customerNotes).toBe("Gate code on file\nUse the side door.");
    expect((await db.select().from(bookings).where(eq(bookings.id, s.b)))[0].companyNotes).toBe("Gate code on file\nUse the side door.");
    expect(await snapshot(s.completed)).toEqual(before);
    expect(await moneyAndStatus(s.b)).toEqual(money);
    const verified = await verify(id);
    expect(verified.status).toBe("verified");
    expect(verified.confirmation!.text).toContain("for your cleaning on");
    expect(verified.confirmation!.text).toContain("and your future cleanings. – Maids in Black");
    await runEndOfDayLeadflowJobRecurrence(new Date(Date.parse(`${addDays(s.nextDate, 7)}T23:00:00-05:00`)));
    const created = (await jobsOf(s.b)).filter(row => row.jobDate === addDays(s.nextDate, 14));
    expect(created).toHaveLength(1); expect(created[0].customerNotes).toContain("Use the side door.");
  });

  it("TEAM, this appointment only: staff choose the team; the next visit and the booking keep the original team", async () => {
    const phone = newPhone(), s = await runningSeries(phone);
    const before = await snapshot(s.completed);
    const id = await task(phone, "Could Team B do Friday's cleaning?", { type: "reassign_team", visitDate: s.nextDate, newDate: null, newTime: null,
      evidenceQuote: "Could Team B do Friday's cleaning?", scope: "visit", teamName: "Team B" });
    const proposed = await actions.getBookingActionView(db, id);
    expect(proposed!.assessment!.executable).toBe(false);
    expect(proposed!.assessment!.manualReasons.join(" ")).toContain('The customer asked for "Team B". Choose the new team.');
    const edited = await actions.editBookingAction(db, id, { revision: 1, request: { ...proposed!.record.request, teamId: teamB, teamName: "Fictional Team B" } }, ana);
    expect(edited.request).toMatchObject({ type: "reassign_team", scope: "visit", teamId: teamB });
    await expect(actions.executeBookingAction(db, id, { revision: 2, jobId: s.next, availabilityConfirmed: false }, ana)).rejects.toThrow(/availability/);
    await actions.executeBookingAction(db, id, { revision: 2, jobId: s.next, availabilityConfirmed: true }, ana);
    expect(await jobOf(s.next)).toMatchObject({ teamId: teamB, teamName: "Fictional Team B" });
    const next = (await jobsOf(s.b)).filter(row => row.jobDate === addDays(s.nextDate, 7));
    expect(next).toHaveLength(1); expect(next[0]).toMatchObject({ teamId: teamA, teamName: "Fictional Team A" });
    const assignments = await db.select().from(bookingAssignments).where(and(eq(bookingAssignments.bookingId, s.b), eq(bookingAssignments.status, "assigned")));
    expect(assignments.map(row => row.teamId)).toEqual([teamA]);
    expect(await snapshot(s.completed)).toEqual(before);
    const verified = await verify(id);
    expect(verified.status).toBe("verified");
    expect(verified.confirmation!.text).toMatch(/^Hi Fictional, we've updated the cleaning team for your cleaning on [^.]+\. – Maids in Black$/);
  });

  it("TEAM, this and future appointments: later visits and the booking's assignment change; completed visits keep their team (payroll/leaderboard)", async () => {
    const phone = newPhone(), s = await runningSeries(phone, 3, true);
    const before = await snapshot(s.completed), money = await moneyAndStatus(s.b);
    const id = await task(phone, "Please send Team B from now on", { type: "reassign_team", visitDate: s.nextDate, newDate: null, newTime: null,
      evidenceQuote: "send Team B from now on", scope: "future", teamName: "Team B" });
    const record = (await actions.getBookingActionView(db, id))!.record;
    await actions.editBookingAction(db, id, { revision: 1, request: { ...record.request, teamId: teamB, teamName: "Fictional Team B" } }, ana);
    await actions.executeBookingAction(db, id, { revision: 2, jobId: s.next, availabilityConfirmed: true }, ana);
    for (const jobId of [s.next, s.after!]) expect(await jobOf(jobId)).toMatchObject({ teamId: teamB, teamName: "Fictional Team B" });
    for (const jobId of s.completed) expect(await jobOf(jobId)).toMatchObject({ teamId: teamA, bookingStatus: "completed" });
    expect(await snapshot(s.completed)).toEqual(before);
    expect(await moneyAndStatus(s.b)).toEqual(money);
    const assignments = await db.select().from(bookingAssignments).where(and(eq(bookingAssignments.bookingId, s.b), eq(bookingAssignments.status, "assigned")));
    expect(assignments.map(row => row.teamId)).toEqual([teamB]);
    expect((await verify(id)).status).toBe("verified");
  });

  it("verification refuses when a completed visit was changed afterwards (it never trusts the execution alone)", async () => {
    const phone = newPhone(), s = await runningSeries(phone);
    const id = await task(phone, "Use the side door from now on", { type: "update_instructions", visitDate: s.nextDate, newDate: null, newTime: null,
      evidenceQuote: "Use the side door from now on", scope: "future", instructions: "Use the side door." });
    await execute(id, s.next);
    await db.update(leadflowJobs).set({ teamId: teamB }).where(eq(leadflowJobs.id, s.completed[1])); // e.g. a legacy whole-booking edit
    const result = await verify(id);
    expect(result.status).toBe("verification_failed");
    expect(result.verification!.explanation).toContain("must not change");
  });

  it("staff can set up, edit and dismiss Phase A changes by hand; nothing is written until approval", async () => {
    const phone = newPhone(), s = await runningSeries(phone);
    const id = await task(phone, "thanks!", null);
    const visits = await actions.taskUpcomingVisits(db, id);
    expect(visits.map(v => v.jobId)).toContain(s.next);
    const before = await jobsOf(s.b);
    const record = await actions.setupBookingAction(db, id, { request: { type: "update_instructions", visitDate: s.nextDate, jobId: s.next, newDate: null, newTime: null,
      evidenceQuote: null, scope: "future", instructions: "  Pet: cat, keep doors closed  " }, itemId: null }, ana);
    expect(record.request).toMatchObject({ instructions: "Pet: cat, keep doors closed", scope: "future" });
    expect(record.source).toBe("staff");
    const edited = await actions.editBookingAction(db, id, { revision: 1, request: { ...record.request, type: "skip_visit" } }, ana);
    expect(edited.request).toMatchObject({ type: "skip_visit", scope: "visit", instructions: null });
    await actions.dismissBookingAction(db, id, { revision: 2 }, ana);
    expect(await jobsOf(s.b)).toEqual(before);
    expect(await actions.getBookingActionView(db, id)).toBeNull();
  });

  it("a Launch27-only customer gets no native change (manual), and its imported visits are never touched", async () => {
    const phone = newPhone(), date = addDays(today(), 4);
    const [l27] = await db.insert(leadflowJobs).values({ origin: "launch27_import", launch27BookingId: 99001, bookingId: null, jobDate: date, serviceDateTime: iso(date, "10:00"),
      customerName: "Fictional L27 Customer", customerPhone: phone, jobAddress: "9 Import Rd", serviceName: "Standard cleaning", bookingStatus: "assigned", teamName: "Fictional Team A", teamId: teamA,
      frequency: "Weekly", customerNotes: "imported" } as any);
    const id = await task(phone, "skip next week please", { type: "skip_visit", visitDate: date, newDate: null, newTime: null, evidenceQuote: "skip next week please" });
    const view = await actions.getBookingActionView(db, id);
    expect(view!.assessment!.executable).toBe(false);
    expect((await actions.taskBookingSource(db, id)).source).toBe("launch27");
    expect((await jobOf(Number((l27 as any).insertId))).bookingStatus).toBe("assigned");
  });

  it("existing reschedule and cancel requests keep their exact record shape (no Phase A fields)", async () => {
    const phone = newPhone(), date = addDays(today(), 9), b = await booking(phone, date, { recurrence: "one-time", paymentStatus: "card_on_file" });
    await visit(b, date);
    const id = await task(phone, "Please cancel my cleaning", { type: "cancel_visit", visitDate: date, newDate: null, newTime: null, evidenceQuote: "cancel my cleaning" });
    const record = (await actions.getBookingActionView(db, id))!.record;
    expect(Object.keys(record.request).sort()).toEqual(["evidenceQuote", "jobId", "newDate", "newTime", "type", "visitDate"]);
    const [row] = await db.select().from(opsChatMessages).where(eq(opsChatMessages.id, id));
    expect(row).toBeDefined();
  });
});
