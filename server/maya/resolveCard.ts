/**
 * resolve_card (AI cost Phase 2, owner-approved 2026-12-31: "AI decides what needs to happen; code executes, verifies and
 * completes the work"). On a card, the teammate gives its whole plan in one call: the steps (each one of the card's own
 * tools, with that tool's input) and how the card ends (finish_card's fields). Code runs the steps in order, through the
 * card's own tool runner, so every rule is the same as when the teammate calls the tools one by one: what goes to a
 * customer waits for a click, nobody is called twice, nothing is sent twice, the task is claimed first, money stays open
 * for a person, a booking change goes through the autopilot and is checked by it, team changes stay with staff, no prices.
 *
 * Every step worked: the card is finished with finish_card, and the turn ends there (no AI call to say so).
 * A step failed or was refused: nothing after it runs, and the teammate gets what was done, what failed and what didn't
 * run, to decide (one more AI call, only then).
 */
import type Anthropic from "@anthropic-ai/sdk";
import type { MayaActionRecord, MayaToolResult, MayaToolRunner } from "./chat";

export const RESOLVE_CARD = "resolve_card";

/** The tool, with finish_card's own fields for how the card ends. */
export function resolveCardTool(finishCard: Anthropic.Tool): Anthropic.Tool {
  return {
    name: RESOLVE_CARD,
    description: "Do the card's work and finish it in one call, once you know what needs doing: list the steps in order (each one of your tools on this card, with the input you'd give that tool), and how the card ends (finish, the same as finish_card). LeadFlow runs each step exactly as if you called that tool (the same checks: what goes to a customer or a call waits on the card for a person's click), then finishes the card. If a step fails or is refused, nothing after it runs and you get the results back to decide. Lookups you still need: do those first, with the lookup tools. Each tool's own rules apply to its step.",
    input_schema: { type: "object", properties: {
      steps: { type: "array", description: "The work, in order. Can be empty when there's nothing to do but finish.", items: { type: "object", properties: {
        tool: { type: "string", description: "The tool's name (one of your tools on this card; not finish_card)." },
        input: { type: "object", description: "That tool's input, as you'd give it to the tool." },
      }, required: ["tool", "input"] } },
      finish: { ...(finishCard.input_schema as Record<string, unknown>), description: "How the card ends: finish_card's fields (outcome, summary, message, done_items, …). Used once every step worked." },
    }, required: ["steps", "finish"] },
  } as Anthropic.Tool;
}

const plain = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});

/** Why a step didn't work (null: it did). The same test the card's work notes use: an error, or an action that says it failed. */
export function stepProblem(result: MayaToolResult): string | null {
  const output = result.output as { error?: unknown } | null;
  if (output && typeof output === "object" && "error" in output) return String(output.error);
  if (result.action && result.action.ok === false) return result.action.summary || "It didn't work.";
  return null;
}

export type ResolveCardOptions = {
  /** The card's tool runner (every check of the card is in it). */
  run: MayaToolRunner;
  /** The tools this card has (a step with another name is refused). */
  tools: ReadonlySet<string>;
  /** Shows what's being done, as for a tool the AI calls itself. */
  onStep?: (name: string, input: Record<string, unknown>) => void;
};

/** Runs the plan. The actions of every step (and of finishing) come back as `actions`, as if each tool was called. */
export async function resolveCard(input: Record<string, unknown>, options: ResolveCardOptions): Promise<MayaToolResult> {
  const finish = plain(input.finish);
  if (typeof finish.outcome !== "string" || typeof finish.summary !== "string") {
    return { output: { error: "finish is needed, with outcome and summary (the same as finish_card). Nothing was done." } };
  }
  const steps = Array.isArray(input.steps) ? input.steps.map(plain) : [];
  const actions: MayaActionRecord[] = [];
  const results: Array<{ step: number; tool: string; answer: unknown }> = [];
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]!;
    const tool = String(step.tool ?? "");
    const stepInput = plain(step.input);
    let result: MayaToolResult;
    if (tool === RESOLVE_CARD || tool === "finish_card" || !options.tools.has(tool)) {
      result = { output: { error: tool === "finish_card" ? "finish_card isn't a step: put how the card ends in finish." : `${tool || "(no tool)"} isn't one of your tools on this card.` } };
    } else {
      try { options.onStep?.(tool, stepInput); } catch { /* display only */ }
      try { result = await options.run(tool, stepInput); } catch (error) {
        result = { output: { error: error instanceof Error ? error.message : String(error) } };
      }
    }
    for (const done of result.actions ?? []) actions.push({ ...done, at: done.at ?? Date.now() });
    if (result.action) actions.push({ ...result.action, at: Date.now() });
    const problem = stepProblem(result);
    if (problem) {
      return { actions, output: {
        error: `Step ${index + 1} (${tool || "no tool"}) didn't work: ${problem}`,
        done: results,
        failed: { step: index + 1, tool, answer: result.output },
        notRun: steps.slice(index + 1).map((later, at) => ({ step: index + 2 + at, tool: String(later.tool ?? "") })),
        next: "The card isn't finished. The steps listed as done were done and are not done again. Decide what to do now: another way for the failed step, the steps that didn't run, then finish the card (resolve_card or finish_card), or say in your message what a person has to do.",
      } };
    }
    results.push({ step: index + 1, tool, answer: result.output });
  }
  let ended: MayaToolResult;
  try { ended = await options.run("finish_card", finish); } catch (error) {
    ended = { output: { error: error instanceof Error ? error.message : String(error) } };
  }
  if (ended.action) actions.push({ ...ended.action, at: Date.now() });
  const finishOutput = plain(ended.output);
  return { actions, output: { done: results, finished: finishOutput, ...("error" in finishOutput ? { error: `Every step worked, but the card wasn't finished: ${String(finishOutput.error)}` } : {}) } };
}
