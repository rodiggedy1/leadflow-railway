/**
 * Owner, 2026-12-08 (sales v3): Instinct leads the conversation; LeadFlow only enforces what a booking or a price needs.
 *
 *  - leadflowFeedback: when Instinct tried to book (or give a price) and LeadFlow couldn't do it, LeadFlow does NOT write the
 *    customer's reply itself. It tells Instinct what wasn't done and why (still-needed details, or a booking agreement that
 *    didn't check out), and Instinct answers the same message again in its own words. Nothing is sent before that.
 *  - conversationSoFar: a light summary of the questions and booking offers in our recent texts, for Instinct's judgment.
 *    It is information only: nothing is blocked or limited because of it.
 */
import { isBookingOffer, type SmsBookingQuoteAdvanceResult, type SmsBookingQuoteUpdate } from "./smsBookingQuote";

const PLAIN: Record<string, string> = {
  pricingMode: "home or hourly cleaning", serviceId: "the type of cleaning (standard, deep or move-out)",
  bedrooms: "the number of bedrooms being cleaned", bathrooms: "the number of bathrooms being cleaned", homeType: "the type of home",
  condition: "how much cleaning it needs (1 to 10); the customer's own answer", maidCount: "how many cleaners (hourly)", hourCount: "how many hours (hourly)",
  extras: "whether they'd like any extras", extrasConfirmed: "whether they'd like any extras", customerName: "their name", address: "the address",
  requestedLocalDate: "the day (a future date)", requestedLocalTime: "the time, agreed by the customer",
};
const plain = (keys: readonly string[]) => Array.from(new Set(keys.map(key => PLAIN[key] ?? key)));

export interface SmsLeadflowFeedback {
  notDone: "booking" | "price";
  reason: string;
  stillNeeded: string[];
  /** Details in that answer left out because their evidence didn't point at one of the customer's own messages. */
  notTaken?: string[];
  instruction: string;
}
export const LEADFLOW_FEEDBACK_INSTRUCTION = "Your previous answer to this same message was NOT sent. Write your answer again. Nothing is booked: never say or "
  + "imply it is. Handle this the way a good salesperson would, in your own words: if the customer wants to book, ask for what's still "
  + "needed naturally (together when that's sensible); you can give the price now (action quote) and come back to the rest when it "
  + "matters; or simply answer what they asked. Don't just list missing fields. If the customer did give a detail that wasn't taken, "
  + "cite their own message for it (its turnIndex).";

/** What LeadFlow couldn't do with Instinct's answer, or null when the answer can be used as it is. */
export function smsLeadflowFeedback(advanced: SmsBookingQuoteAdvanceResult, requested: SmsBookingQuoteUpdate["action"]): SmsLeadflowFeedback | null {
  const notTaken = advanced.unbacked.length ? { notTaken: plain(advanced.unbacked) } : {};
  if (requested === "link" && !(advanced.input !== null && advanced.preview?.success)) {
    if (advanced.bookingBlocked) return { notDone: "booking", ...notTaken, instruction: LEADFLOW_FEEDBACK_INSTRUCTION,
      reason: `the customer hasn't clearly agreed to book: ${advanced.bookingBlocked}. Book only when they ask to book or say yes to your offer to book.`,
      stillNeeded: plain(advanced.missing) };
    return { notDone: "booking", ...notTaken, instruction: LEADFLOW_FEEDBACK_INSTRUCTION,
      reason: advanced.missing.length ? "some details a booking needs are still missing" : "the price list couldn't price these details",
      stillNeeded: plain(advanced.missing) };
  }
  if (requested === "quote" && !advanced.priceOnly) return { notDone: "price", ...notTaken, instruction: LEADFLOW_FEEDBACK_INSTRUCTION,
    reason: (advanced.priceMissing ?? []).length ? "some details the price needs are still missing" : "the price list couldn't price these details",
    stillNeeded: plain(advanced.priceMissing ?? []) };
  return null;
}

const OURS = ["assistant", "agent", "office"];
const KINDS: Array<[string, RegExp]> = [
  ["the day or time", /\b(?:day|date|time|when|morning|afternoon|evening)\b|\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/i],
  ["the address", /\baddress\b/i],
  ["their name", /\bname\b/i],
  ["how much cleaning it needs", /\b1 to 10\b|\bcondition\b|how much cleaning/i],
  ["extras", /\bextras?\b|\badd-?ons?\b/i],
  ["how often (frequency)", /\bone[- ]time\b|how often|\bregular\b|\bweekly\b|\bmonthly\b|\bbi-?weekly\b/i],
  ["the home's size", /\bbed(?:room)?s?\b|\bbath(?:room)?s?\b|\bstudio\b/i],
  ["the type of cleaning", /\bstandard\b|\bdeep\b|\bmove[- ]?out\b/i],
];
const QUESTION = new RegExp(String.raw`\?[\s\p{Extended_Pictographic}️‍]*$`, "u");
/** An invitation to book written as a statement ("Whenever you're ready, just say so and I'll book it for you"). Owner,
 * 2026-12-08: the same invitation in other words is still an offer to book. */
const INVITATION = /\bbook\b[^.!?\n]*\b(?:whenever|when(?:ever)? you'?re ready|just (?:say|let me know|tell me|text))|\b(?:whenever|when you'?re ready|just say (?:so|the word))\b[^.!?\n]*\bbook(?:ed)?\b/i;

/** Questions and booking offers in our last texts (up to 10), by kind, with how many customer texts came after the last one. */
export function conversationSoFar(conversation: any[]): { yourRecentQuestions: Array<{ about: string; times: number; customerTextsSince: number }>; note: string } | null {
  const ours = conversation.map((turn, index) => ({ turn, index })).filter(({ turn }) => OURS.includes(String(turn?.role)) && typeof turn?.content === "string").slice(-10);
  const counts = new Map<string, { times: number; last: number }>();
  for (const { turn, index } of ours) {
    const all = String(turn.content).split(/(?<=[.!?])\s+|\n+/);
    const sentences = all.filter(sentence => QUESTION.test(sentence));
    const kinds = new Set<string>(all.some(sentence => !QUESTION.test(sentence) && INVITATION.test(sentence)) ? ["an offer to book"] : []);
    for (const sentence of sentences) {
      if (isBookingOffer(sentence)) { kinds.add("an offer to book"); continue; }
      for (const [kind, pattern] of KINDS) if (pattern.test(sentence)) kinds.add(kind);
    }
    for (const kind of Array.from(kinds)) counts.set(kind, { times: (counts.get(kind)?.times ?? 0) + 1, last: index });
  }
  if (!counts.size) return null;
  const customerTextsSince = (index: number) => conversation.slice(index + 1).filter(turn => ["user", "customer"].includes(String(turn?.role))).length;
  return {
    yourRecentQuestions: Array.from(counts, ([about, { times, last }]) => ({ about, times, customerTextsSince: customerTextsSince(last) })),
    note: "Information for your judgment, not a rule: what you already asked or offered in your recent texts.",
  };
}
