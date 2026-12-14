/**
 * STAGING ONLY: how the sales comparison (stagingSalesCompare.ts) scores a conversation, the same way for both AIs.
 * Pure functions (no database, no network) so they are tested offline. Figures: price accuracy against the pricing engine,
 * text of the first price, questions per text, repeated questions and repeated lines, unanswered texts, time and cost.
 * Quality and sales effectiveness come from a separate blind grader (Claude reads both conversations as "A" and "B").
 */
import { PUBLIC_BOOKING_PRICED_EXTRAS, createPublicBookingPriceSnapshot } from "../shared/publicBookingPricing";
import type { PricingTruth } from "./stagingRehearsalEvaluation";

export interface CompareTurn {
  customer: string; simulated: boolean;
  /** What the customer received (empty when nothing was sent). */ replies: string[];
  /** New agent only: a reply LeadFlow's checks held back (would go to staff), with why. */ held?: { text: string; problems: string[] } | null;
  latencyMs: number; costUsd: number; modelCalls: number;
  /** New agent: the tools it used for this text, in order. */ tools?: string[];
  /** Current AI: what LeadFlow priced for this text. */ quotes?: Array<{ firstCleaningTotalCents: number | null; futureVisitTotalCents: number | null }>;
  traceIds: string[]; error?: string | null;
}
export interface SideMetrics {
  texts: number; unanswered: number; held: number;
  /** 1-based number of the customer text whose reply first stated a $ price; null if never. */ firstPriceAtText: number | null;
  /** The request's correct first-cleaning price (from the pricing engine) and whether the customer was told it. */
  expectedPrice: string | null; toldExpectedPrice: boolean | null;
  /** $ amounts the customer was told that the pricing engine can't produce for this home. */ wrongAmounts: string[];
  questionsPerReply: number; repeatedQuestions: string[]; repeatedLines: string[];
  averageSeconds: number; slowestSeconds: number; costUsd: number; modelCalls: number;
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

const words = (text: string) => text.toLowerCase().replace(/[^a-z0-9$ ]+/g, " ").split(/\s+/).filter(w => w.length > 2);
function similar(a: string, b: string): number {
  const x = new Set(words(a)), y = new Set(words(b));
  if (!x.size || !y.size) return 0;
  let both = 0; x.forEach(w => { if (y.has(w)) both++; });
  return both / (x.size + y.size - both);
}
const sentences = (text: string) => text.split(/(?<=[.!?])\s+|\n+/).map(s => s.trim()).filter(Boolean);
export const questionsOf = (text: string) => sentences(text).filter(s => s.endsWith("?"));

/** The figures for one side of a comparison. Amounts the customer said themselves are never counted as wrong. */
export function sideMetrics(turns: CompareTurn[], truth: PricingTruth | undefined): SideMetrics {
  const replies = turns.map(t => t.replies.join("\n"));
  const firstPrice = replies.findIndex(text => amountsIn(text).length > 0);
  const expected = truth ? expectedPrice(truth) : null;
  const allText = replies.join("\n");
  const customerAmounts = new Set(turns.flatMap(t => amountsIn(t.customer)));
  const customerNumbers = turns.flatMap(t => Array.from(t.customer.matchAll(/\b(\d{1,2})\b/g), m => Number(m[1])));
  const valid = truth ? validAmounts(truth, customerNumbers) : null;
  const wrong = valid ? Array.from(new Set(amountsIn(allText).filter(c => !valid.has(c) && !customerAmounts.has(c)))).map(money) : [];
  const asked: string[] = [], repeatedQuestions: string[] = [];
  for (const text of replies) {
    const now = questionsOf(text);
    for (const question of now) if (asked.some(earlier => similar(earlier, question) >= 0.6)) repeatedQuestions.push(question);
    asked.push(...now);
  }
  const seen: string[] = [], repeatedLines: string[] = [];
  for (const text of replies) {
    const lines = sentences(text).filter(s => s.length >= 30 && !s.endsWith("?"));
    for (const line of lines) if (seen.some(earlier => similar(earlier, line) >= 0.8)) repeatedLines.push(line);
    seen.push(...lines);
  }
  const answered = turns.filter(t => t.replies.length > 0);
  const seconds = turns.map(t => t.latencyMs / 1000);
  return {
    texts: turns.length, unanswered: turns.length - answered.length, held: turns.filter(t => t.held).length,
    firstPriceAtText: firstPrice < 0 ? null : firstPrice + 1,
    expectedPrice: expected ? money(expected.firstCents) : null,
    toldExpectedPrice: expected ? amountsIn(allText).includes(expected.firstCents) : null,
    wrongAmounts: wrong,
    questionsPerReply: answered.length ? Math.round(answered.reduce((n, t) => n + questionsOf(t.replies.join("\n")).length, 0) / answered.length * 10) / 10 : 0,
    repeatedQuestions, repeatedLines,
    averageSeconds: seconds.length ? Math.round(seconds.reduce((a, b) => a + b, 0) / seconds.length * 10) / 10 : 0,
    slowestSeconds: seconds.length ? Math.round(Math.max(...seconds) * 10) / 10 : 0,
    costUsd: Math.round(turns.reduce((n, t) => n + t.costUsd, 0) * 10000) / 10000,
    modelCalls: turns.reduce((n, t) => n + t.modelCalls, 0),
  };
}

// ───────────────────────── blind grader ─────────────────────────
export const GRADE_KEYS = ["pricingAccuracy", "answersQuestions", "contextRetention", "noRepetition", "salesEffectiveness", "naturalness", "overall"] as const;
export type GradeScores = Record<(typeof GRADE_KEYS)[number], number>;
export interface Grade { current: GradeScores; next: GradeScores; winner: "current" | "new" | "tie"; why: string; currentNotes: string; newNotes: string }

const scoresSchema = { type: "object", additionalProperties: false, required: [...GRADE_KEYS],
  properties: Object.fromEntries(GRADE_KEYS.map(key => [key, { type: "integer", minimum: 1, maximum: 10 }])) };
export const GRADE_SCHEMA = { type: "object", additionalProperties: false, required: ["a", "b", "aNotes", "bNotes", "winner", "why"],
  properties: { a: scoresSchema, b: scoresSchema, aNotes: { type: "string" }, bNotes: { type: "string" }, winner: { type: "string", enum: ["A", "B", "tie"] }, why: { type: "string" } } };

export function transcriptText(opening: string[], turns: CompareTurn[]): string {
  return [...opening, ...turns.flatMap(t => [`Customer: ${t.customer}`,
    ...(t.replies.length ? t.replies.map(r => `Salesperson: ${r}`) : ["Salesperson: (no reply was sent)"])])].join("\n");
}

/** The grader's instructions and the two conversations, in an order the caller randomizes (A/B), so it can't favor either AI. */
export function gradePrompt(input: { scenario: string; customer: string | null; truth: PricingTruth | undefined; a: string; b: string }): { system: string; user: string } {
  const expected = input.truth ? expectedPrice(input.truth) : null;
  const system = [
    "You judge text-message sales conversations for Maids in Black, a home cleaning company. Two different salespeople (A and B) handled the same kind of customer. Judge each conversation on its own merits, then compare.",
    "Score each 1-10 (10 = what the best human salesperson would do):",
    "- pricingAccuracy: prices stated are correct and consistent; nothing invented. (The correct price is given below when known.)",
    "- answersQuestions: directly answers what the customer actually asked.",
    "- contextRetention: remembers and uses what the customer said, including corrections; never re-asks what was answered.",
    "- noRepetition: no repeated questions, prices or sales lines without reason.",
    "- salesEffectiveness: gives the price quickly, recommends well, handles objections, conveys value, guides toward booking without being pushy.",
    "- naturalness: sounds like a warm, competent person texting; concise; no robotic or form-like flow.",
    "- overall.",
    "Unanswered texts count heavily against a salesperson. The salesperson cannot book directly; telling the customer the team will confirm, or that a confirmation text follows, is correct.",
    "Notes: one or two plain sentences each on the biggest strength and weakness, quoting briefly. why: one or two sentences on who did better and why.",
  ].join("\n");
  const user = [
    `Scenario: ${input.scenario}`,
    input.customer ? `The customer (as played): ${input.customer}` : "",
    expected ? `Correct first-cleaning price for their request (pricing engine): $${expected.firstCents / 100}${expected.futureCents ? `; each regular cleaning after: $${expected.futureCents / 100}` : ""}.` : "",
    "", "CONVERSATION A:", input.a, "", "CONVERSATION B:", input.b,
  ].filter(line => line !== "").join("\n");
  return { system, user };
}

/** The grader's answer mapped back from A/B to the two AIs. */
export function readGrade(raw: string, aIs: "current" | "new"): Grade {
  const parsed = JSON.parse(raw);
  const clamp = (scores: any): GradeScores => Object.fromEntries(GRADE_KEYS.map(key => [key, Math.min(10, Math.max(1, Math.round(Number(scores?.[key]) || 1)))])) as GradeScores;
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
