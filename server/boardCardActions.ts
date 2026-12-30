/**
 * Claim and Mark done on Baseboard board cards (owner-approved card redesign, 2026-12-18).
 *
 * Who has a card and who finished it is kept inside that card's own message, under `metadata.boardCard`, the same way the
 * call card keeps "acted on" today (markCallCardActed). No new table, no schema change. It never deletes a message, never
 * changes `cardStatus` (the scheduled jobs' own open/closed flag) and never sends anything to anyone.
 *
 * Customer task cards (email, text, call) keep their own task claim; lead cards keep the lead claim. This is for every
 * other card: payment declined, Launch27 change, lockout, confirmation reply, the AI call card and alerts.
 */
import { sql } from "drizzle-orm";

import { MAX_BOARD_CARD_NOTE, nextBoardCardState, readBoardCardState, type BoardCardAction, type BoardCardResult } from "../shared/boardCardState";

export { MAX_BOARD_CARD_NOTE, nextBoardCardState, readBoardCardState };
export type { BoardCardAction, BoardCardResult };

const rowsOf = (result: any): any[] => (Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : result?.rows ?? []);

/** Cards with their own claim keep it: customer tasks (task claim). Person-written messages are not cards. */
export function isBoardCardMessage(row: { authorRole?: unknown; quickAction?: unknown }): boolean {
  if (row.quickAction === "claude_customer_task") return false;
  return row.authorRole === "system" || (typeof row.quickAction === "string" && row.quickAction.length > 0);
}

/** Empty, a JSON object, or a JSON object string (what every card stores). */
export function metadataIsJsonOrEmpty(metadata: unknown): boolean {
  if (metadata === null || metadata === undefined || metadata === "") return true;
  if (typeof metadata === "object") return !Array.isArray(metadata);
  if (typeof metadata !== "string") return false;
  try { const parsed = JSON.parse(metadata); return Boolean(parsed) && typeof parsed === "object" && !Array.isArray(parsed); } catch { return false; }
}

/**
 * Saves one press. Only `metadata.boardCard` is written (JSON_SET), so whatever else the card keeps in its metadata is left
 * exactly as it is, and the write only lands if nobody changed the card in between (the `v` counter).
 */
export async function applyBoardCardAction(db: any, input: { messageId: number; action: BoardCardAction; actor: string; note?: string | null }, now = Date.now()): Promise<BoardCardResult> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const [row] = rowsOf(await db.execute(sql`SELECT authorRole, quickAction, metadata FROM ops_chat_messages WHERE id = ${input.messageId} LIMIT 1`));
    if (!row) return { ok: false, reason: "not_found", state: null };
    if (!isBoardCardMessage(row)) return { ok: false, reason: "not_a_card", state: null };
    // Details that aren't readable JSON are never overwritten: such a card can't be claimed.
    if (!metadataIsJsonOrEmpty(row.metadata)) return { ok: false, reason: "not_a_card", state: null };
    const current = readBoardCardState(row.metadata);
    const result = nextBoardCardState(current, input.action, input.actor, now, input.note);
    if (!result.ok || result.state.v === current.v) return result;
    const json = JSON.stringify(result.state);
    // Empty metadata starts a fresh object; the card's other fields are never rewritten.
    const updated = await db.execute(sql`UPDATE ops_chat_messages
      SET metadata = JSON_SET(CASE WHEN metadata IS NOT NULL AND JSON_VALID(metadata) THEN metadata ELSE '{}' END, '$.boardCard', CAST(${json} AS JSON))
      WHERE id = ${input.messageId}
        AND COALESCE(CASE WHEN metadata IS NOT NULL AND JSON_VALID(metadata) THEN JSON_EXTRACT(metadata, '$.boardCard.v') END, 0) = ${current.v}`);
    const affected = Number((Array.isArray(updated) ? updated[0] : updated)?.affectedRows ?? (updated as any)?.rowsAffected ?? 0);
    if (affected > 0) return result;
  }
  return { ok: false, reason: "busy", state: null };
}

/** Opens a card again that was marked done at `doneAt` (a message closed it and the customer never answered, ./maya/followThrough
 * reopenUnanswered). Whoever claimed it keeps it. False when it was opened or closed by someone since. */
export async function reopenBoardCard(db: any, messageId: number, doneAt: number): Promise<boolean> {
  const [row] = rowsOf(await db.execute(sql`SELECT authorRole, quickAction, metadata FROM ops_chat_messages WHERE id = ${messageId} LIMIT 1`));
  if (!row || !isBoardCardMessage(row) || !metadataIsJsonOrEmpty(row.metadata)) return false;
  const current = readBoardCardState(row.metadata);
  if (!current.doneBy || current.doneAt !== doneAt) return false;
  const json = JSON.stringify({ ...current, doneBy: null, doneAt: null, note: null, v: current.v + 1 });
  const updated = await db.execute(sql`UPDATE ops_chat_messages SET metadata = JSON_SET(metadata, '$.boardCard', CAST(${json} AS JSON))
    WHERE id = ${messageId} AND JSON_EXTRACT(metadata, '$.boardCard.v') = ${current.v}`);
  return Number((Array.isArray(updated) ? updated[0] : updated)?.affectedRows ?? (updated as any)?.rowsAffected ?? 0) > 0;
}

/**
 * Marks a card done because the records prove it is handled (owner-approved 2026-12-29, ./selfClosing). One write: whoever
 * claimed the card stays on it as claimed, and `closer` is who closed it. A card already done is left as it is, and of two
 * servers checking at the same moment only one wins (the same `v` counter as above). Returns whether THIS call closed it.
 * `onlyIfFreeOr` (an AI teammate closing a card they finished): a card someone else claimed is left with them.
 */
export async function closeBoardCardOnProof(db: any, input: { messageId: number; closer: string; note: string; onlyIfFreeOr?: readonly string[] }, now = Date.now()): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const [row] = rowsOf(await db.execute(sql`SELECT authorRole, quickAction, metadata FROM ops_chat_messages WHERE id = ${input.messageId} LIMIT 1`));
    if (!row || !isBoardCardMessage(row) || !metadataIsJsonOrEmpty(row.metadata)) return false;
    const current = readBoardCardState(row.metadata);
    if (current.doneBy) return false;
    if (input.onlyIfFreeOr && current.claimedBy && !input.onlyIfFreeOr.includes(current.claimedBy)) return false;
    const json = JSON.stringify({ ...current, doneBy: input.closer, doneAt: now, note: input.note.slice(0, MAX_BOARD_CARD_NOTE) || null, v: current.v + 1 });
    const updated = await db.execute(sql`UPDATE ops_chat_messages
      SET metadata = JSON_SET(CASE WHEN metadata IS NOT NULL AND JSON_VALID(metadata) THEN metadata ELSE '{}' END, '$.boardCard', CAST(${json} AS JSON))
      WHERE id = ${input.messageId}
        AND COALESCE(CASE WHEN metadata IS NOT NULL AND JSON_VALID(metadata) THEN JSON_EXTRACT(metadata, '$.boardCard.v') END, 0) = ${current.v}`);
    if (Number((Array.isArray(updated) ? updated[0] : updated)?.affectedRows ?? (updated as any)?.rowsAffected ?? 0) > 0) return true;
  }
  return false;
}
