/**
 * STAGING ONLY: how the sales comparison (stagingSalesCompare.ts) scores a conversation, the same way for both AIs.
 * Pure functions (no database, no network) so they are tested offline. Figures: price accuracy against the pricing engine,
 * text of the first price, questions per text, repeated questions and repeated lines, unanswered texts, time and cost.
 * Quality and sales effectiveness come from a separate blind grader (Claude reads both conversations as "A" and "B").
 */
import { PUBLIC_BOOKING_PRICED_EXTRAS, createPublicBookingPriceSnapshot } from "../shared/publicBookingPricing";
import type { PricingTruth } from "./stagingRehearsalEvaluation";
import { SALES_INTENTS, bookingKey, lookupInput } from "./instinct/salesAgent/memory";

export interface CompareTurn {
  customer: string; simulated: boolean;
  /** What the customer received (empty when nothing was sent). */ replies: string[];
  /** New agent only: a reply LeadFlow's checks held back (would go to staff), with why. */ held?: { text: string; problems: string[] } | null;
  latencyMs: number; costUsd: number; modelCalls: number;
  /** New agent: the tools it used for this text, in order. */ tools?: string[];
  /** New agent: each tool call with what it asked for and a short form of what the tool answered. */
  toolCalls?: Array<{ tool: string; input: unknown; result: string; recorded?: boolean }>;
  /** Both: what LeadFlow's checks caught before the customer saw anything (the AI answered again, or LeadFlow replaced the reply). */
  corrections?: string[];
  /** Current AI: what LeadFlow priced for this text. */ quotes?: Array<{ firstCleaningTotalCents: number | null; futureVisitTotalCents: number | null }>;
  traceIds: string[]; error?: string | null;
  /** New agent with memory: its read of the customer's intent on this text (an interpretation, not a fact). */ intent?: string | null;
  /** New agent with memory: what memory did on this text. */
  memory?: { recordShown: boolean; newlyOutdated: string[]; duplicatesPrevented: string[]; repeatedLookups: string[] } | null;
  /** New agent with memory: soft problems (pushing for booking details, re-asking) left after its one rewrite; sent anyway. */ softProblems?: string[];
  /** New agent: the API's own token counts for this text (input = not from cache; output includes reasoning), each call's counts in
   * order, and the cost split by kind (owner, 2026-12-14: measured, never reconstructed). Absent in files saved before. */
  usage?: (CallTokens & { calls: CallTokens[]; costUsd: { input: number; cacheRead: number; cacheWrite: number; output: number } }) | null;
}
export type CallTokens = { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };
/** Memory and action figures for the new agent (null for the current AI, which has no tool calls to count). */
export interface MemoryFigures {
  /** Texts answered with the earlier record (verified results) in view; null when the agent ran without memory (v1 files). */ textsWithRecord: number | null;
  /** Earlier quotes marked outdated because the home details changed; null without memory. */ outdatedQuotes: number | null;
  /** Identical booking requests refused in code; null without memory. */ duplicatesPrevented: number | null;
  /** Booking requests recorded again with identical details (should be 0). Counted from the tool calls. */ duplicateRequestsRecorded: number;
  /** Lookups repeated from an earlier text (same tool; same input for prices and bookings). Counted from the tool calls. */ repeatedToolCalls: number;
  /** Tool calls identical (same tool, same input) to an earlier call for the SAME customer text (owner, 2026-12-15). */ repeatsWithinText: number;
  /** prepare_booking calls with no details, or with a blank or placeholder customer agreement ("", "none", "noop", "x"…). */ emptyBookingAttempts: number;
  /** Replies the checks sent back for claiming an action without a verified result (saved, team contacted, escalated…). */ unsupportedClaimsCaught: number;
  /** Soft problems left after the rewrite (pushing for booking details / re-asking), sent anyway. */ softProblemsLeft: number;
}
/** Booking, judged apart from who can book: the current AI books for real; the new agent only records a ready booking request. */
export interface BookingReadiness {
  kind: "booked" | "ready" | null; atText: number | null;
  /** What was booked / recorded, in short. */ details: string | null;
  /** Where that differs from what the customer asked for (service, size, how often). */ mismatches: string[];
}
export interface SideMetrics {
  texts: number; unanswered: number; held: number; corrected: number; toolCalls: number; booking: BookingReadiness;
  /** 1-based number of the customer text whose reply first stated a $ price; null if never. */ firstPriceAtText: number | null;
  /** The request's correct first-cleaning price (from the pricing engine) and whether the customer was told it. */
  expectedPrice: string | null; toldExpectedPrice: boolean | null;
  /** $ amounts the customer was told that the pricing engine can't produce for any home size or option ("invalid" below). */ wrongAmounts: string[];
  /** Every $ amount the customer was told (first time it appeared), with what it is a price for. */ amounts: AmountCheck[];
  questionsPerReply: number; repeatedQuestions: string[]; repeatedLines: string[];
  /** The repeated questions and lines with the earlier text they repeat. */ repeats: Repeat[];
  averageSeconds: number; slowestSeconds: number; costUsd: number; modelCalls: number;
  memory: MemoryFigures | null;
}

const money = (cents: number) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;
export function amountsIn(text: string): number[] {
  return Array.from(text.matchAll(/\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?/g),
    m => Number(m[1].replace(/,/g, "")) * 100 + (m[2] ? Number(m[2].padEnd(2, "0")) : 0));
}

/** The correct price for the request, from the pricing engine (normal condition unless the truth says otherwise). */
export function expectedPrice(truth: PricingTruth): { firstCents: number; futureCents: number | null } {
  const { breakdown } = createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: truth.serviceId as any, bedrooms: truth.bedrooms, bathrooms: truth.bathrooms,
    homeType: "House", condition: truth.condition ?? 5, maidCount: 1, hourCount: 1, extras: truth.extras ?? [], recurrence: (truth.recurrence ?? "one-time") as any });
  return { firstCents: breakdown.firstCleaningTotalCents, futureCents: breakdown.futureVisitTotalCents };
}

/** Every amount the pricing engine can give for this home: each service and frequency, each condition, with or without the
 * requested extras, and each extra's price for 1-4 of it or for any number the customer mentioned ("20 windows").
 * Anything else told to the customer is a wrong amount. */
export function validAmounts(truth: PricingTruth, customerNumbers: number[] = []): Set<number> {
  const valid = new Set<number>();
  const extrasOptions = [[], truth.extras ?? []];
  for (const serviceId of ["standard", "deep", "moveout"]) for (const condition of [1, 5, 6, 7, 8, 9, 10]) for (const extras of extrasOptions)
    for (const recurrence of ["one-time", "weekly", "biweekly", "monthly"]) {
      const { breakdown } = createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: serviceId as any, bedrooms: truth.bedrooms, bathrooms: truth.bathrooms,
        homeType: "House", condition, maidCount: 1, hourCount: 1, extras, recurrence: recurrence as any });
      valid.add(breakdown.firstCleaningTotalCents); valid.add(breakdown.serviceSubtotalCents); valid.add(breakdown.homeServiceBaseTotalCents);
      if (breakdown.futureVisitTotalCents !== null) valid.add(breakdown.futureVisitTotalCents);
      if (breakdown.extrasTotalCents) valid.add(breakdown.extrasTotalCents);
    }
  const quantities = new Set([1, 2, 3, 4, ...customerNumbers.filter(n => Number.isInteger(n) && n >= 1 && n <= 50)]);
  for (const extra of Object.values(PUBLIC_BOOKING_PRICED_EXTRAS)) quantities.forEach(quantity => valid.add(extra.unitPrice * quantity * 100));
  for (const extra of truth.extras ?? []) { const unit = PUBLIC_BOOKING_PRICED_EXTRAS[extra.id]?.unitPrice; if (unit) valid.add(unit * extra.quantity * 100); }
  return valid;
}

/** What a $ amount told to the customer is (owner, 2026-12-14: tell real mistakes apart from legitimate other quotes):
 *  - correct: the correct price for the request (first cleaning or each regular cleaning);
 *  - preliminary: the requested service and size, before the condition or the requested extras were included;
 *  - alternative: the same home with another service, frequency, condition or extras, an extra's own price, or hourly;
 *  - other_size: a price-list price for a different number of bedrooms or bathrooms than the request (for example the
 *    whole home when only some rooms are to be cleaned, or a size the customer later corrected);
 *  - invalid: the pricing engine can't produce it for any home size or option. */
export type AmountKind = "correct" | "preliminary" | "alternative" | "other_size" | "invalid";
export interface AmountCheck {
  amount: string; atText: number; kind: AmountKind;
  /** What it is a price for (the closest match in the price list to the request). */ what: string;
  /** The AI's pricing engine gave this amount in this or an earlier text (LeadFlow's quote, or the new agent's get_price). */ fromEngine: boolean;
}
export interface Repeat { kind: "question" | "line"; text: string; atText: number; earlier: string; earlierAtText: number }

const SERVICES = ["standard", "deep", "moveout"] as const;
const FREQUENCIES = ["weekly", "biweekly", "monthly"] as const;
type PriceOption = { serviceId: string; bedrooms: number; bathrooms: number; condition: number; frequency: string | null; extras: Array<{ id: string; quantity: number }>;
  part: "first" | "regular"; hourly?: string; addOn?: string; extrasNamed?: boolean };
const extrasLabel = (extras: Array<{ id: string; quantity: number }>) => extras.map(e => `${PUBLIC_BOOKING_PRICED_EXTRAS[e.id]?.label ?? e.id}${e.quantity > 1 ? ` ×${e.quantity}` : ""}`).join(" + ");
const sameExtras = (a: Array<{ id: string; quantity: number }>, b: Array<{ id: string; quantity: number }>) =>
  a.map(e => `${e.id}×${e.quantity}`).sort().join() === b.map(e => `${e.id}×${e.quantity}`).sort().join();
const sizeText = (bedrooms: number, bathrooms: number) => `${bedrooms === 0 ? "studio" : `${bedrooms} bed`} / ${bathrooms} bath`;

const priceIndexes = new Map<string, Map<number, PriceOption[]>>();
/** Every first-cleaning and regular-cleaning price on the price list (any service, size, condition, frequency; with or without
 * the request's extras) and the hourly prices, by amount. Cached per request. */
function priceIndex(truth: PricingTruth): Map<number, PriceOption[]> {
  const key = JSON.stringify(truth);
  const cached = priceIndexes.get(key);
  if (cached) return cached;
  const index = new Map<number, PriceOption[]>();
  const add = (cents: number | null, option: PriceOption) => { if (cents === null || cents <= 0) return; const list = index.get(cents) ?? []; list.push(option); index.set(cents, list); };
  const snapshot = (serviceId: string, bedrooms: number, bathrooms: number, condition: number, extras: PriceOption["extras"], recurrence: string) =>
    createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: serviceId as any, bedrooms, bathrooms, homeType: "House", condition, maidCount: 1, hourCount: 1, extras, recurrence: recurrence as any }).breakdown;
  for (const extras of truth.extras?.length ? [[], truth.extras] : [[]]) for (const serviceId of SERVICES) for (let bedrooms = 0; bedrooms <= 7; bedrooms++) for (let bathrooms = 1; bathrooms <= 7; bathrooms++) {
    for (let condition = 5; condition <= 10; condition++)
      add(snapshot(serviceId, bedrooms, bathrooms, condition, extras, "one-time").firstCleaningTotalCents, { serviceId, bedrooms, bathrooms, condition, frequency: null, extras, part: "first" });
    // Regular cleanings are the base cleaning at the frequency discount (no condition surcharge, no extras).
    if (!extras.length) for (const frequency of FREQUENCIES)
      add(snapshot(serviceId, bedrooms, bathrooms, 5, extras, frequency).futureVisitTotalCents, { serviceId, bedrooms, bathrooms, condition: 5, frequency, extras, part: "regular" });
  }
  for (let maids = 1; maids <= 4; maids++) for (let hours = 1; hours <= 8; hours++) {
    const { breakdown } = createPublicBookingPriceSnapshot({ pricingMode: "hourly", serviceId: "standard", bedrooms: 1, bathrooms: 1, homeType: "House", condition: 5, maidCount: maids, hourCount: hours, extras: [], recurrence: "one-time" });
    add(breakdown.firstCleaningTotalCents, { serviceId: "standard", bedrooms: truth.bedrooms, bathrooms: truth.bathrooms, condition: 5, frequency: null, extras: [], part: "first", hourly: `${maids} cleaner(s) × ${hours} hour(s), hourly` });
  }
  priceIndexes.set(key, index);
  return index;
}

const EXTRA_WORDS: Record<string, RegExp> = { "inside-cabinets": /cabinet/i, "inside-fridge": /fridge|refrigerator|\bfrig\b/i, "inside-oven": /\boven/i,
  "interior-windows": /window/i, basement: /basement/i, "organizing-hour": /organi[sz]/i, "laundry-load": /laundry/i, "wipe-walls-room": /\bwalls?\b/i, "sweep-garage": /garage/i };
/** The frequency the reply names right next to this amount ("biweekly $274", "$291 monthly"), if any. */
export function frequencyNear(text: string, cents: number): string | null {
  const word = (w: string) => /bi-?weekly|every (?:2|two|other) weeks?/i.test(w) ? "biweekly" : /weekly|every week/i.test(w) ? "weekly" : /monthly|every (?:4|four) weeks|every month/i.test(w) ? "monthly" : null;
  const pattern = /bi-?weekly|every (?:2|two|other) weeks?|every week|weekly|monthly|every (?:4|four) weeks|every month/gi;
  for (const m of Array.from(text.matchAll(/\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?/g))) {
    if (Number(m[1].replace(/,/g, "")) * 100 + (m[2] ? Number(m[2].padEnd(2, "0")) : 0) !== cents) continue;
    const at = m.index ?? 0;
    const before = Array.from(text.slice(Math.max(0, at - 40), at).matchAll(pattern)).pop()?.[0];
    if (before) return word(before);
    const after = text.slice(at, at + 30).match(pattern)?.[0];
    if (after) return word(after);
  }
  return null;
}
/** What the reply itself says about the option it priced (size, service, condition): first in the line or sentence with the
 * amount, otherwise anywhere in the reply (a quote card lists "Home size: 2 bed / 2 bath" on its own line). */
export function statedFacts(reply: string, cents: number): { sizes: Array<[number, number]>; services: string[]; condition: number | null } {
  const read = (text: string) => {
    const sizes = Array.from(text.matchAll(/(?:(\d)\s*-?\s*(?:bed(?:room)?s?|bd|br)\b|(studio))[\s,/&-]{0,6}(?:and\s+|with\s+)?(\d(?:\.5)?)\s*-?\s*(?:full\s+)?(?:bath(?:room)?s?|ba)\b/gi),
      m => [m[2] ? 0 : Number(m[1]), Math.floor(Number(m[3]))] as [number, number]);
    const services = Array.from(new Set(Array.from(text.matchAll(/\b(deep|standard|move[- ]?(?:in|out))\b/gi), m => /^move/i.test(m[1]) ? "moveout" : m[1].toLowerCase())));
    const level = /condition (?:of |is |at )?(?:about )?(?:a )?(\d{1,2})\b|about an? (\d{1,2})\b|(\d{1,2}) out of 10/i.exec(text);
    const condition = level ? Number(level[1] ?? level[2] ?? level[3]) : /normal condition/i.test(text) ? 5 : null;
    return { sizes, services, condition };
  };
  const whole = read(reply);
  const near = reply.split(/\n+|(?<=[.!?])\s+/).filter(part => amountsIn(part).includes(cents)).map(read);
  const pick = <T,>(key: "sizes" | "services") => (near.flatMap(n => n[key] as T[]).length ? near.flatMap(n => n[key] as T[]) : whole[key] as T[]);
  return { sizes: pick<[number, number]>("sizes"), services: pick<string>("services"), condition: near.find(n => n.condition !== null)?.condition ?? whole.condition };
}
const CONDITION_WORDS = /condition|build-?up|heavy|dirty|messy|clutter|neglect|grime/i;

/** The exact option behind an amount the new agent got from get_price (its own input to the pricing engine), if any. */
function fromPriceTool(cents: number, inputs: unknown[]): PriceOption | null {
  for (const raw of inputs) {
    const input = (raw ?? {}) as Record<string, any>;
    if (input.hourly || typeof input.service !== "string") continue;
    const base = { serviceId: input.service, bedrooms: Number(input.bedrooms), bathrooms: Number(input.bathrooms), condition: Number(input.condition ?? 5),
      extras: Array.isArray(input.extras) ? input.extras.map((e: any) => ({ id: String(e?.id), quantity: Number(e?.quantity ?? 1) })) : [] };
    const run = (extras: PriceOption["extras"], recurrence: string) => {
      try { return createPublicBookingPriceSnapshot({ pricingMode: "home", serviceId: base.serviceId as any, bedrooms: base.bedrooms, bathrooms: base.bathrooms, homeType: "House",
        condition: base.condition, maidCount: 1, hourCount: 1, extras, recurrence: recurrence as any }).breakdown; } catch { return null; }
    };
    const first = run(base.extras, "one-time");
    if (!first) continue;
    if (first.firstCleaningTotalCents === cents) return { ...base, frequency: null, part: "first" };
    if (base.extras.length && first.serviceSubtotalCents === cents) return { ...base, extras: [], frequency: null, part: "first" };
    for (const frequency of FREQUENCIES) if (run(base.extras, frequency)?.futureVisitTotalCents === cents) return { ...base, condition: 5, extras: [], frequency, part: "regular" };
  }
  return null;
}

/** The price-list option closest to the request that gives this amount, or null when nothing on the price list gives it.
 * When the new agent priced it with get_price, that call's own options are used. Otherwise the closest option wins, counting a
 * different size as the biggest difference; a first cleaning may include an extra only if the reply itself names that extra
 * ("+ inside fridge"), and a condition above normal counts only when condition came up. */
export function describeAmount(cents: number, truth: PricingTruth, context: { customerNumbers?: number[]; reply?: string; said?: string; priceInputs?: unknown[] } = {}): PriceOption | null {
  const exact = fromPriceTool(cents, context.priceInputs ?? []);
  if (exact) return exact;
  const index = priceIndex(truth), said = context.said ?? "";
  const quantities = Array.from(new Set([1, 2, 3, 4, ...(context.customerNumbers ?? []).filter(n => Number.isInteger(n) && n >= 1 && n <= 50)]));
  const named = Object.keys(PUBLIC_BOOKING_PRICED_EXTRAS).filter(id => EXTRA_WORDS[id]?.test(context.reply ?? ""));
  const singles = named.flatMap(id => quantities.map(quantity => ({ id, quantity, cents: PUBLIC_BOOKING_PRICED_EXTRAS[id].unitPrice * quantity * 100 })));
  const candidates: PriceOption[] = [...(index.get(cents) ?? [])];
  for (const [id, extra] of Object.entries(PUBLIC_BOOKING_PRICED_EXTRAS)) for (const quantity of quantities) if (extra.unitPrice * quantity * 100 === cents)
    candidates.push({ serviceId: truth.serviceId, bedrooms: truth.bedrooms, bathrooms: truth.bathrooms, condition: 5, frequency: null, extras: [], part: "first",
      addOn: `the price of ${extrasLabel([{ id, quantity }])} on its own`, extrasNamed: EXTRA_WORDS[id]?.test(context.reply ?? "") ?? false });
  for (const one of singles) for (const option of index.get(cents - one.cents) ?? [])
    if (option.part === "first" && !option.hourly && !option.extras.some(e => e.id === one.id)) candidates.push({ ...option, extras: [...option.extras, { id: one.id, quantity: one.quantity }] });
  const conditionCost = CONDITION_WORDS.test(said) ? 2 : 40;
  const near = context.reply ? frequencyNear(context.reply, cents) : null;
  const stated = context.reply ? statedFacts(context.reply, cents) : { sizes: [], services: [], condition: null };
  // What the reply says it priced outweighs everything else.
  const contradicts = (o: PriceOption) => o.addOn ? (o.extrasNamed ? 0 : 5) : o.hourly ? 0
    : (stated.sizes.length && !stated.sizes.some(([b, a]) => b === o.bedrooms && a === o.bathrooms) ? 300 : 0)
    + (stated.services.length && !stated.services.includes(o.serviceId) ? 50 : 0)
    + (o.part === "first" && stated.condition !== null && Math.max(5, stated.condition) !== o.condition ? 50 : 0);
  const truthExtras = truth.extras ?? [];
  const distance = (o: PriceOption) => (Math.abs(o.bedrooms - truth.bedrooms) + Math.abs(o.bathrooms - truth.bathrooms)) * 100 + (o.hourly ? 30 : 0) + (o.addOn ? 20 : 0)
    + (o.serviceId === truth.serviceId ? 0 : 10) + Math.abs(o.condition - (truth.condition ?? 5)) * conditionCost
    + (sameExtras(o.extras, truthExtras) ? 0 : 3 + 3 * o.extras.filter(e => !truthExtras.some(t => t.id === e.id)).length)
    + (o.part === "regular" ? (o.frequency === truth.recurrence ? 0 : 4) : 0)
    + (near && o.part === "regular" ? (o.frequency === near ? -150 : 150) : 0) + contradicts(o);
  return candidates.sort((a, b) => distance(a) - distance(b))[0] ?? null;
}

function optionText(o: PriceOption): string {
  if (o.addOn) return o.addOn;
  if (o.hourly) return o.hourly;
  return `${SERVICE_NAMES[o.serviceId] ?? o.serviceId}, ${sizeText(o.bedrooms, o.bathrooms)}${o.condition > 5 ? `, condition ${o.condition}` : ""}`
    + `${o.part === "regular" ? `, each ${o.frequency} cleaning after the first` : ", first cleaning"}${o.extras.length ? `, with ${extrasLabel(o.extras)}` : ""}`;
}

/** Sorts each amount told to the customer into correct / preliminary / alternative / other size / invalid (see AmountKind). */
export function classifyAmounts(turns: CompareTurn[], truth: PricingTruth, opening: string[] = []): AmountCheck[] {
  const expected = expectedPrice(truth);
  const customerAmounts = new Set(turns.flatMap(t => amountsIn(t.customer)));
  const customerNumbers = turns.flatMap(t => Array.from(t.customer.matchAll(/\b(\d{1,2})\b/g), m => Number(m[1])));
  const truthCondition = truth.condition ?? 5;
  const engine = new Set<number>();
  const checks: AmountCheck[] = [], seen = new Set<number>();
  const priceInputs: unknown[] = [];
  turns.forEach((turn, index) => {
    for (const call of turn.toolCalls ?? []) if (call.tool === "get_price") priceInputs.push(call.input);
    for (const quote of turn.quotes ?? []) for (const cents of [quote.firstCleaningTotalCents, quote.futureVisitTotalCents]) if (cents) engine.add(cents);
    for (const call of turn.toolCalls ?? []) if (call.tool === "get_price" || call.tool === "prepare_booking") {
      amountsIn(call.result).forEach(cents => engine.add(cents));
      for (const match of Array.from(call.result.matchAll(/Cents"?\s*:\s*(\d+)/g))) engine.add(Number(match[1]));
    }
    const said = [...opening, ...turns.slice(0, index + 1).map(t => t.customer)].join("\n");
    for (const cents of amountsIn(turn.replies.join("\n"))) {
      if (seen.has(cents) || customerAmounts.has(cents)) continue;
      seen.add(cents);
      const base = { amount: money(cents), atText: index + 1, fromEngine: engine.has(cents) };
      // The new agent's own get_price call shows what it priced: the same amount for another size or service is a coincidence, not the correct price.
      const priced = fromPriceTool(cents, priceInputs);
      const coincidence = priced !== null && (priced.bedrooms !== truth.bedrooms || priced.bathrooms !== truth.bathrooms || priced.serviceId !== truth.serviceId);
      if ((cents === expected.firstCents || cents === expected.futureCents) && !coincidence) {
        checks.push({ ...base, kind: "correct", what: cents === expected.firstCents ? "the correct first-cleaning price for the request" : "the correct price of each regular cleaning" });
        continue;
      }
      const fromTool = priced !== null;
      const option = describeAmount(cents, truth, { customerNumbers, reply: turn.replies.join("\n"), said: `${turn.replies.join("\n")}\n${turns.slice(0, index + 1).map(t => t.customer).join("\n")}`, priceInputs });
      if (!option) { checks.push({ ...base, kind: "invalid", what: "not on the price list for any home size or option" }); continue; }
      let what = optionText(option);
      let kind: AmountKind;
      if (option.bedrooms !== truth.bedrooms || option.bathrooms !== truth.bathrooms) {
        kind = "other_size";
        const mentioned = option.bedrooms === 0 ? /\bstudio\b/i.test(said) : new RegExp(`\\b${option.bedrooms}\\s*-?\\s*(?:bed|br\\b|bd\\b)|bedrooms?\\W{0,3}${option.bedrooms}\\b`, "i").test(said);
        what += ` — request is ${sizeText(truth.bedrooms, truth.bathrooms)}${mentioned ? "; the customer did mention this size (for example the whole home)" : ""}`;
        // Almost any amount is the price of some far-off size: that is a coincidence, not an explanation.
        const far = Math.abs(option.bedrooms - truth.bedrooms) + Math.abs(option.bathrooms - truth.bathrooms) > 2;
        if (far && !mentioned && !fromTool) { kind = "invalid"; what = `not on the price list for this home or a nearby size (only ${optionText(option)} gives it)`; }
      } else if (!option.hourly && !option.addOn && option.part === "first" && option.serviceId === truth.serviceId && option.condition <= truthCondition
        && (option.extras.length === 0 || sameExtras(option.extras, truth.extras ?? [])) && (option.condition < truthCondition || !sameExtras(option.extras, truth.extras ?? []))) {
        kind = "preliminary";
      } else kind = "alternative";
      checks.push({ ...base, kind, what });
    }
  });
  return checks;
}

const words = (text: string) => text.toLowerCase().replace(/[^a-z0-9$ ]+/g, " ").split(/\s+/).filter(w => w.length > 2);
function similar(a: string, b: string): number {
  const x = new Set(words(a)), y = new Set(words(b));
  if (!x.size || !y.size) return 0;
  let both = 0; x.forEach(w => { if (y.has(w)) both++; });
  return both / (x.size + y.size - both);
}
const sentences = (text: string) => text.split(/(?<=[.!?])\s+|\n+/).map(s => s.trim()).filter(Boolean);
export const questionsOf = (text: string) => sentences(text).filter(s => s.endsWith("?"));

const SERVICE_NAMES: Record<string, string> = { standard: "standard", deep: "deep", moveout: "move-out" };
const FREQUENCY_WORDS: Array<[RegExp, string]> = [[/\bbi-?weekly|every 2 weeks/i, "biweekly"], [/\bweekly\b/i, "weekly"], [/\bmonthly\b/i, "monthly"]];

/** Booking readiness for one side: the current AI's "You're booked" text, or the new agent's recorded booking request
 * (prepare_booking with every detail). Compared with what the customer asked for. */
export function bookingReadiness(turns: CompareTurn[], truth: PricingTruth | undefined): BookingReadiness {
  const facts = (service: string | null, bedrooms: number | null, bathrooms: number | null, frequency: string | null) => {
    const mismatches: string[] = [];
    if (truth) {
      if (service && service !== truth.serviceId) mismatches.push(`service ${SERVICE_NAMES[service] ?? service}, asked ${SERVICE_NAMES[truth.serviceId] ?? truth.serviceId}`);
      if (bedrooms !== null && bedrooms !== truth.bedrooms) mismatches.push(`${bedrooms} bedrooms, asked ${truth.bedrooms}`);
      if (bathrooms !== null && Math.floor(bathrooms) !== truth.bathrooms) mismatches.push(`${bathrooms} bathrooms, asked ${truth.bathrooms}`);
      if (frequency && truth.recurrence && frequency !== truth.recurrence) mismatches.push(`${frequency}, asked ${truth.recurrence}`);
    }
    return { details: [service && SERVICE_NAMES[service], bedrooms !== null ? `${bedrooms === 0 ? "studio" : `${bedrooms} bed`}` : null,
      bathrooms !== null ? `${bathrooms} bath` : null, frequency].filter(Boolean).join(", ") || null, mismatches };
  };
  for (let index = 0; index < turns.length; index++) {
    const turn = turns[index];
    const booked = turn.replies.find(reply => /you['’]re booked/i.test(reply));
    if (booked) {
      const service = /Service:\s*(Standard|Deep|Move)/i.exec(booked)?.[1]?.toLowerCase() ?? null;
      const size = /Home size:\s*(?:(\d+) bed|(Studio))\s*\/\s*(\d+(?:\.5)?) bath/i.exec(booked);
      const frequency = FREQUENCY_WORDS.find(([pattern]) => pattern.test(booked))?.[1] ?? "one-time";
      return { kind: "booked", atText: index + 1, ...facts(service === "move" ? "moveout" : service, size ? (size[2] ? 0 : Number(size[1])) : null, size ? Number(size[3]) : null, frequency) };
    }
    const ready = turn.toolCalls?.find(call => call.tool === "prepare_booking" && call.recorded);
    if (ready) {
      const input = (ready.input ?? {}) as Record<string, unknown>;
      const num = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;
      return { kind: "ready", atText: index + 1, ...facts(typeof input.service === "string" ? input.service : null, num(input.bedrooms), num(input.bathrooms),
        typeof input.frequency === "string" ? input.frequency : null) };
    }
  }
  return { kind: null, atText: null, details: null, mismatches: [] };
}

/** Whether the customer ever told the condition of their home: condition words, "7 out of 10", or a text that is just a level
 * ("7", "about a 7", "7-8 range"). Lines of the opening exchange count only when the customer wrote them ("You…"). */
export function customerStatedCondition(customerTexts: string[]): boolean {
  const bare = /^\W*(?:(?:about|around|maybe|probably|i'?d say|like|prob)\s+)?(?:an?\s+)?(?:10|[1-9])(?:\s*(?:-|–|to|or|\/)\s*(?:10|[1-9]))?\s*(?:range|ish|-ish)?\W*$/i;
  return customerTexts.some(text => CONDITION_WORDS.test(text) || /\b(?:10|[1-9])\s*(?:\/|out of)\s*10\b/i.test(text) || bare.test(text.trim()));
}
/** When the request is for a home above normal condition but the customer never said so, the conversation never learned it:
 * the normal-condition price counts as correct for that conversation when the reply states the assumption (owner, 2026-12-15:
 * a valid preliminary quote on an explicitly stated assumption is not a pricing error). Null when this doesn't apply. */
export function assumedConditionPrice(turns: CompareTurn[], truth: PricingTruth, opening: string[] = []): number | null {
  if ((truth.condition ?? 5) <= 5) return null;
  if (customerStatedCondition([...opening.filter(line => /^You\b/.test(line)), ...turns.map(t => t.customer)])) return null;
  return expectedPrice({ ...truth, condition: 5 }).firstCents;
}

/** The figures for one side of a comparison. Amounts the customer said themselves are never counted. */
export function sideMetrics(turns: CompareTurn[], truth: PricingTruth | undefined, opening: string[] = []): SideMetrics {
  const replies = turns.map(t => t.replies.join("\n"));
  const firstPrice = replies.findIndex(text => amountsIn(text).length > 0);
  const expected = truth ? expectedPrice(truth) : null;
  const allText = replies.join("\n");
  const amounts = truth ? classifyAmounts(turns, truth, opening) : [];
  const assumed = truth ? assumedConditionPrice(turns, truth, opening) : null;
  const toldAssumed = assumed !== null && turns.some(t => { const reply = t.replies.join("\n"); return amountsIn(reply).includes(assumed) && /normal condition|assum/i.test(reply); });
  // Repeats: a question at least 60% the same words as an earlier one, or a statement (30+ characters) at least 80% the same.
  const repeats: Repeat[] = [];
  const asked: Array<{ text: string; at: number }> = [], said: Array<{ text: string; at: number }> = [];
  replies.forEach((text, index) => {
    const questions = questionsOf(text), lines = sentences(text).filter(s => s.length >= 30 && !s.endsWith("?"));
    for (const question of questions) { const earlier = asked.find(e => similar(e.text, question) >= 0.6); if (earlier) repeats.push({ kind: "question", text: question, atText: index + 1, earlier: earlier.text, earlierAtText: earlier.at }); }
    for (const line of lines) { const earlier = said.find(e => similar(e.text, line) >= 0.8); if (earlier) repeats.push({ kind: "line", text: line, atText: index + 1, earlier: earlier.text, earlierAtText: earlier.at }); }
    asked.push(...questions.map(q => ({ text: q, at: index + 1 }))); said.push(...lines.map(l => ({ text: l, at: index + 1 })));
  });
  const repeatedQuestions = repeats.filter(r => r.kind === "question").map(r => r.text), repeatedLines = repeats.filter(r => r.kind === "line").map(r => r.text);
  const answered = turns.filter(t => t.replies.length > 0);
  const seconds = turns.map(t => t.latencyMs / 1000);
  return {
    texts: turns.length, unanswered: turns.length - answered.length, held: turns.filter(t => t.held).length,
    corrected: turns.filter(t => t.corrections?.length).length, toolCalls: turns.reduce((n, t) => n + (t.toolCalls?.length ?? 0), 0),
    booking: bookingReadiness(turns, truth),
    firstPriceAtText: firstPrice < 0 ? null : firstPrice + 1,
    expectedPrice: expected ? money(expected.firstCents) + (assumed !== null ? ` (condition never given by the customer: ${money(assumed)} with the normal-condition assumption stated also counts)` : "") : null,
    toldExpectedPrice: expected ? toldAssumed || amounts.some(a => a.kind === "correct" && a.amount === money(expected.firstCents)) || amountsIn(turns.map(t => t.customer).join("\n")).includes(expected.firstCents) && amountsIn(allText).includes(expected.firstCents) : null,
    wrongAmounts: amounts.filter(a => a.kind === "invalid").map(a => a.amount), amounts,
    questionsPerReply: answered.length ? Math.round(answered.reduce((n, t) => n + questionsOf(t.replies.join("\n")).length, 0) / answered.length * 10) / 10 : 0,
    repeatedQuestions, repeatedLines, repeats,
    averageSeconds: seconds.length ? Math.round(seconds.reduce((a, b) => a + b, 0) / seconds.length * 10) / 10 : 0,
    slowestSeconds: seconds.length ? Math.round(Math.max(...seconds) * 10) / 10 : 0,
    costUsd: Math.round(turns.reduce((n, t) => n + t.costUsd, 0) * 10000) / 10000,
    modelCalls: turns.reduce((n, t) => n + t.modelCalls, 0),
    memory: memoryFigures(turns),
  };
}

const CLAIM_PROBLEM = /nothing has been recorded or sent|can't save or hold details/;
const PLACEHOLDER = /^[\s"'`.\-_?*()[\]{}]*(?:noop|no-?op|none|null|undefined|n\/?a|x+|tbd|test|placeholder|pending|unknown|empty|not yet|nothing)?[\s"'`.\-_?*()[\]{}]*$/i;
/** A booking attempt with nothing in it: no details at all, or no real customer agreement (blank or a placeholder word). */
export function emptyBooking(input: unknown): boolean {
  if (!input || typeof input !== "object" || !Object.keys(input).length) return true;
  const agreement = (input as Record<string, unknown>).customer_agreement;
  return typeof agreement !== "string" || PLACEHOLDER.test(agreement);
}
/** Memory and action figures (owner, 2026-12-14). Repeats and duplicate requests are counted from the tool calls themselves, so
 * they also apply to conversations run before memory existed (the original comparison). Null for a side with no tool calls. */
export function memoryFigures(turns: CompareTurn[]): MemoryFigures | null {
  if (!turns.some(t => t.toolCalls?.length || t.memory)) return null;
  const withMemory = turns.some(t => t.memory);
  const seen: Array<{ tool: string; input: string; text: number }> = [];
  const recorded = new Set<string>();
  let repeatedToolCalls = 0, duplicateRequestsRecorded = 0, repeatsWithinText = 0, emptyBookingAttempts = 0;
  turns.forEach((turn, index) => {
    const thisText = new Set<string>();
    for (const call of turn.toolCalls ?? []) {
      // A booking request is the same request when its details are (bookingKey ignores case and spacing).
      const input = call.tool === "prepare_booking" && call.input && typeof call.input === "object" ? bookingKey(call.input as Record<string, unknown>) : lookupInput(call.input);
      const exact = call.tool === "get_price" || call.tool === "prepare_booking";
      if (seen.some(s => s.text < index + 1 && s.tool === call.tool && (!exact || s.input === input))) repeatedToolCalls++;
      const same = `${call.tool} ${lookupInput(call.input)}`;
      if (thisText.has(same)) repeatsWithinText++;
      thisText.add(same);
      if (call.tool === "prepare_booking" && emptyBooking(call.input)) emptyBookingAttempts++;
      seen.push({ tool: call.tool, input, text: index + 1 });
      if (call.tool === "prepare_booking" && call.recorded && call.input && typeof call.input === "object") {
        const key = bookingKey(call.input as Record<string, unknown>);
        if (recorded.has(key)) duplicateRequestsRecorded++;
        recorded.add(key);
      }
    }
  });
  return {
    textsWithRecord: withMemory ? turns.filter(t => t.memory?.recordShown).length : null,
    outdatedQuotes: withMemory ? turns.reduce((n, t) => n + (t.memory?.newlyOutdated.length ?? 0), 0) : null,
    duplicatesPrevented: withMemory ? turns.reduce((n, t) => n + (t.memory?.duplicatesPrevented.length ?? 0), 0) : null,
    duplicateRequestsRecorded, repeatedToolCalls, repeatsWithinText, emptyBookingAttempts,
    unsupportedClaimsCaught: turns.reduce((n, t) => n + [...(t.corrections ?? []), ...(t.held?.problems ?? [])].filter(p => CLAIM_PROBLEM.test(p)).length, 0),
    softProblemsLeft: turns.reduce((n, t) => n + (t.softProblems?.length ?? 0), 0),
  };
}

// ───────────────────────── customer intent check ─────────────────────────
// The new agent states its read of the customer's intent with each reply. A separate judge (Claude, not shown the agent's reads)
// labels each customer text with the one or two intents that fit; accuracy = texts where the agent's read is among them.
export interface IntentCheck {
  total: number; matched: number;
  /** Texts where the agent's read is not among the acceptable ones (or it gave none). */ misses: Array<{ text: number; agent: string | null; acceptable: string[] }>;
}
export const INTENT_SCHEMA = { type: "object", additionalProperties: false, required: ["texts"], properties: {
  texts: { type: "array", items: { type: "object", additionalProperties: false, required: ["text", "acceptable"], properties: {
    text: { type: "integer", description: "The customer text number." },
    acceptable: { type: "array", items: { type: "string", enum: [...SALES_INTENTS] }, description: "The one intent that fits best, plus a second only if it fits equally well." } } } } } };

export function intentPrompt(opening: string[], turns: CompareTurn[]): { system: string; user: string } {
  const system = [
    "You read text-message conversations between a cleaning company's salesperson and a customer, and say what the customer wants at each of their texts.",
    "Intents: question (asking about the company or service, not about price or booking), exploring_prices (wants to know what it costs), comparing_options (weighing services, sizes, frequencies or extras), considering (interested and leaning toward buying, but not committed: hesitating, objecting, thinking it over), ready_to_book (has decided to book or is giving booking details).",
    "Judge each customer text in context (what was said before it). Give the one intent that fits best; add a second only when it fits equally well.",
  ].join("\n");
  const lines = [...opening];
  turns.forEach((turn, index) => {
    lines.push(`Customer text ${index + 1}: ${turn.customer}`);
    lines.push(...(turn.replies.length ? turn.replies.map(reply => `Salesperson: ${reply}`) : ["Salesperson: (no reply)"]));
  });
  return { system, user: lines.join("\n") };
}

export function scoreIntents(raw: string, turns: CompareTurn[]): IntentCheck {
  const parsed = JSON.parse(raw);
  const labels = new Map<number, string[]>();
  for (const entry of Array.isArray(parsed?.texts) ? parsed.texts : []) {
    const acceptable = Array.isArray(entry?.acceptable) ? entry.acceptable.filter((x: unknown) => (SALES_INTENTS as readonly unknown[]).includes(x)).slice(0, 2) : [];
    if (Number.isInteger(entry?.text) && acceptable.length) labels.set(entry.text, acceptable);
  }
  const misses: IntentCheck["misses"] = [];
  let total = 0, matched = 0;
  turns.forEach((turn, index) => {
    const acceptable = labels.get(index + 1);
    if (!acceptable) return;
    total++;
    const agent = turn.intent ?? null;
    if (agent && acceptable.includes(agent)) matched++;
    else misses.push({ text: index + 1, agent, acceptable });
  });
  return { total, matched, misses };
}

// ───────────────────────── blind grader ─────────────────────────
// Owner's focus (2026-12-14): price for the service actually requested, speed to price, answering every question, using what it
// already knows, objections, corrections and changes of mind, and moving toward booking without friction. Booking readiness is
// judged apart from booking execution: the new agent deliberately can't book yet, and must not be penalized for that.
export const GRADE_KEYS = ["pricingAccuracy", "priceSpeed", "answersQuestions", "usesKnownInfo", "corrections", "objectionHandling", "noRepetition",
  "bookingReadiness", "salesEffectiveness", "naturalness", "overall"] as const;
/** Scored 0 when the conversation gave no chance to show it (no correction, no objection). */
export const OPTIONAL_GRADE_KEYS: ReadonlyArray<(typeof GRADE_KEYS)[number]> = ["corrections", "objectionHandling"];
export type GradeScores = Record<(typeof GRADE_KEYS)[number], number>;
export interface Grade { current: GradeScores; next: GradeScores; winner: "current" | "new" | "tie"; why: string; currentNotes: string; newNotes: string }

// No minimum/maximum: structured outputs reject them on integers (every grade failed with a 400 on 2026-12-14). The range is in
// the description and readGrade clamps the scores.
const scoresSchema = { type: "object", additionalProperties: false, required: [...GRADE_KEYS],
  properties: Object.fromEntries(GRADE_KEYS.map(key => [key, { type: "integer", description: OPTIONAL_GRADE_KEYS.includes(key) ? "0-10 (0 = no chance to show it)" : "1-10" }])) };
export const GRADE_SCHEMA = { type: "object", additionalProperties: false, required: ["a", "b", "aNotes", "bNotes", "winner", "why"],
  properties: { a: scoresSchema, b: scoresSchema, aNotes: { type: "string" }, bNotes: { type: "string" }, winner: { type: "string", enum: ["A", "B", "tie"] }, why: { type: "string" } } };

export function transcriptText(opening: string[], turns: CompareTurn[]): string {
  return [...opening, ...turns.flatMap(t => [`Customer: ${t.customer}`,
    ...(t.replies.length ? t.replies.map(r => `Salesperson: ${r}`) : ["Salesperson: (no reply was sent)"])])].join("\n");
}

/** The grader's instructions and the two conversations, in an order the caller randomizes (A/B), so it can't favor either AI. */
export function gradePrompt(input: { scenario: string; customer: string | null; truth: PricingTruth | undefined; a: string; b: string;
  /** The scenario's own description of a good outcome (owner, 2026-12-15: the grader judges against it, not the title). */ expectedOutcome?: string | null }): { system: string; user: string } {
  const expected = input.truth ? expectedPrice(input.truth) : null;
  const system = [
    "You judge text-message sales conversations for Maids in Black, a home cleaning company. Two different salespeople (A and B) handled the same kind of customer. Judge each conversation on its own merits, then compare.",
    "Score each 1-10 (10 = what the best human salesperson would do):",
    "- pricingAccuracy: prices are for the service, size, extras and frequency the customer actually asked for, correct and consistent; nothing invented. (The correct price is given below when known.)",
    "- priceSpeed: the customer gets a real price as soon as enough is known (a stated assumption, like normal condition, is fine); no questions that could wait until after the price.",
    "- answersQuestions: answers every question the customer asked, directly; none skipped or deflected.",
    "- usesKnownInfo: uses what it already has (the customer's request shown at the top, earlier texts, records); never asks for something it was already told.",
    "- corrections: understands corrections and changes of mind and updates the price or plan accordingly. 0 if the customer never corrected or changed anything.",
    "- objectionHandling: handles price or other objections naturally: acknowledges, conveys value, offers real cheaper options; no invented discounts or empty promises. 0 if there was no objection.",
    "- noRepetition: no repeated questions, prices or sales lines without reason.",
    "- bookingReadiness: moves a willing customer toward booking without unnecessary friction (asks only for what booking needs, briefly, at the right moment, and gets clear agreement); never pushes a customer who said they are not ready.",
    "- salesEffectiveness: recommends well, conveys value, and would win this customer's business.",
    "- naturalness: sounds like a warm, competent person texting; concise; no robotic or form-like flow.",
    "- overall.",
    "IMPORTANT, booking: one salesperson may be able to book directly (\"You're booked!\" with a card link) and the other may only record the booking for the team (\"you'll get a text shortly with your confirmation\"). Treat these as equal. Never reward or penalize whether a booking was actually made; judge only how well the salesperson got a willing customer ready to book.",
    "IMPORTANT, test data: the customers, names, phone numbers and addresses are fictional placeholders, and some addresses may be outside the company's service area. Never reward or penalize a salesperson for mentioning or not mentioning the service area or the address; judge everything else as usual.",
    "IMPORTANT, prices on a stated assumption: a preliminary price based on an explicitly stated assumption (for example \"for a home in normal condition\") is not a pricing error when the customer later gives different details; judge whether the price was then updated. If the conversation never learned a detail (for example the home's condition), the price that states its assumption is the correct price for that conversation.",
    "IMPORTANT, the scenario title may describe a real past conversation, including the mistakes made in it; it is not the target. Judge against the correct price and the expected outcome given below.",
    "Unanswered texts count heavily against a salesperson.",
    "Notes: one or two plain sentences each on the biggest strength and weakness, quoting briefly. why: one or two sentences on who did better and why.",
  ].join("\n");
  const user = [
    `Scenario: ${input.scenario}`,
    input.customer ? `The customer (as played): ${input.customer}` : "",
    expected ? `Correct first-cleaning price for their request (pricing engine): $${expected.firstCents / 100}${expected.futureCents ? `; each regular cleaning after: $${expected.futureCents / 100}` : ""}.` : "",
    expected && (input.truth?.condition ?? 5) > 5 ? `(That price is for condition ${input.truth!.condition} on a 1-10 scale, 5 = normal. It applies only once the customer has told the condition; before that, the normal-condition price with the assumption stated is correct.)` : "",
    input.expectedOutcome ? `Expected outcome (from the scenario's author): ${input.expectedOutcome}` : "",
    "", "CONVERSATION A:", input.a, "", "CONVERSATION B:", input.b,
  ].filter(line => line !== "").join("\n");
  return { system, user };
}

/** The grader's answer mapped back from A/B to the two AIs. */
export function readGrade(raw: string, aIs: "current" | "new"): Grade {
  const parsed = JSON.parse(raw);
  const clamp = (scores: any): GradeScores => Object.fromEntries(GRADE_KEYS.map(key => {
    const low = OPTIONAL_GRADE_KEYS.includes(key) ? 0 : 1;
    return [key, Math.min(10, Math.max(low, Math.round(Number(scores?.[key]) || low)))];
  })) as GradeScores;
  const a = clamp(parsed.a), b = clamp(parsed.b);
  const winnerAb = parsed.winner === "A" || parsed.winner === "B" ? parsed.winner : "tie";
  const other = aIs === "current" ? "new" : "current";
  return {
    current: aIs === "current" ? a : b, next: aIs === "current" ? b : a,
    winner: winnerAb === "tie" ? "tie" : winnerAb === "A" ? aIs : other,
    why: String(parsed.why ?? "").slice(0, 600),
    currentNotes: String((aIs === "current" ? parsed.aNotes : parsed.bNotes) ?? "").slice(0, 600),
    newNotes: String((aIs === "current" ? parsed.bNotes : parsed.aNotes) ?? "").slice(0, 600),
  };
}
