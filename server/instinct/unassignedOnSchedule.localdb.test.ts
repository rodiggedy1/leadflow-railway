// Every booking on the schedule from the moment it is booked, team or not (owner-approved 2026-12-01), and the AI changing
// those bookings. A REAL local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1), the real booking and booking-change
// code, FAKE settings and text service (nothing is sent anywhere). Invented data only. Skipped unless the local DB is set.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { appSettings, bookingAssignments, bookings, cleanerProfiles, leadflowJobs, schedulingTeams } from "../../drizzle/schema";
import { createCanonicalBookingInput, createCanonicalPricingInput, type CanonicalBookingDraft } from "../../shared/canonicalBooking";
import { calculatePublicBookingPrice, PUBLIC_BOOKING_PRICING_VERSION } from "../../shared/publicBookingPricing";
import { createBookingArrivalPreference } from "../../shared/bookingArrival";
import { TEAM_TEXT_NOT_TODAY_NOTE } from "../../shared/claudeBookingActions";
import { buildPreparedCanonicalBooking } from "../bookingsService";
import { persistCanonicalBooking } from "../canonicalBookingPersistence";
import { placeNativeBookingOnSchedule, syncNativeBookingOperationalProjection } from "../bookingLifecycleService";
import { placeBookedBookingOnSchedule } from "../bookingSchedulePlacement";
import { listUnscheduledBookings, placeUnscheduledBookings, UNSCHEDULED_PLACEMENT_SETTING } from "../unscheduledBookingsService";
import { getEasternBusinessDate } from "../leadflowJobsService";
import { createClaudeCustomerTaskPersistence } from "./claudeCustomerTasksStore";
import * as actions from "./claudeBookingActions";
import { runBookingAutopilot, type AutopilotDeps } from "./bookingAutopilot";

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, seq = 0, team = 0;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = () => getEasternBusinessDate();
const uuid = () => `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(++seq).padStart(4, "0")}`;
const ALL_ON: Record<string, string> = { autoBookingActions: "true", autoBookingReschedule: "true", autoBookingRescheduleSeries: "true", autoBookingCancel: "true", autoBookingSkip: "true", autoBookingInstructions: "true" };
function fakes(settings: Record<string, string> = ALL_ON) {
  const texts: Array<{ to: string; content: string; fromNumberId?: string }> = [];
  const deps: AutopilotDeps = { readSetting: async key => settings[key] ?? "false", sendSms: async input => { texts.push(input); return { success: true, messageId: `MSG-${++seq}` }; },
    cleanerJobLink: async (profileId, jobId) => `https://portal.example.invalid/c?t=${profileId}&job=leadflow%3A${jobId}` };
  return { texts, deps };
}

/** A booking made in LeadFlow exactly as New booking / Book again make it, with no team. */
async function booked(options: { frequency?: CanonicalBookingDraft["frequency"]; inDays?: number; status?: "needs_attention" | "pending_payment"; staff?: boolean; source?: string } = {}) {
  const n = ++seq, phone = `+1302557${String(n).padStart(4, "0")}`;
  const draft: CanonicalBookingDraft = { serviceId: "standard", pricingMode: "home", bedrooms: 1, bathrooms: 1, homeType: "Apartment", maidCount: 1, hourCount: 1, condition: 5,
    frequency: options.frequency ?? "one-time", extras: {}, customerName: `Fictional Unassigned ${n}`, customerPhone: phone, customerEmail: `unassigned${n}@example.invalid`,
    address: `${n} Canyon Test Dr, Columbia, MD`, requestedLocalDate: addDays(today(), Math.max(options.inDays ?? 6, 1)), requestedLocalTime: "08:30", specialRequestNotes: ["Access: I'll be at home"],
    arrivalPreference: createBookingArrivalPreference("exact", undefined, "08:30") };
  const pricing = createCanonicalPricingInput(draft), key = uuid();
  const { idempotencyKey: _k, ...canonical } = createCanonicalBookingInput(draft, { idempotencyKey: key, surface: "popup", acceptedPricingVersion: PUBLIC_BOOKING_PRICING_VERSION,
    acceptedTotalCents: calculatePublicBookingPrice(pricing).firstCleaningTotalCents });
  const built = buildPreparedCanonicalBooking({ ...canonical, idempotencyKey: key, pricing: { ...pricing, extras: [...pricing.extras], arrivalPreference: draft.arrivalPreference } } as never,
    { nowMs: Date.now(), timeZone: "America/New_York" });
  if (built.type !== "ready") throw new Error("not ready");
  const staff = options.staff ?? true;
  const { bookingId } = await persistCanonicalBooking(db, { ...built.prepared, requestedLocalDate: draft.requestedLocalDate } as never, { paymentMethod: "card", funnelSource: "internal", bookingSource: (options.source ?? "popup") as never,
    funnelStage: options.status === "pending_payment" ? "payment_incomplete" : "booked", initialBookingStatus: options.status ?? "needs_attention",
    ...(staff ? { bookedByAgentId: 1, bookedByAgentName: "Owner" } : {}), companyNotes: null } as never);
  // An older booking whose date has passed (made before that date).
  if ((options.inDays ?? 6) < 1) await db.update(bookings).set({ requestedLocalDate: addDays(today(), options.inDays!) }).where(eq(bookings.id, bookingId));
  return { bookingId, phone, date: (options.inDays ?? 6) < 1 ? addDays(today(), options.inDays!) : draft.requestedLocalDate };
}
const visits = async (bookingId: number) => db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, bookingId));
const bookingOf = async (bookingId: number) => (await db.select().from(bookings).where(eq(bookings.id, bookingId)))[0];
async function request(phone: string, inbound: string, proposal: Record<string, unknown>) {
  const n = ++seq, messageId = `UN-msg-${Date.now()}-${n}`, now = Date.now();
  const [session] = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, ?, ?)",
    [phone, "Rohan Fictional", JSON.stringify([{ role: "user", content: inbound, ts: now, opMsgId: messageId }])]) as any;
  const persistence = createClaudeCustomerTaskPersistence(), items = [{ title: "Booking change", evidenceQuote: inbound }];
  return db.transaction(async (tx: any) => {
    const id = await persistence.createTask(tx, { sessionId: Number(session.insertId), customerName: "Rohan Fictional", customerPhone: phone, sourceMessageId: messageId, sourceText: inbound,
      receivedAt: now, receivingPhoneNumberId: "PN-line-2", receivingPhoneNumber: "+13025550100" },
      { replyText: "We'll take care of it and confirm once it's done.", task: { title: "Booking change", items, bookingAction: proposal } }, `un-task:${now}:${n}`);
    await actions.attachProposedBookingAction(tx, { id: id!, items: [{ id: "item-1", evidenceQuote: inbound }] }, proposal, inbound);
    return id!;
  });
}

run("Every booking on the schedule, team or not, and the AI changing it (local TiDB, fake texts)", { timeout: 180_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool);
    for (const table of ["bookings", "booking_funnel_records", "booking_payment_profiles", "booking_series", "booking_assignments", "ops_chat_messages", "leadflow_jobs",
      "scheduling_teams", "cleaner_profiles", "conversation_sessions", "leadflow_booking_messages", "app_settings"]) await pool.query(`DELETE FROM \`${table}\``);
    team = Number(((await db.insert(schedulingTeams).values({ name: "Fictional Team U", launch27TeamId: 880901 } as any))[0] as any).insertId);
    await db.insert(cleanerProfiles).values([{ name: "Fictional Team U", phone: "+13025550911", language: "en", isActive: 1, launch27TeamId: 880901 }] as any);
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; });

  it("a booked booking with no team goes on the schedule as Unassigned on its date, time and price; once only", async () => {
    const b = await booked();
    expect(await visits(b.bookingId)).toHaveLength(0); // before: the old rule
    expect(await placeBookedBookingOnSchedule(b.bookingId)).toBe(true);
    const booking = await bookingOf(b.bookingId), [visit] = await visits(b.bookingId);
    expect(visit).toMatchObject({ origin: "native_booking", bookingStatus: "unassigned", teamId: null, teamName: null, jobDate: b.date, customerPhone: b.phone,
      jobTotalCents: booking.firstCleaningTotalCents, customerNotes: "Access: I'll be at home", launch27BookingId: null });
    expect(new Date(visit.serviceDateTime).toISOString()).toBe(new Date(booking.requestedStartAt).toISOString());
    expect(await placeBookedBookingOnSchedule(b.bookingId)).toBe(false);
    expect(await visits(b.bookingId)).toHaveLength(1);
  });

  it("assigning a team later fills in the team on the same appointment (no duplicate)", async () => {
    const b = await booked();
    await placeBookedBookingOnSchedule(b.bookingId);
    const [before] = await visits(b.bookingId);
    await db.insert(bookingAssignments).values({ bookingId: b.bookingId, teamId: team, teamName: "Fictional Team U", status: "assigned", assignedAt: new Date(), createdAt: new Date(), updatedAt: new Date() });
    await db.transaction(async (tx: any) => syncNativeBookingOperationalProjection(tx, await bookingOf(b.bookingId), { teamId: team, teamName: "Fictional Team U" }));
    const after = await visits(b.bookingId);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: before.id, bookingStatus: "assigned", teamId: team, teamName: "Fictional Team U", jobDate: b.date });
  });

  it("a team already assigned before the booking reached the schedule: it goes on with that team", async () => {
    const b = await booked();
    await db.insert(bookingAssignments).values({ bookingId: b.bookingId, teamId: team, teamName: "Fictional Team U", status: "assigned", assignedAt: new Date(), createdAt: new Date(), updatedAt: new Date() });
    expect(await placeBookedBookingOnSchedule(b.bookingId)).toBe(true);
    expect(await visits(b.bookingId)).toEqual([expect.objectContaining({ bookingStatus: "assigned", teamId: team })]);
  });

  it("which bookings go on: staff bookings (also while waiting for the card) yes; a website booking still at the payment step, a Launch27 migration, a past date, a cancelled booking no", async () => {
    const staffWaiting = await booked({ status: "pending_payment", staff: true });
    const publicUnpaid = await booked({ status: "pending_payment", staff: false });
    const migration = await booked({ source: "launch27_migration" });
    const past = await booked({ inDays: -2 });
    const cancelled = await booked();
    await db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, cancelled.bookingId));
    expect(await placeBookedBookingOnSchedule(staffWaiting.bookingId)).toBe(true);
    for (const b of [publicUnpaid, migration, past, cancelled]) { expect(await placeBookedBookingOnSchedule(b.bookingId)).toBe(false); expect(await visits(b.bookingId)).toHaveLength(0); }
    // The website booking goes on as soon as the customer finishes the payment step (it is booked then).
    await db.update(bookings).set({ status: "needs_attention" }).where(eq(bookings.id, publicUnpaid.bookingId));
    expect(await placeBookedBookingOnSchedule(publicUnpaid.bookingId)).toBe(true);
  });

  it("staff editing an Unassigned booking keeps the existing rule (status only); assigning the team brings the booking's current details", async () => {
    const b = await booked();
    await placeBookedBookingOnSchedule(b.bookingId);
    const [placed] = await visits(b.bookingId);
    await db.update(bookings).set({ firstCleaningTotalCents: 15500, companyNotes: "Side door (test)" }).where(eq(bookings.id, b.bookingId));
    await db.transaction(async (tx: any) => syncNativeBookingOperationalProjection(tx, await bookingOf(b.bookingId), null));
    expect((await visits(b.bookingId))[0]).toMatchObject({ id: placed.id, bookingStatus: "unassigned", jobTotalCents: placed.jobTotalCents });
    await db.insert(bookingAssignments).values({ bookingId: b.bookingId, teamId: team, teamName: "Fictional Team U", status: "assigned", assignedAt: new Date(), createdAt: new Date(), updatedAt: new Date() });
    await db.transaction(async (tx: any) => syncNativeBookingOperationalProjection(tx, await bookingOf(b.bookingId), { teamId: team, teamName: "Fictional Team U" }));
    expect(await visits(b.bookingId)).toEqual([expect.objectContaining({ id: placed.id, bookingStatus: "assigned", jobTotalCents: 15500, customerNotes: "Access: I'll be at home\nSide door (test)" })]);
  });

  it("the AI sees the appointment and the card never says Launch27: the customer's LeadFlow booking is LeadFlow's", async () => {
    const b = await booked();
    // Even before it is on the schedule, the booking system is LeadFlow (not "check Launch27").
    const quote = "Yes, that is correct and you can move to 830 am";
    const early = await request(b.phone, quote, { type: "reschedule_visit", visitDate: b.date, newDate: addDays(b.date, 1), newTime: "08:30", evidenceQuote: quote });
    expect(await actions.taskBookingSource(db, early)).toEqual({ source: "native", launch27BookingIds: [] });
    expect((await actions.getBookingActionView(db, early))!.assessment!.manualReasons).toEqual(["This booking isn't on the schedule yet. Handle it manually."]);
    await placeBookedBookingOnSchedule(b.bookingId);
    expect((await actions.upcomingVisits(db, b.phone)).map(visit => ({ date: visit.date, time: visit.time, teamName: visit.teamName }))).toEqual([{ date: b.date, time: "08:30", teamName: null }]);
    expect(await actions.taskBookingSource(db, early)).toEqual({ source: "native", launch27BookingIds: [] });
  });

  it("RESCHEDULE without a team (the owner's case): moved by the AI, verified, customer confirmed; no team text; the booking's own date moves", async () => {
    const b = await booked();
    await placeBookedBookingOnSchedule(b.bookingId);
    const newDate = addDays(b.date, 1), quote = "Yes, that is correct and you can move to 830 am";
    const id = await request(b.phone, quote, { type: "reschedule_visit", visitDate: b.date, newDate, newTime: "08:30", evidenceQuote: quote });
    expect((await actions.getBookingActionView(db, id))!.assessment).toMatchObject({ executable: true, manualReasons: [] });
    const f = fakes();
    expect(await runBookingAutopilot(db, id, f.deps)).toBe("resolved");
    const [visit] = await visits(b.bookingId);
    expect(visit).toMatchObject({ jobDate: newDate, bookingStatus: "unassigned", teamId: null });
    expect((await bookingOf(b.bookingId)).requestedLocalDate).toBe(newDate);
    expect(f.texts).toEqual([{ to: b.phone, content: expect.stringMatching(/^Hi Rohan, you're all set! Your cleaning has been moved to .+, with your arrival window of 8:30 AM–10:30 AM\. – Maids in Black$/), fromNumberId: "PN-line-2" }]);
    const record = (await actions.getBookingActionView(db, id))!.record;
    expect(record).toMatchObject({ status: "closed", confirmation: { status: "sent" }, autopilot: { outcome: "resolved", remaining: [] } });
    expect(record.teamNotice).toBeUndefined();
  });

  it("RESCHEDULE without a team, recurring booking, one appointment: that visit moves, the schedule keeps its rhythm, no team text", async () => {
    const b = await booked({ frequency: "biweekly" });
    await placeBookedBookingOnSchedule(b.bookingId);
    const newDate = addDays(b.date, 1), quote = "can you move just this one to the next day at 8:30";
    const id = await request(b.phone, quote, { type: "reschedule_visit", visitDate: b.date, newDate, newTime: "08:30", evidenceQuote: quote, scope: "visit" });
    const f = fakes();
    expect(await runBookingAutopilot(db, id, f.deps)).toBe("resolved");
    const rows = (await visits(b.bookingId)).filter((row: any) => !["cancelled", "rescheduled"].includes(row.bookingStatus)).map((row: any) => [row.jobDate, row.bookingStatus]).sort();
    expect(rows).toEqual([[newDate, "unassigned"], [addDays(b.date, 14), "unassigned"]]);
    expect((await actions.getBookingActionView(db, id))!.record.teamNotice).toBeUndefined();
    expect(f.texts.map(text => text.to)).toEqual([b.phone]);
  });

  it("CANCEL without a team (one-time booking): cancelled by the AI, the appointment and booking are cancelled, customer confirmed", async () => {
    const b = await booked();
    await placeBookedBookingOnSchedule(b.bookingId);
    const quote = "Please cancel my cleaning";
    const id = await request(b.phone, quote, { type: "cancel_visit", visitDate: b.date, newDate: null, newTime: null, evidenceQuote: quote });
    const f = fakes();
    expect(await runBookingAutopilot(db, id, f.deps)).toBe("resolved");
    expect((await bookingOf(b.bookingId)).status).toBe("cancelled");
    expect((await visits(b.bookingId))[0].bookingStatus).toBe("cancelled");
    expect(f.texts).toHaveLength(1);
  });

  it("INSTRUCTIONS without a team: saved on the appointment, no team text (not a failure), customer confirmed, nothing left for staff", async () => {
    const b = await booked();
    await placeBookedBookingOnSchedule(b.bookingId);
    const quote = "Please use the side door";
    const id = await request(b.phone, quote, { type: "update_instructions", visitDate: b.date, newDate: null, newTime: null, evidenceQuote: quote, scope: "visit", instructions: "Use the side door" });
    const f = fakes();
    expect(await runBookingAutopilot(db, id, f.deps)).toBe("resolved");
    expect((await visits(b.bookingId))[0].customerNotes).toContain("Use the side door");
    const record = (await actions.getBookingActionView(db, id))!.record;
    expect(record.teamNotice).toBeUndefined();
    expect(record.autopilot).toMatchObject({ outcome: "resolved", remaining: [] });
    expect(f.texts.map(text => text.to)).toEqual([b.phone]); // the customer only
  });

  it("a booking WITH a team: texted about instructions for a cleaning today; a later day is saved for the portal, not texted (owner, 2026-12-02)", async () => {
    const withTeam = async (inDays?: number) => {
      const b = await booked(inDays === undefined ? {} : { inDays });
      await db.insert(bookingAssignments).values({ bookingId: b.bookingId, teamId: team, teamName: "Fictional Team U", status: "assigned", assignedAt: new Date(), createdAt: new Date(), updatedAt: new Date() });
      await placeBookedBookingOnSchedule(b.bookingId);
      return b;
    };
    const quote = "Please use the back door";
    const b = await withTeam(0);
    const id = await request(b.phone, quote, { type: "update_instructions", visitDate: b.date, newDate: null, newTime: null, evidenceQuote: quote, scope: "visit", instructions: "Use the back door" });
    const f = fakes();
    await runBookingAutopilot(db, id, f.deps);
    expect((await actions.getBookingActionView(db, id))!.record.teamNotice).toMatchObject({ status: "sent", teamName: "Fictional Team U" });
    expect(f.texts.map(text => text.to)).toEqual(expect.arrayContaining(["+13025550911", b.phone]));

    const later = await withTeam(); // six days ahead
    const laterId = await request(later.phone, quote, { type: "update_instructions", visitDate: later.date, newDate: null, newTime: null, evidenceQuote: quote, scope: "visit", instructions: "Use the back door" });
    const g = fakes();
    await runBookingAutopilot(db, laterId, g.deps);
    const saved = (await actions.getBookingActionView(db, laterId))!.record;
    expect(saved.teamNotice ?? null).toBeNull();
    expect(saved.autopilot).toMatchObject({ outcome: "resolved" });
    expect(saved.autopilot!.done).toContain(TEAM_TEXT_NOT_TODAY_NOTE);
    expect(g.texts.map(text => text.to)).not.toContain("+13025550911");
    expect((await visits(later.bookingId))[0].customerNotes).toContain("Use the back door");
  });

  it("one-time catch-up: lists only booked upcoming bookings without an appointment; puts the confirmed ones on; records the run; once only", async () => {
    await pool.query("DELETE FROM leadflow_jobs"); await pool.query("DELETE FROM bookings"); await pool.query("DELETE FROM booking_assignments");
    const a = await booked(), w = await booked({ status: "pending_payment" }), p = await booked({ status: "pending_payment", staff: false }), old = await booked({ inDays: -3 });
    const m = await booked({ source: "launch27_migration" }), scheduled = await booked();
    await placeBookedBookingOnSchedule(scheduled.bookingId);
    const list = await listUnscheduledBookings(db);
    expect(list.map(row => row.bookingId).sort()).toEqual([a.bookingId, w.bookingId].sort());
    expect(list[0]).toMatchObject({ customerName: expect.stringContaining("Fictional Unassigned"), time: "08:30", teamName: null });
    const result = await placeUnscheduledBookings(db, [a.bookingId, w.bookingId, p.bookingId], "Owner Test");
    expect(result.placed.map(row => row.bookingId).sort()).toEqual([a.bookingId, w.bookingId].sort());
    expect(result.skipped).toBe(1); // the website booking still at the payment step is never placed
    for (const b of [p, old, m]) expect(await visits(b.bookingId)).toHaveLength(0);
    expect(await listUnscheduledBookings(db)).toEqual([]);
    const [saved] = await db.select().from(appSettings).where(eq(appSettings.key, UNSCHEDULED_PLACEMENT_SETTING));
    expect(JSON.parse(saved.value)).toMatchObject({ by: "Owner Test", placed: expect.arrayContaining([expect.objectContaining({ bookingId: a.bookingId, jobId: expect.any(Number) })]) });
    expect((await placeUnscheduledBookings(db, [a.bookingId], "Owner Test")).placed).toEqual([]); // nothing twice
  });

  it("Schedule = Booking CRM (2026-12-30): a booking with no appointment shows on the Schedule's day until it is put on", async () => {
    const { readBookingsWithoutVisit } = await import("../scheduleBookingsWithoutVisit");
    const b = await booked(), waiting = await booked({ status: "pending_payment", staff: false }), onIt = await booked();
    await placeBookedBookingOnSchedule(onIt.bookingId);
    const listed = await readBookingsWithoutVisit(db, b.date);
    expect(listed.map(row => row.bookingId)).toEqual(expect.arrayContaining([b.bookingId, waiting.bookingId]));
    expect(listed.map(row => row.bookingId)).not.toContain(onIt.bookingId); // already on the schedule: shown as its appointment
    expect(listed.find(row => row.bookingId === b.bookingId)).toMatchObject({ placeable: true, time: "08:30" });
    expect(listed.find(row => row.bookingId === waiting.bookingId)).toMatchObject({ placeable: false, status: "pending_payment" });
    expect((await placeUnscheduledBookings(db, [b.bookingId], "Owner Test")).placed).toHaveLength(1); // Put on schedule
    expect((await readBookingsWithoutVisit(db, b.date)).map(row => row.bookingId)).not.toContain(b.bookingId);
    const [visit] = await visits(b.bookingId);
    expect(visit.jobDate).toBe(b.date);
  });

  it("inside a transaction: placement is re-checked and never adds a second appointment", async () => {
    const b = await booked();
    const both = await Promise.all([placeBookedBookingOnSchedule(b.bookingId), placeBookedBookingOnSchedule(b.bookingId)]);
    const rows = await visits(b.bookingId);
    expect(both.filter(Boolean)).toHaveLength(1);
    expect(rows).toHaveLength(1);
    expect(await db.transaction((tx: any) => placeNativeBookingOnSchedule(tx, b.bookingId))).toBe(false);
  });
});
