import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createPublicBookingPriceSnapshot, PUBLIC_BOOKING_PRICED_EXTRAS } from "../../shared/publicBookingPricing";
import { callBookingQuoteSendInputSchema, type CallBookingQuotePricing } from "./callBookingQuote";
import { smsBookingQuoteSendInputSchema } from "./smsBookingQuoteSendSchema";
import { createSmsBookingQuoteMissingQuestion } from "./smsBookingQuoteMissingQuestion";
import { renderSmsBookingPriceOnlyText, smsQuoteClosingQuestion } from "./bookingQuotePresentation";
import {
  advanceSmsBookingQuote,
  assertSmsBookingQuoteModelText,
  isBookingOffer,
  SMS_BOOKING_QUOTE_INSTRUCTIONS,
  smsBookingQuoteFieldsSchema,
  smsBookingQuoteStateSchema,
  smsBookingQuoteUpdateSchema,
  type SmsBookingQuoteContext,
  type SmsBookingQuoteFields,
  type SmsBookingQuoteState,
  type SmsBookingQuoteUpdate,
} from "./smsBookingQuote";

const NOW = Date.parse("2026-11-17T17:00:00Z"); // Noon New York, not the UTC date/time.
const PHONE = "+12025550123";
const LINE = "PN-synthetic-customer-service";
const pricing: CallBookingQuotePricing = {
  pricingMode: "home", serviceId: "standard", bedrooms: 2, bathrooms: 2,
  homeType: "House", condition: 5, maidCount: 1, hourCount: 1, extras: [], recurrence: "one-time",
};
const fullFields: SmsBookingQuoteFields = {
  ...pricing, customerName: "Maya Lane", address: "123 Synthetic Street, Washington DC",
  requestedLocalDate: "2026-11-18", requestedLocalTime: "10:30", extrasConfirmed: true,
};
const fullText = "Please send a NEW cleaning booking link. I'm Maya Lane, 123 Synthetic Street, Washington DC, 2 bedrooms, 2 bathrooms, House, standard home cleaning, condition 5, one-time, no extras confirmed, tomorrow at 10:30.";
function context(text = fullText, options: Partial<SmsBookingQuoteContext> = {}): SmsBookingQuoteContext {
  const binding = {
    sessionId: 42, fromPhone: PHONE, receivingPhoneNumberId: LINE,
    providerMessageId: "inbound-1", inboundText: text, receivedAt: NOW, customerName: null,
    ...options.binding,
  };
  return {
    nowMs: NOW, ...options, binding,
    originalConversation: options.originalConversation ?? [{ role: "user", content: text, providerMessageId: binding.providerMessageId }],
  };
}
function update(fields: SmsBookingQuoteFields = fullFields, options: Partial<SmsBookingQuoteUpdate> = {}): SmsBookingQuoteUpdate {
  return {
    action: "link", intentEvidenceQuote: "Please send", fields,
    bookingIntent: { kind: "asked_to_book", customerTurnIndex: 0 }, // Owner, 2026-12-08: a booking needs the customer's own request to book (here: the current text).
    evidence: Object.fromEntries(Object.keys(fields).map(key => [key, { turnIndex: 0, quote: fullText }])),
    ...options,
  };
}
function run(fields: SmsBookingQuoteFields = fullFields, options: Partial<SmsBookingQuoteUpdate> = {}) {
  return advanceSmsBookingQuote(null, update(fields, options), context());
}
function withLink(): SmsBookingQuoteState {
  const state = run().state;
  state.link = { fingerprint: "synthetic-fingerprint", token: "mib-synthetic-token", urlPath: "/book/mib-synthetic-token", firstCleaningTotalCents: createPublicBookingPriceSnapshot(pricing).breakdown.firstCleaningTotalCents };
  return state;
}
function nextTurn(state: SmsBookingQuoteState, fields: SmsBookingQuoteFields, text: string, options: Partial<SmsBookingQuoteUpdate> = {}, history = context().originalConversation) {
  const turnIndex = history.length;
  const binding = { ...context().binding, providerMessageId: `inbound-${turnIndex + 1}`, inboundText: text };
  const ctx = context(text, { binding, originalConversation: [...history, { role: "customer", content: text, opMsgId: binding.providerMessageId }] });
  const patch = update(fields, {
    action: "collect", intentEvidenceQuote: text,
    evidence: Object.fromEntries(Object.keys(fields).map(key => [key, { turnIndex, quote: text }])), ...options,
  });
  return { ctx, patch, result: advanceSmsBookingQuote(state, patch, ctx) };
}
afterEach(() => { vi.useRealTimers(); });

describe("strict flat SMS model contract", () => {
  it("exports a partial schema without notes/default extras/recurrence or staffing facts", () => {
    expect(smsBookingQuoteFieldsSchema.parse({})).toEqual({});
    expect(smsBookingQuoteUpdateSchema.parse(update({}, { action: "collect", evidence: {} })).fields).toEqual({});
    expect(smsBookingQuoteUpdateSchema.safeParse(null).success).toBe(false);
  });
  it("keeps model JSON schema limited to flat canonical fields and strict evidence", () => {
    const json = z.toJSONSchema(smsBookingQuoteUpdateSchema, { io: "input" });
    expect(json.additionalProperties).toBe(false);
    // Owner, 2026-12-08: bookingIntent (why the customer wants to book) is checked in code before anything is booked.
    expect(Object.keys(json.properties!)).toEqual(["action", "restart", "intentEvidenceQuote", "bookingIntent", "fields", "evidence"]);
    expect(Object.keys(smsBookingQuoteFieldsSchema.shape)).toEqual([
      "customerName", "customerEmail", "address", "requestedLocalDate", "requestedLocalTime", "notes",
      ...Object.keys(pricing), "extrasConfirmed",
    ]);
  });
  it.each(["collect", "quote", "link"] as const)("retains strict legacy %s action compatibility", action => {
    expect(smsBookingQuoteUpdateSchema.parse(update({}, { action, evidence: {} })).action).toBe(action);
    expect(smsBookingQuoteUpdateSchema.safeParse({ ...update({}, { action, evidence: {} }), priceOnly: true }).success).toBe(false);
  });
  it.each(["customerPhone", "sender", "from", "to", "receivingPhoneNumberId", "price", "quotedPrice", "customPriceCents", "url", "bookingUrl", "token", "book", "smsNumberConfirmed", "pricing"])("rejects model-owned %s at every envelope", key => {
    expect(smsBookingQuoteUpdateSchema.safeParse({ ...update(), [key]: "untrusted" }).success).toBe(false);
    expect(smsBookingQuoteFieldsSchema.safeParse({ [key]: "untrusted" }).success).toBe(false);
  });
  it.each([
    { bedrooms: -1 }, { bedrooms: 8 }, { bathrooms: 0 }, { bathrooms: 8 }, /* up to 7 bathrooms (owner, 2026-12-01) */
    { condition: 0 }, { condition: 11 }, { condition: 1.5 }, { bedrooms: "2" },
    { maidCount: 0 }, { maidCount: 5 }, { hourCount: 0 }, { hourCount: 9 },
    { serviceId: "office" }, { pricingMode: "commercial" }, { recurrence: "fortnightly" },
    { homeType: "office" }, { notes: "note" }, { customerEmail: "invalid" }, { address: "abc" },
    { requestedLocalTime: "24:00" }, { requestedLocalTime: "9:30" },
    { requestedLocalDate: "2026-02-29" }, { requestedLocalDate: "2026-02-30" },
    { requestedLocalDate: "2026-04-31" }, { requestedLocalDate: "2026-13-01" },
    { requestedLocalDate: "tomorrow" }, { requestedLocalDate: "2026-1-01" },
    { extrasConfirmed: "true" }, { customerName: null },
  ])("rejects invalid supplied values, not ordinary incompleteness: %j", fields => {
    expect(smsBookingQuoteFieldsSchema.safeParse(fields).success).toBe(false);
    expect(() => run(fields as SmsBookingQuoteFields)).toThrow();
  });
  it.each(["2000-02-29", "2028-02-29", "2036-02-29", "2026-11-17"])("accepts valid calendar date %s without applying clock rules in the schema", requestedLocalDate => {
    expect(smsBookingQuoteFieldsSchema.safeParse({ requestedLocalDate }).success).toBe(true);
  });
  it.each([
    [{ id: "i_have_pets", quantity: 1 }], [{ id: "moving-help", quantity: 1 }],
    [{ id: "inside-fridge", quantity: 0 }], [{ id: "inside-fridge", quantity: -1 }],
    [{ id: "inside-fridge", quantity: 51 }], [{ id: "inside-fridge", quantity: 1.5 }],
    [{ id: "inside-fridge" }], [{ id: "inside-fridge", quantity: 1, customPriceCents: 1 }],
    [{ id: "inside-fridge", quantity: 1, price: 1 }],
    [{ id: "inside-fridge", quantity: 1 }, { id: "inside-fridge", quantity: 2 }],
  ])("rejects unsupported, duplicate, nonpositive and custom-priced extras: %j", (...extras) => {
    expect(smsBookingQuoteFieldsSchema.safeParse({ extras }).success).toBe(false);
  });
  it.each(Object.keys(PUBLIC_BOOKING_PRICED_EXTRAS))("accepts the public extra %s with canonical upper quantity", id => {
    expect(smsBookingQuoteFieldsSchema.parse({ extras: [{ id, quantity: 50 }] })).toEqual({ extras: [{ id, quantity: 50 }] });
  });
  it.each(["", " ", "\n"])("rejects blank intent or evidence %j", quote => {
    expect(smsBookingQuoteUpdateSchema.safeParse(update({}, { intentEvidenceQuote: quote, evidence: {} })).success).toBe(false);
    expect(smsBookingQuoteUpdateSchema.safeParse(update({ bedrooms: 2 }, { evidence: { bedrooms: { turnIndex: 0, quote } } })).success).toBe(false);
  });
  it("rejects absent/orphan/unknown evidence, unknown evidence properties and negative indices", () => {
    for (const evidence of [
      {}, { bedrooms: { turnIndex: -1, quote: "2" } },
      { bedrooms: { turnIndex: 0.5, quote: "2" } },
      { bedrooms: { turnIndex: 0, quote: "2", fabricated: true } },
      { bedrooms: { turnIndex: 0, quote: "2" }, customerName: { turnIndex: 0, quote: "Maya" } },
      { price: { turnIndex: 0, quote: "2" } },
    ]) expect(smsBookingQuoteUpdateSchema.safeParse(update({ bedrooms: 2 }, { evidence: evidence as any })).success).toBe(false);
    expect(smsBookingQuoteUpdateSchema.safeParse(update({ bedrooms: undefined }, { evidence: { bedrooms: { turnIndex: 0, quote: "2" } } })).success).toBe(false);
  });
});

describe("pure progressive qualification and canonical parity", () => {
  it("handles a routine incomplete quote without throwing or guessing", () => {
    const result = run({ bedrooms: 2 }, { action: "collect" });
    expect(result.preview).toBeNull(); expect(result.input).toBeNull();
    expect(result.state.fields).toEqual({ bedrooms: 2, pricingMode: "home", homeType: "House", maidCount: 1, hourCount: 1 });
// Owner, 2026-12-08: frequency is never a missing detail (LeadFlow never asks it; an undecided booking is one-time).
    expect(result.missing).toEqual(expect.arrayContaining(["serviceId", "bathrooms", "condition", "extras", "extrasConfirmed", "customerName", "address", "requestedLocalDate", "requestedLocalTime"]));
    expect(result.missing).not.toContain("recurrence");
    for (const key of ["pricingMode", "homeType", "maidCount", "hourCount"]) expect(result.missing).not.toContain(key);
    expect(result.state.evidence).not.toHaveProperty("pricingMode"); expect(result.state.evidence).not.toHaveProperty("homeType");
    expect(result.state).toMatchObject({ version: 1, revision: 1, sessionId: 42, customerPhone: PHONE, receivingPhoneNumberId: LINE, quoteId: "inbound-1", link: null });
  });
  it("adds only the approved unknown-property default and structural home staffing, not other pricing facts", () => {
    const result = run({ pricingMode: "home" }, { action: "collect" });
    expect(result.state.fields).toEqual({ pricingMode: "home", homeType: "House", maidCount: 1, hourCount: 1 });
    expect(result.state.evidence).not.toHaveProperty("maidCount");
    expect(result.missing).not.toContain("maidCount"); expect(result.missing).not.toContain("hourCount");
// Owner, 2026-12-08: frequency is never a missing detail (LeadFlow never asks it; an undecided booking is one-time).
    expect(result.missing).toEqual(expect.arrayContaining(["extras", "extrasConfirmed"]));
  });
  // Owner, 2026-12-08: only "link" (the customer is ready to book) books; "quote" is price only (tests below).
  it.each(["link"] as const)("makes a complete canonical preview and bound link input with verified SMS identity for %s", action => {
    const result = run(fullFields, { action });
    expect(result.missing).toEqual([]); expect(result.preview?.success).toBe(true);
    if (!result.preview?.success) throw new Error("Missing preview");
    expect(result.preview.priceSnapshot).toEqual(createPublicBookingPriceSnapshot(pricing));
    expect(result.preview).toMatchObject({ currentLocalDate: "2026-11-17", currentLocalTime: "12:00", bookingConfirmed: false, reservationConfirmed: false });
    expect(result.input).toEqual({
      customerName: fullFields.customerName, customerPhone: PHONE, address: fullFields.address,
      requestedLocalDate: fullFields.requestedLocalDate, requestedLocalTime: fullFields.requestedLocalTime,
      pricing, notes: [],
    });
    const send = { ...result.input, extrasConfirmed: true, smsNumberConfirmed: true };
    expect(smsBookingQuoteSendInputSchema.safeParse(send).success).toBe(true);
    const call = callBookingQuoteSendInputSchema.safeParse(send);
    expect(call.success).toBe(false);
    if (call.success) throw new Error("Voice confirmations must remain required");
    expect(call.error.issues.map(issue => issue.path.join("."))).toEqual(["customerNameConfirmed", "city", "addressConfirmed"]);
    for (const key of ["customerNameConfirmed", "city", "addressConfirmed"]) {
      expect(result.input).not.toHaveProperty(key); expect(result.state.fields).not.toHaveProperty(key);
    }
    expect(result.input).not.toHaveProperty("token"); expect(result.state.link).toBeNull();
  });
  describe("price only (owner, 2026-12-08): a price request never books", () => {
    const priceFacts = { serviceId: "deep" as const, bedrooms: 2, bathrooms: 1, condition: 6 };
    it("prices from the pricing facts alone: no name, address, date, time, frequency or extras needed", () => {
      const result = run(priceFacts, { action: "quote" });
      expect(result.input).toBeNull();
      expect(result.priceMissing).toEqual([]);
      expect(result.priceOnly?.recurrenceUndecided).toBe(true);
      const expected = createPublicBookingPriceSnapshot({ ...pricing, ...priceFacts, extras: [], recurrence: "one-time" });
      expect(result.priceOnly?.preview.priceSnapshot).toEqual(expected);
      // Undecided frequency and extras are priced, never saved as the customer's choice.
      expect(result.state.fields.recurrence).toBeUndefined();
      expect(result.state.fields.extras).toBeUndefined();
      // Owner, 2026-12-08: frequency is never a missing detail.
      expect(result.missing).toEqual(expect.arrayContaining(["extras", "extrasConfirmed", "customerName", "address", "requestedLocalDate", "requestedLocalTime"]));
    });
    it("uses the customer's chosen frequency and extras when known", () => {
      const result = run({ ...priceFacts, recurrence: "biweekly", extras: [{ id: "inside-oven", quantity: 1 }] }, { action: "quote" });
      expect(result.priceOnly?.recurrenceUndecided).toBe(false);
      expect(result.priceOnly?.preview.priceSnapshot).toEqual(createPublicBookingPriceSnapshot({ ...pricing, ...priceFacts, recurrence: "biweekly", extras: [{ id: "inside-oven", quantity: 1 }] }));
    });
    it("a complete quote with every booking detail still never books (no execution input)", () => {
      const result = run(fullFields, { action: "quote" });
      expect(result.input).toBeNull(); expect(result.priceOnly).not.toBeNull(); expect(result.missing).toEqual([]);
    });
    it("names only missing pricing facts", () => {
      const result = run({ serviceId: "deep", bedrooms: 2 }, { action: "quote" });
      expect(result.priceOnly).toBeNull();
      // Owner, 2026-12-08: an unknown condition doesn't hold up a price (it is priced as normal and says so).
      expect(result.priceMissing).toEqual(["bathrooms"]);
    });
    it.each(["collect", "link"] as const)("is not computed for %s", action => {
      expect(run(priceFacts, { action }).priceOnly).toBeNull();
    });
  });
  it("does not return execution input for collect even with every required fact", () => {
    const result = run(fullFields, { action: "collect" });
    expect(result.preview?.success).toBe(true); expect(result.input).toBeNull();
  });
  it.each(["quote", "link"] as const)("can internally preview %s pricing while contact/date/time remain missing without authorizing a link", action => {
    const result = run({ ...pricing, extrasConfirmed: true }, { action });
    expect(result.preview?.success).toBe(true); expect(result.input).toBeNull();
    if (!result.preview?.success) throw new Error("Internal canonical pricing preview must remain valid");
    expect(result.preview.priceSnapshot).toEqual(createPublicBookingPriceSnapshot(pricing));
    expect(result.missing).toEqual(["customerName", "address", "requestedLocalDate", "requestedLocalTime"]);
    expect(createSmsBookingQuoteMissingQuestion(result, action)).toBe(action === "quote" ? null : "What name would you like to use for your cleaning quote?");
    for (const key of result.missing) expect(result.state.fields).not.toHaveProperty(key);
  });
  it.each([
    { field: "customerName", question: "What name would you like to use for your cleaning quote?" },
    { field: "address", question: "What is the address for your cleaning?" },
    { field: "requestedLocalDate", question: "Which upcoming date would you prefer for your cleaning?" },
    { field: "requestedLocalTime", question: "What time would you prefer for your cleaning?" },
  ] as const)("requires $field before either quote or link can return execution input", ({ field, question }) => {
    for (const action of ["quote", "link"] as const) {
      const fields = { ...fullFields }; delete fields[field];
      const result = run(fields, { action });
      expect(result.preview?.success).toBe(true); expect(result.input).toBeNull();
      expect(result.missing).toEqual([field]); expect(result.state.fields).not.toHaveProperty(field);
      expect(createSmsBookingQuoteMissingQuestion(result, action)).toBe(action === "quote" ? null : question);
    }
  });
  it.each(["home", "hourly"] as const)("matches every service and recurrence using the canonical engine in %s mode", pricingMode => {
    for (const serviceId of ["standard", "deep", "moveout"] as const) {
      for (const recurrence of ["one-time", "weekly", "biweekly", "monthly"] as const) {
        const expectedPricing = { ...pricing, pricingMode, serviceId, recurrence, condition: 8,
          maidCount: pricingMode === "home" ? 1 : 3, hourCount: pricingMode === "home" ? 1 : 4,
          extras: [{ id: "inside-fridge", quantity: 2 }, { id: "interior-windows", quantity: 7 }] };
        const result = run({ ...fullFields, ...expectedPricing });
        if (!result.preview?.success) throw new Error("Canonical preview missing");
        expect(result.preview.priceSnapshot).toEqual(createPublicBookingPriceSnapshot(expectedPricing));
      }
    }
  });
  it("preserves actual hourly counts and requires them if not supplied", () => {
    expect(run({ ...fullFields, pricingMode: "hourly", maidCount: 3, hourCount: 4 }).input?.pricing).toMatchObject({ pricingMode: "hourly", maidCount: 3, hourCount: 4 });
    const { maidCount: _maid, hourCount: _hour, ...fields } = fullFields;
    const result = run({ ...fields, pricingMode: "hourly" });
    expect(result.missing).toEqual(["maidCount", "hourCount"]); expect(result.preview).toBeNull();
  });
  it("requires actual staffing when switching from home to hourly", () => {
    const result = nextTurn(run().state, { pricingMode: "hourly" }, "Actually quote hourly.").result;
    expect(result.state.fields).not.toHaveProperty("maidCount"); expect(result.state.fields).not.toHaveProperty("hourCount");
    expect(result.missing).toEqual(["maidCount", "hourCount"]); expect(result.input).toBeNull();
    const real = nextTurn(run().state, { pricingMode: "hourly", maidCount: 2, hourCount: 3 }, "Actually hourly, two maids for three hours.").result;
    expect(real.preview?.success).toBe(true); expect(real.state.fields).toMatchObject({ maidCount: 2, hourCount: 3 });
  });
  it("merges multiple customer turns and corrections without re-asking or erasing notes", () => {
    const first = run({ customerName: "Maya Lane", bedrooms: 2, notes: ["Gate code at arrival"] }, { action: "collect" });
    const second = nextTurn(first.state, { bedrooms: 3, bathrooms: 2, pricingMode: "home" }, "Actually 3 bedrooms, 2 baths, home pricing.");
    const { customerName: _name, bedrooms: _bed, bathrooms: _bath, pricingMode: _mode, maidCount: _maid, hourCount: _hour, ...remaining } = fullFields;
    const third = nextTurn(second.result.state, remaining, "Complete my new cleaning quote with these details, no extras confirmed.", { action: "link" }, second.ctx.originalConversation).result;
    expect(third.state.fields).toMatchObject({ customerName: "Maya Lane", bedrooms: 3, bathrooms: 2, notes: ["Gate code at arrival"], maidCount: 1, hourCount: 1 });
    expect(third.missing).toEqual([]); expect(third.input?.pricing.bedrooms).toBe(3);
    expect(third.state).toMatchObject({ revision: 3, quoteId: "inbound-1" });
    expect(third.state.evidence.bedrooms?.turnIndex).toBe(1); expect(third.state.evidence.serviceId?.turnIndex).toBe(2);
  });
  it("allows volunteered email and explicit null clear without keeping the old address", () => {
    const first = run({ ...fullFields, customerEmail: "maya@example.test" });
    const next = nextTurn(first.state, { customerEmail: null }, "Please remove that email from this quote.", { action: "link" }).result;
    expect(next.state.fields.customerEmail).toBeNull(); expect(next.input).not.toHaveProperty("customerEmail");
    expect(next.missing).not.toContain("customerEmail");
  });
  it("does not mutate supplied state, patches, context or nested extras", () => {
    const state = withLink(); const patch = update(); const ctx = context();
    const before = structuredClone({ state, patch, ctx });
    const result = advanceSmsBookingQuote(state, patch, ctx);
    expect({ state, patch, ctx }).toEqual(before);
    result.state.fields.extras!.push({ id: "inside-oven", quantity: 1 });
    expect({ state, patch, ctx }).toEqual(before);
  });
});

describe("booking intent is checked in code (owner, 2026-12-08)", () => {
  // A conversation where every booking detail is already known: Instinct asked about the time, and the customer answered.
  const asked = [
    { role: "customer", content: "My Thumbtack request: standard cleaning, 2 bed 2 bath", thumbtackRequest: true },
    { role: "user", content: fullText, providerMessageId: "inbound-0" },
    { role: "assistant", content: "Thanks Maya! What time Wednesday works best for you?" },
  ];
  function reply(text: string, history: any[], intent: SmsBookingQuoteUpdate["bookingIntent"], fields: SmsBookingQuoteFields = fullFields) {
    const turns = [...history, { role: "user", content: text, providerMessageId: "inbound-current" }];
    const ctx = context(text, { binding: { ...context().binding, providerMessageId: "inbound-current", inboundText: text }, originalConversation: turns });
    const patch: SmsBookingQuoteUpdate = { action: "link", intentEvidenceQuote: text, fields,
      evidence: Object.fromEntries(Object.keys(fields).map(key => [key, { turnIndex: 1, quote: fullText }])),
      ...(intent ? { bookingIntent: intent } : {}) };
    return advanceSmsBookingQuote(null, patch, ctx);
  }
  const current = asked.length; // the customer's reply
  it("every booking detail known but no request to book: nothing is booked; the price is given instead", () => {
    const result = reply("10", asked, undefined);
    expect(result.input).toBeNull(); expect(result.action).toBe("quote"); expect(result.bookingBlocked).toMatch(/didn't point at the customer asking to book/);
    expect(result.priceOnly).not.toBeNull();
  });
  it("answering our question about a time is not agreeing to book, even when Instinct calls it an accepted offer", () => {
    const result = reply("10", asked, { kind: "accepted_offer", customerTurnIndex: current, offerTurnIndex: 2 });
    expect(result.input).toBeNull(); expect(result.action).toBe("quote");
    expect(result.bookingBlocked).toMatch(/didn't offer to book/);
  });
  it("saying yes to our actual offer to book books right away, with no extra confirmation", () => {
    const offered = [...asked.slice(0, 2), { role: "assistant", content: "Your price is below. Want me to book Wednesday at 10 AM for you? 😊" }];
    const result = reply("Yes please", offered, { kind: "accepted_offer", customerTurnIndex: current, offerTurnIndex: 2 });
    expect(result.bookingBlocked).toBeNull(); expect(result.action).toBe("link"); expect(result.input).not.toBeNull();
  });
  it("a Spanish offer to book counts too", () => {
    const offered = [...asked.slice(0, 2), { role: "assistant", content: "¿Quieres que te reserve el miércoles a las 10?" }];
    expect(reply("Sí", offered, { kind: "accepted_offer", customerTurnIndex: current, offerTurnIndex: 2 }).input).not.toBeNull();
  });
  // Owner, 2026-12-08 (sales v5): every quote ends with a natural closing question that invites them to book. Answering it with
  // a day or time is a yes, through the same unchanged consent check; each wording (English and Spanish) is one.
  it("answering the quote's closing question with a day books; each closing question counts as an offer to book", () => {
    const snapshot = createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: "standard", bedrooms: 2, bathrooms: 2, homeType: "House", condition: 5,
      maidCount: 1, hourCount: 1, extras: [], recurrence: "one-time" });
    const quoteText = renderSmsBookingPriceOnlyText("Perfect, thanks Maya! 😊 Here's your quote:", null, snapshot, true);
    const quoted = [...asked.slice(0, 2), { role: "assistant", content: quoteText }];
    const result = reply("Wednesday at 10 works", quoted, { kind: "accepted_offer", customerTurnIndex: current, offerTurnIndex: 2 });
    expect(result.bookingBlocked).toBeNull(); expect(result.action).toBe("link"); expect(result.input).not.toBeNull();
    for (const language of ["en", "es"] as const) {
      for (const [date, time] of [[null, null], ["Wednesday, December 16", null], ["Wednesday, December 16", language === "es" ? "10:00 a.m." : "10:00 AM"]] as const) {
        expect(isBookingOffer(smsQuoteClosingQuestion(language, date, time))).toBe(true);
      }
    }
  });
  // Owner, 2026-12-08 (sales v5 rehearsal ④): a yes to the quote's closing question still counts after we asked for the
  // remaining details. The unchanged check accepts it when Instinct cites that yes and the quote it answered; a detail
  // question is still never an offer to book in itself.
  it("a yes to the quote, followed by our question for the remaining details, still books when that yes is cited", () => {
    const snapshot = createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: "standard", bedrooms: 2, bathrooms: 2, homeType: "House", condition: 5,
      maidCount: 1, hourCount: 1, extras: [], recurrence: "one-time" });
    const quoteText = renderSmsBookingPriceOnlyText("Perfect, thanks! 😊 Here's your quote:", null, snapshot, true);
    const history = [...asked.slice(0, 2), { role: "assistant", content: quoteText },
      { role: "user", content: "10am works for me.", providerMessageId: "inbound-3" },
      { role: "assistant", content: "Great, 10 AM it is! 😊 To get your first cleaning booked, what's the address, and your name?" }];
    const cited = reply("Avery Fictional, 9 Sample St", history, { kind: "accepted_offer", customerTurnIndex: 3, offerTurnIndex: 2 });
    expect(cited.bookingBlocked).toBeNull(); expect(cited.action).toBe("link"); expect(cited.input).not.toBeNull();
    const detailQuestion = reply("Avery Fictional, 9 Sample St", history, { kind: "accepted_offer", customerTurnIndex: history.length, offerTurnIndex: 4 });
    expect(detailQuestion.input).toBeNull(); expect(detailQuestion.bookingBlocked).toMatch(/didn't offer to book/);
  });
  it("the customer asking to book books right away", () => {
    const result = reply("Let's book it for Wednesday at 10", asked, { kind: "asked_to_book", customerTurnIndex: current });
    expect(result.bookingBlocked).toBeNull(); expect(result.input).not.toBeNull();
  });
  it("an invitation that isn't a question, or an older offer answered after another message, doesn't count", () => {
    const invitation = [...asked.slice(0, 2), { role: "assistant", content: "Whenever you're ready to book, just let me know!" }];
    expect(reply("Wednesday", invitation, { kind: "accepted_offer", customerTurnIndex: current, offerTurnIndex: 2 }).input).toBeNull();
    const older = [...asked.slice(0, 2), { role: "assistant", content: "Want me to book it?" }, { role: "assistant", content: "What time works best?" }];
    const result = reply("10", older, { kind: "accepted_offer", customerTurnIndex: older.length, offerTurnIndex: 2 });
    expect(result.input).toBeNull(); expect(result.bookingBlocked).toMatch(/doesn't answer our latest message/);
  });
  it("the Thumbtack request, our own message or a staff text never count as the customer asking to book", () => {
    expect(reply("10", asked, { kind: "asked_to_book", customerTurnIndex: 0 }).bookingBlocked).toMatch(/Thumbtack request asks for a quote/);
    expect(reply("10", asked, { kind: "asked_to_book", customerTurnIndex: 2 }).bookingBlocked).toMatch(/isn't the customer's own text/);
    const staff = [...asked, { role: "assistant", content: "Book me in please", senderName: "Rizalina Dunay" }];
    expect(reply("ok", staff, { kind: "asked_to_book", customerTurnIndex: 3 }).input).toBeNull();
  });
  it("a blocked booking never saves anything a booking would", () => {
    const result = reply("10", asked, undefined);
    expect(result.state.link).toBeNull(); expect(result.recurrenceDefaulted).toBe(false);
  });
});

describe("frequency not decided at booking (owner, 2026-12-08)", () => {
  const { recurrence: _recurrence, ...undecided } = fullFields;
  it("the first cleaning is booked as one-time and LeadFlow never asks about frequency", () => {
    const result = run(undecided);
    expect(result.missing).toEqual([]); expect(result.recurrenceDefaulted).toBe(true);
    expect(result.input?.pricing.recurrence).toBe("one-time");
    expect(createSmsBookingQuoteMissingQuestion(result, "link")).toBeNull();
  });
  it("with another detail still missing, that detail is asked for, never frequency, and one-time is not saved yet", () => {
    const { address: _address, ...noAddress } = undecided;
    const result = run(noAddress);
    expect(result.missing).toEqual(["address"]); expect(result.recurrenceDefaulted).toBe(false);
    expect(result.state.fields.recurrence).toBeUndefined();
    expect(createSmsBookingQuoteMissingQuestion(result, "link")).toBe("What is the address for your cleaning?");
  });
  it("a chosen frequency is kept as chosen", () => {
    const result = run({ ...fullFields, recurrence: "biweekly" });
    expect(result.recurrenceDefaulted).toBe(false); expect(result.input?.pricing.recurrence).toBe("biweekly");
  });
});

describe("condition not known yet (owner, 2026-12-08)", () => {
  it("the price is for normal condition, is marked as assumed, and the condition is never saved", () => {
    const result = run({ serviceId: "deep", bedrooms: 1, bathrooms: 1 }, { action: "quote" });
    expect(result.priceOnly?.conditionAssumed).toBe(true);
    expect(result.priceOnly?.preview.priceSnapshot.input.condition).toBe(5);
    expect(result.priceOnly?.preview.firstCleaningTotalCents).toBe(22700); // the price list's deep 1 bed / 1 bath at normal condition
    expect(result.state.fields.condition).toBeUndefined(); expect(result.state.evidence.condition).toBeUndefined();
  });
  it("a booking still needs the customer's own condition", () => {
    const { condition: _condition, ...noCondition } = fullFields;
    const result = run(noCondition);
    expect(result.input).toBeNull(); expect(result.missing).toEqual(["condition"]);
  });
  it("the customer's own condition is priced as given", () => {
    const result = run({ serviceId: "deep", bedrooms: 1, bathrooms: 1, condition: 7 }, { action: "quote" });
    expect(result.priceOnly?.conditionAssumed).toBe(false); expect(result.priceOnly?.preview.firstCleaningTotalCents).toBe(27200);
  });
});

describe("explicit extras and fresh reconfirmation", () => {
  it("never defaults unmentioned extras to none, even if extrasConfirmed is true", () => {
    const { extras: _extras, ...fields } = fullFields;
    expect(run(fields).missing).toContain("extras");
    expect(run(fields).preview).toBeNull(); expect(run(fields).input).toBeNull();
  });
  it("requires evidence for explicit no extras and confirmation, then accepts canonical []", () => {
    const result = run();
    expect(result.state.fields).toMatchObject({ extras: [], extrasConfirmed: true });
    expect(result.preview?.success).toBe(true);
    // Owner, 2026-12-08 (sales v3): the customer's own "no extras" confirms it; no second confirmation is asked for.
    const { extrasConfirmed: _confirmed, ...stated } = fullFields;
    expect(run(stated).state.fields).toMatchObject({ extras: [], extrasConfirmed: true });
    expect(run(stated).state.evidence.extrasConfirmed).toEqual(run(stated).state.evidence.extras);
    expect(run(stated).missing).not.toContain("extrasConfirmed");
    // Instinct saying it isn't confirmed is kept.
    const unconfirmed = { ...fullFields, extrasConfirmed: false };
    expect(run(unconfirmed).missing).toContain("extrasConfirmed");
    expect(run(unconfirmed).preview).toBeNull();
  });
  it("a clearly requested extra is confirmed by the customer's own words (owner, 2026-12-08, sales v3)", () => {
    const result = nextTurn(withLink(), { extras: [{ id: "inside-oven", quantity: 1 }] }, "Add one oven cleaning.").result;
    expect(result.state.fields.extrasConfirmed).toBe(true);
    expect(result.state.evidence.extrasConfirmed).toEqual(result.state.evidence.extras);
    expect(result.missing).not.toContain("extrasConfirmed");
  });
  it.each([false])("invalidates confirmation when extras change without fresh true: %j", extrasConfirmed => {
    const fields = { extras: [{ id: "inside-oven", quantity: 1 }], ...(extrasConfirmed === undefined ? {} : { extrasConfirmed }) };
    const result = nextTurn(withLink(), fields, "Add one oven cleaning.").result;
    expect(result.state.fields.extrasConfirmed).not.toBe(true);
    expect(result.missing).toContain("extrasConfirmed"); expect(result.preview).toBeNull(); expect(result.state.link).toBeNull();
  });
  it("accepts same-turn explicit reconfirmation after adding extras", () => {
    const result = nextTurn(run().state, { extras: [{ id: "inside-oven", quantity: 1 }], extrasConfirmed: true }, "Add one oven cleaning and that is my complete extras selection.", { action: "link" }).result;
    expect(result.state.fields.extrasConfirmed).toBe(true); expect(result.input?.pricing.extras).toEqual([{ id: "inside-oven", quantity: 1 }]);
  });
  it("rejects a confirmation predating changed extras without failing routine qualification", () => {
    const first = run().state;
    const text = "Add one oven cleaning.";
    const ctx = context(text, { binding: { ...context().binding, providerMessageId: "inbound-2", inboundText: text }, originalConversation: [...context().originalConversation, { role: "user", content: text, opMsgId: "inbound-2" }] });
    const patch = update({ extras: [{ id: "inside-oven", quantity: 1 }], extrasConfirmed: true }, { intentEvidenceQuote: text, evidence: {
      extras: { turnIndex: 1, quote: text }, extrasConfirmed: { turnIndex: 0, quote: "no extras confirmed" },
    } });
    const result = advanceSmsBookingQuote(first, patch, ctx);
    expect(result.missing).toContain("extrasConfirmed"); expect(result.state.fields.extrasConfirmed).toBeUndefined(); expect(result.input).toBeNull();
  });
  it("accepts confirmation on a later turn and preserves selected extras", () => {
    const change = nextTurn(run().state, { extras: [{ id: "inside-fridge", quantity: 2 }] }, "Two fridges please.");
    const confirmed = nextTurn(change.result.state, { extrasConfirmed: true }, "Yes, two fridges and no other extras.", { action: "link" }, change.ctx.originalConversation).result;
    expect(confirmed.missing).toEqual([]); expect(confirmed.input?.pricing.extras).toEqual([{ id: "inside-fridge", quantity: 2 }]);
  });
});

describe("literal inbound evidence and exact identity binding", () => {
  // Owner, 2026-12-02 (#16): the reason quote and each fact's quote no longer have to be word for word.
  it("accepts a reason quote that isn't word for word from the current text", () => {
    const state = run().state;
    expect(() => nextTurn(state, {}, "Thanks", { intentEvidenceQuote: "Please send" })).not.toThrow();
  });
  it("accepts a paraphrased fact quote that still points at a customer message", () => {
    expect(run({ bedrooms: 2 }, { evidence: { bedrooms: { turnIndex: 0, quote: "TWO BEDROOMS" } } }).state.fields.bedrooms).toBe(2);
  });
  // Owner, 2026-12-08: such a fact is left out on its own (never used); the rest of the quote is kept.
  const leftOutAlone = (result: ReturnType<typeof advanceSmsBookingQuote>) => {
    expect(result.state.fields.bedrooms).toBeUndefined(); expect(result.state.evidence?.bedrooms).toBeUndefined();
    expect(result.unbacked).toEqual(["bedrooms"]); expect(result.missing).toContain("bedrooms");
  };
  it.each(["assistant", "agent", "office", "system", "tool"])("does not trust %s statements as field evidence", role => {
    const ctx = context(fullText, { originalConversation: [{ role, content: "2 bedrooms" }, { role: "user", content: fullText, opMsgId: "inbound-1" }] });
    leftOutAlone(advanceSmsBookingQuote(null, update({ bedrooms: 2 }, { evidence: { bedrooms: { turnIndex: 0, quote: "2 bedrooms" } } }), ctx));
  });
  it.each([1, 999])("rejects nonexistent evidence index %s", turnIndex => {
    leftOutAlone(run({ bedrooms: 2 }, { evidence: { bedrooms: { turnIndex, quote: "2 bedrooms" } } }));
  });
  it("accepts old customer facts at original indices across staff turns", () => {
    const text = "Please send my new cleaning quote.";
    const ctx = context(text, { originalConversation: [
      { role: "customer", content: "2 bedrooms", from: "202-555-0123", metadata: JSON.stringify({ sessionId: "42", phoneNumberId: LINE, direction: "incoming" }) },
      { role: "assistant", content: "How many baths?" },
      { role: "user", content: text, opMsgId: "inbound-1" },
    ] });
    const result = advanceSmsBookingQuote(null, update({ bedrooms: 2 }, { intentEvidenceQuote: "Please send", evidence: { bedrooms: { turnIndex: 0, quote: "2 bedrooms" } } }), ctx);
    expect(result.state.fields.bedrooms).toBe(2);
  });
  it.each([
    { sessionId: 43 }, { from: "+12025550999" }, { fromPhone: "+12025550999" },
    { customerPhone: "+12025550999" }, { receivingPhoneNumberId: "PN-other" }, { phoneNumberId: "PN-other" },
    { direction: "outgoing" },
  ])("rejects foreign per-turn identity/direction at root and metadata: %j", foreign => {
    for (const part of [foreign, { metadata: foreign }, { metadata: JSON.stringify(foreign) }]) {
      const ctx = context(fullText, { originalConversation: [
        { role: "user", content: "2 bedrooms", ...part },
        { role: "user", content: fullText, opMsgId: "inbound-1" },
      ] });
      leftOutAlone(advanceSmsBookingQuote(null, update({ bedrooms: 2 }, { evidence: { bedrooms: { turnIndex: 0, quote: "2 bedrooms" } } }), ctx));
    }
  });
  it.each([
    { sessionId: 43 }, { customerPhone: "+12025550999" }, { receivingPhoneNumberId: "PN-other" },
  ])("rejects mismatched stored state identity even on restart: %j", foreign => {
    const state = { ...run().state, ...foreign };
    expect(() => advanceSmsBookingQuote(state, update({}, { restart: true, evidence: {} }), context())).toThrow("SMS_QUOTE_STATE_IDENTITY_MISMATCH");
  });
  it("requires the exact current saved inbound provider event, latest customer text and no prior answer", () => {
    const patch = update({ bedrooms: 2 });
    const histories = [
      [], [{ role: "user", content: fullText }],
      [{ role: "user", content: "Other text", opMsgId: "inbound-1" }],
      [{ role: "user", content: fullText, opMsgId: "inbound-1", providerMessageId: "contradiction" }],
      [{ role: "user", content: fullText, opMsgId: "inbound-1" }, { role: "user", content: "later", opMsgId: "later-id" }],
      [{ role: "user", content: fullText, opMsgId: "inbound-1" }, { role: "assistant", content: "already answered" }],
      [{ role: "user", content: fullText, opMsgId: "inbound-1" }, { role: "user", content: fullText, opMsgId: "inbound-1" }],
    ];
    for (const originalConversation of histories) expect(() => advanceSmsBookingQuote(null, patch, context(fullText, { originalConversation }))).toThrow();
  });
  it.each(["invalid-json", [], 12])("rejects invalid evidence metadata %j", metadata => {
    const ctx = context(fullText, { originalConversation: [{ role: "user", content: fullText, opMsgId: "inbound-1", metadata }] });
    expect(() => advanceSmsBookingQuote(null, update(), ctx)).toThrow();
  });
  it("validates state schemas and rejects orphan stored evidence", () => {
    const state = run().state;
    expect(smsBookingQuoteStateSchema.safeParse(state).success).toBe(true);
    expect(smsBookingQuoteStateSchema.safeParse({ ...state, version: 2 }).success).toBe(false);
    expect(smsBookingQuoteStateSchema.safeParse({ ...state, revision: -1 }).success).toBe(false);
    expect(smsBookingQuoteStateSchema.safeParse({ ...state, fields: {}, evidence: state.evidence }).success).toBe(false);
    expect(smsBookingQuoteStateSchema.safeParse({ ...state, fields: { ...state.fields, price: 1 } }).success).toBe(false);
  });
});

describe("saved names, explicit restarts and existing-link lifetime", () => {
  it("seeds the exact usable saved contact name without customer evidence", () => {
    const ctx = context(); ctx.binding.customerName = "Renée O’Neill";
    const result = advanceSmsBookingQuote(null, update({ bedrooms: 2 }), ctx);
    expect(result.state.fields.customerName).toBe("Renée O’Neill"); expect(result.state.evidence).not.toHaveProperty("customerName");
    expect(result.missing).not.toContain("customerName");
  });
  it.each([null, "", "A", "Unknown", "Test Customer", "PN-example", PHONE, "New Customer", "Contact", "null", "n/a", " Jane Smith "])("does not seed an unusable name %j", customerName => {
    const ctx = context(); ctx.binding.customerName = customerName;
    const result = advanceSmsBookingQuote(null, update({ bedrooms: 2 }), ctx);
    expect(result.state.fields.customerName).toBeUndefined(); expect(result.missing).toContain("customerName");
  });
  it("never overrides a customer-supplied or durable name with saved display name", () => {
    const ctx = context(); ctx.binding.customerName = "Saved Person";
    expect(advanceSmsBookingQuote(null, update(), ctx).state.fields.customerName).toBe("Maya Lane");
    const state = run().state;
    expect(advanceSmsBookingQuote(state, update({}, { evidence: {} }), ctx).state.fields.customerName).toBe("Maya Lane");
  });
  it("retains fields, quote identity and link on ordinary continuing turns", () => {
    const state = withLink();
    const next = nextTurn(state, {}, "Please show my new quote again.", { action: "link" }).result;
    expect(next.state.fields).toEqual(state.fields); expect(next.state.quoteId).toBe("inbound-1");
    expect(next.state.revision).toBe(2); expect(next.state.link).toEqual(state.link); expect(next.input).not.toBeNull();
  });
  it("does not clear the existing link for identical inputs/evidence-only updates", () => {
    const state = withLink();
    const next = nextTurn(state, { bedrooms: 2 }, "Yes, still 2 bedrooms.").result;
    expect(next.state.link).toEqual(state.link);
  });
  it.each([
    { bedrooms: 3 }, { requestedLocalDate: "2026-11-19" }, { requestedLocalTime: "11:00" },
    { address: "456 Other Synthetic Street" }, { customerName: "Maya Corrected" },
    { customerEmail: "new@example.test" }, { notes: ["new gate note"] }, { recurrence: "weekly" as const },
  ])("invalidates old links when canonical inputs change: %j", fields => {
    const next = nextTurn(withLink(), fields, "Please correct these new quote details.").result;
    expect(next.state.link).toBeNull();
  });
  it("does not silently restart even when every fact is corrected", () => {
    const next = nextTurn(withLink(), { ...fullFields, bedrooms: 3 }, "Change all details for my new cleaning quote.").result;
    expect(next.state.quoteId).toBe("inbound-1"); expect(next.state.revision).toBe(2);
  });
  it("restarts ONLY explicitly, clearing old fields/evidence/link and using current provider ID", () => {
    const next = nextTurn(withLink(), { bedrooms: 1 }, "Start a distinct new quote for a 1-bedroom home.", { restart: true }).result;
    expect(next.state).toMatchObject({ revision: 2, quoteId: "inbound-2", fields: { bedrooms: 1 }, link: null });
    expect(next.state.fields).toEqual({ bedrooms: 1, pricingMode: "home", homeType: "House", maidCount: 1, hourCount: 1 }); expect(Object.keys(next.state.evidence)).toEqual(["bedrooms"]);
    expect(next.input).toBeNull(); expect(next.missing).toContain("serviceId"); expect(next.missing).not.toContain("pricingMode");
  });
});

describe("New York NOW, relative-date model resolution, and past preferences", () => {
  it.each([
    { date: "2026-11-16", time: "14:00", missing: ["requestedLocalDate"] },
    { date: "2026-11-17", time: "11:59", missing: ["requestedLocalTime"] },
    { date: "2026-11-17", time: "12:00", missing: [] },
    { date: "2026-11-17", time: "12:01", missing: [] },
    { date: "2026-11-18", time: "00:00", missing: [] },
  ])("qualifies $date $time against actual local now", ({ date, time, missing }) => {
    const result = run({ ...fullFields, requestedLocalDate: date, requestedLocalTime: time });
    expect(result.missing).toEqual(missing); expect(result.input === null).toBe(missing.length > 0);
    expect(result.state.fields).toMatchObject({ requestedLocalDate: date, requestedLocalTime: time });
    expect(result.preview?.success).toBe(true);
  });
  it("uses invocation NOW rather than old inbound receivedAt", () => {
    const ctx = context(); ctx.binding.receivedAt = Date.parse("2026-11-15T17:00:00Z");
    const result = advanceSmsBookingQuote(null, update({ ...fullFields, requestedLocalDate: "2026-11-16" }), ctx);
    expect(result.missing).toEqual(["requestedLocalDate"]); expect(result.input).toBeNull();
  });
  it("requires model-resolved ISO date while allowing literal relative customer wording as evidence", () => {
    const text = "Please send a new quote for tomorrow at half past ten.";
    const ctx = context(text);
    const good = update({ requestedLocalDate: "2026-11-18", requestedLocalTime: "10:30" }, { intentEvidenceQuote: "new quote", evidence: {
      requestedLocalDate: { turnIndex: 0, quote: "tomorrow" }, requestedLocalTime: { turnIndex: 0, quote: "half past ten" },
    } });
    const result = advanceSmsBookingQuote(null, good, ctx);
    expect(result.state.fields).toEqual({ requestedLocalDate: "2026-11-18", requestedLocalTime: "10:30", pricingMode: "home", homeType: "House", maidCount: 1, hourCount: 1 });
    expect(smsBookingQuoteUpdateSchema.safeParse({ ...good, fields: { requestedLocalDate: "tomorrow" } }).success).toBe(false);
    // Owner, 2026-12-02 (#16): a fact quote that isn't word for word is accepted (it still points at the customer's message).
    expect(() => advanceSmsBookingQuote(null, { ...good, evidence: { ...good.evidence, requestedLocalDate: { turnIndex: 0, quote: "2026-11-18" } } }, ctx)).not.toThrow();
  });
  it("does not invent tomorrow/noon when either requested date or time is absent", () => {
    const { requestedLocalDate: _date, requestedLocalTime: _time, ...fields } = fullFields;
    const result = run(fields);
    expect(result.missing).toEqual(["requestedLocalDate", "requestedLocalTime"]);
    expect(result.state.fields).not.toHaveProperty("requestedLocalDate"); expect(result.state.fields).not.toHaveProperty("requestedLocalTime"); expect(result.input).toBeNull();
  });
  it("evaluates New York midnight and does not re-resolve durable tomorrow on a later day", () => {
    const state = run({ ...fullFields, requestedLocalDate: "2026-11-17", requestedLocalTime: "23:59" }).state;
    const patch = update({}, { evidence: {} });
    const before = advanceSmsBookingQuote(state, patch, context(fullText, { nowMs: Date.parse("2026-11-18T04:58:00Z") }));
    expect(before.preview).toMatchObject({ currentLocalDate: "2026-11-17", currentLocalTime: "23:58" });
    expect(before.missing).toEqual([]); expect(before.input).not.toBeNull();
    const after = advanceSmsBookingQuote(state, patch, context(fullText, { nowMs: Date.parse("2026-11-18T05:01:00Z") }));
    expect(after.preview).toMatchObject({ currentLocalDate: "2026-11-18", currentLocalTime: "00:01" });
    expect(after.missing).toEqual(["requestedLocalDate"]); expect(after.input).toBeNull();
    expect(after.state.fields.requestedLocalDate).toBe("2026-11-17");
  });
  it("handles New York year boundary without using the UTC calendar day", () => {
    const patch = update({ ...fullFields, requestedLocalDate: "2026-12-31", requestedLocalTime: "23:59" });
    const result = advanceSmsBookingQuote(null, patch, context(fullText, { nowMs: Date.parse("2027-01-01T04:30:00Z") }));
    expect(result.preview).toMatchObject({ currentLocalDate: "2026-12-31", currentLocalTime: "23:30" });
    expect(result.missing).toEqual([]);
  });
  it("uses summertime New York offset rather than a hardcoded UTC minus five", () => {
    const patch = update({ ...fullFields, requestedLocalDate: "2026-07-15", requestedLocalTime: "12:30" });
    const result = advanceSmsBookingQuote(null, patch, context(fullText, { nowMs: Date.parse("2026-07-15T16:00:00Z") }));
    expect(result.preview).toMatchObject({ currentLocalDate: "2026-07-15", currentLocalTime: "12:00" }); expect(result.missing).toEqual([]);
  });
  it("uses Date.now at invocation when not injected and overrides canonical preview clock coherently", () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-18T05:01:00Z"));
    const ctx = context(); delete ctx.nowMs;
    const result = advanceSmsBookingQuote(null, update(), ctx);
    expect(result.preview).toMatchObject({ currentLocalDate: "2026-11-18", currentLocalTime: "00:01" }); expect(result.missing).toEqual([]);
  });
  it.each([NaN, Infinity, -Infinity])("rejects invalid nowMs %s", nowMs => {
    expect(() => advanceSmsBookingQuote(null, update(), context(fullText, { nowMs }))).toThrow("SMS_QUOTE_INVALID_CLOCK");
  });
});

describe("active SMS text money check does not reject ordinary names or words", () => {
  it.each([
    "Thanks, Maya Pounds. Here are the details for your review.",
    "Thanks, Maya Cents. Do you have any add-ons?",
    "Your surname is Pounds and we can use the saved email.",
    "There are pounds of cleaning supplies at the property.",
    "Gracias, Maya Pounds. ¿Qué fecha prefieres?",
  ])("permits ordinary customer wording: %s", text => {
    expect(() => assertSmsBookingQuoteModelText(text)).not.toThrow();
  });
  it.each([
    "Your quote is 250 dollars.", "Your quote is two hundred pounds.",
    "250dollars", "250euros", "250pesos",
    "The first visit will be 250 US dollars.", "The first visit will be dollars 250.",
    "The first visit will be two hundred US dollars.", "The first visit will be US dollars two hundred.",
    "Serán doscientos pesos.", "Your price is USD 250.", "Your price is $250.",
    "The price is two hundred.", "El precio es doscientos.", "The discount is 20%.",
  ])("still rejects unverified monetary assertions: %s", text => {
    expect(() => assertSmsBookingQuoteModelText(text)).toThrow("SMS_QUOTE_MODEL_PRICE");
  });
});

describe("additive SMS overlay and side-effect-free dependency surface", () => {
  it("contains qualification, canonical-only output and preservation requirements", () => {
    for (const clause of [
      "SMS-ONLY", "complete originalConversation", "previous durable", "one or two related missing questions", "never repeat known",
      "bookingQuote:null", "preserve ALL existing reply/task/checklist behavior", "reschedule or cancellation",
      "1 = already clean", "5 = light / normal", "10 = severe buildup", "Higher means more work",
      "maidCount:1/hourCount:1", "actual customer-provided maid and hour counts", "are confirmed by their own words", "never assume no extras without the customer saying so",
      // Owner, 2026-12-08: pricing is separate from booking. A price is given without booking details, "not sure yet" is a
      // valid frequency answer, and only a customer who is ready to book gets the booking flow. These replace the old
      // clauses "there is no price-only SMS quote", "Use collect until ALL required quote/link details are known", the
      // forced "one-time, weekly, biweekly or monthly" question and "quote with its booking link" / "complete booking on the page".
      "Asking for a price is never permission to book",
      // Owner, 2026-12-08 (sales v5): the normal sales qualification is back. Condition, the extras menu and frequency are
      // asked before a price (a customer who insists gets it right away); a price still needs no name, address, date or time;
      // every quote ends with a natural closing question that invites them to book. Replaces "a price needs no name, address,
      // date, time, frequency or extras".
      "it doesn't need a name, address, date or time", "the condition is part of every price", "offer the full extras menu once",
      "Never silently assume no extras", "always ask whether the customer wants one-time, weekly, biweekly (every 2 weeks) or monthly cleaning, unless they've already said",
      // Owner, 2026-12-08 (sales v5 rehearsal ①): asking about frequency is mandatory; an answer is not. Showing the regular-
      // cleaning prices is no substitute. Replaces "...monthly cleaning rather than defaulting" and "Ask once; don't hold back a
      // price the customer asked for right away to ask it first (that quote shows the regular-cleaning options and savings)".
      "Asking is a required part of every sales conversation (we actively sell regular cleaning); getting an answer is not.",
      "Showing the regular-cleaning prices in the quote is never a substitute for asking.",
      "if they're undecided, don't know or don't want to answer, that's fine; never ask about frequency again, leave recurrence out, and continue without holding back the price.",
      "settled and you've asked about frequency, send the quote",
      // Owner, 2026-12-08 (after the sales v5 release): one meaningful sales question per text, waiting for each answer:
      // condition, then the extras menu, then how often. Replaces "the condition and extras (one text)", "ask one or two
      // related questions per text", "in the same text as the condition question", "in the same text as the condition and
      // extras questions" and "Separate the condition question and extras list with a blank line".
      "the condition, then the extras, then how often",
      "Ask one meaningful sales question per text and wait for the answer: a natural conversation, not a questionnaire (simple related questions, like bedrooms and bathrooms, can go together).",
      "accept everything the customer volunteers without asking it again",
      "offer the full extras menu once (layout below), in its own text after the condition",
      "Ask it in its own text, after the extras, before the quote.",
      "Removing repetition never means skipping a useful sales question", "use the customer's first name", "send the quote (its closing question asks for the day), then get the rest and book", "is booked right away (the booking text shows the price)",
      "What day works best to book your first cleaning?",
      // Owner, 2026-12-08 (sales v5 rehearsal): once the customer has agreed, the remaining details are collected and the
      // cleaning booked without resending the quote or asking again; customers never hear about availability checks or other
      // internal limitations. Replaces "Never say a time is available, open or free: availability isn't checked here."
      "That yes still stands while you collect what's missing", "citing that same offer and their reply to it, without resending the quote or asking again whether to book",
      "Never say a time is available, open or free, and never mention availability checks or any other internal system limitation to the customer.",
      "\"not sure yet\" is a valid answer", "no special phrase or extra confirmation is needed",
      "The server appends the verified price for quote (no link)", "don't ask them to confirm again", "source turn timing",
      "MUST NOT contain ANY dollar price",
      "Never claim anything was saved, sent, booked", "same-day future", "never default tomorrow/noon", "zero-based",
    ]) expect(SMS_BOOKING_QUOTE_INSTRUCTIONS).toContain(clause);
    for (const bundled of ["(one text)", "one or two related questions per text", "in the same text as the condition",
      "Separate the condition question and extras list"]) expect(SMS_BOOKING_QUOTE_INSTRUCTIONS).not.toContain(bundled);
    for (const id of Object.keys(PUBLIC_BOOKING_PRICED_EXTRAS)) expect(SMS_BOOKING_QUOTE_INSTRUCTIONS).toContain(id);
  });
  it("imports only passive canonical schemas/pricing/normalizer and contains no execution capability", () => {
    const source = readFileSync(new URL("./smsBookingQuote.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/\b(?:getDb|sendSms|fetch|runInitialLeadDraft|executeCallBookingQuoteTool|createCustomerBookingLink)\s*\(/);
    expect(source).not.toMatch(/from ["'][^"']*(?:db|openphone|Application|Store|claudeAgentClient)["']/);
    expect(source).toContain("previewCallBookingQuote({ pricing, extrasConfirmed: true })");
    expect(source).toContain("smsBookingQuoteSendInputSchema.parse({");
    expect(source).not.toContain("callBookingQuoteSendInputSchema");
  });
});
