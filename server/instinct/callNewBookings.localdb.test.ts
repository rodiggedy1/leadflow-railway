// New bookings by phone (owner-approved 2026-12-03) against a REAL local throwaway TiDB: Madison's quote tool books with the
// REAL call quote store and the SMS booking function; a returning caller books again through the real after-call path with a
// SCRIPTED Claude answer. FAKE settings and text service: nothing is sent anywhere (office alerts are attempted offline with
// no keys and fail safely). Invented data only; the web address is a made-up test origin.
// Runs only when BOOKING_ACTIONS_TEST_DB points at 127.0.0.1; skipped otherwise.
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { bookingFunnelRecords, bookingPaymentProfiles, bookings, leadflowJobs, schedulingTeams, bookingAssignments } from "../../drizzle/schema";
import { createPublicBookingPriceSnapshot } from "../../shared/publicBookingPricing";
import { getEasternBusinessDate } from "../leadflowJobsService";
import { nativeBookingFrequency, NATIVE_BOOKING_OPERATIONAL_ORIGIN } from "../bookingLifecycleService";
import { businessLocalDateTimeToUtcMs } from "../utils/businessTime";
import { CALL_BOOKED_LINE, CALL_BOOKED_TEXT_PENDING_LINE, createCallBookingQuoteHandler } from "./callBookingQuoteApplication";
import { createCallBookingQuoteStore, hasSavedCallBookingQuote } from "./callBookingQuoteStore";
import { createClaudeCustomerCallsStore } from "./claudeCustomerCallsStore";
import { createClaudeCustomerCallGenerator, createClaudeCustomerCallService, type CustomerCallSource } from "./claudeCustomerCalls";
import { readCallCustomerRecords, withCallBookingChanges } from "./callBookingChanges";
import { SMS_BOOK_AGAIN_INSTRUCTIONS } from "./smsBookingQuoteGeneration";
import * as actions from "./claudeBookingActions";
import { runCallBookingAutopilot, type AutopilotDeps } from "./bookingAutopilot";

// The screens' refresh signal (owner, 2026-12-03): records which bookings were on the schedule at the moment it was sent.
const screens = vi.hoisted(() => ({ onSchedule: [] as Array<Promise<number[]>>, read: null as null | (() => Promise<number[]>) }));
vi.mock("../sseBroadcast", () => ({ broadcastOpsUpdate: (type: string) => { if (type === "booking_funnel_update" && screens.read) screens.onSchedule.push(screens.read()); } }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any, seq = 0, phoneSeq = 500, team = 0;
const ORIGIN = "https://booking.example.test";
const newPhone = () => `+1302558${String(++phoneSeq).padStart(4, "0")}`;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = () => getEasternBusinessDate();
const bookingOf = async (id: number) => (await db.select().from(bookings).where(eq(bookings.id, id)))[0];
const bookingCount = async () => (await db.select({ id: bookings.id }).from(bookings)).length;
const notesOf = async (id: number) => ((await pool.query("SELECT metadata FROM ops_chat_messages WHERE quickAction = 'booking_note' AND metadata LIKE ?", [`%"bookingId":${id},%`])) as any)[0]
  .map((row: any) => JSON.parse(row.metadata).text as string);

const args = (phone: string, time: string) => ({ customerName: "Rosa Prueba", customerPhone: phone, smsNumberConfirmed: true, customerNameConfirmed: true,
  city: "Testville", addressConfirmed: true, requestedLocalDate: addDays(today(), 10), requestedLocalTime: time, extrasConfirmed: true, notes: [],
  address: "45 Invented Lane, Testville, DE 19901",
  pricing: { pricingMode: "home", serviceId: "deep", bedrooms: 3, bathrooms: 2, homeType: "House", condition: 5, maidCount: 1, hourCount: 1, extras: [], recurrence: "one-time" } });

/** Madison's quote tool on one invented in-progress call, with the real store and a fake text service. */
function madison(callId: string, options: { book: boolean; sendOk?: boolean }) {
  const texts: Array<{ to: string; content: string }> = [], afterBooking: number[] = [];
  const handle = createCallBookingQuoteHandler({ assistantId: "customer-assistant", store: createCallBookingQuoteStore(db), senderNumberId: "synthetic-sender",
    publicOrigin: ORIGIN, nowMs: Date.now, onLinkCreated: () => {},
    send: async input => { texts.push(input as never); return options.sendOk === false ? { success: false } as never : { success: true, messageId: `MSG-${++seq}` } as never; },
    readCall: async () => ({ id: callId, type: "inboundPhoneCall", status: "in-progress", assistantId: "customer-assistant" }), isFieldManagementCall: async () => false,
    bookNewCleaning: async () => options.book,
    afterBooking: booking => { afterBooking.push(booking.bookingId); void import("./claudeCustomerSmsApplication").then(sms => sms.afterSmsQuoteBooking(booking)); } });
  return { texts, afterBooking, quote: (a: unknown) => handle({ callId, toolCallId: `tool-${++seq}`, name: "textBookingQuote", args: a }) };
}

run("New bookings by phone on a real local TiDB (fake settings and text service)", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url! }); db = drizzle(pool); process.env.DATABASE_URL = url;
    screens.read = () => pool.query("SELECT bookingId FROM leadflow_jobs WHERE bookingId IS NOT NULL").then(([rows]: any) => rows.map((row: any) => Number(row.bookingId)), () => []);
    for (const table of ["bookings", "leadflow_jobs", "booking_series", "booking_assignments", "booking_funnel_records", "booking_payment_profiles",
      "booking_notification_deliveries", "ops_chat_messages", "app_settings", "scheduling_teams", "conversation_sessions", "voice_calls", "callback_tasks",
      "leadflow_booking_messages", "instinct_conversation_pauses"]) await pool.query(`DELETE FROM \`${table}\``).catch(() => undefined);
    await pool.query(readFileSync("server/versioned-migrations/0085_create_instinct_conversation_pauses.sql", "utf8"));
    team = Number(((await db.insert(schedulingTeams).values({ name: "Team Call (Fictional)", launch27TeamId: 880902 } as any))[0] as any).insertId);
  });
  afterAll(async () => { screens.read = null; await new Promise(r => setTimeout(r, 1500)); await pool?.end(); });
  beforeEach(() => { process.env.DATABASE_URL = url; });

  it("NEW CALLER: booked during the call by the SMS booking function, the SMS \"You're booked\" text, Madison's line, on the schedule", async () => {
    const phone = newPhone(), m = madison(`call-new-${Date.now()}`, { book: true });
    const result = await m.quote(args(phone, "09:00"));
    expect(result).toMatchObject({ success: true, bookingConfirmed: true });
    expect(result.message).toContain(CALL_BOOKED_LINE);
    const [b] = await db.select().from(bookings).where(eq(bookings.customerPhone, phone));
    expect(b).toMatchObject({ status: "needs_attention", paymentMethod: "card", bookedByAgentName: "Instinct · AI SMS", assignmentStatus: "unassigned", customerName: "Rosa Prueba" });
    expect(result.bookingNumber).toBe(b.publicBookingNumber);
    expect((await db.select().from(bookingFunnelRecords).where(eq(bookingFunnelRecords.bookingId, b.id)))[0]).toMatchObject({ stage: "booked", source: "customer-booking-link" });
    expect((await db.select().from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, b.id)))[0].stripePaymentMethodId).toBeNull();
    expect(await notesOf(b.id)).toContain("Booked by Madison on an AI phone call. The payment link is in the booking confirmation text to the customer.");
    // The one text: the SMS booking confirmation with this booking's payment link (never the /book quote link).
    expect(m.texts).toHaveLength(1);
    expect(m.texts[0].to).toBe(phone);
    expect(m.texts[0].content).toMatch(/^You're booked! 🎉 Your cleaning is reserved for .+ at 9:00 AM\. Here are the details:/);
    expect(m.texts[0].content).toContain("(no charge today)");
    expect(m.texts[0].content).not.toContain("/book/");
    const token = m.texts[0].content.split("/add-payment/")[1];
    expect((await import("../bookingPaymentLink")).decodeLinkToken(token)?.bookingId).toBe(b.id);
    // The SMS after-booking steps: on the schedule as Unassigned.
    expect(m.afterBooking).toEqual([b.id]);
    for (let i = 0; i < 40 && !(await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, b.id))).length; i++) await new Promise(r => setTimeout(r, 250));
    expect(await db.select().from(leadflowJobs).where(eq(leadflowJobs.bookingId, b.id))).toHaveLength(1);
    // The screens refresh only once it is on the schedule, so it shows without a page refresh (owner, 2026-12-03).
    for (let i = 0; i < 40 && !screens.onSchedule.length; i++) await new Promise(r => setTimeout(r, 250));
    expect(screens.onSchedule.length).toBeGreaterThan(0);
    for (const onSchedule of screens.onSchedule) expect(await onSchedule).toContain(b.id);
  });

  it("the same quote twice on a call: one booking, one text (the second is a replay)", async () => {
    const phone = newPhone(), m = madison(`call-twice-${Date.now()}`, { book: true });
    await m.quote(args(phone, "10:00"));
    const before = await bookingCount();
    const again = await m.quote(args(phone, "10:00"));
    expect(again).toMatchObject({ bookingConfirmed: true, alreadySent: true });
    expect(await bookingCount()).toBe(before);
    expect(m.texts).toHaveLength(1);
  });

  it("a detail changed on the same call: the untouched earlier booking is replaced (as for texts)", async () => {
    const phone = newPhone(), m = madison(`call-change-${Date.now()}`, { book: true });
    await m.quote(args(phone, "11:00"));
    const [first] = await db.select().from(bookings).where(eq(bookings.customerPhone, phone));
    await m.quote(args(phone, "13:00"));
    const all = await db.select().from(bookings).where(eq(bookings.customerPhone, phone));
    expect(all).toHaveLength(2);
    expect((await bookingOf(first.id)).status).toBe("cancelled");
    expect(all.find((row: any) => row.id !== first.id).status).toBe("needs_attention");
    expect((await notesOf(first.id)).some((text: string) => text.includes("changed the details on the AI phone call before adding a card"))).toBe(true);
    expect(m.texts[1].content).toContain("at 1:00 PM");
  });

  it("an earlier booking from the call already has a card: nothing is booked or replaced; the quote link goes out as before", async () => {
    const phone = newPhone(), m = madison(`call-card-${Date.now()}`, { book: true });
    await m.quote(args(phone, "14:00"));
    const [first] = await db.select().from(bookings).where(eq(bookings.customerPhone, phone));
    await db.update(bookingPaymentProfiles).set({ stripePaymentMethodId: "pm_fictional_saved", paymentStatus: "card_saved" } as any).where(eq(bookingPaymentProfiles.bookingId, first.id));
    const before = await bookingCount();
    const result = await m.quote(args(phone, "15:00"));
    expect(result).toMatchObject({ success: true, bookingConfirmed: false });
    expect(await bookingCount()).toBe(before);
    expect((await bookingOf(first.id)).status).toBe("needs_attention");
    expect(m.texts[1].content).toMatch(new RegExp(`${ORIGIN.replace(/\./g, "\\.")}/book/mib-[a-z0-9-]+$`));
  });

  it("switch off: today's quote link, no booking", async () => {
    const phone = newPhone(), m = madison(`call-off-${Date.now()}`, { book: false });
    const result = await m.quote(args(phone, "16:00"));
    expect(result).toMatchObject({ success: true, bookingConfirmed: false });
    expect(await db.select().from(bookings).where(eq(bookings.customerPhone, phone))).toHaveLength(0);
    expect(m.texts[0].content).toMatch(/\/book\/mib-[a-z0-9-]+$/);
    expect(m.afterBooking).toEqual([]);
  });

  it("booked but the text failed: the booking stands, Madison says the office will text the link, staff get a note", async () => {
    const phone = newPhone(), m = madison(`call-fail-${Date.now()}`, { book: true, sendOk: false });
    const result = await m.quote(args(phone, "17:00"));
    expect(result).toMatchObject({ success: false, bookingConfirmed: true });
    expect(result.message).toContain(CALL_BOOKED_TEXT_PENDING_LINE);
    const [b] = await db.select().from(bookings).where(eq(bookings.customerPhone, phone));
    expect(b.status).toBe("needs_attention");
    expect(await notesOf(b.id)).toContain("The booking confirmation text from the AI phone call was not confirmed as sent. Please send the customer the card link (Send card link).");
  });

  it("RETURNING CALLER: \"same as last time\" → the SMS book-again rules, LeadFlow AI books it again; not after a quote on the same call", async () => {
    // A customer with an earlier LeadFlow booking (invented).
    const phone = newPhone(), now = new Date(), first = addDays(today(), -14), time = "10:00";
    const snapshot = createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: "standard", bedrooms: 2, bathrooms: 1, homeType: "House", condition: 5,
      maidCount: 1, hourCount: 1, extras: [], recurrence: "one-time" } as any);
    const [inserted] = await db.insert(bookings).values({ publicBookingNumber: `B-NB${Date.now()}`, idempotencyKey: `00000000-0000-4000-8000-${String(Date.now()).slice(-12)}`,
      commandHash: "b".repeat(64), source: "public", status: "confirmed", availabilityStatus: "requested", assignmentStatus: "assigned", paymentStatus: "not_started",
      customerName: "Nora Fictional", customerPhone: phone, customerEmail: "nora@example.invalid", serviceId: "standard", serviceName: "Standard cleaning",
      bedrooms: 2, bathrooms: 1, extras: [], specialRequestNotes: [], address: "9 Test St", companyNotes: "", requestedLocalDate: first, requestedLocalTime: time,
      requestedTimeZone: "America/New_York", requestedStartAt: businessLocalDateTimeToUtcMs(first, time, "America/New_York"), recurrence: "one-time",
      pricingVersion: "public-book-v2", firstCleaningTotalCents: 20000, futureVisitTotalCents: null, priceSnapshot: snapshot, createdAt: now, updatedAt: now } as any);
    const sourceBooking = Number((inserted as any).insertId);
    await db.insert(bookingAssignments).values({ bookingId: sourceBooking, teamId: team, teamName: "Team Call (Fictional)", status: "assigned", assignedAt: now, createdAt: now, updatedAt: now } as any);
    await db.insert(leadflowJobs).values({ origin: NATIVE_BOOKING_OPERATIONAL_ORIGIN, bookingId: sourceBooking, jobDate: first,
      serviceDateTime: new Date(businessLocalDateTimeToUtcMs(first, time, "America/New_York")).toISOString(), customerName: "Nora Fictional", customerPhone: phone,
      customerEmail: "nora@example.invalid", jobAddress: "9 Test St", serviceName: "Standard cleaning", bedrooms: 2, bathrooms: 1, extras: "[]",
      frequency: nativeBookingFrequency("one-time"), bookingStatus: "completed", teamName: "Team Call (Fictional)", teamId: team, customerNotes: "", jobTotalCents: 20000 } as any);
    const day = addDays(today(), 9), quote = "same as last time please, on that Friday";
    const vapiCallId = `call-again-${Date.now()}`;
    const [voice] = await pool.query("INSERT INTO voice_calls (vapiCallId, callerPhone) VALUES (?, ?)", [vapiCallId, phone]) as any;
    const source: CustomerCallSource = { voiceCallId: Number(voice.insertId), providerCallId: vapiCallId, sessionId: null, callerPhone: phone, callerName: "Nora Fictional",
      receivedAt: Date.now(), transcript: `User: ${quote}\nAI: Just to confirm, the same cleaning as last time on ${day}?\nUser: yes`,
      customerTurns: [quote, "yes"], recordingUrl: null, callbackTaskIds: [], callbackRequests: [] };
    const records = await readCallCustomerRecords(db, source);
    expect(records?.returningCustomer).toBe(true);
    // Nothing quoted or booked on this call, so book-again applies (the application's check).
    expect(await hasSavedCallBookingQuote(db, vapiCallId)).toBe(false);
    const sent: Array<{ systemPrompt: string }> = [];
    const scripted = async (options: { systemPrompt: string; userPrompt: string }) => { sent.push(options); return { finalSmsText: JSON.stringify({ task: { title: "Book again",
      items: [{ title: "Same cleaning again", evidenceQuote: quote, bookingAction: { type: "book_again", visitDate: day, newDate: null, newTime: null, evidenceQuote: quote } }] } }) }; };
    const service = createClaudeCustomerCallService({ readSource: async () => source, store: createClaudeCustomerCallsStore(db),
      generate: createClaudeCustomerCallGenerator({ runner: withCallBookingChanges(scripted as any, records!, { bookAgain: true }) as any }) });
    const outcome = await service(vapiCallId) as { outcome: string; taskId: number };
    expect(outcome.outcome).toBe("created");
    expect(sent[0].systemPrompt).toContain(SMS_BOOK_AGAIN_INSTRUCTIONS);
    expect((await actions.getBookingActionView(db, outcome.taskId))!.record).toMatchObject({ status: "proposed", request: { type: "book_again", visitDate: day } });
    const texts: unknown[] = [];
    const deps: AutopilotDeps & { db: actions.BookingActionDb } = { db, sendSms: async input => { texts.push(input); return { success: true, messageId: `MSG-${++seq}` }; },
      readSetting: async key => ({ instinctCallBookingChanges: "true", autoBookingActions: "true", autoBookingBookAgain: "true" } as Record<string, string>)[key] ?? "false" };
    expect(await runCallBookingAutopilot({ taskId: outcome.taskId, providerCallId: vapiCallId }, deps)).toEqual(["resolved"]);
    const again = (await db.select().from(bookings).where(eq(bookings.customerPhone, phone))).filter((row: any) => row.id !== sourceBooking);
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ requestedLocalDate: day, requestedLocalTime: time, recurrence: "one-time" });

    // A call that already had Madison's quote/booking: the application's check is true, so no book-again rules are added.
    const m = madison(`call-quoted-${Date.now()}`, { book: true });
    await m.quote(args(newPhone(), "12:00"));
    const quotedCallId = (await pool.query("SELECT metadata FROM ops_chat_messages WHERE quickAction = 'call_booking_quote_receipt' ORDER BY id DESC LIMIT 1") as any)[0][0];
    expect(await hasSavedCallBookingQuote(db, JSON.parse(quotedCallId.metadata).callId)).toBe(true);
  });
});
