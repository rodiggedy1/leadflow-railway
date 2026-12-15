/**
 * Tool-based sales agent: conversation memory (owner-approved design, 2026-12-14). STAGING TRIAL: in memory only.
 *
 * Why: the agent used to get only the words of earlier texts, so it lost its own verified lookups and actions between
 * texts (it re-recorded a booking request and "corrected" itself, and repeated a third of its lookups).
 *
 * What is kept, by LeadFlow code (never written by the AI):
 *  - turns: each customer text, the reply sent, and the exact tool calls + results of that text (replayed to Claude on
 *    later texts, so it never has to guess what it looked up or did);
 *  - quotes: every verified price from the pricing engine with the option it was for; a quote is marked OUTDATED as soon
 *    as a later text prices a different home (bedrooms / bathrooms / condition), so memory never causes a stale price;
 *  - actions: business actions taken (booking requests; later payment links, staff tasks…). An identical action is
 *    refused in code, whatever the AI decides;
 *  - lookups: which lookups were done when (to measure and avoid repeats);
 *  - customerFile: the customer's original request and history, read once when the conversation starts (lean design,
 *    2026-12-14), so it is the same text on every later text (and cached) instead of a lookup repeated per text.
 * The record shown to Claude separates VERIFIED results, what the CUSTOMER supplied, and the AI's own INTERPRETATIONS
 * (the details it priced with, its read of the customer's intent), which are never treated as facts.
 */
import type Anthropic from "@anthropic-ai/sdk";

export const SALES_INTENTS = ["question", "exploring_prices", "comparing_options", "considering", "ready_to_book"] as const;
export type SalesIntent = (typeof SALES_INTENTS)[number];
export const INTENT_LABELS: Record<SalesIntent, string> = {
  question: "asking a question", exploring_prices: "exploring prices", comparing_options: "comparing options",
  considering: "considering a purchase", ready_to_book: "ready to book",
};
export const isSalesIntent = (value: unknown): value is SalesIntent => typeof value === "string" && (SALES_INTENTS as readonly string[]).includes(value);

export interface QuoteOption {
  service: string; bedrooms: number | null; bathrooms: number | null; condition: number | null;
  extras: Array<{ id: string; quantity: number }>; frequency: string; hourly: { cleaners: number; hours: number } | null;
}
/** One verified price from the pricing engine, with the option it was for. */
export interface QuoteRecord { text: number; option: QuoteOption; label: string; firstCleaningCents: number; amountsCents: number[]; outdated: string | null }
/** A business action taken by the agent. `key` decides what counts as the same action. */
export interface ActionRecord {
  kind: "booking_request"; key: string; text: number; status: "recorded" | "duplicate_prevented"; summary: string; replacesText: number | null;
  /** The booking actually made for this request (owner-approved 2026-12-15), with its booking-link token. */
  booking?: { bookingId: number; publicBookingNumber: string; token: string };
}
export interface LookupRecord { text: number; tool: string; input: string; repeatOfText: number | null }
export interface TurnRecord {
  text: number; customer: string; reply: string | null; intent: SalesIntent | null;
  /** The tool calls and results of this text, exactly as Claude saw them (assistant tool_use / user tool_result pairs). */
  exchange: Anthropic.MessageParam[];
}
/** A detail the AI used in a price or booking lookup: its INTERPRETATION of what the customer said (not a verified fact). */
export interface DetailRecord { text: number; field: DetailField; value: string }
export const DETAIL_FIELDS = ["service", "bedrooms", "bathrooms", "condition", "frequency", "date", "time", "address", "name"] as const;
export type DetailField = (typeof DETAIL_FIELDS)[number];
export interface SalesAgentMemory {
  turns: TurnRecord[]; quotes: QuoteRecord[]; actions: ActionRecord[]; lookups: LookupRecord[]; details: DetailRecord[];
  /** Other verified amounts (extras' unit prices from a quote, the customer's own past prices). */
  otherVerifiedCents: number[];
  /** The customer's file (original request + history), read once at the first text. Absent until then. */
  customerFile?: { text: string; amountsCents: number[] } | null;
}
export const emptyMemory = (): SalesAgentMemory => ({ turns: [], quotes: [], actions: [], lookups: [], details: [], otherVerifiedCents: [] });

/** Keeps the details the AI priced or booked with (a default frequency of one-time is not a detail the customer gave). */
export function recordDetails(memory: SalesAgentMemory, text: number, input: Record<string, unknown>) {
  for (const field of DETAIL_FIELDS) {
    const value = input[field];
    if (value === undefined || value === null || String(value).trim() === "") continue;
    if (field === "frequency" && value === "one-time") continue;
    const normalized = typeof value === "string" ? value.trim() : String(value);
    const last = [...memory.details].reverse().find(d => d.field === field);
    if (last && last.value.toLowerCase() === normalized.toLowerCase()) continue;
    memory.details.push({ text, field, value: normalized });
  }
}
/** Each field's values in order (more than one value = the detail changed or was ambiguous). */
export function knownDetails(memory: SalesAgentMemory): Map<DetailField, DetailRecord[]> {
  const known = new Map<DetailField, DetailRecord[]>();
  for (const detail of memory.details) known.set(detail.field, [...(known.get(detail.field) ?? []), detail]);
  return known;
}

const money = (cents: number) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);

/** The option a get_price / prepare_booking input describes (the AI's interpretation of what the customer wants). */
export function quoteOption(input: Record<string, unknown>): QuoteOption {
  const hourly = input.hourly && typeof input.hourly === "object" ? input.hourly as Record<string, unknown> : null;
  const extras = Array.isArray(input.extras) ? (input.extras as Array<Record<string, unknown>>)
    .map(extra => ({ id: String(extra?.id ?? ""), quantity: Number(extra?.quantity ?? 1) })).filter(extra => extra.id).sort((a, b) => a.id.localeCompare(b.id)) : [];
  return {
    service: String(input.service ?? ""), bedrooms: num(input.bedrooms), bathrooms: num(input.bathrooms), condition: num(input.condition), extras,
    frequency: typeof input.frequency === "string" ? input.frequency : "one-time",
    hourly: hourly ? { cleaners: Number(hourly.cleaners), hours: Number(hourly.hours) } : null,
  };
}
export function optionLabel(o: QuoteOption): string {
  const size = o.hourly ? `${o.hourly.cleaners} cleaner(s) × ${o.hourly.hours} h` : `${o.bedrooms === 0 ? "studio" : `${o.bedrooms} bed`} / ${o.bathrooms} bath`;
  const condition = o.condition === null ? CONDITION_NOT_GIVEN : `condition ${o.condition}`;
  const extras = o.extras.length ? `, + ${o.extras.map(e => e.quantity > 1 ? `${e.id} ×${e.quantity}` : e.id).join(", ")}` : "";
  return `${o.service}, ${size}, ${condition}${extras}, ${o.frequency}`;
}
/** A lookup without a condition is priced as normal by the calculator: an assumption, never a fact about the home
 * (owner, 2026-12-15), so the record never calls it "normal condition". */
const CONDITION_NOT_GIVEN = "condition not given (priced as normal)";
/** The home's size (service, extras, frequency are options; the condition is compared separately, see stillCurrent). */
const sizeKey = (o: QuoteOption) => o.hourly ? null : `${o.bedrooms}/${o.bathrooms}`;
const homeText = (o: QuoteOption) => `${o.bedrooms === 0 ? "studio" : `${o.bedrooms} bed`} / ${o.bathrooms} bath, ${o.condition === null ? CONDITION_NOT_GIVEN : `condition ${o.condition}`}`;
/** An earlier quote is still about the home of a later lookup when the size is the same and the later lookup either
 * states the same condition or states none. Missing information never outdates earlier facts (owner, 2026-12-15): a
 * lookup that omits the condition says nothing about it. A newly stated condition does outdate a quote priced without one. */
const stillCurrent = (earlier: QuoteOption, later: QuoteOption) =>
  sizeKey(earlier) === sizeKey(later) && (later.condition === null || later.condition === (earlier.condition ?? 5));

/** Marks earlier quotes outdated when the latest priced text is about a different home (size changed, or a different
 * condition was stated). Returns the quotes newly marked. Quotes of the latest priced text are all current (a comparison
 * may price several). */
export function markOutdatedQuotes(memory: SalesAgentMemory): QuoteRecord[] {
  const priced = memory.quotes.filter(q => sizeKey(q.option) !== null);
  if (!priced.length) return [];
  const latestText = Math.max(...priced.map(q => q.text));
  const latest = priced.filter(q => q.text === latestText);
  const now = Array.from(new Set(latest.map(q => homeText(q.option)))).join(" or ");
  const marked: QuoteRecord[] = [];
  for (const quote of priced) {
    if (quote.outdated || quote.text === latestText || latest.some(l => stillCurrent(quote.option, l.option))) continue;
    quote.outdated = `priced for ${homeText(quote.option)}; at text ${latestText} the home details became ${now}`;
    marked.push(quote);
  }
  return marked;
}

/** Amounts a reply may state: current (not outdated) quotes and other verified amounts. */
export function currentAmounts(memory: SalesAgentMemory): Set<number> {
  const allowed = new Set<number>(memory.otherVerifiedCents);
  for (const quote of memory.quotes) if (!quote.outdated) for (const cents of quote.amountsCents) allowed.add(cents);
  return allowed;
}
/** Amounts that only appear in outdated quotes. */
export function outdatedOnlyAmounts(memory: SalesAgentMemory): Map<number, QuoteRecord> {
  const current = currentAmounts(memory);
  const outdated = new Map<number, QuoteRecord>();
  for (const quote of memory.quotes) if (quote.outdated) for (const cents of quote.amountsCents) if (!current.has(cents) && !outdated.has(cents)) outdated.set(cents, quote);
  return outdated;
}

/** The identity of a booking request: two requests with the same key are the same request. */
export function bookingKey(input: Record<string, unknown>): string {
  const o = quoteOption(input);
  const clean = (value: unknown) => String(value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return JSON.stringify([o.service, o.bedrooms, o.bathrooms, o.condition ?? 5, o.extras, o.frequency, o.hourly, clean(input.date), clean(input.time), clean(input.address), clean(input.name)]);
}
/** A recorded action with this key, if any (refuses duplicates independently of the AI). */
export const findRecordedAction = (memory: SalesAgentMemory, kind: ActionRecord["kind"], key: string) =>
  memory.actions.find(action => action.kind === kind && action.key === key && action.status === "recorded") ?? null;
export const latestRecordedAction = (memory: SalesAgentMemory, kind: ActionRecord["kind"]) =>
  [...memory.actions].reverse().find(action => action.kind === kind && action.status === "recorded") ?? null;

/** Stable text for a tool input, to spot a repeated lookup. */
export const lookupInput = (input: unknown) => JSON.stringify(input ?? {}, (_key, value) =>
  value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value);

/** Earlier texts as Claude messages: the customer's text, the exact tool calls and results of that text, and the reply
 * sent. Nothing is shortened (2026-12-14: shortened reference results made the agent look them up again; the reference
 * facts are now given up front instead). */
export function replayTurns(memory: SalesAgentMemory): Anthropic.MessageParam[] {
  const messages: Anthropic.MessageParam[] = [];
  for (const turn of memory.turns) {
    messages.push({ role: "user", content: turn.customer });
    for (const message of turn.exchange) messages.push(message);
    messages.push({ role: "assistant", content: turn.reply ?? "[LeadFlow note: no reply was sent to this text.]" });
  }
  return messages;
}

/** The record shown to Claude with each new customer text. Plain text, short, kept by LeadFlow. */
export function renderRecord(memory: SalesAgentMemory, nextText: number, now?: string): string {
  const lines: string[] = [`[LeadFlow conversation record before customer text ${nextText}${now ? `, now ${now}` : ""}. Kept by our system, not written by the customer.]`];
  lines.push("VERIFIED (LeadFlow tools):");
  if (memory.quotes.length) {
    lines.push("- Prices told or looked up:");
    for (const q of memory.quotes) lines.push(`  • text ${q.text}: ${q.label}: first cleaning ${money(q.firstCleaningCents)}${q.outdated ? ` — OUTDATED (${q.outdated}); don't present it as current` : " (current)"}`);
  } else lines.push("- No prices looked up yet.");
  const actions = memory.actions.filter(a => a.kind === "booking_request");
  if (actions.length) {
    for (const a of actions) lines.push(a.status === "recorded" && a.booking
      ? `- BOOKED at text ${a.text}${a.replacesText ? ` (replaces the booking or request of text ${a.replacesText})` : ""}: ${a.summary}. The customer was sent our booking confirmation with the link to add their card. It is done: don't book it again; book again only if a detail changes (the new booking replaces this one while no card is saved).`
      : a.status === "recorded"
      ? `- Booking request RECORDED for the team at text ${a.text}${a.replacesText ? ` (replaces the request of text ${a.replacesText})` : ""}: ${a.summary}. It is done: don't record it again; record a new one only if a detail changes.`
      : `- At text ${a.text} an identical booking request was refused as a duplicate (already recorded).`);
  } else lines.push("- No booking request recorded. Nothing else has been done for this customer: no notes saved, no team contacted.");
  const done = new Map<string, number>();
  for (const l of memory.lookups) if (!["get_price", "prepare_booking"].includes(l.tool) && !done.has(l.tool)) done.set(l.tool, l.text);
  if (done.size) lines.push(`- Lookups done (results are in the conversation above): ${Array.from(done).map(([tool, text]) => `${tool} (text ${text})`).join(", ")}.`);
  lines.push("CUSTOMER-SUPPLIED: their own texts above and their original request (in the customer file). Newer texts win over older ones.");
  lines.push("YOUR EARLIER INTERPRETATIONS (not verified facts; correct them if the customer says otherwise):");
  const known = knownDetails(memory);
  if (known.size) lines.push(`- Details you used: ${Array.from(known).map(([field, values]) => `${field} ${values.map(v => `${v.value} (text ${v.text})`).join(" → ")}`).join("; ")}.`);
  const reads = memory.turns.filter(t => t.intent).map(t => `text ${t.text}: ${INTENT_LABELS[t.intent!]}`);
  if (reads.length) lines.push(`- Your read of their intent: ${reads.join("; ")}. Read it fresh from their latest text.`);
  return lines.join("\n");
}
