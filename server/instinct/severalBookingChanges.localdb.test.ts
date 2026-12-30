// Several booking changes in one customer text (owner-approved 2026-12-02), against a REAL local throwaway TiDB with
// invented data: the real reply service, task store, booking-change steps and autopilot. Instinct's answer is given in the
// API-enforced shape and read with the real reader. Settings and the text service are fakes; nothing is sent anywhere.
// Runs only when BOOKING_ACTIONS_TEST_DB points at 127.0.0.1; skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq, sql } from "drizzle-orm";
import { bookingAssignments, bookings, bookingSeries, cleanerProfiles, leadflowJobs, schedulingTeams } from "../../drizzle/schema";
import { formatBookingDate, TEAM_TEXT_NOT_TODAY_NOTE } from "../../shared/claudeBookingActions";
import { createPublicBookingPriceSnapshot } from "../../shared/publicBookingPricing";
import { getEasternBusinessDate, LEADFLOW_JOB_ORIGIN_RECURRENCE } from "../leadflowJobsService";
import { NATIVE_BOOKING_OPERATIONAL_ORIGIN, nativeBookingFrequency } from "../bookingLifecycleService";
import { businessLocalDateTimeToUtcMs } from "../utils/businessTime";
import { createClaudeCustomerSmsService, type CustomerSmsInput } from "./claudeCustomerSms";
import { createClaudeCustomerTasksStore } from "./claudeCustomerTasksStore";
import { createAlternativeSessionReader } from "./claudeSmsAlternativeSessionRead";
import { runBookingAutopilotInBackground, type AutopilotDeps } from "./bookingAutopilot";
import { fromStructuredAnswer } from "./structuredAnswer";
import * as actions from "./claudeBookingActions";
import { changesForStaffNote, changesNeedStaff } from "./changeParts";
import { changePartIds, taskLaterMessages } from "../../shared/claudeCustomerTasks";
import { cardsToFollowThrough, claimCard, finishCard } from "../maya/followThrough";
import { closeHandledTask } from "../maya/handoffs";

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any;
const LINE = "PN-multi-test", BUSINESS = "+13025550100";
const rows = (result: unknown): any[] => (result as any)[0];
let seq = 0;
const newPhone = () => `+1302556${String(1000 + ++seq).slice(-4)}`;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const iso = (date: string, time: string) => new Date(businessLocalDateTimeToUtcMs(date, time, "America/New_York")).toISOString();
const ON: Record<string, string> = { autoBookingActions: "true", autoBookingReschedule: "true", autoBookingInstructions: "true", autoBookingSkip: "true", autoBookingCancel: "true" };
const NONE = { newDate: "", newTime: "", scope: "visit", instructions: "", teamName: "", shortGapConfirmed: false, extras: [], teamTranslations: { es: "", pt: "" } };

/** A one-time LeadFlow booking: $200 standard cleaning, 6 days from now at 10:00. */
async function oneTimeCustomer() {
  const phone = newPhone(), date = addDays(getEasternBusinessDate(), 6), now = new Date(), n = ++seq;
  const snapshot = createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: "standard", bedrooms: 2, bathrooms: 1, homeType: "House",
    condition: 5, maidCount: 1, hourCount: 1, extras: [], recurrence: "one-time" } as any);
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-MU${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-9000-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "b".repeat(64), source: "public", status: "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "not_started",
    customerName: "Rita Fictional", customerPhone: phone, customerEmail: "rita@example.invalid", serviceId: "standard", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: "12 Test Ave", requestedLocalDate: date, requestedLocalTime: "10:00",
    requestedTimeZone: "America/New_York", requestedStartAt: businessLocalDateTimeToUtcMs(date, "10:00", "America/New_York"), recurrence: "one-time",
    pricingVersion: "public-book-v2", firstCleaningTotalCents: snapshot.firstCleaningTotalCents ?? 20000, futureVisitTotalCents: null, priceSnapshot: snapshot, createdAt: now, updatedAt: now });
  const b = Number((inserted as any).insertId);
  const team = rows(await pool.query("SELECT id, name FROM scheduling_teams WHERE name = 'Equipo Multi (Fictional)'"))[0];
  await db.insert(bookingAssignments).values({ bookingId: b, teamId: team.id, teamName: team.name, status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
  const job = Number(((await db.insert(leadflowJobs).values({ origin: NATIVE_BOOKING_OPERATIONAL_ORIGIN, bookingId: b, jobDate: date, serviceDateTime: iso(date, "10:00"),
    customerName: "Rita Fictional", customerPhone: phone, customerEmail: "rita@example.invalid", jobAddress: "12 Test Ave", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: "[]", frequency: nativeBookingFrequency("one-time"), bookingStatus: "assigned", teamName: team.name, teamId: team.id,
    jobTotalCents: snapshot.firstCleaningTotalCents ?? 20000 } as any))[0] as any).insertId);
  return { phone, b, job, date };
}

run("several booking changes in one text, on a real local TiDB", { timeout: 180_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! });
    db = drizzle(pool);
    await pool.query("DELETE FROM scheduling_teams WHERE name = 'Equipo Multi (Fictional)'");
    await db.insert(schedulingTeams).values({ name: "Equipo Multi (Fictional)", launch27TeamId: 880901 } as any);
    await pool.query("DELETE FROM cleaner_profiles WHERE launch27TeamId = 880901");
    await db.insert(cleanerProfiles).values({ name: "Equipo Multi (Fictional)", phone: "+13025550911", language: "es", isActive: 1, launch27TeamId: 880901 } as any);
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; vi.spyOn(console, "log").mockImplementation(() => undefined); return () => vi.restoreAllMocks(); });

  it("\"Move it to two days later and add inside fridge\": one card, extras first then the move, both done, verified and confirmed from the actual results", async () => {
    const c = await oneTimeCustomer(), newDate = addDays(c.date, 2), id = `MU-msg-${Date.now()}`;
    const body = "Can you move my cleaning two days later, same time? And please add inside the fridge.";
    const ts = Date.now();
    const [session] = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, leadSource, stage, lastInboundPhoneNumberId, messageHistory, smsOptOut, createdAt, updatedAt) VALUES (?, ?, 'cs-inbound', 'OPEN', ?, ?, 0, NOW(), NOW())",
      [c.phone, "Rita Fictional", LINE, JSON.stringify([{ role: "user", content: body, ts, opMsgId: id }])]) as any;
    const sessionId = Number(session.insertId);
    // Instinct's answer in the enforced shape; the fridge change is dated with the NEW date (the reader maps it to the cleaning as it is now).
    const structured = JSON.stringify({ replyText: "Done! Moving your cleaning and adding inside fridge now. You'll get confirmations in a moment.",
      task: { title: "Rita's two booking changes", items: [
        { title: `Move the ${c.date} cleaning to ${newDate}`, evidenceQuote: "move my cleaning two days later, same time",
          bookingAction: { ...NONE, type: "reschedule_visit", visitDate: c.date, newDate, evidenceQuote: "move my cleaning two days later, same time" } },
        { title: "Add inside fridge", evidenceQuote: "please add inside the fridge",
          bookingAction: { ...NONE, type: "update_instructions", visitDate: newDate, evidenceQuote: "please add inside the fridge", instructions: "Please clean inside the fridge",
            extras: [{ name: "inside fridge", action: "add", quantity: 1 }], teamTranslations: { es: "Por favor limpien dentro del refrigerador", pt: "Por favor limpem dentro da geladeira" } } },
      ] }, bookingQuote: null, quotePresentationLanguage: "none", qualityComplaint: null });
    const reader = createAlternativeSessionReader({ getDatabase: async () => db });
    const readSession = async (sid: number) => {
      const context = await reader(sid); if (!context) return null;
      const [r] = rows(await db.execute(sql`SELECT leadSource, smsOptOut, csQueue FROM conversation_sessions WHERE id = ${sid}`));
      return { ...context, leadSource: r.leadSource, smsOptOut: r.smsOptOut, csQueue: r.csQueue };
    };
    // The reply plan as the text generator hands it on (reply + task, the booking changes inside the task).
    const generate = vi.fn(async (binding: any) => { const { replyText, task } = fromStructuredAnswer(structured, binding.inboundText)!.value as any; return { replyText, task }; });
    const sent: string[] = [], failures: unknown[] = [];
    const service = createClaudeCustomerSmsService({ config: () => ({ startAt: ts - 60_000, allowedPhone: "", testCustomerOverride: false }),
      readSession, readReceivingLine: async () => BUSINESS, generate, store: createClaudeCustomerTasksStore(db),
      send: async (input: any) => { sent.push(input.content); return { success: true, messageId: `MU-out-${++seq}` }; }, onFailure: async (detail: unknown) => { failures.push(detail); }, onTaskChange: async () => undefined });
    const input: CustomerSmsInput = { sessionId, providerMessageId: id, fromPhone: c.phone, receivingPhoneNumberId: LINE, inboundText: body,
      createdAt: new Date(ts).toISOString(), receivedAt: ts, isCleaner: false, direction: "incoming" };
    const outcome = await service(input);
    expect({ outcome, failures }).toMatchObject({ outcome: { outcome: "accepted" }, failures: [] });
    expect(sent).toEqual(["Done! Moving your cleaning and adding inside fridge now. You'll get confirmations in a moment."]);

    // One card with both steps (owner-approved 2026-12-29); the fridge change is made by its own hidden row, which the card names.
    const tasks = rows(await pool.query("SELECT id, metadata, activeDedupKey FROM ops_chat_messages WHERE quickAction = 'claude_customer_task' AND sessionId = ? ORDER BY id", [sessionId]))
      .map(row => ({ id: Number(row.id), key: row.activeDedupKey, task: (typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata).task }));
    expect(tasks.map(t => t.task.items.map((item: any) => item.title))).toEqual([[`Move the ${c.date} cleaning to ${newDate}`, "Add inside fridge"], ["Add inside fridge"]]);
    expect(tasks[0].task.items.map((item: any) => item.id)).toEqual(["item-1", `change-${tasks[1].id}`]);
    expect((await createClaudeCustomerTasksStore(db).list()).filter(task => task.sessionId === sessionId).map(task => task.id)).toEqual([tasks[0].id]);
    expect(tasks[1].key).toBe(`${tasks[0].key}:change-2`);
    const proposals = await Promise.all(tasks.map(async t => (await actions.getBookingActionView(db, t.id))!.record));
    expect(proposals.map(p => [p.request.type, p.request.visitDate, p.itemId])).toEqual([["reschedule_visit", c.date, "item-1"], ["update_instructions", c.date, "item-1"]]);

    // The autopilot runs for both: extras first, then the move.
    const texts: Array<{ to: string; content: string }> = [];
    const deps: AutopilotDeps = { readSetting: async key => ON[key] ?? "false", sendSms: async (msg: any) => { texts.push(msg); return { success: true, messageId: `MU-c-${++seq}` }; },
      cleanerJobLink: async (profileId, jobId) => `https://portal.example.invalid/c?t=${profileId}&job=leadflow%3A${jobId}` };
    runBookingAutopilotInBackground({ sessionId, providerMessageId: id }, deps);
    const deadline = Date.now() + 60_000;
    let records = proposals;
    while (Date.now() < deadline) {
      records = await Promise.all(tasks.map(async t => (await actions.getBookingActionView(db, t.id))!.record));
      if (records.every(r => r.autopilot)) break;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    expect(records.map(r => r.autopilot?.outcome)).toEqual(["resolved", "resolved"]);
    const [job] = await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, c.job));
    expect(job.jobDate).toBe(newDate); // moved
    expect(JSON.stringify(job.extras)).toMatch(/fridge/i); // and the extra is on that same cleaning
    expect(Number(job.jobTotalCents)).toBe(20000 + 4500); // the price list's Inside Fridge
    // Confirmations come from what was actually done: the extra (with the new price) first, then the move.
    const customerTexts = texts.filter(t => t.to === c.phone).map(t => t.content);
    expect(customerTexts).toHaveLength(2);
    expect(customerTexts[0]).toMatch(/Inside Fridge/);
    expect(customerTexts[0]).toMatch(/\$245/);
    expect(customerTexts[1]).toMatch(/moved/);
    // Owner, 2026-12-02: the texts go out once both changes are made, so the extra's confirmation names the cleaning's FINAL
    // date, never the old one.
    expect(customerTexts[0]).toContain(`Inside Fridge to your cleaning on ${formatBookingDate(newDate)}`);
    expect(customerTexts.join(" ")).not.toContain(formatBookingDate(c.date));
    // The cleaning isn't today, so the team is not texted (owner, 2026-12-02): the change is on the appointment for their
    // portal, and the AI summary says so.
    expect(texts.filter(t => t.to === "+13025550911")).toEqual([]);
    expect(records[1].teamNotice ?? null).toBeNull();
    expect(records[1].autopilot!.done).toContain(TEAM_TEXT_NOT_TODAY_NOTE);
    await vi.waitFor(async () => expect((await createClaudeCustomerTasksStore(db).get(tasks[0].id))!).toMatchObject({ status: "done", completedBy: { name: "LeadFlow AI" } }), { timeout: 10_000 });
  });

  it("\"Skip the next one and move the one after\" (weekly): the skip confirmation's next cleaning is the MOVED date", async () => {
    const c = await weeklyCustomer(), moveTo = addDays(c.next2, 1), id = `MU-msg-${Date.now()}`;
    const body = `Please skip the ${c.next} cleaning, and move the ${c.next2} one to ${moveTo}, same time.`;
    const ts = Date.now();
    const [session] = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, leadSource, stage, lastInboundPhoneNumberId, messageHistory, smsOptOut, createdAt, updatedAt) VALUES (?, ?, 'cs-inbound', 'OPEN', ?, ?, 0, NOW(), NOW())",
      [c.phone, "Nora Fictional", LINE, JSON.stringify([{ role: "user", content: body, ts, opMsgId: id }])]) as any;
    const sessionId = Number(session.insertId);
    const structured = JSON.stringify({ replyText: "Done! You'll get confirmations in a moment.",
      task: { title: "Nora's two booking changes", items: [
        { title: `Skip ${c.next}`, evidenceQuote: `skip the ${c.next} cleaning`, bookingAction: { ...NONE, type: "skip_visit", visitDate: c.next, evidenceQuote: `skip the ${c.next} cleaning` } },
        { title: `Move ${c.next2} to ${moveTo}`, evidenceQuote: `move the ${c.next2} one to ${moveTo}`,
          bookingAction: { ...NONE, type: "reschedule_visit", visitDate: c.next2, newDate: moveTo, evidenceQuote: `move the ${c.next2} one to ${moveTo}` } },
      ] }, bookingQuote: null, quotePresentationLanguage: "none", qualityComplaint: null });
    const reader = createAlternativeSessionReader({ getDatabase: async () => db });
    const readSession = async (sid: number) => {
      const context = await reader(sid); if (!context) return null;
      const [r] = rows(await db.execute(sql`SELECT leadSource, smsOptOut, csQueue FROM conversation_sessions WHERE id = ${sid}`));
      return { ...context, leadSource: r.leadSource, smsOptOut: r.smsOptOut, csQueue: r.csQueue };
    };
    const generate = vi.fn(async (binding: any) => { const { replyText, task } = fromStructuredAnswer(structured, binding.inboundText)!.value as any; return { replyText, task }; });
    const service = createClaudeCustomerSmsService({ config: () => ({ startAt: ts - 60_000, allowedPhone: "", testCustomerOverride: false }),
      readSession, readReceivingLine: async () => BUSINESS, generate, store: createClaudeCustomerTasksStore(db),
      send: async () => ({ success: true, messageId: `MU-out-${++seq}` }), onFailure: async () => undefined, onTaskChange: async () => undefined });
    expect(await service({ sessionId, providerMessageId: id, fromPhone: c.phone, receivingPhoneNumberId: LINE, inboundText: body,
      createdAt: new Date(ts).toISOString(), receivedAt: ts, isCleaner: false, direction: "incoming" })).toMatchObject({ outcome: "accepted" });
    const taskIds = rows(await pool.query("SELECT id FROM ops_chat_messages WHERE quickAction = 'claude_customer_task' AND sessionId = ? ORDER BY id", [sessionId])).map(r => Number(r.id));
    expect(taskIds).toHaveLength(2);
    const texts: Array<{ to: string; content: string }> = [];
    const deps: AutopilotDeps = { readSetting: async key => ON[key] ?? "false", sendSms: async (msg: any) => { texts.push(msg); return { success: true, messageId: `MU-c-${++seq}` }; } };
    runBookingAutopilotInBackground({ sessionId, providerMessageId: id }, deps);
    const deadline = Date.now() + 60_000;
    let records: any[] = [];
    while (Date.now() < deadline) {
      records = await Promise.all(taskIds.map(async t => (await actions.getBookingActionView(db, t))!.record));
      if (records.every(r => r.autopilot) && texts.length >= 2) break;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    expect(records.map(r => [r.request.type, r.autopilot?.outcome])).toEqual([["skip_visit", "resolved"], ["reschedule_visit", "resolved"]]);
    const [moved] = await db.select().from(leadflowJobs).where(eq(leadflowJobs.id, c.jobs.next2));
    expect(moved.jobDate).toBe(moveTo);
    const customerTexts = texts.filter(t => t.to === c.phone).map(t => t.content);
    expect(customerTexts).toHaveLength(2);
    expect(customerTexts[0]).toContain(`your cleaning on ${formatBookingDate(c.next)} has been skipped. Your next cleaning is ${formatBookingDate(moveTo)} at 10:00 AM.`);
    expect(customerTexts.join(" ")).not.toContain(`Your next cleaning is ${formatBookingDate(c.next2)}`);
    expect(customerTexts[1]).toContain(`moved to ${formatBookingDate(moveTo)}`);
  });
});

// ───────────── One request, one card, one agent (owner-approved 2026-12-29, "Build both fixes") ─────────────
type Ask = { title: string; quote: string; action?: Record<string, unknown> };
const visible = async (sessionId: number) => (await createClaudeCustomerTasksStore(db).list()).filter(task => task.sessionId === sessionId);
const texts: Array<{ to: string; content: string }> = [];
/** How many of the next confirmations fail to send (the customer then wasn't told). */
let failTexts = 0;
const autopilotDeps: AutopilotDeps = { readSetting: async key => ON[key] ?? "false", sendSms: async (msg: any) => {
  if (failTexts > 0) { failTexts--; return { success: false, error: "invented failure" }; }
  texts.push(msg); return { success: true, messageId: `OC-c-${++seq}` };
} };
const confirmations = (phone: string) => texts.filter(text => text.to === phone).length;
/** The changes waiting to run for one text, then every run finished. */
async function runAll(sessionId: number, providerMessageId: string) {
  const mine = rows(await pool.query("SELECT id, metadata FROM ops_chat_messages WHERE quickAction = 'claude_customer_task' AND sessionId = ?", [sessionId]))
    .filter(row => JSON.parse(row.metadata).task.sourceMessageId === providerMessageId).map(row => Number(row.id));
  runBookingAutopilotInBackground({ sessionId, providerMessageId }, autopilotDeps);
  await vi.waitFor(async () => {
    for (const id of mine) {
      const view = await actions.getBookingActionView(db, id);
      expect(!view || view.record.autopilot).toBeTruthy();
    }
  }, { timeout: 60_000, interval: 200 });
  await new Promise(resolve => setTimeout(resolve, 400)); // the card is brought up to date right after the last run
}
/** One customer text through the real reply service: the reply, the card and its changes. */
async function textIn(phone: string, body: string, title: string, asks: Ask[], sessionId?: number): Promise<{ sessionId: number; messageId: string }> {
  const ts = Date.now(), messageId = `OC-msg-${ts}-${++seq}`;
  const entry = { role: "user", content: body, ts, opMsgId: messageId };
  if (!sessionId) sessionId = Number(((await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, leadSource, stage, lastInboundPhoneNumberId, messageHistory, smsOptOut, createdAt, updatedAt) VALUES (?, 'Cora Fictional', 'cs-inbound', 'OPEN', ?, ?, 0, NOW(), NOW())",
    [phone, LINE, JSON.stringify([entry])])) as any)[0].insertId);
  else await pool.query("UPDATE conversation_sessions SET messageHistory = JSON_ARRAY_APPEND(messageHistory, '$', CAST(? AS JSON)) WHERE id = ?", [JSON.stringify(entry), sessionId]);
  const structured = JSON.stringify({ replyText: "Got it! You'll get a confirmation in a moment.", task: { title,
    items: asks.map(ask => ({ title: ask.title, evidenceQuote: ask.quote, bookingAction: ask.action ? { ...NONE, ...ask.action, evidenceQuote: ask.quote } : null })) },
    bookingQuote: null, quotePresentationLanguage: "none", qualityComplaint: null });
  const reader = createAlternativeSessionReader({ getDatabase: async () => db });
  const failures: unknown[] = [];
  const service = createClaudeCustomerSmsService({ config: () => ({ startAt: ts - 60_000, allowedPhone: "", testCustomerOverride: false }),
    readSession: async (sid: number) => {
      const context = await reader(sid); if (!context) return null;
      const [r] = rows(await db.execute(sql`SELECT leadSource, smsOptOut, csQueue FROM conversation_sessions WHERE id = ${sid}`));
      return { ...context, leadSource: r.leadSource, smsOptOut: r.smsOptOut, csQueue: r.csQueue };
    },
    readReceivingLine: async () => BUSINESS, generate: async (binding: any) => { const { replyText, task } = fromStructuredAnswer(structured, binding.inboundText)!.value as any; return { replyText, task }; },
    store: createClaudeCustomerTasksStore(db), send: async () => ({ success: true, messageId: `OC-out-${++seq}` }), onFailure: async (detail: unknown) => { failures.push(detail); }, onTaskChange: async () => undefined });
  const outcome = await service({ sessionId, providerMessageId: messageId, fromPhone: phone, receivingPhoneNumberId: LINE, inboundText: body,
    createdAt: new Date(ts).toISOString(), receivedAt: ts, isCleaner: false, direction: "incoming" });
  expect({ outcome, failures }).toMatchObject({ outcome: { outcome: "accepted" }, failures: [] });
  return { sessionId, messageId };
}
const skip = (date: string): Ask => ({ title: `Skip ${date}`, quote: `skip ${date}`, action: { type: "skip_visit", visitDate: date } });
/** What the AI teammates would pick up by themselves for this customer. */
const pickedUp = async (sessionId: number) => {
  // Two minutes old, in UTC as the app stores it (this local database's own clock is Eastern time).
  await pool.query("UPDATE ops_chat_messages SET createdAt = ? WHERE quickAction = 'claude_customer_task' AND sessionId = ?",
    [new Date(Date.now() - 120_000).toISOString().slice(0, 19).replace("T", " "), sessionId]);
  const mine = new Set(rows(await pool.query("SELECT id FROM ops_chat_messages WHERE quickAction = 'claude_customer_task' AND sessionId = ?", [sessionId])).map(row => Number(row.id)));
  return (await cardsToFollowThrough(db, Date.now())).map(card => card.id).filter(id => mine.has(id));
};

run("one request, one card, one agent, on a real local TiDB", { timeout: 180_000 }, () => {
  const ana = { id: "11", name: "Ana Example" };
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! });
    db = drizzle(pool);
    if (!rows(await pool.query("SELECT id FROM scheduling_teams WHERE name = 'Equipo Multi (Fictional)'")).length) await db.insert(schedulingTeams).values({ name: "Equipo Multi (Fictional)", launch27TeamId: 880901 } as any);
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; vi.spyOn(console, "log").mockImplementation(() => undefined); return () => vi.restoreAllMocks(); });

  it("two skips, one of them can't be made: one card that stays open for staff, as such a change always did; staff finish it", async () => {
    const c = await weeklyCustomer(), noCleaning = addDays(c.next, 2);
    const { sessionId, messageId } = await textIn(c.phone, `Please skip ${c.next} and skip ${noCleaning}`, "Skip two cleanings", [skip(c.next), skip(noCleaning)]);
    await runAll(sessionId, messageId);
    const [card, ...others] = await visible(sessionId);
    expect(others).toEqual([]);
    expect(card).toMatchObject({ status: "unclaimed", title: "Skip two cleanings" });
    expect(card.items.map(item => [item.title, Boolean(item.completedBy)])).toEqual([[`Skip ${c.next}`, true], [`Skip ${noCleaning}`, false]]);
    expect(rows(await pool.query("SELECT bookingStatus FROM leadflow_jobs WHERE id = ?", [c.jobs.next]))[0].bookingStatus).toBe("cancelled");
    expect(confirmations(c.phone)).toBe(1);
    expect(await pickedUp(sessionId)).toEqual([]);
    expect(await changesNeedStaff(db, card)).toBe(true);
    // Marked done by a person: its hidden part ends with it.
    const store = createClaudeCustomerTasksStore(db);
    await store.claimTask(card.id, ana);
    await store.completeTask(card.id, undefined, ana);
    expect((await store.get(changePartIds(card)[0]))!).toMatchObject({ status: "done", completedBy: ana });
  });

  it("two skips that both work: one card, closed by LeadFlow AI once both are made; each confirmed once", async () => {
    const c = await weeklyCustomer();
    const { sessionId, messageId } = await textIn(c.phone, `Please skip ${c.next} and skip ${c.next2}`, "Skip two cleanings", [skip(c.next), skip(c.next2)]);
    await runAll(sessionId, messageId);
    const cards = await visible(sessionId);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ status: "done", completedBy: { name: "LeadFlow AI" } });
    expect(cards[0].items.every(item => item.completedBy)).toBe(true);
    expect(confirmations(c.phone)).toBe(2);
  });

  it("the same request again joins the open card: nothing is made twice, nothing is texted twice, on a later day too", async () => {
    const c = await weeklyCustomer();
    const first = await textIn(c.phone, `Please skip ${c.next}. Also send me the receipt`, "Skip and receipt", [skip(c.next), { title: "Send the receipt", quote: "send me the receipt" }]);
    await runAll(first.sessionId, first.messageId);
    const [card] = await visible(first.sessionId);
    expect(card.status).toBe("unclaimed");
    const again = await textIn(c.phone, `Did you get my text? skip ${c.next}`, "Skip the cleaning", [skip(c.next)], first.sessionId);
    await runAll(first.sessionId, again.messageId);
    // The next day (the card is from an earlier Eastern day).
    const [row] = rows(await pool.query("SELECT metadata FROM ops_chat_messages WHERE id = ?", [card.id])), meta = JSON.parse(row.metadata);
    for (const entry of meta.task.activity) entry.at -= 30 * 3_600_000;
    await pool.query("UPDATE ops_chat_messages SET metadata = ?, createdAt = ? WHERE id = ?", [JSON.stringify(meta), new Date(Date.now() - 30 * 3_600_000), card.id]);
    const third = await textIn(c.phone, `Hi again, skip ${c.next}`, "Skip the cleaning", [skip(c.next)], first.sessionId);
    await runAll(first.sessionId, third.messageId);
    const cards = await visible(first.sessionId);
    expect(cards.map(task => task.id)).toEqual([card.id]);
    expect(cards[0].items.map(item => [item.title, Boolean(item.completedBy)])).toEqual([[`Skip ${c.next}`, true], ["Send the receipt", false],
      [`Asked again: Skip ${c.next}`, true], [`Asked again: Skip ${c.next}`, true]]);
    expect(taskLaterMessages(cards[0]).map(entry => entry.text)).toEqual([`Did you get my text? skip ${c.next}`, `Hi again, skip ${c.next}`]);
    expect(confirmations(c.phone)).toBe(1);
  });

  it("another change in a later text goes on the open card, is made, and the card closes only when the rest is done", async () => {
    const c = await weeklyCustomer(), moveTo = addDays(c.next2, 3);
    const first = await textIn(c.phone, `Please skip ${c.next}. Also send me the receipt`, "Skip and receipt", [skip(c.next), { title: "Send the receipt", quote: "send me the receipt" }]);
    await runAll(first.sessionId, first.messageId);
    const later = await textIn(c.phone, `And move ${c.next2} to ${moveTo}`, "Move a cleaning", [{ title: `Move ${c.next2}`, quote: `move ${c.next2} to ${moveTo}`,
      action: { type: "reschedule_visit", visitDate: c.next2, newDate: moveTo } }], first.sessionId);
    await runAll(first.sessionId, later.messageId);
    const cards = await visible(first.sessionId);
    expect(cards).toHaveLength(1);
    expect(cards[0].status).toBe("unclaimed");
    expect(cards[0].items.map(item => [item.title, Boolean(item.completedBy)])).toEqual([[`Skip ${c.next}`, true], ["Send the receipt", false], [`Move ${c.next2}`, true]]);
    expect(rows(await pool.query("SELECT jobDate FROM leadflow_jobs WHERE id = ?", [c.jobs.next2]))[0].jobDate).toBe(moveTo);
    expect(confirmations(c.phone)).toBe(2);
    // Every change is made and one request is left: one teammate picks up this one card, does it and closes it.
    expect(await pickedUp(first.sessionId)).toEqual([cards[0].id]);
    expect(await closeHandledTask(db, { id: cards[0].id, quickAction: "claude_customer_task" }, ["Maya"])).toBe("closed");
    expect((await visible(first.sessionId))[0]).toMatchObject({ status: "done", completedBy: { name: "Maya" } });
  });

  it("a change made with something for staff to check (their preferred team is already booked then): a teammate never closes the card; another team's overlap is no step at all", async () => {
    for (const preferred of [true, false]) {
    const other = await weeklyCustomer(), c = await weeklyCustomer(), moveTo = addDays(c.next2, 2);
    if (preferred) await pool.query("INSERT INTO booking_team_preferences (bookingId, kind, teamId, teamName, source, setBy, quote, createdAtMs) SELECT bookingId, 'prefer', teamId, 'Team', 'office', 'Jo', NULL, 1 FROM leadflow_jobs WHERE id = ?", [c.jobs.next2]);
    for (const [customer, more] of [[other, ""], [c, ". Also send me the receipt"]] as const) {
      const asks: Ask[] = [{ title: "Move the cleaning", quote: `move ${customer.next2} to ${moveTo}`, action: { type: "reschedule_visit", visitDate: customer.next2, newDate: moveTo } }];
      if (more) asks.push({ title: "Send the receipt", quote: "send me the receipt" });
      const sent = await textIn(customer.phone, `Please move ${customer.next2} to ${moveTo}${more}`, "Move the cleaning", asks);
      await runAll(sent.sessionId, sent.messageId);
      if (!more) continue;
      const [card] = await visible(sent.sessionId);
      // The conflict is a step of its own on the card (owner-approved 2026-12-30).
      if (!preferred) {
        expect(card.items.map(item => [item.id.replace(/\d+$/, ""), Boolean(item.completedBy)])).toEqual([["item-", true], ["item-", false]]);
        expect(await changesNeedStaff(db, card)).toBe(false);
        continue;
      }
      expect(card.items.map(item => [item.id.replace(/\d+$/, ""), Boolean(item.completedBy)])).toEqual([["item-", true], ["item-", false], ["flag-conflict-", false]]);
      expect(await changesNeedStaff(db, card)).toBe(true);
      expect(await closeHandledTask(db, { id: card.id, quickAction: "claude_customer_task" }, ["Maya"])).toBe("left");
      expect((await visible(sent.sessionId))[0].status).toBe("unclaimed");
    }
    }
  });

  it("a change LeadFlow couldn't make, asked again: tried again on the same step of the same card", async () => {
    const c = await weeklyCustomer(), noCleaning = addDays(c.next, 2);
    const first = await textIn(c.phone, `Please skip ${noCleaning}`, "Skip a cleaning", [skip(noCleaning)]);
    await runAll(first.sessionId, first.messageId);
    const second = await textIn(c.phone, `Any news? skip ${noCleaning}`, "Skip a cleaning", [skip(noCleaning)], first.sessionId);
    await runAll(first.sessionId, second.messageId);
    const cards = await visible(first.sessionId);
    expect(cards).toHaveLength(1);
    expect(cards[0].items.map(item => [item.title, Boolean(item.completedBy)])).toEqual([[`Skip ${noCleaning}`, false]]);
    expect(changePartIds(cards[0])).toHaveLength(1);
    expect((await actions.getBookingActionView(db, changePartIds(cards[0])[0]))!.record.autopilot).toMatchObject({ outcome: expect.stringMatching(/open|not_run/) });
    expect(confirmations(c.phone)).toBe(0);
  });

  const receipt: Ask = { title: "Send the receipt", quote: "send me the receipt" };
  /** An AI teammate takes the card and ends it as needing a person. */
  const works = async (sessionId: number) => {
    const [id] = await pickedUp(sessionId), card = (await cardsToFollowThrough(db, Date.now())).find(row => row.id === id)!;
    const replyId = (await claimCard(db, card, { name: "Maya", channel: "command" } as any))!;
    await createClaudeCustomerTasksStore(db).claimTask(id, { id: "maya-ai", name: "Maya" });
    await finishCard(db, replyId, card, { state: "needs_you", text: "Which email should the receipt go to?", summary: "Which email?" });
    return id;
  };

  // Owner, 2026-12-29: nothing an AI teammate did before may be lost by putting a request on one card.
  it("a change that can't be made never keeps a teammate from the customer's other request; the change stays with staff", async () => {
    const c = await weeklyCustomer(), noCleaning = addDays(c.next, 2);
    const { sessionId, messageId } = await textIn(c.phone, `Please skip ${c.next} and skip ${noCleaning}. Also send me the receipt`, "Skips and receipt", [skip(c.next), skip(noCleaning), receipt]);
    expect(await pickedUp(sessionId)).toEqual([]); // LeadFlow hasn't tried the changes yet
    await runAll(sessionId, messageId);
    const [card, ...others] = await visible(sessionId);
    expect(others).toEqual([]);
    expect(await pickedUp(sessionId)).toEqual([card.id]);
    const [row] = rows(await pool.query("SELECT id, metadata FROM ops_chat_messages WHERE id = ?", [card.id]));
    const note = await changesForStaffNote(db, row);
    expect(note).toContain(`"Skip ${noCleaning}"`);
    expect(note).not.toContain(`"Skip ${c.next}"`);
    expect(note).not.toContain("receipt");
    // The teammate's own part being done doesn't close it while the change waits for a person.
    expect(await closeHandledTask(db, { id: card.id, quickAction: "claude_customer_task" }, ["Maya"])).toBe("left");
  });

  it("a later request without a change joins the card while a teammate can still take it there; after that it gets its own card and its own pickup", async () => {
    const c = await weeklyCustomer();
    const first = await textIn(c.phone, `Please skip ${c.next}. Also send me the receipt`, "Skip and receipt", [skip(c.next), receipt]);
    await runAll(first.sessionId, first.messageId);
    await textIn(c.phone, "Can you bring a ladder?", "Ladder", [{ title: "Bring a ladder", quote: "bring a ladder" }], first.sessionId);
    const [card, ...none] = await visible(first.sessionId);
    expect(none).toEqual([]);
    expect(card.items.map(item => item.title)).toEqual([`Skip ${c.next}`, "Send the receipt", "Bring a ladder"]);
    expect(await works(first.sessionId)).toBe(card.id);
    expect(await pickedUp(first.sessionId)).toEqual([]);
    await textIn(c.phone, "And the key is under the mat", "Key", [{ title: "Save the key place", quote: "key is under the mat" }], first.sessionId);
    const own = (await visible(first.sessionId)).filter(task => task.id !== card.id);
    expect(own.map(task => [task.title, task.status])).toEqual([["Key", "unclaimed"]]);
    expect(await pickedUp(first.sessionId)).toEqual([own[0].id]);
  });

  it("while a change is still running, another request gets its own card, so a teammate always starts on it", async () => {
    const c = await weeklyCustomer();
    const first = await textIn(c.phone, `Please skip ${c.next}`, "Skip the cleaning", [skip(c.next)]);
    await textIn(c.phone, "Also send me the receipt", "Receipt", [receipt], first.sessionId);
    const cards = await visible(first.sessionId), own = cards.find(task => task.title === "Receipt")!;
    expect(cards).toHaveLength(2);
    expect(await pickedUp(first.sessionId)).toEqual([own.id]);
    await runAll(first.sessionId, first.messageId);
    expect((await visible(first.sessionId)).find(task => task.id !== own.id)!.status).toBe("done");
  });

  it("a later text with a change and another request, after a teammate took the card: the change goes on it, the request gets its own card and pickup", async () => {
    const c = await weeklyCustomer();
    const first = await textIn(c.phone, `Please skip ${c.next}. Also send me the receipt`, "Skip and receipt", [skip(c.next), receipt]);
    await runAll(first.sessionId, first.messageId);
    const taken = await works(first.sessionId);
    const later = await textIn(c.phone, `Now skip ${c.next2} and bring a ladder`, "Skip and ladder", [skip(c.next2), { title: "Bring a ladder", quote: "bring a ladder" }], first.sessionId);
    await runAll(first.sessionId, later.messageId);
    const cards = await visible(first.sessionId), own = cards.filter(task => task.id !== taken);
    expect(cards.find(task => task.id === taken)!.items.map(item => [item.title, Boolean(item.completedBy)])).toEqual([[`Skip ${c.next}`, true], ["Send the receipt", false], [`Skip ${c.next2}`, true]]);
    expect(own.map(task => [task.title, task.items.length, task.reply.status])).toEqual([["Bring a ladder", 1, "sent"]]);
    expect(await pickedUp(first.sessionId)).toEqual([own[0].id]);
    expect(confirmations(c.phone)).toBe(2);
    // The same change again still finds the card that has it, not the newer one: nothing is made or texted twice.
    const again = await textIn(c.phone, `skip ${c.next2} please`, "Skip the cleaning", [skip(c.next2)], first.sessionId);
    await runAll(first.sessionId, again.messageId);
    expect(await visible(first.sessionId)).toHaveLength(2);
    expect((await visible(first.sessionId)).find(task => task.id === taken)!.items.at(-1)!.title).toBe(`Asked again: Skip ${c.next2}`);
    expect(confirmations(c.phone)).toBe(2);
    // A change LeadFlow can't use (no new date) is work for a teammate too.
    await works(first.sessionId);
    await textIn(c.phone, `Actually move ${c.next2}`, "Move a cleaning", [{ title: `Move ${c.next2}`, quote: `move ${c.next2}`, action: { type: "reschedule_visit", visitDate: c.next2 } }], first.sessionId);
    const [newest] = (await visible(first.sessionId)).sort((a, b) => b.id - a.id);
    expect([taken, own[0].id]).not.toContain(newest.id);
    expect(newest).toMatchObject({ status: "unclaimed" });
    expect(newest.items[0].title).toBe(`Move ${c.next2}`);
    expect(await pickedUp(first.sessionId)).toEqual([newest.id]);
  });

  it("staff approve one of the card's changes: its step is ticked and the card is theirs", async () => {
    const c = await weeklyCustomer();
    const { sessionId } = await textIn(c.phone, `Please skip ${c.next} and skip ${c.next2}`, "Skip two cleanings", [skip(c.next), skip(c.next2)]);
    const [card] = await visible(sessionId), [part] = changePartIds(card);
    const view = (await actions.getBookingActionView(db, part))!;
    await actions.executeBookingAction(db, part, { revision: view.record.revision, jobId: view.assessment!.visit!.jobId, availabilityConfirmed: true } as never, ana);
    await actions.verifyBookingAction(db, part, ana);
    const [after] = await visible(sessionId);
    expect(after).toMatchObject({ status: "claimed", owner: ana });
    expect(after.items.map(item => Boolean(item.completedBy))).toEqual([false, true]);
  });

  // Owner, 2026-12-30 (a customer moved today's cleaning, then moved it again on the same open card): "it adds to the existing
  // card with no notification ... no notification is made to the count on the boards ... and it still doesn't close". The later
  // request is a new message on the board; once the final time is texted, the earlier "not told" step and a draft text with the
  // old time are settled, and the card closes in Maya's name, as she has it.
  it("a second change on the open card: a new board message, the earlier unsent text and an out-of-date draft settled, the card closes with Maya on it", async () => {
    const c = await oneTimeCustomer();
    failTexts = 1;
    const first = await textIn(c.phone, `Can you push my cleaning on ${c.date} to 12:30?`, "Move the cleaning",
      [{ title: "Move it to 12:30", quote: "push my cleaning to 12:30", action: { type: "reschedule_visit", visitDate: c.date, newDate: c.date, newTime: "12:30" } }]);
    await runAll(first.sessionId, first.messageId);
    const [card] = await visible(first.sessionId);
    expect((await actions.getBookingActionView(db, card.id))!.record.autopilot).toMatchObject({ outcome: "open", remaining: [expect.stringMatching(/^The customer confirmation may have been sent/)] });
    expect(card.status).not.toBe("done");
    expect(confirmations(c.phone)).toBe(0);
    // Maya has the card, and her text with the 12:30 time waits on it.
    const [row] = rows(await pool.query("SELECT metadata FROM ops_chat_messages WHERE id = ?", [card.id])), meta = JSON.parse(row.metadata);
    meta.task.owner = { id: "maya-ai", name: "Maya" }; meta.task.status = "claimed"; meta.task.claimedAt = Date.now();
    await pool.query("UPDATE ops_chat_messages SET metadata = ? WHERE id = ?", [JSON.stringify(meta), card.id]);
    const draft = { id: "s-invented", cardId: card.id, state: "waiting", at: Date.now() - 1000, only: true, closes: true,
      items: [{ tool: "text_customer", input: { phone: c.phone, text: "You're moved to 12:30." }, to: "Rita", text: "You're moved to 12:30.", contact: c.phone.slice(-10) }] };
    const draftId = Number(((await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, threadParentId, metadata) VALUES ('command', 'Maya', 'agent', 'Text Rita?', ?, ?)",
      [card.id, JSON.stringify({ cardSend: draft })])) as any)[0].insertId);
    const onBoard = async () => rows(await pool.query("SELECT COUNT(*) AS n FROM ops_chat_messages WHERE channel = 'command' AND threadParentId IS NULL AND id > ?", [card.id]))[0].n;
    const boardBefore = await onBoard();
    // The number next to each board's name in the board list, as the sidebar gets it.
    const { boardUnreadCounts } = await import("../boardRooms");
    const { routeFeed } = await import("../boardRouting");
    const owner = { key: "owner@example.com", legacyKey: "owner", agentId: 1, name: "Test Owner", names: ["Test Owner"], canModerate: true } as any;
    const sidebarBefore = await boardUnreadCounts(db as any, owner);

    const later = await textIn(c.phone, "Actually make it 1:30 instead", "Move the cleaning again",
      [{ title: "Move it to 1:30", quote: "make it 1:30 instead", action: { type: "reschedule_visit", visitDate: c.date, newDate: c.date, newTime: "13:30" } }], first.sessionId);
    await runAll(first.sessionId, later.messageId);

    // One new main message on the board about it, quoting the card: the board's number goes up.
    const news = rows(await pool.query("SELECT * FROM ops_chat_messages WHERE threadParentId IS NULL AND id > ? AND activeDedupKey LIKE 'card-news:%'", [card.id]));
    expect(news).toHaveLength(1);
    expect(news[0]).toMatchObject({ channel: "command", authorRole: "agent", authorName: "Maya", replyToId: card.id });
    expect(news[0].body).toBe("Cora came back with another request: “Actually make it 1:30 instead”. I've added it to their card.");
    expect(JSON.parse(news[0].metadata)).toMatchObject({ cardNews: { cardId: card.id }, customerPhone: c.phone });
    expect(await onBoard()).toBe(boardBefore + 1);
    // The message is sorted onto the card's own board, and that board's number in the board list goes up by it.
    const { refs } = await routeFeed(db as any, { messageIds: [card.id, news[0].id], teamSessionIds: [] });
    const board = refs[`m:${card.id}`]?.board;
    expect(board).toBeTruthy();
    expect(refs[`m:${news[0].id}`]?.board).toBe(board);
    const sidebarAfter = await boardUnreadCounts(db as any, owner);
    expect(sidebarAfter[board!]! - sidebarBefore[board!]!).toBe(1);
    // Texted the final time once; the earlier step is answered by it, the old draft no longer goes out, and the card is done.
    expect(confirmations(c.phone)).toBe(1);
    expect(texts.filter(text => text.to === c.phone)[0].content).toMatch(/1:30/);
    const [after] = await visible(first.sessionId);
    expect(after.items.filter(item => !item.completedBy)).toEqual([]);
    expect(after).toMatchObject({ status: "done", completedBy: { id: "maya-ai", name: "Maya" } });
    const draftAfter = JSON.parse(rows(await pool.query("SELECT metadata FROM ops_chat_messages WHERE id = ?", [draftId]))[0].metadata).cardSend;
    expect(draftAfter.state).toBe("replaced");

    // When Maya comes back to the card about it, that message says how it ended, in her words (it already counted).
    const { finishCardNews } = await import("./cardUpdates");
    await finishCardNews(db, card.id, Date.now() - 60_000, "Cora changed it again to 1:30 PM. It's moved and she has the new time.");
    expect(rows(await pool.query("SELECT body FROM ops_chat_messages WHERE id = ?", [news[0].id]))[0].body).toBe("Cora changed it again to 1:30 PM. It's moved and she has the new time.");
    expect(await onBoard()).toBe(boardBefore + 1);
    // The same later text read again posts nothing more; its second change ("…:change-2") shares the message.
    const { announceCardNews } = await import("./cardUpdates");
    for (const key of ["later:abc", "later:abc", "later:abc:change-2"]) await db.transaction(async (tx: any) => announceCardNews(tx, after, { key, text: "Also the fridge" }));
    expect(rows(await pool.query("SELECT COUNT(*) AS n FROM ops_chat_messages WHERE activeDedupKey LIKE ?", [`card-news:${card.id}:%`]))[0].n).toBe(2);
  });
});

/** A weekly LeadFlow booking: two past visits, then visits 5, 12 and 19 days from now at 10:00. */
async function weeklyCustomer() {
  const phone = newPhone(), next = addDays(getEasternBusinessDate(), 5), first = addDays(next, -14), now = new Date(), n = ++seq;
  const snapshot: any = createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: "standard", bedrooms: 2, bathrooms: 1, homeType: "House",
    condition: 5, maidCount: 1, hourCount: 1, extras: [], recurrence: "weekly" } as any);
  const firstCents = snapshot.breakdown.firstCleaningTotalCents, futureCents = snapshot.breakdown.futureVisitTotalCents;
  const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-MW${Date.now()}${n}`, idempotencyKey: `00000000-0000-4000-9100-${String(Date.now()).slice(-8)}${String(n).padStart(4, "0")}`,
    commandHash: "d".repeat(64), source: "public", status: "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "not_started",
    customerName: "Nora Fictional", customerPhone: phone, customerEmail: "nora@example.invalid", serviceId: "standard", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: "14 Test Ave", requestedLocalDate: first, requestedLocalTime: "10:00",
    requestedTimeZone: "America/New_York", requestedStartAt: businessLocalDateTimeToUtcMs(first, "10:00", "America/New_York"), recurrence: "weekly",
    pricingVersion: "public-book-v2", firstCleaningTotalCents: firstCents, futureVisitTotalCents: futureCents, priceSnapshot: snapshot, createdAt: now, updatedAt: now });
  const b = Number((inserted as any).insertId);
  const team = rows(await pool.query("SELECT id, name FROM scheduling_teams WHERE name = 'Equipo Multi (Fictional)'"))[0];
  await db.insert(bookingAssignments).values({ bookingId: b, teamId: team.id, teamName: team.name, status: "assigned", assignedAt: now, createdAt: now, updatedAt: now });
  await db.insert(bookingSeries).values({ bookingId: b, status: "intent_pending", frequency: "weekly", anchorLocalDate: first, anchorLocalTime: "10:00", timeZone: "America/New_York",
    firstCleaningTotalCents: firstCents, futureVisitTotalCents: futureCents, createdAt: now, updatedAt: now } as any);
  const job = async (date: string, extra: Record<string, unknown>) => Number(((await db.insert(leadflowJobs).values({ origin: LEADFLOW_JOB_ORIGIN_RECURRENCE, bookingId: b, jobDate: date,
    serviceDateTime: iso(date, "10:00"), customerName: "Nora Fictional", customerPhone: phone, customerEmail: "nora@example.invalid", jobAddress: "14 Test Ave", serviceName: "Standard cleaning",
    bedrooms: 2, bathrooms: 1, extras: "[]", frequency: nativeBookingFrequency("weekly"), bookingStatus: "assigned", teamName: team.name, teamId: team.id, jobTotalCents: futureCents,
    nextOccurrenceCreatedAt: now, ...extra } as any))[0] as any).insertId);
  const jobs = { past1: await job(first, { origin: NATIVE_BOOKING_OPERATIONAL_ORIGIN, bookingStatus: "completed", jobTotalCents: firstCents }),
    past2: await job(addDays(first, 7), { bookingStatus: "completed" }), next: await job(next, {}), next2: await job(addDays(next, 7), {}),
    next3: await job(addDays(next, 14), { nextOccurrenceCreatedAt: null }) };
  return { phone, b, jobs, next, next2: addDays(next, 7) };
}
