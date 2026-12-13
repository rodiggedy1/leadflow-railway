/**
 * Follow-ups in conversations (owner-approved 2026-12-13): the AI writes each follow-up from the conversation, and code
 * checks every text before anything can be sent.
 *
 * The AI (the same Claude connection Instinct uses for texts) reads the whole conversation and decides:
 *   send        – a short, natural text that continues the sale (answers an open question where it can)
 *   staff       – we promised to check with the office / get back to the customer: a person must answer (no text)
 *   leave_alone – the customer said they'll reach out when ready (or isn't interested): no text, no more follow-ups
 *   skip        – a follow-up would not help now: no text, no more follow-ups in this silence
 *
 * Read-only tools: prices come only from the existing price calculator (previewCallBookingQuote, the engine behind the
 * customer booking links). The AI asks for a price check, the code runs the calculator and gives the AI the result.
 * "Availability" is the same 14-day calendar the phone agent uses (upcomingCallDays): LeadFlow cannot check the team's
 * schedule, so the AI never promises that a day or time is open. Nothing here saves, books, sends or charges.
 *
 * Code checks (any failure: nothing is sent, the text is kept as "blocked" for the office to see):
 *   – not empty, at most 320 characters, at most 2 emoji
 *   – every $ amount was already in our texts to this customer or came from the price check
 *   – no link except a booking/payment link we already sent this customer
 *   – no discount, coupon, promo or % off; no "closing out your quote", "last chance" or expiry wording
 *   – never claims the customer is booked or confirmed
 */
import { previewCallBookingQuote, upcomingCallDays } from "../instinct/callBookingQuote";
import { PUBLIC_BOOKING_PRICED_EXTRAS } from "../../shared/publicBookingPricing";
import { easternWallTime } from "./leadFollowUpRules";
import { isThumbtackRelayNotice, type ThreadMessage } from "./conversationThread";
import { NUDGE_STAGE_LABEL, type NudgeStage, type NudgeStep } from "./conversationFollowUps";

export const NUDGE_MAX_CHARS = 320;
const MAX_EMOJI = 2;
const MAX_PRICE_CHECKS = 3;
const TRANSCRIPT_MESSAGES = 40;
const TRANSCRIPT_CHARS = 700;

export type NudgeDecisionKind = "send" | "staff" | "leave_alone" | "skip";
const SERVICES = ["standard", "deep", "moveout"] as const;
const HOME_TYPES = ["House", "Apartment", "Townhome", "Condo"] as const;
const RECURRENCES = ["one-time", "weekly", "biweekly", "monthly"] as const;
const EXTRA_IDS = Object.keys(PUBLIC_BOOKING_PRICED_EXTRAS);

export interface PriceCheckRequest {
  serviceId: (typeof SERVICES)[number]; bedrooms: number; bathrooms: number; condition: number;
  homeType: (typeof HOME_TYPES)[number]; recurrence: (typeof RECURRENCES)[number]; extras: Array<{ id: string; quantity: number }>;
}
export interface NudgeAnswer { decision: NudgeDecisionKind; reason: string; priceChecks: PriceCheckRequest[]; text: string }

/** The answer's JSON shape (structured outputs on the direct Claude connection). */
export const NUDGE_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: "object", additionalProperties: false, required: ["decision", "reason", "priceChecks", "text"],
  properties: {
    decision: { type: "string", enum: ["send", "staff", "leave_alone", "skip"] },
    reason: { type: "string", description: "One short sentence for the office: why this decision." },
    priceChecks: {
      type: "array",
      items: {
        type: "object", additionalProperties: false,
        required: ["serviceId", "bedrooms", "bathrooms", "condition", "homeType", "recurrence", "extras"],
        properties: {
          serviceId: { type: "string", enum: [...SERVICES] },
          bedrooms: { type: "integer" }, bathrooms: { type: "integer" }, condition: { type: "integer" },
          homeType: { type: "string", enum: [...HOME_TYPES] },
          recurrence: { type: "string", enum: [...RECURRENCES] },
          extras: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "quantity"],
            properties: { id: { type: "string", enum: EXTRA_IDS }, quantity: { type: "integer" } } } },
        },
      },
    },
    text: { type: "string", description: "The text to send (empty unless decision is send and no price check is pending)." },
  },
};

const EXTRAS_LINE = Object.entries(PUBLIC_BOOKING_PRICED_EXTRAS).map(([id, extra]) => `${id} (${extra.label}${extra.quantityUnit ? `, per ${extra.quantityUnit}` : ""})`).join(", ");

export const NUDGE_SYSTEM_PROMPT = `You are Madison, the sales coordinator at Maids in Black, a house cleaning company. A customer was texting with us about a cleaning, our text was the last one, and they went quiet. Decide whether and how to follow up, and write the text.

The goal is not to remind them. It is to continue the sales conversation intelligently and move them closer to booking.
- If the customer asked something we never properly answered, answer it in this text wherever you can (use a price check for prices).
- Otherwise move one step forward from exactly where the conversation stopped (e.g. the one missing detail, their open question, or an easy next step to book). Build on what they already told us; never ask for something already answered.
- Short, natural and conversational, specific to this customer: one or two sentences, well under ${NUDGE_MAX_CHARS} characters. Use the customer's language. Use their first name only if it reads naturally.
- No repeated introductions (they know who we are), no generic sales language or pressure, at most one emoji, no Markdown.
- Never say we are closing out their quote or file, never "last chance", nothing about a quote expiring.
- Never offer or mention a discount, coupon, promo, deal or % off. Never invent a price: use only prices already in our texts or from the price check.
- No links, except repeating the exact booking link we already sent this customer when that helps them book.
- Availability: you cannot see the team's schedule. Never promise that a day or time is open or reserved; you may invite them to pick a day and time and say we'll confirm it. Use the calendar provided for day names and dates. Never say they are booked or confirmed.
- Don't repeat an earlier follow-up; each one should add something new.

Decision:
- "send": write the text.
- "staff": we told the customer we would check with the office or team, or get back to them (for example about matching another company's price, a special request or a question only a person can answer), and nobody has answered yet. A person must answer: no text.
- "leave_alone": the customer said they will reach out when they're ready, asked us to wait or stop, isn't interested or booked elsewhere. No text and no more follow-ups.
- "skip": a follow-up would not help right now (for example the conversation was clearly finished). No text.

Price check (read-only, the same calculator as our booking links): when a correct answer needs a price that is not already in our texts, return decision "send" with priceChecks (up to ${MAX_PRICE_CHECKS}) and an empty text; you will then get the calculator's results and write the text. Only check when the service (standard, deep or moveout), bedrooms and bathrooms (whole numbers the customer gave) are known. If the condition (1 = already clean, 5 = normal, 10 = heavy buildup) is unknown, use 5 and say the price is for a home in normal condition. homeType: what the customer said, otherwise House. recurrence: what they chose, otherwise one-time. Extras only if the customer wants them, by id: ${EXTRAS_LINE}.

Answer only with the JSON object: {"decision", "reason" (one short sentence for the office), "priceChecks" (empty unless you need a price), "text"}.`;

// ─── Prompt ───────────────────────────────────────────────────────────────────

function etStamp(ms: number): string {
  const w = easternWallTime(ms);
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][w.weekday] ?? "";
  return `${day} ${w.month}/${w.day} ${w.hour % 12 || 12}:${String(w.minute).padStart(2, "0")} ${w.hour < 12 ? "AM" : "PM"}`;
}

export interface NudgePromptInput {
  firstName: string | null;
  step: NudgeStep;
  stage: NudgeStage;
  messages: ThreadMessage[];
  /** Earlier follow-ups in this silence that were only previewed or held (not in the conversation). */
  earlierFollowUps: string[];
  leadDetails: string | null;
  now: number;
}

export function buildNudgeUserPrompt(input: NudgePromptInput, priceResults: PriceCheckResult[] | null): string {
  const shown = input.messages.filter(m => !(m.from === "customer" && isThumbtackRelayNotice(m.text))).slice(-TRANSCRIPT_MESSAGES);
  const transcript = shown.map(m => `[${etStamp(m.atMs)}] ${m.from === "us" ? "US" : "CUSTOMER"}: ${m.text.replace(/\s+/g, " ").trim().slice(0, TRANSCRIPT_CHARS)}`).join("\n");
  const days = upcomingCallDays(input.now, 14).map(d => `${d.date} = ${d.day}${d.when ? ` (${d.when})` : ""}`).join("; ");
  const lines = [
    `Now (New York time): ${etStamp(input.now)}.`,
    `This is follow-up ${input.step.slice(1)} of at most 3 in this silence. Where the conversation stopped: ${NUDGE_STAGE_LABEL[input.stage]}.`,
    `Customer first name: ${input.firstName ?? "unknown"}.${input.leadDetails ? ` Lead details: ${input.leadDetails}.` : ""}`,
    `Calendar (dates only, not team availability): ${days}.`,
    "",
    "Conversation (oldest first):",
    transcript || "(none)",
  ];
  if (input.earlierFollowUps.length) lines.push("", "Earlier follow-ups in this silence (not sent, preview only):", ...input.earlierFollowUps.map(t => `- ${t}`));
  if (priceResults) {
    lines.push("", "PRICE CHECK RESULTS (from our calculator; use only these prices, as written):",
      ...priceResults.map(r => `- ${r.summary}`),
      "", "Now write the final answer. priceChecks must be [].");
  }
  return lines.join("\n");
}

// ─── Reading the AI's answer ──────────────────────────────────────────────────

const intIn = (value: unknown, min: number, max: number): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : null;

function priceCheck(raw: any): PriceCheckRequest | null {
  if (!raw || typeof raw !== "object") return null;
  const serviceId = SERVICES.find(s => s === raw.serviceId);
  const homeType = HOME_TYPES.find(h => h === raw.homeType) ?? "House";
  const recurrence = RECURRENCES.find(r => r === raw.recurrence) ?? "one-time";
  const bedrooms = intIn(raw.bedrooms, 0, 7), bathrooms = intIn(raw.bathrooms, 1, 7), condition = intIn(raw.condition, 1, 10);
  if (!serviceId || bedrooms === null || bathrooms === null || condition === null) return null;
  const extras = Array.isArray(raw.extras) ? raw.extras
    .filter((e: any) => e && EXTRA_IDS.includes(e.id) && intIn(e.quantity, 1, 50) !== null)
    .map((e: any) => ({ id: String(e.id), quantity: Number(e.quantity) })) : [];
  const unique = extras.filter((e: { id: string }, i: number) => extras.findIndex((x: { id: string }) => x.id === e.id) === i);
  return { serviceId, bedrooms, bathrooms, condition, homeType, recurrence, extras: unique };
}

/** Lenient: the JSON answer (code fences tolerated). Null when it can't be read. */
export function parseNudgeAnswer(raw: string): NudgeAnswer | null {
  let value: any;
  try { value = JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "")); } catch { return null; }
  if (!value || typeof value !== "object") return null;
  const decision = (["send", "staff", "leave_alone", "skip"] as const).find(d => d === value.decision);
  if (!decision) return null;
  const priceChecks = Array.isArray(value.priceChecks) ? value.priceChecks.map(priceCheck).filter((p: PriceCheckRequest | null): p is PriceCheckRequest => p !== null).slice(0, MAX_PRICE_CHECKS) : [];
  return {
    decision, reason: typeof value.reason === "string" ? value.reason.replace(/\s+/g, " ").trim().slice(0, 200) : "",
    priceChecks, text: typeof value.text === "string" ? value.text.trim() : "",
  };
}

// ─── Price checks (read-only calculator) ──────────────────────────────────────

export interface PriceCheckResult { request: PriceCheckRequest; ok: boolean; summary: string; amountsCents: number[] }

const SERVICE_WORDS: Record<PriceCheckRequest["serviceId"], string> = { standard: "Standard cleaning", deep: "Deep cleaning", moveout: "Move-out cleaning" };

export function runPriceCheck(request: PriceCheckRequest): PriceCheckResult {
  const quote = previewCallBookingQuote({
    pricing: { pricingMode: "home", serviceId: request.serviceId, bedrooms: request.bedrooms, bathrooms: request.bathrooms, homeType: request.homeType,
      condition: request.condition, maidCount: 1, hourCount: 1, extras: request.extras, recurrence: request.recurrence },
    extrasConfirmed: true,
  });
  const what = `${SERVICE_WORDS[request.serviceId]}, ${request.bedrooms} bed / ${request.bathrooms} bath ${request.homeType.toLowerCase()}, condition ${request.condition}, ${request.recurrence}${request.extras.length ? `, extras: ${request.extras.map(e => `${e.id} x${e.quantity}`).join(", ")}` : ""}`;
  if (!quote.success) return { request, ok: false, summary: `${what}: no price (${quote.code === "INCOMPLETE_QUOTE" ? "missing details" : "not a valid quote"})`, amountsCents: [] };
  const q = quote as any;
  const amounts = [q.firstCleaningTotalCents, q.futureVisitTotalCents, ...(Array.isArray(q.extras) ? q.extras.flatMap((e: any) => [e.totalCents, e.unitPriceCents]) : [])]
    .filter((c: unknown): c is number => typeof c === "number" && Number.isFinite(c));
  const future = q.futureVisitPriceFormatted && request.recurrence !== "one-time" ? `; each later ${request.recurrence} visit ${q.futureVisitPriceFormatted}` : "";
  return { request, ok: true, summary: `${what}: first cleaning ${q.priceFormatted}${future}`, amountsCents: amounts };
}

// ─── Code checks ──────────────────────────────────────────────────────────────

const MONEY = /\$\s?((?:\d{1,3}(?:,\d{3})+|\d+))(?:\.(\d{2}))?/g;
const URL_LIKE = /\bhttps?:\/\/[^\s]+|\bwww\.[^\s]+|\b[a-z0-9-]+\.(?:com|net|org|co|io|us|biz|info|me|ly)\b(?:\/[^\s]*)?/gi;
const BOOKING_LINK = /\bhttps?:\/\/[^\s]+\/(?:book|pay)\/[A-Za-z0-9_-]{4,}/gi;
const DISCOUNT = /\b(discount\w*|coupons?|promo\w*|promotion\w*|percent)\b|%|\$\s?\d[\d,.]*\s*off\b|\boff\s+(?:your|the|first)\b/i;
const CLOSING = /\bclos(?:e|ing)\s+(?:out|your\s+(?:quote|file|request)|the\s+(?:quote|file|request))|\blast\s+chance\b|\bexpir(?:e|es|ed|ing|ation)\b|\bfinal\s+(?:follow|reminder|notice|text)/i;
const BOOKED_CLAIM = /\byou(?:'|’)?re\s+(?:all\s+)?(?:booked|confirmed|scheduled|set\s+for)\b|\bi(?:'|’)?ve\s+(?:booked|reserved|scheduled|confirmed)\b|\bi\s+have\s+(?:booked|reserved|scheduled|confirmed)\b/i;
const EMOJI = new RegExp("\\p{Extended_Pictographic}", "gu");

const cents = (whole: string, fraction: string | undefined) => Number(whole.replace(/,/g, "")) * 100 + (fraction ? Number(fraction) : 0);
const trimUrl = (url: string) => url.replace(/[).,!?;:'"]+$/, "");

export function amountsInText(text: string): number[] {
  return Array.from(text.matchAll(MONEY), m => cents(m[1], m[2]));
}

export type NudgeCheck = { ok: true } | { ok: false; reason: string };

/** Code checks on the AI's text. `ourTexts` = everything we texted this customer before. */
export function checkNudgeText(text: string, input: { ourTexts: string[]; priceResults: PriceCheckResult[] }): NudgeCheck {
  const value = text.trim();
  if (!value) return { ok: false, reason: "empty" };
  if (value.length > NUDGE_MAX_CHARS) return { ok: false, reason: "too_long" };
  if ((value.match(EMOJI) ?? []).length > MAX_EMOJI) return { ok: false, reason: "too_many_emoji" };
  if (DISCOUNT.test(value)) return { ok: false, reason: "discount_words" };
  if (CLOSING.test(value)) return { ok: false, reason: "closing_out_words" };
  if (BOOKED_CLAIM.test(value)) return { ok: false, reason: "booking_claim" };
  const allowedAmounts = new Set<number>([...input.ourTexts.flatMap(amountsInText), ...input.priceResults.flatMap(r => r.amountsCents)]);
  if (amountsInText(value).some(amount => !allowedAmounts.has(amount))) return { ok: false, reason: "new_price" };
  const allowedLinks = new Set(input.ourTexts.flatMap(t => Array.from(t.matchAll(BOOKING_LINK), m => trimUrl(m[0]))));
  const links = Array.from(value.matchAll(URL_LIKE), m => trimUrl(m[0]));
  if (links.some(link => !allowedLinks.has(link))) return { ok: false, reason: "new_link" };
  return { ok: true };
}

// ─── Writing one follow-up ────────────────────────────────────────────────────

/** The Claude call: system + user prompt in, the answer's text out (runInitialLeadDraft in production, a fake in tests). */
export type NudgeRunner = (request: { systemPrompt: string; userPrompt: string; outputSchema: Record<string, unknown> }) => Promise<string>;

export type NudgeWriteResult =
  | { kind: "send"; text: string; reason: string; priceResults: PriceCheckResult[] }
  | { kind: "staff" | "leave_alone" | "skip"; reason: string }
  | { kind: "blocked"; reason: string; check: string; text: string | null };

export async function writeNudge(input: NudgePromptInput, runner: NudgeRunner): Promise<NudgeWriteResult> {
  const ask = async (priceResults: PriceCheckResult[] | null) => parseNudgeAnswer(await runner({
    systemPrompt: NUDGE_SYSTEM_PROMPT, userPrompt: buildNudgeUserPrompt(input, priceResults), outputSchema: NUDGE_OUTPUT_SCHEMA,
  }));
  let answer = await ask(null);
  if (!answer) return { kind: "blocked", check: "ai_unreadable", reason: "The AI's answer could not be read.", text: null };
  let priceResults: PriceCheckResult[] = [];
  if (answer.decision === "send" && answer.priceChecks.length) {
    priceResults = answer.priceChecks.map(runPriceCheck);
    answer = await ask(priceResults);
    if (!answer) return { kind: "blocked", check: "ai_unreadable", reason: "The AI's answer could not be read.", text: null };
  }
  if (answer.decision !== "send") return { kind: answer.decision, reason: answer.reason };
  const ourTexts = input.messages.filter(m => m.from === "us").map(m => m.text).concat(input.earlierFollowUps);
  const check = checkNudgeText(answer.text, { ourTexts, priceResults });
  if (!check.ok) return { kind: "blocked", check: check.reason, reason: answer.reason, text: answer.text.slice(0, 640) || null };
  return { kind: "send", text: answer.text.trim(), reason: answer.reason, priceResults };
}
