// AI phone calls make booking changes (owner-approved 2026-12-03) against a REAL local throwaway TiDB: invented call
// transcripts go through the real after-call path (claim → Claude's answer → task → booking change → LeadFlow AI), with a
// SCRIPTED Claude answer and FAKE settings and text service (nothing is sent anywhere). Invented data only.
// Runs only when BOOKING_ACTIONS_TEST_DB points at 127.0.0.1; skipped otherwise.
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { bookingAssignments, bookings, bookingSeries, leadflowJobs, schedulingTeams } from "../../drizzle/schema";
import { createPublicBookingPriceSnapshot } from "../../shared/publicBookingPricing";
import { getEasternBusinessDate, LEADFLOW_JOB_ORIGIN_RECURRENCE } from "../leadflowJobsService";
import { nativeBookingFrequency, NATIVE_BOOKING_OPERATIONAL_ORIGIN } from "../bookingLifecycleService";
import { businessLocalDateTimeToUtcMs } from "../utils/businessTime";
import { createClaudeCustomerTaskPersistence } from "./claudeCustomerTasksStore";
import { createClaudeCustomerCallsStore } from "./claudeCustomerCallsStore";
import { CLAUDE_CUSTOMER_CALL_TASK_INSTRUCTIONS, createClaudeCustomerCallGenerator, createClaudeCustomerCallService, type CustomerCallSource } from "./claudeCustomerCalls";
import { readCallCustomerRecords, withCallBookingChanges } from "./callBookingChanges";
import * as actions from "./claudeBookingActions";
import { runCallBookingAutopilot, type AutopilotDeps } from "./bookingAutopilot";
import { pauseInstinct } from "./conversationPause";

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: actions.BookingActionDb;
let seq = 0, team = 0, phoneSeq = 300;
const newPhone = () => `+1302556${String(++phoneSeq).padStart(4, "0")}`;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = () => getEasternBusinessDate();
const iso = (date: string, time: string) => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
const ON: Record<string, string> = { instinctCallBookingChanges: "true", autoBookingActions: "true", autoBookingReschedule: "true", autoBookingCancel: "true",
  autoBookingSkip: "true", autoBookingInstructions: "true" };

function fakes(settings: Record<string, string> = ON) {
  const texts: Array<{ to: string; content: string; fromNumberId?: string }> = [];
  const deps: AutopilotDeps & { db: actions.BookingActionDb } = { db,
    readSetting: async key => settings[key] ?? "false",
    sendSms: async input => { texts.push(input); return { success: true, messageId: `MSG-${++seq}` }; },
    cleanerJobLink: async (profileId, jobId) => `https://portal.example.invalid/c?t=${profileId}&job=leadflow%3A${jobId}`,
  };
  return { texts, deps };
}
/** A customer with LeadFlow appointments (invented). */
async function customer(options: { recurrence?: "weekly" | "one-time"; nextInDays?: number } = {}) {
  const n = ++seq, phone = newPhone(), recurrence = options.recurrence ?? "one-time", nextInDays = options.nextInDays ?? 6, time = "10:00", now = new Date();
  const first = recurrence === "one-time" ? addDays(today(), nextInDays) : addDays(today(), nextInDays - 14);
  const snapshot = createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: "standard", bedrooms: 2, bathrooms: 1, homeType: "House",
    condition: 5, maidCount: 1, hourCount: 1, extras: [], recurrence } as any);
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-CL${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "a".repeat(64), source: "public", status: "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "not_started",
    customerName: "Nora Fictional", customerPhone: phone, customerEmail: "nora@example.invalid", serviceId: "standard", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: "9 Test St", companyNotes: "", requestedLocalDate: first,
    requestedLocalTime: time, requestedTimeZone: "America/New_York", requestedStartAt: businessLocalDateTimeToUtcMs(first, time, "America/New_York"),
    recurrence, pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: recurrence === "one-time" ? null : 18000, priceSnapshot: snapshot, createdAt: now, updatedAt: now });
  const b = Number((inserted as any).insertId);
  if (recurrence !== "one-time") await db.insert(bookingSeries).values({ bookingId: b, status: "intent_pending", frequency: recurrence, anchorLocalDate: first, anchorLocalTime: time,
    timeZone: "America/New_York", firstCleaningTotalCents: 20000, futureVisitTotalCents: 18000, createdAt: now, updatedAt: now });
  await db.insert(bookingAssignments).values({ bookingId: b, teamId: team, teamName: "Team Call (Fictional)", status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
  const visit = async (date: string, extra: Record<string, unknown> = {}) => Number(((await db.insert(leadflowJobs).values({
    origin: date === first ? NATIVE_BOOKING_OPERATIONAL_ORIGIN : LEADFLOW_JOB_ORIGIN_RECURRENCE, bookingId: b, jobDate: date, serviceDateTime: iso(date, time),
    customerName: "Nora Fictional", customerPhone: phone, customerEmail: "nora@example.invalid", jobAddress: "9 Test St", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: "[]", frequency: nativeBookingFrequency(recurrence), bookingStatus: "assigned", teamName: "Team Call (Fictional)", teamId: team,
    customerNotes: "", jobTotalCents: 18000, ...extra } as any))[0] as any).insertId);
  if (recurrence !== "one-time") { await visit(first, { bookingStatus: "completed", nextOccurrenceCreatedAt: now }); await visit(addDays(first, 7), { bookingStatus: "completed", nextOccurrenceCreatedAt: now }); }
  const next = await visit(addDays(today(), nextInDays));
  return { phone, b, next, nextDate: addDays(today(), nextInDays) };
}
/** One ended Madison call, as the verified source adapter builds it: the stored voice call and its callback requests. */
async function call(phone: string | null, lines: Array<[speaker: "AI" | "User", text: string]>, callbacks: string[] = [], sessionId: number | null = null) {
  const vapiCallId = `call-test-${Date.now()}-${++seq}`;
  const [voice] = await pool.query("INSERT INTO voice_calls (vapiCallId, callerPhone) VALUES (?, ?)", [vapiCallId, phone ?? ""]) as any;
  const voiceCallId = Number(voice.insertId), ids: number[] = [];
  for (const notes of callbacks) ids.push(Number(((await pool.query("INSERT INTO callback_tasks (voiceCallId, callerPhone, notes, preferredCallbackTime, completed) VALUES (?, ?, ?, ?, 0)",
    [voiceCallId, phone ?? "", notes, "as soon as possible"])) as any)[0].insertId));
  const source: CustomerCallSource = { voiceCallId, providerCallId: vapiCallId, sessionId, callerPhone: phone, callerName: "Nora Fictional", receivedAt: Date.now(),
    transcript: lines.map(([who, text]) => `${who}: ${text}`).join("\n"), customerTurns: lines.filter(([who]) => who === "User").map(([, text]) => text), recordingUrl: null,
    callbackTaskIds: ids, callbackRequests: ids.map((id, index) => ({ id, notes: callbacks[index], preferredCallbackTime: "as soon as possible" })) };
  return { source, callbackIds: ids };
}
/** The real after-call path with a scripted Claude answer; returns what Claude was sent and the outcome. */
async function afterCall(source: CustomerCallSource, answer: unknown, callChanges = true) {
  const sent: Array<{ systemPrompt: string; userPrompt: string }> = [];
  const scripted = async (options: { systemPrompt: string; userPrompt: string }) => { sent.push(options); return { finalSmsText: JSON.stringify(answer) }; };
  const records = callChanges ? await readCallCustomerRecords(db, source) : null;
  const runner = records ? withCallBookingChanges(scripted as any, records) : scripted;
  const service = createClaudeCustomerCallService({ readSource: async () => source, store: createClaudeCustomerCallsStore(db as any),
    generate: createClaudeCustomerCallGenerator({ runner: runner as any }) });
  return { outcome: await service(source.providerCallId), sent };
}
const view = async (id: number) => actions.getBookingActionView(db, id);
const taskOf = async (id: number) => { const p = createClaudeCustomerTaskPersistence(); return db.transaction(async tx => p.parseTask(await p.taskRow(tx, id))); };
const jobOf = async (id: number) => (await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, id)))[0];
const callback = async (id: number) => ((await pool.query("SELECT completed, completedByAgentName FROM callback_tasks WHERE id = ?", [id])) as any)[0][0];

run("AI phone calls make booking changes on a real local TiDB (scripted Claude answer, fake settings and text service)", { timeout: 180_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! });
    db = drizzle(pool) as unknown as actions.BookingActionDb;
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "ops_chat_messages", "scheduling_teams", "cleaner_profiles", "conversation_sessions",
      "voice_calls", "callback_tasks", "leadflow_booking_messages", "instinct_conversation_pauses"]) await pool.query(`DELETE FROM \`${table}\``).catch(() => undefined);
    // The AI-pause table (its own migration; IF NOT EXISTS), as in conversationPause.localdb.test.ts.
    await pool.query(readFileSync("server/versioned-migrations/0085_create_instinct_conversation_pauses.sql", "utf8"));
    team = Number(((await db.insert(schedulingTeams).values({ name: "Team Call (Fictional)", launch27TeamId: 880901 } as any))[0] as any).insertId);
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; });

  it("MOVE: the caller confirms the read-back → Claude gets the caller's appointments, LeadFlow AI moves it, texts the caller from the main line, and closes nothing", async () => {
    const c = await customer(), newDate = addDays(c.nextDate, 2);
    const [session] = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, ?, ?)", [c.phone, "Nora Fictional", "[]"]) as any;
    const { source, callbackIds } = await call(c.phone, [["AI", "Hi Nora! How can I help you today?"], ["User", "I need to move my cleaning two days later, same time"],
      ["AI", "Just to confirm, you'd like to move it two days later at 10 AM, is that right?"], ["User", "Yes that's right"]],
      [`🔄 RESCHEDULE REQUEST\nCurrent date: ${c.nextDate}\nPreferred new date: ${newDate}`, "⚠️ COMPLAINT\nIssue: invented"]);
    const { outcome, sent } = await afterCall(source, { task: { title: "Move Nora's cleaning", items: [{ title: "Move the cleaning two days later", evidenceQuote: "I need to move my cleaning two days later",
      bookingAction: { type: "reschedule_visit", visitDate: c.nextDate, newDate, newTime: null, evidenceQuote: "I need to move my cleaning two days later" } }] } });
    expect(outcome.outcome).toBe("created");
    const taskId = (outcome as { taskId: number }).taskId;
    // Claude was given the call booking-change rules and the caller's own appointments.
    expect(sent[0].systemPrompt.startsWith("BOOKING CHANGES FROM THIS CALL")).toBe(true);
    expect(sent[0].systemPrompt).toContain(CLAUDE_CUSTOMER_CALL_TASK_INSTRUCTIONS.slice(-200));
    expect(JSON.parse(sent[0].userPrompt).bookingContext.scheduledVisits[0]).toMatchObject({ date: c.nextDate, time: "10:00" });
    expect((await view(taskId))!.record).toMatchObject({ status: "proposed", source: "claude", request: { type: "reschedule_visit", visitDate: c.nextDate, newDate } });

    const f = fakes();
    expect(await runCallBookingAutopilot({ taskId, providerCallId: source.providerCallId }, f.deps)).toEqual(["resolved"]);
    expect((await jobOf(c.next)).jobDate).toBe(newDate);
    // From the main business line (no line ID): the call came in on Madison's number.
    expect(f.texts).toEqual([{ to: c.phone, content: expect.stringMatching(/^Hi Nora, you're all set! Your cleaning has been moved to .+ at 10:00 AM\. – Maids in Black$/) }]);
    expect((await view(taskId))!.record).toMatchObject({ confirmation: { status: "sent" }, autopilot: { outcome: "resolved", remaining: [] } });
    // Added to the caller's text conversation.
    const history = JSON.parse(((await pool.query("SELECT messageHistory FROM conversation_sessions WHERE id = ?", [session.insertId])) as any)[0][0].messageHistory);
    expect(history.at(-1)).toMatchObject({ role: "assistant", senderName: "Instinct", content: f.texts[0].content, to: [c.phone] });
    expect(history.at(-1).fromNumberId).toBeUndefined();
    // Nothing is closed automatically (owner, 2026-12-03): both callbacks and the call's task stay open for staff.
    expect(await callback(callbackIds[0])).toMatchObject({ completed: 0, completedByAgentName: null });
    expect(await callback(callbackIds[1])).toMatchObject({ completed: 0, completedByAgentName: null });
    expect(await taskOf(taskId)).toMatchObject({ status: "done", completedBy: { id: "leadflow-ai" }, call: { provider: "vapi", providerCallId: source.providerCallId } }); // fully done: closed by Instinct (owner, 2026-12-23)

    // Duplicates: the same call report again is ignored; LeadFlow AI never runs twice.
    expect((await afterCall(source, { task: null })).outcome).toEqual({ outcome: "duplicate" });
    expect(await runCallBookingAutopilot({ taskId, providerCallId: source.providerCallId }, f.deps)).toEqual(["off"]);
    expect(f.texts).toHaveLength(1);
  });

  it("A second call asking for the same move: the cleaning is no longer on the old date, so nothing changes and the task stays with staff", async () => {
    const c = await customer(), newDate = addDays(c.nextDate, 3), quote = "please move my cleaning three days later";
    for (const expected of ["resolved", "not_run"] as const) {
      const { source } = await call(c.phone, [["User", quote], ["AI", "Just to confirm, three days later at the same time?"], ["User", "yes"]]);
      const { outcome } = await afterCall(source, { task: { title: "Move cleaning", items: [{ title: "Move it", evidenceQuote: quote,
        bookingAction: { type: "reschedule_visit", visitDate: c.nextDate, newDate, newTime: null, evidenceQuote: quote } }] } });
      const f = fakes();
      expect(await runCallBookingAutopilot({ taskId: (outcome as any).taskId, providerCallId: source.providerCallId }, f.deps)).toEqual([expected]);
      expect(f.texts).toHaveLength(expected === "resolved" ? 1 : 0);
    }
    expect((await jobOf(c.next)).jobDate).toBe(newDate);
  });

  it("SEVERAL changes in one call (instructions + a move): one task each, both made, each confirmed by text", async () => {
    const c = await customer({ recurrence: "weekly" }), newDate = addDays(c.nextDate, 1);
    const move = "move this week's cleaning to the next day", note = "the gate code is 4321";
    const { source } = await call(c.phone, [["User", `Two things, ${note} and can you ${move}`], ["AI", "Got it, gate code 4321, and moving this week's cleaning to the next day at 10 AM, right?"], ["User", "Yes"]]);
    const { outcome } = await afterCall(source, { task: { title: "Two changes", items: [
      { title: "Add the gate code", evidenceQuote: note, bookingAction: { type: "update_instructions", visitDate: c.nextDate, newDate: null, newTime: null, instructions: "The gate code is 4321", scope: "visit", evidenceQuote: note } },
      { title: "Move this week's cleaning", evidenceQuote: move, bookingAction: { type: "reschedule_visit", visitDate: c.nextDate, newDate, newTime: null, evidenceQuote: move } }] } });
    const first = (outcome as any).taskId;
    const f = fakes();
    const outcomes = await runCallBookingAutopilot({ taskId: first, providerCallId: source.providerCallId }, f.deps);
    expect(outcomes).toEqual(["resolved", "resolved"]);
    expect((await jobOf(c.next)).jobDate).toBe(newDate);
    expect((await jobOf(c.next)).customerNotes).toContain("The gate code is 4321");
    expect(f.texts.map(text => text.to)).toEqual([c.phone, c.phone]);
    expect(f.texts.every(text => text.fromNumberId === undefined)).toBe(true);
  });

  it("Switch off: Claude gets exactly today's request (no records, no booking changes) and LeadFlow AI does nothing", async () => {
    const c = await customer(), quote = "can I cancel my cleaning";
    const { source } = await call(c.phone, [["User", quote]], [`❌ CANCELLATION REQUEST\nBooking date: ${c.nextDate}`]);
    const { outcome, sent } = await afterCall(source, { task: { title: "Cancel", items: [{ title: "Cancel the cleaning", evidenceQuote: quote }] } }, false);
    expect(sent[0].systemPrompt).toBe(CLAUDE_CUSTOMER_CALL_TASK_INSTRUCTIONS);
    expect(JSON.parse(sent[0].userPrompt).bookingContext).toBeUndefined();
    const f = fakes({ ...ON, instinctCallBookingChanges: "false" });
    expect(await runCallBookingAutopilot({ taskId: (outcome as any).taskId, providerCallId: source.providerCallId }, f.deps)).toBe("off");
    expect(f.texts).toHaveLength(0);
    expect((await jobOf(c.next)).bookingStatus).toBe("assigned");
  });

  it("AI paused for the caller's number: the change waits on the card for staff; nothing is texted", async () => {
    const c = await customer(), quote = "please cancel my cleaning on that day";
    await pauseInstinct(db as never, { phone: c.phone, source: "button", byName: "Staff (Fictional)" });
    const { source } = await call(c.phone, [["User", quote], ["AI", "Just to confirm, cancel that cleaning?"], ["User", "yes"]]);
    const { outcome } = await afterCall(source, { task: { title: "Cancel", items: [{ title: "Cancel it", evidenceQuote: quote,
      bookingAction: { type: "cancel_visit", visitDate: c.nextDate, newDate: null, newTime: null, evidenceQuote: quote } }] } });
    const taskId = (outcome as any).taskId, f = fakes();
    expect(await runCallBookingAutopilot({ taskId, providerCallId: source.providerCallId }, f.deps)).toBe("off");
    expect(f.texts).toHaveLength(0);
    expect((await view(taskId))!.record).toMatchObject({ status: "proposed" });
    expect((await jobOf(c.next)).bookingStatus).toBe("assigned");
  });

  it("No caller number (blocked or hidden): a task for staff only, never a booking change", async () => {
    const quote = "I want to cancel my cleaning";
    const { source } = await call(null, [["User", quote]]);
    const { outcome, sent } = await afterCall(source, { task: { title: "Cancel", items: [{ title: "Cancel", evidenceQuote: quote }] } });
    expect(sent[0].systemPrompt).toBe(CLAUDE_CUSTOMER_CALL_TASK_INSTRUCTIONS);
    expect(await view((outcome as any).taskId)).toBeNull();
  });

  it("Claude's change for an appointment that isn't the caller's: LeadFlow can't match it, so it is not made", async () => {
    const mine = await customer(), other = await customer(), quote = "move my cleaning a day later";
    const { source } = await call(mine.phone, [["User", quote], ["AI", "A day later at the same time?"], ["User", "yes"]]);
    // A wrong date (the other customer's appointment date shifted) can never reach another customer's booking: only this
    // caller's own appointments are ever looked at.
    const wrongDate = addDays(other.nextDate, 10);
    const { outcome } = await afterCall(source, { task: { title: "Move", items: [{ title: "Move", evidenceQuote: quote,
      bookingAction: { type: "reschedule_visit", visitDate: wrongDate, newDate: addDays(wrongDate, 1), newTime: null, evidenceQuote: quote } }] } });
    const f = fakes();
    expect(await runCallBookingAutopilot({ taskId: (outcome as any).taskId, providerCallId: source.providerCallId }, f.deps)).toEqual(["not_run"]);
    expect(f.texts).toHaveLength(0);
    expect((await jobOf(other.next)).jobDate).toBe(other.nextDate);
    expect((await jobOf(mine.next)).jobDate).toBe(mine.nextDate);
  });
});
