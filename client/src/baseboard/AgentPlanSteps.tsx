/**
 * An AI teammate's plan for a multi-step request (owner-approved 2026-12-19): the plain list the owner liked, under the
 * teammate's words, ticked off as each step is done:
 *   ☐ Call Casey Lark: Team Alba is outside
 *   ☐ Text Team Alba what Casey says
 *   ☐ Remind Rohan at 4 to check it's done
 * The plan is in the message's metadata (agentPlan, server/maya/plans.ts); the message text has the same list.
 */
import "./agent-plan.css";

export type AgentPlanStepView = { text: string; status: "todo" | "waiting" | "done" | "failed" | "skipped"; note?: string | null };
export type AgentPlanView = { intro: string; steps: AgentPlanStepView[]; state: string };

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
      return [{ text: step.text, status, note: typeof step.note === "string" && step.note.trim() ? step.note : null }];
    });
    if (!steps.length) return null;
    return { intro: typeof plan.intro === "string" ? plan.intro : "", steps, state: typeof plan.state === "string" ? plan.state : "awaiting_ok" };
  } catch { return null; }
}

export function AgentPlanSteps({ plan }: { plan: AgentPlanView }) {
  return <ul className={`bb-agent-plan${plan.state === "replaced" ? " is-replaced" : ""}`} aria-label="Plan">
    {plan.steps.map((step, index) => <li key={index} className={`is-${step.status}`}>
      <span className="bb-agent-plan-mark" aria-hidden="true">{MARK[step.status]}</span>
      <span className="bb-agent-plan-text">{step.text}{step.note && <small>{step.note}</small>}</span>
      <span className="bb-agent-plan-sr">{step.status === "todo" ? "to do" : step.status}</span>
    </li>)}
  </ul>;
}
