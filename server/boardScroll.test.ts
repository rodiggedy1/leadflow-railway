// Owner, 2026-12-18: boards must not open at the top. They open at the "New messages" line, else where you left off on
// that board (this browser tab), else at the newest card; and a slim scroll pill plus a date bubble show where you are.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BOARD_FIRST_DRAW, SCROLL_PILL_MIN_PX, UNREAD_LINE_MARGIN_PX, boardDrawStart, dayAtTop, scrollPillGeometry, scrollTopForPillDrag, scrollTopForTrackPoint, boardScrollTopFor, chooseBoardOpenSpot, forgetBoardSpots, isNearBottom, rememberBoardSpot, savedBoardSpot,
} from "../client/src/baseboard/boardScroll";
import { REMEMBERED_ROUTES, forgetBoardRoutes, keepOnlyBoards, rememberBoardRoutes, rememberedBoardRoutes } from "../client/src/baseboard/boardRouteMemory";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");

describe("where a board opens", () => {
  it("unread cards win: open at the New messages line", () => {
    expect(chooseBoardOpenSpot({ hasUnreadLine: true, saved: { atBottom: false, messageId: 12, offset: 40 } })).toBe("unread");
    expect(chooseBoardOpenSpot({ hasUnreadLine: true, saved: undefined })).toBe("unread");
  });

  it("nothing unread and you were scrolled up earlier: back to that spot", () => {
    expect(chooseBoardOpenSpot({ hasUnreadLine: false, saved: { atBottom: false, messageId: 12, offset: 40 } })).toBe("saved");
  });

  it("otherwise the newest card at the bottom (never the top)", () => {
    expect(chooseBoardOpenSpot({ hasUnreadLine: false, saved: undefined })).toBe("bottom");
    expect(chooseBoardOpenSpot({ hasUnreadLine: false, saved: { atBottom: true, messageId: 12, offset: 40 } })).toBe("bottom");
    expect(chooseBoardOpenSpot({ hasUnreadLine: false, saved: { atBottom: false, messageId: null, offset: 0 } })).toBe("bottom");
  });

  it("works out the scroll position for each spot, inside the feed", () => {
    const feed = { scrollHeight: 5_000, clientHeight: 800, savedOffset: 40 };
    expect(boardScrollTopFor("bottom", { ...feed, elementTop: 1_000 })).toBe(4_200);
    expect(boardScrollTopFor("unread", { ...feed, elementTop: 1_000 })).toBe(1_000 - UNREAD_LINE_MARGIN_PX);
    expect(boardScrollTopFor("saved", { ...feed, elementTop: 1_000 })).toBe(960);
    // The card is gone (or the line isn't drawn): the bottom, not the top.
    expect(boardScrollTopFor("unread", { ...feed, elementTop: null })).toBe(4_200);
    expect(boardScrollTopFor("saved", { ...feed, elementTop: null })).toBe(4_200);
    // Never past the ends.
    expect(boardScrollTopFor("unread", { ...feed, elementTop: 4_900 })).toBe(4_200);
    expect(boardScrollTopFor("saved", { ...feed, elementTop: 10 })).toBe(0);
    expect(boardScrollTopFor("bottom", { scrollHeight: 300, clientHeight: 800, savedOffset: 0, elementTop: null })).toBe(0);
  });

  it("remembers a spot per board until the tab is reloaded", () => {
    forgetBoardSpots();
    rememberBoardSpot("sales", { atBottom: false, messageId: 7, offset: 20 });
    expect(savedBoardSpot("sales")).toEqual({ atBottom: false, messageId: 7, offset: 20 });
    expect(savedBoardSpot("ops")).toBeUndefined();
    forgetBoardSpots();
    expect(savedBoardSpot("sales")).toBeUndefined();
  });

  it("near the bottom means within 250px, the same as the rest of the page", () => {
    expect(isNearBottom({ scrollHeight: 2_000, scrollTop: 1_000, clientHeight: 800 })).toBe(true);
    expect(isNearBottom({ scrollHeight: 2_000, scrollTop: 900, clientHeight: 800 })).toBe(false);
  });
});

describe("wiring", () => {
  const page = read("client/src/pages/CommandChatExactLive.tsx");
  const css = read("client/src/baseboard/baseboard-board.css");

  it("boards use the opening rules; the old Command Chat page keeps its own first scroll", () => {
    expect(page).toContain("useBoardOpenPosition({");
    expect(page).toContain('enabled: layout === "board"');
    expect(page).toContain('(layout !== "board" && !centerFeedInitialScrollDone.current)');
    expect(page).toContain("feedReady: !feedLoading, unreadAnchorId,");
  });

  it("boards hide the browser scroll bar and draw the slim pill instead; the old page keeps its own bar", () => {
    expect(css).toContain(".bb-root .bb-board.ccc-live.ccc-widget-app .ccc-message-stream { scrollbar-width: none; }");
    expect(css).toContain(".bb-root .bb-board.ccc-live.ccc-widget-app .ccc-message-stream::-webkit-scrollbar { display: none; }");
    // Owner could not see the 4px pill at 22%: it is 6px at 40% at rest, darker while scrolling or hovered.
    expect(css).toContain(".bb-root .bb-scroll-pill { position: absolute; top: 0; right: 4px; width: 6px; border-radius: 999px; background: #242522; opacity: 0.4;");
    expect(css).toContain(".bb-root .bb-scroll-pill-root.is-scrolling .bb-scroll-pill { opacity: 0.6; }");
    expect(css).toContain(".bb-root .bb-scroll-track:hover .bb-scroll-pill, .bb-root .bb-scroll-pill.is-dragging { right: 3px; width: 9px; opacity: 0.7; }");
    expect(css).toContain(".bb-root .bb-scroll-pill-root.is-scrolling .bb-scroll-day { opacity: 1;");
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
    expect(css).not.toContain("scrollbar-color: #d4d4cf");
    expect(page).toContain('{layout === "board" && <BoardScrollPill streamRef={messageStreamRef} />}');
    const oldCss = read("client/src/pages/command-chat-exact-live.css");
    expect(oldCss).not.toContain("bb-scroll-pill");
  });

  it("right edge has room: icon bar 32px, feed 44px (pill lane, Seen by and New messages sit inside)", () => {
    // Bottom room for the typing bubble (owner-approved 2026-12-20) so it never covers the last message.
    expect(css).toContain("overflow-y: auto; gap: 18px; padding: 16px 44px 46px 30px; background: transparent; }");
    const shellCss = read("client/src/baseboard/baseboard.css");
    expect(shellCss).toContain("justify-content: flex-end; gap: 6px; padding: 0 32px 0 20px;");
  });
});

describe("scroll pill and date bubble", () => {
  it("pill size follows how much of the feed is on screen, never smaller than 36px", () => {
    expect(scrollPillGeometry({ trackHeight: 500, clientHeight: 500, scrollHeight: 1000, scrollTop: 0 })).toEqual({ visible: true, height: 250, top: 0 });
    expect(scrollPillGeometry({ trackHeight: 500, clientHeight: 500, scrollHeight: 1000, scrollTop: 500 })).toEqual({ visible: true, height: 250, top: 250 });
    expect(scrollPillGeometry({ trackHeight: 500, clientHeight: 500, scrollHeight: 100_000, scrollTop: 0 }).height).toBe(SCROLL_PILL_MIN_PX);
  });

  it("no pill when everything fits on screen", () => {
    expect(scrollPillGeometry({ trackHeight: 500, clientHeight: 500, scrollHeight: 500, scrollTop: 0 }).visible).toBe(false);
  });

  it("clicking the track jumps to that share of the feed; dragging moves the feed by the same share", () => {
    expect(scrollTopForTrackPoint({ pointY: 250, trackHeight: 500, clientHeight: 500, scrollHeight: 1500 })).toBe(500);
    expect(scrollTopForTrackPoint({ pointY: 900, trackHeight: 500, clientHeight: 500, scrollHeight: 1500 })).toBe(1000);
    expect(scrollTopForPillDrag({ startScrollTop: 0, movedPx: 125, trackHeight: 500, pillHeight: 250, clientHeight: 500, scrollHeight: 1000 })).toBe(250);
    expect(scrollTopForPillDrag({ startScrollTop: 0, movedPx: -50, trackHeight: 500, pillHeight: 250, clientHeight: 500, scrollHeight: 1000 })).toBe(0);
  });

  it("date bubble shows the day of the section at the top of the screen", () => {
    const dividers = [{ top: -900, label: "Mon, Dec 14" }, { top: -20, label: "Yesterday" }, { top: 300, label: "Today" }];
    expect(dayAtTop(dividers, 8)).toBe("Yesterday");
    expect(dayAtTop([{ top: 40, label: "Today" }], 8)).toBe("Today");
    expect(dayAtTop([], 8)).toBeNull();
  });
});

describe("load speed: newest cards first", () => {
  const keys = Array.from({ length: 200 }, (_, index) => `m${index + 1}`);

  it("first draws only the newest 50", () => {
    expect(BOARD_FIRST_DRAW).toBe(50);
    expect(boardDrawStart({ keys, oldestDrawn: null, firstDraw: 50, mustShow: [] })).toBe(150);
    expect(boardDrawStart({ keys: keys.slice(0, 20), oldestDrawn: null, firstDraw: 50, mustShow: [] })).toBe(0);
  });

  it("reaches back for the New messages line and the card you left off at", () => {
    expect(boardDrawStart({ keys, oldestDrawn: null, firstDraw: 50, mustShow: ["m40", null, undefined] })).toBe(39);
    expect(boardDrawStart({ keys, oldestDrawn: null, firstDraw: 50, mustShow: ["m190"] })).toBe(150);
    expect(boardDrawStart({ keys, oldestDrawn: null, firstDraw: 50, mustShow: ["not-loaded"] })).toBe(150);
  });

  it("stays on the same oldest card as new cards arrive, so nothing is pulled off the top", () => {
    const more = [...keys, "m201", "m202", "m203"];
    expect(boardDrawStart({ keys: more, oldestDrawn: "m151", firstDraw: 50, mustShow: [] })).toBe(150);
    // That card dropped out of the loaded feed: back to the newest 50.
    expect(boardDrawStart({ keys: more, oldestDrawn: "gone", firstDraw: 50, mustShow: [] })).toBe(153);
  });
});

describe("load speed: remembered sorting", () => {
  const route = (board: string) => ({ board, key: "+15550001111", escalation: { by: "Invented Person", reason: "Invented reason", atMs: 1 }, unsorted: false });

  it("keeps only which board each card is on: no phone, email, names or reasons", () => {
    const kept = keepOnlyBoards({ "m:5": route("sales"), "s:9": route("schedule") });
    expect(kept).toEqual({ "m:5": { board: "sales", unsorted: false }, "s:9": { board: "schedule", unsorted: false } });
    expect(JSON.stringify(kept)).not.toContain("5550001111");
    expect(JSON.stringify(kept)).not.toContain("Invented");
  });

  it("the newest answer wins and only the newest cards are kept", () => {
    const merged = keepOnlyBoards({ "m:5": route("payments") }, { "m:5": { board: "sales", unsorted: false }, "m:1": { board: "office", unsorted: true } }, 1);
    expect(merged).toEqual({ "m:5": { board: "payments", unsorted: false } });
    expect(REMEMBERED_ROUTES).toBe(1_500);
  });

  it("gives the board the remembered sorting, without the private parts, until the fresh answer arrives", () => {
    forgetBoardRoutes();
    expect(rememberedBoardRoutes()).toBeNull();
    rememberBoardRoutes({ "m:7": route("sales") });
    expect(rememberedBoardRoutes()).toEqual({ "m:7": { board: "sales", key: null, escalation: null, unsorted: false } });
    forgetBoardRoutes();
  });

  it("is wired into the boards only; the old Command Chat page is unchanged", () => {
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    expect(page).toContain("const feedRoutes = boardKey ? freshRoutes ?? rememberedRoutes : null;");
    expect(page).toContain("const routesFresh = !feedIsSavedCopy && roomChatFresh && (!boardKey || routeItemCount === 0 || Boolean(freshRoutes) || routingFailed);");
    expect(page).toContain("if (unreadAnchorSetRef.current || !readPosition || !readPositionFresh || !chatIdentity || feedLoading || !routesFresh) return;");
    expect(page).toContain('feedStreamGate === "waiting" && !(layout === "board" && feedInMemory))');
    expect(page).toContain('const boardDrawFrom = layout !== "board" ? 0 : boardDrawStart({');
    expect(page).toContain("timeline={drawnTimeline}");
    expect(page).toContain('if (layout === "board" && stream.scrollTop < BOARD_DRAW_MORE_AT_PX) showOlderBoardCards();');
  });
});
