// Book again by text (owner-approved 2026-12-01) against a REAL local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1),
// with the real booking, Book again and booking-change code, and FAKE settings and text service for the AI's own texts.
// Invented customers only. Nothing is charged: there is no Stripe here and the card ids are fictional.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { bookingAssignments, bookingPaymentProfiles, bookings, leadflowJobs, opsChatMessages, schedulingTeams, teamDayUnavailability } from "../../drizzle/schema";
import { createCanonicalBookingInput, createCanonicalPricingInput, type CanonicalBookingDraft } from "../../shared/canonicalBooking";
import { calculatePublicBookingPrice, PUBLIC_BOOKING_PRICING_VERSION } from "../../shared/publicBookingPricing";
import { createBookingArrivalPreference } from "../../shared/bookingArrival";
import { AUTOPILOT_SWITCH_KEYS, autopilotSettingDefault } from "../../shared/claudeBookingActions";
import { buildPreparedCanonicalBooking } from "../bookingsService";
import { persistCanonicalBooking } from "../canonicalBookingPersistence";
import { placeBookedBookingOnSchedule } from "../bookingSchedulePlacement";
import { getEasternBusinessDate } from "../leadflowJobsService";
import { businessLocalDateTimeToUtcMs } from "../utils/businessTime";
import { createClaudeCustomerTaskPersistence } from "./claudeCustomerTasksStore";
import * as actions from "./claudeBookingActions";
import { runBookingAutopilot, type AutopilotDeps } from "./bookingAutopilot";
import { BOOK_AGAIN_CONFIRMATION_NOTE } from "./claudeBookingActions";

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, seq = 0, team = 0;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = () => getEasternBusinessDate();
const uuid = () => `00000000-0000-4000-8000-${String(Date.now()).slice(-8)}${String(++seq).padStart(4, "0")}`;
// Every switch as the owner set them: master on, book again on (its default); the others don't matter here.
const ON: Record<string, string> = { autoBookingActions: "true", autoBookingBookAgain: "true" };
function fakes(settings: Record<string, string> = ON) {
  const texts: Array<{ to: string; content: string }> = [];
  const deps: AutopilotDeps = { readSetting: async key => settings[key] ?? autopilotSettingDefault(key), sendSms: async input => { texts.push(input); return { success: true, messageId: `M-${++seq}` }; },
    cleanerJobLink: async () => "https://portal.example.invalid/x" };
  return { texts, deps };
}

/** A returning customer: their earlier LeadFlow booking (one-time by default) with a completed cleaning at $180, a saved
 * card (fictional) and a team. */
async function customer(options: { frequency?: CanonicalBookingDraft["frequency"]; card?: boolean; team?: boolean; upcoming?: boolean } = {}) {
  const n = ++seq, phone = `+1302558${String(n).padStart(4, "0")}`;
  const draft: CanonicalBookingDraft = { serviceId: "deep", pricingMode: "home", bedrooms: 3, bathrooms: 2, homeType: "House", maidCount: 1, hourCount: 1, condition: 6,
    frequency: options.frequency ?? "one-time", extras: { "inside-fridge": 1 }, customerName: `Fictional Again ${n}`, customerPhone: phone, customerEmail: `ba${n}@example.invalid`,
    address: `${n} Repeat Rd, Columbia, MD`, requestedLocalDate: addDays(today(), 3), requestedLocalTime: "10:30", specialRequestNotes: ["Gate code 1234 (test)"],
    arrivalPreference: createBookingArrivalPreference("exact", undefined, "10:30") };
  const pricing = createCanonicalPricingInput(draft), key = uuid();
  const { idempotencyKey: _k, ...canonical } = createCanonicalBookingInput(draft, { idempotencyKey: key, surface: "popup", acceptedPricingVersion: PUBLIC_BOOKING_PRICING_VERSION,
    acceptedTotalCents: calculatePublicBookingPrice(pricing).firstCleaningTotalCents });
  const built = buildPreparedCanonicalBooking({ ...canonical, idempotencyKey: key, pricing: { ...pricing, extras: [...pricing.extras], arrivalPreference: draft.arrivalPreference } } as never,
    { nowMs: Date.now(), timeZone: "America/New_York" });
  if (built.type !== "ready") throw new Error("not ready");
  const { bookingId } = await persistCanonicalBooking(db, built.prepared, { paymentMethod: "card", funnelSource: "internal", bookingSource: "popup", funnelStage: "booked",
    initialBookingStatus: "needs_attention", bookedByAgentId: 1, bookedByAgentName: "Owner", companyNotes: "Alarm 9876 (test)" });
  // The cleaning they had: three weeks ago, completed, at $180 (the price their last cleaning had).
  const past = addDays(today(), -21);
  await db.update(bookings).set({ homeType: "House", requestedLocalDate: past, status: "completed" }).where(eq(bookings.id, bookingId));
  await db.insert(leadflowJobs).values({ origin: "native_booking", bookingId, jobDate: past, serviceDateTime: new Date(businessLocalDateTimeToUtcMs(past, "10:30", "America/New_York")).toISOString(),
    customerName: draft.customerName, customerPhone: phone, jobAddress: draft.address, serviceName: "Deep Cleaning", bookingStatus: "completed", teamId: options.team === false ? null : team,
    teamName: options.team === false ? null : "Fictional Team BA", jobTotalCents: 18000 } as any);
  if (options.upcoming) await db.insert(leadflowJobs).values({ origin: "leadflow_recurrence", bookingId, jobDate: addDays(today(), 10), serviceDateTime: new Date(businessLocalDateTimeToUtcMs(addDays(today(), 10), "10:30", "America/New_York")).toISOString(),
    customerName: draft.customerName, customerPhone: phone, jobAddress: draft.address, serviceName: "Deep Cleaning", bookingStatus: "assigned", teamId: team, teamName: "Fictional Team BA", jobTotalCents: 18000 } as any);
  if (options.frequency && options.frequency !== "one-time") await db.update(bookings).set({ status: "needs_attention" }).where(eq(bookings.id, bookingId));
  if (options.card !== false) await db.update(bookingPaymentProfiles).set({ paymentStatus: "card_on_file", stripeCustomerId: `cus_test${n}`, stripePaymentMethodId: `pm_test${n}`,
    cardBrand: "visa", cardLast4: "4242", cardExpMonth: 12, cardExpYear: 2030, consentVersion: "v-test", consentText: "I authorize (test)", consentAcceptedAt: 1_700_000_000_000 })
    .where(eq(bookingPaymentProfiles.bookingId, bookingId));
  if (options.team !== false) await db.insert(bookingAssignments).values({ bookingId, teamId: team, teamName: "Fictional Team BA", status: "assigned", assignedAt: new Date(), createdAt: new Date(), updatedAt: new Date() });
  return { bookingId, phone, name: draft.customerName };
}
async function text(phone: string, name: string, inbound: string, proposal: Record<string, unknown> | null) {
  const n = ++seq, messageId = `BA-msg-${Date.now()}-${n}`, now = Date.now();
  const [session] = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory) VALUES (?, ?, ?)",
    [phone, name, JSON.stringify([{ role: "user", content: inbound, ts: now, opMsgId: messageId }])]) as any;
  const persistence = createClaudeCustomerTaskPersistence(), items = [{ title: "Book again", evidenceQuote: inbound }];
  return db.transaction(async (tx: any) => {
    const id = await persistence.createTask(tx, { sessionId: Number(session.insertId), customerName: name, customerPhone: phone, sourceMessageId: messageId, sourceText: inbound,
      receivedAt: now, receivingPhoneNumberId: "PN-line-2", receivingPhoneNumber: "+13025550100" },
      { replyText: "Of course! I'll get that set up and confirm shortly.", task: { title: "Book again", items, bookingAction: proposal } }, `ba-task:${now}:${n}`);
    const attached = await actions.attachProposedBookingAction(tx, { id: id!, items: [{ id: "item-1", evidenceQuote: inbound }] }, proposal, inbound);
    return { id: id!, attached };
  });
}
const ask = (date: string, quote: string, time: string | null = null) => ({ type: "book_again", visitDate: date, newDate: null, newTime: time, evidenceQuote: quote });
const bookingsOf = async (phone: string) => db.select().from(bookings).where(eq(bookings.customerPhone, phone));
const view = async (id: number) => (await actions.getBookingActionView(db, id))!;

run("Book again by text on a real local TiDB (fake AI texts; nothing charged)", { timeout: 180_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool);
    for (const table of ["bookings", "booking_funnel_records", "booking_payment_profiles", "booking_series", "booking_assignments", "ops_chat_messages", "leadflow_jobs",
      "scheduling_teams", "cleaner_profiles", "conversation_sessions", "stripe_customers", "team_day_unavailability", "app_settings"]) await pool.query(`DELETE FROM \`${table}\``);
    team = Number(((await db.insert(schedulingTeams).values({ name: "Fictional Team BA", launch27TeamId: 880951 } as any))[0] as any).insertId);
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; });

  // Owner, 2026-12-01: every switch is on unless staff turned it off.
  it("the switch is on from the start, like every other switch", () => {
    expect(AUTOPILOT_SWITCH_KEYS).toContain("autoBookingBookAgain");
    for (const key of AUTOPILOT_SWITCH_KEYS) expect(autopilotSettingDefault(key)).toBe("true");
  });

  it("“I'd like to book again next Friday”: booked by itself as a one-time copy at their last price, card attached, same team, on the schedule; no second text", async () => {
    const c = await customer(), date = addDays(today(), 9), quote = "I'd like to book again for next Friday";
    const { id, attached } = await text(c.phone, c.name, quote, ask(date, quote));
    expect(attached).toBe(true);
    const preview = (await view(id)).assessment!;
    expect(preview).toMatchObject({ executable: true, manualReasons: [], bookAgain: { sourceBookingId: c.bookingId, date, time: "10:30", priceCents: 18000,
      card: { brand: "visa", last4: "4242" }, team: { id: team, name: "Fictional Team BA" }, bedrooms: 3, bathrooms: 2 } });
    const f = fakes();
    expect(await runBookingAutopilot(db, id, f.deps)).toBe("resolved");
    const made = (await bookingsOf(c.phone)).find((row: any) => row.id !== c.bookingId);
    expect(made).toMatchObject({ requestedLocalDate: date, requestedLocalTime: "10:30", recurrence: "one-time", status: "needs_attention", paymentStatus: "card_on_file",
      firstCleaningTotalCents: 18000, bedrooms: 3, bathrooms: 2, address: expect.stringContaining("Repeat Rd"), assignmentStatus: "assigned" });
    expect(made.extras.map((extra: any) => extra.id)).toEqual(["inside-fridge"]);
    const [profile] = await db.select().from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, made.id));
    expect(profile).toMatchObject({ paymentStatus: "card_on_file", stripePaymentMethodId: expect.stringMatching(/^pm_test/), cardLast4: "4242", stripeSetupIntentId: null });
    expect(await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, made.id))).toEqual([expect.objectContaining({ jobDate: date, bookingStatus: "assigned", teamId: team, jobTotalCents: 18000 })]);
    const record = (await view(id)).record;
    expect(record).toMatchObject({ status: "closed", verification: { outcome: "verified" }, confirmation: { status: "skipped", text: BOOK_AGAIN_CONFIRMATION_NOTE },
      execution: { bookingId: made.id, publicBookingNumber: made.publicBookingNumber, bookAgain: { sourceBookingId: c.bookingId, priceCents: 18000, teamName: "Fictional Team BA", teamNote: null } },
      autopilot: { outcome: "resolved", remaining: [] } });
    expect(record.autopilot!.done.join(" ")).toMatch(/Booked again: MIB-.+ one-time cleaning .+ copied from .+ \$180\.00 · visa •••• 4242 attached \(nothing charged\) · Fictional Team BA\..*Verified.*usual booking confirmation/);
    expect(f.texts).toEqual([]); // the AI sends no second text: the customer gets the usual booking confirmation
    const notes = (await db.select().from(opsChatMessages).where(eq(opsChatMessages.channel, "booking_notes"))).map((row: any) => JSON.parse(row.metadata)).filter((note: any) => note.bookingId === made.id);
    expect(notes.map((note: any) => note.text)).toEqual([expect.stringMatching(/^Booked again from MIB-/)]);
    expect(await runBookingAutopilot(db, id, f.deps)).toBe("off"); // once only
    expect(await bookingsOf(c.phone)).toHaveLength(2);
  });

  it("with the customer's time: “...on the 20th at 2pm” → booked at 2:00 PM", async () => {
    const c = await customer(), date = addDays(today(), 12), quote = "can I book again on the 20th at 2pm";
    const { id } = await text(c.phone, c.name, quote, ask(date, quote, "14:00"));
    expect(await runBookingAutopilot(db, id, fakes().deps)).toBe("resolved");
    expect((await bookingsOf(c.phone)).find((row: any) => row.id !== c.bookingId)).toMatchObject({ requestedLocalDate: date, requestedLocalTime: "14:00" });
  });

  it("their team is off that day: booked as Unassigned, still handled (no team is normal for a new booking)", async () => {
    const c = await customer(), date = addDays(today(), 8), quote = "same as last time please, next Thursday";
    await db.insert(teamDayUnavailability).values({ teamId: team, date } as any);
    const { id } = await text(c.phone, c.name, quote, ask(date, quote));
    expect(await runBookingAutopilot(db, id, fakes().deps)).toBe("resolved");
    const made = (await bookingsOf(c.phone)).find((row: any) => row.id !== c.bookingId);
    expect(made.assignmentStatus).toBe("unassigned");
    expect(await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, made.id))).toEqual([expect.objectContaining({ jobDate: date, bookingStatus: "unassigned", teamId: null })]);
    const run = (await view(id)).record.autopilot!;
    expect(run.remaining).toEqual([]);
    expect(run.done).toContainEqual(expect.stringMatching(/^On the schedule as Unassigned \(Fictional Team BA is marked unavailable on .+\)\.$/));
  });

  it("no saved card: still booked (nothing to attach) and handled; the summary notes it (owner, 2026-12-01)", async () => {
    const c = await customer({ card: false }), date = addDays(today(), 6), quote = "I want to book again on Tuesday";
    const { id } = await text(c.phone, c.name, quote, ask(date, quote));
    expect((await view(id)).assessment!.warnings).toContain("No saved card: the booking is made without one. Send the card link.");
    expect(await runBookingAutopilot(db, id, fakes().deps)).toBe("resolved");
    const made = (await bookingsOf(c.phone)).find((row: any) => row.id !== c.bookingId);
    expect(made.paymentStatus).not.toBe("card_on_file");
    const run = (await view(id)).record.autopilot!;
    expect(run.remaining).toEqual([]);
    expect(run.done).toContain("Booked without a saved card (none on file).");
  });

  // Owner, 2026-12-30: "if a client asks to book it should just book". Today used to wait for a person's Approve.
  it("a cleaning for today is booked by itself, like any other day", async () => {
    const c = await customer(), quote = "can you book a job for me today, you have all the information already";
    const { id } = await text(c.phone, c.name, quote, ask(today(), quote, "23:45"));
    expect((await view(id)).assessment!).toMatchObject({ executable: true, manualReasons: [], bookAgain: { date: today(), time: "23:45" } });
    expect(await runBookingAutopilot(db, id, fakes().deps)).toBe("resolved");
    expect((await bookingsOf(c.phone)).find((row: any) => row.id !== c.bookingId)).toMatchObject({ requestedLocalDate: today(), requestedLocalTime: "23:45", recurrence: "one-time" });
    expect((await view(id)).record).toMatchObject({ status: "closed", autopilot: { outcome: "resolved", remaining: [] } });
  });

  it("stays with staff, nothing booked: no LeadFlow booking under the number; a cleaning already that day; a time that is already over", async () => {
    const stranger = `+13025589${String(++seq).padStart(3, "0")}`, d = addDays(today(), 7), quote = "book again please";
    const none = await text(stranger, "Fictional Stranger", quote, ask(d, quote));
    const busy = await customer();
    await db.insert(leadflowJobs).values({ origin: "native_booking", bookingId: busy.bookingId, jobDate: d, serviceDateTime: new Date(businessLocalDateTimeToUtcMs(d, "10:30", "America/New_York")).toISOString(),
      customerName: busy.name, customerPhone: busy.phone, jobAddress: "x", serviceName: "Deep Cleaning", bookingStatus: "assigned", teamId: team, teamName: "Fictional Team BA", jobTotalCents: 18000 } as any);
    const twice = await text(busy.phone, busy.name, quote, ask(d, quote));
    const soon = await customer();
    const sameDay = await text(soon.phone, soon.name, quote, ask(today(), quote, "00:01"));
    const cases: Array<[{ id: number }, RegExp, string]> = [[none, /no earlier LeadFlow booking under this phone number/, stranger],
      [twice, /already have a cleaning on .+ second one/, busy.phone], [sameDay, /12:01 AM today has already passed\. Pick a new time\./, soon.phone]];
    for (const [task, reason, phone] of cases) {
      const before = (await bookingsOf(phone)).length;
      expect(await runBookingAutopilot(db, task.id, fakes().deps)).toBe("not_run");
      expect((await view(task.id)).record.autopilot!.remaining.join(" ")).toMatch(reason);
      expect((await bookingsOf(phone)).length).toBe(before);
    }
  });

  // Owner, 2026-12-07: "why can't Instinct book it": a regular schedule no longer holds "book again" for staff.
  it("a customer with a regular schedule: Instinct books the extra one-time cleaning itself; their schedule is untouched", async () => {
    const regular = await customer({ frequency: "biweekly", upcoming: true }), d = addDays(today(), 7), quote = "book again please";
    const { id } = await text(regular.phone, regular.name, quote, ask(d, quote));
    const preview = (await view(id)).assessment!;
    expect(preview).toMatchObject({ executable: true, manualReasons: [] });
    expect(preview.warnings.join(" ")).not.toMatch(/schedule|[Cc]hoose a team/);
    const jobsBefore = await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, regular.bookingId));
    expect(await runBookingAutopilot(db, id, fakes().deps)).toBe("resolved");
    const made = (await bookingsOf(regular.phone)).find((row: any) => row.id !== regular.bookingId);
    expect(made).toMatchObject({ requestedLocalDate: d, recurrence: "one-time" });
    expect(await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, regular.bookingId))).toEqual(jobsBefore);
  });

  it("switched off: nothing happens by itself; staff Approve on the card books it the same way (once, even if pressed twice at the same time)", async () => {
    const c = await customer(), date = addDays(today(), 11), quote = "I'd like to book again on the 15th";
    const { id } = await text(c.phone, c.name, quote, ask(date, quote));
    expect(await runBookingAutopilot(db, id, fakes({ autoBookingActions: "true", autoBookingBookAgain: "false" }).deps)).toBe("off");
    expect(await runBookingAutopilot(db, id, fakes({ autoBookingActions: "false" }).deps)).toBe("off");
    expect(await bookingsOf(c.phone)).toHaveLength(1);
    const ana = { id: "11", name: "Ana" }, revision = (await view(id)).record.revision;
    const both = await Promise.allSettled([1, 2].map(() => actions.executeBookingAction(db, id, { revision, jobId: c.bookingId, availabilityConfirmed: false }, ana)));
    expect(both.filter(result => result.status === "fulfilled" && result.value.executedNow)).toHaveLength(1);
    expect(await bookingsOf(c.phone)).toHaveLength(2);
    const verified = await actions.verifyBookingAction(db, id, ana);
    expect(verified).toMatchObject({ status: "closed", verification: { outcome: "verified" }, execution: { by: ana } });
    const made = (await bookingsOf(c.phone)).find((row: any) => row.id !== c.bookingId);
    expect(made.bookedByAgentId).toBe(11);
  });

  // Owner, 2026-12-01: a quote that isn't word for word in the message no longer drops the proposal; an invalid one still is.
  it("the proposal is kept even when its quote isn't word for word; an invalid proposal is still dropped", async () => {
    const c = await customer(), d = addDays(today(), 9);
    expect((await text(c.phone, c.name, "book again Friday", ask(d, "something else"))).attached).toBe(true);
    expect((await text(c.phone, c.name, "book again Friday", { type: "book_again", visitDate: "not-a-date", newDate: null, newTime: null, evidenceQuote: "book again Friday" })).attached).toBe(false);
  });

  it("a booking without a team copied later still goes on the schedule (Unassigned), so the card and AI can find it", async () => {
    const c = await customer({ team: false }), date = addDays(today(), 14), quote = "please book again on the 28th";
    const { id } = await text(c.phone, c.name, quote, ask(date, quote));
    expect((await view(id)).assessment!.warnings.join(" ")).not.toMatch(/[Cc]hoose a team|no team/); // no team is normal for a new booking (owner, 2026-12-07)
    expect(await runBookingAutopilot(db, id, fakes().deps)).toBe("resolved");
    expect((await view(id)).record.autopilot!.done).toContain("On the schedule as Unassigned.");
    const made = (await bookingsOf(c.phone)).find((row: any) => row.id !== c.bookingId);
    expect(await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, made.id))).toEqual([expect.objectContaining({ bookingStatus: "unassigned" })]);
    expect(await placeBookedBookingOnSchedule(made.id)).toBe(false); // already there, never twice
  });
});
