// Owner, 2026-12-18: boards must not open at the top. They open at the "New messages" line, else where you left off on
// that board (this browser tab), else at the newest card; and a thin light scroll bar shows where you are.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  UNREAD_LINE_MARGIN_PX, boardScrollTopFor, chooseBoardOpenSpot, forgetBoardSpots, isNearBottom, rememberBoardSpot, savedBoardSpot,
} from "../client/src/baseboard/boardScroll";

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
    expect(page).toContain("setUnreadDecided(true);");
  });

  it("a thin light scroll bar on the board feed, not hidden and not the black one", () => {
    expect(css).toContain(".bb-root .bb-board.ccc-live.ccc-widget-app .ccc-message-stream { scrollbar-width: thin; scrollbar-color: #d4d4cf transparent; }");
    expect(css).toContain("::-webkit-scrollbar { display: block; width: 6px; background: transparent; }");
    expect(css).not.toContain(".ccc-message-stream { scrollbar-width: none; }");
  });
});
