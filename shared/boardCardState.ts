/**
 * Claim / Take over / Mark done on Baseboard board cards (owner-approved card redesign, 2026-12-18): the rules, shared by
 * the server (which saves them in the card's own message, metadata.boardCard) and the board (which shows them).
 */
export type BoardCardState = {
  claimedBy: string | null; claimedAt: number | null;
  doneBy: string | null; doneAt: number | null; note: string | null;
  /** Counts every change, so two people pressing at once can't both win. */
  v: number;
};
export type BoardCardAction = "claim" | "take_over" | "done";
export type BoardCardResult =
  | { ok: true; state: BoardCardState }
  | { ok: false; reason: "claimed_by_someone_else" | "already_done" | "not_found" | "not_a_card" | "busy"; state: BoardCardState | null };

export const MAX_BOARD_CARD_NOTE = 500;
const EMPTY: BoardCardState = { claimedBy: null, claimedAt: null, doneBy: null, doneAt: null, note: null, v: 0 };
const text = (value: unknown, max: number) => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null);
const time = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null);

/** The card's saved state, read leniently (anything odd counts as "nobody has it"). */
export function readBoardCardState(metadata: unknown): BoardCardState {
  let meta: unknown = metadata;
  if (typeof meta === "string") { try { meta = JSON.parse(meta); } catch { return { ...EMPTY }; } }
  const raw = meta && typeof meta === "object" ? (meta as Record<string, unknown>).boardCard : null;
  if (!raw || typeof raw !== "object") return { ...EMPTY };
  const value = raw as Record<string, unknown>;
  return {
    claimedBy: text(value.claimedBy, 128), claimedAt: time(value.claimedAt),
    doneBy: text(value.doneBy, 128), doneAt: time(value.doneAt), note: text(value.note, MAX_BOARD_CARD_NOTE),
    v: typeof value.v === "number" && Number.isInteger(value.v) && value.v >= 0 ? value.v : 0,
  };
}

/**
 * What a press does, without touching the database. The first person to claim wins; "Take over" is the explicit way to
 * take it from someone (as on task cards). Mark done works for whoever has it, or for anyone while nobody has it (they
 * claim and finish in one go); a card someone else has must be taken over first. A finished card stays finished.
 */
export function nextBoardCardState(current: BoardCardState, action: BoardCardAction, actor: string, now: number, note?: string | null): BoardCardResult {
  const who = actor.trim().slice(0, 128);
  if (current.doneBy) return { ok: false, reason: "already_done", state: current };
  if (action === "claim") {
    if (current.claimedBy && current.claimedBy !== who) return { ok: false, reason: "claimed_by_someone_else", state: current };
    if (current.claimedBy === who) return { ok: true, state: current };
    return { ok: true, state: { ...current, claimedBy: who, claimedAt: now, v: current.v + 1 } };
  }
  if (action === "take_over") {
    if (current.claimedBy === who) return { ok: true, state: current };
    return { ok: true, state: { ...current, claimedBy: who, claimedAt: now, v: current.v + 1 } };
  }
  if (current.claimedBy && current.claimedBy !== who) return { ok: false, reason: "claimed_by_someone_else", state: current };
  return { ok: true, state: { ...current, claimedBy: who, claimedAt: current.claimedAt ?? now, doneBy: who, doneAt: now,
    note: text(note, MAX_BOARD_CARD_NOTE), v: current.v + 1 } };
}

