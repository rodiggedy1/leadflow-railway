/**
 * Step-by-step plans for multi-step requests (owner-approved 2026-12-19): "the agent should create a task list as well,
 * and check each one off, so we can have multi stage requests", "it will create this first and show me and then confirm
 * with me before proceeding", shown as a plain list:
 *   ☐ Call Casey Lark: Team Alba is outside
 *   ☐ Text Team Alba what Casey says
 *   ☐ Remind Rohan at 4 to check it's done
 *
 * - The plan lives on the teammate's own chat message (its metadata, agentPlan; its text has the same list so the AI,
 *   search and phone notifications read it). No new table.
 * - The teammate writes the plan and asks for the OK; nothing is done in that turn. After the OK they do the steps and
 *   tick each one off on that same message.
 * - A call in a running plan: when the call ends the teammate is woken with the result and carries on (./calls, ./chat).
 * - One step per turn (owner-approved 2026-12-23, Phase 3): after the OK the teammate does one step, ticks it, and the
 *   next step starts by itself in its own turn. Progress is saved on the plan's message after each action (what the step
 *   did, which step is being done). A step is only done when what it needed worked. A failed or interrupted step waits for
 *   a person: Retry (with a warning when it already did something) or Skip. Stop plan: no further step starts. Never
 *   redone on its own. Still no new table: the extra fields sit beside the old ones, so older code reads these plans.
 */
import { and, desc, eq, gte, inArray, isNull, like } from "drizzle-orm";
import { opsChatMessages } from "../../drizzle/schema";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export type PlanStepStatus = "todo" | "waiting" | "done" | "failed" | "skipped";
/** What a step did, saved after each action (attempt: 1, then 2 after a Retry...). */
export type PlanStepAction = { tool: string; ok: boolean; summary: string; attempt: number };
export type PlanStep = { text: string; status: PlanStepStatus; note?: string | null; actions?: PlanStepAction[]; attempt?: number };
/** awaiting_ok: shown, waiting for the person's OK. running: OK'd, being done. finished: every step done or skipped.
 * replaced: a newer plan took its place. stopped: a person pressed Stop plan. */
export type PlanState = "awaiting_ok" | "running" | "finished" | "replaced" | "stopped";
/** The step being done right now (1-based), by which turn (runId), and when it last made progress. */
export type PlanCurrent = { step: number; runId: string; startedAtMs: number };
/** requestId: the message that asked for it (kept when a plan is rewritten), so the teammate always reads the request. */
export type AgentPlan = { intro: string; steps: PlanStep[]; state: PlanState; requester: string; requestId?: number;
  current?: PlanCurrent | null; stoppedBy?: string;
  /** The next step was due to start by itself at this time (cleared once it starts). */
  queuedAtMs?: number | null };

export const PLAN_MAX_STEPS = 10;
const MARK: Record<PlanStepStatus, string> = { todo: "☐", waiting: "⏳", done: "✅", failed: "⚠️", skipped: "➖" };

/** The steps the teammate wrote: 2 to 10 short lines (a one-step request needs no plan). */
export function cleanSteps(raw: unknown): { ok: true; steps: string[] } | { ok: false; error: string } {
  const steps = (Array.isArray(raw) ? raw : []).map((step) => typeof step === "string" ? step.replace(/^\s*(?:[-*•☐✅]|\d+[.)])\s*/, "").replace(/\s+/g, " ").trim() : "")
    .filter(Boolean).map((step) => step.slice(0, 200));
  if (steps.length < 2) return { ok: false, error: "A plan needs at least two steps. For a one-step request, just do it." };
  if (steps.length > PLAN_MAX_STEPS) return { ok: false, error: `Keep the plan to ${PLAN_MAX_STEPS} steps at most.` };
  return { ok: true, steps };
}

export function newPlan(intro: string, steps: string[], requester: string, requestId?: number): AgentPlan {
  return { intro: intro.trim(), steps: steps.map((text) => ({ text, status: "todo" as const })), state: "awaiting_ok", requester: requester.trim(),
    ...(requestId ? { requestId } : {}) };
}

export function planLines(plan: Pick<AgentPlan, "steps">): string {
  return plan.steps.map((step) => `${MARK[step.status]} ${step.text}${step.note ? ` (${step.note})` : ""}`).join("\n");
}

/** The message text: the teammate's words, then the list. */
export function planBody(plan: AgentPlan): string {
  return [plan.intro, planLines(plan)].filter(Boolean).join("\n\n");
}

/** Finished only when every step is done or skipped; a failed step keeps the plan open for Retry or Skip (Phase 3). */
export function planStateFor(plan: Pick<AgentPlan, "steps" | "state">): PlanState {
  if (plan.state === "stopped" || plan.state === "replaced") return plan.state;
  return plan.steps.every((step) => step.status === "done" || step.status === "skipped") ? "finished" : "running";
}

/** Ticks one step (1-based). The plan is running once anything is ticked, and finished when every step is done or skipped.
 * What the step did so far (its actions) is kept. */
export function tickPlan(plan: AgentPlan, step: number, status: PlanStepStatus, note?: string | null): { ok: true; plan: AgentPlan } | { ok: false; error: string } {
  if (!Number.isInteger(step) || step < 1 || step > plan.steps.length) return { ok: false, error: `There is no step ${step}; the plan has ${plan.steps.length}.` };
  if (!(status in MARK)) return { ok: false, error: "Say done, failed, skipped or waiting." };
  const steps = plan.steps.map((current, index) => {
    if (index !== step - 1) return current;
    const { note: _old, ...rest } = current;
    return { ...rest, status, ...(note?.trim() ? { note: note.trim().slice(0, 200) } : {}) };
  });
  return { ok: true, plan: { ...plan, steps, state: planStateFor({ steps, state: plan.state }) } };
}

// ── One step per turn (Phase 3, owner-approved 2026-12-23) ───────────────────────────────────────────────────────────
/** A step not touched for this long while marked as being done: its turn stopped (a restart). It waits for Retry or Skip. */
export const PLAN_STEP_STALE_MS = 15 * 60 * 1000;
export const PLAN_STEP_ACTIONS_MAX = 20;
/** A next step due to start by itself that hasn't started after this long (a restart in between): it waits for a person. */
export const PLAN_QUEUE_STALE_MS = 2 * 60 * 1000;

/** The first step not done or skipped (0-based), or -1. */
export const firstOpenStep = (plan: Pick<AgentPlan, "steps">): number => plan.steps.findIndex((step) => step.status !== "done" && step.status !== "skipped");

/** Why a step can't be ticked done: something it tried this attempt failed and wasn't then done successfully. */
export function stepDoneBlocker(step: PlanStep): string | null {
  const attempt = step.attempt ?? 1;
  const last = new Map<string, PlanStepAction>();
  for (const action of step.actions ?? []) if (action.attempt === attempt) last.set(action.tool, action);
  const failed = Array.from(last.values()).filter((action) => !action.ok);
  return failed.length ? `${failed.map((action) => `${action.tool} failed (${action.summary.slice(0, 120)})`).join("; ")}` : null;
}

/** What the step already did successfully (any attempt): the duplicate warning before a Retry. */
export const stepDoneActions = (step: PlanStep): PlanStepAction[] => (step.actions ?? []).filter((action) => action.ok);

/** What the teammate is told when the next step starts by itself (or after Retry). */
export function planStepNote(plan: AgentPlan, index: number): string {
  const step = plan.steps[index]!;
  const earlier = stepDoneActions(step);
  return [
    `[Your plan: step ${index + 1} now]`,
    planLines(plan),
    `Do only step ${index + 1}: "${step.text}".`,
    ...((step.attempt ?? 1) > 1 ? [earlier.length
      ? `This is a retry. Earlier tries of this step already did:\n${earlier.map((action) => `- ${action.summary}`).join("\n")}\nDon't do those again: do only what is still missing.`
      : "This is a retry. Earlier tries of this step did nothing that worked."] : []),
    `When it's done, tick it with tick_step and write one short line for @${plan.requester} about what you did. Don't start the next step: it starts by itself. If the step needs an answer from @${plan.requester}, ask them and tick nothing. If it can't be done, tick it failed with why.`,
  ].join("\n\n");
}

type PlanMessageRow = PlanRow & { body?: string | null };

/** A plan by its message id (any state), or null. */
export async function loadPlanById(db: Db, id: number): Promise<{ row: PlanRow; plan: AgentPlan } | null> {
  const row = await readPlanRow(db, id);
  const plan = row ? planFromMetadata(row.metadata) : null;
  return row && plan ? { row, plan } : null;
}

async function readPlanRow(db: Db, id: number): Promise<PlanMessageRow | null> {
  const rows = await db.select({ id: opsChatMessages.id, channel: opsChatMessages.channel, threadParentId: opsChatMessages.threadParentId, metadata: opsChatMessages.metadata })
    .from(opsChatMessages).where(eq(opsChatMessages.id, id)).limit(1);
  return (Array.isArray(rows) ? rows[0] : undefined) as PlanMessageRow | undefined ?? null;
}

/**
 * Changes a plan only if nobody changed it meanwhile (the message's metadata is compared, so two presses or two turns
 * never both win). `change` returns the new plan, or a reason it can't be changed. Tries again on a clash.
 */
export async function updatePlan(db: Db, id: number, change: (plan: AgentPlan) => AgentPlan | { error: string } | null,
  broadcast: (event: string, data: Record<string, unknown>) => void): Promise<{ ok: true; plan: AgentPlan; row: PlanRow } | { ok: false; error: string }> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const row = await readPlanRow(db, id);
    const plan = row ? planFromMetadata(row.metadata) : null;
    if (!row || !plan) return { ok: false, error: "That plan doesn't exist." };
    const next = change(plan);
    if (!next) return { ok: false, error: "Nothing to change." };
    if ("error" in next) return { ok: false, error: next.error };
    let metadata: Record<string, unknown> = {};
    try { metadata = row.metadata ? JSON.parse(row.metadata) as Record<string, unknown> : {}; } catch { metadata = {}; }
    const text = JSON.stringify({ ...metadata, agentPlan: next });
    const result = await db.update(opsChatMessages).set({ body: planBody(next), metadata: text })
      .where(and(eq(opsChatMessages.id, id), eq(opsChatMessages.metadata, row.metadata ?? "")));
    const changed = Number((Array.isArray(result) ? result[0] : result)?.affectedRows ?? 0);
    if (changed === 1) {
      broadcast("new_message", { channel: row.channel ?? "command", threadParentId: row.threadParentId ?? undefined });
      return { ok: true, plan: next, row: { ...row, metadata: text } };
    }
  }
  return { ok: false, error: "The plan changed at the same moment. Try again." };
}

/** Claims the next step for a turn: only when the plan is running, nobody is on a step, and that step is to do. */
export function claimNextStep(plan: AgentPlan, runId: string, nowMs: number, allow: { failed?: boolean } = {}): AgentPlan | { error: string } {
  if (plan.state !== "running" && plan.state !== "awaiting_ok") return { error: plan.state === "stopped" ? `The plan was stopped${plan.stoppedBy ? ` by ${plan.stoppedBy}` : ""}.` : "The plan isn't running." };
  const index = firstOpenStep(plan);
  if (index < 0) return { error: "Every step of the plan is already done." };
  if (plan.current && plan.current.runId !== runId) return { error: `Step ${plan.current.step} is being done right now in another reply.` };
  const step = plan.steps[index]!;
  if (step.status === "failed" && !allow.failed) return { error: `Step ${index + 1} failed and waits for someone to press Retry step or Skip step on the checklist.` };
  return { ...plan, state: "running", current: { step: index + 1, runId, startedAtMs: nowMs }, queuedAtMs: null };
}

/** Saves what the step did (after each action) and that it is still being worked on. */
export function recordStepAction(plan: AgentPlan, runId: string, action: Omit<PlanStepAction, "attempt">, nowMs: number): AgentPlan | null {
  if (!plan.current || plan.current.runId !== runId) return null;
  const index = plan.current.step - 1;
  const steps = plan.steps.map((step, at) => at !== index ? step
    : { ...step, actions: [...(step.actions ?? []), { ...action, summary: action.summary.slice(0, 300), attempt: step.attempt ?? 1 }].slice(-PLAN_STEP_ACTIONS_MAX) });
  return { ...plan, steps, current: { ...plan.current, startedAtMs: nowMs } };
}

/** End of a step's turn: a step left un-ticked is failed when the turn failed or something it tried failed (otherwise it
 * waits, for example for the requester's answer); the step is no longer being done. With `ticked` (the step was ticked
 * this turn) and a next step ready, that step is due to start by itself now (queuedAtMs). */
export function endStepTurn(plan: AgentPlan, runId: string, failReason: string | null, nowMs: number, ticked: boolean): AgentPlan | null {
  if (!plan.current || plan.current.runId !== runId) return null;
  const index = plan.current.step - 1;
  const steps = plan.steps.map((step, at) => {
    if (at !== index || step.status !== "todo") return step;
    const blocker = failReason ? `Couldn't finish: ${failReason}` : stepDoneBlocker(step);
    return blocker ? { ...step, status: "failed" as const, note: blocker.slice(0, 200) } : step;
  });
  const ended: AgentPlan = { ...plan, steps, current: null, state: planStateFor({ steps, state: plan.state }), queuedAtMs: null };
  return ticked && nextStepReady(ended) ? { ...ended, queuedAtMs: nowMs } : ended;
}

/** Whether the next step can start by itself: running, nobody on a step, nothing failed or waiting, a step to do. */
export function nextStepReady(plan: AgentPlan): boolean {
  if (plan.state !== "running" || plan.current) return false;
  const index = firstOpenStep(plan);
  return index >= 0 && plan.steps[index]!.status === "todo" && !plan.steps.some((step) => step.status === "failed" || step.status === "waiting");
}

// ── The checklist's buttons ──────────────────────────────────────────────────────────────────────────────────────────
/** Retry step: the failed (or paused) next step goes again. When it already did something, only after the warning. */
export function retryStepChange(plan: AgentPlan, step: number, confirmRepeat: boolean, nowMs: number): AgentPlan | { error: string } {
  if (plan.state !== "running") return { error: plan.state === "stopped" ? "This plan was stopped." : "This plan isn't running." };
  if (plan.current) return { error: `Step ${plan.current.step} is being done right now.` };
  const index = firstOpenStep(plan);
  if (index !== step - 1) return { error: "Only the next step of the plan can be retried." };
  const current = plan.steps[index]!;
  if (current.status !== "failed") return { error: "That step isn't waiting for a retry." };
  const already = stepDoneActions(current);
  if (already.length && !confirmRepeat) {
    return { error: `This step already did: ${already.map((action) => action.summary).join("; ").slice(0, 400)}. Retrying could do it twice. Confirm to retry.` };
  }
  const { note: _note, ...rest } = current;
  const steps = plan.steps.map((one, at) => at === index ? { ...rest, status: "todo" as const, attempt: (current.attempt ?? 1) + 1 } : one);
  return { ...plan, steps, queuedAtMs: nowMs };
}

/** Skip step: the failed (or paused) next step is skipped; the plan carries on. */
export function skipStepChange(plan: AgentPlan, step: number, by: string, nowMs: number): AgentPlan | { error: string } {
  if (plan.state !== "running") return { error: plan.state === "stopped" ? "This plan was stopped." : "This plan isn't running." };
  if (plan.current) return { error: `Step ${plan.current.step} is being done right now.` };
  const index = firstOpenStep(plan);
  if (index !== step - 1) return { error: "Only the next step of the plan can be skipped." };
  const current = plan.steps[index]!;
  if (current.status !== "failed") return { error: "That step can't be skipped now." };
  const steps = plan.steps.map((one, at) => at === index ? { ...one, status: "skipped" as const, note: `Skipped by ${by}`.slice(0, 200) } : one);
  const skipped: AgentPlan = { ...plan, steps, state: planStateFor({ steps, state: plan.state }), queuedAtMs: null };
  return nextStepReady(skipped) ? { ...skipped, queuedAtMs: nowMs } : skipped;
}

/** Stop plan: no further step starts (an action already under way finishes). */
export function stopPlanChange(plan: AgentPlan, by: string): AgentPlan | { error: string } {
  if (plan.state !== "running" && plan.state !== "awaiting_ok") return { error: "This plan isn't running." };
  return { ...plan, state: "stopped", stoppedBy: by.slice(0, 120), current: null, queuedAtMs: null };
}

export const INTERRUPTED_NOTE = "Interrupted: it may be partly done. Retry step or Skip step.";
export const NOT_STARTED_NOTE = "Paused: the server restarted before this step started. Nothing of it was done. Retry step or Skip step.";

/** A step whose turn stopped (no progress for PLAN_STEP_STALE_MS): failed as interrupted, never redone on its own. A next
 * step due to start by itself that never started (PLAN_QUEUE_STALE_MS): it waits for a person too. */
export function interruptedChange(plan: AgentPlan, nowMs: number): AgentPlan | null {
  if (plan.state !== "running") return null;
  if (plan.current) {
    if (plan.current.startedAtMs > nowMs - PLAN_STEP_STALE_MS) return null;
    const index = plan.current.step - 1;
    const steps = plan.steps.map((step, at) => at === index && step.status === "todo" ? { ...step, status: "failed" as const, note: INTERRUPTED_NOTE } : step);
    return { ...plan, steps, current: null, queuedAtMs: null, state: planStateFor({ steps, state: plan.state }) };
  }
  if (!plan.queuedAtMs || plan.queuedAtMs > nowMs - PLAN_QUEUE_STALE_MS) return null;
  const index = firstOpenStep(plan);
  if (index < 0 || plan.steps[index]!.status !== "todo") return { ...plan, queuedAtMs: null };
  const steps = plan.steps.map((step, at) => at === index ? { ...step, status: "failed" as const, note: NOT_STARTED_NOTE } : step);
  return { ...plan, steps, queuedAtMs: null };
}

/** The every-minute check: plans with a step marked as being done but untouched for PLAN_STEP_STALE_MS (recent messages
 * only: a short range on the id). Returns how many were marked interrupted. */
export async function markInterruptedSteps(db: Db, nowMs: number, broadcast: (event: string, data: Record<string, unknown>) => void): Promise<number> {
  const { sql } = await import("drizzle-orm");
  const result = await db.execute(sql`SELECT id, metadata FROM ops_chat_messages WHERE id >= (SELECT COALESCE(MAX(id), 0) - 5000 FROM ops_chat_messages)
    AND metadata LIKE '%"agentPlan"%' AND (metadata LIKE '%"current":{%' OR metadata LIKE '%"queuedAtMs":1%')`);
  const rows = ((Array.isArray(result) ? result[0] : (result as { rows?: unknown[] })?.rows) ?? []) as Array<{ id: number; metadata: string | null }>;
  let marked = 0;
  for (const row of rows) {
    const plan = planFromMetadata(row.metadata);
    if (!plan || !interruptedChange(plan, nowMs)) continue;
    const done = await updatePlan(db, Number(row.id), (fresh) => interruptedChange(fresh, nowMs), broadcast);
    if (done.ok) { marked += 1; console.warn(`[Agent plan] plan ${row.id} was interrupted by a restart; its step waits for Retry or Skip`); }
  }
  return marked;
}

export function planFromMetadata(metadata: string | null | undefined): AgentPlan | null {
  if (!metadata) return null;
  try {
    const plan = (JSON.parse(metadata) as { agentPlan?: AgentPlan }).agentPlan;
    if (!plan || !Array.isArray(plan.steps) || !plan.steps.length) return null;
    return plan;
  } catch { return null; }
}

export const planIsActive = (plan: AgentPlan | null | undefined): plan is AgentPlan => Boolean(plan && (plan.state === "awaiting_ok" || plan.state === "running"));

export type PlanRow = { id: number; channel: string | null; threadParentId: number | null; metadata: string | null };

/** This teammate's newest plan in this chat (main chat or the thread), if it is still awaiting the OK or running. */
export async function activePlanFor(db: Db, place: { channel: string; threadParentId: number | null }, teammateName: string): Promise<{ row: PlanRow; plan: AgentPlan } | null> {
  const rows = await db.select({ id: opsChatMessages.id, channel: opsChatMessages.channel, threadParentId: opsChatMessages.threadParentId, metadata: opsChatMessages.metadata })
    .from(opsChatMessages)
    .where(and(eq(opsChatMessages.channel, place.channel), eq(opsChatMessages.authorRole, "agent"), eq(opsChatMessages.authorName, teammateName),
      isNull(opsChatMessages.dmThread), place.threadParentId ? eq(opsChatMessages.threadParentId, place.threadParentId) : isNull(opsChatMessages.threadParentId),
      like(opsChatMessages.metadata, "%\"agentPlan\"%")))
    .orderBy(desc(opsChatMessages.id)).limit(1);
  const row = (Array.isArray(rows) ? rows[0] : undefined) as PlanRow | undefined;
  if (!row) return null;
  const plan = planFromMetadata(row.metadata);
  return planIsActive(plan) ? { row, plan } : null;
}

/** Saves the plan on its message (text and metadata, keeping the message's other metadata) and refreshes the chat. */
export async function savePlan(db: Db, row: PlanRow, plan: AgentPlan, broadcast: (event: string, data: Record<string, unknown>) => void): Promise<void> {
  let metadata: Record<string, unknown> = {};
  try { metadata = row.metadata ? JSON.parse(row.metadata) as Record<string, unknown> : {}; } catch { metadata = {}; }
  const next = JSON.stringify({ ...metadata, agentPlan: plan });
  await db.update(opsChatMessages).set({ body: planBody(plan), metadata: next }).where(eq(opsChatMessages.id, row.id));
  row.metadata = next;
  broadcast("new_message", { channel: row.channel ?? "command", threadParentId: row.threadParentId ?? undefined });
}

/** The messages in the main chat by the person who asked or the teammate from the request on (the request, the plan,
 * their OK, the teammate's updates, the call results), oldest first. */
export async function messagesSincePlan<T>(db: Db, select: Record<string, unknown>, plan: PlanRow & { requestId?: number }, people: string[]): Promise<T[]> {
  if (plan.threadParentId) return [];
  const from = plan.requestId && plan.requestId < plan.id ? plan.requestId : plan.id;
  const rows = await db.select(select).from(opsChatMessages)
    .where(and(eq(opsChatMessages.channel, plan.channel ?? "command"), isNull(opsChatMessages.threadParentId), isNull(opsChatMessages.dmThread),
      gte(opsChatMessages.id, from), inArray(opsChatMessages.authorName, people)))
    // The newest 60 (a long-running plan keeps its latest messages), oldest first.
    .orderBy(desc(opsChatMessages.id)).limit(60) as T[];
  return rows.reverse();
}

/** What the teammate is told when a call in their plan has ended. */
export function afterCallNote(input: { personName: string; outcomeText: string; transcript: string | null; plan: AgentPlan | null; requester: string }): string {
  return [
    `[The call to ${input.personName} has ended. ${input.outcomeText}]`,
    ...(input.transcript ? [`[Transcript]\n${input.transcript.slice(0, 6000)}`] : []),
    ...(input.plan ? [`[Your plan now reads]\n${planLines(input.plan)}`] : []),
    `Tick off the call step with tick_step and tell @${input.requester} in one short line how it went. Don't start the next step: it starts by itself.`,
  ].join("\n\n");
}
