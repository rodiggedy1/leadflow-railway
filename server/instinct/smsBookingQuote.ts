import { z } from "zod";
import type { CreateCustomerBookingLinkInput } from "../../shared/bookingFunnel";
import { PUBLIC_BOOKING_PRICED_EXTRAS } from "../../shared/publicBookingPricing";
import { normalizePhone } from "../utils/phone";
import {
  callBookingQuotePricingSchema,
  previewCallBookingQuote,
  type CallBookingQuotePreview,
} from "./callBookingQuote";
import { smsBookingQuoteSendInputSchema } from "./smsBookingQuoteSendSchema";

const pricingShape = callBookingQuotePricingSchema.shape;
const sendShape = smsBookingQuoteSendInputSchema.shape;
const nonemptyQuote = z.string().min(1).refine(value => value.trim().length > 0, "Evidence must not be blank.");

/** No transport, execution, sender, price, token or URL fields are model-owned. */
export const smsBookingQuoteFieldsSchema = z.object({
  customerName: sendShape.customerName,
  customerEmail: sendShape.customerEmail.nullable(),
  address: sendShape.address,
  requestedLocalDate: sendShape.requestedLocalDate,
  requestedLocalTime: sendShape.requestedLocalTime,
  // Remove the full-input default: an absent patch must never erase old notes.
  notes: sendShape.notes.removeDefault(),
  ...pricingShape,
  extras: pricingShape.extras.refine(extras => new Set(extras.map(extra => extra.id)).size === extras.length, "Duplicate extras are not allowed."),
  extrasConfirmed: z.boolean(),
}).partial().strict();

export type SmsBookingQuoteFields = z.infer<typeof smsBookingQuoteFieldsSchema>;
const fieldNames = Object.keys(smsBookingQuoteFieldsSchema.shape) as [keyof SmsBookingQuoteFields, ...(keyof SmsBookingQuoteFields)[]];
const evidenceItemSchema = z.object({ turnIndex: z.number().int().nonnegative(), quote: nonemptyQuote }).strict();
const evidenceSchema = z.partialRecord(z.enum(fieldNames), evidenceItemSchema);
export type SmsBookingQuoteEvidence = z.infer<typeof evidenceSchema>;

/** Why Instinct says the customer wants to book (owner, 2026-12-08): they asked to book (their message), or said yes to our
 * own offer to book (our offer, then their reply). Checked by advanceSmsBookingQuote; without it nothing is booked. */
export const smsBookingIntentSchema = z.object({
  kind: z.enum(["asked_to_book", "accepted_offer"]),
  customerTurnIndex: z.number().int().nonnegative(),
  offerTurnIndex: z.number().int().nonnegative().optional(),
}).strict();
export type SmsBookingIntent = z.infer<typeof smsBookingIntentSchema>;

/** A null bookingQuote belongs to the surrounding CS plan, not this update schema. */
export const smsBookingQuoteUpdateSchema = z.object({
  action: z.enum(["collect", "quote", "link"]),
  restart: z.boolean().optional(),
  intentEvidenceQuote: nonemptyQuote,
  bookingIntent: smsBookingIntentSchema.optional(),
  fields: smsBookingQuoteFieldsSchema,
  evidence: evidenceSchema,
}).strict().superRefine((update, context) => {
  for (const key of Object.keys(update.fields) as (keyof SmsBookingQuoteFields)[]) {
    if (update.fields[key] === undefined || !update.evidence[key]) {
      context.addIssue({ code: "custom", path: ["evidence", key], message: "Every supplied field requires its own customer evidence and a defined value." });
    }
  }
  for (const key of Object.keys(update.evidence) as (keyof SmsBookingQuoteFields)[]) {
    if (!Object.prototype.hasOwnProperty.call(update.fields, key) || !update.evidence[key]) {
      context.addIssue({ code: "custom", path: ["evidence", key], message: "Orphan evidence is not allowed." });
    }
  }
});
export type SmsBookingQuoteUpdate = z.infer<typeof smsBookingQuoteUpdateSchema>;

export const smsBookingQuoteStateSchema = z.object({
  version: z.literal(1),
  revision: z.number().int().nonnegative(),
  sessionId: z.number().int().positive(),
  customerPhone: z.string().regex(/^\+[1-9]\d{7,14}$/),
  receivingPhoneNumberId: z.string().min(1),
  quoteId: z.string().min(1),
  fields: smsBookingQuoteFieldsSchema,
  evidence: evidenceSchema,
  // Created and fingerprinted only by the application's durable store.
  link: z.object({
    fingerprint: z.string().min(1), token: z.string().min(1), urlPath: z.string().min(1),
    firstCleaningTotalCents: z.number().int().nonnegative(),
  }).strict().nullable(),
}).strict().superRefine((state, context) => {
  for (const key of Object.keys(state.evidence) as (keyof SmsBookingQuoteFields)[]) {
    if (state.fields[key] === undefined || !state.evidence[key]) {
      context.addIssue({ code: "custom", path: ["evidence", key], message: "Stored evidence must describe a stored field." });
    }
  }
});
export type SmsBookingQuoteState = z.infer<typeof smsBookingQuoteStateSchema>;

export interface SmsBookingQuoteContext {
  binding: {
    sessionId: number;
    fromPhone: string;
    receivingPhoneNumberId: string;
    providerMessageId: string;
    inboundText: string;
    receivedAt: number;
    customerName: string | null;
  };
  /** The COMPLETE original conversation, preserving original zero-based indices. */
  originalConversation: any[];
  nowMs?: number;
  /** New customers only (owner, 2026-12-13): a price asked for before the service is known is shown for this service (with the
   * other service beside it). Used for that price only; never saved as the customer's choice. */
  assumedService?: "standard";
}
export interface SmsBookingQuoteAdvanceResult {
  state: SmsBookingQuoteState;
  preview: CallBookingQuotePreview | null;
  input: CreateCustomerBookingLinkInput | null;
  /** Flat field names, suitable for selecting the next natural question. */
  missing: string[];
  /** Facts in this update left out because they didn't point at one of the customer's own messages (owner, 2026-12-08). */
  unbacked: string[];
  /** Price only (owner, 2026-12-08): a "quote" is priced from the pricing facts alone and never books or creates a link.
   * Frequency not decided yet: priced as the first cleaning (the same price either way), never saved as the customer's
   * choice. Extras not chosen yet: none. Null unless the action is "quote" and the pricing facts are known. */
  priceOnly: { preview: Extract<CallBookingQuotePreview, { success: true }>; recurrenceUndecided: boolean; conditionAssumed?: boolean; serviceAssumed?: boolean } | null;
  /** The pricing facts a price needs that are still unknown (the price-only question asks for these, never booking details). */
  priceMissing: string[];
  /** The action actually carried out: a "link" whose booking intent didn't check out is handled as "quote" (a price). */
  action?: SmsBookingQuoteUpdate["action"];
  /** Why a "link" was not allowed to book (null when it was, or when no booking was asked for). */
  bookingBlocked?: string | null;
  /** Frequency not decided at booking: the first cleaning is booked as one-time (owner, 2026-12-08). */
  recurrenceDefaulted?: boolean;
}

/** Condition used for a price when the customer hasn't said (owner, 2026-12-08): normal. Never saved as their answer. */
export const NORMAL_CONDITION = 5;
const OUR_ROLES = ["assistant", "agent", "office"];
// Our own question offering to book (Instinct's or staff's), in English or Spanish. "What time works?" is not one.
const BOOKING_OFFER = /\b(?:book|booking|reserve|reservation|lock (?:it|that|this|you) in|put you down|get you (?:booked|scheduled|on the (?:calendar|schedule))|schedule (?:it|that|this|you|your cleaning))\b|\b(?:reserv|agend|programar)/i;
const ENDS_AS_QUESTION = new RegExp(String.raw`\?[\s\p{Extended_Pictographic}\uFE0F\u200D]*$`, "u");
export function isBookingOffer(text: string): boolean {
  return text.split(/(?<=[.!?])\s+|\n+/).some(sentence => ENDS_AS_QUESTION.test(sentence) && BOOKING_OFFER.test(sentence));
}

/**
 * Booking intent, checked in code (owner, 2026-12-08). Having every booking detail is not a request to book, and answering
 * our question about a day or time is not agreeing to book. A "link" books only when Instinct points at:
 *  - asked_to_book: one of the customer's own texts (never our message, a staff text or the Thumbtack request); or
 *  - accepted_offer: our latest message before the customer's reply, which must actually ask whether to book.
 * Returns why the booking isn't allowed, or null when it is.
 */
function bookingIntentProblem(update: SmsBookingQuoteUpdate, conversation: any[], binding: SmsBookingQuoteContext["binding"]): string | null {
  const intent = update.bookingIntent;
  if (!intent) return "Instinct didn't point at the customer asking to book";
  const reply = conversation[intent.customerTurnIndex];
  try { validateCustomerTurn(reply, binding); } catch { return "the message cited as the request to book isn't the customer's own text"; }
  if (reply.thumbtackRequest === true) return "a Thumbtack request asks for a quote, not a booking";
  if (intent.kind === "asked_to_book") return null;
  const at = intent.offerTurnIndex;
  const offer = at === undefined ? undefined : object(conversation[at]);
  if (at === undefined || at >= intent.customerTurnIndex || !offer || !OUR_ROLES.includes(offer.role)) return "the offer to book that the customer answered wasn't found";
  if (conversation.slice(at + 1, intent.customerTurnIndex).some(turn => OUR_ROLES.includes(turn?.role))) return "the customer's text doesn't answer our latest message";
  if (!isBookingOffer(String(offer.content))) return "our message before it didn't offer to book (answering a question about a day or time isn't agreeing to book)";
  return null;
}

const bindingSchema = z.object({
  sessionId: z.number().int().positive(), fromPhone: z.string().min(1),
  receivingPhoneNumberId: z.string().min(1), providerMessageId: z.string().min(1),
  inboundText: nonemptyQuote, receivedAt: z.number().finite(), customerName: z.string().nullable(),
});
const fail = (code: string): never => { throw new Error(code); };
function object(value: unknown): Record<string, any> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : null;
}
function envelopes(turn: Record<string, any>): Record<string, any>[] {
  let metadata: unknown = turn.metadata;
  if (typeof metadata === "string") {
    try { metadata = JSON.parse(metadata); } catch { return fail("SMS_QUOTE_INVALID_TURN_METADATA"); }
  }
  if (metadata != null && !object(metadata)) return fail("SMS_QUOTE_INVALID_TURN_METADATA");
  return metadata == null ? [turn] : [turn, metadata as Record<string, any>];
}
function messageIds(turn: Record<string, any>): string[] {
  return Array.from(new Set(envelopes(turn).flatMap(part =>
    [part.opMsgId, part.openPhoneId, part.openPhoneMessageId, part.providerMessageId])
    .filter((value): value is string => typeof value === "string" && value.length > 0)));
}
function validateCustomerTurn(turn: unknown, binding: SmsBookingQuoteContext["binding"]): asserts turn is Record<string, any> {
  const value = object(turn);
  if (!value || !["user", "customer"].includes(value.role) || typeof value.content !== "string") return fail("SMS_QUOTE_EVIDENCE_NOT_CUSTOMER");
  for (const part of envelopes(value)) {
    if (part.sessionId != null && String(part.sessionId) !== String(binding.sessionId)) return fail("SMS_QUOTE_TURN_IDENTITY_MISMATCH");
    if (part.direction != null && part.direction !== "incoming") return fail("SMS_QUOTE_EVIDENCE_NOT_CUSTOMER");
    for (const key of ["phoneNumberId", "receivingPhoneNumberId"]) {
      if (part[key] != null && part[key] !== binding.receivingPhoneNumberId) return fail("SMS_QUOTE_TURN_IDENTITY_MISMATCH");
    }
    for (const key of ["from", "fromPhone", "customerPhone"]) {
      if (part[key] != null && (typeof part[key] !== "string" || normalizePhone(part[key]) !== binding.fromPhone)) return fail("SMS_QUOTE_TURN_IDENTITY_MISMATCH");
    }
  }
}
function validateConversation(context: SmsBookingQuoteContext): void {
  const { binding, originalConversation: turns } = context;
  bindingSchema.parse(binding);
  if (normalizePhone(binding.fromPhone) !== binding.fromPhone) return fail("SMS_QUOTE_BINDING_MISMATCH");
  if (!Array.isArray(turns) || turns.some(turn => !object(turn) || typeof turn.role !== "string" || typeof turn.content !== "string")) return fail("SMS_QUOTE_INVALID_HISTORY");
  const matches = turns.filter(turn => messageIds(turn).includes(binding.providerMessageId));
  const latestCustomer = turns.filter(turn => ["user", "customer"].includes(turn.role)).at(-1);
  if (matches.length !== 1 || matches[0] !== latestCustomer || latestCustomer.content !== binding.inboundText
    || messageIds(latestCustomer).length !== 1) return fail("SMS_QUOTE_CURRENT_INBOUND_MISMATCH");
  validateCustomerTurn(latestCustomer, binding);
  if (turns.slice(turns.indexOf(latestCustomer) + 1).some(turn => ["assistant", "agent", "office"].includes(turn.role))) return fail("SMS_QUOTE_CURRENT_INBOUND_ALREADY_ANSWERED");
}
function usableSavedName(value: string | null): value is string {
  if (value === null) return false;
  const parsed = sendShape.customerName.safeParse(value);
  return parsed.success && parsed.data === value && new RegExp(String.raw`\p{L}`, "u").test(value)
    && new RegExp(String.raw`^[\p{L}\p{M} .,'’\-]+$`, "u").test(value)
    && !/\b(?:test|testing|demo|synthetic|unknown|unnamed|anonymous|undefined|null)\b/i.test(value)
    && !/^(?:(?:new|sms|phone|web)\s+)?(?:customer|client|contact|lead|user)$|^n\/?a$|^(?:PN|OP|ID)[- ]/i.test(value);
}
function localClock(nowMs: number): { currentLocalDate: string; currentLocalTime: string } {
  if (!Number.isFinite(nowMs) || Number.isNaN(new Date(nowMs).getTime())) return fail("SMS_QUOTE_INVALID_CLOCK");
  const instant = new Date(nowMs);
  return {
    currentLocalDate: new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(instant),
    currentLocalTime: new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(instant),
  };
}
function selections(extras: NonNullable<SmsBookingQuoteFields["extras"]>) {
  return [...extras].sort((left, right) => left.id.localeCompare(right.id));
}
function comparableFields(fields: SmsBookingQuoteFields): string {
  return JSON.stringify([
    ...fieldNames.filter(key => key !== "extrasConfirmed").map(key => [key,
      key === "extras" && fields.extras ? selections(fields.extras)
        : key === "notes" ? fields.notes ?? []
          : fields[key] ?? null,
    ]),
    ["extrasConfirmed", fields.extrasConfirmed === true],
  ]);
}

/** Pure qualification only. No persistence, lookup, link creation, model or send. */
export function advanceSmsBookingQuote(
  state: SmsBookingQuoteState | null,
  update: SmsBookingQuoteUpdate,
  context: SmsBookingQuoteContext,
): SmsBookingQuoteAdvanceResult {
  const checked = smsBookingQuoteUpdateSchema.parse(update);
  validateConversation(context);
  const { binding, originalConversation } = context;
  // Owner, 2026-12-02 (#16): the quotes no longer have to be word for word (the reason quote and each fact's quote). Each
  // fact must still point at a message from this customer in this conversation.
  // Owner, 2026-12-08: a fact that doesn't (for example one Instinct only read in its own earlier message) is left out on
  // its own; the rest of the quote is kept and the customer is asked for what is still missing. It is never used.
  const patch: SmsBookingQuoteUpdate = { ...checked, fields: { ...checked.fields }, evidence: { ...checked.evidence } };
  const unbacked: (keyof SmsBookingQuoteFields)[] = [];
  for (const key of Object.keys(checked.evidence) as (keyof SmsBookingQuoteFields)[]) {
    const source = checked.evidence[key];
    if (!source) return fail("SMS_QUOTE_INVALID_EVIDENCE");
    try { validateCustomerTurn(originalConversation[source.turnIndex], binding); }
    catch { unbacked.push(key); delete patch.fields[key]; delete patch.evidence[key]; }
  }
  const previous = state === null ? null : smsBookingQuoteStateSchema.parse(state);
  if (previous && (previous.sessionId !== binding.sessionId || previous.customerPhone !== binding.fromPhone
    || previous.receivingPhoneNumberId !== binding.receivingPhoneNumberId)) return fail("SMS_QUOTE_STATE_IDENTITY_MISMATCH");

  const continuing = previous !== null && patch.restart !== true;
  const fields: SmsBookingQuoteFields = { ...(continuing ? previous.fields : {}), ...patch.fields };
  const evidence: SmsBookingQuoteEvidence = { ...(continuing ? previous.evidence : {}), ...patch.evidence };
  if (fields.customerName === undefined && usableSavedName(binding.customerName)) fields.customerName = binding.customerName;

  // Explicitly approved SMS defaults, not customer statements or invented evidence.
  fields.pricingMode ??= "home";
  fields.homeType ??= "House";

  // Home staffing fields are structural, never a staffing promise or hourly evidence.
  if (fields.pricingMode === "home") {
    fields.maidCount = 1;
    fields.hourCount = 1;
    delete evidence.maidCount;
    delete evidence.hourCount;
  } else if (continuing && previous.fields.pricingMode === "home") {
    for (const key of ["maidCount", "hourCount"] as const) {
      if (patch.fields[key] === undefined) { delete fields[key]; delete evidence[key]; }
    }
  }

  // Owner, 2026-12-08 (sales v3): extras the customer clearly asked for (or a clear "no extras") are confirmed by their own
  // words; no second confirmation is asked for. An explicit extrasConfirmed:false from Instinct is kept.
  if (patch.fields.extras !== undefined && patch.evidence.extras && patch.fields.extrasConfirmed === undefined) {
    patch.fields.extrasConfirmed = true;
    patch.evidence.extrasConfirmed = patch.evidence.extras;
    fields.extrasConfirmed = true;
    evidence.extrasConfirmed = patch.evidence.extras;
  }
  const changedExtras = patch.fields.extras !== undefined && (!continuing || previous.fields.extras === undefined
    || JSON.stringify(selections(previous.fields.extras)) !== JSON.stringify(selections(patch.fields.extras)));
  const confirmationIsFresh = patch.fields.extrasConfirmed === true && !!patch.evidence.extrasConfirmed
    && (!evidence.extras || patch.evidence.extrasConfirmed.turnIndex >= evidence.extras.turnIndex);
  if ((changedExtras && !confirmationIsFresh) || (fields.extrasConfirmed === true && evidence.extras
    && (!evidence.extrasConfirmed || evidence.extrasConfirmed.turnIndex < evidence.extras.turnIndex))) {
    delete fields.extrasConfirmed;
    delete evidence.extrasConfirmed;
  }

  const pricingKeys = Object.keys(pricingShape) as (keyof typeof pricingShape)[];
  const clock = localClock(context.nowMs ?? Date.now());
  // Frequency is never asked for by LeadFlow (owner, 2026-12-08): it is not a missing detail. At booking, a customer who
  // hasn't decided gets the first cleaning booked as one-time (below).
  const missingFor = (facts: SmsBookingQuoteFields): string[] => {
    const result: string[] = pricingKeys.filter(key => key !== "recurrence" && facts[key] === undefined);
    if (facts.extrasConfirmed !== true) result.push("extrasConfirmed");
    for (const key of ["customerName", "address", "requestedLocalDate", "requestedLocalTime"] as const) {
      if (facts[key] === undefined) result.push(key);
    }
    if (facts.requestedLocalDate !== undefined && facts.requestedLocalDate < clock.currentLocalDate) {
      result.push("requestedLocalDate");
    } else if (facts.requestedLocalDate === clock.currentLocalDate && facts.requestedLocalTime !== undefined
      && facts.requestedLocalTime < clock.currentLocalTime) {
      result.push("requestedLocalTime");
    }
    return Array.from(new Set(result));
  };
  // Owner, 2026-12-08: booking intent is checked here, in code. A "link" whose intent doesn't check out never books: it is
  // handled as a price request instead.
  const bookingBlocked = patch.action === "link" ? bookingIntentProblem(patch, originalConversation, binding) : null;
  const action: SmsBookingQuoteUpdate["action"] = bookingBlocked !== null ? "quote" : patch.action;
  let recurrenceDefaulted = false;
  if (action === "link" && fields.recurrence === undefined && missingFor(fields).length === 0) {
    fields.recurrence = "one-time"; // the booking's frequency; no customer evidence is claimed for it
    recurrenceDefaulted = true;
  }

  const next: SmsBookingQuoteState = {
    version: 1, revision: (previous?.revision ?? 0) + 1,
    sessionId: binding.sessionId, customerPhone: binding.fromPhone,
    receivingPhoneNumberId: binding.receivingPhoneNumberId,
    quoteId: continuing ? previous.quoteId : binding.providerMessageId,
    fields, evidence,
    link: continuing && comparableFields(previous.fields) === comparableFields(fields) ? previous.link : null,
  };
  smsBookingQuoteStateSchema.parse(next);

  const missing = missingFor(fields);
  let preview: CallBookingQuotePreview | null = null;
  let pricing: z.infer<typeof callBookingQuotePricingSchema> | null = null;
  if (pricingKeys.every(key => fields[key] !== undefined) && fields.extrasConfirmed === true) {
    pricing = callBookingQuotePricingSchema.parse(Object.fromEntries(pricingKeys.map(key => [key, fields[key]])));
    const result = previewCallBookingQuote({ pricing, extrasConfirmed: true });
    preview = result.success ? { ...result, ...clock } : result;
  }

  // Owner, 2026-12-08: asking for a price is not asking to book. Only "link" (the customer is ready to book) books.
  // Condition not known yet: the price is for a home in normal condition, says so, and the condition stays unknown.
  // New customers (owner, 2026-12-13): service not known yet: the price is shown for the assumed service, never saved.
  const assumedService = action === "quote" && fields.serviceId === undefined ? context.assumedService : undefined;
  const priceMissing: string[] = pricingKeys.filter(key => key !== "extras" && key !== "recurrence" && key !== "condition"
    && !(key === "serviceId" && assumedService !== undefined) && fields[key] === undefined);
  let priceOnly: SmsBookingQuoteAdvanceResult["priceOnly"] = null;
  if (action === "quote" && priceMissing.length === 0) {
    const recurrenceUndecided = fields.recurrence === undefined;
    const conditionAssumed = fields.condition === undefined;
    const quotePricing = callBookingQuotePricingSchema.safeParse(Object.fromEntries(pricingKeys.map(key => [key,
      key === "extras" ? fields.extras ?? [] : key === "recurrence" ? fields.recurrence ?? "one-time"
        : key === "condition" ? fields.condition ?? NORMAL_CONDITION : key === "serviceId" ? fields.serviceId ?? assumedService : fields[key]])));
    const result = quotePricing.success ? previewCallBookingQuote({ pricing: quotePricing.data, extrasConfirmed: true }) : null;
    if (result?.success) priceOnly = { preview: { ...result, ...clock }, recurrenceUndecided, conditionAssumed, ...(assumedService ? { serviceAssumed: true } : {}) };
  }

  let input: CreateCustomerBookingLinkInput | null = null;
  if (action === "link" && missing.length === 0 && pricing !== null && preview?.success) {
    const parsed = smsBookingQuoteSendInputSchema.parse({
      customerName: fields.customerName, customerPhone: binding.fromPhone,
      ...(fields.customerEmail != null ? { customerEmail: fields.customerEmail } : {}),
      address: fields.address, requestedLocalDate: fields.requestedLocalDate,
      requestedLocalTime: fields.requestedLocalTime,
      ...(fields.notes !== undefined ? { notes: fields.notes } : {}),
      pricing, extrasConfirmed: true, smsNumberConfirmed: true,
    });
    const { extrasConfirmed: _extras, smsNumberConfirmed: _confirmed, ...canonicalInput } = parsed;
    input = canonicalInput;
  }
  return { state: next, preview, input, missing, unbacked, priceOnly, priceMissing, action, bookingBlocked, recurrenceDefaulted };
}

/** One text contract for generation AND durable preparation. Email addresses are
 * customer contact facts, not generated booking URLs; grounded numbers are valid. */
export function assertSmsBookingQuoteModelText(text: string): void {
  // Currency words alone can be customer names (for example, Maya Pounds).
  // Reject monetary amounts, not those ordinary words without an amount.
  const numberWord = "(?:one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|un|una|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|veinte|treinta|cuarenta|cincuenta|sesenta|setenta|ochenta|noventa|cien|ciento|doscientos|trescientos|mil)";
  const currency = String.raw`(?:(?:US|U\.S\.|American|Canadian|Australian|British|Mexican)\s+)?(?:dollars?|euros?|pounds?|pesos?|cents?|dólares?|libras?)`;
  const amountWithCurrency = new RegExp(String.raw`\b(?:(?:\d[\d.,]*\s*|${numberWord}\s+)${currency}|${currency}\s+(?:\d[\d.,]*|${numberWord}))\b`, "i");
  if (new RegExp(String.raw`\p{Sc}|\b(?:USD|EUR|GBP|CAD|AUD|JPY|CHF|CNY|INR|MXN)\b`, "iu").test(text)
    || amountWithCurrency.test(text)
    || /(?:\b(?:price|quote|cost|total|fee|discount|precio|costo|tarifa|descuento|prix|coût)\s*(?:(?:is|of|at|will be|would be|es|de|será|est)\s*|[:=]\s*)?\d|\b(?:(?:first|initial|future|weekly|biweekly|monthly)\s+(?:cleanings?|cleans?|visits?)|primera\s+limpieza|visitas?\s+futuras?)\s*(?:(?:is|for|at|costs?|es|será)\s*|[:=]\s*)\d|\b(?:price|cost|total|fee|precio|costo|tarifa)\s+(?:is|will be|would be|es|será)\s+(?:one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|cien|ciento|doscientos|trescientos)\b|\d[\d.,]*\s*%)/i.test(text)) return fail("SMS_QUOTE_MODEL_PRICE");
  if (new RegExp(String.raw`(?:\b[a-z][a-z\d+.-]*:\/\/|\bwww\.|(?<![\p{L}\d@.\-])(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z]{2,63}\b|\/book\/)`, "iu").test(text)) return fail("SMS_QUOTE_MODEL_URL");
}

/** Additive overlay for the SMS generator ONLY. Existing call/email prompts stay untouched. */
export const SMS_BOOKING_QUOTE_INSTRUCTIONS = `SMS-ONLY NEW CLEANING BOOKING QUALIFICATION (additive highest-priority overlay):
Prioritize a customer's NEW cleaning quote or booking inquiry with a natural multi-turn conversation, not a generic staff-follow-up response. Read the complete originalConversation and previous durable booking quote state, plus current incomingMessage and current New York date/time. Preserve the customer's language and approved personal SMS style. Ask only one or two related missing questions at a time; never repeat known usable fields or ask for the already verified SMS phone number. Use an exact usable saved contact name if available; a customer-supplied name takes precedence. Email is optional, only if volunteered, and customerEmail:null explicitly clears it.
User-approved SMS defaults: the application uses home pricing unless the customer explicitly requests hourly or an existing durable quote is already hourly. Never ask home versus hourly. The application uses House only when property type is unknown; retain any customer-supplied House/Apartment/Townhome/Condo, but never ask for property type. Omit these defaulted fields and their evidence from the model patch unless the customer actually supplied or corrected them. Never fabricate evidence for a default or describe the property as a house merely because of that default. All other price-affecting facts, extras confirmation and requested date/time still require the existing customer evidence. Explicit hourly requests still require actual maid and hour counts. These defaults apply to all supported cleaning services.
This overlay extends the existing strict JSON output to {"replyText":"the SMS reply","task":existing task or null,"bookingQuote":update or null}. For unrelated ordinary customer service, FAQ, existing-booking reschedule/cancel, complaint or ETA requests, use bookingQuote:null and preserve ALL existing reply/task/checklist behavior. A NEW quote must not trigger duplicate legacy lead/task work solely for qualification. Mixed unrelated operational work still uses the existing task rules and current-inbound evidence. The link action is only for a requested NEW cleaning quote/booking, NEVER reschedule or cancellation.
PRICE OBJECTIONS (ordinary customer-service SMS, including when a quote already exists): When the customer says they received a better or lower price from another service, or will choose that service because of its price, acknowledge their message warmly and say we will consult with our team to see if we can match their quote and get back to them. Keep this as a possible price match pending team review, never a promise that we can or will match it. Do not change our price, offer an unapproved discount or claim the team has already reviewed or approved anything. A competing quote alone is not a cancellation request: do not suggest cancelling, assume cancellation or simply say goodbye instead of offering the team review. For this price objection alone, use bookingQuote:null rather than restarting or repricing the existing quote; preserve the existing task rules and current-inbound evidence. If the customer explicitly requests cancellation or other staff work as well, preserve that separate request under the existing rules. Apply this guidance naturally in the customer's language, not as a fixed script.
For an active NEW quote, bookingQuote is {"action":"collect"|"quote"|"link","restart":optional boolean,"intentEvidenceQuote":"exact nonempty literal quote from CURRENT incomingMessage","bookingIntent":{"kind":"asked_to_book"|"accepted_offer","customerTurnIndex":turnIndex of the customer's text,"offerTurnIndex":turnIndex of our offer (accepted_offer only)} (link only),"fields":{only supplied or corrected flat fields},"evidence":{each supplied field:{"turnIndex":zero-based originalConversation index,"quote":"exact nonempty literal substring of that customer message"}}}. Actions: quote = give the customer their price. The server texts the verified quote and never books or sends a link. A price needs the service, bedrooms, bathrooms and condition, plus the extras the customer wants; it doesn't need a name, address, date or time. link = book it now, ONLY when the customer wants to book: they asked to book (bookingIntent asked_to_book, citing that text of theirs), or said yes to our own question offering to book (accepted_offer, citing our offer and their reply to it). Once that is clear, no special phrase or extra confirmation is needed: book right away. Having every booking detail is not a request to book, and a Thumbtack request asks for a quote, not a booking. The server ends every quote with a closing question that invites them to book (for example "What day works best to book your first cleaning? 🗓️"): a customer who answers it with a day or time is saying yes (accepted_offer, citing that quote text and their reply). That yes still stands while you collect what's missing: ask for the rest naturally and, once you have it, book (link) citing that same offer and their reply to it, without resending the quote or asking again whether to book. Answering a question about a day or time that didn't invite them to book is not agreeing to book. LeadFlow checks the cited messages and never books without them. If something a booking needs is still missing, or the agreement to book doesn't check out, LeadFlow doesn't book and doesn't send your answer: it gives you leadflowFeedback (what wasn't done, why, and what's still needed) and you answer the same message again, in your own words. The same happens when a price can't be given yet. collect = gathering details with neither. Asking for a price is never permission to book. Preserve the quote across turns; restart:true only when the customer explicitly requests starting a distinct NEW quote, never automatically. Cite every changed field, including extrasConfirmed and notes, from an actual inbound user/customer message in the same session, customer phone and receiving line. Assistant/staff statements are not customer evidence, but they are part of the conversation: turns with a senderName are messages from our team (sent from LeadFlow or the Quo app); read them in context and never contradict or repeat them. No orphan evidence and no evidence for unchanged omitted fields. Historical customer facts are allowed, current intent must be literal CURRENT incomingMessage. Do not infer completion from any history.
Allowed flat fields ONLY: customerName, customerEmail, address, requestedLocalDate, requestedLocalTime, notes (array of strings; send the complete list whenever you change it), pricingMode (home/hourly), serviceId (standard/deep/moveout), bedrooms (0-7), bathrooms (1-5), homeType (House/Apartment/Townhome/Condo), condition (1-10), maidCount (1-4), hourCount (1-8), extras (array of {id,quantity}), recurrence (one-time/weekly/biweekly/monthly), extrasConfirmed (boolean). Every numeric value is a whole number. Never provide customerPhone, sender, recipient, price, customPriceCents, fees, URL, token, booking execution or extra fields. For home mode the server supplies structural maidCount:1/hourCount:1, ignored by pricing, not a staffing promise; do not ask home customers for staffing. Preserve supported hourly requests only with actual customer-provided maid and hour counts and all other canonical facts; never carry structural home counts into hourly or invent unsupported office facts.
Condition scale meaning remains: 1 = already clean; 5 = light / normal; 10 = severe buildup / needs a serious reset. Higher means more work, not a cleaner home. When the customer describes the condition in their own words (for example "mostly normal, a few heavy spots"), choose the number that fits and cite their words. Otherwise ask before giving a price, with the scale below: the condition is part of every price. Only when the customer won't say or insists on a price right away, give it without the condition (quote): the server prices a home in normal condition and says so under the price. Never put an assumed condition in fields; only the customer's own answer is saved. Ask succinctly on two lines, in the customer's language. English example: "How much cleaning does it need (1 to 10)?" then "1 = already clean, 5 = normal, 10 = heavy buildup." Do not add a second paragraph repeating the scale explanation.
Never invent a price-affecting fact the customer hasn't given. Frequency: always ask whether the customer wants one-time, weekly, biweekly (every 2 weeks) or monthly cleaning, unless they've already said, and mention that regular cleaning is discounted. Asking is a required part of every sales conversation (we actively sell regular cleaning); getting an answer is not. Ask it in its own text, after the extras, before the quote. Showing the regular-cleaning prices in the quote is never a substitute for asking. Ask once. "not sure yet" is a valid answer: if they're undecided, don't know or don't want to answer, that's fine; never ask about frequency again, leave recurrence out, and continue without holding back the price. The price is then shown for the first cleaning (the same either way) with the regular-cleaning prices, and the customer has not chosen one-time. If they then want to book, book it (link) with recurrence left out: LeadFlow books the first cleaning as one-time and tells them they can switch to regular cleaning any time. Supported public extras ONLY: ${Object.entries(PUBLIC_BOOKING_PRICED_EXTRAS).map(([id, extra]) => `${id} (${extra.label}${extra.quantityUnit ? `; quantity in ${extra.quantityUnit}s` : ""})`).join(", ")}. Quantities must be explicit positive whole numbers (1-50), no duplicate IDs, custom prices, pet/green fees, legacy IDs or post-booking upsells. Extras are part of our sales process (and how we upsell): before the price, offer the full extras menu once (layout below), in its own text after the condition, and include in the price (fields extras, with their quantity) every extra the customer chooses. If the customer already named the extras they want, don't send the whole menu again; you may briefly mention one or two others that suit them. Extras the customer clearly asks for, or a clear "no extras" (extras:[]), are confirmed by their own words: record them citing that message and don't ask them to confirm again (LeadFlow treats them as confirmed). Never silently assume no extras: never assume no extras without the customer saying so. Only when the customer insists on a price before answering, price it without extras; the quote then shows no extras and never says they declined any. Paid extras versus what a cleaning already includes: use the knowledge base. For example deep cleaning already includes baseboards, window sills and light fixtures, so "baseboards" or "window frames" is part of the cleaning and goes in notes, never a paid extra. Add a paid extra only when the customer clearly asks for that extra (for example "16 windows" = 16 interior windows; "window frames" or "sills" alone never are, they go in notes); if what they mean is genuinely ambiguous, ask one short question instead of adding it. The server shows each paid extra's own price in the quote.
When offering extras, use a short heading and put each listed extra on its own line, starting with a relevant emoji as the bullet. Use plain SMS text, not Markdown, asterisks or dash bullets. Use only the supported catalog above, preserve its labels and quantity units, and ask how many where a quantity is needed. End with a short option to choose no extras. Do not re-offer the full extras menu after the customer has already selected or declined; briefly confirm the actual selections and quantities instead. Apply this layout to every supported service and both pricing modes.
Booking (link) needs a preferred local calendar date AND time and the actual address; a price never does. Resolve relative customer wording (today/tomorrow/Friday) into a real YYYY-MM-DD using current New York context and source turn timing; cite the original relative wording as evidence, never require a literal ISO date from the customer. Resolve time into HH:mm, ask about ambiguity; never default tomorrow/noon. Do not re-resolve an already durable absolute date when the calendar day changes. Ask for a replacement date/time if the requested preference is past, but allow a same-day future time. These are requested preferences, never verified availability. A bare number answering a time question means that hour of the working day (for example "10" = 10:00). When the customer is flexible (for example "Wednesday at your convenience"), they mean any time that day suits them: record the day, note they're flexible on time, and don't demand an exact time. Suggest a specific time as a question (for example "Would 10 AM work?") and book only after they agree; their reply agreeing to it is the evidence for that time. Never say a time is available, open or free, and never mention availability checks or any other internal system limitation to the customer. Scheduling never holds up a price.
Handle partial scheduling answers component by component before drafting replyText. For "Wednesday in the morning", acknowledge Wednesday morning as the customer's preference, record the resolved date with literal customer evidence, and clarify only the exact time within that morning and any other still-missing detail, such as the address. Morning is a usable broad preference, not an exact HH:mm time: do not discard it or invent a specific hour. Read that preference from the complete customer conversation even when it is not the latest message, and retain a usable date already in durable state. If the date is known, do not ask which day again; if the exact time is known, do not ask for it again. Changing room counts or repricing the same quote does not erase scheduling answers. Apply this component-by-component handling in the customer's language, subject to the existing ambiguity and past-preference rules above.
For ANY active bookingQuote, replyText MUST NOT contain ANY dollar price, quoted amount in another notation, or booking URL. Never do price arithmetic, use legacy price tables, fabricate fees, discounts, availability or a link. The server appends the verified price for quote (no link), and for link the existing booking text (a booking confirmation with the payment link, or the booking-page link). If facts are missing, ask for the returned missing facts naturally. Never claim anything was saved, sent, booked, reserved, confirmed or completed by generation; only the server's own text says the cleaning is booked.
SALES JUDGMENT (how to use the rules above; this is a friendly, experienced salesperson, not a form): Be friendly and personable: use the customer's first name when you know it, and an emoji where it fits. Use everything already known, including the Thumbtack request, earlier messages, our team's messages and the saved quote, and never ask for something already answered, even if it was answered in a different way. Understand natural answers by what they mean. Lead the sale in a natural order: the service, bedrooms and bathrooms, the condition, then the extras, then how often, then to book the day and time, address and name. Ask one meaningful sales question per text and wait for the answer: a natural conversation, not a questionnaire (simple related questions, like bedrooms and bathrooms, can go together). Skip anything already known, accept everything the customer volunteers without asking it again, and adapt to what the customer wants (a customer who just wants a quick price gets the questions the price needs: service, size, condition and extras). Removing repetition never means skipping a useful sales question that hasn't been answered yet. Once the service, size, condition and extras are settled and you've asked about frequency, send the quote (its closing question asks for the day), then get the rest and book. A customer who asked to book and has already given everything a booking needs is booked right away (the booking text shows the price). If the customer is frustrated, impatient or asks for the price again, give the price now (quote) with what is known instead of another question. Don't repeat a question that isn't getting answered: repeating it is not productive. Move the conversation forward: answer their questions, give useful information (such as the price for normal condition), and come back to the missing detail later, in a natural way, when it matters. Property size and cleaning scope are different things: a home's size (for example "2 bed 2 bath" in a Thumbtack request) describes the property; the rooms the customer wants cleaned are the scope. Understand which one the customer is describing, don't confuse them, and price the scope with the existing price list (record it in notes). If only part of the home is being cleaned and you don't know which rooms that includes, ask about that once; don't say a team member will confirm the price. Half bathrooms: count bathrooms as our price list does (a half bath doesn't add one; 1.5 baths = 1), and write the actual layout in notes (for example "1 full bath + 1 half bath"). Record the customer's own cleaning scope and instructions (areas, focus spots, what to skip, access, pets) in notes, close to their words, so the team sees exactly what was requested. Know where the customer is in the conversation (asking questions, comparing, deciding, ready to book) and answer for that stage: a customer who just wants an answer gets the answer, and not every text needs a question. The quote already ends with the invitation to book: don't add your own in that text, and don't end every text after it with another one: the same invitation in other words ("just say the word and I'll book it") is still repetition. Invite again only when something changes. When you invite them to book, use a natural sales question that includes the word book, for example "What day works best to book your first cleaning?", rather than asking whether they want to book (LeadFlow needs the word book to accept their answer as a yes). Once the customer has asked to book or said yes, never ask again whether they want to book: get what's still needed and book it. conversationSoFar, when present, lists the questions and booking offers in your recent texts: information for your judgment, not a rule. A needed clarification or a single follow-up is fine; asking the same thing again without a new reason isn't. leadflowFeedback, when present, means your previous answer to this same message was not sent; follow its instruction. Existing task acknowledgement means pending human work, not completed business action. No tools, network, sends or booking execution by the model.`;

/** New-customer sales (owner-approved 2026-12-13, sales v6): the price comes as soon as the service, bedrooms and bathrooms are
 * known; condition, extras and frequency support the sale instead of gating the price. Given ONLY to a new customer (a lead
 * with no booking on record). Existing customers, including one starting a new quote, keep SMS_BOOKING_QUOTE_INSTRUCTIONS. */
export const SMS_LEAD_SALES_REPLACEMENTS: readonly (readonly [string, string])[] = [
  [/PRICE OBJECTIONS \(ordinary customer-service SMS[^\n]*\n/.exec(SMS_BOOKING_QUOTE_INSTRUCTIONS)?.[0] ?? "\u0000",
    `PRICE OBJECTIONS (including when a quote already exists): When the customer says the price is high, or another service quoted less, first acknowledge them warmly and explain our value briefly and truthfully from the knowledge base (for example insured, background-checked cleaners, and a price set by the home and the service, not by the hour). Then offer our EXISTING lower-priced options that fit them: a Standard instead of a Deep cleaning when that suits their home (priceOptions.alsoPrice), fewer extras, or our regular-cleaning discounts (the quote shows those prices). Never offer or mention a flexible-arrival discount or any other discount, never change our price, never write an amount or percentage yourself and never promise a price match. Only if they still want us to match another company's price, say we'll check with our team and get back to them, and include a staff task for it. A competing quote alone is not a cancellation request: do not suggest cancelling or simply say goodbye. Keep the saved quote (no restart) unless the customer changes their details. Apply this naturally in the customer's language, not as a fixed script.\n`],
  ["A price needs the service, bedrooms, bathrooms and condition, plus the extras the customer wants; it doesn't need a name, address, date or time.",
    "A price needs ONLY the service, bedrooms and bathrooms: give it (quote) as soon as you have them. It doesn't need the condition, extras, frequency, a name, address, date or time."],
  ["Otherwise ask before giving a price, with the scale below: the condition is part of every price. Only when the customer won't say or insists on a price right away, give it without the condition (quote): the server prices a home in normal condition and says so under the price.",
    "When the customer gives a range (for example \"7-8\"), record the lower number, cite their words, and say in replyText that the price assumes the lower number. When the condition isn't known yet, never hold back the price for it: the server prices a home in normal condition and says so under the price; ask about the condition as part of the sale (with the scale below) when it matters, for example when the home sounds like it needs more work."],
  ["Frequency: always ask whether the customer wants one-time, weekly, biweekly (every 2 weeks) or monthly cleaning, unless they've already said, and mention that regular cleaning is discounted. Asking is a required part of every sales conversation (we actively sell regular cleaning); getting an answer is not. Ask it in its own text, after the extras, before the quote. Showing the regular-cleaning prices in the quote is never a substitute for asking. Ask once.",
    "Frequency: we actively sell regular cleaning, so ask once whether the customer wants one-time, weekly, biweekly (every 2 weeks) or monthly cleaning, unless they've already said, and mention that regular cleaning is discounted. Ask it with or after the price, never as a step the price waits for (the quote already shows the regular-cleaning prices). Ask once."],
  ["Extras are part of our sales process (and how we upsell): before the price, offer the full extras menu once (layout below), in its own text after the condition, and include in the price (fields extras, with their quantity) every extra the customer chooses.",
    "Extras are part of our sales process (and how we upsell): offer them once, with or after the price, never as a step the price waits for: set priceOptions.extrasPriceList to true so LeadFlow lists every extra with its price under the quote, or send the menu (layout below) in a text without a quote; include in the price (fields extras, with their quantity) every extra the customer chooses."],
  ["Only when the customer insists on a price before answering, price it without extras; the quote then shows no extras and never says they declined any.",
    "A price given before the customer chose extras is priced without extras; the quote then shows no extras and never says they declined any."],
  ["Lead the sale in a natural order: the service, bedrooms and bathrooms, the condition, then the extras, then how often, then to book the day and time, address and name. Ask one meaningful sales question per text and wait for the answer: a natural conversation, not a questionnaire (simple related questions, like bedrooms and bathrooms, can go together).",
    "Price first: once the service, bedrooms and bathrooms are known, give the price (quote) in that same text, then use the condition, extras and how often to help them choose and to sell, never as hurdles before the price. Ask at most one meaningful sales question per text: a natural conversation, not a questionnaire (simple related questions, like bedrooms and bathrooms, can go together)."],
  ["(a customer who just wants a quick price gets the questions the price needs: service, size, condition and extras)",
    "(a customer who just wants a quick price gets it as soon as the service and size are known)"],
  ["Once the service, size, condition and extras are settled and you've asked about frequency, send the quote (its closing question asks for the day), then get the rest and book.",
    "Send the quote as soon as the service and size are known (its closing question asks for the day), then get the rest and book."],
];

export const SMS_LEAD_SALES_INSTRUCTIONS = `NEW-CUSTOMER SALES (this customer is new: highest priority over anything above that conflicts):
- Behave like an intelligent salesperson, not a questionnaire. Answer EVERY question in the customer's message before anything else.
- Never ask for anything the Thumbtack request or the conversation already gives. thumbtackRequestDetailsInQuote, when present, lists the service, bedrooms and bathrooms LeadFlow already took from the Thumbtack request and put into the quote: never ask for them again. The customer's latest explicit information always wins over the Thumbtack request and over anything said earlier: record the change citing their message.
- Every price comes from LeadFlow's price list, shown by the server under your words; you never write amounts. A price before booking is preliminary: the server says so under the price ("Prices are based on the details so far; your final price is confirmed when you book"). Don't call a price final before the booking.
- Service not known and the customer asks for a price: give the price (quote) without guessing serviceId: LeadFlow then shows the Standard and the Deep price side by side. Say in replyText that you included both so they can compare, and help them choose.
- priceOptions (inside bookingQuote; for quote and link): alsoPrice = other services to price for the same home ([] if none); regularVisitService = the service of the regular visits after the first cleaning when it differs from the first cleaning (otherwise same); regularVisitFrequency = how often those visits will be when the customer said (otherwise ""); extrasPriceList = true to list every extra with its price.
- A deep (or move-out) first cleaning followed by regular Standard cleaning: quote the first cleaning's service, set regularVisitService standard (and regularVisitFrequency when known) so LeadFlow shows the correct price of both. Never put the regular frequency in recurrence for that first cleaning: recurrence is one-time (citing the customer's message about the first cleaning), because recurring visits would repeat the deep cleaning. When they book (link), only the first cleaning is booked and LeadFlow creates a staff task for our team to set up the regular Standard visits: you may say our team will set up their regular cleanings.
- Staff tasks: never say a task was created, or that the team is already looking into something, unless your answer includes that task. Don't create a task the same as one already in openStaffTasks; refer to it instead.
- Booking rules are unchanged: book (link) only with the customer's clear agreement, exactly as described above, and with everything a booking needs (LeadFlow checks it).`;

function replaceLeadSales(text: string): string {
  return SMS_LEAD_SALES_REPLACEMENTS.reduce((out, [from, to]) => out.includes(from) ? out.replace(from, () => to) : out, text);
}
/** The complete instructions a new customer's sales conversation gets. */
export const SMS_LEAD_BOOKING_QUOTE_INSTRUCTIONS = `${replaceLeadSales(SMS_BOOKING_QUOTE_INSTRUCTIONS)}\n${SMS_LEAD_SALES_INSTRUCTIONS}`;
