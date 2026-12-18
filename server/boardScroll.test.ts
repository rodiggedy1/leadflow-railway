// Owner, 2026-12-18: boards must not open at the top. They open at the "New messages" line, else where you left off on
// that board (this browser tab), else at the newest card; and a thin light scroll bar shows where you are.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BOARD_FIRST_DRAW, UNREAD_LINE_MARGIN_PX, boardDrawStart, boardScrollTopFor, chooseBoardOpenSpot, forgetBoardSpots, isNearBottom, rememberBoardSpot, savedBoardSpot,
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

  it("a thin light scroll bar on the board feed, not hidden and not the black one", () => {
    expect(css).toContain(".bb-root .bb-board.ccc-live.ccc-widget-app .ccc-message-stream { scrollbar-width: thin; scrollbar-color: #d4d4cf transparent; }");
    expect(css).toContain("::-webkit-scrollbar { display: block; width: 6px; background: transparent; }");
    expect(css).not.toContain(".ccc-message-stream { scrollbar-width: none; }");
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
    expect(page).toContain("const routesFresh = !boardKey || routeItemCount === 0 || Boolean(freshRoutes) || routingFailed;");
    expect(page).toContain("if (unreadAnchorSetRef.current || !readPosition || !chatIdentity || feedLoading || !routesFresh) return;");
    expect(page).toContain('feedStreamGate === "waiting" && !(layout === "board" && feedInMemory))');
    expect(page).toContain('const boardDrawFrom = layout !== "board" ? 0 : boardDrawStart({');
    expect(page).toContain("timeline={drawnTimeline}");
    expect(page).toContain('if (layout === "board" && stream.scrollTop < BOARD_DRAW_MORE_AT_PX) showOlderBoardCards();');
  });
});
