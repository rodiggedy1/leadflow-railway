// Reminder emails and My Home changes (owner-approved 2026-12-26) on a REAL local throwaway TiDB, with a FAKE email sender
// and the office text replaced by a stub (nothing is sent anywhere). Invented names, 555 numbers and example.invalid emails
// only. Runs only when REMINDER_EMAILS_TEST_DB points at 127.0.0.1.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { bookingAssignments, bookings, bookingSeries, leadflowJobs, opsChatMessages, schedulingTeams } from "../drizzle/schema";
import { createPublicBookingPriceSnapshot } from "../shared/publicBookingPricing";
import { getEasternBusinessDate, LEADFLOW_JOB_ORIGIN_RECURRENCE } from "./leadflowJobsService";
import { nativeBookingFrequency, NATIVE_BOOKING_OPERATIONAL_ORIGIN } from "./bookingLifecycleService";
import { businessLocalDateTimeToUtcMs } from "./utils/businessTime";

const texts = vi.hoisted(() => ({ calls: [] as Array<{ to: string; content: string }> }));
vi.mock("./openphone", async importOriginal => ({ ...(await importOriginal<object>()),
  sendSms: async (message: { to: string; content: string }) => { texts.calls.push(message); return { success: true }; } }));

const url = process.env.REMINDER_EMAILS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, team = 0, seq = 0, phoneSeq = 300;
const newPhone = () => `+1302555${String(++phoneSeq).padStart(4, "0")}`;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = () => getEasternBusinessDate();
const iso = (date: string, time: string) => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
const job = async (id: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, id)))[0];
const bookingOf = async (id: number) => (await db.select().from(bookings).where(eq(bookings.id, id)))[0];

type Customer = { b: number; visits: number[]; phone: string; email: string; name: string };
/** A LeadFlow booking: weekly (visits at +first, +7, +14) or one-time (one visit), 10:00 AM. */
async function customer(opts: { first: number; recurrence?: "weekly" | "one-time"; email?: string | null }): Promise<Customer> {
  const n = ++seq, phone = newPhone(), time = "10:00", now = new Date(), name = `Nora Reminder${n} Fictional`, first = addDays(today(), opts.first);
  const recurrence = opts.recurrence ?? "weekly";
  const email = opts.email === undefined ? `nora${n}@example.invalid` : opts.email;
  const snapshot = createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: "standard", bedrooms: 2, bathrooms: 1, homeType: "House", condition: 5, maidCount: 1, hourCount: 1, extras: [], recurrence } as any);
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-REM${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "a".repeat(64), source: "public", status: "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "not_started",
    customerName: name, customerPhone: phone, customerEmail: email ?? "", serviceId: "standard", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: `${n} Reminder St`, requestedLocalDate: first,
    requestedLocalTime: time, requestedTimeZone: "America/New_York", requestedStartAt: businessLocalDateTimeToUtcMs(first, time, "America/New_York"),
    recurrence, pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, priceSnapshot: snapshot, createdAt: now, updatedAt: now });
  const b = Number((inserted as any).insertId);
  if (recurrence === "weekly") await db.insert(bookingSeries).values({ bookingId: b, status: "intent_pending", frequency: "weekly", anchorLocalDate: first, anchorLocalTime: time,
    timeZone: "America/New_York", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, createdAt: now, updatedAt: now });
  await db.insert(bookingAssignments).values({ bookingId: b, teamId: team, teamName: "Team Blue (fictional)", status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
  const visit = async (date: string, extra: Record<string, unknown> = {}) => Number(((await db.insert(leadflowJobs).values({
    origin: date === first ? NATIVE_BOOKING_OPERATIONAL_ORIGIN : LEADFLOW_JOB_ORIGIN_RECURRENCE, bookingId: b, jobDate: date, serviceDateTime: iso(date, time),
    customerName: name, customerPhone: phone, customerEmail: email, jobAddress: `${n} Reminder St`, serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: "[]", frequency: nativeBookingFrequency(recurrence), bookingStatus: "assigned", teamName: "Team Blue (fictional)", teamId: team,
    jobTotalCents: 18000, ...extra } as any))[0] as any).insertId);
  const visits = recurrence === "weekly"
    ? [await visit(first, { nextOccurrenceCreatedAt: now }), await visit(addDays(first, 7), { nextOccurrenceCreatedAt: now }), await visit(addDays(first, 14))]
    : [await visit(first)];
  return { b, visits, phone, email: email ?? "", name };
}
/** A cleaning that exists only in the old booking system (no LeadFlow booking). */
async function oldSystemVisit(daysAhead: number) {
  const n = ++seq, phone = newPhone(), date = addDays(today(), daysAhead);
  const id = Number(((await db.insert(leadflowJobs).values({ origin: "launch27", bookingId: null, launch27BookingId: 7_700_000 + n, jobDate: date, serviceDateTime: iso(date, "09:00"),
    customerName: `Olive Old${n} Fictional`, customerPhone: phone, customerEmail: `olive${n}@example.invalid`, jobAddress: `${n} Old Rd`, serviceName: "Standard cleaning",
    bedrooms: 1, bathrooms: 1, extras: "[]", frequency: "One Time", bookingStatus: "assigned", teamName: "Team Blue (fictional)", jobTotalCents: 15000 } as any))[0] as any).insertId);
  return { id, phone, email: `olive${n}@example.invalid` };
}

const sent: Array<{ to: string; subject: string; bodyHtml: string }> = [];
let failFor: string | null = null;
const deps = () => ({
  pool: async () => pool as any,
  signInLink: async (visit: any) => visit.customerPhone ? `https://quote.maidinblack.com/customer-portal/handoff?access=FAKE${visit.jobId}` : null,
  sendEmail: async (message: { to: string; subject: string; bodyHtml: string }) => { if (message.to === failFor) throw new Error("Gmail said no (test)"); sent.push(message); },
  now: () => Date.now(),
});
const logRow = async (jobId: number, kind: string) => (await pool.query("SELECT * FROM customer_reminder_emails WHERE jobId = ? AND kind = ?", [jobId, kind]) as any)[0][0];
const account = (c: { phone: string; name?: string }, id = 1) => ({ id, customerName: c.name ?? "Nora Fictional", customerPhone: c.phone });

run("Reminder emails and My Home changes (local database)", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool); process.env.DATABASE_URL = url;
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "ops_chat_messages", "scheduling_teams", "app_settings", "cleaner_jobs",
      "customer_reminder_emails", "customer_email_reminder_optouts"]) await pool.query(`DELETE FROM \`${table}\``);
    team = Number(((await db.insert(schedulingTeams).values({ name: "Team Blue (fictional)", launch27TeamId: 880801 } as any))[0] as any).insertId);
    await pool.query("INSERT INTO app_settings (`key`, value, label, fieldType) VALUES ('nativeRecurrenceHorizon', 'true', 't', 'toggle'), ('nativeRecurrenceHorizonLastRun', '', 't', 'text')");
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; sent.length = 0; texts.calls.length = 0; failFor = null; });

  it("sends the 1-day and 3-day emails once each; skips other days, no email, opted-out and cancelled; re-runs send nothing", async () => {
    const { sendReminderEmails, optOut } = await import("./customerReminderEmails");
    const tomorrow = await customer({ first: 1 });                       // 1-day email (its +8 and +15 visits get nothing today)
    const inThree = await customer({ first: 3, recurrence: "one-time" }); // 3-day email
    const inTwo = await customer({ first: 2 });                          // nothing today
    const noEmail = await customer({ first: 1, email: null });           // no address: nothing
    const stopped = await customer({ first: 3 });                        // asked to stop: nothing
    await optOut(pool as any, [stopped.email.toUpperCase()], { source: "my_home", accountId: null, now: Date.now() });
    const gone = await customer({ first: 1 });                           // booking cancelled: nothing
    await pool.query("UPDATE bookings SET status = 'cancelled' WHERE id = ?", [gone.b]);
    const old = await oldSystemVisit(3);                                 // old-system cleanings get the email too (buttons ask the office)

    const first = await sendReminderEmails(deps());
    const to = sent.map(m => m.to).sort();
    expect(to).toEqual([tomorrow.email, inThree.email, old.email].sort());
    expect(first).toMatchObject({ sent: 3, failed: 0, optedOut: 1 });
    const one = sent.find(m => m.to === tomorrow.email)!;
    expect(one.subject).toMatch(/^See you tomorrow, Nora: /);
    expect(one.bodyHtml).toContain(`access=FAKE${tomorrow.visits[0]}&amp;view=reschedule&amp;visit=${tomorrow.visits[0]}`);
    expect(sent.find(m => m.to === inThree.email)!.subject).toMatch(/^Reminder: your cleaning is /);
    expect((await logRow(tomorrow.visits[0], "1day")).status).toBe("sent");
    expect(await logRow(inTwo.visits[0], "1day")).toBeUndefined();
    expect(await logRow(noEmail.visits[0], "1day")).toBeUndefined();

    sent.length = 0;
    const again = await sendReminderEmails(deps());
    expect(sent).toHaveLength(0);
    expect(again).toMatchObject({ sent: 0, already: 3 });
  });

  it("a failed send is recorded and not retried; a cleaning moved away before sending gets no email", async () => {
    const { sendReminderEmails } = await import("./customerReminderEmails");
    await pool.query("DELETE FROM customer_reminder_emails");
    await pool.query("UPDATE leadflow_jobs SET bookingStatus = 'cancelled'");
    const fails = await customer({ first: 1 });
    failFor = fails.email;
    expect((await sendReminderEmails(deps())).failed).toBe(1);
    expect((await logRow(fails.visits[0], "1day"))).toMatchObject({ status: "failed", note: "Gmail said no (test)" });
    failFor = null;
    expect((await sendReminderEmails(deps())).sent).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it("the morning job does nothing while switched off; switched on it runs and saves the last run for Settings", async () => {
    const { runReminderEmailsIfEnabled, REMINDER_EMAILS_SETTING, REMINDER_EMAILS_LAST_RUN_SETTING } = await import("./customerReminderEmails");
    await pool.query("DELETE FROM customer_reminder_emails");
    await pool.query("UPDATE leadflow_jobs SET bookingStatus = 'cancelled'");
    const c = await customer({ first: 3 });
    expect(await runReminderEmailsIfEnabled(deps())).toBeNull();
    await pool.query("INSERT INTO app_settings (`key`, value, label, fieldType) VALUES (?, 'false', 't', 'toggle')", [REMINDER_EMAILS_SETTING]);
    expect(await runReminderEmailsIfEnabled(deps())).toBeNull();
    expect(sent).toHaveLength(0);
    await pool.query("UPDATE app_settings SET value = 'true' WHERE `key` = ?", [REMINDER_EMAILS_SETTING]);
    expect((await runReminderEmailsIfEnabled(deps()))!.sent).toBe(1);
    expect(sent.map(m => m.to)).toEqual([c.email]);
    const [[saved]] = await pool.query("SELECT value FROM app_settings WHERE `key` = ?", [REMINDER_EMAILS_LAST_RUN_SETTING]) as any;
    expect(JSON.parse(saved.value)).toMatchObject({ sent: 1 });
  });

  it("My Home Reschedule moves ONLY that cleaning right away (first and later visits), tells the office, and records it", async () => {
    const { moveVisitFromPortal } = await import("./customerPortalVisitChange");
    const c = await customer({ first: 3 });
    const before = await Promise.all(c.visits.map(job));
    // A later visit (not the booking's first).
    const out = await moveVisitFromPortal(db, account(c), { jobId: c.visits[1], newDate: addDays(today(), 12), window: "afternoon" });
    expect(out).toMatchObject({ jobId: c.visits[1], newDate: addDays(today(), 12), newTime: "14:00", lateReschedule: false });
    expect((await job(c.visits[1])).jobDate).toBe(addDays(today(), 12));
    expect(await job(c.visits[0])).toEqual(before[0]);
    expect(await job(c.visits[2])).toEqual(before[2]);
    // The booking's first visit: the booking moves with it, the rest of the schedule stays.
    await moveVisitFromPortal(db, account(c), { jobId: c.visits[0], newDate: addDays(today(), 4), window: "morning" });
    expect((await job(c.visits[0])).jobDate).toBe(addDays(today(), 4));
    expect((await job(c.visits[2])).jobDate).toBe(before[2].jobDate);
    const cards = await db.select().from(opsChatMessages).where(eq(opsChatMessages.quickAction, "customer_portal_visit_changed"));
    expect(cards.length).toBeGreaterThanOrEqual(2);
    expect(cards.at(-1).body).toContain("Customer moved their cleaning in My Home");
    expect(cards.at(-1).body).toContain("Only this cleaning moved");
    // The change card (2026-12-30): the same facts as data, for the board's date strip.
    expect(JSON.parse(cards.at(-1).metadata).card).toMatchObject({ from: { date: before[0].jobDate }, to: { date: addDays(today(), 4) }, next: null,
      oneTime: false, payment: false, lateFee: false });
    expect(texts.calls.every(t => t.to === "+12028885362")).toBe(true);
    expect(texts.calls.length).toBe(2);
    const [activity] = await pool.query("SELECT metadata FROM ops_chat_messages WHERE channel = 'booking_activity' AND body = 'Booking change (customer_portal)'") as any;
    const mine = activity.map((row: any) => JSON.parse(row.metadata)).filter((record: any) => record.bookingId === c.b);
    expect(mine.length).toBeGreaterThanOrEqual(1);
    expect(mine[0].actor).toMatchObject({ type: "customer", id: "portal:1" });
  });

  it("same day: nothing changes (please text us); old-system cleanings stay a request; someone else's cleaning is not found", async () => {
    const { moveVisitFromPortal, skipOrCancelVisitFromPortal, PortalVisitChangeError } = await import("./customerPortalVisitChange");
    const todayC = await customer({ first: 0 });
    const beforeToday = await job(todayC.visits[0]);
    await expect(moveVisitFromPortal(db, account(todayC), { jobId: todayC.visits[0], newDate: addDays(today(), 2), window: "morning" })).rejects.toMatchObject({ code: "SAME_DAY" });
    await expect(skipOrCancelVisitFromPortal(db, account(todayC), { jobId: todayC.visits[0], reason: null })).rejects.toMatchObject({ code: "SAME_DAY" });
    expect(await job(todayC.visits[0])).toEqual(beforeToday);
    const old = await oldSystemVisit(5);
    await expect(moveVisitFromPortal(db, account({ phone: old.phone }), { jobId: old.id, newDate: addDays(today(), 8), window: "morning" })).rejects.toMatchObject({ code: "REQUEST_ONLY" });
    const other = await customer({ first: 4 });
    await expect(moveVisitFromPortal(db, account({ phone: "+13025559999" }), { jobId: other.visits[0], newDate: addDays(today(), 8), window: "morning" }))
      .rejects.toBeInstanceOf(PortalVisitChangeError);
    await expect(moveVisitFromPortal(db, account(other), { jobId: other.visits[0], newDate: today(), window: "morning" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(moveVisitFromPortal(db, account(other), { jobId: other.visits[0], newDate: addDays(today(), 57), window: "morning" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(texts.calls).toHaveLength(0);
  });

  it("My Home Skip skips one cleaning of a regular schedule (the rest stay); Cancel cancels a one-time cleaning", async () => {
    const { skipOrCancelVisitFromPortal } = await import("./customerPortalVisitChange");
    const weekly = await customer({ first: 3 });
    const later = await Promise.all(weekly.visits.slice(1).map(job));
    const skipped = await skipOrCancelVisitFromPortal(db, account(weekly), { jobId: weekly.visits[0], reason: "Traveling" });
    expect(skipped).toMatchObject({ jobId: weekly.visits[0], skipped: true });
    expect(["cancelled", "skipped"]).toContain((await job(weekly.visits[0])).bookingStatus);
    for (const [index, row] of later.entries()) expect((await job(weekly.visits[index + 1])).bookingStatus).toBe(row.bookingStatus);
    expect((await bookingOf(weekly.b)).status).not.toBe("cancelled");

    const once = await customer({ first: 5, recurrence: "one-time" });
    const cancelled = await skipOrCancelVisitFromPortal(db, account(once), { jobId: once.visits[0], reason: null });
    expect(cancelled).toMatchObject({ skipped: false, nextVisitDate: null });
    expect((await job(once.visits[0])).bookingStatus).toBe("cancelled");
    expect((await bookingOf(once.b)).status).toBe("cancelled");
    const cards = await db.select().from(opsChatMessages).where(eq(opsChatMessages.quickAction, "customer_portal_visit_changed"));
    expect(cards.some((card: any) => card.body.includes("Customer skipped a cleaning in My Home") && card.body.includes("Reason: Traveling"))).toBe(true);
    expect(cards.some((card: any) => card.body.includes("Customer cancelled their cleaning in My Home"))).toBe(true);
    const skipCard = cards.map((card: any) => JSON.parse(card.metadata)).find((meta: any) => meta.change === "skipped" && meta.jobId === weekly.visits[0]);
    expect(skipCard.card).toMatchObject({ to: null, next: skipped.nextVisitDate ?? null, reason: "Traveling", oneTime: false });
    const cancelCard = cards.map((card: any) => JSON.parse(card.metadata)).find((meta: any) => meta.change === "cancelled" && meta.jobId === once.visits[0]);
    expect(cancelCard.card).toMatchObject({ to: null, next: null, oneTime: true });
    expect(texts.calls.every(t => t.to === "+12028885362")).toBe(true);
  });

  it("My Home Skip goes through when the customer has another booking's cleaning on the next date; only the office is told about two schedules", async () => {
    const { skipOrCancelVisitFromPortal } = await import("./customerPortalVisitChange");
    const mine = await customer({ first: 3 }), other = await customer({ first: 24 });
    const last = await job(mine.visits[2]);
    await db.update(leadflowJobs).set({ customerPhone: last.customerPhone, customerEmail: last.customerEmail, jobAddress: last.jobAddress }).where(eq(leadflowJobs.id, other.visits[0]));
    const skipped = await skipOrCancelVisitFromPortal(db, account(mine), { jobId: mine.visits[2], reason: null });
    expect(skipped).toEqual({ jobId: mine.visits[2], skipped: true, nextVisitDate: null });
    expect((await job(mine.visits[2])).bookingStatus).toBe("cancelled");
    expect((await job(other.visits[0])).bookingStatus).toBe("assigned");
    const cards = await db.select().from(opsChatMessages).where(eq(opsChatMessages.quickAction, "customer_portal_visit_changed"));
    expect(cards.filter((card: any) => card.body.includes(mine.name) && card.body.includes("They may have two schedules.")).length).toBe(1);
    expect(texts.calls.every(t => t.to === "+12028885362")).toBe(true);
  });

  it("Stop reminder emails: stored lowercase, once", async () => {
    const { optOut, isOptedOut } = await import("./customerReminderEmails");
    expect(await optOut(pool as any, ["Pat@Example.invalid", "pat@example.invalid", "not an email"], { source: "my_home", accountId: 5, now: 1 })).toBe(1);
    expect(await optOut(pool as any, ["pat@example.invalid"], { source: "my_home", accountId: 5, now: 2 })).toBe(0);
    expect(await isOptedOut(pool as any, "PAT@example.invalid")).toBe(true);
  });

  it("Send me a test email: the address's own next cleaning (its sign-in link), else a sample with no sign-in link; records nothing; switch off", async () => {
    const { sendTestReminderEmail } = await import("./customerReminderEmails");
    const c = await customer({ first: 5 });
    const own = await sendTestReminderEmail(deps(), { to: `  ${c.email.toUpperCase()} `, kind: "3day" });
    expect(own).toEqual({ to: c.email.toUpperCase(), jobDate: addDays(today(), 5), sample: false });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe(c.email.toUpperCase());
    expect(sent[0].bodyHtml).toContain(`customer-portal/handoff?access=FAKE${c.visits[0]}&amp;view=reschedule&amp;visit=${c.visits[0]}`);
    const sample = await sendTestReminderEmail(deps(), { to: "owner-test@example.invalid", kind: "1day" });
    expect(sample).toEqual({ to: "owner-test@example.invalid", jobDate: addDays(today(), 1), sample: true });
    expect(sent[1].to).toBe("owner-test@example.invalid");
    expect(sent[1].bodyHtml).not.toContain("handoff");
    expect(sent[1].bodyHtml).not.toContain("visit=");
    expect(sent[1].bodyHtml).toContain("my-home?view=reschedule");
    expect(sent[1].bodyHtml).not.toContain(c.name);
    await expect(sendTestReminderEmail(deps(), { to: "not an email", kind: "3day" })).rejects.toThrow("Enter a valid email address.");
    expect(sent).toHaveLength(2);
    expect(((await pool.query("SELECT COUNT(*) AS n FROM customer_reminder_emails WHERE jobId = ?", [c.visits[0]])) as any)[0][0].n).toBe(0);
  });
});
