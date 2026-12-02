// Several booking changes in one customer text (owner-approved 2026-12-02), against a REAL local throwaway TiDB with
// invented data: the real reply service, task store, booking-change steps and autopilot. Instinct's answer is given in the
// API-enforced shape and read with the real reader. Settings and the text service are fakes; nothing is sent anywhere.
// Runs only when BOOKING_ACTIONS_TEST_DB points at 127.0.0.1; skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq, sql } from "drizzle-orm";
import { bookingAssignments, bookings, cleanerProfiles, leadflowJobs, schedulingTeams } from "../../drizzle/schema";
import { createPublicBookingPriceSnapshot } from "../../shared/publicBookingPricing";
import { getEasternBusinessDate } from "../leadflowJobsService";
import { NATIVE_BOOKING_OPERATIONAL_ORIGIN, nativeBookingFrequency } from "../bookingLifecycleService";
import { businessLocalDateTimeToUtcMs } from "../utils/businessTime";
import { createClaudeCustomerSmsService, type CustomerSmsInput } from "./claudeCustomerSms";
import { createClaudeCustomerTasksStore } from "./claudeCustomerTasksStore";
import { createAlternativeSessionReader } from "./claudeSmsAlternativeSessionRead";
import { runBookingAutopilotInBackground, type AutopilotDeps } from "./bookingAutopilot";
import { fromStructuredAnswer } from "./structuredAnswer";
import * as actions from "./claudeBookingActions";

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

  it("\"Move it to two days later and add inside fridge\": two tasks, extras first then the move, both done, verified and confirmed from the actual results", async () => {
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

    // Two tasks: the main one keeps the move; the fridge change has its own task and checklist item.
    const tasks = rows(await pool.query("SELECT id, metadata, activeDedupKey FROM ops_chat_messages WHERE quickAction = 'claude_customer_task' AND sessionId = ? ORDER BY id", [sessionId]))
      .map(row => ({ id: Number(row.id), key: row.activeDedupKey, task: (typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata).task }));
    expect(tasks.map(t => t.task.items.map((item: any) => item.title))).toEqual([[`Move the ${c.date} cleaning to ${newDate}`], ["Add inside fridge"]]);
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
  });
});
