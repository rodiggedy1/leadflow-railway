/**
 * Tool-based sales agent (Phase 2 proof of concept, owner-approved 2026-12-14): one reply to a customer's text.
 *
 * Isolated: nothing in the live SMS pipeline calls this. It sends nothing and only reads through the tools in ./tools,
 * except booking: when the caller gives a booker (context.book, ./booking; owner-approved 2026-12-15), an agreed booking is
 * made with the existing booking steps and the reply becomes the existing "You're booked!" confirmation with the payment
 * link (Claude's own wording for that text is not used, as with the SMS AI and Madison). The caller (the staging-only
 * comparison runner) passes the conversation so far and gets back the reply text plus a record of every step.
 *
 * Flow: Claude reads the conversation, calls read-only tools (at most MAX_TOOL_ROUNDS rounds, MAX_TOOL_CALLS calls), and
 * writes a reply. LeadFlow then checks the reply: every $ amount must come from a current verified tool result (or the
 * customer), no past or wrong-weekday dates, no "you're booked", no "that time is available", and no claim of an action
 * that has no verified result. If a check fails, Claude is told what to fix once; if a hard check still fails the reply
 * is HELD (in a live system: for staff), never sent as is.
 *
 * MEMORY (owner-approved design, 2026-12-14; ./memory): when the caller passes `memory`, earlier texts are replayed WITH
 * their tool calls and results, and a short LeadFlow record (verified prices with outdated ones marked, actions taken,
 * lookups made, the AI's own interpretations) comes with the new text. Duplicate booking requests are refused in code.
 * The reply comes with the AI's read of the customer's intent: one "Intent: …" line that LeadFlow removes before the reply
 * is used (it never reaches the customer); the intent is an interpretation, used only for one soft check (don't push for
 * booking details while the customer is undecided) and for the report.
 *
 * NO ENFORCED ANSWER FORMAT (owner-approved 2026-12-15): the API-enforced JSON answer format was removed. Combined with
 * the tools it made Claude repeat identical lookups and send empty booking calls instead of writing its reply (the
 * 2026-12-15 comparison: identical repeats, "noop" agreements, empty inputs); the first version, without it, never did.
 *
 * LEAN DESIGN (owner-approved 2026-12-14, after the cost investigation; same model, effort, memory and checks):
 *  - the business facts (knowledge base, price list), the calendar and the customer's file (original request + history,
 *    read once per conversation) are given up front, in the cached instructions, instead of as lookups; only get_price
 *    and prepare_booking remain as tools;
 *  - the cache follows the conversation: besides the instructions and the earlier texts, the newest message of every call
 *    carries a cache marker, so a tool result or a text is paid for once and then read from the cache;
 *  - lookups are never switched off mid-reply (that discards the conversation cache): past the round limit, a tool call
 *    is answered "limit reached"; switching tools off is kept only as the last resort.
 */
import Anthropic from "@anthropic-ai/sdk";
import { SALES_AGENT_POLICY } from "./policy";
import { textShapeProblems } from "./texts";
import { SALES_AGENT_TOOLS, calendarReference, nowLabel, readCustomerFile, runSalesAgentTool, salesReference, type SalesAgentContext } from "./tools";
import type { SalesAgentBooking } from "./booking";
import { upcomingCallDays } from "../callBookingQuote";
import {
  INTENT_LABELS, SALES_INTENTS, currentAmounts, emptyMemory, findRecordedAction, isSalesIntent, knownDetails, latestRecordedAction, lookupInput,
  markOutdatedQuotes, optionLabel, outdatedOnlyAmounts, quoteOption, recordDetails, renderRecord, replayTurns,
  type DetailField, type SalesAgentMemory, type SalesIntent,
} from "./memory";

export const SALES_AGENT_NAME = "sales-agent-v4-plain-answer";
export const SALES_AGENT_MODEL = "claude-sonnet-5-5";
export const MAX_TOOL_ROUNDS = 4;
export const MAX_TOOL_CALLS = 10;
const MAX_TOKENS = 4000;
const MAX_REPLY_CHARS = 1200;

export type SalesAgentEffort = "low" | "medium" | "high";
export interface SalesAgentMessage { from: "customer" | "agent"; text: string }

/** The one Messages API call this agent makes. Injected so tests run offline with scripted answers. */
export interface SalesAgentClient {
  create(params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message>;
}
/** Optional step recorder (the staging Inspector). Never changes the outcome. */
export interface SalesAgentTrace { event(kind: string, data: Record<string, unknown>): void; usage(model: string, usage: Anthropic.Usage): void }

/** One Claude call's token usage, exactly as the API reported it (for the comparison's cost figures). */
export interface SalesAgentCallUsage { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }
export interface SalesAgentStep {
  kind: "model_call" | "tool_call" | "check";
  ms: number;
  detail: Record<string, unknown>;
}
/** What memory did on this text (for the report). */
export interface SalesAgentMemoryReport {
  /** Earlier texts (with their verified results) were given to Claude. */
  recordShown: boolean;
  earlierTexts: number; quotesKnown: number; actionsKnown: number;
  /** Quotes marked outdated on this text because the home details changed. */
  newlyOutdated: string[];
  /** Actions refused in code because they were already done. */
  duplicatesPrevented: string[];
  /** Lookups repeated from an earlier text (same tool and input). */
  repeatedLookups: string[];
}
export interface SalesAgentReply {
  outcome: "reply" | "held";
  text: string;
  /** The AI's read of the customer's intent (an interpretation, not a fact). Null if it gave none. */
  intent: SalesIntent | null;
  /** Amounts (cents) a reply may state now (current verified prices and the customer's own numbers). */
  verifiedAmountsCents: number[];
  /** A booking the customer agreed to, recorded by prepare_booking. */
  bookingProposal: Record<string, unknown> | null;
  /** The booking made on this text (its confirmation with the payment link is the reply), else null. */
  booking: { bookingId: number; publicBookingNumber: string; paymentUrl: string; created: boolean; replacedBookingIds: number[] } | null;
  /** Hard problems (the reply is held when any remain). */
  problems: string[];
  /** Soft problems that remained after the one rewrite (the reply was still sent). */
  softProblems: string[];
  /** The updated memory: pass it back in with the next text. */
  memory: SalesAgentMemory;
  memoryReport: SalesAgentMemoryReport;
  steps: SalesAgentStep[];
  modelCalls: number;
  toolCalls: number;
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };
  /** Each Claude call's usage, in order (the comparison reports them; reasoning is included in output tokens). */
  callUsage: SalesAgentCallUsage[];
  ms: number;
}

export interface SalesAgentTurnInput {
  client: SalesAgentClient;
  context: SalesAgentContext;
  /** The conversation so far, oldest first; the last message is the customer's text being answered. With `memory`, only
   * our opening texts (before the customer's first text) and the last text are read from here. */
  history: SalesAgentMessage[];
  /** The memory returned with the previous reply (emptyMemory() for the first text). Without it, only texts are used. */
  memory?: SalesAgentMemory;
  /** Without memory only: amounts verified on earlier turns. */
  verifiedAmountsCents?: number[];
  /** Customer's name from our records or the lead, if known. */
  customerName?: string | null;
  effort?: SalesAgentEffort;
  model?: string;
  trace?: SalesAgentTrace;
}

/** The live client: fixed Anthropic address, the SDK's automatic retries off (same settings as the current AI). */
export function createSalesAgentClient(apiKey: string): SalesAgentClient {
  const sdk = new Anthropic({ apiKey, baseURL: "https://api.anthropic.com", maxRetries: 0 });
  return { create: params => sdk.messages.create(params) };
}

/** Customer texts become user turns, ours assistant turns; same-sender texts are joined. Claude's history must start
 * with the customer, so a conversation we opened starts with a short note saying so. */
export function conversationMessages(history: SalesAgentMessage[]): Anthropic.MessageParam[] {
  const messages: Anthropic.MessageParam[] = [];
  for (const message of history) {
    const text = message.text.trim();
    if (!text) continue;
    const role = message.from === "customer" ? "user" : "assistant";
    const last = messages[messages.length - 1];
    if (last && last.role === role) last.content = `${last.content as string}\n\n${text}`;
    else messages.push({ role, content: text });
  }
  if (messages[0]?.role === "assistant") messages.unshift({ role: "user", content: "[LeadFlow note: we texted this customer first; their reply follows.]" });
  if (!messages.length || messages[messages.length - 1].role !== "user") throw new Error("The last message must be the customer's.");
  return messages;
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTH_PATTERN = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";

/** Dollar amounts in a text, in cents ("$1,259" → 125900, "$45.50" → 4550). */
export function dollarAmountsCents(text: string): number[] {
  return Array.from(text.matchAll(/\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?/g),
    match => Number(match[1].replace(/,/g, "")) * 100 + (match[2] ? Number(match[2].padEnd(2, "0")) : 0));
}

/** A sentence that says the date has passed ("Dec 7 to 9 has already passed") is acknowledging it, not offering it. */
const ACKNOWLEDGES_PAST = /\b(?:has|have|had|is|are|was|were)\s+(?:already\s+|now\s+|since\s+)?(?:passed|gone by|over|behind us)\b|\balready (?:passed|gone)\b|\bin the past\b/i;

/** Dates written like "Tuesday, December 15" or "Dec 15th": past dates (within the last 60 days) and a weekday that
 * doesn't match the date. Today is taken in New York time. A past date in a sentence that says it has passed is allowed. */
export function dateProblems(text: string, nowMs: number): string[] {
  const today = upcomingCallDays(nowMs, 1)[0].date;
  const [year] = today.split("-").map(Number);
  const problems: string[] = [];
  const pattern = new RegExp(`(?:\\b(${WEEKDAYS.join("|")}|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)\\.?,?\\s+)?\\b${MONTH_PATTERN}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`, "gi");
  for (const match of Array.from(text.matchAll(pattern))) {
    const month = MONTHS.findIndex(name => name.startsWith(match[2].toLowerCase().slice(0, 3)));
    const day = Number(match[3]);
    if (month < 0 || day < 1 || day > 31) continue;
    const at = (y: number) => new Date(Date.UTC(y, month, day, 12));
    const todayAt = new Date(`${today}T12:00:00Z`).getTime();
    let date = at(year);
    const daysAgo = (todayAt - date.getTime()) / 86_400_000;
    if (daysAgo > 60) date = at(year + 1);
    else if (daysAgo > 0) {
      const at = match.index ?? 0, end = at + match[0].length;
      const before = Math.max(...[".", "!", "?", "\n"].map(mark => text.lastIndexOf(mark, at - 1)));
      const after = Math.min(...[".", "!", "?", "\n"].map(mark => { const i = text.indexOf(mark, end); return i < 0 ? text.length : i; }));
      if (!ACKNOWLEDGES_PAST.test(text.slice(before + 1, after))) problems.push(`"${match[0].trim()}" is in the past (today is ${today}).`);
      continue;
    }
    if (match[1]) {
      const said = WEEKDAYS.findIndex(name => name.startsWith(match[1].toLowerCase().slice(0, 3)));
      if (said !== date.getUTCDay()) problems.push(`"${match[0].trim()}": that date is a ${WEEKDAYS[date.getUTCDay()][0].toUpperCase()}${WEEKDAYS[date.getUTCDay()].slice(1)}. Check the calendar.`);
    }
  }
  return problems;
}

const BOOKED_CLAIMS = [
  /\b(you'?re|you are|you have been|you'?ve been|we'?ve got you|i'?ve got you|got you) (all )?(booked|scheduled|confirmed|reserved|down for)\b/i,
  /\b(i|we)('?ve| have)? (just )?(booked|scheduled|reserved|confirmed) (you|your|it|the|that)\b/i,
  /\b(booking|appointment|cleaning|visit|spot) (is|has been) (now )?(booked|confirmed|scheduled|reserved|locked in)\b/i,
  /\byou'?re all set for\b/i,
];
const AVAILABLE_CLAIMS = [
  /\b(we have|there'?s|we'?ve got|we do have) (an? )?(opening|openings|availability|spot|slot)s?\b/i,
  /\b(time|slot|day|date|window|morning|afternoon|that|(\d{1,2}(:\d{2})?\s?(am|pm))) (is|are) (wide )?(open|available|free)\b/i,
];

/** Actions the agent can never do or promise (owner, 2026-12-14): saving or holding details, contacting the team, escalating. */
const IMPOSSIBLE_ACTIONS = [
  /\b(?:i|we)(?:'ll| will)\s+(?:also\s+|just\s+|go ahead and\s+)?(?:pass|send|forward|share|flag|escalate|mention|relay)\b[^.!?\n]{0,50}?\b(?:team|office|manager|someone|along)\b/i,
  /\b(?:i|we)(?:'ll| will)\s+(?:also\s+|just\s+)?(?:check|ask|confirm|talk|speak)\s+with\s+(?:the|our|my)\s+(?:team|office|manager)\b/i,
  /\b(?:i|we)(?:'ll| will)\s+(?:also\s+)?(?:let|tell|have|get)\s+(?:the|our|my)\s+(?:team|office|manager)\b/i,
  /\b(?:i|we)(?:'ll| will)\s+(?:also\s+|just\s+)?(?:note|make a note|save|keep|hold|log|put|add|write|jot)\b[^.!?\n]{0,40}?\b(?:(?:your|the|these|those|all)\s+(?:details|info|information)|(?:in|to|on|into)\s+(?:the\s+|your\s+)?(?:notes?|file|booking notes)|(?:for|to)\s+(?:the|our)\s+(?:team|cleaners|crew)|handy|on file)\b/i,
  /\bescalat(?:e|ed|ing)\b/i,
];
/** Claims that something was done (or that the team will act) — true only after a verified recorded request. */
const CLAIMS_NEEDING_A_RECORD = [
  /\b(?:i'?ve|i have|we'?ve|we have)\s+(?:just\s+|already\s+|now\s+)?(?:sent|passed|forwarded|shared|submitted|recorded|saved|noted|logged|flagged|contacted|notified|told|let|reached out|put|added)\b[^.!?\n]{0,60}?\b(?:team|office|manager|request|details|info|information|notes?|someone)\b/i,
  /\b(?:request|details|info|information|notes?|preferences?)\s+(?:has|have|is|are|was|were)\s+(?:now\s+|already\s+)?(?:been\s+)?(?:sent|recorded|submitted|saved|noted|passed\s+(?:on|along|to)|forwarded|logged|on file)\b/i,
  /\b(?:the|our)\s+(?:team|office|manager)\s+(?:will|'ll|is going to)\s+(?:be\s+)?(?:reach|call|contact|get back|follow|check|look|review|confirm|text|send|email|be in touch|let you know|reply)\b/i,
  /\b(?:someone|a team member|a manager)\s+(?:will|'ll)\b/i,
  /\byou'?ll\s+(?:get|receive|hear)\b[^.!?\n]{0,30}?\b(?:text|email|call|confirmation|link|back)\b/i,
];

export interface CheckOptions {
  /** Amounts that are only in outdated quotes, with why (memory). */
  outdated?: ReadonlyMap<number, string>;
  /** A booking request was recorded (now or earlier): a verified result that supports "sent to the team" claims. */
  actionRecorded?: boolean;
  /** A booking was actually made in this conversation: saying it is booked is then true. */
  booked?: boolean;
}

/** The hard after-reply checks. Each problem is a plain sentence Claude can act on. */
export function checkReply(text: string, allowedAmountsCents: ReadonlySet<number>, nowMs: number, options: CheckOptions = {}): string[] {
  const problems: string[] = [];
  if (!text.trim()) return ["The reply is empty."];
  const unverified = Array.from(new Set(dollarAmountsCents(text).filter(cents => !allowedAmountsCents.has(cents))));
  const stale = unverified.filter(cents => options.outdated?.has(cents));
  const unknown = unverified.filter(cents => !options.outdated?.has(cents));
  const dollars = (c: number) => `$${(c / 100).toFixed(c % 100 ? 2 : 0)}`;
  if (unknown.length) problems.push(`These amounts don't match any current price from the tools: ${unknown.map(dollars).join(", ")}. Use get_price and quote its numbers exactly; never add or estimate.`);
  for (const cents of stale) problems.push(`${dollars(cents)} is from an OUTDATED quote (${options.outdated!.get(cents)}). Don't present it as a current price: use the current price from get_price.`);
  problems.push(...dateProblems(text, nowMs));
  if (!options.booked && BOOKED_CLAIMS.some(pattern => pattern.test(text))) problems.push("It says the cleaning is booked/confirmed/scheduled. You can't book; never say it's booked or confirmed.");
  if (AVAILABLE_CLAIMS.some(pattern => pattern.test(text))) problems.push("It says a time is open or available. You can't see availability: treat it as their preference.");
  const impossible = IMPOSSIBLE_ACTIONS.map(pattern => text.match(pattern)?.[0]).find(Boolean);
  if (impossible) problems.push(`"${impossible.trim()}": you can't save or hold details, contact or message the team, or escalate, so never say you did or will. Remove it; if they need a person, give our office phone number from the company facts.`);
  const claim = options.actionRecorded ? undefined : CLAIMS_NEEDING_A_RECORD.map(pattern => text.match(pattern)?.[0]).find(Boolean);
  if (claim) problems.push(`"${claim.trim()}": nothing has been recorded or sent to the team in this conversation (no prepare_booking result says recorded). Don't claim it; say only what has actually happened.`);
  if (/\*\*|^#{1,3} /m.test(text)) problems.push("It uses markdown (** or #). Text messages are plain text.");
  if (text.length > MAX_REPLY_CHARS) problems.push(`It is ${text.length} characters; keep it under ${MAX_REPLY_CHARS} (it's a text message).`);
  return problems;
}

// ── Soft checks (a rewrite is asked once; if they remain, the reply is still sent) ──
const ASKS_FOR: Record<DetailField, RegExp> = {
  service: /\b(?:standard|regular)\s+or\s+(?:a\s+)?deep\b|\bdeep\s+or\s+(?:a\s+)?(?:standard|regular)\b|\bwhat (?:type|kind) of (?:cleaning|clean|service)\b/i,
  bedrooms: /\bhow many (?:bed|bedroom)s?\b/i,
  bathrooms: /\bhow many (?:bath|bathroom)s?\b/i,
  condition: /\b1\s*(?:to|-|–)\s*10\b|\bout of 10\b|\bwhat condition\b|\bhow (?:clean|dirty|messy)\b/i,
  frequency: /\bhow often\b|\bone[- ]time or\b|\b(?:recurring|regular) or (?:a )?one\b/i,
  date: /\b(?:which|what)\s+(?:day|date)\b|\bwhat day works\b|\bwhen would you like\b/i,
  time: /\b(?:which|what)\s+(?:arrival\s+)?(?:window|time)\b|\bwhat time works\b|\bmorning or (?:the )?afternoon\b/i,
  address: /\b(?:your|the)\s+(?:full\s+|service\s+|home\s+)?address\b/i,
  name: /\b(?:your|the)\s+(?:full\s+|first and last\s+|last\s+)?name\b|\bwhat name\b|\bname (?:for|on|under) the booking\b/i,
};
/** The customer's latest text touches this detail: asking about it is clarification, not a repeat or a push. */
const CUSTOMER_MENTIONS: Record<DetailField, RegExp> = {
  service: /\b(?:deep|standard|regular|basic|move)\w*/i,
  bedrooms: /\d|\b(?:bed|bedroom|room|studio|basement|floor|level|apartment|house|whole|only|just)\w*/i,
  bathrooms: /\d|\b(?:bath|bathroom|half|toilet|powder)\w*/i,
  condition: /\b(?:dirty|messy|clean|condition|shape|pets?|dust|buildup|grime|\d+\s*(?:\/|out of)\s*10|[1-9]|10)\b/i,
  frequency: /\b(?:week|month|often|regular|recurring|one[- ]time|once|every)\w*/i,
  date: /\b(?:mon|tue|wed|thu|fri|sat|sun)\w*|\b(?:today|tomorrow|week|weekend|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*|\b(?:available|availability|when|date|day|schedule|open)\b|\d{1,2}\/\d{1,2}/i,
  time: /\b(?:morning|afternoon|evening|am|pm|noon|early|late|time|window|arrive|arrival)\b|\d{1,2}(?::\d{2})?\s*(?:am|pm)/i,
  address: /\b(?:address|street|st|ave|road|rd|lane|ln|drive|dr|city|zip|area|serve|cover|located|live|county|dc|md|va)\b|\d{5}/i,
  name: /\bname\b|\bi'?m [A-Z]|\bthis is [A-Z]/,
};
const CLARIFYING = /\b(?:just\s+)?to (?:confirm|clarify|make sure|double[- ]check)\b|\bdid you mean\b|\bdo you mean\b|\bjust checking\b|\bor (?:did|was|is|do) (?:you|it|that)\b|\bis (?:it|that) (?:still|right|correct)\b|\b(?:correct|right)\?|\bstill\b/i;
const BOOKING_DETAILS: DetailField[] = ["name", "address", "date", "time"];
/** Sentences that ask for something (a question, or "I'll need your…", "send me…"). */
const askingSentences = (reply: string) => reply.split(/(?<=[.!?])\s+|\n+/)
  .filter(sentence => /\?\s*\S{0,3}$/.test(sentence.trim()) || /\b(?:i'?ll (?:also |still )?need|we'?ll need|need (?:your|the)|send me|share|text me|let me know|please (?:send|share|text|confirm))\b/i.test(sentence));

/** Soft checks: pushing for booking details while the customer isn't ready (per the AI's own read), and re-asking for
 * a detail already known that hasn't changed. Legitimate clarification is allowed: the customer just mentioned it, the
 * detail changed or conflicts, or the question is framed as a confirmation. */
export function softProblems(reply: string, input: { intent: SalesIntent | null; customerText: string; known: Map<DetailField, Array<{ value: string; text: number }>> }): string[] {
  const problems: string[] = [];
  const asking = askingSentences(reply);
  const asked = (field: DetailField) => asking.find(sentence => ASKS_FOR[field].test(sentence) && !CLARIFYING.test(sentence));
  const flagged = new Set<DetailField>();
  if (input.intent && input.intent !== "ready_to_book") {
    const pushed = BOOKING_DETAILS.filter(field => asked(field) && !CUSTOMER_MENTIONS[field].test(input.customerText));
    if (pushed.length) {
      pushed.forEach(field => flagged.add(field));
      problems.push(`You read the customer as ${INTENT_LABELS[input.intent]}, not ready to book, but the reply asks for their ${pushed.join(", ")}. Answer what they asked and help them decide; at most, one light invitation to book whenever they're ready.`);
    }
  }
  for (const [field, values] of Array.from(input.known)) {
    if (flagged.has(field) || values.length !== 1 || !asked(field) || CUSTOMER_MENTIONS[field].test(input.customerText)) continue;
    problems.push(`It asks for the ${field} again, but you already have it (${values[0].value}, text ${values[0].text}) and it hasn't changed. Don't ask again; if something is genuinely unclear, say what you understood ("just to confirm, ...").`);
  }
  return problems;
}

/** A line that starts with the internal intent label ("Intent: considering"), whatever the label says. */
const INTENT_LINE = /^[ \t>*_`"'[(-]*intent[ \t*_`]*[:=–—-][ \t]*(.*)$/i;
/** A known label at the start of that line, so any reply text after it on the same line is kept. */
const KNOWN_LABEL = /^[*_`"'[( \t]*(question|exploring[ _-]prices|comparing[ _-]options|considering|ready[ _-]to[ _-]book)\b[*_`"'\])]*[ \t]*[.;,:)\]–—-]?[ \t]*/i;
/** The label anywhere else in the text ("Intent: considering." at the start of a sentence). */
const INTENT_INLINE = /\bintent\s*[:=]\s*(?:question|exploring[ _-]prices|comparing[ _-]options|considering|ready[ _-]to[ _-]book)\b[)\].,;:]?[ \t]*/gi;
const asIntent = (label: string): SalesIntent | null => {
  const value = label.trim().toLowerCase().replace(/[*_`"'.\])]+$/g, "").replace(/^[*_`"'[(]+/, "").trim().replace(/[\s-]+/g, "_");
  return isSalesIntent(value) ? value : null;
};

/** Reads the answer: the internal "Intent: …" line gives the AI's read and is removed, with any other trace of the label,
 * so it never reaches the customer. No label (or an unknown one): the intent is unknown and the text is the reply. An answer
 * written as {"intent","reply"} JSON is still read. */
export function readAnswer(raw: string): { reply: string; intent: SalesIntent | null } {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.reply === "string") return { reply: readAnswer(parsed.reply).reply, intent: isSalesIntent(parsed.intent) ? parsed.intent : null };
  } catch { /* not JSON */ }
  let intent: SalesIntent | null = null;
  const withoutLines = raw.split("\n").map(line => {
    const labelLine = INTENT_LINE.exec(line);
    if (!labelLine) return line;
    const known = KNOWN_LABEL.exec(labelLine[1]);
    if (!known) return ""; // an unknown label: drop the whole line
    intent ??= asIntent(known[1]);
    return labelLine[1].slice(known[0].length); // keep any reply text written after the label
  }).join("\n");
  const reply = withoutLines.replace(INTENT_INLINE, match => { intent ??= asIntent(match.replace(/^[^:=]*[:=]/, "")); return ""; });
  return { reply: reply.replace(/\n{3,}/g, "\n\n").trim(), intent };
}

/** The messages of one call, with a cache marker on the newest block (not stored: one moving marker, never accumulating).
 * With the instructions (2) and the earlier-texts marker, that is the API's maximum of 4 markers. */
export function withNewestCached(messages: Anthropic.MessageParam[]): Anthropic.MessageParam[] {
  const last = messages[messages.length - 1];
  if (!last) return messages;
  const blocks = (typeof last.content === "string" ? [{ type: "text", text: last.content }] : last.content.slice()) as Anthropic.ContentBlockParam[];
  const index = blocks.length - 1;
  if (index < 0 || !["text", "tool_result", "image", "document"].includes(blocks[index].type)) return messages;
  blocks[index] = { ...blocks[index], cache_control: { type: "ephemeral" } } as Anthropic.ContentBlockParam;
  return [...messages.slice(0, -1), { ...last, content: blocks } as Anthropic.MessageParam];
}

function textOf(message: Anthropic.Message): string {
  return message.content.filter((block): block is Anthropic.TextBlock => block.type === "text").map(block => block.text).join("\n").trim();
}

/** Writes one reply. Throws only when the model can't be reached at all (the caller records it as an error). */
export async function runSalesAgentTurn(input: SalesAgentTurnInput): Promise<SalesAgentReply> {
  const started = Date.now();
  const model = input.model ?? SALES_AGENT_MODEL;
  const steps: SalesAgentStep[] = [];
  const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const useMemory = input.memory !== undefined;
  const memory: SalesAgentMemory = structuredClone(input.memory ?? emptyMemory());
  const textNo = memory.turns.length + 1;
  const report: SalesAgentMemoryReport = { recordShown: useMemory && memory.turns.length > 0, earlierTexts: memory.turns.length,
    quotesKnown: memory.quotes.length, actionsKnown: memory.actions.length, newlyOutdated: [], duplicatesPrevented: [], repeatedLookups: [] };
  const customerText = input.history[input.history.length - 1]?.from === "customer" ? input.history[input.history.length - 1].text : "";
  // Amounts the customer said may be repeated back; ours must be current verified prices.
  const customerAmounts = new Set<number>();
  for (const message of input.history) if (message.from === "customer" || !useMemory) for (const cents of dollarAmountsCents(message.text)) customerAmounts.add(cents);
  for (const turn of memory.turns) for (const cents of dollarAmountsCents(turn.customer)) customerAmounts.add(cents);
  for (const cents of input.verifiedAmountsCents ?? []) memory.otherVerifiedCents.push(cents);
  let bookingProposal: Record<string, unknown> | null = null;
  let booked = null as SalesAgentBooking | null; // set inside writeReply (a closure), so not narrowed to null
  const callUsage: SalesAgentCallUsage[] = [];
  let modelCalls = 0;
  let toolCalls = 0;
  const trace = (kind: string, data: Record<string, unknown>) => { try { input.trace?.event(kind, data); } catch { /* never changes the outcome */ } };

  const today = upcomingCallDays(input.context.nowMs, 1)[0];
  const tools = SALES_AGENT_TOOLS as unknown as Anthropic.Tool[];
  // Given up front (lean design): the business facts (the same for everyone), then today's calendar and this customer's file
  // (read once per conversation). Both blocks are cached; the time of day goes with each new text (it changes every minute).
  const reference = salesReference();
  const customerFile = useMemory ? (memory.customerFile ??= await readCustomerFile(input.context.readers)) : await readCustomerFile(input.context.readers);
  const system: Anthropic.TextBlockParam[] = [
    { type: "text", text: `${SALES_AGENT_POLICY}\n\n${reference.text}`, cache_control: { type: "ephemeral" } },
    { type: "text", text: `Today is ${today.day} (${today.date}), New York time.${input.customerName ? ` The customer's name on file: ${input.customerName}.` : ""}${useMemory ? "" : ` Now: ${nowLabel(input.context.nowMs)}.`}`
      + `\n\n# Calendar\n${JSON.stringify(calendarReference(input.context.nowMs))}\n\n${customerFile.text}`, cache_control: { type: "ephemeral" } },
  ];
  let messages: Anthropic.MessageParam[];
  if (useMemory) {
    const firstCustomer = input.history.findIndex(m => m.from === "customer");
    const opening = input.history.slice(0, firstCustomer < 0 ? 0 : firstCustomer).map(m => m.text.trim()).filter(Boolean).join("\n\n");
    messages = opening ? [{ role: "user", content: "[LeadFlow note: we texted this customer first; their reply follows.]" }, { role: "assistant", content: opening }] : [];
    messages.push(...replayTurns(memory));
    // The conversation so far is cached (it only grows): the last earlier message carries the cache marker.
    const last = messages[messages.length - 1];
    if (last && typeof last.content === "string") messages[messages.length - 1] = { role: last.role, content: [{ type: "text", text: last.content, cache_control: { type: "ephemeral" } }] };
    if (!customerText.trim()) throw new Error("The last message must be the customer's.");
    messages.push({ role: "user", content: [{ type: "text", text: renderRecord(memory, textNo, nowLabel(input.context.nowMs)) }, { type: "text", text: customerText }] });
  } else {
    messages = conversationMessages(input.history);
  }
  const customerTexts = [...input.history.filter(m => m.from === "customer").map(m => m.text), ...memory.turns.map(t => t.customer), customerText];
  const context: SalesAgentContext = { ...input.context, customerTexts,
    actions: { recorded: (kind, key) => { const found = findRecordedAction(memory, kind, key); return found ? { text: found.text } : null; },
      bookingTokens: () => memory.actions.flatMap(action => action.booking ? [action.booking.token] : []) } };
  const exchange: Anthropic.MessageParam[] = [];
  trace("context", { model, effort: input.effort ?? "medium", historyMessages: input.history.length, systemChars: SALES_AGENT_POLICY.length,
    memory: { earlierTexts: memory.turns.length, quotes: memory.quotes.length, actions: memory.actions.length } });

  /** Runs the tool loop until Claude writes a reply (no more tool calls). */
  const writeReply = async (): Promise<{ reply: string; intent: SalesIntent | null }> => {
    for (let round = 0; ; round++) {
      // Past the limit a tool call is answered "limit reached" (the request itself doesn't change, so the cache holds).
      // Switching tools off changes the request and discards the conversation cache: only if Claude still asks after that.
      const overLimit = round >= MAX_TOOL_ROUNDS || toolCalls >= MAX_TOOL_CALLS;
      const toolsOff = round > MAX_TOOL_ROUNDS;
      const callStarted = Date.now();
      // No enforced answer format (2026-12-15): the reply is plain text with one internal "Intent:" line (readAnswer).
      const response = await input.client.create({
        model, max_tokens: MAX_TOKENS, system, tools, messages: withNewestCached(messages),
        output_config: { effort: input.effort ?? "medium" },
        ...(toolsOff ? { tool_choice: { type: "none" as const } } : {}),
      } as Anthropic.MessageCreateParamsNonStreaming);
      modelCalls++;
      callUsage.push({ inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens,
        cacheReadTokens: response.usage.cache_read_input_tokens ?? 0, cacheWriteTokens: response.usage.cache_creation_input_tokens ?? 0 });
      usage.inputTokens += response.usage.input_tokens;
      usage.outputTokens += response.usage.output_tokens;
      usage.cacheReadTokens += response.usage.cache_read_input_tokens ?? 0;
      usage.cacheWriteTokens += response.usage.cache_creation_input_tokens ?? 0;
      try { input.trace?.usage(model, response.usage); } catch { /* never changes the outcome */ }
      const calls = response.content.filter((block): block is Anthropic.ToolUseBlock => block.type === "tool_use");
      const detail = { round, stopReason: response.stop_reason, toolCalls: calls.map(call => call.name), ...callUsage[callUsage.length - 1] };
      steps.push({ kind: "model_call", ms: Date.now() - callStarted, detail });
      trace("model_call", detail);
      if (!calls.length || response.stop_reason !== "tool_use") {
        // A cut-off tool call is never answered, so it is left out of the history.
        const content = response.content.filter(block => block.type !== "tool_use");
        if (content.length) messages.push({ role: "assistant", content });
        return readAnswer(textOf(response));
      }
      messages.push({ role: "assistant", content: response.content });
      exchange.push({ role: "assistant", content: response.content.filter(block => block.type === "text" || block.type === "tool_use") as Anthropic.ContentBlockParam[] });

      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const call of calls) {
        const toolStarted = Date.now();
        if (overLimit || toolCalls >= MAX_TOOL_CALLS) {
          results.push({ type: "tool_result", tool_use_id: call.id, is_error: true, content: "Lookup limit reached for this reply. Write the reply now with what you have." });
          continue;
        }
        toolCalls++;
        const inputText = lookupInput(call.input);
        const earlier = memory.lookups.find(l => l.text < textNo && l.tool === call.name && (l.input === inputText || !["get_price", "prepare_booking"].includes(call.name)));
        memory.lookups.push({ text: textNo, tool: call.name, input: inputText, repeatOfText: earlier?.text ?? null });
        if (earlier) report.repeatedLookups.push(`${call.name} (done at text ${earlier.text})`);
        const result = await runSalesAgentTool(call.name, call.input, context);
        const raw = (call.input && typeof call.input === "object" ? call.input : {}) as Record<string, unknown>;
        if (["get_price", "prepare_booking"].includes(call.name) && result.quote) {
          recordDetails(memory, textNo, raw);
          const option = quoteOption(result.quote.input);
          memory.quotes.push({ text: textNo, option, label: optionLabel(option), firstCleaningCents: result.quote.firstCleaningCents, amountsCents: result.amountsCents, outdated: null });
          report.newlyOutdated.push(...markOutdatedQuotes(memory).map(q => `${q.label}: $${q.firstCleaningCents / 100} (text ${q.text}) — ${q.outdated}`));
        } else if (call.name === "prepare_booking") {
          recordDetails(memory, textNo, raw);
        } else {
          memory.otherVerifiedCents.push(...result.amountsCents);
        }
        if (result.action) {
          const before = latestRecordedAction(memory, result.action.kind);
          memory.actions.push({ kind: result.action.kind, key: result.action.key, text: textNo, status: result.action.status, summary: result.action.summary,
            replacesText: result.action.status === "recorded" && before && before.key !== result.action.key ? before.text : null,
            ...(result.action.booking ? { booking: result.action.booking } : {}) });
          if (result.action.status === "duplicate_prevented") report.duplicatesPrevented.push(`booking request (already recorded at text ${result.action.duplicateOfText})`);
        }
        if (result.proposal) bookingProposal = result.proposal;
        if (result.booking) booked = result.booking;
        results.push({ type: "tool_result", tool_use_id: call.id, content: JSON.stringify(result.output) });
        const toolDetail = { tool: call.name, input: call.input, output: result.output };
        steps.push({ kind: "tool_call", ms: Date.now() - toolStarted, detail: toolDetail });
        trace("tool_call", toolDetail);
      }
      messages.push({ role: "user", content: results });
      exchange.push({ role: "user", content: results });
    }
  };

  const check = (answer: { reply: string; intent: SalesIntent | null }) => {
    const allowed = currentAmounts(memory);
    customerAmounts.forEach(cents => allowed.add(cents));
    // The price list and the customer's own past prices were given up front: verified amounts.
    for (const cents of [...reference.amountsCents, ...customerFile.amountsCents]) allowed.add(cents);
    const outdated = new Map(Array.from(outdatedOnlyAmounts(memory)).filter(([cents]) => !allowed.has(cents)).map(([cents, quote]) => [cents, `${quote.label}, text ${quote.text}`]));
    const actionRecorded = memory.actions.some(action => action.status === "recorded");
    const hard = checkReply(answer.reply, allowed, input.context.nowMs, { outdated, actionRecorded, booked: memory.actions.some(action => action.booking) });
    const soft = useMemory ? softProblems(answer.reply, { intent: answer.intent, customerText, known: knownDetails(memory) }) : [];
    // Short, natural texts (owner, 2026-12-15): a text too long for a text message, or more than 3 texts, is asked once to be shorter.
    soft.push(...textShapeProblems(answer.reply));
    return { hard, soft, allowed };
  };

  let answer = await writeReply();
  // Booked on this text (owner-approved 2026-12-15): the reply is the existing approved confirmation with the payment link,
  // made only after the booking and its link were committed. Claude's own wording is not used, so it is not checked.
  if (booked) answer = { reply: booked.confirmationText, intent: answer.intent };
  let result = check(answer);
  if (booked) result = { ...result, hard: [], soft: [] };
  steps.push({ kind: "check", ms: 0, detail: { attempt: 1, problems: result.hard, softProblems: result.soft, ...(booked ? { bookedConfirmation: true } : {}) } });
  trace("validation", { attempt: 1, problems: result.hard, softProblems: result.soft });
  if (!booked && (result.hard.length || result.soft.length)) {
    // One chance to fix it. The note is ours, never shown to the customer.
    messages.push({ role: "user", content: `[LeadFlow check, not from the customer] Your reply was not sent:\n- ${[...result.hard, ...result.soft].join("\n- ")}\nWrite the reply to the customer again.` });
    answer = await writeReply();
    // The rewrite may book (prepare_booking): its confirmation is then the reply too.
    const bookedOnRewrite = booked as SalesAgentBooking | null;
    if (bookedOnRewrite) answer = { reply: bookedOnRewrite.confirmationText, intent: answer.intent };
    result = check(answer);
    if (bookedOnRewrite) result = { ...result, hard: [], soft: [] };
    steps.push({ kind: "check", ms: 0, detail: { attempt: 2, problems: result.hard, softProblems: result.soft } });
    trace("validation", { attempt: 2, problems: result.hard, softProblems: result.soft });
  }
  const outcome = result.hard.length ? "held" : "reply";
  memory.turns.push({ text: textNo, customer: customerText, reply: outcome === "reply" ? answer.reply : null, intent: answer.intent, exchange });
  trace("final_message", { outcome, text: answer.reply, intent: answer.intent, problems: result.hard, softProblems: result.soft, memory: report });
  return {
    outcome, text: answer.reply, intent: answer.intent, verifiedAmountsCents: Array.from(result.allowed).sort((a, b) => a - b), bookingProposal,
    booking: booked ? { bookingId: booked.bookingId, publicBookingNumber: booked.publicBookingNumber, paymentUrl: booked.paymentUrl, created: booked.created, replacedBookingIds: booked.replacedBookingIds } : null,
    problems: result.hard, softProblems: result.soft, memory, memoryReport: report, steps, modelCalls, toolCalls, usage, callUsage, ms: Date.now() - started,
  };
}
