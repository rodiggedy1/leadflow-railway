// AI SMS tasks: a booking migrated from Launch27 (keeps its Launch27 visit IDs, "Billed through Launch27") is handled exactly like
// an original LeadFlow booking (owner, 2026-11-30). The SAME simulated customer texts go through the real task, proposal,
// Autopilot, booking-change, verification and confirmation code for both kinds; CRM, Day Board and team portal are read back.
// Real local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1), FAKE settings and text service, invented data. Skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { bookingAssignments, bookings, bookingSeries, cleanerProfiles, leadflowJobs, schedulingTeams } from "../../drizzle/schema";
import { createPublicBookingPriceSnapshot } from "../../shared/publicBookingPricing";
import type { Launch27Booking } from "../launch27";
import { getEasternBusinessDate, LEADFLOW_JOB_ORIGIN_RECURRENCE } from "../leadflowJobsService";
import { nativeBookingFrequency, NATIVE_BOOKING_OPERATIONAL_ORIGIN } from "../bookingLifecycleService";
import { businessLocalDateTimeToUtcMs } from "../utils/businessTime";
import { createClaudeCustomerTaskPersistence } from "./claudeCustomerTasksStore";
import * as actions from "./claudeBookingActions";
import { runBookingAutopilot, type AutopilotDeps } from "./bookingAutopilot";
import { TEAM_TEXT_NOT_TODAY_NOTE } from "../../shared/claudeBookingActions";

const network = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock("../openphone", async importOriginal => ({ ...(await importOriginal<object>()), sendSms: async (...args: unknown[]) => { network.calls.push(args); return { success: false }; } }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: actions.BookingActionDb, team = 0, cleanerId = 0, seq = 0, phoneSeq = 300;
const L27_TEAM = { id: 880501, title: "L27 Parity Team", share: 50, bgColor: "#888" };
const ALL_ON: Record<string, string> = { autoBookingActions: "true", autoBookingReschedule: "true", autoBookingCancel: "true", autoBookingSkip: "true", autoBookingInstructions: "true" };
const newPhone = () => `+1302556${String(++phoneSeq).padStart(4, "0")}`;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = () => getEasternBusinessDate();
const iso = (date: string, time: string) => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
const jobOf = async (id: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, id)))[0];
const visitsOf = async (bookingId: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId))).sort((a: any, b: any) => a.jobDate.localeCompare(b.jobDate) || a.id - b.id);
type Kind = "native" | "migrated";
type Customer = { kind: Kind; phone: string; b: number; next: number; nextDate: string; name: string };

function fakes(settings: Record<string, string> = ALL_ON) {
  const texts: Array<{ to: string; content: string; fromNumberId?: string }> = [];
  const deps: AutopilotDeps = { readSetting: async key => settings[key] ?? "false", sendSms: async input => { texts.push(input); return { success: true, messageId: `MSG-${++seq}` }; },
    cleanerJobLink: async (profileId, jobId) => `https://portal.example.invalid/c?t=${profileId}&job=leadflow%3A${jobId}` };
  return { texts, deps };
}

/** An original LeadFlow booking (as the booking form makes it), next visit in `nextInDays`. */
async function nativeCustomer(recurrence: "weekly" | "one-time", nextInDays: number): Promise<Customer> {
  const n = ++seq, phone = newPhone(), time = "10:00", now = new Date(), name = `Nina Native${n}`;
  const first = addDays(today(), nextInDays);
  const snapshot = createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: "standard", bedrooms: 2, bathrooms: 1, homeType: "House", condition: 5, maidCount: 1, hourCount: 1, extras: [], recurrence } as any);
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-PAR${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "a".repeat(64), source: "public", status: "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "not_started",
    customerName: `${name} Fictional`, customerPhone: phone, customerEmail: "nina@example.invalid", serviceId: "standard", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: `${n} Native St`, companyNotes: "Gate code on file", requestedLocalDate: first,
    requestedLocalTime: time, requestedTimeZone: "America/New_York", requestedStartAt: businessLocalDateTimeToUtcMs(first, time, "America/New_York"),
    recurrence, pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: recurrence === "one-time" ? null : 18000, priceSnapshot: snapshot, createdAt: now, updatedAt: now });
  const b = Number((inserted as any).insertId);
  if (recurrence !== "one-time") await db.insert(bookingSeries).values({ bookingId: b, status: "intent_pending", frequency: recurrence, anchorLocalDate: first, anchorLocalTime: time,
    timeZone: "America/New_York", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, createdAt: now, updatedAt: now });
  await db.insert(bookingAssignments).values({ bookingId: b, teamId: team, teamName: "Parity Team (fictional)", status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
  const visit = async (date: string, extra: Record<string, unknown> = {}) => Number(((await db.insert(leadflowJobs).values({
    origin: date === first ? NATIVE_BOOKING_OPERATIONAL_ORIGIN : LEADFLOW_JOB_ORIGIN_RECURRENCE, bookingId: b, jobDate: date, serviceDateTime: iso(date, time),
    customerName: `${name} Fictional`, customerPhone: phone, customerEmail: "nina@example.invalid", jobAddress: `${n} Native St`, serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: "[]", frequency: nativeBookingFrequency(recurrence), bookingStatus: "assigned", teamName: "Parity Team (fictional)", teamId: team,
    customerNotes: "Gate code on file", jobTotalCents: 18000, ...extra } as any))[0] as any).insertId);
  const next = await visit(first, recurrence === "one-time" ? {} : { nextOccurrenceCreatedAt: now });
  if (recurrence !== "one-time") { await visit(addDays(first, 7), { nextOccurrenceCreatedAt: now }); await visit(addDays(first, 14)); }
  return { kind: "native", phone, b, next, nextDate: addDays(today(), nextInDays), name };
}

/** A booking migrated from Launch27 through the real migration (Launch27 IDs kept, billed through Launch27). */
async function migratedCustomer(recurrence: "weekly" | "one-time", nextInDays: number): Promise<Customer> {
  const n = ++seq, phone = newPhone(), name = `Mia Migrated${n}`;
  const M = await import("../launch27MigrationService");
  const window = M.migrationWindow({ days: 60 }, today());
  const offsets = recurrence === "one-time" ? [nextInDays] : [nextInDays, nextInDays + 7, nextInDays + 14];
  const rows: Launch27Booking[] = offsets.map(offset => ({ id: 9_700_000 + (++seq), phone, firstName: name, lastName: "Fictional", fullName: `${name} Fictional`, email: "mia@example.invalid",
    serviceDate: iso(addDays(today(), offset), "10:00"), frequency: recurrence === "one-time" ? "One Time" : "Weekly", address: `${n} Migrated Ave, Testville, DE 19901`, city: "", state: "", zip: "",
    totalRevenue: 180, baseRevenue: 180, bookingStatus: "assigned", completed: false, teams: [L27_TEAM], serviceNames: ["2 bedrooms"], bedrooms: 2, bathrooms: 1, extras: [],
    customerNotes: "Gate code on file", staffNotes: "", requestedTeam: null, hasStripeCard: true, stripeCustomerId: "cus_fictional", paymentBrand: "visa", paymentLast4: "4242",
    chargesOnHoldCents: 0, chargesOutstandingCents: 0 }));
  const entries = rows.map(booking => ({ date: new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(booking.serviceDate)), booking }));
  const preview = await M.previewLaunch27Migration(db, entries, window, "launch27");
  const schedule = preview.schedules.find((row: any) => row.customerName === `${name} Fictional`)!;
  expect(schedule.status).toBe("ready");
  const out = await M.migrateLaunch27Schedules(db, { entries, window, source: "launch27", actor: { agentId: 7, agentName: "Fictional Admin" }, scheduleKeys: [schedule.key], confirmDuplicates: [] });
  expect(out.outcomes[0].result).toBe("migrated");
  const b = out.outcomes[0].bookingId!;
  const nextDate = addDays(today(), nextInDays);
  const next = (await visitsOf(b)).find((row: any) => row.jobDate === nextDate)!;
  expect(next.launch27BookingId).toBe(rows[0].id);                                 // the Launch27 ID is kept on the visit
  return { kind: "migrated", phone, b, next: next.id, nextDate, name };
}

/** The customer's text, with Claude's proposal, stored as the SMS pipeline stores it (conversation + task + proposal). */
async function text(c: Customer, inbound: string, proposal: Record<string, unknown>) {
  const n = ++seq, messageId = `PAR-msg-${Date.now()}-${n}`, now = Date.now();
  const [session] = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, ?, ?)",
    [c.phone, c.name, JSON.stringify([{ role: "user", content: inbound, ts: now, opMsgId: messageId }])]) as any;
  const persistence = createClaudeCustomerTaskPersistence(), items = [{ title: "Booking change", evidenceQuote: inbound }];
  return db.transaction(async tx => {
    const id = await persistence.createTask(tx, { sessionId: Number(session.insertId), customerName: c.name, customerPhone: c.phone, sourceMessageId: messageId, sourceText: inbound,
      receivedAt: now, receivingPhoneNumberId: "PN-line-2", receivingPhoneNumber: "+13025550100" },
      { replyText: "We'll take care of it and confirm once it's done.", task: { title: "Booking change", items, bookingAction: proposal } }, `par-task:${now}:${n}`);
    await actions.attachProposedBookingAction(tx, { id: id!, items: items.map((item, index) => ({ id: `item-${index + 1}`, evidenceQuote: item.evidenceQuote })) }, proposal, inbound);
    return id!;
  });
}
const view = async (id: number) => (await actions.getBookingActionView(db, id))!;
const taskOf = async (id: number) => { const p = createClaudeCustomerTaskPersistence(); return db.transaction(async tx => p.parseTask(await p.taskRow(tx, id))); };
const portalJobIds = async (from: string, to: string) => (await (await import("../cleanerPortalJobResolver")).listOwnedLeadflowJobs(cleanerId, from, to, "unavailable")).jobs.map(row => row.job.id);
const crm = async (c: Customer) => { const [booking] = await db.select().from(bookings).where(eq(bookings.id, c.b));
  return (await import("../bookingAppointmentsService")).bookingAppointments(db as any, booking, today()); };
const dayBoard = async (date: string) => (await (await import("../bookingAppointmentsService")).nativeJobsOnDate(db as any, date)).map(job => job.id);

run("AI SMS tasks: migrated bookings are handled exactly like original LeadFlow bookings", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool) as unknown as actions.BookingActionDb; process.env.DATABASE_URL = url;
    await pool.query("CREATE TABLE IF NOT EXISTS leadflow_launch27_visit_notes (launch27BookingId INT NOT NULL PRIMARY KEY, staffNotes TEXT NULL)");
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "booking_funnel_records", "booking_payment_profiles", "booking_notification_deliveries",
      "ops_chat_messages", "scheduling_teams", "cleaner_profiles", "conversation_sessions", "leadflow_booking_messages", "cleaner_portal_job_progress", "app_settings",
      "leadflow_launch27_visit_notes", "payment_authorizations", "booking_cash_app_payments", "team_day_unavailability"]) await pool.query(`DELETE FROM \`${table}\``);
    // One team, linked as in production: the scheduling team carries its Launch27 team ID; the portal login is the Launch27 team.
    team = Number(((await db.insert(schedulingTeams).values({ name: "Parity Team (fictional)", launch27TeamId: L27_TEAM.id } as any))[0] as any).insertId);
    cleanerId = Number(((await db.insert(cleanerProfiles).values({ name: "Parity Team (fictional)", phone: "+13025550931", language: "es", isActive: 1, payPercent: "50", launch27TeamId: L27_TEAM.id } as any))[0] as any).insertId);
    await pool.query("INSERT INTO app_settings (`key`, value, label, fieldType) VALUES ('nativeRecurrenceHorizon', 'true', 't', 'toggle'), ('nativeRecurrenceHorizonLastRun', '', 't', 'text')");
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; });

  const both = async (recurrence: "weekly" | "one-time", nextInDays: number) => [await nativeCustomer(recurrence, nextInDays), await migratedCustomer(recurrence, nextInDays)];

  it("identification by phone and booking source: both are LeadFlow bookings (the kept Launch27 IDs and billing don't make a migrated one 'Launch27')", async () => {
    for (const c of await both("weekly", 4)) {
      const visits = await actions.upcomingVisits(db, c.phone, today(), { includeContinuations: true });
      expect(visits.length, c.kind).toBeGreaterThan(0);
      expect(visits.every(visit => visit.bookingId === c.b), c.kind).toBe(true);
      expect(visits.map(visit => visit.jobId), c.kind).toContain(c.next);
      const id = await text(c, "Can we skip my next cleaning?", { type: "skip_visit", visitDate: c.nextDate, newDate: null, newTime: null, evidenceQuote: "skip my next cleaning" });
      expect(await actions.taskBookingSource(db, id), c.kind).toEqual({ source: "native", launch27BookingIds: [] });
      // Automation off: an actionable staff task with the right booking and appointment, nothing changed or sent.
      const off = fakes({});
      expect(await runBookingAutopilot(db, id, off.deps), c.kind).toBe("off");
      const v = await view(id);
      expect(v.record.status, c.kind).toBe("proposed");
      expect(v.assessment?.visit, c.kind).toMatchObject({ jobId: c.next, bookingId: c.b, date: c.nextDate });
      expect(off.texts).toEqual([]); expect((await jobOf(c.next)).bookingStatus, c.kind).toBe("assigned");
    }
  });

  it("RESCHEDULE one appointment (automation on): moved, verified, confirmed, task open for review; CRM, Day Board and portal show the new date", async () => {
    const outcomes: unknown[] = [];
    for (const c of await both("weekly", 5)) {
      const newDate = addDays(c.nextDate, c.kind === "native" ? 2 : 3), quote = "move my next cleaning a few days later at 2pm"; // different days: same team, no clash between the two test customers
      const id = await text(c, `Hi, can you ${quote}?`, { type: "reschedule_visit", visitDate: c.nextDate, newDate, newTime: "14:00", evidenceQuote: quote });
      const f = fakes();
      const outcome = await runBookingAutopilot(db, id, f.deps);
      const record = (await view(id)).record;
      expect((await jobOf(c.next)).jobDate, c.kind).toBe(newDate);
      expect(record.history.map(h => h.action), c.kind).toEqual(expect.arrayContaining(["executed", "verified", "confirmation_sent"]));
      expect(f.texts.filter(t => t.to === c.phone), c.kind).toHaveLength(1);
      expect(f.texts.find(t => t.to === c.phone)!.content, c.kind).toMatch(/moved to .+ at 2:00 PM/);
      expect((await taskOf(id)).status, c.kind).not.toBe("done");                                   // open for staff review
      expect((await crm(c)).find(a => a.jobId === c.next), c.kind).toMatchObject({ date: newDate, time: "14:00" });
      expect(await dayBoard(newDate), c.kind).toContain(c.next);
      expect(await dayBoard(c.nextDate), c.kind).not.toContain(c.next);
      expect(await portalJobIds(newDate, newDate), c.kind).toContain(c.next);
      // A later recurring appointment (LeadFlow-made): moved too (owner, 2026-11-30), only that one, for both kinds.
      // (Different days for the two test customers: they share one test team, and the same slot would be a real clash.)
      const laterDate = addDays(c.nextDate, 7), quote2 = "move the cleaning after that one day later";
      const laterNew = addDays(laterDate, c.kind === "native" ? 1 : 2);
      const later = await text(c, quote2, { type: "reschedule_visit", visitDate: laterDate, newDate: laterNew, newTime: "10:00", evidenceQuote: quote2 });
      const laterJob = (await visitsOf(c.b)).find((row: any) => row.jobDate === laterDate)!;
      const g = fakes();
      const laterOutcome = await runBookingAutopilot(db, later, g.deps);
      expect((await jobOf(laterJob.id)).jobDate, c.kind).toBe(laterNew);
      outcomes.push({ outcome, status: record.status, remaining: record.autopilot?.remaining, laterOutcome, laterRemaining: (await view(later)).record.autopilot?.remaining, laterTexts: g.texts.length });
    }
    console.log("[parity] reschedule outcome (native, migrated):", JSON.stringify(outcomes));
    expect(outcomes[0]).toMatchObject({ outcome: "resolved", laterOutcome: "resolved", laterRemaining: [], laterTexts: 1 });
    expect(outcomes[1]).toEqual(outcomes[0]);                                                        // identical for both kinds
  });

  it("SKIP a recurring appointment: skipped, verified, confirmed; the next appointment stays; portal and Day Board drop it", async () => {
    const outcomes: unknown[] = [];
    for (const c0 of await both("weekly", 6)) {
      const skipDate = addDays(c0.nextDate, 7), c = { ...c0, nextDate: skipDate, next: (await visitsOf(c0.b)).find((row: any) => row.jobDate === skipDate)!.id };
      const quote = "Can we skip that cleaning?";
      const id = await text(c, quote, { type: "skip_visit", visitDate: c.nextDate, newDate: null, newTime: null, evidenceQuote: quote });
      const f = fakes();
      const outcome = await runBookingAutopilot(db, id, f.deps);
      expect((await jobOf(c.next)).bookingStatus, c.kind).toBe("cancelled");
      expect((await visitsOf(c.b)).some((row: any) => row.jobDate === addDays(c.nextDate, 7) && row.bookingStatus === "assigned"), c.kind).toBe(true);
      expect((await crm(c)).find(a => a.jobId === c.next)?.state, c.kind).toBe("skipped");
      expect(await portalJobIds(c.nextDate, c.nextDate), c.kind).not.toContain(c.next);
      expect((await jobOf(c.next)).bookingStatus, c.kind).toBe("cancelled");                     // the Day Board shows it as cancelled
      expect(f.texts.filter(t => t.to === c.phone), c.kind).toHaveLength(1);
      expect((await taskOf(id)).status, c.kind).not.toBe("done");
      outcomes.push({ outcome, status: (await view(id)).record.status });
    }
    expect(outcomes[1]).toEqual(outcomes[0]);
  });

  it("CANCEL a one-time booking: cancelled, verified, confirmed; nothing charged or refunded", async () => {
    const outcomes: unknown[] = [];
    for (const c of await both("one-time", 7)) {
      const quote = "Please cancel my cleaning";
      const id = await text(c, quote, { type: "cancel_visit", visitDate: c.nextDate, newDate: null, newTime: null, evidenceQuote: quote });
      const f = fakes();
      const outcome = await runBookingAutopilot(db, id, f.deps);
      expect((await db.select().from(bookings).where(eq(bookings.id, c.b)))[0].status, c.kind).toBe("cancelled");
      expect((await jobOf(c.next)).bookingStatus, c.kind).toBe("cancelled");
      expect(await portalJobIds(c.nextDate, c.nextDate), c.kind).not.toContain(c.next);
      expect(f.texts.filter(t => t.to === c.phone), c.kind).toHaveLength(1);
      expect((await taskOf(id)).status, c.kind).not.toBe("done");
      outcomes.push({ outcome, status: (await view(id)).record.status });
    }
    expect(((await pool.query("SELECT COUNT(*) AS n FROM payment_authorizations")) as any)[0][0].n).toBe(0);
    expect(outcomes[1]).toEqual(outcomes[0]);
  });

  it("INSTRUCTIONS for one appointment: saved, verified, customer confirmed; CRM and portal show them (team not texted for a later day, for both kinds)", async () => {
    const outcomes: unknown[] = [];
    // A cleaning in 3 days (migration only brings over later visits): team texts go out only for same-day cleanings
    // (owner, 2026-12-02), so neither team is texted and both cards say why — the same for both kinds.
    for (const c of await both("weekly", 3)) {
      const quote = "please use the side door";
      const id = await text(c, `Next time ${quote}.`, { type: "update_instructions", visitDate: c.nextDate, newDate: null, newTime: null, evidenceQuote: quote, scope: "visit",
        instructions: "Please use the side door.", teamTranslations: { es: "Por favor usen la puerta lateral.", pt: "Por favor usem a porta lateral." } });
      const f = fakes();
      const outcome = await runBookingAutopilot(db, id, f.deps);
      const record = (await view(id)).record;
      expect((await jobOf(c.next)).customerNotes, c.kind).toContain("Please use the side door.");
      expect(record.history.map(h => h.action), c.kind).toEqual(expect.arrayContaining(["executed", "verified"]));
      expect(f.texts.filter(t => t.to === c.phone), c.kind).toHaveLength(1);
      expect((await crm(c)).find(a => a.jobId === c.next)?.instructions, c.kind).toContain("Please use the side door.");
      const { signCleanerSession } = await import("../_core/cleanerAuth");
      const token = await signCleanerSession({ cleanerId, cleanerName: "Parity Team (fictional)", cleanerPhone: "" });
      const { cleanerPortalReadOnlyRouter } = await import("../cleanerPortalReadOnlyRouter");
      const week = await cleanerPortalReadOnlyRouter.createCaller({ req: { headers: { cookie: `cleaner_session_id=${token}` } }, res: {} } as any).getMyJobsWeek();
      expect(week.find(job => job.portalJobKey === `leadflow:${c.next}`)?.customerNotes, c.kind).toContain("Please use the side door.");
      expect((await taskOf(id)).status, c.kind).not.toBe("done");
      outcomes.push({ outcome, teamTexted: f.texts.some(t => t.to === "+13025550931"), remaining: record.autopilot?.remaining,
        notTodayNote: record.autopilot?.done.includes(TEAM_TEXT_NOT_TODAY_NOTE) });
    }
    console.log("[parity] instructions outcome (native, migrated):", JSON.stringify(outcomes));
    expect(outcomes[0]).toEqual({ outcome: "resolved", teamTexted: false, remaining: [], notTodayNote: true });
    expect(outcomes[1]).toEqual(outcomes[0]);
    expect(network.calls).toEqual([]);
  });
});
