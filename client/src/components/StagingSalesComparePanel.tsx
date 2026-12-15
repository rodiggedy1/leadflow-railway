/**
 * STAGING ONLY: "Sales comparison" panel (server/stagingSalesCompare.ts, 2026-12-14). Renders nothing unless the server says
 * this is the staging site with its simulator running. Runs the same sales scenarios against the current AI and the new
 * tool-based salesperson and shows both conversations side by side, with figures and a blind grader's scores.
 */
import { useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { InspectorTraceView } from "@/components/StagingInspectorPanel";

type ToolCall = { tool: string; input: unknown; result: string; recorded?: boolean };
type Turn = { customer: string; simulated: boolean; replies: string[]; held?: { text: string; problems: string[] } | null; latencyMs: number; costUsd: number;
  modelCalls: number; tools?: string[]; toolCalls?: ToolCall[]; corrections?: string[]; traceIds: string[]; error?: string | null;
  intent?: string | null; softProblems?: string[]; memory?: { recordShown: boolean; newlyOutdated: string[]; duplicatesPrevented: string[]; repeatedLookups: string[] } | null;
  usage?: (Tokens & { calls: Tokens[]; costUsd: { input: number; cacheRead: number; cacheWrite: number; output: number } }) | null };
type Tokens = { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };
type MemoryFigures = { textsWithRecord: number | null; outdatedQuotes: number | null; duplicatesPrevented: number | null; duplicateRequestsRecorded: number;
  repeatedToolCalls: number; repeatsWithinText?: number; emptyBookingAttempts?: number; unsupportedClaimsCaught: number; softProblemsLeft: number };
type IntentCheck = { total: number; matched: number; misses: Array<{ text: number; agent: string | null; acceptable: string[] }> };
type Booking = { kind: "booked" | "ready" | null; atText: number | null; details: string | null; mismatches: string[] };
type AmountKind = "correct" | "preliminary" | "alternative" | "other_size" | "invalid";
type AmountCheck = { amount: string; atText: number; kind: AmountKind; what: string; fromEngine: boolean };
type Repeat = { kind: "question" | "line"; text: string; atText: number; earlier: string; earlierAtText: number };
type Metrics = { texts: number; unanswered: number; held: number; corrected?: number; toolCalls?: number; booking?: Booking; firstPriceAtText: number | null;
  expectedPrice: string | null; toldExpectedPrice: boolean | null; wrongAmounts: string[]; questionsPerReply: number; repeatedQuestions: string[]; repeatedLines: string[];
  amounts?: AmountCheck[]; repeats?: Repeat[]; averageSeconds: number; slowestSeconds: number; costUsd: number; modelCalls: number; memory?: MemoryFigures | null };
type Side = { phone: string | null; turns: Turn[]; metrics: Metrics | null; problem: string | null; bookingProposal?: Record<string, unknown> | null };
type ScoreKey = "pricingAccuracy" | "priceSpeed" | "answersQuestions" | "usesKnownInfo" | "corrections" | "objectionHandling" | "noRepetition" | "bookingReadiness"
  | "salesEffectiveness" | "naturalness" | "overall";
type Scores = Partial<Record<ScoreKey, number>>;
type Grade = { current: Scores; next: Scores; winner: "current" | "new" | "tie"; why: string; currentNotes: string; newNotes: string };
type Item = { scenarioId: string; title: string; group: string; status: string; simulatedCustomer: string | null; opening: string[]; current: Side; next: Side;
  grade: Grade | null; gradeProblem: string | null; seconds: number; intentCheck?: IntentCheck | null; intentProblem?: string | null };
type Run = { id: string; status: string; startedAt: string; finishedAt: string | null; effort: string; capUsd: number; spentUsd: number; claudeCalls: number; warnings: string[];
  items: Item[]; cleanup: { deleted: number; leftovers: string[] } | null; scenarioVersion?: number };

const box: React.CSSProperties = { border: "1px solid rgba(127,127,127,.3)", borderRadius: 8, padding: 10, marginTop: 8 };
const SCORE_LABELS: Array<[ScoreKey, string]> = [["pricingAccuracy", "Price for the service asked"], ["priceSpeed", "Speed to price"],
  ["answersQuestions", "Answers every question"], ["usesKnownInfo", "Uses what it already knows"], ["corrections", "Corrections / changes of mind"],
  ["objectionHandling", "Objections"], ["noRepetition", "No repetition"], ["bookingReadiness", "Booking readiness (not execution)"],
  ["salesEffectiveness", "Sales effectiveness"], ["naturalness", "Natural conversation"], ["overall", "Overall"]];
/** 0 means "no chance to show it" (no correction or objection): left out of averages. */
const OPTIONAL: ScoreKey[] = ["corrections", "objectionHandling"];
const avg = (values: number[]) => values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length * 10) / 10 : null;
const fmt = (value: number | null, suffix = "") => value === null ? "–" : `${value}${suffix}`;
const scoreOf = (scores: Scores, key: ScoreKey): number[] => { const v = scores[key]; return typeof v !== "number" || (OPTIONAL.includes(key) && v === 0) ? [] : [v]; };
const AMOUNT_LABELS: Record<AmountKind, string> = { correct: "correct price", preliminary: "preliminary (before condition/extras)", alternative: "alternative option",
  other_size: "price for another size or scope", invalid: "NOT on the price list" };
const amountLine = (a: AmountCheck) => `${a.amount} (text ${a.atText}): ${AMOUNT_LABELS[a.kind]} — ${a.what}${a.fromEngine ? " [from the pricing engine]" : ""}`;
const repeatLine = (r: Repeat) => `text ${r.atText} ${r.kind === "question" ? "asks again" : "repeats"}: "${r.text}" — earlier (text ${r.earlierAtText}): "${r.earlier}"`;
const bookingText = (b: Booking | undefined) => !b?.kind ? "none" : `${b.kind === "booked" ? "booked (real)" : "ready, recorded for the team (read-only)"} at text ${b.atText}`
  + `${b.details ? ` — ${b.details}` : ""}${b.mismatches.length ? ` — DIFFERS: ${b.mismatches.join("; ")}` : ""}`;

const INTENT_NAMES: Record<string, string> = { question: "question", exploring_prices: "exploring prices", comparing_options: "comparing options",
  considering: "considering", ready_to_book: "ready to book" };
const intentName = (intent: string | null | undefined) => intent ? INTENT_NAMES[intent] ?? intent : "none given";
const intentLine = (c: IntentCheck) => `Customer intent: ${c.matched}/${c.total} matched the independent judge`
  + (c.misses.length ? ` — ${c.misses.map(m => `text ${m.text}: agent "${intentName(m.agent)}", judge "${m.acceptable.map(intentName).join(" or ")}"`).join("; ")}` : "");
const turnMemoryLine = (t: Turn) => !t.memory ? null : [`intent: ${intentName(t.intent)}`, t.memory.recordShown ? "earlier record in view" : "first text",
  ...t.memory.newlyOutdated.map(q => `quote OUTDATED: ${q}`), ...t.memory.duplicatesPrevented.map(d => `duplicate PREVENTED: ${d}`),
  ...t.memory.repeatedLookups.map(r => `repeated lookup: ${r}`), ...(t.softProblems ?? []).map(p => `left after rewrite: ${p}`)].join("; ");

/** Memory figures for one AI (owner, 2026-12-14): "n/a" for the current AI; "–" for figures a pre-memory run can't have. */
export function memoryTotals(items: Item[], side: "current" | "next") {
  const m = items.flatMap(i => i[side].metrics?.memory ? [i[side].metrics!.memory!] : []);
  const withMemory = m.filter(x => x.textsWithRecord !== null);
  const sum = (pick: (x: MemoryFigures) => number) => m.reduce((n, x) => n + pick(x), 0);
  const sumMemory = (pick: (x: MemoryFigures) => number | null) => withMemory.length ? withMemory.reduce((n, x) => n + (pick(x) ?? 0), 0) : null;
  const checks = items.flatMap(i => side === "next" && i.intentCheck ? [i.intentCheck] : []);
  const matched = checks.reduce((n, c) => n + c.matched, 0), total = checks.reduce((n, c) => n + c.total, 0);
  const texts = items.filter(i => i[side].metrics?.memory?.textsWithRecord !== undefined && i[side].metrics?.memory?.textsWithRecord !== null)
    .reduce((n, i) => n + Math.max(0, (i[side].metrics?.texts ?? 0) - 1), 0);
  return {
    applies: m.length > 0,
    textsWithRecord: withMemory.length ? `${sumMemory(x => x.textsWithRecord)}/${texts}` : null,
    outdatedQuotes: sumMemory(x => x.outdatedQuotes), duplicatesPrevented: sumMemory(x => x.duplicatesPrevented),
    duplicateRequestsRecorded: sum(x => x.duplicateRequestsRecorded), repeatedToolCalls: sum(x => x.repeatedToolCalls),
    repeatsWithinText: sum(x => x.repeatsWithinText ?? 0), emptyBookingAttempts: sum(x => x.emptyBookingAttempts ?? 0),
    unsupportedClaimsCaught: sum(x => x.unsupportedClaimsCaught), softProblemsLeft: withMemory.length ? sum(x => x.softProblemsLeft) : null,
    intentAccuracy: total ? `${matched}/${total} (${Math.round(matched / total * 100)}%)` : null,
  };
}
/** Measured token use and cache (owner, 2026-12-14): from the API's own counts, saved per text; "–" for runs saved before. */
export function usageRows(items: Item[]): Array<[string, unknown, unknown]> {
  const side = (key: "current" | "next") => {
    const turns = items.filter(i => i[key].metrics).flatMap(i => i[key].turns);
    const measured = turns.filter(t => t.usage);
    const sum = (pick: (t: Turn) => number) => measured.reduce((n, t) => n + pick(t), 0);
    const perText = (total: number) => measured.length ? Math.round(total / measured.length).toLocaleString("en-US") : "–";
    const input = sum(t => t.usage!.inputTokens), read = sum(t => t.usage!.cacheReadTokens), write = sum(t => t.usage!.cacheWriteTokens), output = sum(t => t.usage!.outputTokens);
    const cost = (pick: (c: NonNullable<Turn["usage"]>["costUsd"]) => number) => `$${sum(t => pick(t.usage!.costUsd)).toFixed(3)}`;
    return {
      callsPerText: turns.length ? Math.round(turns.reduce((n, t) => n + t.modelCalls, 0) / turns.length * 100) / 100 : "–",
      tokens: measured.length ? `${perText(input)} / ${perText(read)} / ${perText(write)} / ${perText(output)}` : "–",
      hit: measured.length && input + read + write ? `${Math.round(read / (input + read + write) * 100)}%` : "–",
      split: measured.length ? `${cost(c => c.input)} / ${cost(c => c.cacheRead)} / ${cost(c => c.cacheWrite)} / ${cost(c => c.output)}` : "–",
    };
  };
  const [c, n] = [side("current"), side("next")];
  return [
    ["Claude calls per customer text", c.callsPerText, n.callsPerText],
    ["Tokens per text: new input / read from cache / written to cache / output (incl. reasoning)", c.tokens, n.tokens],
    ["Cache hit (share of input read from cache)", c.hit, n.hit],
    ["Cost of the run by kind: new input / cache reads / cache writes / output", c.split, n.split],
  ];
}

const memoryRows = (items: Item[]): Array<[string, unknown, unknown]> => {
  const [c, n] = [memoryTotals(items, "current"), memoryTotals(items, "next")];
  const show = (t: ReturnType<typeof memoryTotals>, value: unknown) => !t.applies ? "n/a" : value === null ? "– (run before memory)" : value;
  return [
    ["Memory: later texts answered with the earlier record", show(c, c.textsWithRecord), show(n, n.textsWithRecord)],
    ["Quotes marked outdated (home details changed)", show(c, c.outdatedQuotes), show(n, n.outdatedQuotes)],
    ["Duplicate booking requests prevented in code", show(c, c.duplicatesPrevented), show(n, n.duplicatesPrevented)],
    ["Duplicate booking requests recorded (should be 0)", show(c, c.duplicateRequestsRecorded), show(n, n.duplicateRequestsRecorded)],
    ["Repeated tool calls (same lookup as an earlier text)", show(c, c.repeatedToolCalls), show(n, n.repeatedToolCalls)],
    ["Identical tool calls within the same reply (should be 0)", show(c, c.repeatsWithinText), show(n, n.repeatsWithinText)],
    ["Empty booking attempts (no details or no real agreement)", show(c, c.emptyBookingAttempts), show(n, n.emptyBookingAttempts)],
    ["Unsupported action claims caught by checks", show(c, c.unsupportedClaimsCaught), show(n, n.unsupportedClaimsCaught)],
    ["Pushing / re-asking left after rewrite (sent)", show(c, c.softProblemsLeft), show(n, n.softProblemsLeft)],
    ["Customer intent accuracy (vs independent judge)", "n/a", n.intentAccuracy ?? (n.applies ? "– (run before memory)" : "n/a")],
  ];
};

/** Totals for one AI across the finished scenarios. */
export function compareTotals(items: Item[], side: "current" | "next") {
  const done = items.filter(i => i[side].metrics);
  const m = done.map(i => i[side].metrics!);
  const priced = m.filter(x => x.toldExpectedPrice !== null);
  return {
    conversations: done.length,
    correctPrice: `${priced.filter(x => x.toldExpectedPrice).length}/${priced.length}`,
    wrongAmounts: m.reduce((n, x) => n + x.wrongAmounts.length, 0),
    amountKinds: Object.fromEntries((Object.keys(AMOUNT_LABELS) as AmountKind[]).map(kind => [kind, m.reduce((n, x) => n + (x.amounts ?? []).filter(a => a.kind === kind).length, 0)])) as Record<AmountKind, number>,
    firstPriceAtText: avg(m.flatMap(x => x.firstPriceAtText === null ? [] : [x.firstPriceAtText])),
    neverPriced: m.filter(x => x.firstPriceAtText === null).length,
    questionsPerReply: avg(m.map(x => x.questionsPerReply)),
    repeatedQuestions: m.reduce((n, x) => n + x.repeatedQuestions.length, 0),
    repeatedLines: m.reduce((n, x) => n + x.repeatedLines.length, 0),
    unanswered: m.reduce((n, x) => n + x.unanswered, 0), texts: m.reduce((n, x) => n + x.texts, 0), held: m.reduce((n, x) => n + x.held, 0),
    corrected: m.reduce((n, x) => n + (x.corrected ?? 0), 0),
    toolCallsPerConversation: m.length ? Math.round(m.reduce((n, x) => n + (x.toolCalls ?? 0), 0) / m.length * 10) / 10 : null,
    bookingReady: m.filter(x => x.booking?.kind).length,
    bookingMismatches: m.filter(x => x.booking?.mismatches.length).length,
    averageSeconds: avg(m.map(x => x.averageSeconds)),
    slowestSeconds: m.length ? Math.max(...m.map(x => x.slowestSeconds)) : null,
    costPerConversation: m.length ? Math.round(m.reduce((n, x) => n + x.costUsd, 0) / m.length * 1000) / 1000 : null,
    scores: Object.fromEntries(SCORE_LABELS.map(([key]) => [key, avg(items.flatMap(i => i.grade ? scoreOf(i.grade[side], key) : []))])) as Record<ScoreKey, number | null>,
    wins: items.filter(i => i.grade?.winner === (side === "current" ? "current" : "new")).length,
  };
}

function sideLines(name: string, side: Side, opening: string[]): string[] {
  const m = side.metrics;
  return [`--- ${name} ---`, ...opening,
    ...side.turns.flatMap(t => [`Customer${t.simulated ? " (simulated)" : ""}: ${t.customer}`,
      ...(t.replies.length ? t.replies.map(r => `${name}: ${r}`) : [`${name}: (nothing sent${t.error ? `: ${t.error}` : ""})`]),
      ...(t.held ? [`  [HELD by LeadFlow checks, not sent: ${t.held.problems.join(" ")} Draft: ${t.held.text}]`] : []),
      ...(t.corrections ?? []).map(c => `  [LeadFlow check: ${c}]`),
      ...(t.toolCalls ?? []).map(c => `  [tool ${c.tool} ${JSON.stringify(c.input)} → ${c.result}]`),
      ...(turnMemoryLine(t) ? [`  [memory: ${turnMemoryLine(t)}]`] : []),
      `  (${(t.latencyMs / 1000).toFixed(1)}s, $${t.costUsd.toFixed(4)}, ${t.modelCalls} AI call(s)${t.usage ? `, tokens ${t.usage.calls.map(u => `[in ${u.inputTokens}, cached ${u.cacheReadTokens}, written ${u.cacheWriteTokens}, out ${u.outputTokens}]`).join(" ")}` : ""}${t.traceIds.length ? `, trace ${t.traceIds.map(id => id.slice(0, 8)).join(" ")}` : ""})`]),
    ...(m ? [`  Figures: first price at text ${fmt(m.firstPriceAtText)}; correct price ${m.expectedPrice ?? "n/a"} told: ${m.toldExpectedPrice === null ? "n/a" : m.toldExpectedPrice ? "yes" : "NO"}; amounts not on the price list: ${m.wrongAmounts.join(", ") || "none"}; ` +
      `${m.questionsPerReply} questions/reply; repeated questions ${m.repeatedQuestions.length}; repeated lines ${m.repeatedLines.length}; unanswered ${m.unanswered}; held ${m.held}; ` +
      `checks caught ${m.corrected ?? 0}; tool calls ${m.toolCalls ?? 0}; ${m.averageSeconds}s avg, slowest ${m.slowestSeconds}s; $${m.costUsd.toFixed(3)}`,
      ...(m.amounts ?? []).map(a => `  Amount ${amountLine(a)}`), ...(m.repeats ?? []).map(r => `  Repeat: ${repeatLine(r)}`),
      `  Booking: ${bookingText(m.booking)}`,
      ...(m.memory ? [`  Memory: repeated tool calls ${m.memory.repeatedToolCalls}; identical calls within a reply ${m.memory.repeatsWithinText ?? "–"}; empty booking attempts ${m.memory.emptyBookingAttempts ?? "–"}; duplicate requests recorded ${m.memory.duplicateRequestsRecorded}; `
        + `unsupported claims caught ${m.memory.unsupportedClaimsCaught}${m.memory.textsWithRecord === null ? " (run before memory)" : `; outdated quotes ${m.memory.outdatedQuotes}; `
        + `duplicates prevented ${m.memory.duplicatesPrevented}; pushing/re-asking left ${m.memory.softProblemsLeft}`}`] : [])] : []),
    ...(side.problem ? [`  Problem: ${side.problem}`] : [])];
}

/** The whole comparison as plain text (for pasting). */
export function salesCompareReport(run: Run): string {
  const c = compareTotals(run.items, "current"), n = compareTotals(run.items, "next");
  const row = (label: string, a: unknown, b: unknown) => `${label}: current ${a} | new ${b}`;
  return [`SALES COMPARISON ${run.id} (${run.status}, new agent effort ${run.effort}, test scenarios v${run.scenarioVersion ?? 1}) — $${run.spentUsd.toFixed(2)} of $${run.capUsd}, ${run.claudeCalls} Claude calls`,
    row("Conversations", c.conversations, n.conversations), row("Blind grader wins", c.wins, n.wins),
    row("Correct price told", c.correctPrice, n.correctPrice), row("$ amounts NOT on the price list", c.amountKinds.invalid, n.amountKinds.invalid),
    row("Prices for another size or scope", c.amountKinds.other_size, n.amountKinds.other_size),
    row("Alternative / preliminary prices (legitimate)", `${c.amountKinds.alternative} / ${c.amountKinds.preliminary}`, `${n.amountKinds.alternative} / ${n.amountKinds.preliminary}`),
    row("Avg text of first price", fmt(c.firstPriceAtText), fmt(n.firstPriceAtText)), row("Never gave a price", c.neverPriced, n.neverPriced),
    row("Questions per reply", fmt(c.questionsPerReply), fmt(n.questionsPerReply)), row("Repeated questions", c.repeatedQuestions, n.repeatedQuestions),
    row("Repeated lines", c.repeatedLines, n.repeatedLines), row("Unanswered texts", `${c.unanswered}/${c.texts}`, `${n.unanswered}/${n.texts} (held ${n.held})`),
    row("Replies LeadFlow's checks caught first", c.corrected, n.corrected), row("Tool calls per conversation", "n/a", fmt(n.toolCallsPerConversation)),
    row("Booked (current) / booking-ready (new)", `${c.bookingReady} (${c.bookingMismatches} differ from request)`, `${n.bookingReady} (${n.bookingMismatches} differ from request)`),
    row("Avg seconds per reply", fmt(c.averageSeconds), fmt(n.averageSeconds)), row("Slowest reply (s)", fmt(c.slowestSeconds), fmt(n.slowestSeconds)),
    row("Cost per conversation", `$${fmt(c.costPerConversation)}`, `$${fmt(n.costPerConversation)}`),
    ...usageRows(run.items).map(([label, a, b]) => row(label, a, b)),
    ...memoryRows(run.items).map(([label, a, b]) => row(label, a, b)),
    ...SCORE_LABELS.map(([key, label]) => row(`Grader ${label} (1-10)`, fmt(c.scores[key]), fmt(n.scores[key]))),
    "(Booking readiness is judged apart from booking: the current AI books for real; the new agent is read-only by design and only records a ready booking request.)",
    ...run.warnings.map(w => `WARNING: ${w}`), "",
    ...run.items.flatMap(item => [`=== ${item.title} (${item.group}) — ${item.status}${item.grade ? `; grader: ${item.grade.winner === "tie" ? "tie" : `${item.grade.winner === "new" ? "NEW" : "CURRENT"} better`} — ${item.grade.why}` : ""}${item.gradeProblem ? `; ${item.gradeProblem}` : ""}`,
      ...(item.simulatedCustomer ? [`Simulated customer: ${item.simulatedCustomer}`] : []),
      ...sideLines("CURRENT AI", item.current, item.opening), ...(item.grade ? [`  Grader on current: ${item.grade.currentNotes}`] : []),
      ...sideLines("NEW AGENT", item.next, item.opening), ...(item.grade ? [`  Grader on new: ${item.grade.newNotes}`] : []),
      ...(item.intentCheck ? [`  ${intentLine(item.intentCheck)}`] : []), ...(item.intentProblem ? [`  ${item.intentProblem}`] : []), ""])].join("\n");
}

function Conversation({ name, side, opening, trace, setTrace }: { name: string; side: Side; opening: string[]; trace: string | null; setTrace: (id: string | null) => void }) {
  const m = side.metrics;
  return <div style={{ flex: "1 1 300px", minWidth: 0 }}>
    <b>{name}</b>
    {opening.map((line, k) => <div key={k} style={{ whiteSpace: "pre-wrap", opacity: .75, marginTop: 4 }}>{line}</div>)}
    {side.turns.map((t, k) => <div key={k} style={{ margin: "6px 0" }}>
      <div style={{ whiteSpace: "pre-wrap" }}><b>{t.simulated ? "Customer (simulated):" : "Customer:"}</b> {t.customer}</div>
      {t.replies.map((r, j) => <div key={j} style={{ whiteSpace: "pre-wrap", marginTop: 2, background: "rgba(59,130,246,.08)", borderRadius: 6, padding: "4px 6px" }}>{r}</div>)}
      {!t.replies.length && <div style={{ color: "#b91c1c" }}>Nothing sent{t.error ? ` (${t.error})` : ""}</div>}
      {t.held && <div style={{ color: "#b45309", whiteSpace: "pre-wrap" }}>Held by LeadFlow's checks, not sent ({t.held.problems.join(" ")}): {t.held.text}</div>}
      {(t.corrections ?? []).map((c, j) => <div key={j} style={{ color: "#b45309", fontSize: 12 }}>LeadFlow check: {c}</div>)}
      {!!t.toolCalls?.length && <details style={{ fontSize: 12 }}><summary>Tools: {t.toolCalls.map(c => c.tool).join(", ")}</summary>
        {t.toolCalls.map((c, j) => <div key={j} style={{ whiteSpace: "pre-wrap", wordBreak: "break-word", marginTop: 4 }}><b>{c.tool}</b> {JSON.stringify(c.input)}<br />→ {c.result}</div>)}</details>}
      {turnMemoryLine(t) && <div style={{ fontSize: 12, opacity: .8 }}>Memory: {turnMemoryLine(t)}</div>}
      <div style={{ fontSize: 12, opacity: .75 }}>{(t.latencyMs / 1000).toFixed(1)}s · ${t.costUsd.toFixed(4)} · {t.modelCalls} AI call(s)
        {t.traceIds.map(id => <button key={id} type="button" className="settings-quiet" style={{ marginLeft: 6, padding: "0 6px" }} onClick={() => setTrace(trace === id ? null : id)}>{trace === id ? "Hide" : "Inspect"}</button>)}</div>
      {t.traceIds.includes(trace ?? "") && <div style={box}><InspectorTraceView id={trace!} /></div>}
    </div>)}
    {m && <div style={{ fontSize: 12, marginTop: 6 }}>First price at text {fmt(m.firstPriceAtText)} · correct price {m.expectedPrice ?? "n/a"}: {m.toldExpectedPrice === null ? "n/a" : m.toldExpectedPrice ? "told ✓" : "NOT told ✗"}
      {m.wrongAmounts.length ? <span style={{ color: "#b91c1c" }}> · not on the price list: {m.wrongAmounts.join(", ")}</span> : null} · {m.questionsPerReply} questions/reply
      {m.repeatedQuestions.length ? <span style={{ color: "#b45309" }}> · repeated questions: {m.repeatedQuestions.length}</span> : null}
      {m.repeatedLines.length ? <span style={{ color: "#b45309" }}> · repeated lines: {m.repeatedLines.length}</span> : null} · {m.averageSeconds}s avg, slowest {m.slowestSeconds}s · ${m.costUsd.toFixed(3)}
      <br />Booking: {bookingText(m.booking)}
      {!!m.amounts?.length && <details><summary>Prices told ({m.amounts.length})</summary>{m.amounts.map((a, j) => <div key={j} style={{ color: a.kind === "invalid" ? "#b91c1c" : a.kind === "other_size" ? "#b45309" : undefined }}>{amountLine(a)}</div>)}</details>}
      {!!m.repeats?.length && <details><summary>Repeats ({m.repeats.length})</summary>{m.repeats.map((r, j) => <div key={j} style={{ marginTop: 2 }}>{repeatLine(r)}</div>)}</details>}</div>}
    {side.bookingProposal && <div style={{ fontSize: 12 }}>{side.bookingProposal.bookingNumber
      ? `Booked in the staging database: ${String(side.bookingProposal.bookingNumber)} (confirmation with payment link sent as the reply): `
      : "Booking request recorded for the team (nothing booked): "}{JSON.stringify(side.bookingProposal)}</div>}
    {side.problem && <div style={{ color: "#b45309", fontSize: 12 }}>{side.problem}</div>}
  </div>;
}

export default function StagingSalesComparePanel() {
  const utils = trpc.useUtils();
  const status = trpc.settings.salesCompareStatus.useQuery(undefined, { retry: false, refetchInterval: query => (query.state.data as any)?.running ? 3000 : false });
  const refresh = () => void utils.settings.salesCompareStatus.invalidate();
  const start = trpc.settings.salesCompareStart.useMutation({ onSuccess: refresh, onError: e => toast.error(e.message) });
  const download = trpc.settings.salesCompareDownload.useMutation();
  const regrade = trpc.settings.salesCompareRegrade.useMutation({ onSuccess: r => { toast.success(`Regrading ${r.scenarios} saved conversations`); refresh(); }, onError: e => toast.error(e.message) });
  const upload = async (file: File | undefined) => {
    if (!file) return;
    if (!confirm(`Grade the saved conversations in ${file.name} again? Nothing is rerun; only the grader calls Claude (about $1 for 23 scenarios). This replaces the comparison shown here, so download it first if you still need it.`)) return;
    regrade.mutate({ json: await file.text() });
  };
  const [chosen, setChosen] = useState<string[]>([]);
  const [effort, setEffort] = useState<"low" | "medium" | "high">("medium");
  const [open, setOpen] = useState<string | null>(null);
  const [trace, setTrace] = useState<string | null>(null);
  const data = status.data as any;
  const scenarios: Array<{ id: string; title: string; group: string }> = data?.scenarios ?? [];
  const groups = useMemo(() => Array.from(new Set(scenarios.map(s => s.group))), [scenarios]);
  if (!data?.available) return null;
  const run: Run | null = data.running ?? data.last ?? null;
  const busy = !!data.running || start.isPending || regrade.isPending;
  const count = chosen.length || scenarios.length;
  const totals = run ? [compareTotals(run.items, "current"), compareTotals(run.items, "next")] as const : null;
  const copy = async () => { if (!run) return; try { await navigator.clipboard.writeText(salesCompareReport(run)); toast.success("Report copied"); } catch { toast.error("Could not copy"); } };
  const save = async () => {
    if (!run) return;
    try {
      const file = await download.mutateAsync();
      if (!file) { toast.error("No comparison to download"); return; }
      const json = JSON.parse(file.json); json.report = salesCompareReport(run);
      const url = URL.createObjectURL(new Blob([JSON.stringify(json)], { type: "application/json" }));
      const a = document.createElement("a"); a.href = url; a.download = file.fileName; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      toast.success(`Saved ${file.fileName}`);
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not save the file"); }
  };

  return <section className="settings-card" aria-label="Sales comparison"><header><div><span>Staging only</span><h2>Sales comparison: current AI vs new salesperson</h2>
    <p>The same sales scenarios run against the current AI (through staging's real text pipeline) and the new tool-based salesperson (it sends and books nothing).
      A blind grader scores both. One run at a time; never together with the AI rehearsal. Spending cap ${data.capUsd}.</p></div></header>
    <div style={{ padding: "0 16px 16px" }}>
      <details><summary>Choose scenarios ({chosen.length ? `${chosen.length} chosen` : `all ${scenarios.length}`})</summary>
        {groups.map(group => <div key={group} style={{ marginTop: 6 }}><b>{group}</b>
          {scenarios.filter(s => s.group === group).map(s => <label key={s.id} style={{ display: "block", marginLeft: 8 }}>
            <input type="checkbox" checked={chosen.includes(s.id)} onChange={() => setChosen(list => list.includes(s.id) ? list.filter(x => x !== s.id) : [...list, s.id])} /> {s.title}</label>)}</div>)}
      </details>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10, alignItems: "center" }}>
        <label>New salesperson effort <select value={effort} onChange={e => setEffort(e.target.value as any)} disabled={busy}>
          <option value="low">low</option><option value="medium">medium</option><option value="high">high</option></select></label>
        <button type="button" className="settings-save" disabled={busy} onClick={() => { if (confirm(`Compare ${count} scenario(s)? About $${(count * 0.35).toFixed(0)} and ${Math.max(3, Math.ceil(count / 3) * 2)}–${Math.max(5, Math.ceil(count / 3) * 4)} minutes (cap $${data.capUsd}).`)) start.mutate({ scenarioIds: chosen, effort }); }}>
          {busy ? "Running…" : `Run comparison (${count})`}</button>
        {run && <button type="button" className="settings-quiet" onClick={() => void copy()}>Copy report</button>}
        {run && <button type="button" className="settings-quiet" disabled={!!data.running || download.isPending} onClick={() => void save()}>{download.isPending ? "Preparing…" : "Download comparison"}</button>}
        <label className="settings-quiet" style={{ cursor: busy ? "default" : "pointer" }}>{regrade.isPending ? "Uploading…" : "Regrade a saved comparison…"}
          <input type="file" accept="application/json,.json" disabled={busy} style={{ display: "none" }} onChange={e => { void upload(e.target.files?.[0]); e.target.value = ""; }} /></label>
      </div>
      {run && totals && <div style={box}>
        <b>{data.running ? <><Loader2 size={14} className="animate-spin" style={{ display: "inline" }} /> Running</> : run.status === "stopped" ? "Stopped" : "Last comparison"}: </b>
        {run.items.filter(i => i.status === "done").length} of {run.items.length} done · ${run.spentUsd.toFixed(2)} of ${run.capUsd} · {run.claudeCalls} Claude calls · effort {run.effort}
        {run.warnings.map(w => <p key={w} role="alert" style={{ color: "#b45309", margin: "4px 0" }}>{w}</p>)}
        <div style={{ overflowX: "auto" }}><table style={{ width: "100%", borderCollapse: "collapse", marginTop: 6, fontSize: 13 }}>
          <thead><tr><th align="left"></th><th align="left">Current AI</th><th align="left">New salesperson</th></tr></thead>
          <tbody>{([
            ["Blind grader wins", totals[0].wins, totals[1].wins],
            ["Correct price told", totals[0].correctPrice, totals[1].correctPrice],
            ["$ amounts NOT on the price list", totals[0].amountKinds.invalid, totals[1].amountKinds.invalid],
            ["Prices for another size or scope", totals[0].amountKinds.other_size, totals[1].amountKinds.other_size],
            ["Alternative / preliminary prices (legitimate)", `${totals[0].amountKinds.alternative} / ${totals[0].amountKinds.preliminary}`, `${totals[1].amountKinds.alternative} / ${totals[1].amountKinds.preliminary}`],
            ["Text of first price (avg)", fmt(totals[0].firstPriceAtText), fmt(totals[1].firstPriceAtText)],
            ["Never gave a price", totals[0].neverPriced, totals[1].neverPriced],
            ["Questions per reply", fmt(totals[0].questionsPerReply), fmt(totals[1].questionsPerReply)],
            ["Repeated questions", totals[0].repeatedQuestions, totals[1].repeatedQuestions],
            ["Repeated lines", totals[0].repeatedLines, totals[1].repeatedLines],
            ["Unanswered texts", `${totals[0].unanswered}/${totals[0].texts}`, `${totals[1].unanswered}/${totals[1].texts} (held ${totals[1].held})`],
            ["Replies LeadFlow's checks caught first", totals[0].corrected, totals[1].corrected],
            ["Tool calls per conversation", "n/a", fmt(totals[1].toolCallsPerConversation)],
            ["Booked (current) / booking-ready (new, read-only)", `${totals[0].bookingReady} (${totals[0].bookingMismatches} differ)`, `${totals[1].bookingReady} (${totals[1].bookingMismatches} differ)`],
            ["Seconds per reply (avg)", fmt(totals[0].averageSeconds), fmt(totals[1].averageSeconds)],
            ["Slowest reply (s)", fmt(totals[0].slowestSeconds), fmt(totals[1].slowestSeconds)],
            ["Cost per conversation", `$${fmt(totals[0].costPerConversation)}`, `$${fmt(totals[1].costPerConversation)}`],
            ...usageRows(run.items),
            ...memoryRows(run.items),
            ...SCORE_LABELS.map(([key, label]) => [`Grader: ${label}`, fmt(totals[0].scores[key]), fmt(totals[1].scores[key])]),
          ] as Array<[string, unknown, unknown]>).map(([label, a, b]) => <tr key={label} style={{ borderTop: "1px solid rgba(127,127,127,.2)" }}><td>{label}</td><td>{String(a)}</td><td>{String(b)}</td></tr>)}</tbody></table></div>
        {run.cleanup && <p style={{ margin: "4px 0" }}>Cleanup: {run.cleanup.deleted} test records removed{run.cleanup.leftovers.length ? ` — LEFT OVER: ${run.cleanup.leftovers.join(", ")}` : ", nothing left over."}</p>}
        {run.items.map(item => <div key={item.scenarioId} style={box}>
          <button type="button" className="settings-quiet" style={{ textAlign: "left" }} onClick={() => setOpen(open === item.scenarioId ? null : item.scenarioId)}>
            <b>{item.status === "running" ? "Running" : item.status === "waiting" ? "Waiting" : item.grade ? (item.grade.winner === "tie" ? "Tie" : item.grade.winner === "new" ? "New better" : "Current better") : item.status}</b>{" "}
            {item.title} <small>({item.group}, {item.seconds}s)</small></button>
          {item.gradeProblem && <div style={{ color: "#b45309", fontSize: 12 }}>{item.gradeProblem}</div>}
          {item.intentCheck && <div style={{ fontSize: 12 }}>{intentLine(item.intentCheck)}</div>}
          {item.intentProblem && <div style={{ color: "#b45309", fontSize: 12 }}>{item.intentProblem}</div>}
          {open === item.scenarioId && <div style={{ fontSize: 13, marginTop: 6 }}>
            {item.simulatedCustomer && <p><b>Simulated customer (played by Claude):</b> {item.simulatedCustomer}</p>}
            {item.grade && <p><b>Grader:</b> {item.grade.why}<br /><small>Current: {item.grade.currentNotes}</small><br /><small>New: {item.grade.newNotes}</small></p>}
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <Conversation name="Current AI" side={item.current} opening={item.opening} trace={trace} setTrace={setTrace} />
              <Conversation name="New salesperson" side={item.next} opening={item.opening} trace={trace} setTrace={setTrace} />
            </div>
          </div>}
        </div>)}
      </div>}
    </div></section>;
}
