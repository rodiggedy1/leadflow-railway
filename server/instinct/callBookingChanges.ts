/**
 * AI phone calls make booking changes (owner-approved 2026-12-03), with the same access, abilities and outcomes as texts.
 *
 * After Madison's call, Claude reads the transcript (as today) together with the caller's saved LeadFlow records (the same
 * ones a text gets, looked up by the caller's own verified number) and may attach the same booking change a text would. LeadFlow
 * AI then makes it with the existing steps and switches and texts the caller the confirmation (bookingAutopilot.ts).
 * During the call, Madison reads the date and time back, answers questions about the caller's bookings from the same records,
 * and says "You'll get a text in a minute confirming the change."
 *
 * Switch: Settings → "AI: make booking changes from phone calls" (on unless turned off). Off: everything is exactly as before.
 *
 * New bookings by phone (owner-approved 2026-12-03), with this switch AND "AI: book new cleanings by text" on:
 *  - a new caller's cleaning is booked during the call when Madison sends the quote, by the SMS booking function, and the
 *    caller gets the SMS "You're booked" text with the card link instead of the quote link (callBookingQuoteApplication.ts);
 *  - a returning caller who wants the same cleaning again gets the SMS book-again rules, word for word, after the call.
 */
import type { InitialLeadDraftOptions } from "./claudeAgentClient";
import type { CustomerCallSource } from "./claudeCustomerCalls";
import type { SmsCustomerRecords } from "./smsCustomerRecords";
import type { taskWithBookingChanges } from "./structuredAnswer";

export const INSTINCT_CALL_BOOKING_CHANGES_SETTING = "instinctCallBookingChanges";
/** Owner-approved wording (2026-12-03). */
export const CALL_CHANGE_TEXT_LINE = "You'll get a text in a minute confirming the change.";

/** New bookings by phone: both switches on (each on unless staff turned it off). A failed read: off (today's behavior). */
export async function callNewBookingsOn(read?: (key: string) => Promise<string>): Promise<boolean> {
  try {
    if (!await callBookingChangesOn(read)) return false;
    const { INSTINCT_BOOKS_NEW_CUSTOMERS_SETTING } = await import("./smsQuoteBooking");
    const value = read ? await read(INSTINCT_BOOKS_NEW_CUSTOMERS_SETTING)
      : await (await import("../settingsRouter")).getSetting(INSTINCT_BOOKS_NEW_CUSTOMERS_SETTING, "true");
    return value.trim() !== "false";
  } catch { return false; }
}
/** Madison books the quote during the call: both switches on and the AI not paused for the number the text goes to. */
export async function callBooksNewCleanings(db: unknown, phone: string, deps: { on?: () => Promise<boolean>; paused?: (phone: string) => Promise<boolean> } = {}): Promise<boolean> {
  try {
    if (!await (deps.on ?? (() => callNewBookingsOn()))()) return false;
    return !await (deps.paused ?? (async (number: string) => (await import("./conversationPause")).isInstinctPausedSafely(db as never, number)))(phone);
  } catch { return false; }
}

/** On unless staff turned it off. A failed read keeps today's behavior (off). */
export async function callBookingChangesOn(read?: (key: string) => Promise<string>): Promise<boolean> {
  try {
    const value = read ? await read(INSTINCT_CALL_BOOKING_CHANGES_SETTING)
      : await (await import("../settingsRouter")).getSetting(INSTINCT_CALL_BOOKING_CHANGES_SETTING, "true");
    return value.trim() !== "false";
  } catch { return false; }
}

// ───────────────────────── after the call: Claude's instructions ─────────────────────────
/** The call task instructions keep every rule; these sentences change so a task item may carry a booking change. */
const CALL_TASK_REPLACEMENTS: Array<[string, string]> = [
  ["Generate content only. No send, mutation, business execution, tool call, booking lookup, customer reply draft, spoken message or human-completion message is authorized.",
    "Generate content only: you send, change and look up nothing yourself; LeadFlow itself carries out each bookingAction you include, as described under BOOKING CHANGES FROM THIS CALL. No tool call, customer reply draft, spoken message or human-completion message is authorized."],
  ['"evidenceQuote":"literal quote of the caller\'s words from one caller line of the transcript"}]}|null}, with no other fields or markdown.',
    '"evidenceQuote":"literal quote of the caller\'s words from one caller line of the transcript"}]}|null}, with no other fields or markdown, except the optional item field "bookingAction" described under BOOKING CHANGES FROM THIS CALL.'],
  ["Use the exact saved source only for customer facts.",
    "Use the exact saved source only for customer facts; bookingContext and unavailableRecords are part of that saved source."],
];

/** The only call-specific words: how the SMS booking-change rules (used word for word, below) read for a call. */
export const CALL_BOOKING_CHANGE_INSTRUCTIONS = `BOOKING CHANGES FROM THIS CALL: the SMS booking-change rules that follow apply to this call exactly as written, read this way: the customer is the caller; "CURRENT incomingMessage" means the caller's own lines in this call's transcript (honor later corrections and retractions); bookingContext and unavailableRecords are this caller's saved records, looked up by the caller's own phone number. There is no replyText: where the rules say to ask the customer in replyText, omit bookingAction instead (the task stays for staff). A new date or time counts only if it was confirmed on the call (the assistant read it back and the caller agreed). Only the caller's own appointments in bookingContext.`;

/** The SMS booking-change rules, word for word from the SMS instructions (one text for both: a change there reaches calls). */
export function smsBookingChangeRules(smsInstructions: string): string | null {
  const start = smsInstructions.indexOf("BOOKING ACTION (on a task item)");
  return start < 0 ? null : smsInstructions.slice(start);
}

/** The call task instructions with booking changes, or null if the base text has changed (then nothing is added). */
export function callTaskInstructionsWithBookingChanges(base: string, smsRules: string): string | null {
  let prompt = base;
  for (const [from, to] of CALL_TASK_REPLACEMENTS) {
    if (!prompt.includes(from)) return null;
    prompt = prompt.replace(from, to);
  }
  return `${CALL_BOOKING_CHANGE_INSTRUCTIONS}\n${smsRules}\n\n${prompt}`;
}

type Json = Record<string, any>;
const isObj = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);

/** The answer's task and booking changes read by the SAME code as texts (structuredAnswer.ts). Only an answer with
 * booking changes is rewritten; anything else is returned unchanged (today's call task reading). */
export function liftItemBookingActions(raw: string, read: typeof taskWithBookingChanges): string {
  let answer: unknown;
  try { answer = JSON.parse(raw); } catch { return raw; }
  if (!isObj(answer) || !isObj(answer.task) || !Array.isArray(answer.task.items)
    || !answer.task.items.some((item: unknown) => isObj(item) && "bookingAction" in item)) return raw;
  return JSON.stringify({ ...answer, task: read(answer.task, "", []) });
}

/** The caller's saved records (the same reader texts use), by the caller's own verified number. null: no number. */
export async function readCallCustomerRecords(db: unknown, source: Pick<CustomerCallSource, "callerPhone" | "sessionId">): Promise<SmsCustomerRecords | null> {
  if (!source.callerPhone) return null;
  const { createSmsCustomerRecordsReader } = await import("./smsCustomerRecords");
  const { readVoiceCustomerBookingContext } = await import("./voiceCustomerBookingLookup");
  return createSmsCustomerRecordsReader(db as never, readVoiceCustomerBookingContext)({ sessionId: source.sessionId ?? 0, fromPhone: source.callerPhone } as never);
}

/** Wraps the call task's AI request: the instructions above, the caller's records with the call, and the answer's booking
 * changes in the task store's shape. If the instructions can't be applied, the request is unchanged (today's behavior). */
export function withCallBookingChanges<R extends { finalSmsText: string }>(base: (options: InitialLeadDraftOptions) => Promise<R>,
  records: SmsCustomerRecords, options: { bookAgain?: boolean } = {}) {
  const bookAgain = options.bookAgain === true && records.returningCustomer === true;
  return async (options: InitialLeadDraftOptions): Promise<R> => {
    const { SMS_HISTORY_AND_RECORDS_INSTRUCTIONS, SMS_BOOK_AGAIN_INSTRUCTIONS, SMS_ACCESS_INFO_INSTRUCTION } = await import("./smsBookingQuoteGeneration");
    const baseRules = smsBookingChangeRules(SMS_HISTORY_AND_RECORDS_INSTRUCTIONS);
    // Owner, 2026-12-06: the texts' access-info sentence too (entry codes, keys, parking go on the booking).
    const changeRules = baseRules === null ? null : `${baseRules}\n\n${SMS_ACCESS_INFO_INSTRUCTION}`;
    // A returning caller (new bookings by phone on, nothing booked or quoted on this call): the SMS book-again rules too.
    const smsRules = changeRules !== null && bookAgain ? `${changeRules}\n\n${SMS_BOOK_AGAIN_INSTRUCTIONS}` : changeRules;
    const systemPrompt = smsRules === null ? null : callTaskInstructionsWithBookingChanges(options.systemPrompt, smsRules);
    let user: unknown = null;
    try { user = JSON.parse(options.userPrompt); } catch { /* not ours: unchanged */ }
    if (systemPrompt === null || !isObj(user)) {
      console.warn("[Instinct Call Tasks] booking changes not added to this call's request (instructions changed)");
      return base(options);
    }
    // The same record fields, under the same names, as a text gets.
    const output = await base({ ...options, systemPrompt, userPrompt: JSON.stringify({ ...user, bookingContext: records.bookingContext, unavailableRecords: records.unavailableRecords }) });
    const { taskWithBookingChanges } = await import("./structuredAnswer");
    return { ...output, finalSmsText: liftItemBookingActions(output.finalSmsText, taskWithBookingChanges) };
  };
}

// ───────────────────────── during the call: Madison ─────────────────────────
/** Madison's lines for existing customers (prompt refreshed with the switch; the old lines when it is off). */
const MADISON_REPLACEMENTS: Array<[string, string]> = [
  ["Only use appointment details when hasUpcomingBooking=true and upcomingBooking is present.",
    "Only use appointment details when hasUpcomingBooking=true and upcomingBooking or scheduledVisits is present."],
  ["- If they want to reschedule: call rescheduleRequest (do NOT start a new booking flow).",
    "- If they want to move a cleaning: make sure which cleaning (from upcomingBooking or scheduledVisits) and the new date, and the time if they want one. Read it back, for example \"Just to confirm, you'd like to move your Tuesday, December 8 cleaning to Thursday, December 10 at 10 AM, is that right?\", and wait for their yes. Then call rescheduleRequest with currentDate and preferredNewDate (do NOT start a new booking flow). If they want to change their regular day from now on, say so in notes."],
  ["- If they want to cancel: call cancelRequest (do NOT start a new booking flow).",
    "- If they want to cancel: read back the date of the cleaning they want to cancel and wait for their yes. If it is a regular (recurring) cleaning, first ask whether they mean just that one cleaning or all their regular cleanings. Then call cancelRequest (do NOT start a new booking flow)."],
  ["- For reschedule/cancel/complaint: after calling the tool, say \"I've submitted your request and our team will call you back shortly to confirm.\"",
    "- After rescheduleRequest or cancelRequest, say the message the tool returns, word for word.\n"
    + "- For a complaint: after calling complaintRequest, say \"I've submitted your request and our team will call you back shortly to confirm.\"\n"
    + `- If they want to skip one cleaning, add or remove an extra (inside fridge, inside oven, inside cabinets, interior windows, basement, organizing, laundry, wipe walls, sweep garage), or leave instructions for the cleaners (gate or entry code, keys, pets, parking, preferences) for a cleaning listed in scheduledVisits: read back what they asked and for which cleaning, wait for their yes, then say "${CALL_CHANGE_TEXT_LINE}" If that cleaning isn't in scheduledVisits, say the team will take care of it and confirm.\n`
    + "- If they ask about their bookings, answer from upcomingBooking, scheduledVisits (their booked appointments: date, time, arrival window, team, address, service) and customerCard (their bookings' service, home size, extras, prices, how often, how they pay, shown only as card brand and last 4 digits, and their last cleaning), exactly as shown. Never estimate a different price and never say more about a card than its brand and last 4 digits. If what they ask isn't there, say the team will follow up."],
];

/** Book again during the call (new bookings by phone): Madison confirms the day and says what SMS replies say. */
export const MADISON_BOOK_AGAIN_LINE = "- If customerCard shows they have booked with us before and they want the same cleaning as last time on a day they give: do not start a new quote. Read back the day (and the time, if they gave one) and wait for their yes, then say \"I'm booking that for you now, and you'll get the booking confirmation text in a minute.\" If they want something different (another address, home size, service, extras or how often), quote it as for any new cleaning.";

/** Madison's prompt with the new lines (switch on). Unchanged if any line it replaces isn't found. */
export function withMadisonBookingChangeLines(prompt: string, newBookings = false): string {
  let next = prompt;
  const replacements = newBookings
    ? MADISON_REPLACEMENTS.map(([from, to], index) => index === MADISON_REPLACEMENTS.length - 1 ? [from, `${to}\n${MADISON_BOOK_AGAIN_LINE}`] as [string, string] : [from, to] as [string, string])
    : MADISON_REPLACEMENTS;
  for (const [from, to] of replacements) {
    if (!next.includes(from)) { console.warn("[Vapi] booking-change lines not added (prompt changed)"); return prompt; }
    next = next.replace(from, to);
  }
  return next;
}

/** New bookings by phone, Madison's booking script (owner-approved 2026-12-03, both switches on): she says the price as
 * soon as getBookingQuote gives it, offers to book, says "booking" (not "quote"), reads the details back and books. Each
 * pair replaces one sentence of the call quote instructions (callBookingQuote.ts). */
const MADISON_NEW_BOOKING_REPLACEMENTS: Array<[string, string]> = [
  ["unless textBookingQuote returns bookingConfirmed: true; then say the line its message gives, word for word.",
    "unless textBookingQuote returns bookingConfirmed: true; then say the line its message gives, word for word.\nSay \"book\" and \"booking\" to the caller, never \"quote\": you offer to book the cleaning, not to text a quote. textBookingQuote books it and texts the booking confirmation."],
  ["Do not text unless the caller explicitly requests it.", "Do not book or text unless the caller says yes to booking."],
  ["Re-run getBookingQuote if any pricing fact changes before stating the revised price.",
    "Re-run getBookingQuote if any pricing fact changes before stating the revised price. As soon as getBookingQuote succeeds, tell the caller the price right away: priceFormatted, and for a recurring cleaning also futureVisitPriceFormatted for each later visit. Then ask: \"Would you like me to book that for you?\""],
  ["5. If the caller requests a NEW cleaning quote by text, collect their preferred local calendar date AND time and complete service address including city before texting.",
    "5. If the caller wants to book, collect their preferred local calendar date AND time and complete service address including city before booking."],
  ["7. Before textBookingQuote, ensure the caller's real name and full address including city have been collected and confirmed.",
    "7. Before textBookingQuote, ensure the caller's real name and full address including city have been collected and confirmed. Then read back the day (from upcomingDays), time, address, name and text number in one sentence and wait for their yes before calling textBookingQuote."],
];
/** Madison's prompt with the booking script (applied after withCallBookingQuoteInstructions). Unchanged if any sentence it replaces isn't found. */
export function withMadisonNewBookingLines(prompt: string): string {
  let next = prompt;
  for (const [from, to] of MADISON_NEW_BOOKING_REPLACEMENTS) {
    if (!next.includes(from)) { console.warn("[Vapi] booking script lines not added (prompt changed)"); return prompt; }
    next = next.replace(from, () => to);
  }
  return next;
}

/** What Madison says after rescheduleRequest/cancelRequest: the new line only when LeadFlow AI can make the change (switch
 * on, the caller's own number, a LeadFlow appointment on file, AI not paused); otherwise the existing message. */
export async function callChangeToolMessage(input: { phone: string; callerPhone: string | null }, existing: string,
  deps: { on?: () => Promise<boolean>; hasVisits?: (phone: string) => Promise<boolean>; paused?: (phone: string) => Promise<boolean> } = {}): Promise<string> {
  try {
    const { normalizePhone } = await import("../utils/phone");
    const phone = normalizePhone(input.phone), caller = input.callerPhone ? normalizePhone(input.callerPhone) : null;
    if (!phone || !caller || phone !== caller) return existing;
    if (!await (deps.on ?? (() => callBookingChangesOn()))()) return existing;
    if (await (deps.paused ?? defaultPaused)(caller)) return existing;
    if (!await (deps.hasVisits ?? defaultHasVisits)(caller)) return existing;
    return CALL_CHANGE_TEXT_LINE;
  } catch { return existing; }
}
async function defaultPaused(phone: string): Promise<boolean> {
  const db = await (await import("../db")).getDb();
  if (!db) return true;
  return (await import("./conversationPause")).isInstinctPausedSafely(db as never, phone);
}
async function defaultHasVisits(phone: string): Promise<boolean> {
  const db = await (await import("../db")).getDb();
  if (!db) return false;
  return (await (await import("./claudeBookingActions")).upcomingVisits(db, phone, undefined, { includeContinuations: true })).length > 0;
}

/** Madison's lookup, for the caller's own number only (switch on, AI not paused): the same booking information a text gets —
 * the caller's booked LeadFlow appointments (which the older lookup could miss) and their customer card. Otherwise unchanged. */
export async function withCallerBookingDetails<T extends { found: boolean; hasUpcomingBooking: boolean; lookupAvailable: boolean }>(result: T,
  input: { phone: string; callerPhone: string | null },
  deps: { on?: () => Promise<boolean>; paused?: (phone: string) => Promise<boolean>; visits?: (phone: string) => Promise<Array<Record<string, any>>>;
    card?: (phone: string) => Promise<Record<string, unknown> | null> } = {}): Promise<T | (T & { scheduledVisits?: unknown[]; customerCard?: unknown })> {
  try {
    const { normalizePhone } = await import("../utils/phone");
    const phone = normalizePhone(input.phone), caller = input.callerPhone ? normalizePhone(input.callerPhone) : null;
    if (!result.lookupAvailable || !phone || !caller || phone !== caller) return result;
    if (!await (deps.on ?? (() => callBookingChangesOn()))()) return result;
    if (await (deps.paused ?? defaultPaused)(caller)) return result;
    const [visits, card] = await Promise.allSettled([
      (deps.visits ?? defaultVisits)(caller),
      (deps.card ?? defaultCard)(caller),
    ]);
    const { scheduledVisitsFor } = await import("./smsCustomerRecords");
    const scheduled = visits.status === "fulfilled" && visits.value.length ? scheduledVisitsFor(visits.value as never) : null;
    const customerCard = card.status === "fulfilled" && card.value ? card.value : null;
    if (!scheduled && !customerCard) return result;
    return { ...result, ...(scheduled ? { found: true, hasUpcomingBooking: true, scheduledVisits: scheduled } : {}),
      ...(customerCard ? { found: true, customerCard } : {}) };
  } catch { return result; }
}
async function defaultVisits(phone: string) {
  const db = await (await import("../db")).getDb();
  if (!db) return [];
  return (await import("./claudeBookingActions")).upcomingVisits(db, phone, undefined, { includeContinuations: true });
}
async function defaultCard(phone: string) {
  const db = await (await import("../db")).getDb();
  if (!db) return null;
  return (await import("./customerCard")).readCustomerCard(db as never, phone);
}
