/**
 * Finished cards fold into one green line (owner-approved 2026-12-23 demo).
 *
 * - Only a card that is done (its green "done" receipt: handled, checked or closed) folds. "Needs you", working and
 *   failed cards never fold.
 * - Every finished card stays open until you scroll to it, whenever it finished (owner, 2026-12-29: "all cards stay open
 *   until you scroll past it"). Its done moment plays, then it folds. Folded once, it stays the green line.
 * - A card that is on your screen without you scrolling (the board just opened, or it finished while you watched) stays
 *   open until you scroll past it.
 * - Clicking the line opens the card again; clicking again folds it. That choice is kept in this browser (localStorage,
 *   per device), so a refresh doesn't undo it. Nothing is saved in the database.
 * Display only: folding hides nothing for good and changes nothing about the card.
 */

export type FoldState = "handled" | "checked" | "closed" | "needs_you" | "you" | "working" | "asked" | "failed" | string;

/** How long a finished card you scrolled to stays open on your screen before it folds. */
export const FOLD_AFTER_SEEN_MS = 3_000;
/** A scroll counts as still going this long after its last movement (a trackpad or phone glides on after your finger lifts). */
export const SCROLL_GLIDE_MS = 250;

const DONE_STATES = new Set(["handled", "checked", "closed"]);

export function foldable(state: FoldState | null | undefined): boolean {
  return typeof state === "string" && DONE_STATES.has(state);
}

/** What an open finished card does when it comes on or goes off the screen: "fold-soon" (you scrolled to it: play, then
 *  fold), "fold-now" (you scrolled past it), or "stay" (it moved without you scrolling, or you haven't seen it yet). */
export function foldStep(input: { onScreen: boolean; offScreen: boolean; seen: boolean; scrolling: boolean }): "fold-soon" | "fold-now" | "stay" {
  if (!input.scrolling) return "stay";
  if (input.onScreen) return "fold-soon";
  return input.offScreen && input.seen ? "fold-now" : "stay";
}

/** Whether you are scrolling right now. `person`: your own wheel, finger, key or scroll-pill drag; the browser's own scroll
 *  events only keep a scroll going, so the board moving by itself never counts. */
let lastScrollAt = Number.NEGATIVE_INFINITY;
export function noteScroll(person: boolean, now = Date.now()): void {
  if (person || now - lastScrollAt < SCROLL_GLIDE_MS) lastScrollAt = now;
}
export function isScrolling(now = Date.now()): boolean { return now - lastScrollAt < SCROLL_GLIDE_MS; }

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
const MAX_KEPT = 3_000;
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
