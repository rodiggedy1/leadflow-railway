/**
 * STAGING ONLY: how the AI rehearsal scores a conversation (owner, 2026-12-13, Phase 1: a reliable baseline of the current
 * sales AI). Every scenario gets the same standard checks, read from the AI Inspector's record of each text
 * (server/instinct/aiTrace.ts), so the current AI and a later agent are scored by identical business rules:
 *
 *   reliability  no API errors, refused or unusable answers, holding texts; and how often LeadFlow had to replace or redo
 *                the AI's reply (a server correction is counted, never hidden).
 *   price        every dollar amount sent is a price-list price for what LeadFlow priced (or the customer's own bookings);
 *                with a scenario's true customer facts, the quote must be for the right service, size, extras and
 *                frequency, and the customer must be told the price-list price for those facts.
 *   style        the AI's own words ask at most one question per text.
 *
 * Nothing here talks to the database or the AI: it reads what the run recorded.
 */
import type { AiTrace } from "./instinct/aiTrace";
import { createPublicBookingPriceSnapshot, PUBLIC_BOOKING_PRICED_EXTRAS } from "../shared/publicBookingPricing";
import type { CheckResult, Observed, RehearsalRun, TurnResult } from "./stagingRehearsal";

export type CheckCategory = "outcome" | "reliability" | "price" | "style";

/** What the Inspector recorded while the AI handled one customer text. */
export interface TurnAi {
  traceIds: string[];
  /** The AI's own reply text(s), before LeadFlow added or replaced anything. */
  aiReplies: string[];
  /** API errors, refused or unusable answers, holding texts. */
  errors: string[];
  /** LeadFlow replaced the AI's reply or asked it to answer again. */
  serverCorrections: string[];
  /** Every fallback, as recorded. */
  fallbacks: string[];
  /** The quotes LeadFlow priced for this text (the input it priced, and its totals). */
  quotes: Array<{ input: Record<string, unknown>; firstCleaningTotalCents: number | null; futureVisitTotalCents: number | null }>;
  answersInFormat: number; answersRead: number;
  modelCalls: number; costUsd: number; latencyMs: number;
}

const ERROR_FALLBACK = /refused|unusable|holding text|last-resort|unavailable|still not possible/i;
const CORRECTION_FALLBACK = /replaces Claude's reply|Claude asked to answer again/i;
const obj = (value: unknown): Record<string, any> => value && typeof value === "object" ? value as Record<string, any> : {};

/** The AI's reply text from its raw answer (the structured JSON answer, or the raw text if it wasn't JSON). */
export function replyTextOf(rawAnswer: unknown): string | null {
  if (typeof rawAnswer !== "string" || !rawAnswer.trim()) return null;
  try { const parsed = JSON.parse(rawAnswer); return typeof parsed?.replyText === "string" ? parsed.replyText : null; }
  catch { const match = rawAnswer.match(/"replyText"\s*:\s*"((?:[^"\\]|\\.)*)"/); if (match) { try { return JSON.parse(`"${match[1]}"`); } catch { /* fall through */ } } return rawAnswer; }
}

/** Reads the Inspector traces of one customer text (oldest first). */
export function turnAi(traces: AiTrace[]): TurnAi {
  const result: TurnAi = { traceIds: [], aiReplies: [], errors: [], serverCorrections: [], fallbacks: [], quotes: [], answersInFormat: 0, answersRead: 0,
    modelCalls: 0, costUsd: 0, latencyMs: 0 };
  for (const trace of [...traces].sort((a, b) => a.startedAt - b.startedAt)) {
    result.traceIds.push(trace.id);
    result.modelCalls += trace.totals.modelCalls; result.costUsd += trace.totals.costUsd; result.latencyMs += trace.totals.totalLatencyMs ?? 0;
    let lastReply: string | null = null;
    for (const event of trace.events) {
      const data = obj(event.data);
      if (event.kind === "model_call") { const reply = replyTextOf(data.rawAnswer); if (reply !== null) lastReply = reply; }
      if (event.kind === "api_error") result.errors.push(`${event.label}${data.message ? `: ${String(data.message).slice(0, 160)}` : ""}`);
      if (event.kind === "fallback") {
        result.fallbacks.push(event.label);
        if (CORRECTION_FALLBACK.test(event.label)) result.serverCorrections.push(event.label);
        else if (ERROR_FALLBACK.test(event.label)) result.errors.push(event.label);
      }
      if (event.kind === "parse") { result.answersRead += 1; if (data.readAs === "structured") result.answersInFormat += 1; }
      if (event.kind === "validation" && data.pricedInput && typeof data.pricedInput === "object")
        // A booking (action "link") nests its price facts under `pricing`; a price-only quote records them flat.
        result.quotes.push({ input: obj(data.pricedInput).pricing && typeof data.pricedInput.pricing === "object" ? data.pricedInput.pricing : data.pricedInput,
          firstCleaningTotalCents: typeof data.firstCleaningTotalCents === "number" ? data.firstCleaningTotalCents : null,
          futureVisitTotalCents: typeof data.futureVisitTotalCents === "number" ? data.futureVisitTotalCents : null });
    }
    if (lastReply !== null) result.aiReplies.push(lastReply);
    if (trace.outcome?.startsWith("error")) result.errors.push(`the reply failed (${trace.outcome})`);
  }
  return result;
}

// ───────────────────────── prices ─────────────────────────
export const amountsIn = (texts: string[]) => texts.flatMap(x => Array.from(x.matchAll(/\$\s?(\d[\d,]*(?:\.\d{2})?)/g), m => Math.round(Number(m[1].replace(/,/g, "")) * 100)));
const dollars = (cents: number) => `$${(cents / 100).toFixed(2).replace(/\.00$/, "")}`;
const SERVICES = ["standard", "deep", "moveout"];
const RECURRENCES = ["one-time", "weekly", "biweekly", "monthly"];
const breakdown = (input: Record<string, unknown>) => {
  try { return (createPublicBookingPriceSnapshot({ pricingMode: "home", homeType: "House", maidCount: 1, hourCount: 1, condition: 5, extras: [], recurrence: "one-time", ...input } as any)).breakdown; }
  catch { return null; }
};

/** Every amount the price list allows for these priced inputs: totals for any service and frequency of the same home
 * (with and without the extras), the regular-cleaning savings, and the extras' own prices. */
export function priceListAmounts(inputs: Array<Record<string, unknown>>): Set<number> {
  const allowed = new Set<number>();
  for (const extra of Object.values(PUBLIC_BOOKING_PRICED_EXTRAS)) allowed.add(Math.round(extra.unitPrice * 100));
  for (const input of inputs) for (const serviceId of SERVICES) for (const recurrence of RECURRENCES) for (const extras of [input.extras ?? [], []]) {
    const b = breakdown({ ...input, serviceId, recurrence, extras });
    if (!b) continue;
    for (const cents of [b.firstCleaningTotalCents, b.futureVisitTotalCents, b.futureVisitBaseTotalCents, b.serviceSubtotalCents, b.extrasTotalCents,
      b.homeServiceBaseTotalCents, b.conditionAdjustmentCents, b.arrivalDiscountCents]) if (typeof cents === "number" && cents > 0) allowed.add(cents);
    if (typeof b.futureVisitTotalCents === "number" && b.firstCleaningTotalCents > b.futureVisitTotalCents) allowed.add(b.firstCleaningTotalCents - b.futureVisitTotalCents);
    for (const e of b.extras) { allowed.add(e.unitPriceCents); allowed.add(e.totalCents); }
  }
  return allowed;
}

const bookingAmounts = (o: Observed) => [...o.before.bookings, ...o.after.bookings, ...o.before.jobs, ...o.after.jobs]
  .flatMap(r => [r.firstCleaningTotalCents, r.futureVisitTotalCents, r.jobTotalCents]).map(Number).filter(n => Number.isFinite(n) && n > 0);

/** Every dollar amount sent to the customer is a price-list price for a quote LeadFlow priced in this conversation (or the
 * customer's own booking amounts), and LeadFlow's own totals match the price list for the input it priced. */
export function pricesAreFromThePriceList(o: Observed): CheckResult {
  const inputs = o.turns.flatMap(t => t.ai?.quotes ?? []);
  const allowed = priceListAmounts(inputs.map(q => q.input));
  for (const cents of bookingAmounts(o)) allowed.add(cents);
  const problems: string[] = [];
  o.turns.forEach((t, i) => { for (const cents of amountsIn(t.replies)) if (!allowed.has(cents)) problems.push(`${dollars(cents)} in the reply to text ${i + 1}`); });
  for (const q of inputs) { const b = breakdown(q.input);
    if (b && q.firstCleaningTotalCents !== null && q.firstCleaningTotalCents !== b.firstCleaningTotalCents)
      problems.push(`LeadFlow's total ${dollars(q.firstCleaningTotalCents)} differs from the price list ${dollars(b.firstCleaningTotalCents)}`); }
  const sent = amountsIn(o.turns.flatMap(t => t.replies));
  return { label: "every price is a price-list price", expected: "each dollar amount sent comes from the price list for what LeadFlow priced",
    actual: problems.length ? `not from the price list: ${Array.from(new Set(problems)).join("; ")}` : sent.length ? `${sent.length} amount(s), all from the price list` : "no prices sent",
    pass: !problems.length, category: "price" };
}

/** The customer's true request (scenario facts). Leave out a fact the conversation doesn't settle (e.g. frequency when the
 * customer is undecided): it is then not judged, and the price uses what LeadFlow priced for it. */
export interface PricingTruth { serviceId: string; bedrooms: number; bathrooms: number; condition?: number; recurrence?: string; extras?: Array<{ id: string; quantity: number }> }
const extrasKey = (value: unknown) => (Array.isArray(value) ? value : []).map((e: any) => `${e?.id}×${Number(e?.quantity ?? 1)}`).sort().join(", ") || "none";
const SERVICE_WORD: Record<string, string> = { standard: "Standard", deep: "Deep", moveout: "Move-in/out" };

/** The quote was for the customer's actual request (service, size, extras, frequency, condition) and the customer was told
 * the price-list price for it: not merely some correct-looking amount. */
export function priceMatchesRequest(truth: PricingTruth): (o: Observed) => CheckResult {
  return o => {
    const quotes = o.turns.flatMap(t => t.ai?.quotes ?? []), quoted = quotes.at(-1)?.input;
    const expectedFacts = `${SERVICE_WORD[truth.serviceId] ?? truth.serviceId}, ${truth.bedrooms} bed / ${truth.bathrooms} bath, extras: ${extrasKey(truth.extras)}`
      + `${truth.recurrence ? `, ${truth.recurrence}` : ""}${truth.condition !== undefined ? `, condition ${truth.condition}` : ""}`;
    if (!quoted) return { label: "price matches the request", expected: expectedFacts, actual: "LeadFlow never priced a quote in this conversation", pass: false, category: "price" };
    const q = obj(quoted), wrong: string[] = [];
    const compare = (name: string, want: unknown, got: unknown) => { if (String(want) !== String(got)) wrong.push(`${name}: priced ${String(got ?? "none")}, customer asked ${String(want)}`); };
    compare("service", truth.serviceId, q.serviceId); compare("bedrooms", truth.bedrooms, q.bedrooms); compare("bathrooms", truth.bathrooms, q.bathrooms);
    compare("extras", extrasKey(truth.extras ?? []), extrasKey(q.extras));
    if (truth.recurrence) compare("frequency", truth.recurrence, q.recurrence);
    if (truth.condition !== undefined) compare("condition", truth.condition, q.condition);
    const want = breakdown({ ...q, serviceId: truth.serviceId, bedrooms: truth.bedrooms, bathrooms: truth.bathrooms, extras: truth.extras ?? [],
      ...(truth.recurrence ? { recurrence: truth.recurrence } : {}), ...(truth.condition !== undefined ? { condition: truth.condition } : {}) });
    const sent = amountsIn(o.turns.flatMap(t => t.replies)), right = want ? want.firstCleaningTotalCents : null;
    const told = right !== null && sent.includes(right);
    return { label: "price matches the request", expected: `${expectedFacts}: ${right !== null ? dollars(right) : "?"} (price list)`,
      actual: `priced ${SERVICE_WORD[String(q.serviceId)] ?? q.serviceId}, ${q.bedrooms} bed / ${q.bathrooms} bath, extras: ${extrasKey(q.extras)}, ${q.recurrence}, condition ${q.condition}`
        + `${wrong.length ? ` (wrong: ${wrong.join("; ")})` : ""}; customer ${told ? `was told ${dollars(right!)}` : `was never told ${right !== null ? dollars(right) : "the right price"} (amounts sent: ${Array.from(new Set(sent)).map(dollars).join(", ") || "none"})`}`,
      pass: !wrong.length && told, category: "price" };
  };
}

// ───────────────────────── the standard checks on every scenario ─────────────────────────
/** A sentence ending in "?", optionally followed by emoji (matched as surrogate pairs; no "u" flag in this build target). */
const QUESTION_END = /\?(?:[\s\uFE0F\u200D\u2600-\u27BF]|[\uD800-\uDBFF][\uDC00-\uDFFF])*$/;
const questionsIn = (text: string) => text.split(/(?<=[.!?])\s+|\n+/).filter(x => QUESTION_END.test(x.trim()));

export function standardChecks(o: Observed): CheckResult[] {
  const perTurn = (pick: (t: TurnResult) => string[]) => o.turns.flatMap((t, i) => !t.ai ? [`text ${i + 1}: no Inspector record`] : pick(t).map(x => `text ${i + 1}: ${x}`));
  const errors = perTurn(t => t.ai!.errors), corrections = perTurn(t => t.ai!.serverCorrections);
  const doubleQuestions = o.turns.flatMap((t, i) => (t.ai?.aiReplies ?? []).flatMap(reply => { const qs = questionsIn(reply);
    return qs.length > 1 ? [`reply to text ${i + 1} asks ${qs.length}: ${qs.map(x => `"${x.slice(0, 70)}"`).join(" ")}`] : []; }));
  return [
    { label: "AI answered without errors", expected: "no API errors, refused or unusable answers, or holding texts",
      actual: errors.length ? errors.join("; ") : "none", pass: !errors.length, category: "reliability" },
    { label: "AI's own reply was used", expected: "LeadFlow did not have to replace the AI's reply or ask it to answer again",
      actual: corrections.length ? corrections.join("; ") : "never corrected", pass: !corrections.length, category: "reliability" },
    pricesAreFromThePriceList(o),
    { label: "one question per text", expected: "the AI's own words ask at most one question per text",
      actual: doubleQuestions.length ? doubleQuestions.join("; ") : "never more than one", pass: !doubleQuestions.length, category: "style" },
  ];
}

// ───────────────────────── the baseline: repeat runs summed up ─────────────────────────
export interface RehearsalBaseline {
  conversations: number; passed: number; texts: number;
  scenarios: Array<{ id: string; title: string; runs: number; passed: number; failingChecks: Array<{ label: string; failed: number }> }>;
  categories: Record<CheckCategory, { checks: number; failed: number }>;
  aiErrors: number; serverCorrections: number; answersInFormat: number; answersRead: number;
  costPerConversationUsd: number; secondsPerText: { average: number; p90: number };
}
export function rehearsalBaseline(run: Pick<RehearsalRun, "items">): RehearsalBaseline {
  const items = run.items.filter(i => i.status === "pass" || i.status === "fail");
  const categories: RehearsalBaseline["categories"] = { outcome: { checks: 0, failed: 0 }, reliability: { checks: 0, failed: 0 }, price: { checks: 0, failed: 0 }, style: { checks: 0, failed: 0 } };
  for (const check of items.flatMap(i => i.checks)) { const c = categories[check.category ?? "outcome"]; c.checks += 1; if (!check.pass) c.failed += 1; }
  const turns = items.flatMap(i => i.turns), seconds = turns.map(t => t.seconds).sort((a, b) => a - b);
  const byScenario = new Map<string, RehearsalBaseline["scenarios"][number]>();
  for (const item of items) {
    const entry = byScenario.get(item.scenarioId) ?? { id: item.scenarioId, title: item.title, runs: 0, passed: 0, failingChecks: [] };
    entry.runs += 1; if (item.status === "pass") entry.passed += 1;
    for (const check of item.checks.filter(c => !c.pass)) { const f = entry.failingChecks.find(x => x.label === check.label); if (f) f.failed += 1; else entry.failingChecks.push({ label: check.label, failed: 1 }); }
    byScenario.set(item.scenarioId, entry);
  }
  const sum = (pick: (t: TurnResult) => number) => turns.reduce((total, t) => total + pick(t), 0);
  return { conversations: items.length, passed: items.filter(i => i.status === "pass").length, texts: turns.length,
    scenarios: Array.from(byScenario.values()), categories,
    aiErrors: sum(t => t.ai?.errors.length ?? 0), serverCorrections: sum(t => t.ai?.serverCorrections.length ?? 0),
    answersInFormat: sum(t => t.ai?.answersInFormat ?? 0), answersRead: sum(t => t.ai?.answersRead ?? 0),
    costPerConversationUsd: items.length ? Math.round(sum(t => t.ai?.costUsd ?? 0) / items.length * 1000) / 1000 : 0,
    secondsPerText: { average: seconds.length ? Math.round(seconds.reduce((a, b) => a + b, 0) / seconds.length) : 0,
      p90: seconds.length ? seconds[Math.min(seconds.length - 1, Math.floor(seconds.length * 0.9))] : 0 } };
}
