/**
 * One card per booking for portal messages (owner, 2026-12-21: "this could be one card not two"; approved with the list on
 * 2026-12-22). A customer's portal message makes the "Customer portal message" card as before. A further message about the
 * same booking within 24 hours, while that card is still open (not dismissed, nobody marked it done), goes under that card
 * as a reply instead of making a second card, and an exact repeat of a message already on the card adds nothing. The office
 * text and the cleaner's text are unchanged (they are sent by the router as before).
 */
import { and, asc, desc, eq, gte, isNull, like } from "drizzle-orm";
import { opsChatMessages } from "../drizzle/schema";
import { readBoardCardState } from "../shared/boardCardState";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export const PORTAL_MESSAGE_ACTION = "customer_portal_message";
export const PORTAL_CARD_WINDOW_MS = 24 * 60 * 60_000;

export type PortalCardInput = {
  leadflowJobId: number; customerName: string; customerPhone: string; jobDate: string;
  /** The card's text (as before). */
  officeMessage: string;
  /** What the customer wrote. */
  body: string;
};

function insertId(result: unknown): number {
  const first = Array.isArray(result) ? result[0] : result;
  return Number((first as { insertId?: number })?.insertId ?? 0);
}

const sameText = (a: string, b: string) => a.trim().replace(/\s+/g, " ") === b.trim().replace(/\s+/g, " ");

/** The customer's words on a card or under it (the "Message:" line on the card; the reply's own words under it). */
export function portalWords(body: string): string {
  const line = body.split("\n").find((part) => part.startsWith("Message: "));
  if (line !== undefined) return body.slice(body.indexOf(line) + "Message: ".length);
  const wrote = /^.+? wrote again: ([\s\S]*)$/.exec(body);
  return wrote ? wrote[1] : body;
}

/** Posts the portal message: a new card, a reply under the booking's open card, or nothing for an exact repeat. */
export async function postPortalMessageCard(db: Db, input: PortalCardInput, nowMs: number = Date.now()): Promise<{ kind: "card" | "reply" | "repeat"; id: number; cardId: number }> {
  const metadata = JSON.stringify({ leadflowJobId: input.leadflowJobId, customerName: input.customerName, customerPhone: input.customerPhone, jobDate: input.jobDate });
  const cards = await db.select({ id: opsChatMessages.id, body: opsChatMessages.body, metadata: opsChatMessages.metadata, cardStatus: opsChatMessages.cardStatus })
    .from(opsChatMessages).where(and(
      eq(opsChatMessages.channel, "command"), eq(opsChatMessages.quickAction, PORTAL_MESSAGE_ACTION), isNull(opsChatMessages.threadParentId),
      like(opsChatMessages.metadata, `{"leadflowJobId":${input.leadflowJobId},%`),
      gte(opsChatMessages.createdAt, new Date(nowMs - PORTAL_CARD_WINDOW_MS)),
    )).orderBy(desc(opsChatMessages.id)).limit(5) as Array<{ id: number; body: string; metadata: string | null; cardStatus: string | null }>;
  const open = (Array.isArray(cards) ? cards : []).find((card) => card.cardStatus !== "dismissed" && !readBoardCardState(card.metadata).doneBy);
  if (!open) {
    const id = insertId(await db.insert(opsChatMessages).values({
      channel: "command", cleanerJobId: null, authorName: "Customer Portal", authorRole: "system", body: input.officeMessage,
      quickAction: PORTAL_MESSAGE_ACTION, metadata,
    }));
    return { kind: "card", id, cardId: id };
  }
  const replies = await db.select({ id: opsChatMessages.id, body: opsChatMessages.body }).from(opsChatMessages)
    .where(and(eq(opsChatMessages.threadParentId, open.id), eq(opsChatMessages.quickAction, PORTAL_MESSAGE_ACTION))).orderBy(asc(opsChatMessages.id)) as Array<{ id: number; body: string }>;
  const already = [open.body, ...(Array.isArray(replies) ? replies : []).map((row) => row.body)].some((body) => sameText(portalWords(body), input.body));
  if (already) return { kind: "repeat", id: open.id, cardId: open.id };
  const first = input.customerName.trim().split(/\s+/)[0] || "The customer";
  const id = insertId(await db.insert(opsChatMessages).values({
    channel: "command", cleanerJobId: null, authorName: "Customer Portal", authorRole: "system", body: `${first} wrote again: ${input.body}`,
    quickAction: PORTAL_MESSAGE_ACTION, metadata, threadParentId: open.id,
  }));
  await db.update(opsChatMessages).set({ lastActivityAt: nowMs }).where(eq(opsChatMessages.id, open.id));
  return { kind: "reply", id, cardId: open.id };
}
