/**
 * Command chat lead list: "Lost" button with Undo (owner-approved 2026-12-13).
 *
 *  - markLeadLost makes the same change as the existing leads.markAsLost (stage LOST, AI off, not booked, reason) and
 *    returns what the conversation looked like before, so the card's Undo can put it back exactly.
 *  - undoLeadLost restores those values, only while the conversation is still LOST (if something else changed it since,
 *    nothing is touched).
 *  - Nothing here sends a text, places a call or changes a booking. No new tables or columns.
 */
import { sql } from "drizzle-orm";
import { conversationStages } from "../../drizzle/schema";

interface Executor { execute(query: any): Promise<any> }

const rowsOf = (result: any): any[] =>
  Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : Array.isArray(result?.rows) ? result.rows : [];
const affectedOf = (result: any): number => Number((Array.isArray(result) ? result[0] : result)?.affectedRows ?? 0);

export const LOST_REASONS = ["price", "timing", "no_response", "competitor", "other"] as const;
export type LostReason = typeof LOST_REASONS[number];
export const LOST_REASON_LABEL: Record<LostReason, string> = {
  price: "Price", timing: "Timing", no_response: "No response", competitor: "Went with someone else", other: "Other",
};

/** What the conversation looked like before it was marked lost (used by Undo). */
export interface LostPrevious { stage: string; aiMode: 0 | 1; isBooked: 0 | 1; lostReason: string | null }

const STAGES = new Set<string>(conversationStages as readonly string[]);
const flag = (value: unknown): 0 | 1 => Number(value) === 1 ? 1 : 0;

/** Pure: a previous-state object that is safe to write back (known stage, 0/1 flags, short reason). Null when not. */
export function safePrevious(value: { stage?: unknown; aiMode?: unknown; isBooked?: unknown; lostReason?: unknown } | null | undefined): LostPrevious | null {
  if (!value || typeof value.stage !== "string" || !STAGES.has(value.stage) || value.stage === "LOST") return null;
  const reason = typeof value.lostReason === "string" && value.lostReason.trim() ? value.lostReason.trim().slice(0, 50) : null;
  return { stage: value.stage, aiMode: flag(value.aiMode), isBooked: flag(value.isBooked), lostReason: reason };
}

export async function markLeadLost(db: Executor, input: { sessionId: number; reason: LostReason }): Promise<{ previous: LostPrevious | null; alreadyLost: boolean; leadName: string | null }> {
  const rows = rowsOf(await db.execute(sql`SELECT stage, aiMode, isBooked, lostReason, leadName FROM conversation_sessions WHERE id = ${input.sessionId} LIMIT 1`));
  const row = rows[0];
  if (!row) throw new Error("This lead's conversation was not found.");
  const alreadyLost = row.stage === "LOST";
  await db.execute(sql`UPDATE conversation_sessions SET stage = 'LOST', aiMode = 0, isBooked = 0, lostReason = ${input.reason} WHERE id = ${input.sessionId}`);
  return { previous: alreadyLost ? null : safePrevious(row), alreadyLost, leadName: typeof row.leadName === "string" ? row.leadName : null };
}

export async function undoLeadLost(db: Executor, input: { sessionId: number; previous: LostPrevious }): Promise<{ restored: boolean }> {
  const previous = safePrevious(input.previous);
  if (!previous) throw new Error("There is nothing to undo for this lead.");
  const result = await db.execute(sql`UPDATE conversation_sessions
    SET stage = ${previous.stage}, aiMode = ${previous.aiMode}, isBooked = ${previous.isBooked}, lostReason = ${previous.lostReason}
    WHERE id = ${input.sessionId} AND stage = 'LOST'`);
  return { restored: affectedOf(result) > 0 };
}
