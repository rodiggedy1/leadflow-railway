// Fixes from the owner's test call (owner-approved 2026-12-03): Madison's 14-day calendar, the booked day with its day
// name, her booking script (price right away, offer to book, "booking" not "quote"; both switches on only), and the screens
// refreshing only after a new booking is on the schedule. Offline: no database, network or AI. Invented data only; the web
// address below is a made-up test origin.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ events: [] as string[], placement: { fail: false, resolve: null as null | (() => void) } }));
vi.mock("../_core/env", () => ({ ENV: {} }));
vi.mock("../vapiService", () => ({ getAssistantId: () => "customer-assistant" }));
vi.mock("../openphone", () => ({ sendSms: () => { throw new Error("Forbidden live SMS transport"); } }));
vi.mock("../db", () => ({ getDb: async () => null }));
vi.mock("../sseBroadcast", () => ({ broadcastOpsUpdate: (type: string) => { h.events.push(`broadcast:${type}`); } }));
vi.mock("../cleanerPortalUpdates", () => ({ broadcastCleanerPortalJobsChanged: () => { h.events.push("cleaner portal"); } }));
vi.mock("../nativeOperationsRefresh", () => ({ refreshNativeOperations: async () => { h.events.push("operations refresh"); return { dates: [], errors: [] }; } }));
vi.mock("../bookingCompletionNotifications", () => ({ sendBookingCompletionNotifications: async () => { h.events.push("office notifications"); } }));
vi.mock("../bookingSchedulePlacement", () => ({
  placeBookedBookingOnSchedule: (bookingId: number) => new Promise<boolean>((done, fail) => {
    h.events.push(`placing ${bookingId}`);
    h.placement.resolve = () => { h.events.push(`placed ${bookingId}`); if (h.placement.fail) fail(new Error("synthetic placement failure")); else done(true); };
  }),
  placeOnScheduleWhenBooked: () => { throw new Error("not used by the after-booking steps any more"); },
}));

import { createPublicBookingPriceSnapshot } from "../../shared/publicBookingPricing";
import { buildCallBookingQuoteToolDefinitions, CALL_BOOKING_TOOL_DESCRIPTION, spokenBookedFor, upcomingCallDays, withCallBookingQuoteInstructions } from "./callBookingQuote";
import { createCallBookingQuoteHandler } from "./callBookingQuoteApplication";
import { withMadisonBookingChangeLines, withMadisonNewBookingLines } from "./callBookingChanges";
import { afterSmsQuoteBooking } from "./claudeCustomerSmsApplication";

const read = (file: string) => readFileSync(resolve(import.meta.dirname, file), "utf8");
const CALL = "synthetic-call", PHONE = "+13015550123", SENDER = "synthetic-sender", ORIGIN = "https://booking.example.test";
const PAY = `${ORIGIN}/add-payment/bp1_${"a".repeat(44)}`;
const NOW = Date.parse("2026-12-03T15:00:00Z"); // Thursday, December 3, 10 AM in New York
const pricing = { pricingMode: "home", serviceId: "deep", bedrooms: 3, bathrooms: 2, homeType: "House", condition: 5, maidCount: 1, hourCount: 1, extras: [], recurrence: "one-time" };
const args = () => ({ customerName: "Rosa Prueba", customerPhone: PHONE, smsNumberConfirmed: true, customerNameConfirmed: true, city: "Washington",
  addressConfirmed: true, requestedLocalDate: "2026-12-05", requestedLocalTime: "10:00", extrasConfirmed: true, notes: [],
  address: "45 Invented Lane, Washington, DC 20001", pricing });

function fakeStore(book: boolean) {
  const receipt = { id: 1, key: "k", version: 1, callId: CALL, recipient: PHONE, fingerprint: "f".repeat(64), phase: "prepared" as const,
    link: { token: "mib-synthetic", urlPath: "/book/mib-synthetic", firstCleaningTotalCents: createPublicBookingPriceSnapshot(pricing as never).breakdown.firstCleaningTotalCents }, message: null, senderNumberId: SENDER,
    providerMessageId: null, code: null, ...(book ? { booking: { bookingId: 77, publicBookingNumber: "MIB-77", paymentUrl: PAY } } : {}) };
  return {
    markAttempt: vi.fn(async () => {}), get: vi.fn(async () => null), isOptedOut: vi.fn(async () => false),
    prepare: vi.fn(async () => ({ receipt, created: true })),
    claimSend: vi.fn(async (r: any, message: string) => ({ ...r, phase: "sending", message })),
    finish: vi.fn(async (r: any, phase: string, providerMessageId: string | null, code: string | null) => ({ ...r, phase, providerMessageId, code })),
    noteBookedTextNotSent: vi.fn(async () => {}),
  };
}
function madison(options: { book: boolean; send?: () => Promise<any> }) {
  const run = createCallBookingQuoteHandler({ assistantId: "customer-assistant", store: fakeStore(options.book) as never, senderNumberId: SENDER, publicOrigin: ORIGIN,
    nowMs: () => NOW, onLinkCreated: () => {}, send: (options.send ?? (async () => ({ success: true, messageId: "msg-1" }))) as never,
    readCall: async () => ({ id: CALL, type: "inboundPhoneCall", status: "in-progress", assistantId: "customer-assistant" }), isFieldManagementCall: async () => false,
    bookNewCleaning: async () => options.book });
  return (name: string, toolArgs: unknown) => run({ callId: CALL, toolCallId: "tool-1", name, args: toolArgs });
}

describe("dates: Madison reads days only from a ready-made 14-day list", () => {
  it("today first, in New York time, each date with its day name (December 5, 2026 is a Saturday)", () => {
    const days = upcomingCallDays(NOW);
    expect(days).toHaveLength(14);
    expect(days[0]).toEqual({ date: "2026-12-03", day: "Thursday, December 3", when: "today" });
    expect(days[1]).toEqual({ date: "2026-12-04", day: "Friday, December 4", when: "tomorrow" });
    expect(days[2]).toEqual({ date: "2026-12-05", day: "Saturday, December 5" });
    expect(days[3]).toEqual({ date: "2026-12-06", day: "Sunday, December 6" });
    expect(days[13]).toEqual({ date: "2026-12-16", day: "Wednesday, December 16" });
  });
  it("late at night in New York it is still New York's today; month and year ends and clock changes are handled", () => {
    expect(upcomingCallDays(Date.parse("2026-12-04T04:30:00Z"))[0]).toMatchObject({ date: "2026-12-03", day: "Thursday, December 3" }); // 11:30 PM ET
    const yearEnd = upcomingCallDays(Date.parse("2026-12-28T15:00:00Z"));
    expect(yearEnd[4]).toEqual({ date: "2027-01-01", day: "Friday, January 1" });
    const springForward = upcomingCallDays(Date.parse("2027-03-13T15:00:00Z")).map(entry => entry.date);
    expect(springForward.slice(0, 3)).toEqual(["2027-03-13", "2027-03-14", "2027-03-15"]);
    expect(new Set(springForward).size).toBe(14);
  });
  it("getBookingQuote gives the list with the price, and also when details are still missing", async () => {
    const quote = madison({ book: true });
    const priced = await quote("getBookingQuote", { pricing, extrasConfirmed: true });
    expect(priced).toMatchObject({ success: true, priceFormatted: expect.any(String) });
    expect(priced.upcomingDays).toEqual(upcomingCallDays(NOW));
    const missing = await quote("getBookingQuote", { pricing: { ...pricing, bedrooms: undefined } });
    expect(missing).toMatchObject({ success: false, code: "INCOMPLETE_QUOTE" });
    expect(missing.upcomingDays).toEqual(upcomingCallDays(NOW));
  });
  it("the customer lookup gives the same list (the call's own lookup)", () => {
    const vapi = read("../vapiService.ts");
    expect(vapi).toContain("return { ...await withCallerBookingDetails(result, { phone: args.phone, callerPhone: args.callerPhone }), upcomingDays: upcomingCallDays(Date.now()) };");
    expect(read("../vapiWebhook.ts")).toContain("result = await handleLookupCustomer({ phone: lcArgs.phone ?? callerPhone, callerPhone: callerPhone ?? null });");
  });
  it("her instructions: take every day only from that list, never work one out", () => {
    const prompt = withCallBookingQuoteInstructions("## PRICING\nold\n## Booking qualification flow\nold\n## Tool argument format rules\n- keep\n");
    expect(prompt).toContain("Take every date and day of the week only from the upcomingDays list that getBookingQuote and lookupCustomer return (today first); never work out a day of the week yourself. When you say or read back a date, say its day exactly as that list gives it, and use that entry's date as requestedLocalDate.");
  });
  it("the booked result names the booked day and time; Madison's booked line is unchanged", async () => {
    expect(spokenBookedFor("2026-12-05", "10:00")).toBe("Saturday, December 5 at 10:00 AM");
    expect(spokenBookedFor("2026-12-06", "13:30")).toBe("Sunday, December 6 at 1:30 PM");
    expect(spokenBookedFor("2026-12-07", "12:00")).toBe("Monday, December 7 at 12:00 PM");
    expect(spokenBookedFor("2026-12-08", "00:15")).toBe("Tuesday, December 8 at 12:15 AM");
    const booked = await madison({ book: true })("textBookingQuote", args());
    expect(booked).toMatchObject({ success: true, bookingConfirmed: true, bookedFor: "Saturday, December 5 at 10:00 AM" });
    expect(booked.message.startsWith("Booked for Saturday, December 5 at 10:00 AM. The cleaning is booked")).toBe(true);
    const notSent = await madison({ book: true, send: async () => ({ success: false }) })("textBookingQuote", args());
    expect(notSent).toMatchObject({ success: false, bookingConfirmed: true, bookedFor: "Saturday, December 5 at 10:00 AM" });
    const quoteOnly = await madison({ book: false })("textBookingQuote", args());
    expect(quoteOnly).toMatchObject({ success: true, bookingConfirmed: false });
    expect(quoteOnly.bookedFor).toBeUndefined();
  });
});

describe("Madison's booking script (both switches on only)", () => {
  const vapi = read("../vapiService.ts");
  const today = withCallBookingQuoteInstructions(withMadisonBookingChangeLines(vapi, true));
  const script = withMadisonNewBookingLines(today);
  it("every sentence it replaces is in her real prompt", () => {
    expect(script).not.toBe(today);
  });
  it("she says the price right away and offers to book", () => {
    expect(script).toContain("As soon as getBookingQuote succeeds, tell the caller the price right away: priceFormatted, and for a recurring cleaning also futureVisitPriceFormatted for each later visit. Then ask: \"Would you like me to book that for you?\"");
  });
  it("\"booking\", never \"quote\", to the caller; she books on a yes after reading the details back", () => {
    expect(script).toContain("Say \"book\" and \"booking\" to the caller, never \"quote\": you offer to book the cleaning, not to text a quote. textBookingQuote books it and texts the booking confirmation.");
    expect(script).toContain("5. If the caller wants to book, collect their preferred local calendar date AND time and complete service address including city before booking.");
    expect(script).not.toContain("If the caller requests a NEW cleaning quote by text");
    expect(script).toContain("Do not book or text unless the caller says yes to booking.");
    expect(script).not.toContain("Do not text unless the caller explicitly requests it.");
    expect(script).toContain("Then read back the day (from upcomingDays), time, address, name and text number in one sentence and wait for their yes before calling textBookingQuote.");
    // Her booked line still comes only from the tool.
    expect(script).toContain("unless textBookingQuote returns bookingConfirmed: true; then say the line its message gives, word for word.");
  });
  it("the tool's description says it books (switches on); off, it is exactly as before, with the same fields", () => {
    const [, off] = buildCallBookingQuoteToolDefinitions(ORIGIN, "t");
    const [, on] = buildCallBookingQuoteToolDefinitions(ORIGIN, "t", true);
    expect(off.function.description.startsWith("Only when the customer requests a NEW cleaning quote by text:")).toBe(true);
    expect(on.function.description).toBe(CALL_BOOKING_TOOL_DESCRIPTION);
    expect(on.function.parameters).toEqual(off.function.parameters);
    expect(buildCallBookingQuoteToolDefinitions(ORIGIN, "t", false)).toEqual(buildCallBookingQuoteToolDefinitions(ORIGIN, "t"));
  });
  it("either switch off (or a changed prompt): her prompt and tools exactly as today", () => {
    expect(withMadisonNewBookingLines("an unrelated prompt")).toBe("an unrelated prompt");
    expect(vapi).toContain("const withNewBookingScript = (prompt: string, newBookings: boolean) => newBookings ? withMadisonNewBookingLines(prompt) : prompt;");
    expect(vapi).toContain("content: withNewBookingScript(withCallBookingQuoteInstructions(callBookingChanges ? withMadisonBookingChangeLines(buildSystemPrompt(), newBookings) : buildSystemPrompt()), newBookings),");
    expect(vapi).toContain("const toolDefs = buildToolDefinitions(webhookUrl, newBookings);");
    expect(vapi).toContain("const config = buildAssistantConfig(toolIds, webhookUrl, callBookingChanges, newBookings);");
  });
});

describe("screens: a new booking shows without a page refresh (texts and calls)", () => {
  const booking = { bookingId: 77, publicBookingNumber: "MIB-77", paymentUrl: PAY, created: true, replacedBookingIds: [] } as never;
  beforeEach(() => { h.events.length = 0; h.placement.fail = false; h.placement.resolve = null; });
  it("the screens refresh only after the booking is on the schedule; office alerts don't wait", async () => {
    afterSmsQuoteBooking(booking);
    await vi.waitFor(() => expect(h.events).toContain("office notifications"));
    expect(h.events).not.toContain("broadcast:booking_funnel_update");
    h.placement.resolve!();
    await vi.waitFor(() => expect(h.events).toContain("operations refresh"));
    expect(h.events.indexOf("broadcast:booking_funnel_update")).toBeGreaterThan(h.events.indexOf("placed 77"));
    expect(h.events.indexOf("cleaner portal")).toBeGreaterThan(h.events.indexOf("placed 77"));
  });
  it("if placing it fails, the screens still refresh (the booking then shows under \"Bookings not on the schedule\")", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    h.placement.fail = true;
    afterSmsQuoteBooking(booking);
    await vi.waitFor(() => expect(h.placement.resolve).not.toBeNull());
    h.placement.resolve!();
    await vi.waitFor(() => expect(h.events).toContain("broadcast:booking_funnel_update"));
    expect(errors).toHaveBeenCalledWith("[BookingSchedule] Could not put the booking on the schedule:", "synthetic placement failure");
    errors.mockRestore();
  });
});
