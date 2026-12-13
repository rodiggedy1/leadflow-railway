/**
 * Replies never fail because of one bad part (owner-approved 2026-12-02). Instinct's answer is read loosely: text around
 * the answer, unknown fields, a booking change placed outside the task, a missing or half-filled task are all repaired.
 * Anything that still can't be used (the task, the quote update) is left out and listed in `dropped`, so the reply still
 * goes to the customer and staff see on a task what was left out. Only an answer with no reply text at all is unusable
 * (then the existing one retry runs, and after it the customer gets the holding text).
 */
import { proposedCustomerTaskSchema, type CustomerReplyPlan, type ProposedCustomerTask } from "../../shared/claudeCustomerTasks";
import { smsBookingIntentSchema, smsBookingQuoteUpdateSchema } from "./smsBookingQuote";

export const NO_USABLE_REPLY = "NO_USABLE_REPLY";
/** No reply could be found; keeps the start of what Instinct sent so staff (and we) can see why. */
export class UnusableReplyError extends Error {
  constructor(readonly rawAnswer: string) { super(NO_USABLE_REPLY); }
}
const object = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const text = (value: unknown): string | null => typeof value === "string" && value.trim() ? value.trim() : null;

/** Every balanced {...} in the text (braces inside strings ignored), outermost first. */
function objectsIn(text: string): string[] {
  const found: string[] = [];
  for (let start = text.indexOf("{"); start !== -1 && found.length < 20; start = text.indexOf("{", start + 1)) {
    let depth = 0, inString = false, escaped = false;
    for (let i = start; i < text.length; i++) {
      const c = text[i];
      if (inString) { if (escaped) escaped = false; else if (c === "\\") escaped = true; else if (c === '"') inString = false; continue; }
      if (c === '"') inString = true;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) { found.push(text.slice(start, i + 1)); break; }
    }
  }
  return found;
}
/** Small slips fixed: curly quotes, "a"|"b" written as a choice, trailing commas. */
const repaired = (candidate: string) => candidate.replace(/[\u201C\u201D]/g, '"')
  .replace(/("(?:[^"\\]|\\.)*")(?:\s*\|\s*"(?:[^"\\]|\\.)*")+/g, "$1").replace(/,(\s*[}\]])/g, "$1");
const hasReply = (value: Record<string, unknown>) => Boolean(text(value.replyText) ?? text(value.reply) ?? text(value.message) ?? text(value.text));
/** The answer object, with or without code fences, words around it, or small JSON slips. */
function answerObject(raw: string, dropped: string[]): Record<string, unknown> {
  const unfenced = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  const parsedObjects: Array<Record<string, unknown>> = [];
  for (const candidate of [unfenced, ...objectsIn(unfenced)]) {
    if (!candidate.startsWith("{")) continue;
    for (const form of [candidate, repaired(candidate)]) {
      try { const parsed = object(JSON.parse(form)); if (parsed) parsedObjects.push(parsed); break; } catch { /* try the repaired form */ }
    }
    if (parsedObjects.length && hasReply(parsedObjects[parsedObjects.length - 1])) return parsedObjects[parsedObjects.length - 1];
  }
  // (An object without a reply, e.g. only the inner booking change, is not the answer: look for the reply text below.)
  // Last resort: the reply text alone (the rest of the answer can't be read).
  const match = unfenced.match(/"(?:replyText|reply|message)"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  if (match) {
    try {
      const replyText = JSON.parse(`"${match[1]}"`) as string;
      if (replyText.trim()) {
        // The booking change, if it can still be read on its own, is kept (owner, 2026-12-02).
        const at = unfenced.indexOf('"bookingAction"');
        const change = at === -1 ? null : objectsIn(unfenced.slice(at)).map(candidate => {
          for (const form of [candidate, repaired(candidate)]) { try { return object(JSON.parse(form)); } catch { /* next */ } }
          return null;
        }).find(Boolean) ?? null;
        dropped.push(change ? "the rest of Instinct's answer except the booking change (it couldn't be read)" : "the rest of Instinct's answer (it couldn't be read)");
        return change ? { replyText, bookingAction: change } : { replyText };
      }
    } catch { /* not usable */ }
  }
  throw new UnusableReplyError(raw.slice(0, 300));
}

/** A task in any near-correct shape, repaired; null when nothing usable is left. */
function repairTask(raw: unknown, inboundText: string): ProposedCustomerTask | null {
  const task = object(raw);
  if (!task) return null;
  const rawItems = Array.isArray(task.items) ? task.items : [];
  const items = rawItems.map(value => {
    const item = object(value);
    const title = item ? text(item.title) ?? text(item.text) ?? text(item.name) : text(value);
    return title ? { title, evidenceQuote: (item && text(item.evidenceQuote)) ?? inboundText } : null;
  }).filter((item): item is { title: string; evidenceQuote: string } => item !== null);
  const title = text(task.title) ?? items[0]?.title ?? null;
  if (!title) return null;
  const repaired = { title, items: items.length ? items : [{ title, evidenceQuote: inboundText }],
    ...(task.bookingAction !== undefined && task.bookingAction !== null ? { bookingAction: task.bookingAction } : {}) };
  const parsed = proposedCustomerTaskSchema.safeParse(repaired);
  return parsed.success ? parsed.data : null;
}

/** Owner, 2026-12-08: an unreadable quote update that asked for a quote or link (its promise must not be sent). */
export const promisedQuote = (value: unknown): boolean => {
  const action = object(value)?.action;
  return action === "quote" || action === "link";
};
export function readInstinctAnswer(raw: string, inboundText: string): { value: Record<string, unknown>; dropped: string[]; quotePromised?: true } {
  const dropped: string[] = [], answer = answerObject(raw, dropped);
  const replyText = text(answer.replyText) ?? text(answer.reply) ?? text(answer.message) ?? text(answer.text);
  if (!replyText) throw new UnusableReplyError(raw.slice(0, 300));
  // A booking change put next to the task (or with no task) belongs inside the task.
  let rawTask: unknown = answer.task ?? null;
  if (answer.bookingAction !== undefined && answer.bookingAction !== null) {
    const base = object(rawTask) ?? { title: "Booking change", items: [{ title: "Booking change", evidenceQuote: inboundText }] };
    rawTask = { ...base, bookingAction: base.bookingAction ?? answer.bookingAction };
  }
  const task = rawTask === null ? null : repairTask(rawTask, inboundText);
  if (rawTask !== null && task === null) dropped.push("the staff task (it couldn't be read)");
  let bookingQuote: unknown = answer.bookingQuote ?? null, quotePromised = false;
  // New-customer price additions (owner, 2026-12-13): read beside the quote update, never part of it.
  let quoteOptions: unknown = object(answer.quoteOptions) ?? null;
  const withOptions = object(bookingQuote);
  if (withOptions && "priceOptions" in withOptions) {
    const { priceOptions, ...rest } = withOptions;
    quoteOptions = object(priceOptions) ?? quoteOptions; bookingQuote = rest;
  }
  if (bookingQuote !== null) {
    // Booking intent (owner, 2026-12-08): a "none" or unreadable one is left out on its own (then LeadFlow never books).
    const quote = object(bookingQuote);
    if (quote && "bookingIntent" in quote) {
      const intent = object(quote.bookingIntent);
      const { bookingIntent: _intent, ...rest } = quote;
      const cleaned = intent && intent.kind !== "accepted_offer" ? (({ offerTurnIndex: _offer, ...kept }) => kept)(intent) : intent;
      bookingQuote = smsBookingIntentSchema.safeParse(cleaned).success ? { ...rest, bookingIntent: cleaned } : rest;
    }
    const parsed = smsBookingQuoteUpdateSchema.safeParse(bookingQuote);
    if (!parsed.success) { quotePromised = promisedQuote(bookingQuote); bookingQuote = null; dropped.push(quoteNotSentNote("unreadable")); } else bookingQuote = parsed.data;
  }
  const template = text(answer.quoteTextTemplate);
  const language = answer.quotePresentationLanguage === "en" || answer.quotePresentationLanguage === "es" ? answer.quotePresentationLanguage : null;
  return { value: { replyText, task, bookingQuote, quoteTextTemplate: bookingQuote === null ? null : template, quotePresentationLanguage: language,
    ...(answer.qualityComplaint !== undefined ? { qualityComplaint: answer.qualityComplaint } : {}),
    ...(answer.askTeamForEta === true ? { askTeamForEta: true } : {}), ...(answer.confirmAppointment === true ? { confirmAppointment: true } : {}),
    ...(typeof answer.cleanerArrivedJob === "string" && answer.cleanerArrivedJob.trim() ? { cleanerArrivedJob: answer.cleanerArrivedJob.trim() } : {}),
    ...(bookingQuote !== null && quoteOptions !== null ? { quoteOptions } : {}) }, dropped,
    ...(quotePromised ? { quotePromised: true as const } : {}) };
}

const QUOTE_NOT_SENT = "No quote was sent: ";
/** Plain words for staff when the quote was left out (owner, 2026-12-08): why, and what to do. No codes. */
export function quoteNotSentNote(code: string): string {
  const reason = code === "SMS_QUOTE_MISSING_QUESTION" ? "Instinct couldn't tell what to ask the customer next"
    : /STATE_CONFLICT|BOOKING_IN_USE|BOOKING_CLOSED|BOOKING_LINK_MISSING|INBOUND_ALREADY_ANSWERED/.test(code) ? "the quote couldn't be saved"
    : /IDENTITY_MISMATCH|BINDING_MISMATCH|INBOUND_MISMATCH/.test(code) ? "the quote didn't match this customer's number"
    : /MODEL_PRICE|MODEL_URL/.test(code) ? "Instinct tried to set a price or link itself"
    : "Instinct's quote details couldn't be read";
  return `${QUOTE_NOT_SENT}${reason}. Check the conversation and send the quote by hand.`;
}

/** Staff see on a task what was left out of Instinct's answer (the reply itself still goes out). */
export function withDroppedNote<T extends Pick<CustomerReplyPlan, "task">>(plan: T, dropped: string[], inboundText: string): T {
  if (!dropped.length) return plan;
  const items = dropped.map(part => ({ title: part.startsWith(QUOTE_NOT_SENT) ? part
    : `Instinct's answer had a problem, so ${part} was left out. Check the conversation and do it by hand if needed.`, evidenceQuote: inboundText }));
  const onlyQuote = dropped.every(part => part.startsWith(QUOTE_NOT_SENT));
  const task = plan.task ? { ...plan.task, items: [...plan.task.items, ...items] }
    : { title: onlyQuote ? "No quote was sent — send it by hand" : "Check Instinct's reply (a part was left out)", items };
  return { ...plan, task };
}

/** Holding text (owner-approved wording, 2026-12-02) when nothing usable came back after the retry. */
export const HOLDING_REPLY_TEXT = "Thanks! Got your message, we'll get right back to you.";
/** Owner, 2026-12-08: a quote was asked for but none can be sent, so its promise isn't sent either: the customer gets the
 * holding text (staff get the "No quote was sent" task). A reply that also confirms a booking change is kept. */
export function withoutQuotePromise<T extends Pick<CustomerReplyPlan, "replyText" | "task">>(plan: T): T {
  return plan.task?.bookingAction != null ? plan : { ...plan, replyText: HOLDING_REPLY_TEXT };
}
export function holdingPlan(inboundText: string, code: string, rawAnswer?: string): CustomerReplyPlan {
  const sent = rawAnswer?.trim() ? ` What Instinct sent: "${rawAnswer.trim().replace(/\s+/g, " ").slice(0, 200)}"` : "";
  return { replyText: HOLDING_REPLY_TEXT, task: { title: "Reply to the customer (Instinct couldn't write a reply)",
    items: [{ title: `Reply to the customer's message (Instinct's reply failed: ${code.slice(0, 80)}). They got the holding text.${sent}`, evidenceQuote: inboundText }] } };
}
