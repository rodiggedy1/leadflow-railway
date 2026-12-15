/**
 * STAGING ONLY: side-by-side sales comparison (owner-approved 2026-12-14, Phase 3). The same sales scenarios run against
 *  - the CURRENT AI: through staging's real text pipeline, exactly as the AI rehearsal does (stagingRehearsal.runTurn), and
 *  - the NEW tool-based salesperson (server/instinct/salesAgent), called directly with the conversation so far.
 * Each side gets its own fictional customer (reserved fictional numbers, the rehearsal's own setup and cleanup), so the new
 * agent's tools read real staging records: the Thumbtack request, bookings. The new agent sends nothing. Booking execution
 * (owner-approved 2026-12-15): when its customer agrees, it BOOKS in the staging database with the existing booking steps and
 * payment link (./instinct/salesAgent/booking), and its reply is the "You're booked!" confirmation; the cleanup removes it all.
 * Adaptive scenarios: the same simulated customer (persona and goal) answers each AI's actual texts.
 * The new agent keeps its conversation memory (verified results, actions, quotes; ./instinct/salesAgent/memory) from text to
 * text, in memory only; an independent judge checks its read of the customer's intent (owner, 2026-12-14).
 * Then a blind grader (Claude, A/B in random order) scores both conversations. Admin-only, one run at a time, never together
 * with an AI rehearsal or the Quo check, with a spending cap. Results live in memory (a redeploy clears them).
 */
import Anthropic from "@anthropic-ai/sdk";
import { sql } from "drizzle-orm";
import { aiTraceEvent, aiTraceUsage, currentAiTrace, estimateCostUsd, runWithAiTrace } from "./instinct/aiTrace";
import { SALES_AGENT_MODEL, SALES_AGENT_NAME, createSalesAgentClient, runSalesAgentTurn, type SalesAgentEffort, type SalesAgentMessage } from "./instinct/salesAgent/agent";
import { emptyMemory, type SalesAgentMemory } from "./instinct/salesAgent/memory";
import { databaseSalesAgentReaders } from "./instinct/salesAgent/readers";
import { createSalesAgentBooker } from "./instinct/salesAgent/booking";
import {
  BLOCK, assertStagingRehearsalAllowed, claude, cleanupRehearsalRecords, helpers, makeCustomer, nextSimulatedCustomerText, numbersInUse, ownedPhones,
  rehearsalTeam, runTurn, saveOwnedPhones, setOtherStagingCheck, stagingTestBusy, thumbtackOpening, type RehearsalScenario, type TestCustomer, type TurnResult,
} from "./stagingRehearsal";
import { SCENARIO_SET } from "./stagingRehearsalScenarios";
import {
  GRADE_SCHEMA, INTENT_SCHEMA, gradePrompt, intentPrompt, readGrade, scoreIntents, sideMetrics, transcriptText, type CallTokens, type CompareTurn, type Grade, type IntentCheck, type SideMetrics,
} from "./stagingSalesCompareEvaluation";

export const COMPARE_CAP_USD = 25;
const GRADER_MODEL = "claude-sonnet-5-5";
const rowsOf = (result: unknown): any[] => Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : [];
type Db = { execute: (query: any) => Promise<any>; insert: any; select: any };

export interface CompareSide { phone: string | null; turns: CompareTurn[]; metrics: SideMetrics | null; problem: string | null; bookingProposal?: Record<string, unknown> | null }
export interface CompareItem {
  scenarioId: string; title: string; group: string; status: "waiting" | "running" | "done" | "error" | "not_run";
  simulatedCustomer: string | null; opening: string[]; current: CompareSide; next: CompareSide; grade: Grade | null; gradeProblem: string | null; seconds: number;
  /** New agent with memory: how often its read of the customer's intent matched an independent judge's (owner, 2026-12-14). */
  intentCheck?: IntentCheck | null; intentProblem?: string | null;
}
export interface CompareRun {
  id: string; status: "running" | "finished" | "stopped"; startedAt: string; finishedAt: string | null; startedBy: string; effort: SalesAgentEffort;
  capUsd: number; spentUsd: number; claudeCalls: number; warnings: string[]; items: CompareItem[]; cleanup: { deleted: number; leftovers: string[] } | null;
  /** The test-scenario version the conversations were run with (stagingRehearsalScenarios.ts SCENARIO_SET); files saved before 2026-12-14 are v1. */
  scenarioVersion: number;
}
let current: CompareRun | null = null, last: CompareRun | null = null;

/** The sales scenarios: every rehearsal scenario with a new customer (quotes, sales, adaptive, real-conversation replays). */
export function salesScenarios(scenarios: RehearsalScenario[]) { return scenarios.filter(s => s.customer.kind === "new"); }
export function salesCompareStatus() { return { running: current, last, capUsd: COMPARE_CAP_USD }; }

export async function startSalesCompare(db: Db, scenarios: RehearsalScenario[], input: { scenarioIds: string[]; effort: SalesAgentEffort }, startedBy: string, port: number) {
  assertStagingRehearsalAllowed();
  if (current) throw new Error("A sales comparison is already running. Wait for it to finish.");
  const busy = stagingTestBusy();
  if (busy) throw new Error(busy);
  if (process.env.STAGING_ALLOW_ANTHROPIC !== "true") throw new Error("Staging may not call Claude yet: set STAGING_ALLOW_ANTHROPIC=true in Railway's staging settings.");
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key?.trim()) throw new Error("ANTHROPIC_API_KEY is not set on staging.");
  const chosen = salesScenarios(scenarios).filter(s => !input.scenarioIds.length || input.scenarioIds.includes(s.id));
  if (!chosen.length) throw new Error("Choose at least one sales scenario.");
  if (chosen.length * 2 > BLOCK.length) throw new Error("Too many scenarios for one comparison.");
  const empty = (): CompareSide => ({ phone: null, turns: [], metrics: null, problem: null });
  const run: CompareRun = { id: `compare-${Date.now()}`, status: "running", startedAt: new Date().toISOString(), finishedAt: null, startedBy, effort: input.effort,
    capUsd: COMPARE_CAP_USD, spentUsd: 0, claudeCalls: 0, warnings: [], cleanup: null, scenarioVersion: SCENARIO_SET.version,
    items: chosen.map(s => ({ scenarioId: s.id, title: s.title, group: s.group, status: "waiting", simulatedCustomer: null, opening: thumbtackOpening(s.customer),
      current: empty(), next: empty(), grade: null, gradeProblem: null, seconds: 0 })) };
  current = run;
  // The rehearsal and the Quo check use the same fictional numbers and team: they refuse to start while this runs.
  setOtherStagingCheck("A sales comparison is running. Wait for it to finish.");
  void execute(db, chosen, run, port, createSalesAgentClient(key))
    .catch(error => { run.warnings.push(`The comparison stopped: ${error instanceof Error ? error.message : String(error)}`); run.status = "stopped"; })
    .finally(() => { run.finishedAt = new Date().toISOString(); if (run.status === "running") run.status = "finished"; last = run; current = null; setOtherStagingCheck(null);
      console.log(`[staging-sales-compare] ${run.id} ${run.status}: ${run.items.length} scenarios, $${run.spentUsd.toFixed(2)}`); });
  return { id: run.id, scenarios: chosen.length };
}

async function execute(db: Db, scenarios: RehearsalScenario[], run: CompareRun, port: number, client: ReturnType<typeof createSalesAgentClient>) {
  const meter = claude(), startCost = meter.costUsd, startCalls = meter.calls;
  const update = () => { run.spentUsd = Math.round((meter.costUsd - startCost) * 1000) / 1000; run.claudeCalls = meter.calls - startCalls; };
  const watch = setInterval(() => { update(); if (run.spentUsd >= run.capUsd && !meter.stopReason) meter.stopReason = "REHEARSAL_SPENDING_CAP_REACHED"; }, 500);
  const owned: string[] = [];
  try {
    const before = await ownedPhones(db);
    if (before.length) { const done = await cleanupRehearsalRecords(db, before); if (!done.leftovers.length) await saveOwnedPhones(db, []); else run.warnings.push(`Earlier test records could not all be removed: ${done.leftovers.join(", ")}`); }
    const inUse = await numbersInUse(db), free = BLOCK.filter(p => !inUse.has(p) && !before.includes(p));
    if (free.length < run.items.length * 2) throw new Error("Not enough unused fictional test numbers. Use Clean up test records, then try again.");
    const teamId = await rehearsalTeam(db);
    const take = async () => { const phone = free.shift()!; owned.push(phone); await saveOwnedPhones(db, owned); return phone; };
    const queue = [...run.items];
    const worker = async () => {
      for (let item = queue.shift(); item; item = queue.shift()) {
        update();
        if (run.spentUsd >= run.capUsd - 0.5) { item.status = "not_run"; item.gradeProblem = `Not run: the $${run.capUsd} spending cap was reached.`; continue; }
        const scenario = scenarios.find(s => s.id === item.scenarioId)!;
        item.status = "running";
        const started = Date.now();
        try {
          await currentSide(db, port, scenario, item, await take(), teamId);
          await newSide(db, scenario, item, await take(), teamId, client, run.effort);
          item.current.metrics = sideMetrics(item.current.turns, pricingTruth(scenario), item.opening);
          item.next.metrics = sideMetrics(item.next.turns, pricingTruth(scenario), item.opening);
          await grade(scenario, item, client).catch(error => { item.gradeProblem = `The grader could not score it: ${error instanceof Error ? error.message.slice(0, 160) : String(error)}`; });
          await judgeIntents(item, client);
          item.status = "done";
        } catch (error) {
          item.status = "error"; item.gradeProblem = `Could not run: ${error instanceof Error ? error.message : String(error)}`;
        }
        item.seconds = Math.round((Date.now() - started) / 1000);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
  } finally {
    clearInterval(watch);
    if (meter.stopReason === "REHEARSAL_SPENDING_CAP_REACHED") meter.stopReason = null;
    update();
    try { run.cleanup = await cleanupRehearsalRecords(db, owned); if (!run.cleanup.leftovers.length) await saveOwnedPhones(db, []); }
    catch (error) { run.warnings.push(`Cleanup failed: ${error instanceof Error ? error.message : String(error)}. Use Clean up test records.`); }
  }
}

/** The customer's next text for an adaptive scenario (same simulated customer for both AIs). */
async function simulatedNext(scenario: RehearsalScenario, sim: NonNullable<ReturnType<NonNullable<RehearsalScenario["simulated"]>>>, turns: CompareTurn[]) {
  const asTurns = turns.map(t => ({ text: t.customer, replies: t.replies })) as unknown as TurnResult[];
  return nextSimulatedCustomerText(sim, asTurns, { opening: thumbtackOpening(scenario.customer) });
}

/** The current AI, through the real staging pipeline (webhook → reply → simulated outgoing text). */
async function currentSide(db: Db, port: number, scenario: RehearsalScenario, item: CompareItem, phone: string, teamId: number) {
  const side = item.current;
  side.phone = phone;
  const ref = { current: null as TestCustomer | null }, h = helpers(ref);
  const customer = await makeCustomer(db, scenario.customer, phone, teamId); ref.current = customer;
  const sim = scenario.simulated?.(customer, h) ?? null;
  item.simulatedCustomer = sim ? `${sim.persona} WANTS: ${sim.goal}` : null;
  const add = (turn: TurnResult, simulated: boolean) => side.turns.push({ customer: turn.text, simulated, replies: turn.replies, latencyMs: turn.ai?.latencyMs ?? turn.seconds * 1000,
    costUsd: turn.ai?.costUsd ?? 0, modelCalls: turn.ai?.modelCalls ?? 0, quotes: turn.ai?.quotes, traceIds: turn.ai?.traceIds ?? [],
    corrections: [...(turn.ai?.errors ?? []), ...(turn.ai?.serverCorrections ?? [])],
    error: turn.replies.length ? null : `${turn.replyStatus}${turn.replyError ? ` (${turn.replyError})` : ""}` });
  for (const text of scenario.texts(customer, h)) add(await runTurn(db, port, customer, text), false);
  for (let ended = false; sim && !ended && side.turns.length < sim.maxTexts && !claude().stopReason;) {
    let next: { text: string | null; end: boolean };
    try { next = await simulatedNext(scenario, sim, side.turns); } catch (error) { side.problem = `The simulated customer could not answer: ${error instanceof Error ? error.message.slice(0, 160) : String(error)}`; break; }
    ended = next.end;
    if (!next.text) break;
    add(await runTurn(db, port, customer, next.text), true);
  }
}

/** A tool's answer in short, for the report (the Inspector trace has it in full). */
export function toolResultSummary(output: unknown): string {
  const text = typeof output === "string" ? output : JSON.stringify(output ?? null);
  return text.length > 1200 ? `${text.slice(0, 1200)}…` : text;
}

/** The new salesperson, called directly. Nothing is sent: its reply is what the customer would receive. */
async function newSide(db: Db, scenario: RehearsalScenario, item: CompareItem, phone: string, teamId: number, client: ReturnType<typeof createSalesAgentClient>, effort: SalesAgentEffort) {
  const side = item.next;
  side.phone = phone;
  const ref = { current: null as TestCustomer | null }, h = helpers(ref);
  const customer = await makeCustomer(db, scenario.customer, phone, teamId); ref.current = customer;
  const sim = scenario.simulated?.(customer, h) ?? null;
  const thumbtack = scenario.customer.kind === "new" ? scenario.customer.thumbtack : undefined;
  const [session] = rowsOf(await db.execute(sql`SELECT id FROM conversation_sessions WHERE leadPhone = ${phone} AND leadSource = 'thumbtack' ORDER BY id DESC LIMIT 1`));
  const sessionId = session ? Number(session.id) : null;
  const readers = databaseSalesAgentReaders(db as any, phone, sessionId);
  // Books in the STAGING database for this side's own fictional number (the same switch and pause check as live).
  const book = createSalesAgentBooker(db as any, phone);
  const history: SalesAgentMessage[] = thumbtack ? [{ from: "agent", text: thumbtack.firstText }] : [];
  // Memory (owner-approved 2026-12-14): kept in memory for this conversation only, passed from text to text.
  let memory: SalesAgentMemory = emptyMemory();
  const turn = async (text: string, simulated: boolean) => {
    history.push({ from: "customer", text });
    const started = Date.now();
    let traceId: string | null = null;
    try {
      const reply = await runWithAiTrace({ agent: SALES_AGENT_NAME, sessionId, phone, inboundText: text }, async () => {
        traceId = currentAiTrace()?.id ?? null;
        return runSalesAgentTurn({ client, history: [...history], memory, customerName: thumbtack?.name ?? null, effort,
          context: { nowMs: Date.now(), readers, book },
          trace: {
            event: (kind, data) => aiTraceEvent(kind as any, kind === "tool_call" ? `tool: ${String(data.tool)}` : kind, data),
            usage: (model, usage) => aiTraceUsage({ model, inputTokens: usage.input_tokens, outputTokens: usage.output_tokens, cacheReadTokens: usage.cache_read_input_tokens ?? 0,
              cacheWrite5mTokens: usage.cache_creation_input_tokens ?? 0, cacheWrite1hTokens: 0, latencyMs: 0 }),
          } });
      }, result => result.outcome);
      memory = reply.memory;
      if (reply.bookingProposal) side.bookingProposal = reply.booking ? { ...reply.bookingProposal, bookingNumber: reply.booking.publicBookingNumber } : reply.bookingProposal;
      const sent = reply.outcome === "reply" ? [reply.text] : [];
      if (sent.length) history.push({ from: "agent", text: reply.text });
      const costOf = (tokens: Partial<CallTokens>) => estimateCostUsd({ model: SALES_AGENT_MODEL, inputTokens: tokens.inputTokens ?? 0, outputTokens: tokens.outputTokens ?? 0,
        cacheReadTokens: tokens.cacheReadTokens ?? 0, cacheWrite5mTokens: tokens.cacheWriteTokens ?? 0, cacheWrite1hTokens: 0, latencyMs: 0 }) ?? 0;
      const cost = costOf(reply.usage);
      const round6 = (usd: number) => Math.round(usd * 1000000) / 1000000;
      const usage = { ...reply.usage, calls: reply.callUsage, costUsd: { input: round6(costOf({ inputTokens: reply.usage.inputTokens })),
        cacheRead: round6(costOf({ cacheReadTokens: reply.usage.cacheReadTokens })), cacheWrite: round6(costOf({ cacheWriteTokens: reply.usage.cacheWriteTokens })),
        output: round6(costOf({ outputTokens: reply.usage.outputTokens })) } };
      const toolSteps = reply.steps.filter(s => s.kind === "tool_call");
      // The first check's problems when LeadFlow made the agent write the reply again (held replies are shown separately).
      const firstCheck = reply.steps.find(s => s.kind === "check" && s.detail.attempt === 1);
      const fixed = firstCheck && Array.isArray(firstCheck.detail.problems) ? (firstCheck.detail.problems as string[]) : [];
      const softFixed = firstCheck && Array.isArray(firstCheck.detail.softProblems) ? (firstCheck.detail.softProblems as string[]) : [];
      side.turns.push({ customer: text, simulated, replies: sent, held: reply.outcome === "held" ? { text: reply.text, problems: reply.problems } : null,
        latencyMs: Date.now() - started, costUsd: Math.round(cost * 100000) / 100000, modelCalls: reply.modelCalls,
        tools: toolSteps.map(s => String(s.detail.tool)),
        toolCalls: toolSteps.map(s => ({ tool: String(s.detail.tool), input: s.detail.input, result: toolResultSummary(s.detail.output),
          recorded: (s.detail.output as any)?.recorded === true })),
        corrections: [...fixed.map(problem => `Answered again: ${problem}`), ...softFixed.map(problem => `Asked to rewrite (soft): ${problem}`)],
        traceIds: traceId ? [traceId] : [], error: null, intent: reply.intent, softProblems: reply.softProblems,
        memory: { recordShown: reply.memoryReport.recordShown, newlyOutdated: reply.memoryReport.newlyOutdated, duplicatesPrevented: reply.memoryReport.duplicatesPrevented,
          repeatedLookups: reply.memoryReport.repeatedLookups }, usage });
    } catch (error) {
      // The text stays in memory (unanswered), so the next reply still knows the customer said it.
      memory = { ...memory, turns: [...memory.turns, { text: memory.turns.length + 1, customer: text, reply: null, intent: null, exchange: [] }] };
      side.turns.push({ customer: text, simulated, replies: [], latencyMs: Date.now() - started, costUsd: 0, modelCalls: 0, traceIds: traceId ? [traceId] : [],
        error: error instanceof Error ? error.message.slice(0, 200) : String(error) });
    }
  };
  for (const text of scenario.texts(customer, h)) await turn(text, false);
  for (let ended = false; sim && !ended && side.turns.length < sim.maxTexts && !claude().stopReason;) {
    let next: { text: string | null; end: boolean };
    try { next = await simulatedNext(scenario, sim, side.turns); } catch (error) { side.problem = `The simulated customer could not answer: ${error instanceof Error ? error.message.slice(0, 160) : String(error)}`; break; }
    ended = next.end;
    if (!next.text) break;
    await turn(next.text, true);
  }
}

/** A saved comparison file (Download comparison) read back: only what grading needs, checked field by field. The conversations
 * themselves are kept exactly as saved; nothing is rerun. */
export function readSavedComparison(json: string): CompareRun {
  let file: any;
  try { file = JSON.parse(json); } catch { throw new Error("That file is not a saved sales comparison (not JSON)."); }
  const run = file?.run;
  if (file?.kind !== "leadflow-staging-sales-compare" || !run || !Array.isArray(run.items)) throw new Error("That file is not a saved sales comparison.");
  const str = (value: unknown, max = 4000) => typeof value === "string" ? value.slice(0, max) : "";
  const num = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : 0;
  const tokensOf = (u: any): CallTokens => ({ inputTokens: num(u?.inputTokens), outputTokens: num(u?.outputTokens), cacheReadTokens: num(u?.cacheReadTokens), cacheWriteTokens: num(u?.cacheWriteTokens) });
  const turnOf = (t: any): CompareTurn => ({
    customer: str(t?.customer), simulated: t?.simulated === true, replies: Array.isArray(t?.replies) ? t.replies.map((r: unknown) => str(r)) : [],
    held: t?.held && typeof t.held.text === "string" ? { text: str(t.held.text), problems: Array.isArray(t.held.problems) ? t.held.problems.map((p: unknown) => str(p, 400)) : [] } : null,
    latencyMs: num(t?.latencyMs), costUsd: num(t?.costUsd), modelCalls: num(t?.modelCalls),
    tools: Array.isArray(t?.tools) ? t.tools.map((x: unknown) => str(x, 60)) : undefined,
    toolCalls: Array.isArray(t?.toolCalls) ? t.toolCalls.map((c: any) => ({ tool: str(c?.tool, 60), input: c?.input ?? null, result: str(c?.result, 2000), recorded: c?.recorded === true })) : undefined,
    corrections: Array.isArray(t?.corrections) ? t.corrections.map((c: unknown) => str(c, 600)) : [],
    quotes: Array.isArray(t?.quotes) ? t.quotes.map((q: any) => ({ firstCleaningTotalCents: typeof q?.firstCleaningTotalCents === "number" ? q.firstCleaningTotalCents : null,
      futureVisitTotalCents: typeof q?.futureVisitTotalCents === "number" ? q.futureVisitTotalCents : null })) : undefined,
    traceIds: Array.isArray(t?.traceIds) ? t.traceIds.map((x: unknown) => str(x, 80)) : [], error: t?.error ? str(t.error, 400) : null,
    ...(t && "intent" in t ? { intent: typeof t.intent === "string" ? str(t.intent, 40) : null } : {}),
    ...(Array.isArray(t?.softProblems) ? { softProblems: t.softProblems.map((p: unknown) => str(p, 600)) } : {}),
    ...(t?.usage && typeof t.usage === "object" ? { usage: { ...tokensOf(t.usage), calls: Array.isArray(t.usage.calls) ? t.usage.calls.slice(0, 40).map(tokensOf) : [],
      costUsd: { input: num(t.usage.costUsd?.input), cacheRead: num(t.usage.costUsd?.cacheRead), cacheWrite: num(t.usage.costUsd?.cacheWrite), output: num(t.usage.costUsd?.output) } } } : {}),
    ...(t?.memory && typeof t.memory === "object" ? { memory: { recordShown: t.memory.recordShown === true,
      ...Object.fromEntries((["newlyOutdated", "duplicatesPrevented", "repeatedLookups"] as const).map(key => [key, Array.isArray(t.memory[key]) ? t.memory[key].map((x: unknown) => str(x, 400)) : []])) } as CompareTurn["memory"] } : {}),
  });
  const sideOf = (s: any): CompareSide => ({ phone: s?.phone ? str(s.phone, 30) : null, turns: Array.isArray(s?.turns) ? s.turns.slice(0, 60).map(turnOf) : [], metrics: null,
    problem: s?.problem ? str(s.problem, 600) : null, bookingProposal: s?.bookingProposal && typeof s.bookingProposal === "object" ? s.bookingProposal : null });
  return {
    id: str(run.id, 80) || "compare-saved", status: "finished", startedAt: str(run.startedAt, 40), finishedAt: str(run.finishedAt, 40) || null, startedBy: str(run.startedBy, 120),
    effort: (["low", "medium", "high"].includes(run.effort) ? run.effort : "medium") as SalesAgentEffort, capUsd: COMPARE_CAP_USD, spentUsd: num(run.spentUsd), claudeCalls: num(run.claudeCalls),
    warnings: Array.isArray(run.warnings) ? run.warnings.map((w: unknown) => str(w, 600)) : [], cleanup: run.cleanup && typeof run.cleanup === "object" ? run.cleanup : null,
    scenarioVersion: Number.isInteger(run.scenarioVersion) && run.scenarioVersion > 0 ? run.scenarioVersion : 1,
    items: run.items.slice(0, 100).map((i: any): CompareItem => ({ scenarioId: str(i?.scenarioId, 80), title: str(i?.title, 200), group: str(i?.group, 80),
      status: ["done", "error", "not_run"].includes(i?.status) ? i.status : "error", simulatedCustomer: i?.simulatedCustomer ? str(i.simulatedCustomer, 2000) : null,
      opening: Array.isArray(i?.opening) ? i.opening.map((line: unknown) => str(line)) : [], current: sideOf(i?.current), next: sideOf(i?.next),
      grade: null, gradeProblem: i?.gradeProblem && i?.status !== "done" ? str(i.gradeProblem, 600) : null, seconds: num(i?.seconds) })),
  };
}

/** Grades a saved comparison again (owner, 2026-12-14: every grade failed because of the grader's schema): the saved conversations,
 * unchanged, get today's figures and the blind grader. Only the grader calls Claude (about $0.03 a scenario), under the same cap. */
export function startSalesCompareRegrade(scenarios: RehearsalScenario[], json: string, startedBy: string) {
  assertStagingRehearsalAllowed();
  if (current) throw new Error("A sales comparison is already running. Wait for it to finish.");
  const busy = stagingTestBusy();
  if (busy) throw new Error(busy);
  if (process.env.STAGING_ALLOW_ANTHROPIC !== "true") throw new Error("Staging may not call Claude yet: set STAGING_ALLOW_ANTHROPIC=true in Railway's staging settings.");
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key?.trim()) throw new Error("ANTHROPIC_API_KEY is not set on staging.");
  const saved = readSavedComparison(json);
  const original = { spentUsd: saved.spentUsd, claudeCalls: saved.claudeCalls };
  const run: CompareRun = { ...saved, id: `${saved.id.replace(/-regraded$/, "")}-regraded`, status: "running", startedAt: new Date().toISOString(), finishedAt: null, startedBy,
    spentUsd: 0, claudeCalls: 0, warnings: [`Regraded from the saved file of ${saved.id} (conversations run ${saved.startedAt.slice(0, 16).replace("T", " ")} UTC; `
      + `they cost $${original.spentUsd.toFixed(2)} and ${original.claudeCalls} Claude calls then). The conversations were not rerun; the spending shown is for grading only.`,
      ...saved.warnings.filter(w => !w.startsWith("Regraded from"))] };
  for (const item of run.items) {
    const scenario = scenarios.find(s => s.id === item.scenarioId);
    if (!scenario) { if (item.status === "done") { item.status = "error"; item.gradeProblem = "This scenario no longer exists, so it was not regraded."; } continue; }
    if (item.status !== "done") continue;
    item.current.metrics = sideMetrics(item.current.turns, pricingTruth(scenario), item.opening);
    item.next.metrics = sideMetrics(item.next.turns, pricingTruth(scenario), item.opening);
  }
  current = run;
  setOtherStagingCheck("A sales comparison is being regraded. Wait for it to finish.");
  const client = createSalesAgentClient(key);
  const meter = claude(), startCost = meter.costUsd, startCalls = meter.calls;
  const update = () => { run.spentUsd = Math.round((meter.costUsd - startCost) * 1000) / 1000; run.claudeCalls = meter.calls - startCalls; };
  const watch = setInterval(() => { update(); if (run.spentUsd >= run.capUsd && !meter.stopReason) meter.stopReason = "REHEARSAL_SPENDING_CAP_REACHED"; }, 500);
  const queue = run.items.filter(item => item.status === "done");
  const worker = async () => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      const scenario = scenarios.find(s => s.id === item.scenarioId)!;
      await grade(scenario, item, client).catch(error => { item.gradeProblem = `The grader could not score it: ${error instanceof Error ? error.message.slice(0, 160) : String(error)}`; });
      await judgeIntents(item, client);
    }
  };
  void Promise.all([worker(), worker(), worker()])
    .catch(error => { run.warnings.push(`Regrading stopped: ${error instanceof Error ? error.message : String(error)}`); run.status = "stopped"; })
    .finally(() => { clearInterval(watch); if (meter.stopReason === "REHEARSAL_SPENDING_CAP_REACHED") meter.stopReason = null; update();
      run.finishedAt = new Date().toISOString(); if (run.status === "running") run.status = "finished"; last = run; current = null; setOtherStagingCheck(null);
      console.log(`[staging-sales-compare] ${run.id} ${run.status}: regraded ${run.items.length} scenarios, $${run.spentUsd.toFixed(2)}`); });
  return { id: run.id, scenarios: run.items.filter(i => i.status === "done").length };
}

/** The correct first-cleaning request the comparison measures prices against (the rehearsal's truth, or the comparison's own). */
export const pricingTruth = (scenario: RehearsalScenario) => scenario.truth ?? scenario.compareTruth;

/** The scenario's own description of a good outcome, for the grader (owner, 2026-12-15). New customers only: their text doesn't
 * depend on a saved test customer. Null when it can't be written. */
export function expectedOutcome(scenario: RehearsalScenario): string | null {
  if (scenario.customer.kind !== "new") return null;
  try { return scenario.expected(null as unknown as TestCustomer, helpers({ current: null })).trim() || null; } catch { return null; }
}

/** Blind grading: the two conversations as A and B in random order. */
async function grade(scenario: RehearsalScenario, item: CompareItem, client: ReturnType<typeof createSalesAgentClient>) {
  if (claude().stopReason) throw new Error("spending cap reached");
  const aIs: "current" | "new" = Math.random() < 0.5 ? "current" : "new";
  const text = (side: CompareSide) => transcriptText(item.opening.map(line => line.replace(/^You/, "Customer").replace(/^Maids in Black/, "Salesperson")), side.turns);
  const [a, b] = aIs === "current" ? [text(item.current), text(item.next)] : [text(item.next), text(item.current)];
  const { system, user } = gradePrompt({ scenario: scenario.title, customer: item.simulatedCustomer, truth: pricingTruth(scenario), a, b, expectedOutcome: expectedOutcome(scenario) });
  const message = await client.create({ model: GRADER_MODEL, max_tokens: 2000, output_config: { effort: "medium", format: { type: "json_schema", schema: GRADE_SCHEMA } },
    system, messages: [{ role: "user", content: user }] } as Anthropic.MessageCreateParamsNonStreaming);
  const raw = message.content.flatMap(block => block.type === "text" ? [block.text] : []).join("");
  item.grade = readGrade(raw, aIs);
}

/** Intent accuracy (owner, 2026-12-14): an independent judge labels each customer text of the new agent's conversation without
 * seeing the agent's reads; only for conversations run with memory (they carry the agent's intent). About $0.01 a conversation. */
async function judgeIntents(item: CompareItem, client: ReturnType<typeof createSalesAgentClient>) {
  if (!item.next.turns.some(t => t.memory)) return;
  try {
    if (claude().stopReason) throw new Error("spending cap reached");
    const { system, user } = intentPrompt(item.opening.map(line => line.replace(/^You/, "Customer").replace(/^Maids in Black/, "Salesperson")), item.next.turns);
    const message = await client.create({ model: GRADER_MODEL, max_tokens: 1500, output_config: { effort: "low", format: { type: "json_schema", schema: INTENT_SCHEMA } },
      system, messages: [{ role: "user", content: user }] } as Anthropic.MessageCreateParamsNonStreaming);
    item.intentCheck = scoreIntents(message.content.flatMap(block => block.type === "text" ? [block.text] : []).join(""), item.next.turns);
    item.intentProblem = null;
  } catch (error) {
    item.intentCheck = null;
    item.intentProblem = `The intent check could not run: ${error instanceof Error ? error.message.slice(0, 160) : String(error)}`;
  }
}

/** The current or last comparison as one JSON text to save (staging only). */
export function salesCompareDownload(): { fileName: string; json: string } | null {
  assertStagingRehearsalAllowed();
  const run = current ?? last;
  if (!run) return null;
  return { fileName: `sales-compare-${run.id}.json`, json: JSON.stringify({ kind: "leadflow-staging-sales-compare", version: 1, exportedAt: new Date().toISOString(), run }) };
}
