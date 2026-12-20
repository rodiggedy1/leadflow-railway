// Load speed (owner, 2026-12-18): a board never waits on the sorting answer before drawing.
// It draws straight away with the sorting it last saw for each card, and the fresh answer from the server replaces it
// about a second later (a card that was never sorted before waits for that fresh answer, as it does today).
// Only which board each card is on is kept in this browser: no phone numbers, emails, escalation names or reasons.
import type { FeedRoute, FeedRoutes } from "./boardFeed";

const STORAGE_KEY = "bb-board-routes-v1";
/** How many cards' sorting are kept (newest first). Enough for every board's feed. */
export const REMEMBERED_ROUTES = 1_500;

type Kept = Record<string, { board: string; unsorted: boolean; alsoOn?: string[] }>;
let memory: Kept | null = null;

function load(): Kept {
  if (memory) return memory;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) as unknown : null;
    memory = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Kept : {};
  } catch {
    memory = {};
  }
  return memory;
}

/** Newest cards first: "m:<message id>" and "s:<team session id>" by id. */
function newestFirst(keys: string[]) {
  return keys.sort((a, b) => Number(b.slice(2)) - Number(a.slice(2)) || a.localeCompare(b));
}

export function keepOnlyBoards(refs: Readonly<Record<string, FeedRoute>>, previous: Kept = {}, limit = REMEMBERED_ROUTES): Kept {
  const merged: Kept = { ...previous };
  for (const [key, route] of Object.entries(refs)) {
    if (!route || typeof route.board !== "string") continue;
    merged[key] = { board: route.board, unsorted: Boolean(route.unsorted), ...(route.alsoOn?.length ? { alsoOn: route.alsoOn.filter((board) => typeof board === "string") } : {}) };
  }
  const kept: Kept = {};
  for (const key of newestFirst(Object.keys(merged)).slice(0, limit)) kept[key] = merged[key];
  return kept;
}

export function rememberBoardRoutes(refs: Readonly<Record<string, FeedRoute>>) {
  memory = keepOnlyBoards(refs, load());
  try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(memory)); } catch { /* the board still works without it */ }
}

/** The remembered sorting as the board reads it, or null when nothing is remembered yet. */
export function rememberedBoardRoutes(): FeedRoutes | null {
  const kept = load();
  const keys = Object.keys(kept);
  if (!keys.length) return null;
  const routes: Record<string, FeedRoute> = {};
  for (const key of keys) routes[key] = { board: kept[key].board, key: null, escalation: null, unsorted: kept[key].unsorted, ...(Array.isArray(kept[key].alsoOn) ? { alsoOn: kept[key].alsoOn } : {}) };
  return routes;
}

export function forgetBoardRoutes() {
  memory = null;
  try { window.localStorage.removeItem(STORAGE_KEY); } catch { /* nothing to do */ }
}
