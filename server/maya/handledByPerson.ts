/**
 * "I handled it" (owner-approved 2026-12-30: "tick only what the person covered, and ask if it's unclear" and "Never interpret
 * a general \"I handled it\" as authorization to settle an outstanding financial decision."). A coworker tells an AI teammate
 * that something is done, and the teammate ticks it or closes the card in their name (./tools complete_task). Here in code:
 * - a task with several open steps closes only when the teammate says the person covered all of them; otherwise only the
 *   named steps are ticked and the card stays open with the rest;
 * - a money step stays open until a person said what was decided about the money: in this message, earlier in the card's
 *   thread, or as the answer to the question about it. A coworker's own Mark done button works as before.
 */
import { desc, eq, and, lt, isNull } from "drizzle-orm";
import { opsChatMessages } from "../../drizzle/schema";
import { answersPlainly, isMoneyStep, MONEY_QUESTION, saysMoneyDecision } from "./cardDuty";
import { isAiRow, objectOf } from "./cardNews";
import { handoffTeammate } from "./handoffs";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;
type Said = { id: number; authorName: string; authorRole?: string | null; quickAction?: string | null; body?: string | null; channel?: string | null; threadParentId?: number | null };
type Step = { id: string; title: string };

/** Did a person write this (not a card, not an AI teammate)? A teammate working a card by itself is judged by the records. */
export const saidByPerson = (message: Said) => message.authorRole !== "system" && message.authorRole !== "agent" && !message.quickAction && !handoffTeammate(message.authorName);

/** Did a person say what was decided about the money? */
export async function moneySettled(db: Db, message: Said): Promise<boolean> {
  const text = message.body ?? "";
  if (saysMoneyDecision(text)) return true;
  const here = message.threadParentId ? eq(opsChatMessages.threadParentId, message.threadParentId)
    : and(isNull(opsChatMessages.threadParentId), eq(opsChatMessages.channel, message.channel ?? "command"));
  const rows = await db.select({ authorName: opsChatMessages.authorName, authorRole: opsChatMessages.authorRole, body: opsChatMessages.body, metadata: opsChatMessages.metadata })
    .from(opsChatMessages).where(and(here, lt(opsChatMessages.id, message.id))).orderBy(desc(opsChatMessages.id)).limit(message.threadParentId ? 200 : 15) as Array<{ authorName: string; authorRole: string | null; body: string; metadata: string | null }>;
  // Earlier in the card's own thread. The board's main chat is about anything.
  if (message.threadParentId && rows.some((row) => row.authorRole !== "system" && !isAiRow(row) && saysMoneyDecision(row.body))) return true;
  const actions = objectOf(rows.find(isAiRow)?.metadata).mayaActions;
  return answersPlainly(text) && Array.isArray(actions) && actions.some((action) => action?.moneyAsked === true);
}

export type Handled = { tick: Step[]; held: Step[]; left: Step[] };
const list = (steps: readonly Step[]) => steps.map((step) => `${step.id} "${step.title}"`).join("; ");

/** Which open steps the person's words cover. A text: why nothing is ticked, for the teammate to act on. */
export function stepsHandled(open: readonly Step[], input: { items: readonly string[]; wholeCard: boolean; person: string | null; settled: boolean }): Handled | string {
  const unknown = input.items.filter((id) => !open.some((step) => step.id === id));
  if (unknown.length) return `Not an open step on this card: ${unknown.join(", ")}. Open: ${list(open) || "none"}.`;
  if (input.person && !input.items.length && !input.wholeCard && open.length > 1) {
    return `Nothing was ticked. This card has several open steps: ${list(open)}. Give items with the ones ${input.person} covered, or whole_card true only when they said all of it is done. If their words don't make that clear, ask them one short question that names the open steps.`;
  }
  const covered = input.items.length ? open.filter((step) => input.items.includes(step.id)) : [...open];
  const held = input.settled ? [] : covered.filter((step) => isMoneyStep(step.title));
  return { tick: covered.filter((step) => !held.includes(step)), held, left: open.filter((step) => !covered.includes(step)) };
}

/** What the teammate is told when the card stays open. */
export function stillOpenNote({ held, left }: Handled): string {
  return [
    "The card stays open. Say briefly what is still open.",
    ...(held.length ? [`A general "I handled it" doesn't settle money: ${list(held)}. Ask the person one short question about it. ${MONEY_QUESTION}`] : []),
    ...(left.length ? [`Not covered: ${list(left)}.`] : []),
  ].join(" ");
}
