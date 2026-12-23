/**
 * An AI teammate's plan for a multi-step request (owner-approved 2026-12-19): the plain list the owner liked, under the
 * teammate's words, ticked off as each step is done:
 *   ☐ Call Casey Lark: Team Alba is outside
 *   ☐ Text Team Alba what Casey says
 *   ☐ Remind Rohan at 4 to check it's done
 * The plan is in the message's metadata (agentPlan, server/maya/plans.ts); the message text has the same list.
 */
import { useState } from "react";
import { trpc } from "@/lib/trpc";
import "./agent-plan.css";

/** done: what the step already did successfully (Phase 3): shown in the warning before Retry step. */
export type AgentPlanStepView = { text: string; status: "todo" | "waiting" | "done" | "failed" | "skipped"; note?: string | null; done?: string[] };
/** details: a morning update's full write-up, shown under the list (owner-approved 2026-12-20); plans have none.
 * currentStep: the step being done right now (one step per turn, owner-approved 2026-12-23). */
export type AgentPlanView = { intro: string; steps: AgentPlanStepView[]; state: string; details?: string | null; currentStep?: number | null; stoppedBy?: string | null };

const MARK: Record<AgentPlanStepView["status"], string> = { todo: "☐", waiting: "⏳", done: "✅", failed: "⚠️", skipped: "➖" };
const STATUSES = Object.keys(MARK);

/** The plan in a message's metadata, or null (every other message). */
export function agentPlanFromMetadata(metadata: string | null | undefined): AgentPlanView | null {
  if (!metadata) return null;
  try {
    const plan = (JSON.parse(metadata) as { agentPlan?: Record<string, unknown> }).agentPlan;
    if (!plan || !Array.isArray(plan.steps) || !plan.steps.length) return null;
    const steps = plan.steps.flatMap((raw): AgentPlanStepView[] => {
      const step = raw as Record<string, unknown>;
      if (typeof step?.text !== "string" || !step.text.trim()) return [];
      const status = STATUSES.includes(String(step.status)) ? step.status as AgentPlanStepView["status"] : "todo";
      const done = Array.isArray(step.actions) ? step.actions.flatMap((raw) => {
        const action = raw as Record<string, unknown>;
        return action?.ok === true && typeof action.summary === "string" && action.summary.trim() ? [action.summary] : [];
      }) : [];
      return [{ text: step.text, status, note: typeof step.note === "string" && step.note.trim() ? step.note : null, ...(done.length ? { done } : {}) }];
    });
    if (!steps.length) return null;
    const current = plan.current as { step?: unknown } | null | undefined;
    return { intro: typeof plan.intro === "string" ? plan.intro : "", steps, state: typeof plan.state === "string" ? plan.state : "awaiting_ok",
      ...(typeof current?.step === "number" ? { currentStep: current.step } : {}), ...(typeof plan.stoppedBy === "string" ? { stoppedBy: plan.stoppedBy } : {}) };
  } catch { return null; }
}

/** The checklist under a teammate's "all done" message: the same list as their plan, every box ticked (owner,
 * 2026-12-19: "the after ui should just be the before ui with the boxes with green checks"; server/maya/chat.ts). */
export function agentPlanDoneFromMetadata(metadata: string | null | undefined): AgentPlanView | null {
  if (!metadata) return null;
  try {
    const done = (JSON.parse(metadata) as { agentPlanDone?: unknown }).agentPlanDone;
    if (!done || typeof done !== "object") return null;
    const view = agentPlanFromMetadata(JSON.stringify({ agentPlan: { ...done, intro: "", state: "finished" } }));
    return view;
  } catch { return null; }
}

/** A teammate's morning update (owner-approved 2026-12-19, server/maya/morning.ts) shown the same plain way: its line,
 * then ✅ for each check that's fine and ⚠️ for each that needs attention. Null for every other message. */
export function agentMorningFromMetadata(metadata: string | null | undefined): AgentPlanView | null {
  if (!metadata) return null;
  try {
    const report = (JSON.parse(metadata) as { agentMorning?: Record<string, unknown> }).agentMorning;
    if (!report || !Array.isArray(report.checks)) return null;
    const steps = report.checks.flatMap((raw): AgentPlanStepView[] => {
      const check = raw as Record<string, unknown>;
      if (typeof check?.text !== "string" || !check.text.trim()) return [];
      return [{ text: check.text, status: check.ok === false ? "failed" : "done", note: typeof check.note === "string" && check.note.trim() ? check.note : null }];
    });
    if (!steps.length) return null;
    const details = typeof report.details === "string" && report.details.trim() ? report.details : null;
    return { intro: typeof report.intro === "string" ? report.intro : "", steps, state: "finished", details };
  } catch { return null; }
}

/** The plan's next open step (1-based) when it failed or was interrupted and waits for Retry step or Skip step, else null. */
export function stepWaitingForPerson(plan: AgentPlanView): number | null {
  if (plan.state !== "running" || plan.currentStep) return null;
  const index = plan.steps.findIndex((step) => step.status !== "done" && step.status !== "skipped");
  return index >= 0 && plan.steps[index]!.status === "failed" ? index + 1 : null;
}

/** planId: the plan's message, for its buttons (one step per turn, owner-approved 2026-12-23): Retry step and Skip step on
 * a failed or interrupted step, and Stop plan while it runs. Without it (a finished checklist, a morning update) no buttons. */
export function AgentPlanSteps({ plan, planId }: { plan: AgentPlanView; planId?: number }) {
  const waiting = planId ? stepWaitingForPerson(plan) : null;
  return <>
    <ul className={`bb-agent-plan${plan.state === "replaced" || plan.state === "stopped" ? " is-replaced" : ""}`} aria-label="Plan">
      {plan.steps.map((step, index) => <li key={index} className={`is-${step.status}`}>
        <span className="bb-agent-plan-mark" aria-hidden="true">{MARK[step.status]}</span>
        <span className="bb-agent-plan-text">{step.text}{step.note && <small>{step.note}</small>}</span>
        <span className="bb-agent-plan-sr">{step.status === "todo" ? "to do" : step.status}</span>
      </li>)}
    </ul>
    {plan.state === "stopped" && <p className="bb-agent-plan-stopped">Plan stopped{plan.stoppedBy ? ` by ${plan.stoppedBy}` : ""}. No more steps will start.</p>}
    {planId && plan.state === "running" && <AgentPlanButtons planId={planId} plan={plan} waiting={waiting} />}
  </>;
}

function AgentPlanButtons({ planId, plan, waiting }: { planId: number; plan: AgentPlanView; waiting: number | null }) {
  // The checklist refreshes from the chat's live update once the plan changes.
  const [error, setError] = useState<string | null>(null);
  // A step that already did something is retried only after this in-card warning is confirmed.
  const [confirmRetry, setConfirmRetry] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const handle = { onSuccess: (result: { ok: boolean; error?: string }) => { setError(result.ok ? null : result.error ?? "That didn't work."); setConfirmRetry(false); setConfirmStop(false); },
    onError: () => setError("That didn't work. Try again.") };
  const retry = trpc.agentPlan.retryStep.useMutation(handle);
  const skip = trpc.agentPlan.skipStep.useMutation(handle);
  const stop = trpc.agentPlan.stop.useMutation(handle);
  const busy = retry.isPending || skip.isPending || stop.isPending;
  const already = waiting ? plan.steps[waiting - 1]?.done ?? [] : [];
  return <div className="bb-agent-plan-actions">
    {waiting && !confirmRetry && <>
      <button type="button" disabled={busy} onClick={() => already.length ? setConfirmRetry(true) : retry.mutate({ planId, step: waiting })}>Retry step</button>
      <button type="button" disabled={busy} onClick={() => skip.mutate({ planId, step: waiting })}>Skip step</button>
    </>}
    {!confirmStop && <button type="button" className="is-quiet" disabled={busy} onClick={() => setConfirmStop(true)}>Stop plan</button>}
    {confirmRetry && waiting && <div className="bb-agent-plan-confirm" role="alert">
      <span>⚠️ This step already did: {already.join("; ")}. Retrying could do it twice. The teammate is told not to repeat it.</span>
      <button type="button" disabled={busy} onClick={() => retry.mutate({ planId, step: waiting, confirmRepeat: true })}>Retry anyway</button>
      <button type="button" disabled={busy} onClick={() => setConfirmRetry(false)}>Don't retry</button>
    </div>}
    {confirmStop && <div className="bb-agent-plan-confirm" role="alert">
      <span>Stop this plan? No more steps will start.</span>
      <button type="button" disabled={busy} onClick={() => stop.mutate({ planId })}>Stop plan</button>
      <button type="button" disabled={busy} onClick={() => setConfirmStop(false)}>Keep going</button>
    </div>}
    {error && <p className="bb-agent-plan-error">{error}</p>}
  </div>;
}
