// Autonomous booking actions (owner-approved 2026-11-29) against a REAL local throwaway TiDB, with the real booking-change
// steps and FAKE settings and text service (nothing is sent anywhere). Invented data only.
// Runs only when BOOKING_ACTIONS_TEST_DB points at 127.0.0.1; skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { bookingAssignments, bookings, bookingSeries, cleanerProfiles, leadflowJobs, schedulingTeams, teamDayUnavailability } from "../../drizzle/schema";
import { createPublicBookingPriceSnapshot } from "../../shared/publicBookingPricing";
import { getEasternBusinessDate, LEADFLOW_JOB_ORIGIN_RECURRENCE } from "../leadflowJobsService";
import { nativeBookingFrequency, NATIVE_BOOKING_OPERATIONAL_ORIGIN } from "../bookingLifecycleService";
import { businessLocalDateTimeToUtcMs } from "../utils/businessTime";
import { createClaudeCustomerTaskPersistence, createClaudeCustomerTasksStore } from "./claudeCustomerTasksStore";
import * as actions from "./claudeBookingActions";
import { runBookingAutopilot, type AutopilotDeps } from "./bookingAutopilot";
import { formatBookingDate, TEAM_TEXT_NOT_TODAY_NOTE, type BookingActionRecord } from "../../shared/claudeBookingActions";
import { answerFlag, flagsNotSettled, forgetFlagCheck, NO_FEE_QUESTION, ourDoing, recheckChangeFlags, settleUntold } from "./changeFlags";
import { createMayaTools } from "../maya/tools";
import { CHANGE_FLAG_ANSWERS } from "../../shared/claudeCustomerTasks";

// What a teammate's booking change sends from a card: nothing leaves this machine.
const sender = vi.hoisted(() => { process.env.OPENPHONE_CS_PHONE_NUMBER_ID = "PN_CS_INVENTED"; return { sms: [] as Array<{ to: string; content: string }>, email: [] as Array<{ threadId: string; to: string; bodyHtml: string }>, fail: "" }; });
vi.mock("../openphone", async (original) => ({ ...(await original<Record<string, unknown>>()), sendSms: async (sms: { to: string; content: string }) => { sender.sms.push(sms); return { success: true, messageId: `MSG-card-${sender.sms.length}` }; } }));
vi.mock("../gmailService", () => ({ sendGmailReply: async (email: { threadId: string; to: string; bodyHtml: string }) => { if (sender.fail) throw new Error(sender.fail); sender.email.push(email); return { messageId: "GM-1", threadId: email.threadId }; } }));
import { changesNeedStaff, leftoversReady } from "./changeParts";
import { cardsNeverPickedUp, cardsToFollowThrough, keepChangedCard, teammateForCard } from "../maya/followThrough";
import { cardsToLookAt, eventsOnCard, forgetLooks } from "../maya/cardFollowUp";
import { finishInterruptedChanges, forgetInterruptedChanges } from "./interruptedChanges";

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: actions.BookingActionDb;
let seq = 0, teamEs = 0, teamNoPhone = 0, phoneSeq = 800;
const newPhone = () => `+1302555${String(++phoneSeq).padStart(4, "0")}`;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = () => getEasternBusinessDate();
const iso = (date: string, time: string) => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
const ALL_ON: Record<string, string> = { autoBookingActions: "true", autoBookingReschedule: "true", autoBookingCancel: "true", autoBookingSkip: "true", autoBookingInstructions: "true" };

/** Fake settings and text service: every text is recorded; answers as told. */
function fakes(settings: Record<string, string> = ALL_ON, answer: (to: string) => { success: boolean; messageId?: string; error?: string } = () => ({ success: true, messageId: `MSG-${++seq}` })) {
  const texts: Array<{ to: string; content: string; fromNumberId?: string }> = [];
  const deps: AutopilotDeps = {
    readSetting: async key => settings[key] ?? "false",
    sendSms: async input => { texts.push(input); return answer(input.to); },
    cleanerJobLink: async (profileId, jobId) => `https://portal.example.invalid/c?t=${profileId}&job=leadflow%3A${jobId}`,
  };
  return { texts, deps };
}
async function customer(options: { recurrence?: "weekly" | "one-time"; nextInDays?: number; time?: string; teamId?: number; teamName?: string; firstUpcoming?: boolean } = {}) {
  const n = ++seq, phone = newPhone(), recurrence = options.recurrence ?? "weekly", nextInDays = options.nextInDays ?? 6, time = options.time ?? "10:00", now = new Date();
  const teamId = options.teamId ?? teamEs, teamName = options.teamName ?? "Equipo Uno (Fictional)";
  const first = recurrence === "one-time" || options.firstUpcoming ? addDays(today(), nextInDays) : addDays(today(), nextInDays - 14);
  const snapshot = createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: "standard", bedrooms: 2, bathrooms: 1, homeType: "House",
    condition: 5, maidCount: 1, hourCount: 1, extras: [], recurrence } as any);
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-AU${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "a".repeat(64), source: "public", status: "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "not_started",
    customerName: "Nora Fictional", customerPhone: phone, customerEmail: "nora@example.invalid", serviceId: "standard", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: "9 Test St", companyNotes: "Gate code on file", requestedLocalDate: first,
    requestedLocalTime: time, requestedTimeZone: "America/New_York", requestedStartAt: businessLocalDateTimeToUtcMs(first, time, "America/New_York"),
    recurrence, pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: recurrence === "one-time" ? null : 18000, priceSnapshot: snapshot, createdAt: now, updatedAt: now });
  const b = Number((inserted as any).insertId);
  if (recurrence !== "one-time") await db.insert(bookingSeries).values({ bookingId: b, status: "intent_pending", frequency: recurrence, anchorLocalDate: first, anchorLocalTime: time,
    timeZone: "America/New_York", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, createdAt: now, updatedAt: now });
  await db.insert(bookingAssignments).values({ bookingId: b, teamId, teamName, status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
  const visit = async (date: string, extra: Record<string, unknown> = {}) => Number(((await db.insert(leadflowJobs).values({
    origin: date === first ? NATIVE_BOOKING_OPERATIONAL_ORIGIN : LEADFLOW_JOB_ORIGIN_RECURRENCE, bookingId: b, jobDate: date, serviceDateTime: iso(date, time),
    customerName: "Nora Fictional", customerPhone: phone, customerEmail: "nora@example.invalid", jobAddress: "9 Test St", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: "[]", frequency: nativeBookingFrequency(recurrence), bookingStatus: "assigned", teamName, teamId,
    customerNotes: "Gate code on file", jobTotalCents: 18000, ...extra } as any))[0] as any).insertId);
  if (options.firstUpcoming) { // the booking's own first appointment is the next one, with the schedule after it
    const next = await visit(first, { nextOccurrenceCreatedAt: now }); await visit(addDays(first, 7), { nextOccurrenceCreatedAt: now }); await visit(addDays(first, 14));
    return { phone, b, next, nextDate: first };
  }
  if (recurrence !== "one-time") { await visit(first, { bookingStatus: "completed", nextOccurrenceCreatedAt: now }); await visit(addDays(first, 7), { bookingStatus: "completed", nextOccurrenceCreatedAt: now }); }
  const next = await visit(addDays(today(), nextInDays));
  return { phone, b, next, nextDate: addDays(today(), nextInDays) };
}
/** A customer text with Claude's proposal, as the SMS pipeline stores it (conversation + task + proposal). */
async function request(c: { phone: string }, inbound: string, proposal: Record<string, unknown>, extraItems: string[] = [], laterMessage = false) {
  const n = ++seq, messageId = `AU-msg-${Date.now()}-${n}`, now = Date.now();
  const history = [{ role: "user", content: inbound, ts: now, opMsgId: messageId }, ...(laterMessage ? [{ role: "user", content: "Actually, wait", ts: now + 1000, opMsgId: `${messageId}-2` }] : [])];
  const [session] = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, ?, ?)", [c.phone, "Nora Fictional", JSON.stringify(history)]) as any;
  const sessionId = Number(session.insertId), persistence = createClaudeCustomerTaskPersistence();
  const items = [{ title: "Booking change", evidenceQuote: inbound }, ...extraItems.map(title => ({ title, evidenceQuote: inbound }))];
  return db.transaction(async tx => {
    const id = await persistence.createTask(tx, { sessionId, customerName: "Nora Fictional", customerPhone: c.phone, sourceMessageId: messageId, sourceText: inbound,
      receivedAt: now, receivingPhoneNumberId: "PN-line-2", receivingPhoneNumber: "+13025550100" },
      { replyText: "We'll take care of it and confirm once it's done.", task: { title: "Booking change", items, bookingAction: proposal } }, `au-task:${now}:${n}`);
    await actions.attachProposedBookingAction(tx, { id: id!, items: items.map((item, index) => ({ id: `item-${index + 1}`, evidenceQuote: item.evidenceQuote })) }, proposal, inbound);
    return { id: id!, sessionId };
  });
}
const base = (visitDate: string, quote: string) => ({ visitDate, newDate: null, newTime: null, evidenceQuote: quote });
const view = async (id: number) => (await actions.getBookingActionView(db, id))!;
const taskOf = async (id: number) => { const persistence = createClaudeCustomerTaskPersistence(); return db.transaction(async tx => persistence.parseTask(await persistence.taskRow(tx, id))); };
const historyOf = async (sessionId: number) => JSON.parse(((await pool.query("SELECT messageHistory FROM conversation_sessions WHERE id = ?", [sessionId])) as any)[0][0].messageHistory);
const jobOf = async (id: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, id)))[0];

run("Autonomous booking actions on a real local TiDB (fake settings and text service)", { timeout: 180_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! });
    db = drizzle(pool) as unknown as actions.BookingActionDb;
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "ops_chat_messages", "scheduling_teams", "cleaner_profiles", "conversation_sessions",
      "leadflow_booking_messages", "cleaner_portal_job_progress", "team_day_unavailability", "team_day_config", "team_availability_checkins", "payment_authorizations",
      "booking_payment_profiles", "booking_cash_app_payments"]) await pool.query(`DELETE FROM \`${table}\``);
    // Linked as in production: each scheduling team carries its Launch27 team ID; the team's cleaner profile is keyed by that ID.
    teamEs = Number(((await db.insert(schedulingTeams).values({ name: "Equipo Uno (Fictional)", launch27TeamId: 880801 } as any))[0] as any).insertId);
    teamNoPhone = Number(((await db.insert(schedulingTeams).values({ name: "Team Three (Fictional)", launch27TeamId: 880803 } as any))[0] as any).insertId);
    await db.insert(cleanerProfiles).values([{ name: "Equipo Uno (Fictional)", phone: "+13025550901", language: "es", isActive: 1, launch27TeamId: 880801 },
      { name: "Team Three (Fictional)", phone: null, language: "en", isActive: 1, launch27TeamId: 880803 }] as any);
  });
  afterAll(async () => { // The next test file shares this database: the cards left here must not fill its pickup list (the 50 oldest recent cards).
    await pool.query("UPDATE ops_chat_messages SET createdAt = createdAt - INTERVAL 40 DAY");
    await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; });

  it("all switches off by default (and the master switch rules): nothing happens, the card waits for staff", async () => {
    const c = await customer(), quote = "Can we skip that cleaning?";
    const { id } = await request(c, quote, { type: "skip_visit", ...base(c.nextDate, quote) });
    for (const settings of [{}, { ...ALL_ON, autoBookingActions: "false" }, { ...ALL_ON, autoBookingSkip: "false" }]) {
      const f = fakes(settings);
      expect(await runBookingAutopilot(db, id, f.deps)).toBe("off"); expect(f.texts).toHaveLength(0);
    }
    expect((await view(id)).record).toMatchObject({ status: "proposed", revision: 1 }); expect((await view(id)).record.autopilot).toBeUndefined();
  });

  it("SKIP with another booking's cleaning on the next date: done, verified, customer told, card closed, with a note for staff (never in the customer's text)", async () => {
    const c = await customer(), other = await customer({ nextInDays: 13 }), quote = "Can we skip that cleaning?";
    const mine = await jobOf(c.next);
    await db.update(leadflowJobs).set({ customerPhone: mine.customerPhone }).where(eq(leadflowJobs.id, other.next));
    const { id } = await request(c, quote, { type: "skip_visit", ...base(c.nextDate, quote) });
    expect((await view(id)).assessment).toMatchObject({ executable: true, manualReasons: [] });
    const f = fakes();
    expect(await runBookingAutopilot(db, id, f.deps)).toBe("resolved");
    expect((await jobOf(c.next)).bookingStatus).toBe("cancelled");
    expect((await jobOf(other.next)).bookingStatus).toBe("assigned");
    expect((await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, c.b))).length).toBe(3);
    const done = (await view(id)).record.autopilot!.done.join(" ");
    expect(done).toContain("Verified: The visit is skipped and no next visit was added;");
    expect(done).toMatch(/Note: This customer already has a cleaning on .+ They may have two schedules\./);
    expect(f.texts).toHaveLength(1);
    // The customer's real next cleaning is named, even on the other booking (owner, 2026-12-30).
    expect(f.texts[0].content).toMatch(/has been skipped\. Your next cleaning is .+ at 10:00 AM\. – Maids in Black$/);
    expect(f.texts[0].content).toContain(`Your next cleaning is ${formatBookingDate(other.nextDate)} at 10:00 AM.`);
    expect((await taskOf(id))!.status).toBe("done");
  });

  it("RESCHEDULE: clear date and time → rescheduled, verified, customer confirmed from the line they texted; nothing left and no warning, so Instinct marks the task done", async () => {
    const c = await customer({ recurrence: "one-time", nextInDays: 6 }), newDate = addDays(c.nextDate, 3), quote = "move my cleaning three days later at 2pm";
    const { id, sessionId } = await request(c, `Hi, can we ${quote}?`, { type: "reschedule_visit", visitDate: c.nextDate, newDate, newTime: "14:00", evidenceQuote: quote });
    const f = fakes();
    expect(await runBookingAutopilot(db, id, f.deps)).toBe("resolved");
    expect((await jobOf(c.next)).jobDate).toBe(newDate);
    expect(f.texts).toEqual([{ to: c.phone, content: expect.stringMatching(/^Hi Nora, you're all set! Your cleaning has been moved to .+ at 2:00 PM\. – Maids in Black$/), fromNumberId: "PN-line-2" }]);
    const record = (await view(id)).record;
    expect(record).toMatchObject({ status: "closed", confirmation: { status: "sent", by: { name: "LeadFlow AI" } }, execution: { by: { id: "leadflow-ai", name: "LeadFlow AI" } },
      autopilot: { outcome: "resolved", remaining: [], completedAt: expect.any(Number) } });
    expect(record.autopilot!.done.join(" ")).toMatch(/Rescheduled .+ → .+ at 2:00 PM\. Verified: .+ Confirmation sent to the customer: “Hi Nora/);
    expect(record.history.map(h => h.action)).toEqual(expect.arrayContaining(["executed", "verified", "confirmation_sent", "auto_resolved"]));
    // Fully done, no warning (owner, 2026-12-23): marked done by Instinct, the same as Mark done.
    expect(await taskOf(id)).toMatchObject({ status: "done", owner: { id: "leadflow-ai", name: "LeadFlow AI" }, completedBy: { id: "leadflow-ai", name: "LeadFlow AI" }, completedAt: expect.any(Number) });
    expect((await taskOf(id)).activity.map(a => a.action)).toEqual(expect.arrayContaining(["claimed", "completed"]));
    expect(record.history.at(-1)).toMatchObject({ action: "auto_resolved", note: "Completed by AI — awaiting staff review" });
    expect((await historyOf(sessionId)).at(-1)).toMatchObject({ role: "assistant", senderName: "Instinct", content: f.texts[0].content, fromNumberId: "PN-line-2" });
    expect(await runBookingAutopilot(db, id, f.deps)).toBe("off"); expect(f.texts).toHaveLength(1); // once only
  });

  // Owner, 2026-12-30: no late-fee question ("stop this late fee ... that is keeping cards open i never asked for it").
  it("RESCHEDULE within 24 hours: rescheduled, confirmed and closed like any other move; no late-fee question; nothing charged", async () => {
    const c = await customer({ recurrence: "one-time", nextInDays: 1, time: "08:00" }), newDate = addDays(c.nextDate, 2), quote = "move it two days later at 9am";
    const { id } = await request(c, quote, { type: "reschedule_visit", visitDate: c.nextDate, newDate, newTime: "09:00", evidenceQuote: quote });
    const f = fakes();
    expect(await runBookingAutopilot(db, id, f.deps)).toBe("resolved");
    const run = (await view(id)).record.autopilot!;
    expect([...run.done, ...run.remaining].join(" ")).not.toMatch(/fee/i);
    expect((await taskOf(id)).status).toBe("done");
    expect((await taskOf(id)).items.some(item => item.id.startsWith("flag-fee-"))).toBe(false);
    expect((await jobOf(c.next)).jobDate).toBe(newDate); expect(f.texts).toHaveLength(1);
    expect(((await pool.query("SELECT COUNT(*) AS n FROM payment_authorizations")) as any)[0][0].n).toBe(0);
  });

  /** The customer asked to always have this team. */
  const prefer = (bookingId: number, teamId = teamEs) => pool.query("INSERT INTO booking_team_preferences (bookingId, kind, teamId, teamName, source, setBy, quote, createdAtMs) VALUES (?, 'prefer', ?, 'Equipo Uno (Fictional)', 'office', 'Pat Fictional', NULL, ?)", [bookingId, teamId, Date.now()]);
  // Owner, 2026-12-30: "i don't want to keep cards open causeof a team overlap", "unless it's a prferred team".
  it("TEAM CONFLICT: a team that is off or booked never keeps the card open: a note, the card closes, nobody is woken", async () => {
    for (const preferred of [null, teamEs + 1000]) {
      await pool.query("DELETE FROM team_day_unavailability");
      const c = await customer({ recurrence: "one-time", nextInDays: preferred ? 34 : 30 }), newDate = addDays(c.nextDate, 2), quote = "move it two days later, same time";
      if (preferred) await prefer(c.b, preferred); // another team is the one they asked for
      await db.insert(teamDayUnavailability).values({ teamId: teamEs, date: newDate } as any);
      const { id } = await request(c, quote, { type: "reschedule_visit", visitDate: c.nextDate, newDate, newTime: "10:00", evidenceQuote: quote });
      const f = fakes();
      expect(await runBookingAutopilot(db, id, f.deps)).toBe("resolved");
      expect((await view(id)).record.autopilot!.done).toContainEqual(expect.stringMatching(/^Note: Equipo Uno \(Fictional\) is marked unavailable on .+ \(Team availability\)\.$/));
      expect(await taskOf(id)).toMatchObject({ status: "done" });
      expect((await jobOf(c.next)).jobDate).toBe(newDate); expect(f.texts).toHaveLength(1);
      expect(await woken(id)).toEqual([]);
    }
    await pool.query("DELETE FROM team_day_unavailability");
  });

  it("RESCHEDULE with a known conflict for the customer's preferred team: rescheduled and confirmed; the card stays for a person", async () => {
    const c = await customer({ recurrence: "one-time", nextInDays: 5 }), newDate = addDays(c.nextDate, 2), quote = "move it two days later, same time";
    await db.insert(teamDayUnavailability).values({ teamId: teamEs, date: newDate } as any); await prefer(c.b);
    const { id } = await request(c, quote, { type: "reschedule_visit", visitDate: c.nextDate, newDate, newTime: "10:00", evidenceQuote: quote });
    const f = fakes();
    expect(await runBookingAutopilot(db, id, f.deps)).toBe("resolved");
    expect((await view(id)).record.autopilot!.remaining).toEqual([]);
    expect((await view(id)).record.autopilot!.done).toContainEqual(expect.stringMatching(/^Possible schedule conflict: Equipo Uno \(Fictional\) is marked unavailable on .+ \(Team availability\)\.$/));
    expect((await jobOf(c.next)).jobDate).toBe(newDate); expect(f.texts).toHaveLength(1);
    expect(await taskOf(id)).toMatchObject({ status: "unclaimed", owner: null }); // stays in the staff queue
  });

  // Owner, 2026-12-01: no new time keeps the current time, and a later text from the customer doesn't stop the change.
  it("done anyway: no new time (current time kept), a newer customer message", async () => {
    const quote = "can we move it to next week";
    const c1 = await customer({ recurrence: "one-time", nextInDays: 5 });
    const a = await request(c1, quote, { type: "reschedule_visit", visitDate: c1.nextDate, newDate: addDays(c1.nextDate, 7), newTime: null, evidenceQuote: quote });
    const c2 = await customer({ nextInDays: 5 }), quote2 = "Can we skip that cleaning?";
    const b = await request(c2, quote2, { type: "skip_visit", ...base(c2.nextDate, quote2) }, [], true);
    const f = fakes();
    for (const task of [a, b]) {
      expect(await runBookingAutopilot(db, task.id, f.deps)).toBe("resolved");
      expect((await view(task.id)).record.autopilot!.remaining).toEqual([]);
    }
    expect((await view(a.id)).record.autopilot!.done.join(" ")).toContain("Note: The customer didn't state a time. Keeping");
    const moved = await jobOf(c1.next);
    expect(moved.jobDate).toBe(addDays(c1.nextDate, 7));
    expect((await jobOf(c2.next)).bookingStatus).toBe("cancelled");
    expect(f.texts.map(t => t.to)).toEqual([c1.phone, c2.phone]); // each customer confirmed once
  });

  it("INSTRUCTIONS: saved, verified, team texted in Spanish, customer confirmed, closed; if the team can't be texted, everything else is done and the task stays open", async () => {
    const quote = "please use the side door";
    const c1 = await customer({ nextInDays: 0 }); // team texts go out only for a cleaning today (owner, 2026-12-02)
    const a = await request(c1, `From now on ${quote}.`, { type: "update_instructions", ...base(c1.nextDate, quote), scope: "visit", instructions: "Please use the side door.",
      teamTranslations: { es: "Por favor usen la puerta lateral.", pt: "Por favor usem a porta lateral." } });
    const f = fakes();
    expect(await runBookingAutopilot(db, a.id, f.deps)).toBe("resolved");
    expect(f.texts.map(t => t.to)).toEqual(["+13025550901", c1.phone]); // team first, then the customer
    expect(f.texts[0].content).toMatch(/^Maids in Black: nuevas instrucciones de Nora para el .+: Por favor usen la puerta lateral\.\nDetalles: https:\/\/portal\.example\.invalid/);
    expect((await view(a.id)).record.autopilot!.done.join(" ")).toContain("Texted Equipo Uno (Fictional) (phone ending 0901) with the cleaner portal link.");
    const c2 = await customer({ nextInDays: 0, teamId: teamNoPhone, teamName: "Team Three (Fictional)" });
    const b = await request(c2, `From now on ${quote}.`, { type: "update_instructions", ...base(c2.nextDate, quote), scope: "visit", instructions: "Please use the side door." });
    const g = fakes();
    expect(await runBookingAutopilot(db, b.id, g.deps)).toBe("open");
    expect(g.texts.map(t => t.to)).toEqual([c2.phone]);
    expect((await view(b.id)).record.autopilot!.remaining.join(" ")).toMatch(/Team Three \(Fictional\) was not texted: Team Three \(Fictional\) has no phone number on file/);
    expect((await jobOf(c2.next)).customerNotes).toContain("Please use the side door.");
    expect((await taskOf(a.id)).status).toBe("done"); // all done: closed by Instinct
    expect((await taskOf(b.id)).status).toBe("unclaimed"); // something left for staff: stays open
    // A cleaning on a later day: saved and confirmed to the customer, the team is not texted, and the card says why.
    const c3 = await customer();
    const d = await request(c3, `From now on ${quote}.`, { type: "update_instructions", ...base(c3.nextDate, quote), scope: "visit", instructions: "Please use the side door." });
    const h = fakes();
    expect(await runBookingAutopilot(db, d.id, h.deps)).toBe("resolved");
    expect(h.texts.map(t => t.to)).toEqual([c3.phone]);
    expect((await view(d.id)).record.autopilot!.done).toContain(TEAM_TEXT_NOT_TODAY_NOTE);
    expect((await jobOf(c3.next)).customerNotes).toContain("Please use the side door.");
  });

  it("INSTRUCTIONS with textCustomer false (Maya, not asked to text): saved, verified, team texted; the customer is NOT texted", async () => {
    const quote = "please use the side door";
    const c = await customer({ nextInDays: 0 });
    const a = await request(c, `From now on ${quote}.`, { type: "update_instructions", ...base(c.nextDate, quote), scope: "visit", instructions: "Please use the side door." });
    const f = fakes();
    expect(await runBookingAutopilot(db, a.id, { ...f.deps, textCustomer: false })).toBe("resolved");
    expect(f.texts.map(t => t.to)).toEqual(["+13025550901"]); // the team only
    expect((await jobOf(c.next)).customerNotes).toContain("Please use the side door.");
    const record = (await view(a.id)).record;
    expect(record.autopilot!.done.join(" ")).toContain("The customer was not texted (not asked to).");
    expect(record.confirmation?.status).toBe("ready"); // staff can still send it from the card
  });
  it("Maya told to text the customer: the confirmation goes out and shows in the conversation from Maya", async () => {
    const quote = "please use the side door";
    const c = await customer({ nextInDays: 0 });
    const a = await request(c, `From now on ${quote}.`, { type: "update_instructions", ...base(c.nextDate, quote), scope: "visit", instructions: "Please use the side door." });
    const f = fakes();
    expect(await runBookingAutopilot(db, a.id, { ...f.deps, textCustomer: true, senderName: "Maya" })).toBe("resolved");
    expect(f.texts.map(t => t.to)).toEqual(["+13025550901", c.phone]);
    expect((await historyOf(a.sessionId)).at(-1)).toMatchObject({ role: "assistant", senderName: "Maya", content: f.texts[1].content });
  });
  it("Maya ran it (closer given): the finished task is marked done in Maya's name", async () => {
    const quote = "please use the side door";
    const c = await customer({ nextInDays: 0 });
    const a = await request(c, `From now on ${quote}.`, { type: "update_instructions", ...base(c.nextDate, quote), scope: "visit", instructions: "Please use the side door." });
    const f = fakes();
    expect(await runBookingAutopilot(db, a.id, { ...f.deps, textCustomer: true, senderName: "Maya", closer: { id: "maya-ai", name: "Maya" } })).toBe("resolved");
    expect(await taskOf(a.id)).toMatchObject({ status: "done", completedBy: { id: "maya-ai", name: "Maya" } });
  });
  it("finished, but a staff member claimed the task meanwhile: their task is never taken or closed", async () => {
    const quote = "please use the side door";
    const c = await customer({ nextInDays: 0 });
    const a = await request(c, `From now on ${quote}.`, { type: "update_instructions", ...base(c.nextDate, quote), scope: "visit", instructions: "Please use the side door." });
    const staff = { id: "staff-7", name: "Dana Example" };
    const { createClaudeCustomerTasksStore } = await import("./claudeCustomerTasksStore");
    await createClaudeCustomerTasksStore(db as any).claimTask(a.id, staff);
    const f = fakes();
    expect(await runBookingAutopilot(db, a.id, f.deps)).toBe("resolved");
    expect(await taskOf(a.id)).toMatchObject({ status: "claimed", owner: staff, completedBy: null });
  });
  it("INSTRUCTIONS while the team is on the way or already working (owner, 2026-12-05: never a requirement): saved, team texted, customer confirmed", async () => {
    for (const [jobStatus, started] of [["on_the_way", false], ["in_progress", true]] as const) {
      const quote = "Code is 0404. The team can park in the rear and go through the back door.";
      const c = await customer({ nextInDays: 0 });
      await pool.query("INSERT INTO cleaner_portal_job_progress (leadflowJobId, cleanerProfileId, teamId, jobStatus, startedAt, createdAt, updatedAt) VALUES (?, 1, 1, ?, ?, NOW(), NOW())",
        [c.next, jobStatus, started ? new Date() : null]);
      const a = await request(c, quote, { type: "update_instructions", ...base(c.nextDate, quote), scope: "visit", instructions: "Door code 0404. Park in the rear and use the back door." });
      const f = fakes();
      expect(await runBookingAutopilot(db, a.id, f.deps)).toBe("resolved");
      expect((await jobOf(c.next)).customerNotes).toContain("Door code 0404. Park in the rear and use the back door.");
      expect(f.texts.map(t => t.to)).toEqual(["+13025550901", c.phone]); // the team first, then the customer
      expect((await view(a.id)).record.autopilot!.remaining).toEqual([]);
    }
  });

  // LeadFlow first (owner, 2026-12-01, migration finished): Launch27 still holds a copy, but a customer with a LeadFlow booking is
  // handled in LeadFlow, for every kind of change; and cancelling one appointment of a recurring booking is a skip.
  it("LeadFlow first: 'cancel my cleaning this week' from a customer also in Launch27 skips that appointment in LeadFlow; the Launch27 copy is untouched", async () => {
    const c = await customer({ nextInDays: 5 }), quote = "Can I please cancel my cleaning appointment for this week as well? I am still out of town.";
    await db.insert(leadflowJobs).values({ origin: "launch27_import", launch27BookingId: 88002, bookingId: null, jobDate: c.nextDate, serviceDateTime: iso(c.nextDate, "12:00"),
      customerName: "Nora Fictional", customerPhone: c.phone, bookingStatus: "assigned" } as any);
    const [l27Before] = await db.select().from(leadflowJobs).where(eq(leadflowJobs.launch27BookingId, 88002));
    const { id } = await request(c, quote, { type: "cancel_visit", ...base(c.nextDate, quote) });
    const proposed = (await view(id)).record;
    expect(proposed.request.type).toBe("skip_visit");
    expect(proposed.history[0].note).toBe("Proposed by Claude (cancel one appointment of a recurring booking = skip it)");
    expect((await actions.taskBookingSource(db, id)).source).toBe("native");
    const f = fakes();
    expect(await runBookingAutopilot(db, id, f.deps)).toBe("resolved");
    expect((await jobOf(c.next)).bookingStatus).toBe("cancelled"); // that appointment only
    expect((await db.select().from(bookings).where(eq(bookings.id, c.b)))[0].status).not.toBe("cancelled"); // the schedule continues
    expect(f.texts).toHaveLength(1); // the customer's confirmation
    const [l27After] = await db.select().from(leadflowJobs).where(eq(leadflowJobs.launch27BookingId, 88002));
    expect(l27After).toEqual(l27Before);
  });
  it("LeadFlow first applies to every change: a reschedule and instructions for a customer also in Launch27 are handled in LeadFlow", async () => {
    const c = await customer({ recurrence: "one-time", nextInDays: 6 }), quote = "move it two days later, same time";
    await db.insert(leadflowJobs).values({ origin: "launch27_import", launch27BookingId: 88003, bookingId: null, jobDate: addDays(c.nextDate, 1), serviceDateTime: iso(addDays(c.nextDate, 1), "12:00"),
      customerName: "Nora Fictional", customerPhone: c.phone, bookingStatus: "assigned" } as any);
    const { id } = await request(c, quote, { type: "reschedule_visit", visitDate: c.nextDate, newDate: addDays(c.nextDate, 2), newTime: "10:00", evidenceQuote: quote });
    expect((await actions.taskBookingSource(db, id)).source).toBe("native");
    const f = fakes();
    expect(await runBookingAutopilot(db, id, f.deps)).not.toBe("not_run");
    expect((await jobOf(c.next)).jobDate).toBe(addDays(c.nextDate, 2));
    const c2 = await customer(), quote2 = "please use the side door";
    await db.insert(leadflowJobs).values({ origin: "launch27_import", launch27BookingId: 88004, bookingId: null, jobDate: c2.nextDate, serviceDateTime: iso(c2.nextDate, "12:00"),
      customerName: "Nora Fictional", customerPhone: c2.phone, bookingStatus: "assigned" } as any);
    const ins = await request(c2, quote2, { type: "update_instructions", ...base(c2.nextDate, quote2), scope: "visit", instructions: "Please use the side door." });
    expect((await actions.taskBookingSource(db, ins.id)).source).toBe("native");
    expect(await runBookingAutopilot(db, ins.id, f.deps)).not.toBe("not_run");
  });
  it("FIRST appointment of a recurring booking: cancelled the way staff's 'this appointment only' does; the rest of the schedule, dates, prices and teams unchanged", async () => {
    const c = await customer({ nextInDays: 5, firstUpcoming: true }), quote = "Please cancel my first cleaning, something came up";
    const pick = (row: any) => ({ id: row.id, jobDate: row.jobDate, serviceDateTime: row.serviceDateTime, jobTotalCents: row.jobTotalCents, teamId: row.teamId, teamName: row.teamName, bookingStatus: row.bookingStatus });
    const others = async () => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, c.b))).filter(row => row.id !== c.next).map(pick);
    const bookingFields = async () => { const [row] = await db.select().from(bookings).where(eq(bookings.id, c.b));
      return { date: row.requestedLocalDate, time: row.requestedLocalTime, status: row.status, first: row.firstCleaningTotalCents, future: row.futureVisitTotalCents, payment: row.paymentStatus, recurrence: row.recurrence }; };
    const series = async () => (await db.select().from(bookingSeries).where(eq(bookingSeries.bookingId, c.b))).map(row => ({ status: row.status, anchor: row.anchorLocalDate, time: row.anchorLocalTime, frequency: row.frequency }));
    const [othersBefore, bookingBefore, seriesBefore] = [await others(), await bookingFields(), await series()];
    const { id } = await request(c, quote, { type: "cancel_visit", ...base(c.nextDate, quote) });
    expect((await view(id)).record.request.type).toBe("skip_visit");
    const f = fakes();
    expect(await runBookingAutopilot(db, id, f.deps)).toBe("resolved");
    expect((await jobOf(c.next)).bookingStatus).toBe("cancelled"); // the first appointment only
    expect(await others()).toEqual(othersBefore); // every later appointment: same dates, times, prices, teams
    expect(await bookingFields()).toEqual(bookingBefore); // booking date, prices, status and payment untouched
    expect(await series()).toEqual(seriesBefore); // the recurring schedule untouched
    expect(f.texts).toHaveLength(1);
  });
  it("an appointment only in Launch27 (the customer also has LeadFlow appointments): manual; nothing changed or sent", async () => {
    const c = await customer({ nextInDays: 5 }), l27Date = addDays(c.nextDate, 2), quote = "Can we skip that cleaning?";
    await db.insert(leadflowJobs).values({ origin: "launch27_import", launch27BookingId: 88005, bookingId: null, jobDate: l27Date, serviceDateTime: iso(l27Date, "12:00"),
      customerName: "Nora Fictional", customerPhone: c.phone, bookingStatus: "assigned" } as any);
    const [l27Before] = await db.select().from(leadflowJobs).where(eq(leadflowJobs.launch27BookingId, 88005));
    const { id } = await request(c, quote, { type: "skip_visit", ...base(l27Date, quote) });
    expect(await actions.taskBookingSource(db, id)).toEqual({ source: "launch27", launch27BookingIds: [88005] });
    const f = fakes();
    expect(await runBookingAutopilot(db, id, f.deps)).toBe("not_run");
    // No separate booking-system check any more (owner, 2026-12-01): there is simply no LeadFlow appointment that day.
    expect((await view(id)).record.autopilot!.remaining.join(" ")).toContain("No native booking visit was found on");
    expect(f.texts).toHaveLength(0);
    expect((await jobOf(c.next)).bookingStatus).toBe("assigned");
    const [l27After] = await db.select().from(leadflowJobs).where(eq(leadflowJobs.launch27BookingId, 88005));
    expect(l27After).toEqual(l27Before);
  });
  it("a one-time booking's cancellation stays a cancellation", async () => {
    const c = await customer({ recurrence: "one-time", nextInDays: 5 }), quote = "Please cancel my cleaning";
    const { id } = await request(c, quote, { type: "cancel_visit", ...base(c.nextDate, quote) });
    expect((await view(id)).record.request.type).toBe("cancel_visit");
  });

  it("SKIP and CANCEL resolved; a team change is never automatic", async () => {
    const quote = "Can we skip that cleaning?";
    const c1 = await customer();
    const skip = await request(c1, quote, { type: "skip_visit", ...base(c1.nextDate, quote) });
    const c2 = await customer({ recurrence: "one-time", nextInDays: 5 }), quote2 = "Please cancel my cleaning";
    const cancel = await request(c2, quote2, { type: "cancel_visit", ...base(c2.nextDate, quote2) });
    const c3 = await customer(), quote3 = "Could Team Blue come instead?";
    const team = await request(c3, quote3, { type: "reassign_team", ...base(c3.nextDate, quote3), scope: "visit", teamName: "Team Blue" });
    const f = fakes();
    expect(await runBookingAutopilot(db, skip.id, f.deps)).toBe("resolved");
    expect((await jobOf(c1.next)).bookingStatus).toBe("cancelled");
    expect(await runBookingAutopilot(db, cancel.id, f.deps)).toBe("resolved");
    expect((await db.select().from(bookings).where(eq(bookings.id, c2.b)))[0].status).toBe("cancelled");
    expect(await runBookingAutopilot(db, team.id, f.deps)).toBe("off");
    expect(f.texts).toHaveLength(2);
    for (const id of [skip.id, cancel.id]) expect(await taskOf(id)).toMatchObject({ status: "done", completedBy: { id: "leadflow-ai" } });
    expect(await taskOf(team.id)).toMatchObject({ status: "unclaimed", completedBy: null }); // not run: stays with staff
  });

  it("closing a completed AI task never executes or sends anything again; a task kept open is still closed with the existing Claim and Mark done", async () => {
    const c = await customer(), quote = "Can we skip that cleaning?";
    const { id } = await request(c, quote, { type: "skip_visit", ...base(c.nextDate, quote) });
    const f = fakes();
    expect(await runBookingAutopilot(db, id, f.deps)).toBe("resolved");
    expect(await taskOf(id)).toMatchObject({ status: "done", completedBy: { id: "leadflow-ai" } });
    const before = JSON.stringify((await view(id)).record), job = JSON.stringify(await jobOf(c.next));
    expect(await runBookingAutopilot(db, id, f.deps)).toBe("off");
    expect(JSON.stringify((await view(id)).record)).toBe(before); // the booking change record is untouched
    expect(JSON.stringify(await jobOf(c.next))).toBe(job);
    expect(f.texts).toHaveLength(1); // only the AI's one confirmation, never again
    // A warning keeps it open (a conflict for their preferred team): staff close it the usual way, and nothing runs again.
    const c2 = await customer({ recurrence: "one-time", nextInDays: 9 }), newDate = addDays(c2.nextDate, 2), quote2 = "move it two days later, same time";
    await db.insert(teamDayUnavailability).values({ teamId: teamEs, date: newDate } as any); await prefer(c2.b);
    const open = await request(c2, quote2, { type: "reschedule_visit", visitDate: c2.nextDate, newDate, newTime: "10:00", evidenceQuote: quote2 });
    const g = fakes();
    expect(await runBookingAutopilot(db, open.id, g.deps)).toBe("resolved");
    expect((await taskOf(open.id)).status).toBe("unclaimed");
    const store = createClaudeCustomerTasksStore(db as any), ana = { id: "11", name: "Ana" };
    await store.claimTask(open.id, ana);
    expect(await store.completeTask(open.id, undefined, ana)).toMatchObject({ status: "done", owner: ana, completedBy: ana });
    expect(await runBookingAutopilot(db, open.id, g.deps)).toBe("off");
    expect(g.texts).toHaveLength(1);
  });

  // One request, one card (owner-approved 2026-12-29; before that the other requests became a separate task): the change is
  // made and confirmed, and the card stays open with what is left.
  it("several requests: the booking change is done and confirmed; the other requests stay open on the same card", async () => {
    const c = await customer(), quote = "Can we skip that cleaning?";
    const { id, sessionId } = await request(c, quote, { type: "skip_visit", ...base(c.nextDate, quote) }, ["Add fridge cleaning next time", "Send me last month's receipt"]);
    const f = fakes();
    expect(await runBookingAutopilot(db, id, f.deps)).toBe("resolved");
    expect((await view(id)).record.autopilot!).toMatchObject({ outcome: "resolved", remaining: [] });
    const card = await taskOf(id);
    expect(card.status).toBe("unclaimed");
    expect(card.items.map(item => Boolean(item.completedBy))).toEqual([true, false, false]);
    expect(((await pool.query("SELECT COUNT(*) AS n FROM ops_chat_messages WHERE quickAction = 'claude_customer_task' AND sessionId = ?", [sessionId])) as any)[0][0].n).toBe(1);
    expect(f.texts).toHaveLength(1);
    // Staff do the rest on that card, and it closes with it.
    const store = createClaudeCustomerTasksStore(db as any), ana = { id: "11", name: "Ana" };
    await store.claimTask(id, ana);
    expect(await store.completeTask(id, undefined, ana)).toMatchObject({ status: "done", completedBy: ana });
  });

  it("failures stop and stay open: confirmation refused (staff can send it), confirmation uncertain (never resent), staff already edited it (AI stays out)", async () => {
    const quote = "Can we skip that cleaning?";
    const c1 = await customer();
    const a = await request(c1, quote, { type: "skip_visit", ...base(c1.nextDate, quote) });
    const refused = fakes(ALL_ON, () => ({ success: false, error: "OpenPhone API returned 400: bad" }));
    expect(await runBookingAutopilot(db, a.id, refused.deps)).toBe("open");
    expect((await view(a.id)).record).toMatchObject({ status: "verified", confirmation: { status: "ready" }, autopilot: { remaining: ["The customer confirmation was not sent: send it from the card."] } });
    const c2 = await customer();
    const b = await request(c2, quote, { type: "skip_visit", ...base(c2.nextDate, quote) });
    const lost = fakes(ALL_ON, () => ({ success: false, error: "socket hang up" }));
    expect(await runBookingAutopilot(db, b.id, lost.deps)).toBe("open");
    expect((await view(b.id)).record).toMatchObject({ confirmation: { status: "sending" }, autopilot: { remaining: [expect.stringContaining("may have been sent")] } });
    expect((await historyOf(b.sessionId)).some((turn: any) => turn.senderName === "Instinct")).toBe(false); // not added unless accepted
    const c3 = await customer();
    const c = await request(c3, quote, { type: "skip_visit", ...base(c3.nextDate, quote) });
    await actions.editBookingAction(db, c.id, { revision: 1, request: (await view(c.id)).record.request }, { id: "11", name: "Ana" });
    expect(await runBookingAutopilot(db, c.id, fakes().deps)).toBe("off");
  });

  // ── Extras (owner-approved 2026-12-01): added or removed by Instinct, priced from the booking price list ──
  const extrasRequest = (c: { phone: string; nextDate: string }, quote: string, extras: unknown[], scope: "visit" | "future" = "visit", instructions: string | null = null) =>
    request(c, quote, { type: "update_instructions", ...base(c.nextDate, quote), scope, instructions, extras });
  const bookingRow = async (id: number) => (await db.select().from(bookings).where(eq(bookings.id, id)))[0];

  it("EXTRAS, one-time booking: added with the Booking CRM extras edit (extras list and price), team told, customer told the new price; then removed again", async () => {
    const c = await customer({ recurrence: "one-time", nextInDays: 0 }), quote = "can you add inside the fridge?"; // today: the team is texted
    const { id } = await extrasRequest(c, quote, [{ name: "fridge", action: "add" }], "visit", "Please also clean inside the fridge.");
    expect((await view(id)).assessment!.warnings.join(" ")).toContain("Extras: add Inside Fridge. Price for");
    const f = fakes();
    expect(await runBookingAutopilot(db, id, f.deps)).toBe("resolved");
    const after = await bookingRow(c.b);
    expect(after.extras.map(extra => [extra.id, extra.quantity])).toEqual([["inside-fridge", 1]]);
    expect(after.firstCleaningTotalCents).toBe(24500);                          // $200 + $45 (price list)
    expect((await jobOf(c.next)).customerNotes).toContain("Please also clean inside the fridge.");
    expect(f.texts.map(t => t.to)).toEqual(["+13025550901", c.phone]);           // team first, then the customer
    expect(f.texts[1].content).toMatch(/^Hi Nora, done! We've added Inside Fridge to your cleaning on .+\. The new price for that cleaning is \$245\.00\. – Maids in Black$/);
    const record = (await view(id)).record;
    expect(record.execution!.change!.extras).toMatchObject({ method: "booking", beforeCents: 20000, afterCents: 24500 });
    expect(record.autopilot!.done.join(" ")).toContain("price $200.00 → $245.00");
    // Removing it again: back to the original price, extra gone.
    const removal = await extrasRequest(c, "actually no fridge", [{ name: "inside fridge", action: "remove" }]);
    expect(await runBookingAutopilot(db, removal.id, fakes().deps)).toBe("resolved");
    expect((await bookingRow(c.b)).extras).toEqual([]); expect((await bookingRow(c.b)).firstCleaningTotalCents).toBe(20000);
  });

  it("EXTRAS, a later cleaning of a regular schedule: that cleaning only, with Edit price; later cleanings and the booking's own price untouched", async () => {
    const c = await customer({ nextInDays: 6 }), quote = "add inside the oven this time please";
    const before = await bookingRow(c.b);
    const { id } = await extrasRequest(c, quote, [{ name: "oven", action: "add" }]);
    expect(await runBookingAutopilot(db, id, fakes().deps)).toBe("resolved");
    expect((await jobOf(c.next)).jobTotalCents).toBe(22500);                    // $180 regular + $45
    expect((await jobOf(c.next)).customerNotes).toContain("Extras: add Inside Oven");
    const after = await bookingRow(c.b);
    expect(after.firstCleaningTotalCents).toBe(before.firstCleaningTotalCents); expect(after.futureVisitTotalCents).toBe(before.futureVisitTotalCents);
    expect(after.extras).toEqual(before.extras);
    expect((await view(id)).record.execution!.change!.extras).toMatchObject({ method: "appointment", beforeCents: 18000, afterCents: 22500 });
    expect((await view(id)).record.verification).toMatchObject({ outcome: "verified" });
  });

  it("EXTRAS, from now on: this and later cleanings get the extra and the new price", async () => {
    const c = await customer({ nextInDays: 6 }), quote = "from now on add inside cabinets";
    const { id } = await extrasRequest(c, quote, [{ name: "Inside Cabinets", action: "add" }], "future", "From now on please clean inside the cabinets.");
    expect(await runBookingAutopilot(db, id, fakes().deps)).toBe("resolved");
    expect((await jobOf(c.next)).jobTotalCents).toBe(23000);                    // $180 + $50
    expect((await view(id)).record.confirmation!.text).toContain("The new price for each of those cleanings is $230.00.");
  });

  it("EXTRAS left for staff: removing one they don't have; an extra that isn't on the price list (nothing changed or sent)", async () => {
    const c = await customer({ nextInDays: 6 });
    const remove = await extrasRequest(c, "no oven please", [{ name: "inside oven", action: "remove" }]);
    const unknown = await extrasRequest(c, "add carpet shampoo", [{ name: "carpet shampoo", action: "add" }]);
    const f = fakes();
    expect(await runBookingAutopilot(db, remove.id, f.deps)).toBe("not_run");
    expect((await view(remove.id)).record.autopilot!.remaining.join(" ")).toContain("They don't have Inside Oven on that cleaning.");
    expect(await runBookingAutopilot(db, unknown.id, f.deps)).toBe("not_run");
    expect((await view(unknown.id)).record.autopilot!.remaining.join(" ")).toContain("carpet shampoo isn't on the price list, so staff set the price.");
    expect(f.texts).toHaveLength(0); expect((await jobOf(c.next)).jobTotalCents).toBe(18000);
  });

  // Owner, 2026-12-02: "add inside the fridge" got a reply but no change. A booking change is now repaired, never silently dropped.
  it("NEAR-MISS booking changes are repaired: no date/time fields, other names, extras as plain words, no visit date (= the next cleaning)", async () => {
    const c1 = await customer({ nextInDays: 6 }), quote = "Can you add inside the fridge please";
    const a = await request(c1, quote, { type: "update_instructions", visitDate: c1.nextDate, evidenceQuote: quote, extras: [{ name: "inside fridge", action: "add" }] }); // no newDate/newTime
    expect(await runBookingAutopilot(db, a.id, fakes().deps)).toBe("resolved");
    expect((await jobOf(c1.next)).jobTotalCents).toBe(22500);
    const c2 = await customer({ nextInDays: 6 });
    const b = await request(c2, quote, { type: "add_extra", extras: ["fridge"], price: 45 });                                   // other name, no date, unknown field
    expect((await view(b.id)).record.request).toMatchObject({ type: "update_instructions", visitDate: c2.nextDate,
      extras: [{ id: "inside-fridge", action: "add", quantity: 1, unitPriceCents: 4500 }] });
    expect(await runBookingAutopilot(db, b.id, fakes().deps)).toBe("resolved");
    expect((await jobOf(c2.next)).jobTotalCents).toBe(22500);
  });
  it("a booking change that truly can't be used is never dropped silently: the task says why", async () => {
    const c = await customer({ nextInDays: 6 }), quote = "Please refund my last cleaning";
    const { id } = await request(c, quote, { type: "refund", amount: 100 });
    expect(await actions.getBookingActionView(db, id)).toBeNull();
    const items = (await taskOf(id)).items;
    expect(items.find(item => item.id === "booking-change-unused")!.title).toMatch(/^Instinct's booking change couldn't be used \(.+\)\. Make the change by hand\.$/);
  });

  // Owner, 2026-12-16: "can't make it" with no new date → that cleaning comes off the schedule (any upcoming cleaning), the
  // customer is told, and the card stays open to rebook. Within 24 hours the possible fee is noted; it still goes ahead.
  const REBOOK = "Ask the customer for a new date and rebook";
  it("CAN'T MAKE IT, one-time cleaning tomorrow: cancelled and confirmed; the card stays open to rebook; no late-fee question; nothing charged", async () => {
    const c = await customer({ recurrence: "one-time", nextInDays: 1, time: "00:30" });
    const quote = "I'm sorry I will have to reschedule for another day. The apartment is not fully empty.";
    const { id } = await request(c, quote, { type: "cancel_visit", ...base(c.nextDate, quote) }, [REBOOK]);
    const f = fakes();
    expect(await runBookingAutopilot(db, id, f.deps)).toBe("resolved");
    expect((await db.select().from(bookings).where(eq(bookings.id, c.b)))[0].status).toBe("cancelled");
    const run = (await view(id)).record.autopilot!;
    expect(run.done.join(" ")).not.toMatch(/fee/i);
    const card = await taskOf(id);
    expect(card).toMatchObject({ status: "unclaimed", customerPhone: c.phone });
    expect(card.items.filter(item => !item.completedBy).map(item => item.title)).toEqual([REBOOK]);
    expect(card.items.some(item => item.id.startsWith("flag-fee-"))).toBe(false);
    expect(f.texts).toHaveLength(1); // the one confirmation to the customer
    expect(((await pool.query("SELECT COUNT(*) AS n FROM payment_authorizations")) as any)[0][0].n).toBe(0);
  });

  it("CAN'T MAKE IT, a recurring cleaning: only that cleaning is skipped, the regular schedule continues; the card stays open to rebook", async () => {
    const c = await customer({ nextInDays: 4 }), quote = "Can't make it this time, something came up. I'll let you know a new day";
    const { id } = await request(c, quote, { type: "cancel_visit", ...base(c.nextDate, quote) }, [REBOOK]);
    expect((await view(id)).record.request.type).toBe("skip_visit");
    const f = fakes();
    expect(await runBookingAutopilot(db, id, f.deps)).toBe("resolved");
    expect((await jobOf(c.next)).bookingStatus).toBe("cancelled");
    expect((await db.select().from(bookings).where(eq(bookings.id, c.b)))[0].status).not.toBe("cancelled");
    const card = await taskOf(id);
    expect(card).toMatchObject({ status: "unclaimed", customerPhone: c.phone });
    expect(card.items.filter(item => !item.completedBy).map(item => item.title)).toEqual([REBOOK]);
    expect(f.texts).toHaveLength(1);
  });

  // ───────────── hidden warnings are steps (owner-approved 2026-12-30) ─────────────
  const PAT = { id: "staff-pat", name: "Pat Fictional" }, DAY = 86_400_000;
  const rowOf = async (id: number) => ((await pool.query("SELECT * FROM ops_chat_messages WHERE id = ?", [id])) as any)[0][0];
  const say = async (cardId: number, name: string, role: string, body: string, metadata: unknown = {}) => { await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, threadParentId, metadata) VALUES ('command', ?, ?, ?, ?, ?)", [name, role, body, cardId, JSON.stringify(metadata)]); };
  const recheck = async () => { forgetFlagCheck(); return recheckChangeFlags(db as never, Date.now()); };
  /** A card from before this release: the change is made, a warning is on its record, and no step says so. */
  async function earlierCard(warning: string) {
    await pool.query("DELETE FROM team_day_unavailability");
    const c = await customer({ recurrence: "one-time", nextInDays: 5 }), quote = "move it two days later, same time", newDate = addDays(c.nextDate, 2);
    await db.insert(teamDayUnavailability).values({ teamId: teamEs, date: newDate } as any); await prefer(c.b);
    const { id } = await request(c, quote, { type: "reschedule_visit", visitDate: c.nextDate, newDate, newTime: "10:00", evidenceQuote: quote });
    await runBookingAutopilot(db, id, fakes().deps);
    await pool.query("DELETE FROM team_day_unavailability");
    const key = `%"taskId":${id},%`, [[record]] = await pool.query("SELECT id, metadata FROM ops_chat_messages WHERE channel <> 'command' AND metadata LIKE ? AND metadata LIKE '%autopilot%'", [key]) as any;
    const meta = JSON.parse(record.metadata); meta.autopilot.done = [...meta.autopilot.done.filter((line: string) => !line.startsWith("Possible schedule conflict")), warning];
    await pool.query("UPDATE ops_chat_messages SET metadata = ? WHERE id = ?", [JSON.stringify(meta), record.id]);
    const card = JSON.parse((await rowOf(id)).metadata); card.task.items = card.task.items.filter((item: any) => !item.id.startsWith("flag-"));
    await pool.query("UPDATE ops_chat_messages SET metadata = ? WHERE id = ?", [JSON.stringify(card), id]);
    return { ...c, id, record: meta as BookingActionRecord, recordRow: Number(record.id) };
  }
  const FEE = "Fee check: Within 24 hours of the visit: the $70 late-reschedule fee may apply. Staff decide; nothing is charged.";
  const MONEY = "Money on this booking: a Cash App payment exists. Nothing is refunded, released or charged: staff decide what to do with it.";

  it("CONFLICT for their preferred team is a step of the card for a person; no AI is woken for it, and once it's gone it's ticked and the card closes by itself", async () => {
    await pool.query("DELETE FROM team_day_unavailability");
    const c = await customer({ recurrence: "one-time", nextInDays: 45 }), newDate = addDays(c.nextDate, 2), quote = "move it two days later, same time";
    await db.insert(teamDayUnavailability).values({ teamId: teamEs, date: newDate } as any); await prefer(c.b);
    const { id } = await request(c, quote, { type: "reschedule_visit", visitDate: c.nextDate, newDate, newTime: "10:00", evidenceQuote: quote });
    expect(await runBookingAutopilot(db, id, fakes().deps)).toBe("resolved");
    const step = (await taskOf(id))!.items.at(-1)!;
    expect(step).toMatchObject({ id: `flag-conflict-${id}`, title: expect.stringMatching(/^Fix the schedule conflict: Equipo Uno \(Fictional\) is marked unavailable/), completedBy: null });
    const row = await rowOf(id);
    expect(await leftoversReady(db, [row])).toEqual(new Set()); expect(await woken(id)).toEqual([]);
    expect((await flagsNotSettled(db, id, [step.id])).get(step.id)).toMatch(/^still there: /);
    await recheck();
    expect(await taskOf(id)).toMatchObject({ status: "unclaimed" }); expect((await taskOf(id))!.items.at(-1)!.completedBy).toBeNull();
    await pool.query("DELETE FROM team_day_unavailability");
    expect((await flagsNotSettled(db, id, [step.id])).size).toBe(0);
    expect(await recheck()).toBeGreaterThan(0);
    expect(await taskOf(id)).toMatchObject({ status: "done", completedBy: { id: "maya-ai", name: "Maya" } }); // the card's own teammate, not a second one (owner, 2026-12-30)
    expect((await taskOf(id))!.items.at(-1)).toMatchObject({ title: "Schedule conflict: checked again, nothing to do", completedBy: { name: "Maya" } });
  });

  it("CONFLICT cards already open for a team nobody asked for close by themselves at the next check, with the conflict still there and no AI", async () => {
    await pool.query("DELETE FROM team_day_unavailability");
    const c = await customer({ recurrence: "one-time", nextInDays: 52 }), newDate = addDays(c.nextDate, 2), quote = "move it two days later, same time";
    await db.insert(teamDayUnavailability).values({ teamId: teamEs, date: newDate } as any); await prefer(c.b);
    const { id } = await request(c, quote, { type: "reschedule_visit", visitDate: c.nextDate, newDate, newTime: "10:00", evidenceQuote: quote });
    await runBookingAutopilot(db, id, fakes().deps);
    await recheck(); expect(await taskOf(id)).toMatchObject({ status: "unclaimed" });
    await pool.query("DELETE FROM booking_team_preferences WHERE bookingId = ?", [c.b]); // as a card from before this release
    await recheck(); expect(await taskOf(id)).toMatchObject({ status: "done" });
    expect(await woken(id)).toEqual([]);
    await pool.query("DELETE FROM team_day_unavailability");
  });

  it("FEE from before (owner, 2026-12-30: no late-fee questions): an old fee line makes no step, an open fee step is answered by LeadFlow, the card closes; nothing charged", async () => {
    const quiet = await earlierCard(FEE);
    await recheck();
    expect((await taskOf(quiet.id))!.items.some(item => item.id.startsWith("flag-fee-"))).toBe(false);
    expect(await taskOf(quiet.id)).toMatchObject({ status: "done" });
    // A card that already shows the late-fee question with its two buttons.
    const { id } = await earlierCard(FEE), step = `flag-fee-${id}`;
    const card = JSON.parse((await rowOf(id)).metadata);
    card.task.items.push({ id: step, title: "Late fee? This was moved less than 24 hours before the visit. Nothing was charged.", evidenceQuote: FEE, completedBy: null, completedAt: null });
    await pool.query("UPDATE ops_chat_messages SET metadata = ? WHERE id = ?", [JSON.stringify(card), id]);
    expect(await changesNeedStaff(db, (await taskOf(id))!)).toBe(false);
    await recheck();
    expect((await taskOf(id))!.items.at(-1)).toMatchObject({ id: step, title: NO_FEE_QUESTION, completedBy: { name: "Maya" } });
    expect(await taskOf(id)).toMatchObject({ status: "done" });
    expect(await woken(id)).toEqual([]);
    expect(((await pool.query("SELECT COUNT(*) AS n FROM payment_authorizations")) as any)[0][0].n).toBe(0);
  });

  it("MONEY: a step in plain words; on a card another person has, the answer is recorded and the card stays theirs", async () => {
    const { id } = await earlierCard("Money on this booking: a Cash App payment exists. Nothing is refunded, released or charged: staff decide what to do with it."), step = `flag-money-${id}`;
    await recheck();
    expect((await taskOf(id))!.items.at(-1)!.title).toBe("Check the money on this booking: a Cash App payment exists");
    await createClaudeCustomerTasksStore(db as never).claimTask(id, { id: "staff-kim", name: "Kim Fictional" });
    expect(await createClaudeCustomerTasksStore(db as never).answerFlag(id, step, "settled", PAT)).toMatchObject({ status: "claimed", owner: { id: "staff-kim" } });
    // Mark done still finishes everything at once, as before.
    const other = await earlierCard(MONEY); await recheck();
    const store = createClaudeCustomerTasksStore(db as never); await store.claimTask(other.id, PAT);
    expect(await store.completeTask(other.id, undefined, PAT)).toMatchObject({ status: "done" });
  });

  it("a teammate still waiting for something on the card: the answer is recorded, the card stays open and the teammate is told", async () => {
    const { id } = await earlierCard(MONEY), step = `flag-money-${id}`;
    await recheck();
    await say(id, "Maya", "agent", "Can someone OK this message?", { agentFollowThrough: { cardId: id, state: "needs_you", at: Date.now() } });
    expect(await answerFlag(db as never, id, step, "settled", PAT)).toMatchObject({ status: "unclaimed" });
    expect(eventsOnCard(await rowOf(id), [], Date.now() - 60_000)).toEqual([{ at: expect.any(Number), from: "person", text: 'Pat Fictional settled a step on the card: "Money on this booking: taken care of"' }]);
    // Once a person wrote in the thread, a teammate can record what they decided.
    const next = await earlierCard(MONEY); await recheck(); await say(next.id, "Pat Fictional", "office", "no refund for this one");
    expect((await flagsNotSettled(db, next.id, null)).size).toBe(0);
    // A general "I handled it" is no decision about the money (owner, 2026-12-30).
    const general = await earlierCard(MONEY); await recheck(); await say(general.id, "Pat Fictional", "office", "I handled it");
    expect((await flagsNotSettled(db, general.id, null)).size).toBe(1);
  });

  // ───────────── "customer not told" and "short gap" (owner-approved 2026-12-30) ─────────────
  const text = async (phone: string, from: "us" | "customer", content: string) => {
    const [[row]] = await pool.query("SELECT id, messageHistory FROM conversation_sessions WHERE leadPhone = ?", [phone]) as any;
    const history = JSON.parse(row.messageHistory || "[]"); history.push({ role: from === "us" ? "assistant" : "user", content, ts: Date.now() + 1000 });
    await pool.query("UPDATE conversation_sessions SET messageHistory = ? WHERE id = ?", [JSON.stringify(history), row.id]);
  };
  let apart = 60; // a day of its own: no clash with another card's cleaning
  async function untold(options: Record<string, unknown> = {}) {
    await pool.query("DELETE FROM team_day_unavailability");
    const c = await customer({ recurrence: "one-time", nextInDays: (apart += 5) }), newDate = addDays(c.nextDate, 2), quote = "move it two days later, same time";
    const { id } = await request(c, quote, { type: "reschedule_visit", visitDate: c.nextDate, newDate, newTime: "10:00", evidenceQuote: quote });
    const f = fakes();
    expect(await runBookingAutopilot(db, id, { ...f.deps, textCustomer: false, ...options })).toBe("resolved");
    expect(f.texts).toHaveLength(0);
    return { ...c, id, newDate, step: `flag-untold-${id}` };
  }
  const dated = (date: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", day: "numeric" }).format(new Date(`${date}T12:00:00Z`));

  it("CUSTOMER NOT TOLD: the card stays open with that step; a teammate can't tick it before anyone contacted them; once we text them the new date it's ticked with no AI and the card closes", async () => {
    const { id, step, phone, newDate } = await untold();
    expect(await taskOf(id)).toMatchObject({ status: "unclaimed" });
    expect((await taskOf(id))!.items.at(-1)).toMatchObject({ id: step, title: expect.stringMatching(/^Tell the customer about this change \(LeadFlow didn't text them\): Rescheduled /), completedBy: null });
    // Whoever made it tells them; another teammate starts on it only an hour later.
    expect(await leftoversReady(db, [await rowOf(id)])).toEqual(new Set());
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61 * 60_000);
    expect(await leftoversReady(db, [await rowOf(id)])).toEqual(new Set([id])); clock.mockRestore();
    expect(teammateForCard(await rowOf(id))!.name).toBe("Maya");
    expect((await flagsNotSettled(db, id, [step])).get(step)).toMatch(/nobody has told the customer yet/);
    await text(phone, "us", "Hi! Is parking the same as last time?"); await recheck();
    expect((await taskOf(id))!.status).toBe("unclaimed");
    await text(phone, "us", `You're all set, we moved your cleaning to ${dated(newDate)} at 10.`); await recheck();
    expect(await taskOf(id)).toMatchObject({ status: "done", completedBy: { name: "Maya" } });
    expect((await taskOf(id))!.items.at(-1)!.title).toBe("The customer was told about this change");
  });

  it("asked for by a coworker in the chat, who didn't want a text: no such step, and the card closes as before", async () => {
    const { id } = await untold({ askedByPerson: true });
    expect(await taskOf(id)).toMatchObject({ status: "done" });
    expect((await view(id)).record.autopilot!.done.join(" ")).toContain("The customer was not texted: the person who asked");
  });

  it("CUSTOMER NOT TOLD: one tap by a person closes it too", async () => {
    const { id, step } = await untold();
    expect(await answerFlag(db as never, id, step, "told", PAT)).toMatchObject({ status: "done", completedBy: PAT });
  });

  it("SHORT GAP: a step for a person, no AI is woken for it, never closed by itself while the two cleanings are that close; gone once the schedule changed", async () => {
    await pool.query("DELETE FROM team_day_unavailability");
    const c = await customer({ nextInDays: 20 }), quote = "move it a few days later, same time";
    const near = (await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, c.b))).filter(job => job.id !== c.next && job.jobDate < c.nextDate).sort((a, b) => (a.jobDate < b.jobDate ? 1 : -1))[0]!;
    const other = addDays(c.nextDate, 6);
    await db.update(leadflowJobs).set({ jobDate: other, bookingStatus: "assigned" } as any).where(eq(leadflowJobs.id, near.id));
    const newDate = addDays(other, -3);
    const { id } = await request(c, quote, { type: "reschedule_visit", visitDate: c.nextDate, newDate, newTime: "10:00", evidenceQuote: quote });
    expect(await runBookingAutopilot(db, id, fakes().deps)).toBe("resolved");
    const step = `flag-gap-${id}`, item = (await taskOf(id))!.items.at(-1)!;
    expect(item).toMatchObject({ id: step, title: expect.stringMatching(/^Short gap: the new date is 3 days from the cleaning on .* Keep both, or adjust the schedule\?$/), completedBy: null });
    expect(await woken(id)).toEqual([]);
    expect((await flagsNotSettled(db, id, [step])).get(step)).toMatch(/still that close/);
    await recheck(); expect((await taskOf(id))!.status).toBe("unclaimed");
    await say(id, "Pat Fictional", "office", "keep both"); expect((await flagsNotSettled(db, id, [step])).size).toBe(0);
    await db.update(leadflowJobs).set({ bookingStatus: "cancelled" } as any).where(eq(leadflowJobs.id, near.id)); await recheck();
    expect(await taskOf(id)).toMatchObject({ status: "done" });
    expect((await taskOf(id))!.items.at(-1)!.title).toBe("Short gap: checked again, it's gone");
  });

  // ───────────── whoever makes the change keeps the card (owner, 2026-12-30: "i just told maya to close a task and grant woke up") ─────────────
  /** A person tells a teammate in the chat (or the teammate works `cardId`) to move the only cleaning, onto a day the team is off or not. */
  async function told(options: { teammate?: string; conflict?: boolean; cardId?: (phone: string) => Promise<number>; days?: number } = {}) {
    await pool.query("DELETE FROM team_day_unavailability");
    const c = await customer({ recurrence: "one-time", nextInDays: options.days ?? 150 + (seq % 40) * 6 }), newDate = addDays(c.nextDate, 2);
    await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, 'Nora Fictional', '[]')", [c.phone]);
    if (options.conflict !== false) { await db.insert(teamDayUnavailability).values({ teamId: teamEs, date: newDate } as any); await prefer(c.b); }
    const cardId = await options.cardId?.(c.phone) ?? null;
    const [said] = await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body) VALUES ('command', 'Pat Fictional', 'office', 'Maya move Nora two days later')") as any;
    const message = { id: Number(said.insertId), channel: "command", threadParentId: cardId, replyToId: null, authorName: cardId ? "System" : "Pat Fictional", authorRole: cardId ? "system" : "office", body: "Move Nora two days later", quickAction: null, metadata: null, createdAt: new Date() };
    const heard: unknown[] = [], name = options.teammate ?? "Maya";
    const tools = await createMayaTools(db as never, message as never, { teammate: { name, channel: "command", place: "Command Chat", role: "" } as never, post: { broadcast: (event: string, data: unknown) => { heard.push([event, data]); } } as never });
    const result = await tools.run("change_booking", { phone: c.phone, title: "Move the cleaning", bookingAction: { type: "reschedule_visit", visitDate: c.nextDate, newDate, newTime: "10:00" } });
    const output = result.output as { taskId: number; outcome: string; stillOpen?: string[]; yours?: string };
    expect(output.outcome).toBe("resolved");
    return { ...c, newDate, id: output.taskId, output, heard };
  }
  const threadOf = async (id: number) => (await pool.query("SELECT authorName, authorRole, body, metadata, activeDedupKey FROM ops_chat_messages WHERE threadParentId = ? ORDER BY id", [id]) as any)[0] as Array<{ authorName: string; authorRole: string; body: string; metadata: string; activeDedupKey: string | null }>;
  /** Who is woken for this card: within the minute, and by the check for cards nobody ever took. */
  const woken = async (id: number) => [...await cardsToFollowThrough(db as never, Date.now() + 60_000), ...await cardsNeverPickedUp(db as never, Date.now() + 40 * 60_000)].filter(card => card.id === id).map(card => teammateForCard(card)!.name);

  it("KEEPS THE CARD: told to move a cleaning onto a day their preferred team is off, Maya keeps the card and says what is open; nobody else wakes", async () => {
    const c = await told();
    expect(c.output.stillOpen).toEqual([expect.stringMatching(/^Fix the schedule conflict: Equipo Uno \(Fictional\) is marked unavailable/)]);
    expect(c.output.yours).toContain("no other teammate looks at this");
    expect((await taskOf(c.id))!).toMatchObject({ status: "unclaimed" });
    expect((await taskOf(c.id))!.items.at(-1)).toMatchObject({ id: `flag-conflict-${c.id}`, completedBy: null });
    expect(await woken(c.id)).toEqual([]);
    const thread = await threadOf(c.id);
    expect(thread).toMatchObject([{ authorName: "Maya", authorRole: "agent", activeDedupKey: `follow:${c.id}`, body: expect.stringMatching(/^The booking change is made\. Still open: Fix the schedule conflict:/) }]);
    expect(JSON.parse(thread[0]!.metadata).agentFollowThrough).toMatchObject({ cardId: c.id, state: "needs_you", keepsChange: true });
    expect(c.heard).toContainEqual(["new_message", { channel: "command", threadParentId: c.id }]);
    // Kept once: a second try adds nothing.
    expect(await keepChangedCard(db as never, c.id, { name: "Maya" })).toEqual([]);
    expect(await threadOf(c.id)).toHaveLength(1);
    // The conflict is still there: the check leaves it open. Gone: the card closes by itself, without waking anyone.
    await recheck(); expect((await taskOf(c.id))!.status).toBe("unclaimed");
    await pool.query("DELETE FROM team_day_unavailability");
    await recheck(); expect((await taskOf(c.id))!.status).toBe("done");
    forgetLooks(); expect((await cardsToLookAt(db as never, Date.now() + 20 * 60_000)).filter(look => look.card.id === c.id)).toEqual([]);
  });

  it("KEEPS THE CARD: a person's tap closes it, and what a person writes in its thread comes back to Maya, not Grant", async () => {
    const tapped = await told();
    expect(await answerFlag(db as never, tapped.id, `flag-conflict-${tapped.id}`, CHANGE_FLAG_ANSWERS.conflict[0]!.decision, PAT)).toMatchObject({ status: "done", completedBy: PAT });
    const c = await told();
    await say(c.id, "Pat Fictional", "office", "can another team take it?");
    await pool.query("UPDATE ops_chat_messages SET createdAt = createdAt + INTERVAL 5 SECOND WHERE threadParentId = ? AND authorName = 'Pat Fictional'", [c.id]);
    forgetLooks(); expect((await cardsToLookAt(db as never, Date.now() + 20 * 60_000)).filter(look => look.card.id === c.id).map(look => look.by)).toEqual(["Maya"]);
    await pool.query("DELETE FROM team_day_unavailability");
  });

  it("KEEPS THE CARD: while an AI teammate changes a booking from another card and still has to tell the customer, nobody else starts on it", async () => {
    const portal = async (phone: string) => Number(((await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, quickAction, metadata) VALUES ('command', 'System', 'system', 'A card', 'possible_noshow', ?)", [JSON.stringify({ customerPhone: phone })])) as any)[0].insertId);
    // (an alert, not the customer's own card: there the customer is told by itself, 2026-12-30)
    const c = await told({ teammate: "Felix", cardId: portal });
    // "Customer not told" is open too there. Felix is still on it: nobody else starts for the first hour.
    expect((await taskOf(c.id))!.items.map(item => item.id.replace(/-\d+$/, ""))).toEqual(["item", "flag-conflict", "flag-untold"]);
    expect(await woken(c.id)).toEqual([]);
    // Still open after that hour: one teammate takes it, so the customer isn't forgotten.
    const [[record]] = await pool.query("SELECT id, metadata FROM ops_chat_messages WHERE channel <> 'command' AND metadata LIKE ? AND metadata LIKE '%autopilot%'", [`%"taskId":${c.id},%`]) as any;
    const meta = JSON.parse(record.metadata); meta.execution.at -= 2 * 3_600_000;
    await pool.query("UPDATE ops_chat_messages SET metadata = ? WHERE id = ?", [JSON.stringify(meta), record.id]);
    expect(await cardsNeverPickedUp(db as never, Date.now() + 40 * 60_000)).toContainEqual(expect.objectContaining({ id: c.id }));
    await pool.query("DELETE FROM team_day_unavailability");
  });

  it("KEEPS THE CARD: nothing left, nothing posted; a customer's own request with a conflict for their team wakes nobody either", async () => {
    const c = await told({ conflict: false });
    expect(await taskOf(c.id)).toMatchObject({ status: "done", completedBy: { name: "Maya" } });
    expect(c.output.stillOpen).toBeUndefined(); expect(await threadOf(c.id)).toEqual([]); expect(await woken(c.id)).toEqual([]);
    const own = await customer({ recurrence: "one-time", nextInDays: 60 }), newDate = addDays(own.nextDate, 2), quote = "move it two days later, same time";
    await db.insert(teamDayUnavailability).values({ teamId: teamEs, date: newDate } as any); await prefer(own.b);
    const { id } = await request(own, quote, { type: "reschedule_visit", visitDate: own.nextDate, newDate, newTime: "10:00", evidenceQuote: quote });
    expect(await runBookingAutopilot(db, id, fakes().deps)).toBe("resolved");
    expect((await taskOf(id))!.items.at(-1)).toMatchObject({ id: `flag-conflict-${id}`, completedBy: null });
    expect(await woken(id)).toEqual([]);
    await pool.query("DELETE FROM team_day_unavailability");
  });

  it("MADE BY AN AI: a card a teammate makes for the office stays theirs; no second AI works it, and what a person writes on it comes back to them", async () => {
    const c = await customer({ recurrence: "one-time", nextInDays: 90 });
    await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, 'Nora Fictional', '[]')", [c.phone]);
    const [said] = await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body) VALUES ('command', 'Pat Fictional', 'office', 'Felix make a task for this')") as any;
    const message = { id: Number(said.insertId), channel: "command", threadParentId: null, replyToId: null, authorName: "Pat Fictional", authorRole: "office", body: "Felix make a task for this", quickAction: null, metadata: null, createdAt: new Date() };
    const tools = await createMayaTools(db as never, message as never, { teammate: { name: "Felix", channel: "command", place: "Command Chat", role: "" } as never });
    const { taskId } = (await tools.run("create_task", { phone: c.phone, title: "Find the spare key", items: ["Look in the key box"] })).output as { taskId: number };
    expect((await taskOf(taskId))!).toMatchObject({ status: "unclaimed" });
    expect(await threadOf(taskId)).toMatchObject([{ authorName: "Felix", body: "I made this card for the team. It needs a person." }]);
    expect(await woken(taskId)).toEqual([]);
    // Another teammate adds a step to that same open card: still nobody is woken, and it isn't kept twice.
    const maya = await createMayaTools(db as never, message as never, { teammate: { name: "Maya", channel: "command", place: "Command Chat", role: "" } as never });
    expect((await maya.run("create_task", { phone: c.phone, title: "Key", items: ["Text the photo of the key"] })).output).toMatchObject({ taskId, addedToOpenTask: true });
    expect(await threadOf(taskId)).toHaveLength(1);
    const looks = async () => { forgetLooks(); return (await cardsToLookAt(db as never, Date.now() + 20 * 60_000)).filter(look => look.card.id === taskId).map(look => look.by); };
    expect(await looks()).toEqual([]);
    await say(taskId, "Pat Fictional", "office", "it isn't in the box");
    await pool.query("UPDATE ops_chat_messages SET createdAt = createdAt + INTERVAL 5 SECOND WHERE threadParentId = ? AND authorName = 'Pat Fictional'", [taskId]);
    expect(await looks()).toEqual(["Felix"]);
  });

  // ───────────── the confirmation goes out by itself when the customer asked (owner, 2026-12-30) ─────────────
  const long = (date: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", day: "numeric" }).format(new Date(`${date}T12:00:00Z`));
  /** A board card about this customer, and a teammate changing the booking from it. */
  async function fromCard(options: { said?: (newDate: string) => string; wrote?: (newDate: string) => string; card?: (c: { phone: string }, newDate: string) => { kind: string; body: string; metadata: unknown }; role?: string; before?: (c: { phone: string }) => Promise<void>;
    today?: boolean; action?: (c: { nextDate: string }, newDate: string) => Record<string, unknown> } = {}) {
    await pool.query("DELETE FROM team_day_unavailability"); await pool.query("DELETE FROM instinct_conversation_pauses");
    sender.sms.length = 0; sender.email.length = 0; sender.fail = "";
    const c = await customer({ recurrence: "one-time", nextInDays: options.today ? 0 : (apart += 5) }), newDate = addDays(c.nextDate, 2);
    const history = options.wrote ? [{ role: "user", content: options.wrote(newDate), ts: Date.now() - 60_000, opMsgId: `W-${c.b}` }] : [];
    await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, 'Nora Fictional', ?)", [c.phone, JSON.stringify(history)]);
    await options.before?.(c);
    const card = options.card?.(c, newDate) ?? { kind: "customer_portal_message", body: "A card", metadata: { customerPhone: c.phone } };
    const [saved] = await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, quickAction, metadata) VALUES ('command', 'System', 'system', ?, ?, ?)", [card.body, card.kind, JSON.stringify(card.metadata)]) as any;
    const cardId = Number(saved.insertId), message = { id: cardId + 1, channel: "command", threadParentId: cardId, replyToId: null, authorName: "System", authorRole: options.role ?? "system", body: card.body, quickAction: null, metadata: null, createdAt: new Date() };
    const tools = await createMayaTools(db as never, message as never, { teammate: { name: "Grant", channel: "schedule", place: "Schedule", role: "" } as never });
    const result = await tools.run("change_booking", { phone: c.phone, title: "Move the cleaning", bookingAction: options.action?.(c, newDate) ?? { type: "reschedule_visit", visitDate: c.nextDate, newDate, newTime: "10:00" }, ...(options.said ? { customerSaid: options.said(newDate) } : {}) });
    if ((result.output as { error?: string }).error) throw new Error((result.output as { error: string }).error);
    return { ...c, newDate, cardId, output: result.output as { taskId: number; outcome: string; customer?: string; done: string[] } };
  }

  it("ASKED BY TEXT: a teammate's change from a card is confirmed to them by text with the standard wording, and nothing stays open", async () => {
    const c = await fromCard({ wrote: (date) => `Hi, can we move it to ${long(date)}? Thank you`, said: (date) => `can we move it to ${long(date)}` });
    expect(c.output).toMatchObject({ outcome: "resolved", customer: expect.stringMatching(/^Told: LeadFlow's confirmation went out by text/) });
    expect(sender.sms).toMatchObject([{ to: c.phone, content: expect.stringMatching(/^Hi Nora, you're all set! Your cleaning has been moved to .+ at 10:00 AM\. – Maids in Black$/) }]);
    expect(sender.email).toEqual([]);
    expect(await taskOf(c.output.taskId)).toMatchObject({ status: "done" });
  });

  it("ASKED BY EMAIL: the same confirmation as a reply in that email conversation, no text", async () => {
    const mail = (c: { phone: string }, date: string) => ({ kind: "claude_customer_task", body: "Email", metadata: { taskId: 1, task: { status: "unclaimed", title: "Move", sourceText: `<p>Hello, could we move to <b>${long(date)}</b> instead?</p>`, receivedAt: Date.now() - 60_000,
      items: [{ id: "item-1", title: "Move the cleaning", evidenceQuote: "x", completedBy: null, completedAt: null }], email: { threadId: "TH-1", recipientEmail: "nora@example.invalid", subject: "My cleaning", rfcMessageId: "<a@b>" } } } });
    const c = await fromCard({ card: mail, said: (date) => `could we move to ${long(date)} instead?` });
    expect(c.output).toMatchObject({ outcome: "resolved", customer: expect.stringContaining("in their email conversation") });
    expect(sender.sms).toEqual([]);
    expect(sender.email).toMatchObject([{ threadId: "TH-1", to: "nora@example.invalid", bodyHtml: expect.stringContaining("Your cleaning has been moved to") }]);
    expect((await view(c.output.taskId)).record.confirmation).toMatchObject({ status: "sent" });
    expect((await view(c.output.taskId)).record.autopilot!.done.join(" ")).toContain("Confirmation emailed to the customer: “Hi Nora,");
    // It couldn't be emailed: the change stays made, and telling the customer stays a step.
    const failing = fromCard({ card: (who, date) => { sender.fail = "Gmail said no (invented)"; return mail(who, date); }, said: (date) => `could we move to ${long(date)} instead?` });
    const failed = await failing;
    expect(failed.output).toMatchObject({ outcome: "resolved", customer: expect.stringMatching(/^Not told/) });
    expect((await taskOf(failed.output.taskId))!.items.at(-1)).toMatchObject({ id: `flag-untold-${failed.output.taskId}`, completedBy: null });
    expect((await view(failed.output.taskId)).record.confirmation).toMatchObject({ status: "ready" });
    // No clear answer from the email service: it may have gone out, so it is never sent again and a person checks.
    const unclear = await fromCard({ card: (who, date) => { sender.fail = "socket hang up"; return mail(who, date); }, said: (date) => `could we move to ${long(date)} instead?` });
    expect((await view(unclear.output.taskId)).record).toMatchObject({ confirmation: { status: "sending" }, autopilot: { outcome: "open", remaining: [expect.stringContaining("may have been sent")] } });
    // These bare cards aren't whole ones: the next test file reads every card.
    await pool.query("DELETE FROM ops_chat_messages WHERE body = 'Email' AND quickAction = 'claude_customer_task'");
  });

  // Owner, 2026-12-30: "after it fixes the schedule it should just send the text ... and close", "this rule goes for everything".
  it("ON THE CUSTOMER'S OWN CARD, their words found or not (a time-only \"push it to 10\" names no date): confirmed by text, and the card closes", async () => {
    for (const options of [{ wrote: () => "Hello" }, { wrote: () => "Can we push it to 10?", said: () => "Can we push it to 10?" }, { wrote: () => "Can we move it?", said: (date: string) => `can we move it to ${long(date)}` }]) {
      sender.sms.length = 0;
      const c = await fromCard(options);
      expect(c.output).toMatchObject({ outcome: "resolved", customer: expect.stringMatching(/^Told: LeadFlow's confirmation went out by text/) });
      expect(sender.sms).toMatchObject([{ to: c.phone, content: expect.stringMatching(/^Hi Nora, you're all set! Your cleaning has been moved to .+ at 10:00 AM\. – Maids in Black$/) }]);
      expect(await taskOf(c.output.taskId)).toMatchObject({ status: "done" });
    }
  });

  // Owner, 2026-12-30: "A change to only the visit instructions (gate code, pets): team should be told and the customer gets a
  // confirmation and the task closed".
  it("INSTRUCTIONS ON THE CUSTOMER'S OWN CARD (a gate code, whatever their words): saved, the team texted, the customer confirmed, the card closed", async () => {
    const c = await fromCard({ today: true, wrote: () => "gate code is 4321", action: (visit) => ({ type: "update_instructions", visitDate: visit.nextDate, scope: "visit", instructions: "Gate code 4321." }) });
    expect(c.output).toMatchObject({ outcome: "resolved", customer: expect.stringMatching(/^Told: LeadFlow's confirmation went out by text/) });
    expect(sender.sms.map((sms: { to: string }) => sms.to)).toEqual(["+13025550901", c.phone]); // the team first, then the customer
    expect(sender.sms[1]).toMatchObject({ content: expect.stringMatching(/^Hi Nora, thank you! We've added your instructions for your cleaning on .+\. – Maids in Black$/) });
    expect((await jobOf(c.next)).customerNotes).toContain("Gate code 4321.");
    expect(await taskOf(c.output.taskId)).toMatchObject({ status: "done" });
  });

  it("NOT TOLD: a person in the office is texting them right now, or it isn't the customer's card; telling them stays a step", async () => {
    const pause = async (c: { phone: string }) => { await pool.query("INSERT INTO instinct_conversation_pauses (phone, pausedAtMs, pausedUntilMs, source, byName, updatedAtMs) VALUES (?, ?, ?, 'quo', 'Robin Vale', ?)", [c.phone, Date.now() - 60_000, Date.now() + 15 * 60_000, Date.now()]); };
    const paused = await fromCard({ wrote: () => "Hello", before: pause });
    expect(paused.output).toMatchObject({ outcome: "resolved", customer: expect.stringMatching(/^Not told: someone in the office is texting with them/) });
    expect(await taskOf(paused.output.taskId)).toMatchObject({ status: "unclaimed" });
    const alert = await fromCard({ card: (c) => ({ kind: "possible_noshow", body: "An alert", metadata: { customerPhone: c.phone } }) });
    expect(alert.output).toMatchObject({ outcome: "resolved", customer: expect.stringMatching(/^Not told: this isn't the customer's own card/) });
    expect(await taskOf(alert.output.taskId)).toMatchObject({ status: "unclaimed" });
    expect(sender.sms).toEqual([]);
    // Asked for by a coworker in the chat: as before, the customer's words play no part.
    const asked = await fromCard({ role: "office", wrote: (date) => `move it to ${long(date)} please`, said: (date) => `move it to ${long(date)} please` });
    expect(asked.output.customer).toBeUndefined(); expect(sender.sms).toEqual([]);
  });

  it("the click on the card settles \"customer not told\" on the change's own card too, either way; a message about something else doesn't", async () => {
    // An alert card: on the customer's own card they are told by themselves (2026-12-30).
    const alert = (c: { phone: string }) => ({ kind: "possible_noshow", body: "An alert", metadata: { customerPhone: c.phone } });
    const other = await fromCard({ card: alert }), task = other.output.taskId;
    await settleUntold(db as never, { cardId: other.cardId, phone: other.phone, words: "Is parking the same?", sent: true, person: PAT });
    expect((await taskOf(task))!.status).toBe("unclaimed");
    await settleUntold(db as never, { cardId: other.cardId, phone: other.phone, words: `We moved your cleaning to ${long(other.newDate)}.`, sent: true, person: PAT });
    expect(await taskOf(task)).toMatchObject({ status: "done", completedBy: PAT });
    expect((await taskOf(task))!.items.at(-1)!.title).toBe("The customer knows about this change");
    const second = await fromCard({ card: alert });
    await settleUntold(db as never, { cardId: second.cardId, phone: second.phone, words: `We moved your cleaning to ${long(second.newDate)}.`, sent: false, person: PAT });
    expect((await taskOf(second.output.taskId))!.items.at(-1)!.title).toBe("The customer wasn't told: no need");
    // On its own card the click settles it whatever the words are; the card is closed by the click itself.
    const third = await untold();
    expect(await changesNeedStaff(db, (await taskOf(third.id))!)).toBe(true); expect(await changesNeedStaff(db, (await taskOf(third.id))!, true)).toBe(false);
    await settleUntold(db as never, { cardId: third.id, phone: third.phone, words: "All done!", sent: true, person: PAT });
    expect((await taskOf(third.id))!).toMatchObject({ status: "unclaimed" }); expect((await taskOf(third.id))!.items.at(-1)!.completedBy).toEqual(PAT);
  });

  it("SHORT GAP on a date the customer picked: a note only, and the card closes", async () => {
    await pool.query("DELETE FROM team_day_unavailability");
    const c = await customer({ nextInDays: 41 });
    const near = (await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, c.b))).filter(job => job.id !== c.next && job.jobDate < c.nextDate).sort((a, b) => (a.jobDate < b.jobDate ? 1 : -1))[0]!;
    const other = addDays(c.nextDate, 6), newDate = addDays(other, -3), quote = `move it to ${long(newDate)}, same time`;
    await db.update(leadflowJobs).set({ jobDate: other, bookingStatus: "assigned" } as any).where(eq(leadflowJobs.id, near.id));
    const { id } = await request(c, quote, { type: "reschedule_visit", visitDate: c.nextDate, newDate, newTime: "10:00", evidenceQuote: quote });
    expect(await runBookingAutopilot(db, id, fakes().deps)).toBe("resolved");
    expect(await taskOf(id)).toMatchObject({ status: "done" });
    expect((await view(id)).record.autopilot!.done.join(" ")).toMatch(/Note: Short gap, on the date the customer picked: the new date is 3 days from the cleaning on [^.]+\./);
  });

  it("NO FEE when it came from us: the team was off that day, the office had just moved the visit, or the team had an emergency; the customer's own change still asks", async () => {
    const mine = await earlierCard(FEE);
    expect(await ourDoing(db, mine.record)).toBeNull();
    // The customer moved it there themselves, or the office did it long ago: still a question.
    const moved = (type: string, at: number) => ({ version: 1, kind: "booking_change", bookingId: mine.b, source: "day_board", actor: { type, id: "1", name: "Pat Fictional" }, at, scope: "visit", jobId: mine.next, appointment: null, changes: [],
      visits: { moved: [{ jobId: mine.next, from: { date: addDays(mine.nextDate, -1), time: "10:00" }, to: { date: mine.nextDate, time: "10:00" } }], added: [], removed: [] } });
    const record = (value: unknown) => pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, metadata) VALUES ('booking_activity', 'Pat Fictional', 'office', 'moved', ?)", [JSON.stringify(value)]);
    const at = mine.record.execution!.at;
    await record(moved("customer", at - 1000)); await record(moved("staff", at - 10 * DAY));
    expect(await ourDoing(db, mine.record)).toBeNull();
    await record(moved("staff", at - DAY));
    expect(await ourDoing(db, mine.record)).toMatch(/^our office moved this visit to that day on /);
    await recheck(); // a card from before: no fee question any more (owner, 2026-12-30), and closed because nothing else was open
    expect(await taskOf(mine.id)).toMatchObject({ status: "done" });

    const off = await earlierCard(FEE);
    await pool.query("INSERT INTO team_day_unavailability (teamId, date, createdAt) VALUES (?, ?, ?)", [teamEs, off.nextDate, new Date(off.record.execution!.at - DAY)]);
    expect(await ourDoing(db, off.record)).toMatch(/^Equipo Uno \(Fictional\) was marked off on /);
    await pool.query("DELETE FROM team_day_unavailability");
    await pool.query("INSERT INTO emergency_job_offers (caseId, leadflowJobId, teamId, teamName, status, offeredAtMs) VALUES (1, ?, 1, 'Other (Fictional)', 'won', ?)", [off.next, off.record.execution!.at - 1000]);
    expect(await ourDoing(db, off.record)).toBe("the team had an emergency and couldn't make this visit.");
  });

  // ───────────── a change left to staff that was then made another way (owner-approved 2026-12-30) ─────────────
  const later = async () => { forgetFlagCheck(); return recheckChangeFlags(db as never, Date.now() + 20 * 60_000); };
  const setJob = (id: number, fields: Record<string, unknown>) => db.update(leadflowJobs).set(fields as never).where(eq(leadflowJobs.id, id));
  const askSkip = async (extra: string[] = []) => {
    const c = await customer({ nextInDays: (apart += 5) }), quote = "please skip that one";
    return { ...c, ...await request(c, quote, { ...base(c.nextDate, quote), type: "skip_visit" }, extra) };
  };

  it("ALREADY SKIPPED ELSEWHERE: ticked with no AI once the schedule shows it and we told them; nothing is changed or texted, and the change can't be made a second time", async () => {
    const c = await askSkip();
    await later();
    expect((await taskOf(c.id))!.items[0]!.completedBy).toBeNull(); // still on the schedule
    await setJob(c.next, { bookingStatus: "cancelled" });
    await recheck();
    expect((await taskOf(c.id))!.items[0]!.completedBy).toBeNull(); // asked less than 15 minutes ago: LeadFlow may be on it
    await text(c.phone, "us", `No problem, I'm skipping ${dated(c.nextDate)}.`);
    const before = await jobOf(c.next);
    await later();
    expect(await taskOf(c.id)).toMatchObject({ status: "done", completedBy: { name: "Maya" }, items: [{ title: expect.stringMatching(/^Booking change \(already done: the .+ cleaning is off the schedule\)$/) }] });
    expect(await jobOf(c.next)).toEqual(before);
    expect(await actions.getBookingActionView(db, c.id)).toBeNull();
    expect((await actions.dismissedBookingActions(db as never, c.id))[0]!.history.at(-1)).toMatchObject({ action: "dismissed", actor: { name: "Maya" }, note: expect.stringMatching(/^Already made another way/) });
  });

  it("already skipped, but the customer was never told: that is the step left, for a teammate; other requests stay open too", async () => {
    const c = await askSkip(["Send the invoice"]);
    await setJob(c.next, { bookingStatus: "cancelled" });
    await later();
    const task = (await taskOf(c.id))!;
    expect(task.status).toBe("unclaimed");
    expect(task.items.filter(item => !item.completedBy).map(item => item.title)).toEqual(["Send the invoice", expect.stringMatching(/^Tell the customer: the .+ cleaning is off the schedule$/)]);
    expect(await leftoversReady(db, [await rowOf(c.id)])).toEqual(new Set([c.id]));
    await later();
    expect((await taskOf(c.id))!.items).toHaveLength(task.items.length);
  });

  it("already moved: only when the date and the time asked for are both on the schedule; a permanent change is never read this way", async () => {
    const make = async (scope?: "future") => {
      const c = await customer({ recurrence: scope ? "weekly" : "one-time", nextInDays: (apart += 5) }), newDate = addDays(c.nextDate, 2), quote = "move it two days later at 2pm";
      return { ...c, newDate, ...await request(c, quote, { type: "reschedule_visit", visitDate: c.nextDate, newDate, newTime: "14:00", evidenceQuote: quote, ...(scope ? { scope } : {}) }) };
    };
    const c = await make(), series = await make("future");
    await setJob(c.next, { jobDate: c.newDate, serviceDateTime: iso(c.newDate, "10:00") });
    await setJob(series.next, { jobDate: series.newDate, serviceDateTime: iso(series.newDate, "14:00") });
    await later();
    expect((await taskOf(c.id))!.items[0]!.completedBy).toBeNull(); // the right day, another time
    await setJob(c.next, { serviceDateTime: iso(c.newDate, "14:00") });
    await later();
    expect((await taskOf(c.id))!.items[0]!.completedBy).toMatchObject({ name: "Maya" });
    expect((await taskOf(series.id))!.items[0]!.completedBy).toBeNull();
  });

  // Cut off partway (owner-approved 2026-12-30, fix 4): the change was made, and the app restarted before the rest.
  describe("a change cut off after it was made", () => {
    /** Made by the AI `minutes` ago, then nothing. */
    async function cutOff(minutes: number, change: (record: BookingActionRecord) => BookingActionRecord = record => record, options: { days?: number; extra?: string[] } = {}) {
      const c = await customer({ recurrence: "one-time", nextInDays: options.days ?? 60 + 7 * (seq % 40) }), newDate = addDays(c.nextDate, 3), quote = "move my cleaning three days later at 2pm";
      const { id, sessionId } = await request(c, `Hi, can we ${quote}?`, { type: "reschedule_visit", visitDate: c.nextDate, newDate, newTime: "14:00", evidenceQuote: quote }, options.extra);
      await actions.executeBookingAction(db, id, { revision: 1, jobId: c.next, availabilityConfirmed: true }, { id: "leadflow-ai", name: "LeadFlow AI" }, { claimTask: false });
      await actions.verifyBookingAction(db, id, { id: "leadflow-ai", name: "LeadFlow AI" });
      const at = Date.now() - minutes * 60_000;
      const [[row]] = await pool.query("SELECT id, metadata FROM ops_chat_messages WHERE activeDedupKey = ?", [`claude-booking-action:v1:${id}`]) as any;
      const record = JSON.parse(row.metadata) as BookingActionRecord;
      await pool.query("UPDATE ops_chat_messages SET metadata = ? WHERE id = ?", [JSON.stringify(change({ ...record, execution: { ...record.execution!, at } })), row.id]);
      return { ...c, id, sessionId, newDate };
    }
    const finish = (f: ReturnType<typeof fakes>) => { forgetInterruptedChanges(); return finishInterruptedChanges(db, Date.now(), f.deps); };

    it("soon after: the customer is confirmed once, the card says what was done and closes; run again, nothing more happens", async () => {
      const c = await cutOff(20), f = fakes();
      expect(await finish(f)).toEqual([c.id]);
      expect(f.texts).toHaveLength(1); expect(f.texts[0]).toMatchObject({ to: c.phone, content: expect.stringMatching(/has been moved to .+ at 2:00 PM/) });
      const record = (await view(c.id)).record;
      expect(record.autopilot).toMatchObject({ outcome: "resolved", remaining: [] });
      expect(record.autopilot!.done.join(" ")).toMatch(/Rescheduled .+ Verified: .+ Confirmation sent to the customer/);
      expect((await taskOf(c.id))!.status).toBe("done");
      expect(await finish(f)).toEqual([]); expect(f.texts).toHaveLength(1);
    });
    it("a change still being made, one a person made, or with the switch off is left alone", async () => {
      const running = await cutOff(5), staff = await cutOff(20, record => ({ ...record, execution: { ...record.execution!, by: { id: "staff-7", name: "Jo Park" } } }));
      const f = fakes();
      expect(await finish(f)).toEqual([]);
      const off = await cutOff(20), none = fakes({});
      expect(await finish(none)).toEqual([]); expect(none.texts).toHaveLength(0);
      for (const { id } of [running, staff, off]) expect((await view(id)).record.autopilot).toBeUndefined();
      await finish(f); expect(f.texts).toHaveLength(1);
    });
    it("a change a teammate made from a card: never texted by itself afterwards; telling the customer is one step a click can settle", async () => {
      const c = await cutOff(20), f = fakes();
      const [[row]] = await pool.query("SELECT metadata FROM ops_chat_messages WHERE id = ?", [c.id]) as any;
      const stored = typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata;
      stored.task.sourceMessageId = "board-ai:42:booking:1";
      await pool.query("UPDATE ops_chat_messages SET metadata = ? WHERE id = ?", [JSON.stringify(stored), c.id]);
      expect(await finish(f)).toEqual([c.id]);
      expect(f.texts).toHaveLength(0);
      const task = (await taskOf(c.id))!;
      expect(task.status).not.toBe("done");
      expect(task.items.at(-1)).toMatchObject({ id: `flag-untold-${c.id}`, completedBy: null });
      expect(await changesNeedStaff(db, task)).toBe(true); expect(await changesNeedStaff(db, task, true)).toBe(false);
    });
    it("a text that was going out is never sent again: found in the conversation it counts as sent, otherwise a person checks", async () => {
      const sending = (record: BookingActionRecord): BookingActionRecord => ({ ...record, confirmation: { ...record.confirmation!, status: "sending", by: { id: "leadflow-ai", name: "LeadFlow AI" }, at: record.execution!.at } });
      const found = await cutOff(20, sending), text = (await view(found.id)).record.confirmation!.text;
      const history = await historyOf(found.sessionId);
      await pool.query("UPDATE conversation_sessions SET messageHistory = ? WHERE id = ?", [JSON.stringify([...history, { role: "assistant", content: text, ts: Date.now() - 19 * 60_000 }]), found.sessionId]);
      const unknown = await cutOff(20, sending), f = fakes();
      expect((await finish(f)).sort()).toEqual([found.id, unknown.id].sort());
      expect(f.texts).toHaveLength(0);
      expect((await view(found.id)).record).toMatchObject({ autopilot: { outcome: "resolved" }, confirmation: { status: "sent" } });
      expect((await taskOf(found.id))!.status).toBe("done");
      expect((await view(unknown.id)).record.autopilot).toMatchObject({ outcome: "open", remaining: ["The customer confirmation may have been sent: check the conversation, then record it on the card."] });
      expect((await taskOf(unknown.id))!.status).not.toBe("done");
    });
    it("hours later, or when someone already texted the customer: not texted by itself; the card says it's still to send", async () => {
      const old = await cutOff(5 * 60), answered = await cutOff(20);
      const history = await historyOf(answered.sessionId);
      await pool.query("UPDATE conversation_sessions SET messageHistory = ? WHERE id = ?", [JSON.stringify([...history, { role: "assistant", content: "All set for Friday, see you then!", ts: Date.now() - 5 * 60_000 }]), answered.sessionId]);
      const f = fakes();
      expect((await finish(f)).sort()).toEqual([old.id, answered.id].sort());
      expect(f.texts).toHaveLength(0);
      for (const { id } of [old, answered]) {
        expect((await view(id)).record).toMatchObject({ autopilot: { remaining: ["The customer confirmation was not sent: send it from the card."] }, confirmation: { status: "ready" } });
        expect((await taskOf(id))!.status).not.toBe("done");
      }
    });
    it("no late-fee question (owner, 2026-12-30); the other request on the card stays open", async () => {
      const c = await cutOff(20, record => ({ ...record, execution: { ...record.execution!, lateRescheduleWarning: true } }), { extra: ["Send the invoice"] }), f = fakes();
      expect(await finish(f)).toEqual([c.id]);
      const task = (await taskOf(c.id))!;
      expect(task.status).not.toBe("done");
      expect((await view(c.id)).record.autopilot!.done.join(" ")).not.toMatch(/fee/i);
      expect(task.items.filter(item => !item.completedBy).map(item => item.title).join(" | ")).toMatch(/Send the invoice/);
      expect(task.items.some(item => /fee/i.test(item.title))).toBe(false);
    });
  });
});
