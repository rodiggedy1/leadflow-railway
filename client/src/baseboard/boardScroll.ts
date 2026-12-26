// Where a board opens (owner, 2026-12-18: "when you click on board, it should not default to the top of the board").
// Same rules as Slack and the other team chats:
//   1. Unread cards → open at the "New messages" line.
//   2. Nothing unread, and you were scrolled up on this board earlier (this browser tab) → back to that spot.
//   3. Otherwise → the newest card at the bottom.
// While cards, lines and photos are still loading, the view is held on that spot until you scroll, click or type.
// After that, if you are at the bottom, it stays at the bottom as late lines and photos come in.
// Display only: nothing is saved to the server; the remembered spot is forgotten when the tab is reloaded.
import { useEffect, useRef, type MutableRefObject, type RefObject } from "react";

export type SavedBoardSpot = { atBottom: boolean; messageId: number | null; offset: number };
export type BoardOpenSpot = "unread" | "saved" | "bottom";

export const NEAR_BOTTOM_PX = 250;
const MESSAGE_ID_PREFIX = "ccc-command-message-";
const UNREAD_LINE_ID = "ccc-live-unread-divider";
/** Space left above the "New messages" line so it is not glued to the top edge. */
export const UNREAD_LINE_MARGIN_PX = 12;
/** Load speed (owner, 2026-12-18): a board first draws only its newest cards, and older ones as you scroll up. */
export const BOARD_FIRST_DRAW = 50;
export const BOARD_DRAW_MORE = 50;
/** Older cards are added when you scroll within this distance of the top. */
export const BOARD_DRAW_MORE_AT_PX = 400;

const savedSpots = new Map<string, SavedBoardSpot>();

export function rememberBoardSpot(boardKey: string, spot: SavedBoardSpot) { savedSpots.set(boardKey, spot); }
export function savedBoardSpot(boardKey: string) { return savedSpots.get(boardKey); }
export function forgetBoardSpots() { savedSpots.clear(); }

export function chooseBoardOpenSpot(input: { hasUnreadLine: boolean; saved: SavedBoardSpot | undefined }): BoardOpenSpot {
  if (input.hasUnreadLine) return "unread";
  if (input.saved && !input.saved.atBottom && input.saved.messageId !== null) return "saved";
  return "bottom";
}

/** The scroll position for a spot. `elementTop` is the element's top inside the scrolled content, or null if it isn't there. */
export function boardScrollTopFor(spot: BoardOpenSpot, geometry: { scrollHeight: number; clientHeight: number; elementTop: number | null; savedOffset: number }) {
  const bottom = Math.max(0, geometry.scrollHeight - geometry.clientHeight);
  if (spot === "bottom" || geometry.elementTop === null) return bottom;
  const top = spot === "unread" ? geometry.elementTop - UNREAD_LINE_MARGIN_PX : geometry.elementTop - geometry.savedOffset;
  return Math.min(bottom, Math.max(0, top));
}

/** Where drawing starts, as an index into the board's items (oldest first).
 *  - First time: the newest `firstDraw` items.
 *  - After that it stays on the same oldest card (`oldestDrawn`), so new cards arriving never remove cards above you.
 *  - It always reaches back far enough for the items that must be on screen (the "New messages" line, the card you left
 *    off at, a message you jump to). */
export function boardDrawStart(input: { keys: readonly string[]; oldestDrawn: string | null; firstDraw: number; mustShow: ReadonlyArray<string | null | undefined> }) {
  const anchored = input.oldestDrawn === null ? -1 : input.keys.indexOf(input.oldestDrawn);
  let start = anchored >= 0 ? anchored : Math.max(0, input.keys.length - input.firstDraw);
  for (const key of input.mustShow) {
    if (!key) continue;
    const index = input.keys.indexOf(key);
    if (index >= 0 && index < start) start = index;
  }
  return start;
}

/** A card you opened or folded yourself changes size on purpose: for a moment the board doesn't pull you to the bottom
 *  (owner, 2026-12-23: "when i open a green bar it makes the page jump"). */
let holdUntil = 0;
export function holdBoardScroll(ms = 800, now = Date.now()) { holdUntil = now + ms; }
export function boardScrollHeld(now = Date.now()) { return now < holdUntil; }

export function isNearBottom(stream: { scrollHeight: number; scrollTop: number; clientHeight: number }) {
  return stream.scrollHeight - stream.scrollTop - stream.clientHeight < NEAR_BOTTOM_PX;
}

/** Scroll pill (owner approved the demo, 2026-12-18): smallest pill height, so it stays easy to grab in a long feed. */
export const SCROLL_PILL_MIN_PX = 36;
/** How long the date bubble stays after the last scroll. */
export const DATE_BUBBLE_HIDE_MS = 900;

/** Where the pill sits on its track: its height and top follow the part of the feed on screen. */
export function scrollPillGeometry(input: { trackHeight: number; clientHeight: number; scrollHeight: number; scrollTop: number }) {
  const { trackHeight, clientHeight, scrollHeight, scrollTop } = input;
  if (scrollHeight <= clientHeight + 1 || trackHeight <= 0) return { visible: false, height: 0, top: 0 };
  const height = Math.min(trackHeight, Math.max(SCROLL_PILL_MIN_PX, trackHeight * (clientHeight / scrollHeight)));
  const maxScroll = scrollHeight - clientHeight;
  const fraction = Math.min(1, Math.max(0, scrollTop / maxScroll));
  return { visible: true, height, top: (trackHeight - height) * fraction };
}

/** Clicking the empty track jumps there; dragging the pill moves the feed by the same share. */
export function scrollTopForTrackPoint(input: { pointY: number; trackHeight: number; clientHeight: number; scrollHeight: number }) {
  const fraction = Math.min(1, Math.max(0, input.pointY / Math.max(1, input.trackHeight)));
  return fraction * Math.max(0, input.scrollHeight - input.clientHeight);
}
export function scrollTopForPillDrag(input: { startScrollTop: number; movedPx: number; trackHeight: number; pillHeight: number; clientHeight: number; scrollHeight: number }) {
  const maxScroll = Math.max(0, input.scrollHeight - input.clientHeight);
  const travel = Math.max(1, input.trackHeight - input.pillHeight);
  return Math.min(maxScroll, Math.max(0, input.startScrollTop + input.movedPx * (maxScroll / travel)));
}

/** The date bubble shows the day of the section at the top of the screen: the last day divider above the top edge, else the first one. */
export function dayAtTop(dividers: ReadonlyArray<{ top: number; label: string }>, topEdge: number): string | null {
  let label: string | null = dividers[0]?.label ?? null;
  for (const divider of dividers) {
    if (divider.top <= topEdge) label = divider.label;
    else break;
  }
  return label;
}

function topInside(stream: HTMLElement, element: HTMLElement) {
  return element.getBoundingClientRect().top - stream.getBoundingClientRect().top + stream.scrollTop;
}

/** The first card at least partly on screen, and how far below the top edge it starts. */
function currentSpot(stream: HTMLElement): SavedBoardSpot {
  const atBottom = isNearBottom(stream);
  const streamTop = stream.getBoundingClientRect().top;
  for (const element of Array.from(stream.querySelectorAll<HTMLElement>(`[id^="${MESSAGE_ID_PREFIX}"]`))) {
    const box = element.getBoundingClientRect();
    if (box.bottom <= streamTop) continue;
    const messageId = Number(element.id.slice(MESSAGE_ID_PREFIX.length));
    return { atBottom, messageId: Number.isFinite(messageId) ? messageId : null, offset: box.top - streamTop };
  }
  return { atBottom, messageId: null, offset: 0 };
}

export function useBoardOpenPosition(options: {
  enabled: boolean;
  boardKey: string | null;
  streamRef: RefObject<HTMLDivElement | null>;
  nearBottomRef: MutableRefObject<boolean>;
  feedReady: boolean;
  unreadAnchorId: number | null;
  onOpened: (spot: BoardOpenSpot) => void;
}) {
  const { enabled, boardKey, streamRef, nearBottomRef, feedReady, unreadAnchorId, onOpened } = options;
  const target = useRef<{ spot: BoardOpenSpot; saved: SavedBoardSpot | undefined } | null>(null);
  const settling = useRef(true);
  const openedRef = useRef(onOpened);
  openedRef.current = onOpened;

  const place = useRef(() => {});
  place.current = () => {
    const stream = streamRef.current;
    const chosen = target.current;
    if (!stream || !chosen) return;
    const element = chosen.spot === "unread" ? document.getElementById(UNREAD_LINE_ID)
      : chosen.spot === "saved" ? document.getElementById(`${MESSAGE_ID_PREFIX}${chosen.saved?.messageId ?? ""}`) : null;
    stream.scrollTop = boardScrollTopFor(chosen.spot, {
      scrollHeight: stream.scrollHeight, clientHeight: stream.clientHeight,
      elementTop: element && stream.contains(element) ? topInside(stream, element) : null,
      savedOffset: chosen.saved?.offset ?? 0,
    });
    nearBottomRef.current = isNearBottom(stream);
  };

  // Choose the spot as soon as the cards are drawn (never waiting on a blank board).
  useEffect(() => {
    if (!enabled || !boardKey || !feedReady) return;
    const hasUnreadLine = unreadAnchorId !== null;
    // Where you stopped reading arrives a moment after the cards: if you haven't touched anything yet, move to the line.
    if (target.current && !(settling.current && hasUnreadLine && target.current.spot !== "unread")) return;
    const saved = savedBoardSpot(boardKey);
    const spot = chooseBoardOpenSpot({ hasUnreadLine, saved });
    target.current = { spot, saved };
    const frame = requestAnimationFrame(() => { place.current(); openedRef.current(spot); });
    return () => cancelAnimationFrame(frame);
  }, [boardKey, enabled, feedReady, unreadAnchorId]);

  // Hold the spot while things load; afterwards keep a bottom-reader at the bottom as late lines and photos arrive.
  useEffect(() => {
    const stream = streamRef.current;
    if (!enabled || !stream || typeof ResizeObserver === "undefined") return;
    const release = () => { settling.current = false; };
    const events = ["pointerdown", "wheel", "touchstart", "keydown"] as const;
    events.forEach((name) => window.addEventListener(name, release, { passive: true, capture: true }));
    const onResize = () => {
      // While a card you clicked opens or folds (or a card that just loaded put itself in view), leave the page where it is
      // and just note whether you're at the bottom now.
      if (boardScrollHeld()) { nearBottomRef.current = isNearBottom(stream); return; }
      if (settling.current && target.current) { place.current(); return; }
      if (nearBottomRef.current) { stream.scrollTop = stream.scrollHeight; }
    };
    const resizes = new ResizeObserver(onResize);
    const watchChildren = () => { resizes.disconnect(); resizes.observe(stream); Array.from(stream.children).forEach((child) => resizes.observe(child)); };
    watchChildren();
    const children = new MutationObserver(watchChildren);
    children.observe(stream, { childList: true });
    return () => {
      events.forEach((name) => window.removeEventListener(name, release, { capture: true }));
      resizes.disconnect();
      children.disconnect();
    };
  }, [enabled, nearBottomRef, streamRef]);

  // Remember where you are on this board, for the next time you open it in this tab.
  useEffect(() => {
    const stream = streamRef.current;
    if (!enabled || !boardKey || !stream) return;
    let timer = 0;
    const save = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { if (target.current) rememberBoardSpot(boardKey, currentSpot(stream)); }, 150);
    };
    stream.addEventListener("scroll", save, { passive: true });
    return () => { window.clearTimeout(timer); stream.removeEventListener("scroll", save); };
  }, [boardKey, enabled, streamRef]);
}
