// Smooth boards (owner-approved 2026-12-20: "fix clicking around from board to board, the page jumps, you see cards
// loading"). Same approach as Slack, Linear and WhatsApp Web:
//   1. Clicking a board switches the page inside the app instead of reloading the browser page, so everything already
//      loaded (who is signed in, the cards, the sorting, the board chats) stays in memory and shows at once.
//      Cmd/Ctrl/Shift/Alt-click, middle-click and "open in new tab" still work exactly as before.
//   2. Resting the mouse on a board in the sidebar starts loading that board's page and team chat before the click.
//   3. A short cross-fade between boards (skipped when the computer asks for reduced motion, or in browsers without it).
// Display only: nothing here saves anything.
import { flushSync } from "react-dom";
import { preloadableLazy } from "@/lib/preloadableLazy";
import { BB_BOARDS } from "./shellModel";

export const BOARD_PATH_PREFIX = "/admin/boards/";
export const COMMAND_BOARD_PATH = "/admin/boards/mib-command";

/** The two board pages (App.tsx routes use these), loadable ahead of time. */
export const BoardCommandPage = preloadableLazy(() => import("@/pages/BaseboardBoard"));
export const BoardRoomPage = preloadableLazy(() => import("@/pages/BaseboardRoom"));

/** "command" for the MIB Command board, a department board's key, or null when the path is not a board. */
export function boardKeyForPath(pathname: string): string | null {
  if (pathname === COMMAND_BOARD_PATH) return "command";
  if (!pathname.startsWith(BOARD_PATH_PREFIX)) return null;
  const key = pathname.slice(BOARD_PATH_PREFIX.length).replace(/\/$/, "");
  return BB_BOARDS.some((board) => board.key === key && board.key !== "command") ? key : null;
}

export type BoardClick = { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; defaultPrevented: boolean };
export type BoardLink = { href: string; target: string; download: boolean };

/** Where a click on a link should go inside the app, or null to let the browser handle it as before. */
export function inAppBoardPath(click: BoardClick, link: BoardLink, origin: string): string | null {
  if (click.defaultPrevented || click.button !== 0 || click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return null;
  if (link.download || (link.target && link.target !== "_self")) return null;
  let url: URL;
  try { url = new URL(link.href, origin); } catch { return null; }
  if (url.origin !== origin || !boardKeyForPath(url.pathname)) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** Loads the page code a board path needs (instantly done after the first board). */
export function preloadBoardPage(path: string): Promise<unknown> {
  const page = new URL(path, "https://board.invalid").pathname === COMMAND_BOARD_PATH ? BoardCommandPage : BoardRoomPage;
  return page.preload().catch(() => undefined);
}

type ViewTransitionDocument = Document & { startViewTransition?: (update: () => void) => unknown };

/** Shows the other board: with a short cross-fade where the browser has one and motion is welcome, else straight away. */
export function showBoard(to: string, navigate: (to: string) => void) {
  const doc = typeof document === "undefined" ? null : document as ViewTransitionDocument;
  const calm = typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (doc && !calm && typeof doc.startViewTransition === "function") {
    try {
      doc.startViewTransition(() => { flushSync(() => navigate(to)); });
      return;
    } catch {
      // The browser refused the fade: switch without it.
    }
  }
  navigate(to);
}
