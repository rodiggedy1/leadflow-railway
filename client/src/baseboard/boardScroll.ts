// Where a board opens (owner, 2026-12-18: "when you click on board, it should not default to the top of the board").
// Same rules as Slack and the other team chats:
//   1. Unread cards → open at the "New messages" line.
//   2. Nothing unread, and you were scrolled up on this board earlier (this browser tab) → back to that spot.
//   3. Otherwise → the newest card at the bottom.
// While cards, lines and photos are still loading, the view is held on that spot until you scroll, click or type.
// After that, if you are at the bottom, it stays at the bottom as late lines and photos come in.
// Display only: nothing is saved to the server; the remembered spot is forgotten when the tab is reloaded.
import { useEffect, useRef, useState, type MutableRefObject, type RefObject } from "react";

export type SavedBoardSpot = { atBottom: boolean; messageId: number | null; offset: number };
export type BoardOpenSpot = "unread" | "saved" | "bottom";

export const NEAR_BOTTOM_PX = 250;
const MESSAGE_ID_PREFIX = "ccc-command-message-";
const UNREAD_LINE_ID = "ccc-live-unread-divider";
/** Space left above the "New messages" line so it is not glued to the top edge. */
export const UNREAD_LINE_MARGIN_PX = 12;
/** If the board's read position never arrives, open at the bottom after this long (it still moves to the line if it comes). */
const READ_POSITION_WAIT_MS = 2_000;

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

export function isNearBottom(stream: { scrollHeight: number; scrollTop: number; clientHeight: number }) {
  return stream.scrollHeight - stream.scrollTop - stream.clientHeight < NEAR_BOTTOM_PX;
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
  unreadDecided: boolean;
  unreadAnchorId: number | null;
  onOpened: (spot: BoardOpenSpot) => void;
}) {
  const { enabled, boardKey, streamRef, nearBottomRef, feedReady, unreadDecided, unreadAnchorId, onOpened } = options;
  const target = useRef<{ spot: BoardOpenSpot; saved: SavedBoardSpot | undefined } | null>(null);
  const settling = useRef(true);
  const openedRef = useRef(onOpened);
  openedRef.current = onOpened;
  const [waitedForReadPosition, setWaitedForReadPosition] = useState(false);
  const waiting = enabled && feedReady && !unreadDecided && !waitedForReadPosition;
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setTimeout(() => setWaitedForReadPosition(true), READ_POSITION_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [waiting]);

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

  // Choose the spot once the cards are in and we know where you stopped reading (or stopped waiting for it).
  useEffect(() => {
    if (!enabled || !boardKey || !feedReady) return;
    if (!unreadDecided && !waitedForReadPosition) return;
    const hasUnreadLine = unreadAnchorId !== null;
    // Placed at the bottom while waiting, and the line turns up before you touched anything: move to the line.
    if (target.current && !(settling.current && hasUnreadLine && target.current.spot !== "unread")) return;
    const saved = savedBoardSpot(boardKey);
    const spot = chooseBoardOpenSpot({ hasUnreadLine, saved });
    target.current = { spot, saved };
    const frame = requestAnimationFrame(() => { place.current(); openedRef.current(spot); });
    return () => cancelAnimationFrame(frame);
  }, [boardKey, enabled, feedReady, unreadAnchorId, unreadDecided, waitedForReadPosition]);

  // Hold the spot while things load; afterwards keep a bottom-reader at the bottom as late lines and photos arrive.
  useEffect(() => {
    const stream = streamRef.current;
    if (!enabled || !stream || typeof ResizeObserver === "undefined") return;
    const release = () => { settling.current = false; };
    const events = ["pointerdown", "wheel", "touchstart", "keydown"] as const;
    events.forEach((name) => window.addEventListener(name, release, { passive: true, capture: true }));
    const onResize = () => {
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
