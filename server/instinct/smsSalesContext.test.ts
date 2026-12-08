import { describe, expect, it } from "vitest";
import type { SmsBookingQuoteAdvanceResult } from "./smsBookingQuote";
import { conversationSoFar, smsLeadflowFeedback } from "./smsSalesContext";

// Owner, 2026-12-08 (sales v3): Instinct leads; LeadFlow only says what a booking or a price still needs.
const advanced = (changes: Partial<SmsBookingQuoteAdvanceResult>) => ({ input: null, preview: null, missing: [], unbacked: [],
  priceOnly: null, priceMissing: [], bookingBlocked: null, ...changes }) as unknown as SmsBookingQuoteAdvanceResult;

describe("smsLeadflowFeedback", () => {
  it("is null when the booking or price can be done, or nothing was asked for", () => {
    expect(smsLeadflowFeedback(advanced({ input: {} as any, preview: { success: true } as any }), "link")).toBeNull();
    expect(smsLeadflowFeedback(advanced({ priceOnly: {} as any }), "quote")).toBeNull();
    expect(smsLeadflowFeedback(advanced({ missing: ["address"] }), "collect")).toBeNull();
  });
  it("says in plain words what a booking still needs, without writing the reply", () => {
    const feedback = smsLeadflowFeedback(advanced({ missing: ["address", "requestedLocalTime", "extrasConfirmed"] }), "link")!;
    expect(feedback).toMatchObject({ notDone: "booking", reason: "some details a booking needs are still missing",
      stillNeeded: ["the address", "the time, agreed by the customer", "whether they'd like any extras"] });
    expect(feedback.instruction).toContain("Don't just list missing fields"); expect(feedback).not.toHaveProperty("notTaken");
  });
  it("explains a booking the customer hasn't agreed to, and details that weren't taken", () => {
    const feedback = smsLeadflowFeedback(advanced({ bookingBlocked: "no offer to book before their reply", unbacked: ["address"], missing: ["address"] }), "link")!;
    expect(feedback.reason).toContain("hasn't clearly agreed to book: no offer to book before their reply");
    expect(feedback.notTaken).toEqual(["the address"]);
  });
  it("covers a price that can't be given yet", () => {
    expect(smsLeadflowFeedback(advanced({ priceMissing: ["bedrooms"] }), "quote")).toMatchObject({ notDone: "price",
      stillNeeded: ["the number of bedrooms being cleaned"] });
    expect(smsLeadflowFeedback(advanced({}), "quote")?.reason).toBe("the price list couldn't price these details");
  });
});

describe("conversationSoFar", () => {
  it("is null when we haven't asked anything", () => {
    expect(conversationSoFar([{ role: "user", content: "Hi" }, { role: "assistant", content: "Thanks for reaching out." }])).toBeNull();
  });
  it("counts our questions by kind (statements and the customer's questions don't count)", () => {
    const result = conversationSoFar([
      { role: "assistant", content: "What day works for you? And what's the address?" },
      { role: "user", content: "What day is open?" },
      { role: "assistant", content: "We clean Monday to Saturday. Which day would you like?" },
      { role: "user", content: "Friday" },
      { role: "assistant", content: "Great, Friday it is. Want me to book it for you? 😊" },
    ])!;
    expect(result.yourRecentQuestions).toEqual([
      { about: "the day or time", times: 2, customerTextsSince: 1 },
      { about: "the address", times: 1, customerTextsSince: 2 },
      { about: "an offer to book", times: 1, customerTextsSince: 0 },
    ]);
  });
  it("an invitation to book written as a statement counts as an offer to book (owner, 2026-12-08)", () => {
    const result = conversationSoFar([
      { role: "assistant", content: "That comes to $180. Whenever you're ready, just say so and I'll book it for you." },
      { role: "user", content: "Do you bring supplies?" },
      { role: "assistant", content: "Yes, we bring everything. Just say the word and I'll get you booked." },
      { role: "user", content: "ok" },
      { role: "assistant", content: "I can book it whenever you like! 😊" },
    ])!;
    expect(result.yourRecentQuestions).toEqual([{ about: "an offer to book", times: 3, customerTextsSince: 0 }]);
  });
  it("ordinary statements about a booking are not offers", () => {
    expect(conversationSoFar([
      { role: "assistant", content: "Your booking is confirmed for Friday." },
      { role: "assistant", content: "We book cleanings Monday to Saturday." },
      { role: "assistant", content: "I booked you in for 10 AM, see you then!" },
    ])).toBeNull();
  });
  it("looks only at our last 10 texts", () => {
    const turns = Array.from({ length: 12 }, (_, index) => ({ role: "assistant", content: index < 2 ? "What's the address?" : "Thanks!" }));
    expect(conversationSoFar(turns)).toBeNull();
  });
});
