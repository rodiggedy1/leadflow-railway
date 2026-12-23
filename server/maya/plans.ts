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
 */
import { and, desc, eq, gte, inArray, isNull, like } from "drizzle-orm";
import { opsChatMessages } from "../../drizzle/schema";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export type PlanStepStatus = "todo" | "waiting" | "done" | "failed" | "skipped";
export type PlanStep = { text: string; status: PlanStepStatus; note?: string | null };
/** awaiting_ok: shown, waiting for the person's OK. running: OK'd, being done. finished: every step ticked. replaced: a newer plan took its place. */
export type PlanState = "awaiting_ok" | "running" | "finished" | "replaced";
/** requestId: the message that asked for it (kept when a plan is rewritten), so the teammate always reads the request. */
export type AgentPlan = { intro: string; steps: PlanStep[]; state: PlanState; requester: string; requestId?: number };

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

/** Ticks one step (1-based). The plan is running once anything is ticked, and finished when no step is left to do. */
export function tickPlan(plan: AgentPlan, step: number, status: PlanStepStatus, note?: string | null): { ok: true; plan: AgentPlan } | { ok: false; error: string } {
  if (!Number.isInteger(step) || step < 1 || step > plan.steps.length) return { ok: false, error: `There is no step ${step}; the plan has ${plan.steps.length}.` };
  if (!(status in MARK)) return { ok: false, error: "Say done, failed, skipped or waiting." };
  const steps = plan.steps.map((current, index) => index === step - 1 ? { text: current.text, status, ...(note?.trim() ? { note: note.trim().slice(0, 200) } : {}) } : current);
  const left = steps.some((current) => current.status === "todo" || current.status === "waiting");
  return { ok: true, plan: { ...plan, steps, state: left ? "running" : "finished" } };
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
    `Tick off the call step with tick_step, then carry on with the next steps of the plan. When you're done (or stuck), tell @${input.requester} what you did.`,
  ].join("\n\n");
}
