// New bookings by phone (owner-approved 2026-12-03), reusing the SMS booking code. Offline: no database, network or AI.
// Invented data only; the web address below is a made-up test origin.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { CreateCustomerBookingLinkInput } from "../../shared/bookingFunnel";
import { createPublicBookingPriceSnapshot } from "../../shared/publicBookingPricing";
import { renderSmsBookingReservedSummary } from "./bookingQuotePresentation";
import { CALL_BOOKED_LINE, CALL_BOOKED_TEXT_PENDING_LINE, buildCallBookedSms, buildCallBookingQuoteSms, createCallBookingQuoteHandler } from "./callBookingQuoteApplication";
import { MADISON_BOOK_AGAIN_LINE, callBooksNewCleanings, callNewBookingsOn, withCallBookingChanges, withMadisonBookingChangeLines } from "./callBookingChanges";
import { createClaudeCustomerCallGenerator, type CustomerCallSource } from "./claudeCustomerCalls";
import { withCallBookingQuoteInstructions } from "./callBookingQuote";
import { SMS_BOOK_AGAIN_INSTRUCTIONS } from "./smsBookingQuoteGeneration";

vi.mock("../_core/env", () => ({ ENV: {} }));
vi.mock("../vapiService", () => ({ getAssistantId: () => "customer-assistant" }));
vi.mock("../openphone", () => ({ sendSms: () => { throw new Error("Forbidden live SMS transport"); } }));
vi.mock("../sseBroadcast", () => ({ broadcastOpsUpdate: () => {} }));
vi.mock("../db", () => ({ getDb: async () => null }));

const read = (file: string) => readFileSync(resolve(import.meta.dirname, file), "utf8");
const CALL = "synthetic-call", PHONE = "+13015550123", SENDER = "synthetic-sender";
const ORIGIN = "https://booking.example.test";
const PAY = `${ORIGIN}/add-payment/bp1_${"a".repeat(44)}`;
const args = () => ({ customerName: "Rosa Prueba", customerPhone: PHONE, smsNumberConfirmed: true, customerNameConfirmed: true, city: "Washington",
  addressConfirmed: true, requestedLocalDate: "2026-12-20", requestedLocalTime: "10:00", extrasConfirmed: true, notes: [],
  address: "45 Invented Lane, Washington, DC 20001",
  pricing: { pricingMode: "home", serviceId: "deep", bedrooms: 3, bathrooms: 2, homeType: "House", condition: 5, maidCount: 1, hourCount: 1, extras: [], recurrence: "one-time" } });
const canonical = (): CreateCustomerBookingLinkInput => {
  const { smsNumberConfirmed: _a, customerNameConfirmed: _b, city: _c, addressConfirmed: _d, extrasConfirmed: _e, ...rest } = args() as any;
  return rest;
};
const LINK = { token: "mib-synthetic", urlPath: "/book/mib-synthetic", firstCleaningTotalCents: createPublicBookingPriceSnapshot(canonical().pricing).breakdown.firstCleaningTotalCents };

/** A passive fake of the call quote store: records what the handler asks for. */
function fakeStore(options: { bookFails?: boolean; optedOutSecond?: boolean } = {}) {
  let reads = 0;
  const receipt = (book: boolean) => ({ id: 1, key: "k", version: 1, callId: CALL, recipient: PHONE, fingerprint: "f".repeat(64), phase: "prepared" as const,
    link: LINK, message: null, senderNumberId: SENDER, providerMessageId: null, code: null,
    ...(book ? { booking: { bookingId: 77, publicBookingNumber: "MIB-77", paymentUrl: PAY } } : {}) });
  return {
    markAttempt: vi.fn(async () => {}), get: vi.fn(async () => null),
    isOptedOut: vi.fn(async () => options.optedOutSecond ? ++reads > 1 : false),
    prepare: vi.fn(async (_call: string, _input: unknown, _sender: string, opts?: { book?: boolean }) => {
      if (opts?.book && options.bookFails) throw new Error("SMS_QUOTE_BOOKING_IN_USE");
      return { receipt: receipt(!!opts?.book), created: true,
        ...(opts?.book ? { booked: { bookingId: 77, publicBookingNumber: "MIB-77", paymentUrl: PAY, created: true, replacedBookingIds: [] } } : {}) };
    }),
    claimSend: vi.fn(async (r: any, message: string) => ({ ...r, phase: "sending", message })),
    finish: vi.fn(async (r: any, phase: string, providerMessageId: string | null, code: string | null) => ({ ...r, phase, providerMessageId, code })),
    noteBookedTextNotSent: vi.fn(async () => {}),
  };
}
function handler(store: ReturnType<typeof fakeStore>, extra: { book?: boolean; send?: () => Promise<any> } = {}) {
  const send = vi.fn(extra.send ?? (async () => ({ success: true, messageId: "msg-1" })));
  const afterBooking = vi.fn();
  const run = createCallBookingQuoteHandler({ assistantId: "customer-assistant", store: store as never, senderNumberId: SENDER, publicOrigin: ORIGIN,
    nowMs: () => Date.parse("2026-12-03T15:00:00Z"), onLinkCreated: () => {}, send: send as never, afterBooking,
    readCall: async () => ({ id: CALL, type: "inboundPhoneCall", status: "in-progress", assistantId: "customer-assistant" }), isFieldManagementCall: async () => false,
    ...(extra.book === undefined ? {} : { bookNewCleaning: async () => extra.book! }) });
  return { run: () => run({ callId: CALL, toolCallId: "tool-1", name: "textBookingQuote", args: args() }), send, afterBooking };
}
const sentText = (send: ReturnType<typeof vi.fn>) => (send.mock.calls[0] as any[])[0].content as string;

describe("during the call: a new caller is booked with the SMS booking code", () => {
  it("both switches on: booked in the quote step, the SMS \"You're booked\" text word for word, and Madison's line", async () => {
    const store = fakeStore(), h = handler(store, { book: true });
    const result = await h.run();
    expect(store.prepare).toHaveBeenCalledTimes(1);
    expect(store.prepare.mock.calls[0][3]).toMatchObject({ book: true });
    const text = sentText(h.send);
    expect(text).toBe(renderSmsBookingReservedSummary(canonical(), createPublicBookingPriceSnapshot(canonical().pricing), PAY, "en"));
    expect(text.startsWith("You're booked! 🎉")).toBe(true);
    expect(text).not.toContain("/book/");
    expect(result).toMatchObject({ success: true, bookingConfirmed: true, bookingNumber: "MIB-77", deliveryStatus: "submitted" });
    expect(result.message).toContain(`Say exactly: "${CALL_BOOKED_LINE}"`);
    // The SMS after-booking steps (schedule, office alerts, screens) run for the new booking.
    expect(h.afterBooking).toHaveBeenCalledWith(expect.objectContaining({ bookingId: 77, created: true }));
  });
  it("Madison's line keeps the SMS text's charge promise exactly (\"no charge today\")", () => {
    expect(CALL_BOOKED_LINE).toBe("You're all booked! You'll get a text in a minute with a link to add your card, Apple Pay or Google Pay to secure it, no charge today.");
    expect(buildCallBookedSms(canonical(), PAY)).toContain("add your card, Apple Pay or Google Pay here to secure it (no charge today)");
    expect(() => buildCallBookedSms(canonical(), `${ORIGIN}/book/mib-x`)).toThrow("CALL_BOOKED_TEXT_INVALID");
  });
  it("either switch off (or no switch wired): the quote link exactly as today, no booking", async () => {
    for (const book of [false, undefined]) {
      const store = fakeStore(), h = handler(store, { book });
      const result = await h.run();
      expect(store.prepare.mock.calls[0][3]).toBeUndefined();
      expect(sentText(h.send)).toBe(buildCallBookingQuoteSms(canonical(), LINK, ORIGIN));
      expect(result).toMatchObject({ success: true, bookingConfirmed: false });
      expect(h.afterBooking).not.toHaveBeenCalled();
    }
  });
  it("if it can't be booked (an earlier booking from this call already has a card): the quote link goes out as before", async () => {
    const store = fakeStore({ bookFails: true }), h = handler(store, { book: true });
    const result = await h.run();
    expect(store.prepare).toHaveBeenCalledTimes(2);
    expect(store.prepare.mock.calls[1][3]).toBeUndefined();
    expect(sentText(h.send)).toContain("/book/mib-synthetic");
    expect(result).toMatchObject({ bookingConfirmed: false });
  });
  it("booked but the text isn't verified as sent: Madison says it's booked (the office sends the link) and staff get a note", async () => {
    for (const send of [async () => ({ success: false }), async () => { throw new Error("network"); }]) {
      const store = fakeStore(), h = handler(store, { book: true, send });
      const result = await h.run();
      expect(result).toMatchObject({ success: false, bookingConfirmed: true });
      expect(result.message).toContain(`Say exactly: "${CALL_BOOKED_TEXT_PENDING_LINE}"`);
      expect(store.noteBookedTextNotSent).toHaveBeenCalledWith(77);
    }
    const store = fakeStore({ optedOutSecond: true }), h = handler(store, { book: true });
    expect(await h.run()).toMatchObject({ bookingConfirmed: true, code: "SMS_OPTED_OUT" });
    expect(h.send).not.toHaveBeenCalled();
    expect(store.noteBookedTextNotSent).toHaveBeenCalledWith(77);
  });
});

describe("the switches", () => {
  const settings = (values: Record<string, string>) => async (key: string) => values[key] ?? "true";
  it("both on (each on unless turned off); either off or an unreadable setting: off", async () => {
    expect(await callNewBookingsOn(settings({}))).toBe(true);
    expect(await callNewBookingsOn(settings({ instinctBooksNewCustomers: "false" }))).toBe(false);
    expect(await callNewBookingsOn(settings({ instinctCallBookingChanges: "false" }))).toBe(false);
    expect(await callNewBookingsOn(async () => { throw new Error("db"); })).toBe(false);
  });
  it("AI paused for the number: the quote link (not booked)", async () => {
    expect(await callBooksNewCleanings(null, PHONE, { on: async () => true, paused: async () => false })).toBe(true);
    expect(await callBooksNewCleanings(null, PHONE, { on: async () => true, paused: async () => true })).toBe(false);
    expect(await callBooksNewCleanings(null, PHONE, { on: async () => false, paused: async () => false })).toBe(false);
  });
  it("the live tool reads both switches and the pause, books with the SMS function and runs the SMS after-booking steps", () => {
    const app = read("callBookingQuoteApplication.ts");
    expect(app).toContain('bookNewCleaning: async phone => (await import("./callBookingChanges")).callBooksNewCleanings(db, phone),');
    expect(app).toContain("sms.afterSmsQuoteBooking(booking)");
    expect(read("callBookingQuoteStore.ts")).toContain("made = await bookSmsQuote(tx, { token: link.token, quote: input, earlierTokens: earlier.map(row => row.link.token),");
  });
});

describe("during the call: Madison's words", () => {
  const prompt = withCallBookingQuoteInstructions("## PRICING\nold\n## Booking qualification flow\nold\n## Tool argument format rules\n- keep\n");
  it("she says booked only when the tool says the booking was made, using the tool's line", () => {
    expect(prompt).toContain("Never say the customer is booked, reserved or all set unless textBookingQuote returns bookingConfirmed: true; then say the line its message gives, word for word.");
    expect(prompt).toContain("If textBookingQuote returned bookingConfirmed: true, say the line its message gives, word for word; otherwise explain that the requested cleaning is not a confirmed booking or reservation.");
    expect(prompt).not.toContain("Neither quote tool confirms");
  });
  it("returning callers: the book-again line only with new bookings on", () => {
    const vapi = read("../vapiService.ts");
    expect(withMadisonBookingChangeLines(vapi, true)).toContain(MADISON_BOOK_AGAIN_LINE);
    expect(withMadisonBookingChangeLines(vapi, false)).not.toContain(MADISON_BOOK_AGAIN_LINE);
    expect(withMadisonBookingChangeLines(vapi)).toBe(withMadisonBookingChangeLines(vapi, false));
    expect(MADISON_BOOK_AGAIN_LINE).toContain("Read back the day (and the time, if they gave one) and wait for their yes");
  });
});

describe("after the call: a returning caller books again with the SMS rules, word for word", () => {
  const source: CustomerCallSource = { voiceCallId: 5, providerCallId: "call-x", sessionId: null, callerPhone: "+13025550111", callerName: "Rosa Prueba",
    receivedAt: 1, transcript: "AI: Hi\nUser: same as last time on Friday the 11th please\nAI: Friday, December 11, same as last time?\nUser: yes",
    customerTurns: ["same as last time on Friday the 11th please", "yes"], recordingUrl: null, callbackTaskIds: [], callbackRequests: [] };
  const records = { openStaffTasks: [], unavailableRecords: [], returningCustomer: true, bookingContext: { customerFound: true, currentLocalDate: "2026-12-03" } };
  const again = { type: "book_again", visitDate: "2026-12-11", newDate: null, newTime: null, evidenceQuote: "same as last time on Friday the 11th please" };
  const runner = () => vi.fn(async (_options: { systemPrompt: string; userPrompt: string }) => ({ finalSmsText: JSON.stringify({ task: { title: "Book again",
    items: [{ title: "Same cleaning on Friday", evidenceQuote: "same as last time on Friday the 11th please", bookingAction: again }] } }) }));
  it("with new bookings on: the SMS book-again rules are added verbatim and the book-again change comes back on the task", async () => {
    const run = runner();
    const plan = await createClaudeCustomerCallGenerator({ runner: withCallBookingChanges(run, records as never, { bookAgain: true }) })(source);
    expect(run.mock.calls[0][0].systemPrompt).toContain(SMS_BOOK_AGAIN_INSTRUCTIONS);
    expect(plan.task).toMatchObject({ bookingAction: [{ itemIndex: 0, action: again }] });
  });
  it("off, or not a returning customer: no book-again rules; already quoted or booked on the call: none either", async () => {
    for (const [recs, bookAgain] of [[records, false], [{ ...records, returningCustomer: undefined }, true]] as const) {
      const run = runner();
      await createClaudeCustomerCallGenerator({ runner: withCallBookingChanges(run, recs as never, { bookAgain }) })(source).catch(() => null);
      expect(run.mock.calls[0][0].systemPrompt).not.toContain(SMS_BOOK_AGAIN_INSTRUCTIONS);
    }
    const app = read("claudeCustomerCallsApplication.ts");
    expect(app).toContain("const bookAgain = !!db && !!records?.returningCustomer && await calls.callNewBookingsOn()");
    expect(app).toContain('&& !await (await import("./callBookingQuoteStore")).hasSavedCallBookingQuote(db, source.providerCallId);');
  });
});
