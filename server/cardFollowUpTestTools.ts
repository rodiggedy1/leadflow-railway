// Test double of the AI teammates' tools for the card tests (cardFollowUp.localdb.test.ts and the ones beside it): the real task
// store, and pretend texts. Used by tests only; nothing is ever sent.
import { teammateIdentity } from "./maya/tools";
import { newTimer, type AgentTimer } from "./maya/timers";
import { createClaudeCustomerTasksStore } from "./instinct/claudeCustomerTasksStore";

const NAMES = ["claim_task", "complete_task_item", "complete_task", "text_customer", "text_team", "set_timer", "look_up"];

export function createTools() {
  const timers: AgentTimer[] = [];
  /** What was "sent", in order; add a tool's name to `broken` to make it fail. */
  const sent: string[] = [];
  const broken = new Set<string>();
  const definitions = NAMES.map((name) => ({ name, description: name, input_schema: { type: "object" as const, properties: {} } }));
  const runTool = (db: unknown, teammate: { name: string; channel: string }) => async (name: string, input: Record<string, unknown>) => {
    const store = createClaudeCustomerTasksStore(db as never);
    const actor = teammateIdentity(teammate).actor;
    const summary = (task: { items: Array<{ id: string; completedBy: unknown }> }) => ({ task: { items: task.items.map((item) => ({ id: item.id, done: Boolean(item.completedBy) })) } });
    if (broken.has(name)) return { output: { error: "It didn't work." }, action: { tool: name, ok: false, summary: `${name} didn't work` } };
    switch (name) {
      case "claim_task": return { output: summary(await store.claimTask(Number(input.taskId), { ...actor })), action: { tool: name, ok: true, summary: "Claimed the task" } };
      case "complete_task_item": return { output: summary(await store.completeItem(Number(input.taskId), String(input.itemId), { ...actor })), action: { tool: name, ok: true, summary: `Ticked ${String(input.itemId)}` } };
      case "text_customer": case "text_team": sent.push(`${name}: ${String(input.text ?? "")}`); return { output: { sent: true }, action: { tool: name, ok: true, summary: `Texted: "${String(input.text ?? "")}"` } };
      case "set_timer": {
        const timer = newTimer({ dueAt: Date.now() + 3_600_000, check: String(input.check ?? "Check back"), requester: "System", requestId: Number(input.requestId ?? 1), setAt: Date.now(), sequence: timers.length + 1 });
        timers.push(timer);
        return { output: { set: true }, action: { tool: name, ok: true, summary: `Timer: check at 3:00 PM: "${timer.check}"` } };
      }
      default: return { output: { ok: true } };
    }
  };
  return { definitions, runTool, timers, sent, broken };
}
