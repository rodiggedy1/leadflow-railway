/**
 * Who works an Instinct task (owner-approved 2027-01-01: "distributing Instinct tasks among the appropriate AI teammates …
 * Route by the actual responsibility, using the board as a fallback. Keep Felix paused."). Decided in code when the card is
 * picked up, from facts already on it; no AI decides. The teammate who picks it up keeps it: every later look, reminder and
 * news post on the card goes to them (the pickup message's author, ./followThrough).
 *
 * The map follows each teammate's written responsibility (./handoffs HANDOFF_TEAM and the board rosters):
 * - what is still open on the card is a booking change, or a schedule conflict, short gap or untold change one left:
 *   Grant (Scheduling lead: moving, skipping or adding cleanings, arrival times, team requests);
 * - what is still open is money or payments (a fee or money decision, a refund or charge, a card link, a receipt):
 *   Elena (Finance lead: failed or expired cards, card links, receipts, what a customer owes);
 * - otherwise the board the customer's conversation was sorted onto: Schedule → Grant, Payments → Elena,
 *   Renewals → Marcus (Customer success lead there);
 * - everything else stays with Maya, as before: Command Chat (a manager flag, or not sorted), Same day operations (Felix
 *   stays paused), Sales, Human resources, Quality control, Office, or nothing known.
 * Felix is never chosen. Ask-first rules, tools and models are the same for every teammate.
 */
import { changeFlagOf, changePartIdOf, CLAUDE_CUSTOMER_TASK_ACTION, isDecisionStep } from "../../shared/claudeCustomerTasks";
import { isMoneyText } from "../../shared/cardMoney";
import type { Teammate } from "./chat";

export type TaskTeammateName = "Grant" | "Elena" | "Marcus" | "Maya";
type Step = { id?: unknown; title?: unknown; completedBy?: unknown };

/** The boards whose lead takes the card when nothing open on it says otherwise. */
export const TASK_BOARD_TEAMMATES: Readonly<Record<string, TaskTeammateName>> = { schedule: "Grant", payments: "Elena", renewals: "Marcus" };

/** Payments work by its words (Elena's written area: failed or expired cards, card links, receipts, what a customer owes).
 * A price alone is not: adding an extra at $35 is schedule work. */
const PAYMENT_WORK = /\b(?:card (?:link|on file)|payment (?:link|page|method)s?|(?:credit|debit) cards?|card (?:was |is )?(?:declined|expired|failed)|(?:declined|expired|failed) (?:card|payment|charge)s?|receipts?|invoices?|refund\w*|charg(?:e|ed|es|ing)|billing|billed|payments?|balance|owe[sd]?)\b/i;

const open = (task: unknown): Step[] => {
  const items = (task && typeof task === "object" ? (task as { items?: unknown }).items : null);
  return (Array.isArray(items) ? items as Step[] : []).filter((item) => item && !item.completedBy);
};

/** A step that is schedule work: a booking change, or what one left for the schedule. */
export const isScheduleStep = (step: Step): boolean => {
  const id = String(step.id ?? "");
  return changePartIdOf(id) !== null || ["conflict", "gap", "untold"].includes(changeFlagOf(id)?.kind ?? "");
};
/** A step that is money or payments work. */
export const isPaymentStep = (step: Step): boolean => {
  const title = String(step.title ?? "");
  return isDecisionStep(step.id) || isMoneyText(title) || PAYMENT_WORK.test(title);
};

/** Who works this task (pure): by what is still open on it, then by its conversation's board, else Maya. */
export function instinctTaskTeammateName(task: unknown, board: string | null | undefined): { name: TaskTeammateName; why: string } {
  const steps = open(task);
  if (steps.some(isScheduleStep)) return { name: "Grant", why: "schedule step" };
  if (steps.some(isPaymentStep)) return { name: "Elena", why: "payment step" };
  const byBoard = board ? TASK_BOARD_TEAMMATES[board] : undefined;
  return byBoard ? { name: byBoard, why: `${board} board` } : { name: "Maya", why: board ? `${board} board` : "no board" };
}

const readTask = (metadata: string | null | undefined): unknown => {
  try { return metadata ? (JSON.parse(metadata) as { task?: unknown }).task ?? null : null; } catch { return null; }
};

/** The teammate who picks up this card: for an Instinct task, by the rules above; otherwise null (the card's kind decides,
 * as before). Never throws: anything unreadable leaves it with Maya. */
export async function routedTaskTeammate(db: unknown, card: { quickAction?: string | null; metadata?: string | null }, now = Date.now()): Promise<Teammate | null> {
  if (card.quickAction !== CLAUDE_CUSTOMER_TASK_ACTION) return null;
  const [{ sortedBoardOf }, { handoffTeammate }, { MAYA_TEAMMATE }] = await Promise.all([import("../boardRouting"), import("./handoffs"), import("./chat")]);
  try {
    const task = readTask(card.metadata);
    const steps = open(task);
    // The board is only read when nothing open on the card already decides it.
    const board = steps.some(isScheduleStep) || steps.some(isPaymentStep) ? null : await sortedBoardOf(db, card.metadata ?? null, now);
    const { name } = instinctTaskTeammateName(task, board);
    return (name === MAYA_TEAMMATE.name ? null : handoffTeammate(name)) ?? MAYA_TEAMMATE;
  } catch {
    return MAYA_TEAMMATE;
  }
}

/** The AI teammate working a card: the author of its pickup message (follow:<card id>), or null while nobody has it. */
export async function cardTeammateName(db: { execute: (query: any) => Promise<unknown> }, cardId: number): Promise<string | null> {
  const { sql } = await import("drizzle-orm");
  const { followKey } = await import("./followThrough");
  const result = await db.execute(sql`SELECT authorName FROM ops_chat_messages WHERE activeDedupKey = ${followKey(cardId)} LIMIT 1`);
  const rows = (Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result) as Array<{ authorName?: unknown }>;
  const name = Array.isArray(rows) ? String(rows[0]?.authorName ?? "").trim() : "";
  return name || null;
}

/** The AI teammate a card goes to: whoever picked it up, else who it is routed to now (an Instinct task), else null. */
export async function workingTeammateName(db: { execute: (query: any) => Promise<unknown> }, cardId: number, now = Date.now()): Promise<string | null> {
  const picked = await cardTeammateName(db, cardId);
  if (picked) return picked;
  const { sql } = await import("drizzle-orm");
  const result = await db.execute(sql`SELECT quickAction, metadata FROM ops_chat_messages WHERE id = ${cardId} LIMIT 1`);
  const rows = (Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result) as Array<{ quickAction?: string | null; metadata?: string | null }>;
  const card = Array.isArray(rows) ? rows[0] : undefined;
  return card ? (await routedTaskTeammate(db, card, now))?.name ?? null : null;
}
