import type { FoldInfo } from "./CardFold";
import type { DoneStep } from "./doneReceiptModel";

/**
 * Cards LeadFlow closed by itself (owner, 2026-12-29: "add the green line to the cards leadflow closes"; server/selfClosing.ts):
 * the same done moment and green line as a card an AI teammate finished, with the reason as the headline ("Team arrived
 * 9:12 AM"). Read from the card's own message. Display only; a card a person closed keeps its usual look.
 */
const LEADFLOW = "LeadFlow", PREFIX = "Closed by LeadFlow: ";
export type LeadFlowClosed = { reason: string; at: number | null; startedAt: number };

const time = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null);

export function leadflowClosed(metadata: string | null | undefined, postedAt: number): LeadFlowClosed | null {
  if (!metadata?.includes(LEADFLOW)) return null;
  try {
    const meta = JSON.parse(metadata) as { boardCard?: { doneBy?: unknown; doneAt?: unknown; note?: unknown } | null; resolution?: { by?: unknown; at?: unknown } | null } | null;
    const board = meta?.boardCard, change = meta?.resolution;
    if (board?.doneBy === LEADFLOW) {
      const note = typeof board.note === "string" ? board.note.trim() : "";
      const reason = (note.startsWith(PREFIX) ? note.slice(PREFIX.length) : note).trim() || "Handled";
      return { reason: reason[0]!.toUpperCase() + reason.slice(1), at: time(board.doneAt), startedAt: postedAt };
    }
    if (change?.by === LEADFLOW) return { reason: "LeadFlow now matches Launch27", at: time(change.at), startedAt: postedAt };
  } catch { /* not a card LeadFlow closed */ }
  return null;
}

/** The green line: "✓ Team arrived 9:12 AM · 40 minutes · closed by LeadFlow". */
export const leadflowFold = (closed: LeadFlowClosed): FoldInfo =>
  ({ state: "closed", summary: closed.reason, team: [], startedAt: closed.startedAt, doneAt: closed.at, closedBy: LEADFLOW });

export const leadflowSteps = (closed: LeadFlowClosed): DoneStep[] =>
  [{ text: "Checked the records", at: null, kind: "done" }, { text: "Closed the card", at: closed.at, kind: "closing" }];
