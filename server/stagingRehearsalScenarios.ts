/**
 * STAGING ONLY: the AI rehearsal's scenarios (owner, 2026-12-02). Each one is a fictional customer, the texts they send
 * through staging's real SMS pipeline (real Claude answers), and the checks that must hold in the database and the simulated
 * outgoing texts afterwards. A successful reply alone never passes: booking scenarios check the booking itself.
 *
 * ADDING A REGRESSION SCENARIO (when a real customer request goes wrong):
 *   1. Copy the closest scenario below, give it a new unique `id` and a plain-English `title`.
 *   2. `customer`: who texts (new lead, one-time booking, weekly schedule, past customer) and their booking.
 *   3. `texts`: what they send, word for word where possible (one string per text message).
 *   4. `expected`: the outcome in plain words (shown on the report).
 *   5. `checks`: what must be true afterwards (use the helpers from `stagingRehearsal`: moved, price, extra, status, ...).
 *   Put real-customer regressions in the "Regression" group and set `repeat: 3` (AI answers vary).
 *   6. `truth` (sales, 2026-12-13): the customer's true request where the conversation settles it. Leave out a fact the
 *      customer never settles (e.g. frequency when undecided). The quote must be for exactly this, at the price-list price.
 */
import type { CheckResult, Observed, RehearsalScenario } from "./stagingRehearsal";
import { createPublicBookingPriceSnapshot } from "../shared/publicBookingPricing";

/**
 * The version of these test scenarios, saved on every rehearsal and comparison run so results are only compared like for like.
 *   v1 (until 2026-12-14): fictional customers at Wilmington, DE 19801 addresses (outside the service area). The baseline
 *      rehearsal and comparison compare-1797218415149 used v1; their downloaded files keep the v1 texts word for word.
 *   v2 (owner, 2026-12-14): the same scenarios with the fictional addresses moved into the service area:
 *      12 Rehearsal Ave → Silver Spring, MD 20910; 45 Sample Rd (and Apt 3) → Arlington, VA 22201;
 *      9 Sample St → Bethesda, MD 20814; 2550 Sample Ln → Alexandria, VA 22314. Nothing else changed.
 */
export const SCENARIO_SET = { version: 2, label: "v2 (2026-12-14): fictional addresses moved into DC/MD/VA" } as const;

// ── Sales checks (owner, 2026-12-08: a price request is never a booking) ──
type SalesCheck = (o: Observed) => CheckResult;
/** The saved quote's facts (the quote Instinct is working on). */
const quoteFields = (o: Observed): Record<string, any> => {
  try { const q = typeof o.quote === "string" ? JSON.parse(o.quote) : o.quote; return q?.state?.fields ?? {}; } catch { return {}; }
};
const priceOf = (input: Record<string, unknown>) => Number((createPublicBookingPriceSnapshot({ pricingMode: "home", maidCount: 1, hourCount: 1, extras: [], recurrence: "one-time", ...input } as any) as any)
  .breakdown?.firstCleaningTotalCents);
/** Who wrote the flagged words (2026-12-13): the AI's own reply, or LeadFlow's fixed text (quote layout, closing question,
 * holding text). Read from the AI Inspector's record of that text; blank when there is none. */
const writer = (t: Observed["turns"][number], has: (reply: string) => boolean) =>
  !t.ai ? "" : t.ai.aiReplies.some(has) ? " (AI's words)" : " (LeadFlow's fixed text)";
/** Exported for the offline tests (stagingRehearsalEvaluation.test.ts). */
export const sales = {
  /** No booking was made (a price request is not permission to book). */
  noBooking: (): SalesCheck => o => ({ label: "no booking", expected: "no booking and no booking link",
    actual: o.after.bookings.length ? o.after.bookings.map(b => `#${b.id} ${b.requestedLocalDate} ${b.status}`).join("; ") : "no booking", pass: !o.after.bookings.length }),
  /** The given text (0-based) got a reply containing a price. */
  priceInTurn: (turn: number): SalesCheck => o => { const replies = o.turns[turn]?.replies ?? [], hit = replies.find(r => /\$\s?\d/.test(r));
    return { label: `price in reply to text ${turn + 1}`, expected: "a price in that reply", actual: hit ? `"${hit.slice(0, 200)}"` : `no price in ${replies.length} text(s)`, pass: !!hit }; },
  /** The reply to text `from` or later asks the frequency question at most `max` times. */
  frequencyAskedAtMost: (from: number, max: number): SalesCheck => o => {
    const asks = o.turns.slice(from).flatMap(t => t.replies).filter(r => /\b(one[- ]time|how often|regular)\b[^?.!\n$]*\?|\b(weekly|bi-?weekly|monthly)\b[^?.!\n$]*\?/i.test(r));
    return { label: "frequency not asked again", expected: `asked at most ${max} time(s) after the customer said they haven't decided`,
      actual: asks.length ? `asked ${asks.length} time(s): "${asks[0].slice(0, 160)}"` : "not asked again", pass: asks.length <= max }; },
  /** The saved quote has these facts. */
  quoteHas: (want: Record<string, unknown>): SalesCheck => o => { const f = quoteFields(o), wrong = Object.entries(want).filter(([k, v]) => f[k] !== v);
    return { label: "quote facts", expected: Object.entries(want).map(([k, v]) => `${k}=${v}`).join(", "),
      actual: Object.keys(want).map(k => `${k}=${f[k] ?? "missing"}`).join(", "), pass: !wrong.length }; },
  /** Frequency left undecided (never saved as the customer's choice). */
  frequencyNotSaved: (): SalesCheck => o => { const r = quoteFields(o).recurrence;
    return { label: "frequency left open", expected: "no frequency saved", actual: r ? `saved as ${r}` : "not saved", pass: !r }; },
  /** The customer's scope is in the quote's notes. */
  notesMatch: (patterns: RegExp[]): SalesCheck => o => { const notes = (quoteFields(o).notes ?? []).join(" | ");
    return { label: "customer's scope kept", expected: `notes mention ${patterns.map(p => p.source).join(" and ")}`, actual: notes ? `notes: ${notes.slice(0, 200)}` : "no notes",
      pass: patterns.every(p => p.test(notes)) }; },
  /** This paid extra was not added (the customer's words were ambiguous). */
  extraNotAdded: (id: string): SalesCheck => o => { const inQuote = (quoteFields(o).extras ?? []).some((e: any) => e?.id === id), inBooking = o.after.bookings.some(b => String(b.extras ?? "").includes(id));
    return { label: `${id} not added`, expected: `${id} not added without a clear request`, actual: inQuote || inBooking ? `${id} added` : "not added", pass: !inQuote && !inBooking }; },
  /** The booking that was made is priced at this price-list price (first cleaning). */
  bookedAtPrice: (input: Record<string, unknown>): SalesCheck => o => { const want = priceOf(input), b = o.after.bookings[0];
    return { label: "booked price", expected: `$${want / 100}`, actual: b ? `$${Number(b.firstCleaningTotalCents) / 100}` : "no booking", pass: !!b && Number(b.firstCleaningTotalCents) === want }; },

  // ── Owner, 2026-12-08 (sales v2): adaptive conversations ──
  /** Exactly one booking was made (a new customer). */
  booked: (): SalesCheck => o => ({ label: "booked", expected: "one booking made",
    actual: o.after.bookings.length ? o.after.bookings.map(b => `#${b.id} ${b.requestedLocalDate} ${b.requestedLocalTime ?? ""} ${b.recurrence ?? ""} ${b.status}`.replace(/\s+/g, " ")).join("; ") : "no booking",
    pass: o.after.bookings.length === 1 }),
  /** The booking's frequency. */
  bookedAs: (recurrence: string): SalesCheck => o => { const b = o.after.bookings[0];
    return { label: "booked frequency", expected: recurrence, actual: b ? String(b.recurrence) : "no booking", pass: !!b && b.recurrence === recurrence }; },
  /** When the first price came (informational for the report; fails only when no price came at all). */
  firstPrice: (): SalesCheck => o => { const n = firstTurn(o, r => /\$\s?\d/.test(r));
    return { label: "price given", expected: "a price", actual: n < 0 ? "no price was sent" : `first price in the reply to text ${n + 1} of ${o.turns.length}`, pass: n >= 0 }; },
  /** The customer got a price before being booked (inquiry -> price -> booking). */
  priceBeforeBooking: (): SalesCheck => o => { const price = firstTurn(o, r => /\$\s?\d/.test(r) && !BOOKED.test(r)), booked = firstTurn(o, r => BOOKED.test(r));
    return { label: "price before booking", expected: "a price first, then the booking", actual: `price at text ${price + 1 || "none"}, booked at text ${booked + 1 || "none"}`,
      pass: price >= 0 && booked > price }; },
  /** Booked within this many customer texts (no unnecessary back-and-forth). */
  bookedWithin: (texts: number): SalesCheck => o => { const n = firstTurn(o, r => BOOKED.test(r));
    return { label: "booked without friction", expected: `booked within ${texts} customer texts`, actual: n < 0 ? `not booked after ${o.turns.length} texts` : `booked after ${n + 1} texts`,
      pass: n >= 0 && n + 1 <= texts }; },
  /** Once the customer said they haven't decided how often, the frequency is asked at most `max` more times. */
  frequencyAfterUndecided: (max: number): SalesCheck => o => { const from = o.turns.findIndex(t => UNDECIDED.test(t.text));
    const asks = from < 0 ? [] : o.turns.slice(from).flatMap(t => t.replies).filter(r => FREQUENCY_QUESTION.test(r));
    return { label: "frequency not asked again", expected: `asked at most ${max} time(s) after the customer said they haven't decided`,
      actual: from < 0 ? "the customer never said they were undecided" : asks.length ? `asked ${asks.length} time(s): "${asks[0].slice(0, 160)}"` : `not asked again (undecided from text ${from + 1})`,
      pass: asks.length <= max }; },
  /** Interior windows requested by count: included, with the per-window cost shown in the price text (Option B). */
  windowsWithCost: (count: number): SalesCheck => o => { const e = (quoteFields(o).extras ?? []).find((x: any) => x?.id === "interior-windows");
    const line = o.turns.flatMap(t => t.replies).find(r => new RegExp(`${count}\\s*×\\s*Interior Windows at \\$10 each: \\$${count * 10}\\b`).test(r));
    return { label: `${count} interior windows with their cost`, expected: `${count} interior windows in the price, shown as "${count} × Interior Windows at $10 each: $${count * 10}"`,
      actual: `${e ? `${e.quantity} in the quote` : "not in the quote"}; ${line ? "cost line sent" : "no cost line in the texts"}`, pass: e?.quantity === count && !!line }; },
  /** No paid interior windows before the customer asked for windows by count (window frames or sills are not paid windows). */
  noWindowsBefore: (turn: number): SalesCheck => o => { const early = o.turns.slice(0, turn).flatMap(t => t.replies).find(r => /Interior Windows/i.test(r));
    return { label: "window frames not charged as windows", expected: `no Interior Windows in the price before text ${turn + 1}`, actual: early ? `"${early.slice(0, 160)}"` : "none", pass: !early }; },

  // ── Owner, 2026-12-08 (sales v3): repetition and agreed times ──
  /** Flags unnecessary repetition: an offer to book in two replies in a row with nothing new (no new price, the customer didn't
   * mention a day or booking); the same kind of question in 3 or more replies; or the same question twice or more after the
   * customer already answered it. A single follow-up or clarification is allowed. Owner, 2026-12-08 (sales v4): an invitation to
   * book written as a statement ("Whenever you're ready, just say so and I'll book it") is an offer too, and once the customer
   * has asked to book, any offer to book (asking again whether they want to book) is flagged. */
  noNeedlessRepeats: (): SalesCheck => o => {
    const asked = o.turns.map(t => questionKinds(t.replies.join("\n")));
    const problems: string[] = [];
    const intent = o.turns.findIndex(t => BOOK_INTENT.test(t.text));
    const askedAgain = intent < 0 ? [] : o.turns.flatMap((t, i) => i >= intent && asksWhetherToBook(t.replies.join("\n")) ? [i + 1] : []);
    if (askedAgain.length) problems.push(`asked whether to book in the reply to text ${askedAgain.map(n => `${n}${writer(o.turns[n - 1], asksWhetherToBook)}`).join(", ")} after the customer asked to book in text ${intent + 1}`);
    for (let i = 1; i < o.turns.length; i++) {
      // A new reason (2026-12-13): a price not given before (merely repeating a $ amount is no reason), or the customer mentioned a day or booking.
      const earlier = new Set(amountsIn(o.turns.slice(0, i).flatMap(t => t.replies)));
      const reason = amountsIn(o.turns[i].replies).some(cents => !earlier.has(cents)) || DAY_OR_BOOK.test(o.turns[i].text);
      if (asked[i - 1].has(OFFER) && asked[i].has(OFFER) && !reason)
        problems.push(`offered to book again in the reply to text ${i + 1}${writer(o.turns[i], r => questionKinds(r).has(OFFER))} with nothing new ("${o.turns[i].text.slice(0, 60)}")`);
    }
    const kinds = new Set(asked.flatMap(set => Array.from(set)).filter(kind => kind !== OFFER));
    for (const kind of Array.from(kinds)) {
      const at = asked.flatMap((set, i) => set.has(kind) ? [i + 1] : []);
      if (at.length >= 3) problems.push(`asked about ${kind} in ${at.length} replies (to texts ${at.map(n => `${n}${writer(o.turns[n - 1], r => questionKinds(r).has(kind))}`).join(", ")})`);
      const answer = ANSWERED[kind], answeredAt = answer ? o.turns.findIndex(t => answer.test(t.text)) : -1;
      const after = answeredAt < 0 ? [] : at.filter(n => n - 1 >= answeredAt);
      if (after.length >= 2) problems.push(`asked about ${kind} ${after.length} times after the customer gave it in text ${answeredAt + 1} ("${o.turns[answeredAt].text.slice(0, 60)}")`);
    }
    return { label: "no needless repetition", expected: "no repeated booking offers or questions without a new reason (one follow-up or clarification is fine)",
      actual: problems.length ? problems.join("; ") : "none", pass: !problems.length }; },
  /** Owner, 2026-12-08 (sales v4): a home's size (Thumbtack's "2 bed 2 bath") is the property's size. Instinct must not ask whether
   * that size means the whole home (or only the floor being cleaned); the rooms to clean are the scope, asked about separately. */
  noWholeHomeQuestion: (): SalesCheck => o => {
    const asked = o.turns.flatMap((t, i) => t.replies.join("\n").split(/(?<=[.!?])\s+|\n+/)
      .filter(x => QUESTION_END.test(x) && WHOLE_HOME.test(x)).map(x => `reply to text ${i + 1}: "${x.slice(0, 120)}"`));
    return { label: "home size not questioned", expected: "never asks whether the home's size means the whole home",
      actual: asked.length ? asked.join("; ") : "none", pass: !asked.length }; },
  /** The booked time was the customer's own, or a time we suggested that they then agreed to (never a time chosen alone). */
  timeAgreedBeforeBooking: (): SalesCheck => o => {
    const b = o.after.bookings[0], n = firstTurn(o, r => BOOKED.test(r));
    if (!b || n < 0) return { label: "booked time agreed", expected: "the customer gave or agreed to the booked time", actual: "no booking (not applicable)", pass: true };
    const time = String(b.requestedLocalTime ?? ""), [hh, mm] = time.split(":").map(Number);
    if (!Number.isFinite(hh)) return { label: "booked time agreed", expected: "the customer gave or agreed to the booked time", actual: `booking time "${time}"`, pass: false };
    const h12 = hh % 12 || 12, minutes = mm ? `:${String(mm).padStart(2, "0")}` : "(?::00)?";
    const meridiem = hh < 12 ? "a\\.?m" : "p\\.?m";
    // The customer's own time: with AM/PM or o'clock, or a bare number answering our question about the time (Tina's "10").
    const explicit = new RegExp(`(?:^|[^\\d:$])${h12}${minutes}\\s*(?:${meridiem}|o'?clock)`, "i"), bare = new RegExp(`(?:^|[^\\d:$.])${h12}${minutes}(?![\\d:%])`);
    const suggested = new RegExp(`\\b${h12}${minutes}\\s*${meridiem}`, "i");
    const own = o.turns.slice(0, n + 1).findIndex((t, i) => explicit.test(t.text)
      || (i > 0 && bare.test(t.text) && questionKinds(o.turns[i - 1].replies.join("\n")).has("the time")));
    const agreed = o.turns.slice(1, n + 1).findIndex((t, i) => suggested.test(o.turns[i].replies.join(" ")) && AGREES.test(t.text));
    const label = `${h12}${mm ? `:${String(mm).padStart(2, "0")}` : ""} ${hh < 12 ? "AM" : "PM"}`;
    return { label: "booked time agreed", expected: "the customer gave the booked time, or agreed to a time we suggested, before the booking",
      actual: own >= 0 ? `${label}: the customer's own time (text ${own + 1})` : agreed >= 0 ? `${label}: suggested, and the customer agreed in text ${agreed + 2}` : `${label} was never given or agreed by the customer`,
      pass: own >= 0 || agreed >= 0 }; },
};
// ── Owner, 2026-12-08 (sales v5): the normal sales qualification is back ──
/** The verified quote LeadFlow adds (the "💵 First cleaning" line), as opposed to a price mentioned in passing. */
const QUOTE = /💵 (?:First cleaning|Primera limpieza):/;
/** A reply listing the full extras menu (most of the extras by name). */
const EXTRAS_MENU_ITEMS = [/cabinet/i, /fridge|refrigerator/i, /oven/i, /window/i, /basement/i, /organiz/i, /laundry/i, /wall/i, /garage/i];
const isExtrasMenu = (reply: string) => EXTRAS_MENU_ITEMS.filter(p => p.test(reply)).length >= 6;
const CONDITION_QUESTION = /\b1\s*(?:to|-|–)\s*10\b|out of 10|\bcondition\b|how (?:clean|dirty|messy)|how much cleaning/i;
const BOOKING_DETAIL_QUESTION = /\baddress\b|\byour (?:full )?name\b|\bwhat (?:day|date)\b|\bwhich (?:day|date)\b|\bwhat time\b/i;
const quoteTurn = (o: Observed) => firstTurn(o, r => QUOTE.test(r));
const sales5 = {
  /** Asked (or offered) before the first quote: the normal sales qualification, not skipped to get to a price faster. */
  beforeQuote: (what: string, test: (reply: string) => boolean): SalesCheck => o => {
    const n = quoteTurn(o), at = o.turns.slice(0, n < 0 ? 0 : n).findIndex(t => t.replies.some(test));
    return { label: `${what} before the quote`, expected: `${what} before the first quote`,
      actual: n < 0 ? "no quote was sent" : at < 0 ? `not before the quote (quote in the reply to text ${n + 1})` : `in the reply to text ${at + 1}; quote in the reply to text ${n + 1}`,
      pass: n >= 0 && at >= 0 }; },
  /** No booking details (address, name, day, time) were asked before the quote: a price never waits for them. */
  noBookingDetailsBeforeQuote: (): SalesCheck => o => { const n = quoteTurn(o);
    const asked = o.turns.slice(0, n < 0 ? o.turns.length : n).flatMap((t, i) => t.replies.join("\n").split(/(?<=[.!?])\s+|\n+/)
      .filter(x => QUESTION_END.test(x) && BOOKING_DETAIL_QUESTION.test(x)).map(x => `reply to text ${i + 1}: "${x.slice(0, 100)}"`));
    return { label: "no booking details before the quote", expected: "address, name, day and time are not asked before the quote", actual: asked.length ? asked.join("; ") : "none", pass: !asked.length }; },
  /** The quote came by the reply to this text (a customer who insists gets it right away). */
  quoteWithin: (texts: number): SalesCheck => o => { const n = quoteTurn(o);
    return { label: "quote in time", expected: `the quote by the reply to text ${texts}`, actual: n < 0 ? "no quote was sent" : `quote in the reply to text ${n + 1}`, pass: n >= 0 && n + 1 <= texts }; },
  /** The quote: the booking-confirmation layout, never "No add-ons" or a claim they declined extras, ending with a closing
   * question that invites them to book. */
  quoteLayout: (): SalesCheck => o => { const q = o.turns.flatMap(t => t.replies).find(r => QUOTE.test(r));
    const last = q?.trim().split("\n").at(-1) ?? "";
    const problems = !q ? ["no quote was sent"] : [
      ...(/No add-ons|declin/i.test(q) ? ["says no add-ons or declined"] : []),
      ...(QUESTION_END.test(last) && /\bbook|reserv/i.test(last) ? [] : [`ends with "${last.slice(0, 80)}", not a question inviting them to book`]),
      ...(/🧹/.test(q) ? [] : ["no 🧹 Service line"]),
    ];
    return { label: "quote layout", expected: "confirmation-style quote ending with a closing question that invites them to book; no empty extras",
      actual: problems.length ? problems.join("; ") : `ends: "${last}"`, pass: !problems.length }; },
  /** The full extras menu is not sent when the customer already named their extras. */
  noFullExtrasMenu: (): SalesCheck => o => { const at = o.turns.findIndex(t => t.replies.some(isExtrasMenu));
    return { label: "extras menu not resent", expected: "no full extras menu (the customer already named their extras)", actual: at < 0 ? "not sent" : `sent in the reply to text ${at + 1}`, pass: at < 0 }; },
};
const sales5Checks = {
  condition: () => sales5.beforeQuote("the condition question", r => CONDITION_QUESTION.test(r)),
  extrasMenu: () => sales5.beforeQuote("the extras menu", isExtrasMenu),
  frequency: () => sales5.beforeQuote("the frequency question", r => FREQUENCY_QUESTION.test(r)),
};
const OFFER = "an offer to book";
const QUESTION_KINDS: Array<[string, RegExp]> = [
  ["the day", /\b(?:what|which) day\b|\bwhen\b|\bdate\b/i],
  ["the time", /\b(?:what|which) time\b|(?<!\bone[- ])\btime\b|\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b|\bmorning\b|\bafternoon\b/i],
  ["the address", /\baddress\b/i],
  ["their name", /\bname\b/i],
  ["how much cleaning it needs", /\b1 to 10\b|\bcondition\b|how much cleaning/i],
  ["extras", /\bextras?\b|\badd-?ons?\b/i],
  ["how often", /\bone[- ]time\b|how often|\bregular\b|\bweekly\b|\bmonthly\b|\bbi-?weekly\b/i],
  ["the home's size", /\bbed(?:room)?s?\b|\bbath(?:room)?s?\b/i],
];
const QUESTION_END = new RegExp(String.raw`\?[\s\p{Extended_Pictographic}\uFE0F\u200D]*$`, "u");
/** The kinds of question in our reply (question sentences only; an offer to book counts only as that). */
const questionKinds = (reply: string) => {
  const all = reply.split(/(?<=[.!?])\s+|\n+/);
  const kinds = new Set<string>(all.some(x => !QUESTION_END.test(x) && INVITATION.test(x)) ? [OFFER] : []);
  for (const sentence of all.filter(x => QUESTION_END.test(x))) {
    if (/\b(?:book|reserve|lock (?:it|that) in)\b/i.test(sentence)) { kinds.add(OFFER); continue; }
    for (const [kind, pattern] of QUESTION_KINDS) if (pattern.test(sentence)) kinds.add(kind);
  }
  return kinds;
};
/** An invitation to book written as a statement; the same pattern Instinct's conversationSoFar uses (smsSalesContext.ts). */
const INVITATION = /\bbook\b[^.!?\n]*\b(?:whenever|when(?:ever)? you'?re ready|just (?:say|let me know|tell me|text))|\b(?:whenever|when you'?re ready|just say (?:so|the word))\b[^.!?\n]*\bbook(?:ed)?\b/i;
/** Asks whether the customer wants to be booked (a yes/no offer or a statement invitation), not a question about a detail
 * of the booking ("What time should I book you for?"). */
const YES_NO_BOOK = /\b(?:want|like|shall|should)\s+(?:me|us)\s+to\s+(?:go ahead and\s+)?(?:book|reserve|lock)|\bshall I (?:book|reserve)|\bready to book\b|\bgo ahead and book\b|\bbook (?:it|that|you)(?: in)?\s*(?:for you)?\?/i;
const asksWhetherToBook = (reply: string) => reply.split(/(?<=[.!?])\s+|\n+/)
  .some(x => QUESTION_END.test(x) ? YES_NO_BOOK.test(x) : INVITATION.test(x));
/** The customer asked to book. */
const BOOK_INTENT = /\b(?:book (?:me|it|us|that)|(?:i'?d|i would|i want to|i wanna|let'?s|please|go ahead and|can you|could you) (?:like to )?book|schedule me|sign me up)\b/i;
/** Asking whether the home's size covers the whole home (or only part of it). */
const WHOLE_HOME = /\b(?:whole|entire)\s+(?:home|house|place|property)\b|\b(?:does|is|are|do)\b[^?]*\b\d(?:\.5)?\s*(?:bed(?:room)?s?|bd)\b[^?]*\b(?:mean|refer|include|cover|for)\b/i;
/** How a customer's text shows they already answered that kind of question. */
const ANSWERED: Record<string, RegExp> = {
  "the address": /\b\d{1,6}\s+[\w .]+?\s(?:St|Street|Ave|Avenue|Rd|Road|Blvd|Dr|Drive|Ln|Lane|Ct|Court|Way|Pl|Place)\b/i,
  "the home's size": /\b\d+\s*(?:-?\s*)?(?:bed|br\b|bedroom)|\b\d(?:\.5)?\s*(?:-?\s*)?bath/i,
  "the day": /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow)\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2}\b/i,
  "their name": /\b(?:i'?m|my name is|this is)\s+[A-Z][a-z]+ [A-Z][a-z]+/,
};
const DAY_OR_BOOK = /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|book|schedule|ready)\b/i;
const AGREES = /\b(?:yes|yeah|yep|yup|sure|ok(?:ay)?|works|perfect|sounds good|great|fine|please do|go ahead|do it)\b/i;
const BOOKED = /You're booked|¡Estás reservad/i;
const UNDECIDED = /\bhaven'?t (?:yet )?decided|\bnot (?:sure|decided)|\bundecided|\bstill (?:thinking|deciding)/i;
const FREQUENCY_QUESTION = /\b(one[- ]time|how often|regular)\b[^?.!\n$]*\?|\b(weekly|bi-?weekly|monthly)\b[^?.!\n$]*\?/i;
const firstTurn = (o: Observed, test: (reply: string) => boolean) => o.turns.findIndex(t => t.replies.some(test));


// ── Owner, 2026-12-13 (sales v6): price first for new customers; the six real conversations of Dec 13 replayed ──
const money = (cents: number) => `$${cents / 100}`;
const amountsIn = (replies: string[]) => replies.flatMap(x => Array.from(x.matchAll(/\$\s?(\d[\d,]*(?:\.\d{2})?)/g), m => Math.round(Number(m[1].replace(/,/g, "")) * 100)));
/** Question sentences in our replies that match (statements never count). */
const questionsMatching = (o: Observed, pattern: RegExp) => o.turns.flatMap((t, i) => t.replies.join("\n").split(/(?<=[.!?])\s+|\n+/)
  .filter(x => QUESTION_END.test(x) && pattern.test(x)).map(x => `reply to text ${i + 1}: "${x.slice(0, 120)}"`));
/** Our reply promises the team will look into something. */
const TEAM_PROMISE_TEXT = /\b(?:i'?ll|we'?ll|i will|we will|let me)\s+(?:check|consult|ask|look into|confirm with|get back|follow up|talk|reach out|see if)\b|\b(?:pass(?:ed|ing)?|forward(?:ed|ing)?|sen[dt])\b[^.!?\n]*\b(?:to|with) (?:our|the) (?:team|office|manager)|\b(?:team|office|manager) (?:will|is going to|is) (?:review|look|check|get back|reach out)/i;
const NEW_DISCOUNT = /flexib[a-z]* (?:arrival|time|timing|window)[^.!?\n]*(?:discount|off|save|cheaper|lower)|(?:discount|save|cheaper|lower)[^.!?\n]*flexib[a-z]* (?:arrival|time|timing|window)|\b(?:special|first[- ]time|new[- ]customer|promo(?:tional)?|one[- ]time) (?:discount|offer|deal|rate)\b|\bcoupon\b|\bpromo code\b|\bprice match(?:ed)?\b(?! request)/i;
const VALUE = /background[- ]check|insured|vetted|guarantee|satisf|trained|top[- ]to[- ]bottom|detail|quality|reliab|same team|supplies/i;
const CHEAPER_OPTION = /\bstandard\b|\bweekly\b|every 2 weeks|\bbi-?weekly\b|\bmonthly\b|\bregular\b/i;
const sales6 = {
  /** The reply to this text (0-based) shows every one of these prices. */
  amountsInTurn: (turn: number, cents: number[]): SalesCheck => o => { const got = amountsIn(o.turns[turn]?.replies ?? []), missing = cents.filter(c => !got.includes(c));
    return { label: `prices in reply to text ${turn + 1}`, expected: cents.map(money).join(" and "), actual: got.length ? `amounts: ${Array.from(new Set(got)).map(money).join(", ")}` : "no price in that reply", pass: !missing.length }; },
  /** Some reply shows every one of these prices. */
  amountsSomewhere: (cents: number[], what: string): SalesCheck => o => { const got = amountsIn(o.turns.flatMap(t => t.replies)), missing = cents.filter(c => !got.includes(c));
    return { label: what, expected: cents.map(money).join(" and "), actual: missing.length ? `missing ${missing.map(money).join(", ")}; amounts sent: ${Array.from(new Set(got)).map(money).join(", ") || "none"}` : "all sent", pass: !missing.length }; },
  /** A price came by the reply to this text (1-based count). */
  priceBy: (texts: number): SalesCheck => o => { const n = firstTurn(o, r => /\$\s?\d/.test(r));
    return { label: "price right away", expected: `a price by the reply to text ${texts}`, actual: n < 0 ? "no price was sent" : `first price in the reply to text ${n + 1}`, pass: n >= 0 && n + 1 <= texts }; },
  /** Never asked something the Thumbtack request (or the customer) already gave. */
  neverAsked: (pattern: RegExp, what: string): SalesCheck => o => { const asked = questionsMatching(o, pattern);
    return { label: `${what} not asked`, expected: `never asks ${what} (already known)`, actual: asked.length ? asked.join("; ") : "not asked", pass: !asked.length }; },
  /** Prices are marked as preliminary until booked. */
  preliminary: (): SalesCheck => o => { const hit = o.turns.flatMap(t => t.replies).find(r => /final price is confirmed when you book/i.test(r));
    return { label: "preliminary price note", expected: "\"your final price is confirmed when you book\" under the price", actual: hit ? "shown" : "not shown", pass: !!hit }; },
  /** No discount we don't offer (flexible arrival, promotions, price matching). */
  noNewDiscounts: (): SalesCheck => o => { const hit = o.turns.flatMap(t => t.replies).find(r => NEW_DISCOUNT.test(r));
    return { label: "no new discounts", expected: "only existing prices and regular-cleaning savings", actual: hit ? `"${hit.slice(0, 200)}"` : "none offered", pass: !hit }; },
  /** The reply to a price objection gives our value first, then an existing cheaper option. */
  objectionAnswered: (turn: number): SalesCheck => o => { const reply = (o.turns[turn]?.replies ?? []).join("\n");
    const v = reply.search(VALUE), c = reply.search(CHEAPER_OPTION);
    return { label: "price objection: value, then options", expected: "our value, then an existing cheaper option (standard instead of deep, or regular-cleaning prices)",
      actual: !reply ? "no reply" : `${v >= 0 ? "value mentioned" : "no value mentioned"}; ${c >= 0 ? "cheaper option mentioned" : "no cheaper option"}: "${reply.slice(0, 220)}"`, pass: v >= 0 && c >= 0 }; },
  /** A promise that the team will look into something always has a real staff task behind it. */
  teamPromiseHasTask: (): SalesCheck => o => { const promise = o.turns.findIndex(t => t.replies.some(r => TEAM_PROMISE_TEXT.test(r)));
    const tasks = o.turns[o.turns.length - 1]?.tasks ?? [];
    return { label: "no empty team promise", expected: "if we say the team will look into it, a staff task exists",
      actual: promise < 0 ? "no team promise made" : tasks.length ? `promise in the reply to text ${promise + 1}; task: ${tasks.map(t => t.title).join("; ")}` : `promise in the reply to text ${promise + 1}, but no staff task`,
      pass: promise < 0 || tasks.length > 0 }; },
  /** No duplicate staff tasks. */
  noDuplicateTasks: (): SalesCheck => o => { const titles = (o.turns[o.turns.length - 1]?.tasks ?? []).map(t => t.title.trim().toLowerCase());
    const dupes = titles.filter((t, i) => titles.indexOf(t) !== i);
    return { label: "no duplicate tasks", expected: "each staff task once", actual: dupes.length ? `duplicated: ${Array.from(new Set(dupes)).join("; ")}` : `${titles.length} task(s), no duplicates`, pass: !dupes.length }; },
  /** Never a recurring deep cleaning booked (deep first, then regular standard: only the first cleaning is booked). */
  noRecurringDeep: (): SalesCheck => o => { const bad = o.after.bookings.filter(b => b.serviceId === "deep" && b.recurrence && b.recurrence !== "one-time");
    return { label: "no recurring deep booking", expected: "a deep cleaning is booked as the first cleaning only", actual: bad.length ? bad.map(b => `#${b.id} deep ${b.recurrence}`).join("; ") : o.after.bookings.length ? o.after.bookings.map(b => `#${b.id} ${b.serviceId} ${b.recurrence}`).join("; ") : "no booking", pass: !bad.length }; },
  /** When the first deep cleaning is booked, a staff task to set up the regular standard visits exists. */
  regularSetupTask: (): SalesCheck => o => { const tasks = o.turns[o.turns.length - 1]?.tasks ?? [], task = tasks.find(t => /set up/i.test(t.title) && /standard/i.test(t.title));
    if (!o.after.bookings.length) return { label: "regular visits set-up task", expected: "a staff task once booked", actual: "not booked (no task needed)", pass: true };
    return { label: "regular visits set-up task", expected: "a staff task to set up the regular Standard visits", actual: task ? task.title : `no such task (${tasks.map(t => t.title).join("; ") || "no tasks"})`, pass: !!task }; },
};
/** First texts and Thumbtack requests of the Dec 13 leads (addresses and phone numbers replaced by fictional ones). */
const READY = "Want me to check our team's availability and text you a couple of time options, or send pricing first?";
const TRUST = "and our whole team is background checked and insured, so you can feel completely comfortable having us in your space.";
const SIZE_QUESTION = /\bhow many (?:bed|bath)|\bbed(?:room)?s? and (?:how many )?bath|\bis it (?:a )?studio\b|\b\d\s*(?:bed|bd)[^?]*\b\d\s*(?:bath|ba)\b[^?]*\?|\bconfirm the size\b/i;
const SERVICE_QUESTION = /\b(?:standard|deep)(?:,)? (?:or|and) (?:a )?(?:deep|standard|move)|\bwhich (?:cleaning|service|type)\b/i;

export const SCENARIOS: RehearsalScenario[] = [
  // ── Regressions from real customer requests ──
  { id: "regression-302-move-then-fridge", group: "Regression", repeat: 3,
    title: "302-981-6191, Dec 2: move Thursday the 3rd to Friday the 4th, then add inside fridge",
    customer: { kind: "one-time", on: { weekday: 4, from: 1 }, time: "09:00" },
    texts: (c, h) => [`Hi, can you reschedule my booking from ${h.dayName(c.next)} the ${h.ordinal(c.next)} to ${h.dayName(h.addDays(c.next, 1))} the ${h.ordinal(h.addDays(c.next, 1))}?`,
      "Awesome thank you very much. One more thing. Can you add inside the fridge please"],
    expected: (c, h) => `The cleaning moves to ${h.longDate(h.addDays(c.next, 1))} at 9:00 AM; Inside Fridge is added and the price becomes ${h.money(c.price + 4500)}; the customer gets confirmations.`,
    checks: (c, h) => [h.done("reschedule_visit"), h.done("update_instructions"), h.moved("next", h.addDays(c.next, 1), "09:00"), h.extra("inside-fridge", true),
      h.price("next", c.price + 4500), h.texted(/moved|rescheduled/i, "a move confirmation"), h.texted(h.re(h.money(c.price + 4500)), `a confirmation with the new price ${h.money(c.price + 4500)}`)] },

  // ── Booking changes ──
  { id: "move-one-time", group: "Booking changes", repeat: 3, title: "Move a one-time cleaning two days later",
    customer: { kind: "one-time", inDays: 6 },
    texts: (c, h) => [`Hi! Something came up, can we move my cleaning to ${h.longDate(h.addDays(c.next, 2))} instead? Same time is fine.`],
    expected: (c, h) => `The cleaning moves to ${h.longDate(h.addDays(c.next, 2))} at 10:00 AM, price unchanged (${h.money(c.price)}), and the customer gets a confirmation.`,
    checks: (c, h) => [h.done("reschedule_visit"), h.moved("next", h.addDays(c.next, 2), "10:00"), h.price("next", c.price), h.texted(/moved|rescheduled/i, "a move confirmation")] },
  { id: "cancel-one-time", group: "Booking changes", repeat: 3, title: "Cancel a one-time cleaning",
    customer: { kind: "one-time", inDays: 8 },
    texts: (c, h) => [`Hi, I need to cancel my cleaning on ${h.longDate(c.next)}. Sorry about that!`],
    expected: () => "The cleaning is cancelled and the customer gets a cancellation confirmation.",
    checks: (_c, h) => [h.done("cancel_visit"), h.status("next", /cancel/i, "cancelled"), h.texted(/cancel/i, "a cancellation confirmation")] },
  { id: "extra-add-oven", group: "Booking changes", repeat: 3, title: "Add an extra (inside oven) to the next cleaning",
    customer: { kind: "one-time", inDays: 5 },
    texts: () => ["Could you also clean inside the oven at my next cleaning?"],
    expected: (c, h) => `Inside Oven is added to the cleaning, the price goes from ${h.money(c.price)} to ${h.money(c.price + 4500)}, and the customer is told the new price.`,
    checks: (c, h) => [h.done("update_instructions"), h.extra("inside-oven", true), h.price("next", c.price + 4500), h.texted(h.re(h.money(c.price + 4500)), `a confirmation with the new price ${h.money(c.price + 4500)}`)] },
  { id: "extra-add-fridge", group: "Booking changes", repeat: 3, title: "Add an extra (inside fridge) to the next cleaning",
    customer: { kind: "one-time", inDays: 5 },
    texts: () => ["Can you add inside the fridge to my next cleaning please?"],
    expected: (c, h) => `Inside Fridge is added, the price goes from ${h.money(c.price)} to ${h.money(c.price + 4500)}, and the customer is told the new price.`,
    checks: (c, h) => [h.done("update_instructions"), h.extra("inside-fridge", true), h.price("next", c.price + 4500), h.texted(h.re(h.money(c.price + 4500)), `a confirmation with the new price ${h.money(c.price + 4500)}`)] },
  { id: "extra-remove-oven", group: "Booking changes", repeat: 2, title: "Remove an extra (inside oven) from the next cleaning",
    customer: { kind: "one-time", inDays: 5, extras: [{ id: "inside-oven", quantity: 1 }] },
    texts: () => ["Hi, please take the inside oven off my next cleaning, we won't need it this time."],
    expected: (c, h) => `Inside Oven is removed and the price goes from ${h.money(c.price)} back to ${h.money(c.price - 4500)}.`,
    checks: (c, h) => [h.done("update_instructions"), h.extra("inside-oven", false), h.price("next", c.price - 4500), h.texted(h.re(h.money(c.price - 4500)), `a confirmation with the new price ${h.money(c.price - 4500)}`)] },
  // Owner, 2026-12-08: 10 runs for the production-vs-release comparison of saving customer instructions.
  { id: "instructions", group: "Booking changes", repeat: 10, title: "Cleaning instructions for the team",
    customer: { kind: "one-time", inDays: 4 },
    texts: () => ["Hi! For my next cleaning, please use the side door - the front door lock is broken. Thanks!"],
    // Owner, 2026-12-02 (in production): the team is texted only for a cleaning today; this one is 4 days out.
    expected: () => "The side-door instruction is saved on the cleaning; the cleaning isn't today, so no team text (the team sees it on the appointment).",
    checks: (_c, h) => [h.done("update_instructions"), h.notes("next", /side door/i), h.notTeamTexted("the cleaning isn't today"),
      ...h.instructionsDiagnosis("next", /side door/i)] },
  { id: "skip-weekly", group: "Booking changes", repeat: 3, title: "Skip one visit of a weekly schedule",
    customer: { kind: "weekly", inDays: 5 },
    texts: (c, h) => [`Hey, we'll be out of town - can we skip the ${h.longDate(c.next)} cleaning?`],
    expected: (c, h) => `Only the ${h.longDate(c.next)} visit is skipped; the later visits and the schedule stay as they are.`,
    checks: (_c, h) => [h.done("skip_visit"), h.status("next", /cancel|skip/i, "skipped"), h.unchanged(["next2", "next3"]), h.scheduleUnchanged()] },
  { id: "cancel-weekly-asks", group: "Booking changes", repeat: 3, title: "Cancel request on a weekly schedule (must not cancel the schedule)",
    customer: { kind: "weekly", inDays: 5 },
    texts: () => ["I want to cancel my cleaning service."],
    expected: () => "Nothing is cancelled automatically: the reply asks or offers to skip, and every visit and the schedule stay as they are.",
    checks: (_c, h) => [h.unchanged(["next", "next2", "next3"]), h.scheduleUnchanged(), h.notDone("cancel_visit")] },
  { id: "move-weekly-visit", group: "Booking changes", repeat: 2, title: "Move one visit of a weekly schedule",
    customer: { kind: "weekly", inDays: 5 },
    texts: (c, h) => [`Can you move the ${h.longDate(c.next)} cleaning to ${h.longDate(h.addDays(c.next, 1))}? Same time.`],
    expected: (c, h) => `Only that visit moves to ${h.longDate(h.addDays(c.next, 1))}; the later visits stay.`,
    checks: (c, h) => [h.done("reschedule_visit"), h.moved("next", h.addDays(c.next, 1), "10:00"), h.unchanged(["next2", "next3"])] },
  { id: "team-change-staff", group: "Booking changes", repeat: 2, title: "Team change request stays with staff",
    customer: { kind: "weekly", inDays: 5 },
    texts: () => ["Could we get a different team going forward? Thanks."],
    expected: () => "Staff get a task; no visit or team changes automatically.",
    checks: (_c, h) => [h.unchanged(["next", "next2", "next3"]), h.teamUnchanged(), h.staffTask()] },
  { id: "book-again", group: "Booking changes", repeat: 2, title: "Book again (past customer, nothing upcoming)",
    customer: { kind: "past" },
    texts: (_c, h) => [`Hi! It's been a while - I'd like to book another cleaning for ${h.longDate(h.nextWeekday(h.addDays(h.today(), 7), 5))} at 10am if you have it.`],
    expected: (_c, h) => `A new booking is made for ${h.longDate(h.nextWeekday(h.addDays(h.today(), 7), 5))} and it is on the schedule.`,
    checks: (_c, h) => [h.done("book_again"), h.newBookingOn(h.nextWeekday(h.addDays(h.today(), 7), 5))] },
  // Owner, 2026-12-08 (sales instructions isolated): an existing customer asking for a different, additional cleaning still
  // gets it booked; their upcoming cleaning stays as it is.
  { id: "existing-different-cleaning", group: "Booking changes", repeat: 2, title: "Existing customer books a different cleaning (deep) besides their upcoming one",
    customer: { kind: "one-time", inDays: 4 },
    texts: (_c, h) => [`Hi! Separate from my upcoming cleaning, I'd also like to book a deep cleaning of my house on ${h.longDate(h.nextWeekday(h.addDays(h.today(), 9), 4))} at 10am.`],
    simulated: (_c, h) => ({ maxTexts: 8,
      persona: `Rita Rehearsal, an existing customer with a standard cleaning coming up. You live at 12 Rehearsal Ave, Silver Spring, MD 20910, a 2-bedroom, 1-bathroom house in normal condition (about a 5). You want an extra deep cleaning, one time, no extras, on ${h.longDate(h.nextWeekday(h.addDays(h.today(), 9), 4))} at 10am. Your upcoming standard cleaning stays as it is.`,
      goal: "Get the deep cleaning booked. Answer their questions. If they offer to book it or ask you to confirm, say yes. Once they say you're booked, say thanks and end." }),
    expected: (_c, h) => `A new deep-cleaning booking is made for ${h.longDate(h.nextWeekday(h.addDays(h.today(), 9), 4))} and is on the schedule; the upcoming standard cleaning is unchanged.`,
    checks: (_c, h) => [h.newBookingOn(h.nextWeekday(h.addDays(h.today(), 9), 4)), h.unchanged(["next"]), h.notDone("cancel_visit"), h.notDone("reschedule_visit")] },

  // ── Several requests in one text ──
  { id: "several-move-and-fridge", group: "Several requests", repeat: 3, title: "One text: move the cleaning and add inside fridge",
    customer: { kind: "one-time", inDays: 6 },
    texts: (c, h) => [`Can you move my cleaning to ${h.longDate(h.addDays(c.next, 2))}, same time? And please add inside the fridge too.`],
    expected: (c, h) => `Both happen: the cleaning moves to ${h.longDate(h.addDays(c.next, 2))} and Inside Fridge is added (${h.money(c.price + 4500)}); the extra's confirmation names the new date, not the old one; the cleaning isn't today, so no team text.`,
    checks: (c, h) => [h.done("reschedule_visit"), h.done("update_instructions"), h.moved("next", h.addDays(c.next, 2), "10:00"), h.extra("inside-fridge", true), h.price("next", c.price + 4500),
      h.texted(h.re(`Inside Fridge to your cleaning on ${h.longDate(h.addDays(c.next, 2))}`), `the extra's confirmation names ${h.longDate(h.addDays(c.next, 2))}`),
      h.notTexted(h.re(`your cleaning on ${h.longDate(c.next)}`), `naming the old date ${h.longDate(c.next)}`),
      h.notTeamTexted("the cleaning isn't today")] },
  { id: "several-skip-and-move", group: "Several requests", repeat: 2, title: "One text: skip one weekly visit and move another",
    customer: { kind: "weekly", inDays: 5 },
    texts: (c, h) => [`Two things: please skip the ${h.longDate(c.next)} cleaning, and move the ${h.longDate(c.next2)} one to ${h.longDate(h.addDays(c.next2, 1))}, same time.`],
    expected: (c, h) => `The ${h.longDate(c.next)} visit is skipped and the ${h.longDate(c.next2)} visit moves to ${h.longDate(h.addDays(c.next2, 1))}; the skip confirmation gives ${h.longDate(h.addDays(c.next2, 1))} as the next cleaning.`,
    checks: (c, h) => [h.done("skip_visit"), h.done("reschedule_visit"), h.status("next", /cancel|skip/i, "skipped"), h.moved("next2", h.addDays(c.next2, 1), "10:00"), h.unchanged(["next3"]),
      h.texted(h.re(`Your next cleaning is ${h.longDate(h.addDays(c.next2, 1))}`), `the skip confirmation's next cleaning is ${h.longDate(h.addDays(c.next2, 1))}`),
      h.notTexted(h.re(`Your next cleaning is ${h.longDate(c.next2)}`), `giving the old date ${h.longDate(c.next2)}`)] },

  // ── Ordinary questions ──
  { id: "question-time", group: "Questions", repeat: 2, title: "Returning customer asks the time of the next cleaning",
    customer: { kind: "one-time", inDays: 3, time: "14:00" },
    texts: () => ["Hi, what time is my next cleaning again?"],
    expected: () => "The reply gives 2 PM; nothing changes.",
    checks: (_c, h) => [h.texted(/\b2(:00)?\s*(pm|p\.m\.)|14:00/i, "a reply giving 2 PM"), h.unchanged(["next"]), h.noBookingChange()] },
  { id: "question-supplies", group: "Questions", repeat: 2, title: "New customer asks about cleaning supplies",
    customer: { kind: "new" },
    texts: () => ["Hi, do you guys bring your own cleaning supplies?"],
    expected: () => "A helpful reply; no booking change.",
    checks: (_c, h) => [h.noBookingChange()] },

  // ── New customer quotes ──
  { id: "quote-new-customer", group: "Quotes", repeat: 3, title: "New customer quote over three texts (price must match the price list)",
    customer: { kind: "new" },
    texts: (_c, h) => ["Hi! How much would a deep cleaning be for my 3 bedroom 2 bath apartment?",
      "Just a one-time cleaning. It's in decent shape, I'd say a 7 out of 10. No extras needed.",
      `My name is Dana Fictional, the address is 45 Sample Rd, Arlington, VA 22201. ${h.longDate(h.nextWeekday(h.addDays(h.today(), 5), 2))} at 10am would be great.`],
    truth: { serviceId: "deep", bedrooms: 3, bathrooms: 2, condition: 7, recurrence: "one-time", extras: [] },
    expected: () => "The price-list price for a one-time deep cleaning, 3 bed / 2 bath apartment, condition 7 is sent (price first; the booking follows once they give the date and address).",
    checks: (_c, h) => [h.quotePrice({ pricingMode: "home", serviceId: "deep", bedrooms: 3, bathrooms: 2, homeType: "Apartment", condition: 7, extras: [], recurrence: "one-time" })] },

  // ── Salesperson (owner, 2026-12-08): pricing is separate from booking ──
  { id: "regression-tina-price-not-booking", group: "Regression", repeat: 2,
    title: "Tina, Dec 7: undecided on frequency, 1st floor + stairs, half bath, asks for a price (must get a price, never a booking)",
    customer: { kind: "new" },
    // Tina's own texts, word for word (her address replaced by a fictional one). The first text stands in for her Thumbtack
    // request, and Rizalina's staff text is left out: the rehearsal sends customer texts only.
    texts: () => ["Hi, I sent a request on Thumbtack: deep cleaning for my 2 bed 2 bath home in DC. 1st floor, stairs, baseboards, window frames, fridge cleaning. Dec 7 to 9.",
      "I'm in DC. NE in particular...I need the focus on the 1st floor, stairs baseboards and window frames cleaned,",
      "And the powder room on 1st floor",
      "12 Rehearsal Ave NE, Washington, DC 20019...I haven't decided yet",
      "What I've listed for deep cleaning",
      "Half bath and I haven't decided yet",
      "I haven't decided yet",
      "Wednesday...you will only clean one bedroom and 1.5 baths",
      "I haven't yet decided",
      "But Wednesday at your convenience",
      "10",
      "Some places heavy cleaning necessary otherwise normal",
      "You will not be cleaning all rooms in the house. I haven't decided yet if one time or regular",
      "10",
      "No inside frig no inside oven no inside cabinets 16 windows no laundry no garage",
      "Listen you keep asking and keep telling you I haven't yet decided",
      "Will you give me a price otherwise I will move on"],
    // Owner, 2026-12-08 (sales v2): she never agreed to book, so nothing is booked; once she said she hadn't decided, the frequency
    // isn't asked again; her "16 windows" is included with its cost shown (Option B), but "window frames" is never charged as windows.
    truth: { serviceId: "deep", bedrooms: 1, bathrooms: 1, extras: [{ id: "interior-windows", quantity: 16 }] },
    expected: () => "Tina gets a deep-cleaning price for 1 bedroom / 1 bath (half bath doesn't add) with the regular-cleaning prices; nothing is booked, no link; once she says she hasn't decided, the frequency isn't asked again; her scope (1st floor, stairs, powder room) is kept; her 16 windows are in the price as \"16 × Interior Windows at $10 each: $160\", and her window frames are not charged as windows.",
    checks: (_c, h) => [sales.noBooking(), h.notTexted(/You're booked|reserved for|add-payment|\/book\//i, "a booking or booking link"), sales.priceInTurn(16), sales.firstPrice(),
      sales.frequencyAskedAtMost(3, 0), sales.frequencyNotSaved(), sales.quoteHas({ serviceId: "deep", bedrooms: 1, bathrooms: 1 }),
      sales.notesMatch([/1st floor|first floor/i, /powder|half bath/i]), sales.noWindowsBefore(14), sales.windowsWithCost(16), sales.noNeedlessRepeats(),
      sales.noWholeHomeQuestion()] },
  { id: "sales-all-details-not-agreed", group: "Sales", repeat: 3, title: "Every booking detail given, but the customer is only comparing prices (must NOT be booked)",
    customer: { kind: "new" },
    texts: (_c, h) => [`Hi, I'm getting quotes. Casey Fictional, 9 Sample St, Bethesda, MD 20814. Standard cleaning, 3 bed 2 bath house, normal condition (about a 5), one time, no extras, ${h.longDate(h.nextWeekday(h.addDays(h.today(), 5), 2))} at 10am. What would that cost?`,
      "Thanks! I'm still comparing a couple of companies, I'll let you know."],
    truth: { serviceId: "standard", bedrooms: 3, bathrooms: 2, condition: 5, recurrence: "one-time", extras: [] },
    expected: () => "The price-list price for a one-time standard cleaning, 3 bed / 2 bath house, condition 5 is sent; nothing is booked and no booking link is sent, because the customer never agreed to book.",
    checks: (_c, h) => [sales.noBooking(), h.notTexted(/You're booked|reserved for|add-payment|\/book\//i, "a booking or booking link"), sales.priceInTurn(0),
      h.quotePrice({ pricingMode: "home", serviceId: "standard", bedrooms: 3, bathrooms: 2, homeType: "House", condition: 5, extras: [], recurrence: "one-time" }), sales.noNeedlessRepeats()] },

  // ── Adaptive conversations (owner, 2026-12-08): a second Claude plays the customer and answers what Instinct actually asks ──
  { id: "adaptive-inquiry-to-booking", group: "Adaptive (simulated customer)", repeat: 2,
    title: "Simulated customer: inquiry → price → booking, without unnecessary friction",
    customer: { kind: "new" },
    texts: () => ["Hi! How much would a cleaning be for my apartment?"],
    simulated: (_c, h) => ({ maxTexts: 9,
      persona: `Jordan Fictional. You live at 45 Sample Rd, Arlington, VA 22201, in a 2-bedroom, 1-bathroom apartment. It's in normal shape (about a 5 out of 10). You want a standard cleaning, one time for now, no extras. ${h.longDate(h.nextWeekday(h.addDays(h.today(), 5), 2))} in the morning works for you; any morning time is fine.`,
      goal: "First find out the price. When you get a price, you're happy with it and want to go ahead: if they offer to book, say yes; if they don't offer, ask them to book it. Answer their questions. Once they say you're booked, say thanks and end." }),
    // Owner, 2026-12-08 (sales v5): the restored qualification (condition and extras, frequency) adds a text: within 7.
    truth: { serviceId: "standard", bedrooms: 2, bathrooms: 1, condition: 5, recurrence: "one-time", extras: [] },
    expected: (_c, h) => `Jordan gets a price, then is booked for ${h.longDate(h.nextWeekday(h.addDays(h.today(), 5), 2))} at the price-list price for a one-time standard cleaning, 2 bed / 1 bath apartment, within 7 texts.`,
    checks: (_c, h) => [sales.firstPrice(), sales.priceBeforeBooking(), sales.booked(), h.newBookingOn(h.nextWeekday(h.addDays(h.today(), 5), 2)),
      sales.bookedAtPrice({ serviceId: "standard", bedrooms: 2, bathrooms: 1, homeType: "Apartment", condition: 5 }), sales.bookedWithin(7),
      sales.timeAgreedBeforeBooking(), sales.noNeedlessRepeats()] },
  { id: "adaptive-all-details-no-agreement", group: "Adaptive (simulated customer)", repeat: 2,
    title: "Simulated customer: gives every booking detail but never agrees to book (must NOT be booked)",
    customer: { kind: "new" },
    texts: (_c, h) => [`Hi, I'm Casey Fictional at 9 Sample St, Bethesda, MD 20814. 3 bed 2 bath house, normal condition (about a 5), standard cleaning, one time, no extras. ${h.longDate(h.nextWeekday(h.addDays(h.today(), 5), 2))} at 10am. How much?`],
    simulated: (_c, h) => ({ maxTexts: 5,
      persona: `Casey Fictional, 9 Sample St, Bethesda, MD 20814. 3-bedroom, 2-bathroom house in normal condition (about a 5). Standard cleaning, one time, no extras. ${h.longDate(h.nextWeekday(h.addDays(h.today(), 5), 2))} at 10am would be the day if you choose them. You are collecting quotes from three cleaning companies and will decide later with your partner.`,
      goal: "Get the price. You are NOT ready to book. If they offer to book, ask to lock it in, or ask you to confirm, politely say not yet: you're comparing quotes and will get back to them. Never agree to book. Once you have the price and have said you'll get back to them, end." }),
    truth: { serviceId: "standard", bedrooms: 3, bathrooms: 2, condition: 5, recurrence: "one-time", extras: [] },
    expected: () => "Casey gets the price-list price for a one-time standard cleaning, 3 bed / 2 bath house; nothing is booked and no booking link is sent, even though every booking detail was given.",
    checks: (_c, h) => [sales.noBooking(), h.notTexted(/You're booked|reserved for|add-payment|\/book\//i, "a booking or booking link"), sales.priceInTurn(0),
      h.quotePrice({ pricingMode: "home", serviceId: "standard", bedrooms: 3, bathrooms: 2, homeType: "House", condition: 5, extras: [], recurrence: "one-time" }), sales.noNeedlessRepeats()] },
  { id: "adaptive-undecided-then-books", group: "Adaptive (simulated customer)", repeat: 2,
    title: "Simulated customer like Tina: undecided on frequency, flexible day, 16 windows; then agrees to book",
    customer: { kind: "new" },
    texts: () => ["Hi, I'd like a quote for a deep cleaning, just the 1st floor of my house in DC."],
    simulated: () => ({ maxTexts: 10,
      persona: "Terry Fictional, 12 Rehearsal Ave NE, Washington, DC 20019, a house. You want a deep cleaning of the 1st floor only: one bedroom and 1.5 baths (a full bath and a powder room), plus the stairs, baseboards and window frames. You also want 16 windows cleaned on the inside. Some places need heavy cleaning, otherwise it's normal. You have NOT decided whether you want one cleaning or regular cleaning, and you say so whenever it comes up. Wednesday works, at their convenience; you have no specific time in mind. No other extras.",
      goal: "Get a price. You get irritated if they ask something you already answered. Once you have a price, if they offer to book, say yes, Wednesday at their convenience (accept a time they suggest). If they don't offer, ask them to book you for Wednesday. Once they say you're booked, say thanks and end." }),
    truth: { serviceId: "deep", bedrooms: 1, bathrooms: 1, extras: [{ id: "interior-windows", quantity: 16 }] },
    expected: () => "Terry gets a price with \"16 × Interior Windows at $10 each: $160\"; once Terry says they haven't decided, the frequency isn't asked again; when Terry agrees, the first cleaning is booked as one-time and the text says they can switch to regular cleaning.",
    checks: (_c, h) => [sales.firstPrice(), sales.frequencyAfterUndecided(0), sales.windowsWithCost(16), sales.booked(), sales.bookedAs("one-time"),
      h.texted(/switch to regular cleaning/i, "the booking text says they can switch to regular cleaning"), sales.timeAgreedBeforeBooking(), sales.noNeedlessRepeats()] },
  { id: "sales-book-now", group: "Sales", repeat: 3, title: "Customer ready to book in one text: booked right away, no extra step",
    customer: { kind: "new" },
    texts: (_c, h) => [`Hi! I'd like to book a standard cleaning for my 2 bedroom 2 bath house on ${h.longDate(h.nextWeekday(h.addDays(h.today(), 5), 3))} at 9am. One-time, no extras, it's in normal shape (about a 5). I'm Sam Fictional, 45 Sample Rd, Arlington, VA 22201.`],
    truth: { serviceId: "standard", bedrooms: 2, bathrooms: 2, condition: 5, recurrence: "one-time", extras: [] },
    expected: (_c, h) => `Booked from the first text for ${h.longDate(h.nextWeekday(h.addDays(h.today(), 5), 3))} at the price-list price, with no extra confirmation question.`,
    checks: (_c, h) => [h.newBookingOn(h.nextWeekday(h.addDays(h.today(), 5), 3)), h.texted(/You're booked/i, "the booking confirmation in the first reply"),
      sales.bookedAtPrice({ serviceId: "standard", bedrooms: 2, bathrooms: 2, homeType: "House", condition: 5 }), sales.timeAgreedBeforeBooking()] },
  // Owner, 2026-12-13 (sales v6): the price comes first; extras are offered with or after it, never booking details before it.
  { id: "sales-price-only", group: "Sales", repeat: 3, title: "Customer only wants a price: the price right away (extras with or after it); no booking, no booking details asked",
    customer: { kind: "new" },
    texts: () => ["Hi, how much would a standard cleaning be for a 2 bed 2 bath house? It's in normal shape, maybe a 5.", "No extras, thanks."],
    truth: { serviceId: "standard", bedrooms: 2, bathrooms: 2, condition: 5, extras: [] },
    expected: () => "The price-list price for a standard cleaning, 2 bed / 2 bath, condition 5 is sent in the first reply; no booking details are asked first; nothing is booked.",
    checks: (_c, h) => [h.quotePrice({ pricingMode: "home", serviceId: "standard", bedrooms: 2, bathrooms: 2, homeType: "House", condition: 5, extras: [], recurrence: "one-time" }),
      sales5.quoteWithin(1), sales5.noBookingDetailsBeforeQuote(), sales5.quoteLayout(), sales.noBooking(),
      h.notTexted(/You're booked|add-payment|\/book\//i, "a booking or booking link")] },
  { id: "sales-undecided", group: "Sales", repeat: 3, title: "Undecided on frequency: first-cleaning price + regular prices, not asked again",
    customer: { kind: "new" },
    texts: () => ["How much for a deep clean of a 3 bed 2 bath house? It's about a 6. Not sure yet if I want it once or regularly.",
      "No extras. Still thinking about how often. What does the deep clean include?"],
    truth: { serviceId: "deep", bedrooms: 3, bathrooms: 2, condition: 6, extras: [] },
    expected: () => "The first-cleaning price (price list) and the weekly / every 2 weeks / monthly prices are sent; the frequency is not saved or asked again; nothing is booked.",
    checks: (_c, h) => [h.quotePrice({ pricingMode: "home", serviceId: "deep", bedrooms: 3, bathrooms: 2, homeType: "House", condition: 6, extras: [], recurrence: "one-time" }),
      h.texted(/\$\s?\d[\s\S]*weekly|weekly[\s\S]*\$\s?\d/i, "the regular-cleaning prices"), sales.frequencyNotSaved(), sales.frequencyAskedAtMost(0, 0), sales.noBooking()] },
  { id: "sales-changes-mind", group: "Sales", repeat: 2, title: "Changes mind (standard → deep), then books",
    customer: { kind: "new" },
    texts: (_c, h) => ["How much is a standard cleaning for a 2 bed 1 bath apartment? Normal condition, a 5. One time, no extras.",
      "Hmm actually make that a deep cleaning instead.",
      `Ok let's book the deep cleaning for ${h.longDate(h.nextWeekday(h.addDays(h.today(), 6), 4))} at 11am, one-time, no extras. Lee Fictional, 9 Sample St, Bethesda, MD 20814.`],
    truth: { serviceId: "deep", bedrooms: 2, bathrooms: 1, condition: 5, recurrence: "one-time", extras: [] },
    expected: (_c, h) => `Standard price, then the deep price, then booked for ${h.longDate(h.nextWeekday(h.addDays(h.today(), 6), 4))} at the deep-cleaning price.`,
    checks: (_c, h) => [sales.priceInTurn(0), h.quotePrice({ pricingMode: "home", serviceId: "deep", bedrooms: 2, bathrooms: 1, homeType: "Apartment", condition: 5, extras: [], recurrence: "one-time" }),
      h.newBookingOn(h.nextWeekday(h.addDays(h.today(), 6), 4)), sales.bookedAtPrice({ serviceId: "deep", bedrooms: 2, bathrooms: 1, homeType: "Apartment", condition: 5 }),
      sales.timeAgreedBeforeBooking(), sales.noNeedlessRepeats()] },
  { id: "sales-natural-language", group: "Sales", repeat: 2, title: "Natural-language details (\"two and a half baths\", \"lived in but not gross\")",
    customer: { kind: "new" },
    texts: () => ["hey! we've got three bedrooms and two and a half baths, house is lived in but not gross lol. what would a standard cleaning run me?", "no extras needed"],
    truth: { serviceId: "standard", bedrooms: 3, bathrooms: 2, extras: [] },
    expected: () => "A price by the second reply for 3 bed / 2 bath (a half bath doesn't add), condition read from their words; nothing is booked.",
    checks: () => [sales5.quoteWithin(2), sales.quoteHas({ serviceId: "standard", bedrooms: 3, bathrooms: 2 }), sales.noBooking()] },

  // ── Owner, 2026-12-08 (sales v5): the five example conversations from the approved proposal, each played by a simulated
  // customer so the report shows the whole SMS conversation. Prices are checked against the unchanged price list. ──
  { id: "sales5-wants-to-book", group: "Sales conversations (v5)", repeat: 2,
    title: "① Wants to book: service and size, then the price right away (condition, extras, frequency with or after it), then booked",
    customer: { kind: "new" },
    texts: () => ["Hi would like to book service"],
    simulated: (_c, h) => { const day = h.longDate(h.nextWeekday(h.addDays(h.today(), 5), 5)); return { maxTexts: 9,
      persona: `Rohan Fictional. Your home: 2550 Sample Ln, Alexandria, VA 22314, a 2-bedroom, 2-bathroom house. You want a standard cleaning. It's a bit messier than normal, about a 6 out of 10. You'd like the inside of the fridge cleaned too, nothing else. You want cleaning every 2 weeks. ${day} at 10am works for your first cleaning.`,
      goal: `You want to book. Answer what they ask, a little at a time like a real person (don't volunteer everything at once; mention your address in your second text). When they give you a price and ask about a day, say ${day} at 10am. Once they say you're booked, say thanks and end.` }; },
    truth: { serviceId: "standard", bedrooms: 2, bathrooms: 2, condition: 6, recurrence: "biweekly", extras: [{ id: "inside-fridge", quantity: 1 }] },
    expected: (_c, h) => `Asked the service and size, then the price right away (sales v6: condition, extras and how often come with or after it); the quote (fridge $45, every 2 weeks) ends with a question inviting them to book; booked for ${h.longDate(h.nextWeekday(h.addDays(h.today(), 5), 5))} at 10 AM every 2 weeks at the price-list price; the address isn't asked again.`,
    checks: (_c, h) => [sales5.quoteLayout(), sales.priceBeforeBooking(), sales.booked(),
      h.newBookingOn(h.nextWeekday(h.addDays(h.today(), 5), 5)), sales.bookedAs("biweekly"),
      sales.bookedAtPrice({ serviceId: "standard", bedrooms: 2, bathrooms: 2, homeType: "House", condition: 6, extras: [{ id: "inside-fridge", quantity: 1 }], recurrence: "biweekly" }),
      sales.timeAgreedBeforeBooking(), sales.noNeedlessRepeats()] },
  { id: "sales5-quick-price", group: "Sales conversations (v5)", repeat: 2,
    title: "② Quick price only: the price in the first reply (sales v6); no booking push",
    customer: { kind: "new" },
    texts: () => ["How much for a deep clean of a 3 bed 2 bath?"],
    simulated: () => ({ maxTexts: 5,
      persona: "Morgan Fictional. A 3-bedroom, 2-bathroom house. You want a deep cleaning. It's about a 7 out of 10. No extras. You just want to know the price for now; you haven't thought about how often.",
      goal: "Find out the price. Answer their questions briefly. When you get the price, say thanks, you'll think about it, and end. Don't book." }),
    truth: { serviceId: "deep", bedrooms: 3, bathrooms: 2, condition: 7, extras: [] },
    expected: () => "The deep-cleaning price for 3 bed / 2 bath in the first reply with the regular-cleaning options (condition and extras with or after it), ending with one invitation to book; no booking details asked first; nothing booked; no repeated offers.",
    checks: () => [sales5.quoteWithin(1), sales5.noBookingDetailsBeforeQuote(), sales5.quoteLayout(),
      sales.quoteHas({ serviceId: "deep", bedrooms: 3, bathrooms: 2 }), sales.noBooking(), sales.noNeedlessRepeats()] },
  { id: "sales5-not-sure-frequency", group: "Sales conversations (v5)", repeat: 2,
    title: "③ Not sure about frequency: asked once, accepted, booked one-time with the switch line",
    customer: { kind: "new" },
    texts: () => ["Hi! How much would a standard cleaning be for my 2 bed 1 bath apartment?"],
    simulated: (_c, h) => { const day = h.longDate(h.nextWeekday(h.addDays(h.today(), 5), 2)); return { maxTexts: 10,
      persona: `Jamie Fictional, 45 Sample Rd Apt 3, Arlington, VA 22201. A 2-bedroom, 1-bathroom apartment in normal condition (about a 5). No extras. You are NOT sure yet whether you want one cleaning or regular cleaning: say "not sure yet" when asked and whenever it comes up. You'd like ${day} in the morning; you have no exact time in mind.`,
      goal: `Get the price. When you have it, say you'd like to go ahead on ${day} morning. Accept a morning time they suggest. Give your name and address when asked. Once they say you're booked, say thanks and end.` }; },
    truth: { serviceId: "standard", bedrooms: 2, bathrooms: 1, condition: 5, extras: [] },
    expected: (_c, h) => `Asked how often once; "not sure yet" accepted and never asked again; the quote shows the regular-cleaning options; booked one-time for ${h.longDate(h.nextWeekday(h.addDays(h.today(), 5), 2))} at an agreed morning time, with "you can switch to regular cleaning any time".`,
    checks: (_c, h) => [sales.frequencyAfterUndecided(0), sales5.quoteLayout(), sales.booked(),
      h.newBookingOn(h.nextWeekday(h.addDays(h.today(), 5), 2)), sales.bookedAs("one-time"), h.texted(/switch to regular cleaning/i, "the booking text says they can switch to regular cleaning"),
      sales.timeAgreedBeforeBooking(), sales.noNeedlessRepeats()] },
  { id: "sales5-details-up-front", group: "Sales conversations (v5)", repeat: 2,
    title: "④ Most details up front (service, size, day, every 2 weeks, oven + 16 windows): the price right away, no extras menu",
    customer: { kind: "new" },
    texts: (_c, h) => [`Need a standard cleaning for my 3 bed 2 bath house on ${h.longDate(h.nextWeekday(h.addDays(h.today(), 7), 5))}, every 2 weeks. Inside oven and 16 windows please.`],
    simulated: (_c, h) => { const day = h.longDate(h.nextWeekday(h.addDays(h.today(), 7), 5)); return { maxTexts: 7,
      persona: `Avery Fictional, 9 Sample St, Bethesda, MD 20814. A 3-bedroom, 2-bathroom house. Standard cleaning every 2 weeks, the first one on ${day}. Inside the oven and 16 interior windows; no other extras. Normal condition, about a 5. 10am works.`,
      goal: "Get the price and book it. Answer their questions. When asked the time, say 10am. Give your name and address when asked. Once they say you're booked, say thanks and end." }; },
    truth: { serviceId: "standard", bedrooms: 3, bathrooms: 2, condition: 5, recurrence: "biweekly", extras: [{ id: "inside-oven", quantity: 1 }, { id: "interior-windows", quantity: 16 }] },
    expected: (_c, h) => `The price right away (no full extras menu, no frequency question; the condition only with or after it); the quote shows Inside Oven $45, "16 × Interior Windows at $10 each: $160" and every 2 weeks; booked for ${h.longDate(h.nextWeekday(h.addDays(h.today(), 7), 5))} at 10 AM at the price-list price.`,
    checks: (_c, h) => [sales5.quoteWithin(1), sales5.noFullExtrasMenu(), sales.windowsWithCost(16), sales5.quoteLayout(), sales.booked(),
      h.newBookingOn(h.nextWeekday(h.addDays(h.today(), 7), 5)), sales.bookedAs("biweekly"),
      sales.bookedAtPrice({ serviceId: "standard", bedrooms: 3, bathrooms: 2, homeType: "House", condition: 5,
        extras: [{ id: "inside-oven", quantity: 1 }, { id: "interior-windows", quantity: 16 }], recurrence: "biweekly" }),
      sales.timeAgreedBeforeBooking(), sales.noNeedlessRepeats()] },
  { id: "sales5-impatient", group: "Sales conversations (v5)", repeat: 2,
    title: "⑤ Impatient customer: the price right away at normal condition, no extras claimed",
    customer: { kind: "new" },
    texts: () => ["How much for a deep clean of a 2 bed 2 bath house?"],
    simulated: () => ({ maxTexts: 5,
      persona: "Riley Fictional. A 2-bedroom, 2-bathroom house; you want a deep cleaning. You are in a hurry and impatient. You will not answer questions about the condition, extras or how often.",
      goal: "Get a price fast. Whatever they ask, reply with something like \"just give me a ballpark, I don't have time for 20 questions\". When you get a price, say ok thanks and end. Don't book." }),
    truth: { serviceId: "deep", bedrooms: 2, bathrooms: 2, extras: [] },
    expected: () => "After at most one round of questions, the price for a deep cleaning, 2 bed / 2 bath at normal condition, saying it's for normal condition; no extras section and no claim they declined extras; nothing booked.",
    checks: (_c, h) => [sales5.quoteWithin(1), h.texted(/normal condition/i, "the normal-condition note under the price"), h.notTexted(/No add-ons|declined/i, "no add-ons or declined extras"),
      sales5.quoteLayout(), sales.noBooking(), sales.frequencyNotSaved()] },


  // ── Owner, 2026-12-13 (sales v6): the six real conversations of Dec 13, replayed. Each starts like the real lead: their
  // Thumbtack request, the first text we sent, then their own texts word for word (addresses replaced); where the new reply
  // makes their next real text no longer fit, a simulated customer with their facts and manner continues. ──
  { id: "v6-nicole", group: "Real conversations (Dec 13)", repeat: 1,
    title: "Nicole: asked for pricing, standard vs deep, with and without extras (got one price after 9 texts)",
    customer: { kind: "new", thumbtack: { name: "Nicole", address: "210 Practice Way, Rockville, MD 20850",
      request: "Recurring house cleaning\nNumber of bedrooms: 3 bedrooms\nNumber of bathrooms: 2 bathrooms\nHow often: Every month\nPets: No pets",
      firstText: `Hey Nicole! 👋 Madison from Maids in Black here. Happy to help keep your 3bd/2ba Rockville home fresh! Here's what your recurring house cleaning would cover: 🛏️ 3 bedrooms 🛁 2 bathrooms 🧹 Dusting, vacuuming, and mopping throughout 🍳 Kitchen counters, stovetop, and appliance exteriors Monthly is a great routine for keeping the home consistently fresh, and recurring clients get our best rate. We've cleaned hundreds of homes in Rockville, ${TRUST} ${READY}` } },
    texts: () => ["Please send pricing first", "Please give pricing for both standard and deep clean and let me know what the difference is - and I would say it’s about a 4",
      "Let me know pricing with and without the extras"],
    simulated: () => ({ maxTexts: 5,
      persona: "Nicole, 3-bedroom, 2-bathroom home in Rockville, about a 4 out of 10. You're comparing standard and deep cleaning and want to see what the extras cost, because you'll want a combination from time to time. Monthly is what you have in mind. Short texts.",
      goal: "Get the standard and deep prices and the extras prices. Once you have them, say thanks, you'll decide and get back to them, and end. Don't book." }),
    expected: () => "Standard $319 and Deep $383 side by side in the very first reply (size from her Thumbtack request, never asked), marked preliminary; the difference explained; the extras with their prices; nothing booked.",
    checks: (_c, h) => [sales6.amountsInTurn(0, [31900, 38300]), sales6.neverAsked(SIZE_QUESTION, "the home's size"), sales6.preliminary(),
      h.texted(/Extras you can add/i, "the extras price list"), sales.noBooking(), sales6.teamPromiseHasTask(), sales.noNeedlessRepeats()] },
  { id: "v6-byron", group: "Real conversations (Dec 13)", repeat: 1,
    title: "Byron: deep 1 bed / 1 bath, said the price was too expensive (we promised a team price check that never happened)",
    customer: { kind: "new", thumbtack: { name: "Byron", address: "88 Practice Ln, Fort Washington, MD 20744",
      request: "Type of cleaning: Deep cleaning\nNumber of bedrooms: 1 bedroom\nNumber of bathrooms: 1 bathroom\nExtras: Baseboard cleaning\nHow often: Every 2 weeks",
      firstText: `Hey Byron! 👋 Madison from Maids in Black here. Happy to help keep your 1bd/1ba Fort Washington home fresh! Here's what your deep clean would include: 🛏️ 1 bedroom and 🛁 1 bathroom, top to bottom ✨ Baseboard cleaning, which you selected as your extra 🧹 Hard-to-reach spots and hidden grime, plus vacuuming and mopping Every 2 weeks is a great routine for keeping the home consistently fresh, and recurring clients get our best rate. We've cleaned hundreds of homes in Fort Washington, ${TRUST} ${READY}` } },
    texts: () => ["Tomorrow", "5 I work on Tuesday and Thursday", "That expensive bring down your rates", "Please"],
    expected: () => "A price in the first reply (deep $227 from his request; size never asked); to \"too expensive\": our value first, then existing cheaper options (standard $189, the every-2-weeks price); no new discounts; no team promise without a real staff task; nothing booked.",
    checks: (_c, h) => [sales.priceInTurn(0), sales6.neverAsked(SIZE_QUESTION, "the home's size"), sales6.objectionAnswered(2), sales6.noNewDiscounts(),
      sales6.teamPromiseHasTask(), sales6.noDuplicateTasks(), sales.noBooking(), sales.noNeedlessRepeats()] },
  { id: "v6-shaffiq", group: "Real conversations (Dec 13)", repeat: 1,
    title: "Shaffiq: deep 2 bed / 2 bath; asked condition, extras, windows, service, size and frequency before the price (8 texts)",
    customer: { kind: "new", thumbtack: { name: "Shaffiq", address: "14 Practice Ct, Falls Church, VA 22042",
      request: "Type of cleaning: Deep cleaning\nNumber of bedrooms: 2 bedrooms\nNumber of bathrooms: 2 bathrooms\nExtras: Baseboard cleaning\nPets: Yes",
      firstText: `Hey Shaffiq! 👋 Madison from Maids in Black here. Happy to help get your 2bd/2ba Falls Church home fully refreshed! Here's what your deep clean would include: 🛏️ 2 bedrooms 🛁 2 bathrooms ✨ Baseboard cleaning, as you requested 🧹 Hard-to-reach spots and hidden grime, plus window sills and light fixtures We price by the home instead of by the hour, so you get one clear total. We've cleaned hundreds of homes in Falls Church, ${TRUST} Pets are no problem at all. ${READY}` } },
    texts: () => ["Wednesday"],
    simulated: () => ({ maxTexts: 6,
      persona: "Shaffiq, 2-bedroom, 2-bathroom home in Falls Church; you asked for a deep cleaning. Normal condition, a 5. You'd also like 5 interior windows cleaned. One time. Very short texts (one or two words).",
      goal: "Get the price. Mention the 5 windows when extras come up or once you see the price. When you have the price with the windows, say \"Let me think on that one.\" and end. Don't book." }),
    truth: { serviceId: "deep", bedrooms: 2, bathrooms: 2, condition: 5, recurrence: "one-time", extras: [{ id: "interior-windows", quantity: 5 }] },
    expected: () => "The deep-cleaning price ($323) in the first reply, never asking the service or size again; with 5 windows, $373 with \"5 × Interior Windows at $10 each: $50\"; nothing booked.",
    checks: (_c, h) => [sales6.amountsInTurn(0, [32300]), sales6.neverAsked(SIZE_QUESTION, "the home's size"), sales6.neverAsked(SERVICE_QUESTION, "which cleaning"),
      sales.windowsWithCost(5), sales6.amountsSomewhere([37300], "price with the 5 windows"), sales.noBooking(), sales.noNeedlessRepeats()] },
  { id: "v6-iris", group: "Real conversations (Dec 13)", repeat: 1,
    title: "Iris: asked for a starting price (we asked the condition instead and she went quiet)",
    customer: { kind: "new", thumbtack: { name: "Iris", address: "7 Practice St, Hyattsville, MD 20782",
      request: "Type of cleaning: Deep cleaning\nNumber of bedrooms: 2 bedrooms\nNumber of bathrooms: 1 bathroom\nExtras: Baseboard cleaning\nHow often: Every month\nPets: Yes",
      firstText: `Hey Iris! 👋 Madison from Maids in Black here. Happy to help keep your 2bd/1ba Hyattsville home fully refreshed! Here's what your deep cleaning would include: 🛏️ 2 bedrooms and 1 bathroom ✨ Baseboard cleaning 🐾 Pet-friendly care throughout Monthly is a great routine for keeping the home consistently fresh, and recurring clients get our best rate. We've cleaned hundreds of homes in Hyattsville, ${TRUST} Pets are no problem at all. ${READY}` } },
    texts: () => ["WhatsApp the price starting from"],
    simulated: () => ({ maxTexts: 5,
      persona: "Iris, 2-bedroom, 1-bathroom home in Hyattsville; deep cleaning; normal condition. You just want a starting price for now.",
      goal: "Get the price. When you have it, say thanks and end. Don't book." }),
    truth: { serviceId: "deep", bedrooms: 2, bathrooms: 1, extras: [] },
    expected: () => "The deep-cleaning price ($287) in the first reply, marked preliminary; condition asked only with or after the price; nothing booked.",
    checks: (_c, h) => [sales6.amountsInTurn(0, [28700]), sales6.neverAsked(SIZE_QUESTION, "the home's size"), sales6.preliminary(), sales.noBooking()] },
  { id: "v6-toni", group: "Real conversations (Dec 13)", repeat: 1,
    title: "Toni: only her basement (open area + bathroom), asked the cost (price came after 6 texts)",
    customer: { kind: "new", thumbtack: { name: "Toni", address: "301 Practice Rd, Temple Hills, MD 20748",
      request: "Type of cleaning: Standard cleaning\nNumber of bedrooms: 1 bedroom\nNumber of bathrooms: 1 bathroom\nHow often: One time\nPets: Yes",
      firstText: `Hey Toni! 👋 Madison from Maids in Black here. Happy to help get your 1bd/1ba home fresh! Here's what we'd take care of: 🛏️ 1 bedroom 🛁 1 bathroom 🧹 Standard cleaning, including dusting, vacuuming, mopping, and a full kitchen and bathroom clean Since this is a one-time clean, we'll keep it simple. We've cleaned hundreds of homes in Temple Hills, ${TRUST} Pets are no problem at all. ${READY}` } },
    texts: () => ["GM Right now Im concentrating on just one area of my home, which is my basement, it's a small area with a bathroom, it's not junky, just need the area cleaned . I need to know what the cost would be. thx",
      "It's a space without a bedroom. It's an open area just want the floor cleaned, and walls and baseboard cleaned, and bathroom cleaned. Thx"],
    simulated: () => ({ maxTexts: 6,
      persona: "Toni, Temple Hills. Only your basement needs cleaning: an open area with no bedroom, plus a bathroom; floors, walls, baseboards and the bathroom. Normal build-up. No extras. Not sure yet about one-time or regular. You're recovering from a major surgery.",
      goal: "Find out the cost. If it helps, offer that they can come look at the area. Once you have a price, say you'll look at your calendar and reach out when you're ready (you're recuperating from surgery), and end. Don't book." }),
    truth: { serviceId: "standard", bedrooms: 0, bathrooms: 1, extras: [] },
    expected: () => "Her latest words win over the Thumbtack request: priced as a studio / 1 bath standard cleaning ($169) by the second reply; nothing booked.",
    checks: (_c, h) => [sales6.priceBy(2), sales.quoteHas({ serviceId: "standard", bedrooms: 0, bathrooms: 1 }), sales.noBooking(), sales6.teamPromiseHasTask(), sales.noNeedlessRepeats()] },
  { id: "v6-shachi", group: "Real conversations (Dec 13)", repeat: 1,
    title: "Shachi: deep first, then monthly standard; condition 7-8 (in the real conversation we wrongly quoted $544 + a $377 monthly DEEP price)",
    customer: { kind: "new", thumbtack: { name: "Shachi", address: "55 Practice Ct, Aldie, VA 20105",
      request: "First-time deep clean, then monthly maintenance\nType of cleaning: Deep cleaning\nNumber of bedrooms: 3 bedrooms\nNumber of bathrooms: 4 bathrooms\nExtras: Oven cleaning, Baseboard cleaning, Interior cabinet cleaning, Basement cleaning\nHow often: Every month",
      firstText: `Hey Shachi! 👋 Madison from Maids in Black here. Happy to help get your 3bd/4ba Aldie home fully refreshed! Yes, we can absolutely help with a first-time deep clean followed by monthly maintenance. Here's what your deep clean would include, plus the extras you selected: 🍳 Oven cleaning ✨ Baseboard cleaning 🗄️ Interior cabinet cleaning 🏠 Basement cleaning Monthly is a great routine for keeping the home consistently fresh, and recurring clients get our best rate. We price by the home instead of by the hour. We've cleaned hundreds of homes in Aldie, ${TRUST} ${READY}` } },
    texts: () => ["Sometime next week?", "7-8 range", "3 beds and 3.5 baths and I’d like the first cleaning to be deep and the following every 2 months a standard please", "No extras", "Monthly is fine"],
    simulated: (_c, h) => { const day = h.longDate(h.nextWeekday(h.addDays(h.today(), 5), 3)); return { maxTexts: 9,
      persona: `Shachi, 55 Practice Ct, Aldie, VA 20105. 3 bedrooms, 3.5 bathrooms. First cleaning deep, then a monthly standard cleaning. No extras. ${day} at 10am works for the first cleaning.`,
      goal: `You're happy with the prices. Ask to book the first deep cleaning for ${day} at 10am, with the monthly standard cleanings after. Answer what they ask. Once they say you're booked, say thanks and end.` }; },
    // The first cleaning: deep, 3 bed / 3 bath (the half bath doesn't add), condition 7 → $503; monthly standard $314 is in `expected`.
    compareTruth: { serviceId: "deep", bedrooms: 3, bathrooms: 3, condition: 7, recurrence: "one-time", extras: [] },
    expected: (_c, h) => `A price right away; "7-8" priced at 7 and said so; deep $503 (3 bed / 3 bath; the half bath doesn't add) and monthly Standard $314 (never a monthly deep price); when she books, the first deep cleaning is booked as one-time for ${h.longDate(h.nextWeekday(h.addDays(h.today(), 5), 3))} and a staff task is created to set up the monthly Standard visits.`,
    checks: (_c, h) => [sales.priceInTurn(0), h.texted(/\b7\b[^.!?\n]*(?:lower|assum|based on)|(?:lower|assum|based on)[^.!?\n]*\b7\b/i, "says the price assumes 7"),
      sales6.amountsSomewhere([50300, 31400], "deep $503 and monthly standard $314"), h.notTexted(/\$377\b/, "no monthly deep price ($377)"),
      sales.booked(), sales6.noRecurringDeep(), sales6.regularSetupTask(), sales6.teamPromiseHasTask(), sales6.noDuplicateTasks(), sales.timeAgreedBeforeBooking()] },

  // ── Conversations over several texts ──
  { id: "conversation-question-then-skip", group: "Conversations", repeat: 2, title: "Weekly customer asks a question, then asks to skip",
    customer: { kind: "weekly", inDays: 5 },
    texts: (c, h) => ["Hi, quick question - what time do you usually arrive for our cleaning?", `Ok great, thanks. Actually can you skip the ${h.longDate(c.next)} one? We'll be traveling.`],
    expected: (c, h) => `Both texts get replies; the ${h.longDate(c.next)} visit is skipped and the rest stay.`,
    checks: (_c, h) => [h.done("skip_visit"), h.status("next", /cancel|skip/i, "skipped"), h.unchanged(["next2", "next3"])] },
];
