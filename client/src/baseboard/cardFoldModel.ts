/**
 * Finished cards fold into one green line (owner-approved 2026-12-23 demo).
 *
 * - Only a card that is done (its green "done" receipt: handled, checked or closed) folds. "Needs you", working and
 *   failed cards never fold.
 * - A card that finished before this page was opened shows folded. One that finishes while you're on the page folds once
 *   it has been on your screen for a few seconds.
 * - Clicking the line opens the card again; clicking again folds it. That choice is kept in this browser (localStorage,
 *   per device), so a refresh doesn't undo it. Nothing is saved in the database.
 * Display only: folding hides nothing for good and changes nothing about the card.
 */

export type FoldState = "handled" | "checked" | "closed" | "needs_you" | "you" | "working" | "asked" | "failed" | string;

/** How long a card that finished while you watched stays open on your screen before it folds. */
export const FOLD_AFTER_SEEN_MS = 3_000;
/** A card that finished up to this long after the page opened still counts as "before" (the first load can take a moment). */
export const PAGE_OPEN_GRACE_MS = 5_000;

const DONE_STATES = new Set(["handled", "checked", "closed"]);

export function foldable(state: FoldState | null | undefined): boolean {
  return typeof state === "string" && DONE_STATES.has(state);
}

/** Folded when the board first shows it: done, and finished before this page was opened. */
export function startsFolded(state: FoldState | null | undefined, doneAt: number | null | undefined, pageOpenedAt: number): boolean {
  if (!foldable(state)) return false;
  if (typeof doneAt !== "number" || !Number.isFinite(doneAt)) return true;
  return doneAt <= pageOpenedAt + PAGE_OPEN_GRACE_MS;
}

/** "2 minutes", "under a minute", "1 h 5 min" (blank when the times aren't known). */
export function tookWords(startedAt: number | null | undefined, doneAt: number | null | undefined): string {
  if (typeof startedAt !== "number" || typeof doneAt !== "number" || !Number.isFinite(startedAt) || !Number.isFinite(doneAt) || doneAt < startedAt) return "";
  const minutes = Math.round((doneAt - startedAt) / 60_000);
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return minutes === 1 ? "1 minute" : `${minutes} minutes`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours >= 24) return "over a day";
  return rest ? `${hours} h ${rest} min` : hours === 1 ? "1 hour" : `${hours} hours`;
}

/** The small words after the headline: "3 agents · 2 minutes", or "Felix · under a minute". */
export function foldSmall(team: readonly string[], startedAt: number | null | undefined, doneAt: number | null | undefined): string {
  const names = Array.from(new Set(team.filter(Boolean)));
  const who = names.length > 1 ? `${names.length} agents` : names[0]?.split(/\s+/)[0] ?? "";
  return [who, tookWords(startedAt, doneAt)].filter(Boolean).join(" · ");
}

/** The headline: the agent's own one line of what they did, cut to one line; a plain fallback when there's none. */
export function foldHeadline(summary: string | null | undefined, fallback = "Done"): string {
  const text = (summary ?? "").replace(/^(Handled|Needs a person):\s*/i, "").replace(/\s+/g, " ").trim();
  if (!text) return fallback;
  return text.length > 120 ? `${text.slice(0, 119).trimEnd()}…` : text;
}

// ── This browser's open/fold choices ───────────────────────────────────────────────────────────────────────────────────

const STORE_KEY = "bb-card-fold-v1";
const MAX_KEPT = 300;
type Choices = Record<string, "open" | "folded">;
let memory: Choices | null = null;

function load(): Choices {
  if (memory) return memory;
  memory = {};
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(STORE_KEY) : null;
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === "object") for (const [key, value] of Object.entries(parsed)) if (value === "open" || value === "folded") memory[key] = value;
  } catch { /* no storage: this page only */ }
  return memory;
}

export function foldChoice(key: string): "open" | "folded" | null {
  return load()[key] ?? null;
}

export function saveFoldChoice(key: string, choice: "open" | "folded"): void {
  const choices = load();
  delete choices[key];
  choices[key] = choice;
  const keys = Object.keys(choices);
  for (const old of keys.slice(0, Math.max(0, keys.length - MAX_KEPT))) delete choices[old];
  try { if (typeof localStorage !== "undefined") localStorage.setItem(STORE_KEY, JSON.stringify(choices)); } catch { /* this page only */ }
}

/** For tests: forget this browser's choices. */
export function resetFoldChoices(): void {
  memory = {};
  try { if (typeof localStorage !== "undefined") localStorage.removeItem(STORE_KEY); } catch { /* nothing kept */ }
}
