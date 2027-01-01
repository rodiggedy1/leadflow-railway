// New work on an open card is a new message on the board (owner, 2026-12-30: "it adds to the existing card with no
// notification that anything was added ... no notification is made to the count on the boards ... this has to be fixed for
// all cards with multiple requests for the same client. otherwise everything is going to be buried"; "this should go for
// all cards with multiple tasks").
//
// The card itself only moves to the bottom of the board, and a board's number only counts new main messages, so the
// card's teammate says it in a new main message that quotes the card: it counts on the card's board like any other
// message, and the card is right above it. One message per later text, however many steps or changes it added. Nothing
// is sent to the customer, and nothing about the card changes.
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { CHANGE_PART_CHANNEL, type CustomerTask } from "../../shared/claudeCustomerTasks";

type Q = { execute(query: ReturnType<typeof sql>): Promise<unknown> };
const rowsOf = (result: unknown): Record<string, any>[] => (Array.isArray(result) && Array.isArray(result[0]) ? result[0] : (result as Record<string, any>[]) ?? []);

/** One message per later text: its changes ("…:change-2") and steps share it. */
export const cardNewsKey = (cardId: number, key: string) =>
  `card-news:${cardId}:${createHash("sha256").update(key.replace(/:change-\d+$/, "")).digest("hex").slice(0, 16)}`;

const AI_ID = /-ai$/;
/** The wording, in the card's teammate's voice. */
export function cardNewsText(card: Pick<CustomerTask, "customerName" | "owner">, text: string): string {
  const first = card.customerName?.trim().split(/\s+/)[0];
  const who = first ? first.charAt(0).toUpperCase() + first.slice(1) : "The customer";
  const said = text.replace(/\s+/g, " ").trim();
  const quote = said.length > 200 ? `${said.slice(0, 197).trimEnd()}...` : said;
  const person = card.owner && !AI_ID.test(card.owner.id) ? card.owner.name.trim().split(/\s+/)[0] : null;
  return `${who} came back with another request${quote ? `: “${quote}”` : ""}. I've added it to their card${person ? ` (${person} has it)` : ""}.`;
}

/** Posts the message, inside the caller's transaction (it shows once that commits). Never throws: the work is on the card. */
export async function announceCardNews(tx: Q, card: CustomerTask, input: { key: string; text: string }, now = Date.now()): Promise<void> {
  try {
    const dedup = cardNewsKey(card.id, input.key);
    if (rowsOf(await tx.execute(sql`SELECT id FROM ops_chat_messages WHERE activeDedupKey = ${dedup} LIMIT 1`)).length) return;
    const [row] = rowsOf(await tx.execute(sql`SELECT channel, authorName, body FROM ops_chat_messages WHERE id = ${card.id} LIMIT 1`));
    if (!row || row.channel === CHANGE_PART_CHANNEL) return;
    // The card's own AI teammate (one card, one voice): the AI that has it, the one working it (owner-approved 2027-01-01:
    // Instinct's tasks go to the teammate whose work they are), or the one who follows this kind of card through.
    const owner = card.owner && AI_ID.test(card.owner.id) && card.owner.id !== "leadflow-ai" ? card.owner.name : null;
    const [{ followThroughTeammate }, { cardTeammateName }] = await Promise.all([import("../maya/followThrough"), import("../maya/taskRouting")]);
    const working = owner ? null : await cardTeammateName(tx, card.id).catch(() => null);
    const author = owner ?? working ?? followThroughTeammate("claude_customer_task")?.name ?? "Maya";
    const metadata = JSON.stringify({ cardNews: { cardId: card.id }, customerPhone: card.customerPhone });
    await tx.execute(sql`INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, metadata, replyToId, replyToBody, replyToAuthor, activeDedupKey, createdAt)
      VALUES (${row.channel}, ${author}, 'agent', ${cardNewsText(card, input.text)}, ${metadata}, ${card.id}, ${String(card.title ?? row.body ?? "").slice(0, 512)},
        ${String(row.authorName ?? "").slice(0, 128)}, ${dedup}, ${new Date(now + 1)})`);
  } catch (error) {
    console.error(`[CardNews] card #${card.id}: the board message about new work wasn't posted:`, error instanceof Error ? error.message.slice(0, 200) : "unknown");
  }
}

/** The teammate came back to the card about that new request: the board message about it now says how it ended, in their
 * words (it already counted on the board when it was posted). Only a message posted since `since`; never throws. */
export async function finishCardNews(db: Q, cardId: number, since: number, text: string): Promise<void> {
  try {
    const body = text.replace(/\s+\n/g, "\n").trim();
    if (!body) return;
    const [row] = rowsOf(await db.execute(sql`SELECT id FROM ops_chat_messages WHERE replyToId = ${cardId} AND threadParentId IS NULL
      AND authorRole = 'agent' AND activeDedupKey LIKE ${`card-news:${cardId}:%`} AND createdAt >= ${new Date(since - 30 * 60_000)} ORDER BY id DESC LIMIT 1`));
    if (row) await db.execute(sql`UPDATE ops_chat_messages SET body = ${body.slice(0, 4000)} WHERE id = ${row.id}`);
  } catch (error) {
    console.error(`[CardNews] card #${cardId}: the board message wasn't brought up to date:`, error instanceof Error ? error.message.slice(0, 200) : "unknown");
  }
}
