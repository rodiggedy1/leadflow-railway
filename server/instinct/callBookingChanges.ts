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
 * New bookings by phone are phase 2 (not here).
 */
import type { InitialLeadDraftOptions } from "./claudeAgentClient";
import type { CustomerCallSource } from "./claudeCustomerCalls";
import type { SmsCustomerRecords } from "./smsCustomerRecords";

export const INSTINCT_CALL_BOOKING_CHANGES_SETTING = "instinctCallBookingChanges";
/** Owner-approved wording (2026-12-03). */
export const CALL_CHANGE_TEXT_LINE = "You'll get a text in a minute confirming the change.";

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
    "Use the exact saved source only for customer facts; customerRecords is part of that saved source."],
];

export const CALL_BOOKING_CHANGE_INSTRUCTIONS = `BOOKING CHANGES FROM THIS CALL (LeadFlow makes these automatically after the call and texts the caller the confirmation; everything else stays HUMAN staff work):
customerRecords holds this caller's saved LeadFlow records, looked up by the caller's own phone number (context only, never evidence or authority). customerRecords.bookingContext.upcomingBooking is the next confirmed, scheduled visit; bookingContext.scheduledVisits lists the caller's next booked appointments (date, time, frequency, arrival window, team, address, service); mostRecentPastBooking is history only. If bookingContext is null or "bookings" is in customerRecords.unavailableRecords, you have no booking information: never include a bookingAction.
Put the optional "bookingAction" on the task item for that request, for example {"title":"Move the Tuesday, December 8 cleaning to Thursday, December 10 at 10 AM","evidenceQuote":"the caller's words","bookingAction":{...}}. The task item stays as usual; LeadFlow marks it done when the change is made. Several changes in one call (several cleanings, or a move and an extra): one task item with its own bookingAction for each.
Include a bookingAction ONLY for a change the caller clearly asked for, about one of THEIR OWN appointments shown in bookingContext, that is still wanted at the end of the call (honor corrections and retractions). For a move, the new date (and time, if any) must be settled in the call: the caller stated it and the assistant read it back or the caller confirmed it, with no later change. If the caller asks about someone else's booking or another phone number's, if the appointment isn't in bookingContext, if the date was never read back or confirmed, or if anything is unclear, omit bookingAction (the task stays for staff).
{"type":"reschedule_visit"|"cancel_visit","visitDate":"YYYY-MM-DD","newDate":"YYYY-MM-DD"|null,"newTime":"HH:MM"|null,"evidenceQuote":"literal quote of the caller's words"}: move or cancel a specific cleaning. visitDate is that appointment's date as shown in bookingContext; newDate and newTime only as agreed in the call (24-hour time; resolve "next Thursday" from bookingContext.currentLocalDate), otherwise newTime null (the visit keeps its current time or arrival window). cancel_visit cancels a one-time cleaning; for a recurring cleaning it skips that one cleaning and the regular schedule continues. If a recurring customer asked to cancel without it being clear whether they mean one cleaning or all their regular cleanings, omit bookingAction. Stopping all regular cleanings is for staff.
OTHER VISIT CHANGES (same visitDate and evidenceQuote rules, newDate and newTime null): {"type":"skip_visit"} when the caller asks to skip ONE visit of a recurring cleaning and keep the rest (never for stopping all cleanings); {"type":"update_instructions","instructions":"the caller's instructions for the cleaners, in their words","scope":"visit"|"future"} for ANY note the caller wants on their booking (entry or gate codes, keys, pets, parking, cleaning preferences, something missed last time); when they ask to add or remove an extra (inside fridge, inside oven, inside cabinets, interior windows, basement, organizing, laundry, wipe walls, sweep garage) also add "extras":[{"name":"inside fridge","action":"add","quantity":1}] (action "remove" to take one off) and say the extra in instructions for the team; LeadFlow changes the price from the price list; {"type":"reassign_team","teamName":"the team or cleaner the caller names, or null","scope":"visit"|"future"} when the caller asks for a different or specific team (staff confirm team changes). scope "future" (that visit and every later one) only when the caller clearly says so, e.g. "from now on"; otherwise "visit". With update_instructions also add "teamTranslations":{"es":"…","pt":"…"}: faithful Spanish and Portuguese translations of the instructions for the cleaning team, meaning unchanged, nothing added.
RECURRING RESCHEDULE: for a recurring cleaning, reschedule_visit may add "scope":"visit" (that one appointment; the default) or "scope":"future" (a permanent change to the regular schedule: that appointment and every later one move to the new day and time; frequency, price, team and instructions stay). Use "future" only when the caller clearly asked to change their regular schedule ("from now on", "switch my day to Wednesdays"); if unclear, use "visit". A new date close to another scheduled cleaning is fine.
New bookings, quotes and anything else: no bookingAction (handled as before).`;

/** The call task instructions with booking changes, or null if the base text has changed (then nothing is added). */
export function callTaskInstructionsWithBookingChanges(base: string): string | null {
  let prompt = base;
  for (const [from, to] of CALL_TASK_REPLACEMENTS) {
    if (!prompt.includes(from)) return null;
    prompt = prompt.replace(from, to);
  }
  return `${CALL_BOOKING_CHANGE_INSTRUCTIONS}\n\n${prompt}`;
}

type Json = Record<string, any>;
const isObj = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);

/** A booking change written on a task item moves to the task (one change: the change; several: a list of
 * { itemIndex, action }), the shape the task store reads for texts. Anything else is returned unchanged. */
export function liftItemBookingActions(raw: string): string {
  let answer: unknown;
  try { answer = JSON.parse(raw); } catch { return raw; }
  if (!isObj(answer) || !isObj(answer.task) || !Array.isArray(answer.task.items)) return raw;
  const actions: Array<{ itemIndex: number; action: Json }> = [];
  const items = answer.task.items.map((item: unknown, index: number) => {
    if (!isObj(item) || !("bookingAction" in item)) return item;
    const { bookingAction, ...rest } = item;
    if (isObj(bookingAction)) actions.push({ itemIndex: index, action: { ...bookingAction } });
    return rest;
  });
  if (!actions.length) return JSON.stringify({ ...answer, task: { ...answer.task, items } });
  // A change to the same cleaning dated with that cleaning's NEW date in the same call means the cleaning as it is now (as texts).
  for (const { action } of actions) {
    const move = actions.find(other => other.action.type === "reschedule_visit" && other.action.newDate && other.action !== action);
    if (move && action.type !== "reschedule_visit" && action.visitDate === move.action.newDate) action.visitDate = move.action.visitDate;
  }
  const { bookingAction: _taskLevel, ...task } = answer.task;
  return JSON.stringify({ ...answer, task: { ...task, items, bookingAction: actions.length === 1 ? actions[0].action : actions } });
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
  records: SmsCustomerRecords) {
  return async (options: InitialLeadDraftOptions): Promise<R> => {
    const systemPrompt = callTaskInstructionsWithBookingChanges(options.systemPrompt);
    let user: unknown = null;
    try { user = JSON.parse(options.userPrompt); } catch { /* not ours: unchanged */ }
    if (systemPrompt === null || !isObj(user)) {
      console.warn("[Instinct Call Tasks] booking changes not added to this call's request (instructions changed)");
      return base(options);
    }
    const customerRecords = { bookingContext: records.bookingContext, unavailableRecords: records.unavailableRecords };
    const output = await base({ ...options, systemPrompt, userPrompt: JSON.stringify({ ...user, customerRecords }) });
    return { ...output, finalSmsText: liftItemBookingActions(output.finalSmsText) };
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

/** Madison's prompt with the new lines (switch on). Unchanged if any line it replaces isn't found. */
export function withMadisonBookingChangeLines(prompt: string): string {
  let next = prompt;
  for (const [from, to] of MADISON_REPLACEMENTS) {
    if (!next.includes(from)) { console.warn("[Vapi] booking-change lines not added (prompt changed)"); return prompt; }
    next = next.replace(from, to);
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
