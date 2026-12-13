/**
 * Instinct's text answer in an API-enforced shape (owner-approved 2026-12-02). The Claude API only returns an answer that
 * matches SMS_ANSWER_SCHEMA (Anthropic structured outputs), so the answer is always readable JSON with a reply text, and every
 * booking change has every field. The schema describes structure only: what Instinct may do is unchanged (the instructions
 * decide that). Several requests in one message: each task item can carry its own booking change.
 *
 * Kept within the API's limits (at most 24 optional fields and 16 either/or fields per request): every field is required,
 * "" or [] stands for "not given", and the quote's fields come as a list of changes. fromStructuredAnswer turns the answer
 * back into the shape the rest of LeadFlow already uses. When an answer can't be read this way (a refusal or a cut-off answer),
 * the caller falls back to today's lenient reading.
 */
import { promisedQuote, quoteNotSentNote, UnusableReplyError } from "./lenientReply";
import { smsBookingQuoteUpdateSchema } from "./smsBookingQuote";
import { bookingActionTypeSchema } from "../../shared/claudeBookingActions";

const DATE_OR_EMPTY = "^(\\d{4}-\\d{2}-\\d{2})?$";
const TIME_OR_EMPTY = "^(\\d{2}:\\d{2})?$";
const QUOTE_FIELDS = ["customerName", "customerEmail", "address", "requestedLocalDate", "requestedLocalTime", "notes", "pricingMode",
  "serviceId", "bedrooms", "bathrooms", "homeType", "condition", "maidCount", "hourCount", "extras", "recurrence", "extrasConfirmed"] as const;
const NUMBER_FIELDS = new Set(["bedrooms", "bathrooms", "condition", "maidCount", "hourCount"]);

const obj = (properties: Record<string, unknown>, description?: string) => ({ type: "object", ...(description ? { description } : {}),
  properties, required: Object.keys(properties), additionalProperties: false });
const str = (description?: string, pattern?: string) => ({ type: "string", ...(description ? { description } : {}), ...(pattern ? { pattern } : {}) });
const list = (items: unknown, description?: string) => ({ type: "array", ...(description ? { description } : {}), items });
const nullOr = (schema: unknown) => ({ anyOf: [{ type: "null" }, schema] });

const bookingActionSchema = obj({
  type: { type: "string", enum: ["reschedule_visit", "cancel_visit", "skip_visit", "update_instructions", "reassign_team", "book_again"] },
  visitDate: str("YYYY-MM-DD, or \"\" if not known", DATE_OR_EMPTY),
  newDate: str("YYYY-MM-DD, or \"\" if not given", DATE_OR_EMPTY),
  newTime: str("HH:MM (24-hour), or \"\" if not given", TIME_OR_EMPTY),
  evidenceQuote: str(),
  scope: { type: "string", enum: ["visit", "future"] },
  instructions: str("\"\" if none"),
  teamName: str("\"\" if none"),
  shortGapConfirmed: { type: "boolean" },
  extras: list(obj({ name: str(), action: { type: "string", enum: ["add", "remove"] }, quantity: { type: "integer" } }), "[] if none"),
  teamTranslations: obj({ es: str("\"\" if none"), pt: str("\"\" if none") }),
}, "A booking change LeadFlow makes automatically, as described in the instructions.");

/** The JSON schema sent with every Instinct text request (structure only; constant, so prompt caching is unaffected). */
export const SMS_ANSWER_SCHEMA = obj({
  replyText: str("The SMS reply."),
  // Execution safeguard (owner, 2026-12-08): every supported booking-change type, from the one shared list.
  changesInReply: list({ type: "string", enum: [...bookingActionTypeSchema.options] },
    "One entry per booking change (a task item's bookingAction) that replyText tells the customer is being made; [] if none."),
  task: nullOr(obj({
    title: str(),
    items: list(obj({
      title: str(),
      evidenceQuote: str(),
      bookingAction: nullOr(bookingActionSchema),
    }), "One item per requested action. A request LeadFlow can make itself carries its bookingAction on its item (one per change; several changes = several items)."),
  })),
  bookingQuote: nullOr(obj({
    action: { type: "string", enum: ["collect", "quote", "link"] },
    restart: { type: "boolean" },
    intentEvidenceQuote: str(),
    bookingIntent: obj({
      kind: { type: "string", enum: ["none", "asked_to_book", "accepted_offer"] },
      customerTurnIndex: { type: "integer" },
      offerTurnIndex: { type: "integer" },
    }, "Why the customer wants to book (link only, as described in the instructions); kind none and -1 otherwise."),
    changes: list(obj({
      field: { type: "string", enum: [...QUOTE_FIELDS] },
      value: { anyOf: [{ type: "string" }, { type: "integer" }, { type: "boolean" }, { type: "null" }, list({ type: "string" }),
        list(obj({ id: str(), quantity: { type: "integer" } }))] },
      turnIndex: { type: "integer" },
      quote: str(),
    }), "The quote update's fields and their evidence: one entry per supplied or corrected field."),
    // New-customer price additions (owner, 2026-12-13): LeadFlow adds these prices from the price list below the quote.
    priceOptions: obj({
      alsoPrice: list({ type: "string", enum: ["standard", "deep", "moveout"] }, "Other services to price for the same home, as described in the instructions; [] if none."),
      regularVisitService: { type: "string", enum: ["same", "standard", "deep", "moveout"], description: "The service of the regular visits after the first cleaning when it differs from the first cleaning; otherwise same." },
      regularVisitFrequency: { type: "string", enum: ["", "weekly", "biweekly", "monthly"], description: "How often those different regular visits will be, when the customer said; otherwise \"\"." },
      extrasPriceList: { type: "boolean", description: "true to show every extra with its price, as described in the instructions." },
    }, "Prices LeadFlow adds below the quote, as described in the instructions."),
  }, "The NEW-quote update described in the instructions, or null.")),
  quotePresentationLanguage: { type: "string", enum: ["en", "es", "none"] },
  qualityComplaint: nullOr(obj({
    category: { type: "string", enum: ["cleaning_quality", "team_service", "office_service", "pricing_billing", "scheduling", "other"] },
    severity: { type: "string", enum: ["low", "medium", "high"] },
    evidenceQuotes: list({ type: "string" }),
    serviceDate: str("YYYY-MM-DD, or \"\" if not stated", DATE_OR_EMPTY),
    recleanRequested: { type: "boolean" },
    refundRequested: { type: "boolean" },
  })),
  askTeamForEta: { type: "boolean", description: "true only as described in TODAY'S ARRIVAL STATUS; otherwise false." },
  confirmAppointment: { type: "boolean", description: "true only as described in APPOINTMENT CONFIRMATION; otherwise false." },
  cleanerArrivedJob: str("the jobKey only as described in CLEANER TEXT; otherwise \"\""),
  // Lead follow-ups (owner-approved 2026-12-13): internal note for our team, never shown to the customer.
  leadFollowUp: nullOr(obj({
    date: str("YYYY-MM-DD, or \"\" if the customer named no day", DATE_OR_EMPTY),
    time: str("HH:MM (24-hour), or \"\" if the customer named no time", TIME_OR_EMPTY),
    reason: str("a few words, e.g. checking with husband"),
    evidenceQuote: str(),
  }, "Only as described in LEAD FOLLOW-UP; otherwise null.")),
});
/** Added after the first enforced shape (2026-12-05): an answer may come without them. */
const LATER_FIELDS = new Set(["askTeamForEta", "confirmAppointment", "cleanerArrivedJob", "changesInReply", "leadFollowUp"]);

/** Execution safeguard (owner-approved 2026-12-08). Instinct's reply said a booking change is being made, but the answer
 * doesn't ask LeadFlow to make it. The answer is not used: the existing one retry runs, and after it the existing holding
 * text and staff task (which shows what Instinct wrote). Nothing is phrase-matched; only Instinct's own two lists are compared. */
export class ChangeInReplyMissingError extends Error {
  constructor(readonly rawAnswer: string, readonly missing: string[]) { super(`REPLY PROMISED A CHANGE IT DIDN'T ASK FOR: ${missing.join(", ")}`); }
}
/** The changes the reply promises that have no booking change of that type in the answer (counted per type). */
export function changesMissingFromAnswer(promised: unknown, task: Json | null): string[] {
  const types: readonly string[] = bookingActionTypeSchema.options;
  const asked = new Map<string, number>();
  for (const entry of Array.isArray(task?.bookingAction) ? task.bookingAction : []) {
    const type = isObj(entry) && isObj(entry.action) ? String(entry.action.type) : "";
    asked.set(type, (asked.get(type) ?? 0) + 1);
  }
  const missing: string[] = [];
  for (const type of Array.isArray(promised) ? promised : []) {
    if (typeof type !== "string" || !types.includes(type)) continue;
    const left = asked.get(type) ?? 0;
    if (left > 0) asked.set(type, left - 1); else missing.push(type);
  }
  return missing;
}

type Json = Record<string, unknown>;
const isObj = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const orNull = (value: unknown) => text(value) || null;

/** One booking change, back in today's proposal shape ("" = not given). */
function bookingAction(raw: Json): Json {
  const translations = isObj(raw.teamTranslations) ? { es: orNull(raw.teamTranslations.es), pt: orNull(raw.teamTranslations.pt) } : null;
  const extras = Array.isArray(raw.extras) ? raw.extras.filter(isObj).filter(extra => text(extra.name)).map(extra => ({ name: text(extra.name),
    action: extra.action === "remove" ? "remove" : "add", quantity: Number.isInteger(extra.quantity) && Number(extra.quantity) >= 1 ? extra.quantity : 1 })) : [];
  return { type: raw.type, visitDate: orNull(raw.visitDate), newDate: orNull(raw.newDate), newTime: orNull(raw.newTime),
    evidenceQuote: text(raw.evidenceQuote), ...(raw.scope === "future" || raw.scope === "visit" ? { scope: raw.scope } : {}),
    ...(orNull(raw.instructions) ? { instructions: text(raw.instructions) } : {}),
    ...(orNull(raw.teamName) ? { teamName: text(raw.teamName) } : {}),
    ...(raw.shortGapConfirmed === true ? { shortGapConfirmed: true } : {}),
    ...(extras.length ? { extras } : {}),
    ...(translations && (translations.es || translations.pt) ? { teamTranslations: translations } : {}) };
}

function quoteValue(field: string, value: unknown): unknown {
  if (NUMBER_FIELDS.has(field) && typeof value === "string" && /^\d+$/.test(value.trim())) return Number(value.trim());
  if (field === "extrasConfirmed" && typeof value === "string") return value.trim().toLowerCase() === "true";
  return value;
}

/** The staff task and its booking changes (each on its checklist item) in today's internal shape: task.bookingAction is a
 * list of { itemIndex, action }. Shared by texts and AI phone calls (owner, 2026-12-03: one piece of code for both). */
export function taskWithBookingChanges(rawTask: unknown, inboundText: string, dropped: string[]): Json | null {
  let task: Json | null = null;
  if (isObj(rawTask)) {
    const rawItems = Array.isArray(rawTask.items) ? rawTask.items.filter(isObj) : [];
    const items: Array<{ title: string; evidenceQuote: string }> = [];
    const actions: Array<{ itemIndex: number; action: Json }> = [];
    for (const item of rawItems) {
      const title = text(item.title) || (isObj(item.bookingAction) ? "Booking change" : "");
      if (!title) continue;
      if (isObj(item.bookingAction)) actions.push({ itemIndex: items.length, action: bookingAction(item.bookingAction) });
      items.push({ title, evidenceQuote: text(item.evidenceQuote) || inboundText });
    }
    // A change to the same cleaning dated with that cleaning's NEW date in the same message means the cleaning as it is now
    // (the other changes run before the move).
    for (const { action } of actions) {
      const move = actions.find(other => other.action.type === "reschedule_visit" && other.action.newDate && other.action !== action);
      if (move && action.type !== "reschedule_visit" && action.visitDate === move.action.newDate) action.visitDate = move.action.visitDate;
    }
    const title = text(rawTask.title) || items[0]?.title || "";
    if (title && items.length) task = { title, items, ...(actions.length ? { bookingAction: actions } : {}) };
    else if (title) task = { title, items: [{ title, evidenceQuote: inboundText }] };
    else dropped.push("the staff task (it had no title)");
  }
  return task;
}

/**
 * The structured answer in today's internal shape, or null when the text isn't a structured answer (then the caller reads
 * it leniently, as before). Several booking changes: task.bookingAction is a list of { itemIndex, action }.
 */
export function fromStructuredAnswer(raw: string, inboundText: string): { value: Json; dropped: string[]; quotePromised?: true } | null {
  let answer: unknown;
  try { answer = JSON.parse(raw.trim()); } catch { return null; }
  // Only an answer in exactly the enforced shape is read here; anything else (today's shape) goes to the lenient reader.
  // (askTeamForEta, confirmAppointment and cleanerArrivedJob, added 2026-12-05, may be missing from an answer in the earlier shape.)
  const keys = Object.keys(SMS_ANSWER_SCHEMA.properties).filter(key => !LATER_FIELDS.has(key) || (isObj(answer) && key in answer));
  if (!isObj(answer) || Object.keys(answer).length !== keys.length || !keys.every(key => key in answer)) return null;
  if (isObj(answer.bookingQuote) && !Array.isArray(answer.bookingQuote.changes)) return null;
  if (isObj(answer.task) && ("bookingAction" in answer.task || !Array.isArray(answer.task.items))) return null;
  const replyText = text(answer.replyText);
  if (!replyText) throw new UnusableReplyError(raw.slice(0, 300));
  const dropped: string[] = [];

  const task = taskWithBookingChanges(answer.task, inboundText, dropped);
  const missing = changesMissingFromAnswer(answer.changesInReply, task);
  if (missing.length) throw new ChangeInReplyMissingError(raw.slice(0, 300), missing);

  let bookingQuote: unknown = null, quotePromised = false, quoteOptions: Json | null = null;
  if (isObj(answer.bookingQuote)) {
    if (isObj(answer.bookingQuote.priceOptions)) quoteOptions = answer.bookingQuote.priceOptions;
    const fields: Json = {}, evidence: Json = {};
    for (const change of Array.isArray(answer.bookingQuote.changes) ? answer.bookingQuote.changes.filter(isObj) : []) {
      const field = String(change.field);
      if (!(QUOTE_FIELDS as readonly string[]).includes(field)) continue;
      fields[field] = quoteValue(field, change.value);
      evidence[field] = { turnIndex: change.turnIndex, quote: change.quote };
    }
    // Booking intent (owner, 2026-12-08): "none" or a missing one means no booking intent was given (LeadFlow then never books).
    const intent = isObj(answer.bookingQuote.bookingIntent) ? answer.bookingQuote.bookingIntent : null;
    const bookingIntent = intent && (intent.kind === "asked_to_book" || intent.kind === "accepted_offer") && Number.isInteger(intent.customerTurnIndex) && Number(intent.customerTurnIndex) >= 0
      ? { kind: intent.kind, customerTurnIndex: intent.customerTurnIndex,
        ...(intent.kind === "accepted_offer" && Number.isInteger(intent.offerTurnIndex) && Number(intent.offerTurnIndex) >= 0 ? { offerTurnIndex: intent.offerTurnIndex } : {}) }
      : null;
    const update = { action: answer.bookingQuote.action, ...(answer.bookingQuote.restart === true ? { restart: true } : {}),
      intentEvidenceQuote: answer.bookingQuote.intentEvidenceQuote, ...(bookingIntent ? { bookingIntent } : {}), fields, evidence };
    const parsed = smsBookingQuoteUpdateSchema.safeParse(update);
    if (parsed.success) bookingQuote = parsed.data;
    else { dropped.push(quoteNotSentNote("unreadable")); if (promisedQuote(update)) quotePromised = true; }
  }

  const language = answer.quotePresentationLanguage === "en" || answer.quotePresentationLanguage === "es" ? answer.quotePresentationLanguage : null;
  const complaint = isObj(answer.qualityComplaint) ? { ...answer.qualityComplaint, serviceDate: orNull(answer.qualityComplaint.serviceDate) } : null;
  return { value: { replyText, task, bookingQuote, quoteTextTemplate: null, quotePresentationLanguage: language,
    ...(complaint ? { qualityComplaint: complaint } : {}), ...(answer.askTeamForEta === true ? { askTeamForEta: true } : {}),
    ...(answer.confirmAppointment === true ? { confirmAppointment: true } : {}), ...(text(answer.cleanerArrivedJob) ? { cleanerArrivedJob: text(answer.cleanerArrivedJob) } : {}),
    ...(isObj(answer.leadFollowUp) ? { leadFollowUp: answer.leadFollowUp } : {}), ...(quoteOptions ? { quoteOptions } : {}) }, dropped,
    ...(quotePromised ? { quotePromised: true as const } : {}) };
}
