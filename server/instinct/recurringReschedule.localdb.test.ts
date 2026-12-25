// AI rescheduling of recurring cleanings (owner-approved 2026-11-30), on an original LeadFlow booking AND a booking migrated
// from Launch27, with simulated customer texts through the real task, proposal, Autopilot, booking-change, verification and
// confirmation code: one later appointment, a permanent schedule change, ambiguous requests and the customer's answers,
// short gaps, later visit generation, team texts and conflicts, independent switches, duplicate prevention; tasks stay open.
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
import { operationalBookingLocalTime } from "../bookingRescheduleService";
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
let pool: mysql.Pool, db: actions.BookingActionDb, seq = 0, phoneSeq = 400, teamSeq = 0;
const BASE: Record<string, string> = { autoBookingActions: "true", autoBookingReschedule: "true", autoBookingRescheduleSeries: "false", autoBookingInstructions: "true" };
const ALL: Record<string, string> = { ...BASE, autoBookingRescheduleSeries: "true" };
const newPhone = () => `+1302557${String(++phoneSeq).padStart(4, "0")}`;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const weekday = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();
const today = () => getEasternBusinessDate();
const iso = (date: string, time: string) => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
type Kind = "native" | "migrated";
type Team = { id: number; name: string; l27: { id: number; title: string; share: number; bgColor: string }; cleanerId: number; phone: string };
type Customer = { kind: Kind; phone: string; b: number; name: string; team: Team };
/** Each test customer has its own team, linked as in production: the scheduling team carries its Launch27 team ID and the
 * team's cleaner profile (portal login, phone) uses that ID. Separate teams keep one customer's moves from clashing with another's. */
async function newTeam(): Promise<Team> {
  const n = ++teamSeq, name = `Team R${n} (fictional)`, l27 = { id: 881000 + n, title: `L27 Team R${n}`, share: 50, bgColor: "#888" }, phone = `+1302558${String(n).padStart(4, "0")}`;
  const id = Number(((await db.insert(schedulingTeams).values({ name, launch27TeamId: l27.id } as any))[0] as any).insertId);
  const cleanerId = Number(((await db.insert(cleanerProfiles).values({ name, phone, language: "es", isActive: 1, payPercent: "50", launch27TeamId: l27.id } as any))[0] as any).insertId);
  return { id, name, l27, cleanerId, phone };
}

function fakes(settings: Record<string, string>) {
  const texts: Array<{ to: string; content: string; fromNumberId?: string }> = [];
  const deps: AutopilotDeps = { readSetting: async key => settings[key] ?? "false", sendSms: async input => { texts.push(input); return { success: true, messageId: `MSG-${++seq}` }; },
    cleanerJobLink: async (profileId, jobId) => `https://portal.example.invalid/c?t=${profileId}&job=leadflow%3A${jobId}` };
  return { texts, deps };
}
const visitsOf = async (b: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, b))).sort((x: any, y: any) => x.jobDate.localeCompare(y.jobDate) || x.id - y.id);
const active = (rows: any[]) => rows.filter(row => !["cancelled", "canceled", "rescheduled", "missing_from_launch27"].includes(row.bookingStatus));
const timeOf = (row: any) => operationalBookingLocalTime(row.serviceDateTime);
const fingerprint = (row: any) => JSON.stringify([row.id, row.jobDate, row.serviceDateTime, row.bookingStatus, row.jobTotalCents, row.teamId, row.customerNotes]);
const extend = async (b: number, at = today()) => (await import("../nativeRecurrenceHorizon")).extendNativeRecurrenceHorizon(db as any, { bookingIds: [b], today: at });

/** An original LeadFlow weekly booking: its own visit in `inDays`, then LeadFlow's weekly visits for 90 days. */
async function nativeCustomer(inDays: number): Promise<Customer> {
  const team = await newTeam();
  const n = ++seq, phone = newPhone(), time = "10:00", now = new Date(), name = `Nina Native${n}`, first = addDays(today(), inDays);
  const snapshot = createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: "standard", bedrooms: 2, bathrooms: 1, homeType: "House", condition: 5, maidCount: 1, hourCount: 1, extras: [], recurrence: "weekly" } as any);
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-RR${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "a".repeat(64), source: "public", status: "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "not_started",
    customerName: `${name} Fictional`, customerPhone: phone, customerEmail: "nina@example.invalid", serviceId: "standard", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: `${n} Native St`, companyNotes: "Gate code on file", requestedLocalDate: first,
    requestedLocalTime: time, requestedTimeZone: "America/New_York", requestedStartAt: businessLocalDateTimeToUtcMs(first, time, "America/New_York"),
    recurrence: "weekly", pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, priceSnapshot: snapshot, createdAt: now, updatedAt: now });
  const b = Number((inserted as any).insertId);
  await db.insert(bookingSeries).values({ bookingId: b, status: "intent_pending", frequency: "weekly", anchorLocalDate: first, anchorLocalTime: time,
    timeZone: "America/New_York", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, createdAt: now, updatedAt: now });
  await db.insert(bookingAssignments).values({ bookingId: b, teamId: team.id, teamName: team.name, status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
  await db.insert(leadflowJobs).values({ origin: NATIVE_BOOKING_OPERATIONAL_ORIGIN, bookingId: b, jobDate: first, serviceDateTime: iso(first, time),
    customerName: `${name} Fictional`, customerPhone: phone, customerEmail: "nina@example.invalid", jobAddress: `${n} Native St`, serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: "[]", frequency: nativeBookingFrequency("weekly"), bookingStatus: "assigned", teamName: team.name, teamId: team.id,
    customerNotes: "Gate code on file", jobTotalCents: 20000 } as any);
  await extend(b);
  return { kind: "native", phone, b, name, team };
}

/** A weekly booking migrated from Launch27 through the real migration (Launch27 IDs kept, billed through Launch27). */
async function migratedCustomer(inDays: number): Promise<Customer> {
  const team = await newTeam();
  const n = ++seq, phone = newPhone(), name = `Mia Migrated${n}`;
  const M = await import("../launch27MigrationService");
  const window = M.migrationWindow({ days: 60 }, today());
  const rows: Launch27Booking[] = [inDays, inDays + 7, inDays + 14].map(offset => ({ id: 9_800_000 + (++seq), phone, firstName: name, lastName: "Fictional", fullName: `${name} Fictional`,
    email: "mia@example.invalid", serviceDate: iso(addDays(today(), offset), "10:00"), frequency: "Weekly", address: `${n} Migrated Ave, Testville, DE 19901`, city: "", state: "", zip: "",
    totalRevenue: 180, baseRevenue: 180, bookingStatus: "assigned", completed: false, teams: [team.l27], serviceNames: ["2 bedrooms"], bedrooms: 2, bathrooms: 1, extras: [],
    customerNotes: "Gate code on file", staffNotes: "", requestedTeam: null, hasStripeCard: true, stripeCustomerId: "cus_fictional", paymentBrand: "visa", paymentLast4: "4242",
    chargesOnHoldCents: 0, chargesOutstandingCents: 0 }));
  const entries = rows.map(booking => ({ date: new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(booking.serviceDate)), booking }));
  const preview = await M.previewLaunch27Migration(db, entries, window, "launch27");
  const schedule = preview.schedules.find((row: any) => row.customerName === `${name} Fictional`)!;
  expect(schedule.status).toBe("ready");
  const out = await M.migrateLaunch27Schedules(db, { entries, window, source: "launch27", actor: { agentId: 7, agentName: "Fictional Admin" }, scheduleKeys: [schedule.key], confirmDuplicates: [] });
  expect(out.outcomes[0].result).toBe("migrated");
  return { kind: "migrated", phone, b: out.outcomes[0].bookingId!, name, team };
}

/** The customer's text, with Claude's proposal (or none), stored as the SMS pipeline stores it. */
async function text(c: Customer, inbound: string, proposal: Record<string, unknown> | null) {
  const n = ++seq, messageId = `RR-msg-${Date.now()}-${n}`, now = Date.now();
  const [session] = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, ?, ?)",
    [c.phone, c.name, JSON.stringify([{ role: "user", content: inbound, ts: now, opMsgId: messageId }])]) as any;
  const persistence = createClaudeCustomerTaskPersistence(), items = [{ title: "Booking change", evidenceQuote: inbound }];
  return db.transaction(async tx => {
    const id = await persistence.createTask(tx, { sessionId: Number(session.insertId), customerName: c.name, customerPhone: c.phone, sourceMessageId: messageId, sourceText: inbound,
      receivedAt: now, receivingPhoneNumberId: "PN-line-2", receivingPhoneNumber: "+13025550100" },
      { replyText: "Of course!", task: { title: "Booking change", items, bookingAction: proposal } }, `rr-task:${now}:${n}`);
    if (proposal) await actions.attachProposedBookingAction(tx, { id: id!, items: items.map((item, index) => ({ id: `item-${index + 1}`, evidenceQuote: item.evidenceQuote })) }, proposal, inbound);
    return id!;
  });
}
const view = async (id: number) => (await actions.getBookingActionView(db, id))!;
const taskOf = async (id: number) => { const p = createClaudeCustomerTaskPersistence(); return db.transaction(async tx => p.parseTask(await p.taskRow(tx, id))); };
const reschedule = (visitDate: string, newDate: string, newTime: string, quote: string, extra: Record<string, unknown> = {}) =>
  ({ type: "reschedule_visit", visitDate, newDate, newTime, evidenceQuote: quote, ...extra });

run("AI rescheduling of recurring cleanings: original and migrated bookings alike", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool) as unknown as actions.BookingActionDb; process.env.DATABASE_URL = url;
    await pool.query("CREATE TABLE IF NOT EXISTS leadflow_launch27_visit_notes (launch27BookingId INT NOT NULL PRIMARY KEY, staffNotes TEXT NULL)");
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "booking_funnel_records", "booking_payment_profiles", "booking_notification_deliveries",
      "ops_chat_messages", "scheduling_teams", "cleaner_profiles", "conversation_sessions", "leadflow_booking_messages", "cleaner_portal_job_progress", "app_settings",
      "leadflow_launch27_visit_notes", "payment_authorizations", "booking_cash_app_payments", "team_day_unavailability", "team_availability_checkins"]) await pool.query(`DELETE FROM \`${table}\``);
    await pool.query("INSERT INTO app_settings (`key`, value, label, fieldType) VALUES ('nativeRecurrenceHorizon', 'true', 't', 'toggle'), ('nativeRecurrenceHorizonLastRun', '', 't', 'text')");
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; });
  const both = async (inDays: number) => [await nativeCustomer(inDays), await migratedCustomer(inDays)];

  it("ONE LATER APPOINTMENT: only that appointment moves (price, team, instructions kept); verified, confirmed, task open; the others are unchanged", async () => {
    const summaries: unknown[] = [];
    for (const c of await both(3)) {
      const before = active(await visitsOf(c.b));
      const target = before[2];                                                     // a later, LeadFlow-made appointment (not the booking's own)
      expect(target.origin, c.kind).toBe(LEADFLOW_JOB_ORIGIN_RECURRENCE);
      const newDate = addDays(target.jobDate, 1), quote = "move the cleaning on that day to the next day at 2pm, just that one";
      const id = await text(c, quote, reschedule(target.jobDate, newDate, "14:00", quote));
      const f = fakes(BASE);
      const outcome = await runBookingAutopilot(db, id, f.deps);
      const after = await visitsOf(c.b);
      const moved = after.find((row: any) => row.id === target.id);
      expect(moved, c.kind).toMatchObject({ jobDate: newDate, jobTotalCents: target.jobTotalCents, teamId: target.teamId, teamName: target.teamName, customerNotes: target.customerNotes, bookingStatus: "assigned" });
      expect(timeOf(moved), c.kind).toBe("14:00");
      for (const row of before.filter((row: any) => row.id !== target.id)) expect(fingerprint(after.find((x: any) => x.id === row.id)), c.kind).toBe(fingerprint(row)); // others untouched
      expect(new Set(active(after).map((row: any) => row.jobDate)).size, c.kind).toBe(active(after).length);   // no duplicate day
      const record = (await view(id)).record;
      expect(record.history.map(h => h.action), c.kind).toEqual(expect.arrayContaining(["executed", "verified", "confirmation_sent"]));
      expect(f.texts.map(t => t.to), c.kind).toEqual([c.phone]);                    // the customer only, once (after verification)
      expect(f.texts[0].content, c.kind).toMatch(/you're all set! Your cleaning has been moved to .+ at 2:00 PM\. – Maids in Black$/);
      expect((await taskOf(id)).status, c.kind).toBe("done");                       // fully done: closed by Instinct
      summaries.push({ outcome, verification: record.verification?.outcome, remaining: record.autopilot?.remaining });
    }
    expect(summaries[0]).toEqual({ outcome: "resolved", verification: "verified", remaining: [] });
    expect(summaries[1]).toEqual(summaries[0]);
  });

  it("PERMANENT SCHEDULE CHANGE (customer explicit, own switch on): this and every later appointment move; history, frequency, prices, team, instructions kept; the schedule itself updated; later visits follow the new schedule; no duplicates", async () => {
    const summaries: unknown[] = [];
    for (const c of await both(2)) {
      const before = await visitsOf(c.b), upcoming = active(before);
      const from = upcoming[1];                                                     // from the second appointment on
      const newDate = addDays(from.jobDate, 2), quote = "from now on please come two days later at 2pm";
      const id = await text(c, quote, reschedule(from.jobDate, newDate, "14:00", quote, { scope: "future" }));
      const f = fakes(ALL);
      const outcome = await runBookingAutopilot(db, id, f.deps);
      const after = await visitsOf(c.b);
      for (const row of upcoming) {
        const now = after.find((x: any) => x.id === row.id);
        if (row.jobDate < from.jobDate) { expect(fingerprint(now), c.kind).toBe(fingerprint(row)); continue; }   // earlier ones unchanged
        expect(now, c.kind).toMatchObject({ jobDate: addDays(row.jobDate, 2), jobTotalCents: row.jobTotalCents, teamId: row.teamId, customerNotes: row.customerNotes, frequency: row.frequency });
        expect(timeOf(now), c.kind).toBe("14:00");
      }
      const [booking] = await db.select().from(bookings).where(eq(bookings.id, c.b));
      const [schedule] = await db.select().from(bookingSeries).where(eq(bookingSeries.bookingId, c.b));
      expect(booking.recurrence, c.kind).toBe("weekly");
      expect(schedule, c.kind).toMatchObject({ frequency: "weekly", anchorLocalTime: "14:00" });
      expect(weekday(schedule.anchorLocalDate), c.kind).toBe(weekday(newDate));     // the recurring schedule itself moved
      // Later visit generation continues on the new schedule, without duplicates.
      await extend(c.b, addDays(today(), 21));
      const generated = active(await visitsOf(c.b)).filter((row: any) => row.jobDate >= newDate);
      expect(generated.length, c.kind).toBeGreaterThan(upcoming.length - 1);
      expect(generated.every((row: any) => weekday(row.jobDate) === weekday(newDate) && timeOf(row) === "14:00"), c.kind).toBe(true);
      const days = active(await visitsOf(c.b)).map((row: any) => row.jobDate);
      expect(new Set(days).size, c.kind).toBe(days.length);
      const record = (await view(id)).record;
      expect(record.verification?.outcome, c.kind).toBe("verified");
      const first = c.name.split(" ")[0];
      expect(f.texts, c.kind).toHaveLength(1);
      expect(f.texts[0].content, c.kind).toMatch(new RegExp(`^You're all set, ${first}! Starting [A-Z][a-z]+day, [A-Z][a-z]+ \\d+, your cleanings will be every week on [A-Z][a-z]+days at 2:00 PM\\. – Maids in Black$`));
      expect((await taskOf(id)).status, c.kind).toBe("done");
      summaries.push({ outcome, remaining: record.autopilot?.remaining });
    }
    expect(summaries[0]).toEqual({ outcome: "resolved", remaining: [] });
    expect(summaries[1]).toEqual(summaries[0]);
  });

  it("PERMANENT SCHEDULE CHANGE from the booking's own first appointment (the CRM's booking-level save): booking date, schedule and every appointment follow", async () => {
    const summaries: unknown[] = [];
    for (const c of await both(10)) {
      const upcoming = active(await visitsOf(c.b)), own = upcoming[0];
      const [bookingBefore] = await db.select().from(bookings).where(eq(bookings.id, c.b));
      expect(own.jobDate, c.kind).toBe(bookingBefore.requestedLocalDate);            // the booking's own appointment
      const newDate = addDays(own.jobDate, 1), quote = "from now on one day later, at 11am";
      const id = await text(c, quote, reschedule(own.jobDate, newDate, "11:00", quote, { scope: "future" }));
      const f = fakes(ALL);
      const outcome = await runBookingAutopilot(db, id, f.deps);
      const after = await visitsOf(c.b);
      for (const row of upcoming) {
        const now = after.find((x: any) => x.id === row.id);
        expect(now, c.kind).toMatchObject({ jobDate: addDays(row.jobDate, 1), jobTotalCents: row.jobTotalCents, teamId: row.teamId, customerNotes: row.customerNotes });
        expect(timeOf(now), c.kind).toBe("11:00");
      }
      const [booking] = await db.select().from(bookings).where(eq(bookings.id, c.b));
      const [schedule] = await db.select().from(bookingSeries).where(eq(bookingSeries.bookingId, c.b));
      expect(booking, c.kind).toMatchObject({ requestedLocalDate: newDate, requestedLocalTime: "11:00", recurrence: "weekly",
        firstCleaningTotalCents: bookingBefore.firstCleaningTotalCents, futureVisitTotalCents: bookingBefore.futureVisitTotalCents });
      expect(schedule, c.kind).toMatchObject({ frequency: "weekly", anchorLocalDate: newDate, anchorLocalTime: "11:00" });
      const days = active(await visitsOf(c.b)).map((row: any) => row.jobDate);
      expect(new Set(days).size, c.kind).toBe(days.length);
      expect(f.texts.map(t => t.content), c.kind).toEqual([expect.stringMatching(/^You're all set, .+! Starting .+, your cleanings will be every week on [A-Z][a-z]+days at 11:00 AM\. – Maids in Black$/)]);
      summaries.push({ outcome, verified: (await view(id)).record.verification?.outcome });
    }
    expect(summaries[0]).toEqual({ outcome: "resolved", verified: "verified" });
    expect(summaries[1]).toEqual(summaries[0]);
  });

  it("INDEPENDENT SWITCHES: a schedule change needs its own switch; one-appointment moves need the reschedule switch; nothing happens otherwise", async () => {
    for (const c of await both(4)) {
      const [first, second] = active(await visitsOf(c.b));
      const quote = "from now on Tuesdays at 2pm";
      const series = await text(c, quote, reschedule(second.jobDate, addDays(second.jobDate, 1), "14:00", quote, { scope: "future" }));
      const f = fakes(BASE);                                                        // series switch off, reschedule switch on
      expect(await runBookingAutopilot(db, series, f.deps), c.kind).toBe("off");
      expect((await view(series)).record.status, c.kind).toBe("proposed");          // waits for staff on the card
      const quote2 = "just move that one to 2pm";
      const one = await text(c, quote2, reschedule(first.jobDate, first.jobDate, "14:00", quote2));
      const g = fakes({ ...ALL, autoBookingReschedule: "false" });                   // series on, reschedule off
      expect(await runBookingAutopilot(db, one, g.deps), c.kind).toBe("off");
      expect([...f.texts, ...g.texts]).toEqual([]);
      expect(timeOf((await visitsOf(c.b)).find((row: any) => row.id === first.id)), c.kind).toBe("10:00");
    }
  });

  it("AMBIGUOUS request → no change, the AI asks; the customer's answer (one appointment) → that appointment only", async () => {
    for (const c of await both(5)) {
      const before = await visitsOf(c.b), [first, second] = active(before);
      // "Can we do Wednesdays instead?" is unclear (one or all): the AI asks in its reply and proposes nothing.
      const asked = await text(c, "Can we do Wednesdays instead?", null);
      expect(await actions.getBookingActionView(db, asked), c.kind).toBeNull();
      expect(await runBookingAutopilot(db, asked, fakes(ALL).deps), c.kind).toBe("off");
      expect((await visitsOf(c.b)).map(fingerprint), c.kind).toEqual(before.map(fingerprint));
      // The customer answers: just the next one. The AI proposes that one appointment (scope "visit").
      const quote = "Just the next one please";
      const answer = await text(c, quote, reschedule(second.jobDate, addDays(second.jobDate, 1), "10:00", quote, { scope: "visit" }));
      expect((await view(answer)).record.request.scope, c.kind).toBeUndefined();   // stored as one appointment
      const f = fakes(ALL);
      expect(await runBookingAutopilot(db, answer, f.deps), c.kind).toBe("resolved");
      const after = await visitsOf(c.b);
      expect(after.find((row: any) => row.id === second.id)!.jobDate, c.kind).toBe(addDays(second.jobDate, 1));
      expect(after.filter((row: any) => row.id !== second.id).map(fingerprint), c.kind).toEqual(before.filter((row: any) => row.id !== second.id).map(fingerprint)); // never the whole series
      expect(first.id).toBeTruthy();
    }
  });

  // Owner, 2026-12-01: a short gap no longer holds the change back; it is done and noted for staff.
  it("SHORT GAP: done straight away and noted for staff (no question first); a confirmed one goes ahead the same way", async () => {
    for (const c of await both(6)) {
      const [, second] = active(await visitsOf(c.b));
      const newDate = addDays(second.jobDate, 5);                                  // 2 days before the following weekly cleaning (limit 4)
      const quote = "can you move that one five days later?";
      const unconfirmed = await text(c, quote, reschedule(second.jobDate, newDate, "10:00", quote));
      const v = await view(unconfirmed);
      expect(v.assessment!.shortGap, c.kind).toEqual({ date: addDays(second.jobDate, 7), days: 2, limitDays: 4 });
      expect(v.assessment!.executable, c.kind).toBe(true);                         // a clarification, not a restriction: staff can still approve
      const f = fakes(ALL);
      expect(await runBookingAutopilot(db, unconfirmed, f.deps), c.kind).toBe("resolved");
      expect((await view(unconfirmed)).record.autopilot!.done.join(" "), c.kind).toMatch(/Note: Short gap: the new date is 2 days from the cleaning on /);
      expect((await visitsOf(c.b)).find((row: any) => row.id === second.id)!.jobDate, c.kind).toBe(newDate);
      expect(f.texts.map(t => t.to), c.kind).toEqual([c.phone]);
      // Moved back by the staff-side tool is not needed: the confirmed request below asks for the same date (already there).
      await pool.query("UPDATE leadflow_jobs SET jobDate = ? WHERE id = ?", [second.jobDate, second.id]);
      // The customer confirms the short gap is fine: proposed with shortGapConfirmed, done automatically.
      const quote2 = "Yes that's fine, keep the other one too";
      const confirmed = await text(c, quote2, reschedule(second.jobDate, newDate, "10:00", quote2, { shortGapConfirmed: true }));
      const g = fakes(ALL);
      expect(await runBookingAutopilot(db, confirmed, g.deps), c.kind).toBe("resolved");
      expect((await visitsOf(c.b)).find((row: any) => row.id === second.id)!.jobDate, c.kind).toBe(newDate);
      expect(g.texts.map(t => t.to), c.kind).toEqual([c.phone]);
      expect((await taskOf(confirmed)).status, c.kind).toBe("done"); // a short gap is a note, not a warning
    }
  });

  it("DUPLICATES and CONFLICTS: a move onto another appointment's day is refused with nothing changed; a team marked unavailable is noted for staff, the move made and handled", async () => {
    for (const c of await both(8)) {
      const before = await visitsOf(c.b), [first, second, third] = active(before);
      const quote = "move that one to the following week's day, same time";
      const clash = await text(c, quote, reschedule(second.jobDate, third.jobDate, "10:00", quote, { shortGapConfirmed: true }));
      const f = fakes(ALL);
      expect(await runBookingAutopilot(db, clash, f.deps), c.kind).toBe("open");
      expect((await view(clash)).record.autopilot!.remaining.join(" "), c.kind).toMatch(/could not be made/);
      expect((await visitsOf(c.b)).map(fingerprint), c.kind).toEqual(before.map(fingerprint));
      expect(f.texts).toEqual([]);
      // The team said it isn't available on the new day (end-of-day check-in, found through the team mapping): flagged, move made.
      const newDate = addDays(first.jobDate, 1);
      await pool.query("INSERT INTO team_availability_checkins (cleanerProfileId, submittedForDate, availabilityDate, isAvailable, submittedAt) VALUES (?, ?, ?, 0, ?)", [c.team.cleanerId, today(), newDate, Date.now()]);
      const quote2 = "please move it one day later, same time";
      const moved = await text(c, quote2, reschedule(first.jobDate, newDate, "10:00", quote2, { shortGapConfirmed: true }));
      const g = fakes(ALL);
      expect(await runBookingAutopilot(db, moved, g.deps), c.kind).toBe("resolved");
      expect((await view(moved)).record.autopilot!.done.join(" "), c.kind).toMatch(/Possible schedule conflict: Team R\d+ \(fictional\) said they aren't available on .+ \(end-of-day check-in\)\./);
      expect((await visitsOf(c.b)).find((row: any) => row.id === first.id)!.jobDate, c.kind).toBe(newDate);
      expect(g.texts.map(t => t.to), c.kind).toEqual([c.phone]);
      await pool.query("DELETE FROM team_availability_checkins");
    }
  });

  it("TEAM TEXTS: new instructions reach the appointment's own team (through the team mapping) for both kinds; reschedules text only the customer", async () => {
    // Team texts go out only for a cleaning today (owner, 2026-12-02). The original booking's first cleaning is today and its
    // team is texted; migration only brings over later cleanings, so the migrated booking's team is not texted and the card says why.
    for (const c of await both(0)) {
      const [first] = active(await visitsOf(c.b));
      const isToday = first.jobDate === today();
      if (c.kind === "native") expect(isToday, c.kind).toBe(true);
      else expect(isToday, c.kind).toBe(false);
      const quote = "please use the side door";
      const id = await text(c, `Next time ${quote}.`, { type: "update_instructions", visitDate: first.jobDate, newDate: null, newTime: null, evidenceQuote: quote, scope: "visit",
        instructions: "Please use the side door.", teamTranslations: { es: "Por favor usen la puerta lateral.", pt: "Por favor usem a porta lateral." } });
      const f = fakes(ALL);
      expect(await runBookingAutopilot(db, id, f.deps), c.kind).toBe("resolved");
      if (isToday) {
        expect(f.texts.map(t => t.to), c.kind).toEqual([c.team.phone, c.phone]);
        expect(f.texts[0].content, c.kind).toMatch(/^Maids in Black: nuevas instrucciones de .+: Por favor usen la puerta lateral\./);
      } else {
        expect(f.texts.map(t => t.to), c.kind).toEqual([c.phone]);
        expect((await view(id)).record.autopilot!.done, c.kind).toContain(TEAM_TEXT_NOT_TODAY_NOTE);
      }
    }
    expect(network.calls).toEqual([]);                                             // nothing ever reached the real text service
  });
});
