/**
 * A card's paperwork done by LeadFlow instead of by the AI (owner-approved 2026-12-29, AI cost change 5: "Automate
 * administrative paperwork in code without weakening action verification, approval requirements or task completion accuracy").
 * Every step the AI took for it was a full AI call that read the whole card again:
 * - the customer's records and open tasks, which every card starts with, are read before the AI starts;
 * - a task card is claimed for the teammate at their first step, in their name;
 * - the items they say they finished are ticked together, and their message comes with finish_card, so the work ends there.
 * The same tools and the same task rules run (./tools, ../instinct/claudeCustomerTasksStore). The AI still decides what is done,
 * what is left for a person and what it says; the tools for each step stay available to it.
 */
import type { MayaActionRecord, MayaToolResult, MayaTools } from "./chat";
import { isDecisionStep } from "../../shared/claudeCustomerTasks";
import { leanAnswer } from "./leanAnswer";
import { briefRecords, cardBriefNote, MESSAGES_BEFORE_CARD, MESSAGES_BEFORE_LOOK } from "./cardBrief";

/** A card summary longer than this is not put in the card's message: the teammate reads the records with the tool, as before. */
export const RECORDS_FIRST_MAX_CHARS = 200_000;

/** The customer's phone as the card itself holds it (null when it doesn't: the teammate looks the customer up, as before). */
export function cardCustomerPhone(metadata: string | null | undefined): string | null {
  try {
    const meta = JSON.parse(metadata ?? "{}") as { customerPhone?: unknown; task?: { customerPhone?: unknown } | null } | null;
    const phone = meta?.task?.customerPhone ?? meta?.customerPhone;
    return typeof phone === "string" && phone.replace(/\D/g, "").length >= 10 ? phone : null;
  } catch { return null; }
}

/** `read`: the two answers exactly as the note shows them (the same answer read again is pointed to). `customerName`: the
 * customer's name in the records, if any. */
export type RecordsFirst = { note: string; read: Array<{ tool: string; content: string }>; customerName: string | null };

/** Reads the customer's records and open tasks with the teammate's own tools, and puts the card summary (./cardBrief, AI cost
 * Phase 1) in the card's message: everything, except the older text messages, which read_customer gives in full.
 * `cardOpenedMs`: when the card was posted. Null when there is no phone, a read fails or the summary is too long: the
 * teammate then reads them itself, as before. Never throws.
 * Owner-approved 2027-01-01: it starts with the starter set (./cardBrief starterRecords); the rest is one read_customer away.
 * `look`: a look at the card again; `cardOpenedMs` is then when the news began, and fewer messages before it are shown. */
export async function readRecordsFirst(tools: Pick<MayaTools, "definitions" | "run">, phone: string | null, cardOpenedMs: number | null = null, options: { look?: boolean } = {}): Promise<RecordsFirst | null> {
  if (!phone) return null;
  const lookups = ["read_customer", "open_tasks"];
  if (!lookups.every((name) => tools.definitions.some((tool) => tool.name === name))) return null;
  try {
    const answers = await Promise.all(lookups.map((name) => tools.run(name, { phone })));
    if (answers.some(({ output }) => !output || typeof output !== "object" || "error" in output)) return null;
    const [customer, tasks] = answers.map((answer) => answer.output);
    const look = Boolean(options.look);
    const shown = briefRecords(customer, cardOpenedMs, look ? MESSAGES_BEFORE_LOOK : MESSAGES_BEFORE_CARD).answer;
    const read = [{ tool: "read_customer", content: leanAnswer(shown) }, { tool: "open_tasks", content: leanAnswer(tasks) }];
    if (read.reduce((total, answer) => total + answer.content.length, 0) > RECORDS_FIRST_MAX_CHARS) return null;
    const name = (customer as { customerName?: unknown }).customerName;
    return { read, customerName: typeof name === "string" && name.trim() ? name.trim() : null,
      note: cardBriefNote({ phone, readCustomer: customer, openTasks: tasks, cardOpenedMs, look }) };
  } catch (error) {
    console.warn("[After the card] records not read first:", error instanceof Error ? error.message : error);
    return null;
  }
}

/** What the teammate reads about looking first. */
export const LOOK_FIRST = "LOOK FIRST: read the customer's records (read_customer: their texts, calls, bookings; open_tasks) and the card's thread before you act.";
// Owner-approved 2027-01-01: "Start with relevant information and retrieve more when necessary. Preserve unrestricted access to the
// full customer history when the task requires it."
export const LOOK_FIRST_READ = "LOOK FIRST: read the customer's records at the end of this message (their recent texts, upcoming visits, today's status and open tasks) and the card's thread before you act. LeadFlow read those records when this started, so they are current: don't read the same again. Read what the question needs on top: the notes say what was left out and which read gives it, and nothing in the customer's file is off limits when the work needs it.";

type Finish = { outcome: "handled" | "needs_you"; doneItems: string[] };
const itemIds = (value: unknown): string[] => (Array.isArray(value) ? value : []).filter((id): id is string => typeof id === "string" && Boolean(id.trim())).map((id) => id.trim());

/** The paperwork of one task card. `taskId` null (not a task, or helping on someone else's card): nothing is claimed or ticked.
 * `tick`: a person has the task (./cardFollowUp): the steps are ticked for them and the task stays theirs. */
export function createTaskPaperwork(run: MayaTools["run"], taskId: number | null, tick?: MayaTools["run"]) {
  const actions: MayaActionRecord[] = [];
  let claimed = taskId === null || Boolean(tick);
  const step = async (name: string, input: Record<string, unknown>): Promise<MayaToolResult> => {
    let result: MayaToolResult;
    try { result = await (tick && name === "complete_task_item" ? tick : run)(name, input); }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result = { output: { error: message }, action: { tool: name, ok: false, summary: message.slice(0, 200) } };
    }
    if (result.action) actions.push({ ...result.action, at: Date.now() });
    return result;
  };
  const problem = (result: MayaToolResult): string | null => {
    const output = result.output as { error?: unknown } | null;
    return output && typeof output === "object" && "error" in output ? String(output.error) : null;
  };
  return {
    actions,
    /** Before the teammate's first step: the task becomes theirs. Someone else got it first: why (once), and nothing runs. */
    async claim(tool: string): Promise<string | null> {
      if (claimed || tool === "claim_task" || tool === "complete_task") return null;
      claimed = true;
      return problem(await step("claim_task", { taskId }));
    },
    /** With finish_card: ticks what they say is done. Returns what doesn't add up: an item that couldn't be ticked, or a task
     * called handled with an item they left out of their own list. */
    async finish(finish: Finish): Promise<string[]> {
      if (taskId === null || !finish.doneItems.length) return [];
      const taken = tick ? null : await this.claim("finish_card");
      if (taken) return [taken];
      const problems: string[] = [];
      let items: Array<{ id?: unknown; done?: unknown }> = [];
      for (const itemId of Array.from(new Set(finish.doneItems))) {
        const result = await step("complete_task_item", { taskId, itemId });
        const failed = problem(result);
        if (failed) problems.push(`${itemId}: ${failed}`);
        else items = (result.output as { task?: { items?: typeof items } } | null)?.task?.items ?? items;
      }
      if (finish.outcome === "handled") for (const item of items) if (item.done === false && !isDecisionStep(item.id)) problems.push(`${String(item.id)}: not in done_items, so it isn't finished`);
      return problems;
    },
  };
}
export const readFinish = (input: Record<string, unknown>) => ({ doneItems: itemIds(input.done_items), message: typeof input.message === "string" ? input.message.trim() : "" });
