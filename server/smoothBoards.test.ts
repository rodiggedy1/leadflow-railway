// Smooth boards (owner-approved 2026-12-20): switching boards stays inside the app, board pages and chats load ahead of
// the click, cards never wait for the board chat, and loading shows card outlines instead of a spinner.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { boardKeyForPath, inAppBoardPath, showBoard } from "../client/src/baseboard/boardNav";
import { preloadableLazy } from "../client/src/lib/preloadableLazy";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const ORIGIN = "https://quote.example.com";
const plainClick = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false };
const link = (href: string, extra: Partial<{ target: string; download: boolean }> = {}) => ({ href, target: "", download: false, ...extra });

describe("boardKeyForPath", () => {
  it("knows the Command Chat board and every department board", () => {
    expect(boardKeyForPath("/admin/boards/mib-command")).toBe("command");
    expect(boardKeyForPath("/admin/boards/sales")).toBe("sales");
    expect(boardKeyForPath("/admin/boards/same-day-operations")).toBe("same-day-operations");
    expect(boardKeyForPath("/admin/boards/sales/")).toBe("sales");
  });
  it("is null for anything that is not a board", () => {
    expect(boardKeyForPath("/admin/boards/nope")).toBeNull();
    expect(boardKeyForPath("/admin/boards/command")).toBeNull();
    expect(boardKeyForPath("/admin/command-chat")).toBeNull();
    expect(boardKeyForPath("/admin/inbox")).toBeNull();
    expect(boardKeyForPath("/")).toBeNull();
  });
});

describe("inAppBoardPath: which clicks switch inside the app", () => {
  it("a plain click on a board link stays in the app, keeping ?query and #hash", () => {
    expect(inAppBoardPath(plainClick, link("/admin/boards/sales"), ORIGIN)).toBe("/admin/boards/sales");
    expect(inAppBoardPath(plainClick, link(`${ORIGIN}/admin/boards/payments?x=1#m-5`), ORIGIN)).toBe("/admin/boards/payments?x=1#m-5");
    expect(inAppBoardPath(plainClick, link("/admin/boards/mib-command", { target: "_self" }), ORIGIN)).toBe("/admin/boards/mib-command");
  });
  it("Cmd/Ctrl/Shift/Alt-click and middle-click are left to the browser (new tab, new window, download)", () => {
    for (const key of ["metaKey", "ctrlKey", "shiftKey", "altKey"] as const) {
      expect(inAppBoardPath({ ...plainClick, [key]: true }, link("/admin/boards/sales"), ORIGIN)).toBeNull();
    }
    expect(inAppBoardPath({ ...plainClick, button: 1 }, link("/admin/boards/sales"), ORIGIN)).toBeNull();
    expect(inAppBoardPath({ ...plainClick, defaultPrevented: true }, link("/admin/boards/sales"), ORIGIN)).toBeNull();
  });
  it("new-tab links, downloads, other sites and non-board pages are left alone", () => {
    expect(inAppBoardPath(plainClick, link("/admin/boards/sales", { target: "_blank" }), ORIGIN)).toBeNull();
    expect(inAppBoardPath(plainClick, link("/admin/boards/sales", { download: true }), ORIGIN)).toBeNull();
    expect(inAppBoardPath(plainClick, link("https://other.example.com/admin/boards/sales"), ORIGIN)).toBeNull();
    expect(inAppBoardPath(plainClick, link("/admin/inbox"), ORIGIN)).toBeNull();
    expect(inAppBoardPath(plainClick, link("/admin/boards/nope"), ORIGIN)).toBeNull();
    expect(inAppBoardPath(plainClick, link("http://[bad"), ORIGIN)).toBeNull();
  });
});

describe("showBoard", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it("switches straight away where there is no fade", () => {
    const navigate = vi.fn();
    showBoard("/admin/boards/sales", navigate);
    expect(navigate).toHaveBeenCalledWith("/admin/boards/sales");
  });
  it("uses the browser fade when available, and skips it for reduced motion", () => {
    const startViewTransition = vi.fn((update: () => void) => update());
    vi.stubGlobal("document", { startViewTransition });
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    const navigate = vi.fn();
    showBoard("/admin/boards/sales", navigate);
    expect(startViewTransition).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledTimes(1);

    vi.stubGlobal("window", { matchMedia: () => ({ matches: true }) });
    showBoard("/admin/boards/renewals", navigate);
    expect(startViewTransition).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenLastCalledWith("/admin/boards/renewals");
  });
  it("still switches when the browser refuses the fade", () => {
    vi.stubGlobal("document", { startViewTransition: () => { throw new Error("busy"); } });
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    const navigate = vi.fn();
    showBoard("/admin/boards/sales", navigate);
    expect(navigate).toHaveBeenCalledWith("/admin/boards/sales");
  });
});

describe("preloadableLazy", () => {
  it("loads the page code once, however often it is asked", async () => {
    const Page = () => null;
    const load = vi.fn(async () => ({ default: Page }));
    const Lazy = preloadableLazy(load);
    expect(Lazy.isLoaded()).toBe(false);
    const [first, second] = await Promise.all([Lazy.preload(), Lazy.preload()]);
    expect(first.default).toBe(Page);
    expect(second.default).toBe(Page);
    expect(Lazy.isLoaded()).toBe(true);
    await Lazy.preload();
    expect(load).toHaveBeenCalledTimes(1);
  });
  it("tries again after a failed load (for example a dropped connection)", async () => {
    const Page = () => null;
    const load = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ default: Page });
    const Lazy = preloadableLazy(load);
    await expect(Lazy.preload()).rejects.toThrow("offline");
    expect(Lazy.isLoaded()).toBe(false);
    await expect(Lazy.preload()).resolves.toEqual({ default: Page });
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe("wiring", () => {
  it("App routes use the preloadable board pages; routes unchanged", () => {
    const app = read("client/src/App.tsx");
    // Smooth pages (2026-12-21) added SidebarPages to the same import.
    expect(app).toContain('import { BoardCommandPage, BoardRoomPage } from "./baseboard/boardNav";');
    expect(app).toContain("const BaseboardBoard = BoardCommandPage;");
    expect(app).toContain("const BaseboardRoom = BoardRoomPage;");
    expect(app).toContain('<Route path={"/admin/boards/mib-command"} component={BaseboardBoard} />');
    expect(app).toContain('<Route path={"/admin/boards/:key"} component={BaseboardRoom} />');
  });
  it("the sidebar switches boards in the app, warms a board on hover/focus and keeps its scroll and open list", () => {
    const shell = read("client/src/baseboard/BbShell.tsx");
    // Smooth pages (2026-12-21): the same click handler also switches the sidebar pages (inAppPath covers the boards too).
    expect(shell).toContain('import { inAppPath, preloadAppPage, preloadBoardPage, showBoard } from "./boardNav";');
    expect(shell).toContain("onClick={onShellClick}");
    expect(shell).toContain("onMouseEnter={() => warmBoard(board)} onFocus={() => warmBoard(board)}");
    expect(shell).toContain("utils.opsChat.listChannelMessages.prefetch(");
    expect(shell).toContain("let sidebarScrollTop = 0;");
    expect(shell).toContain("let boardsListOpen = true;");
  });
  it("cards never wait for the board chat; the unread line and read position wait for fresh answers", () => {
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    expect(page).toContain("(Boolean(roomChannel) && roomMessagesQuery.isLoading && !roomIsSavedCopy && !feedInMemory)");
    expect(page).toContain("saveBoardFeed(savedFeedUser, roomChannel,");
    expect(page).toContain("const routesFresh = !feedIsSavedCopy && roomChatFresh && ");
    expect(page).toContain('refetchOnMount: "always"');
    expect(page).toContain("const readPositionFresh = Boolean(roomChannel) || commandReadQuery.isFetchedAfterMount;");
    expect(page).toContain("const boardChatStillComing = Boolean(roomChannel) && roomMessagesQuery.isLoading && !roomIsSavedCopy && commandTimeline.length === 0;");
  });
  it("boards show card outlines while loading; the old Command Chat page keeps its spinner", () => {
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    expect(page).toContain("if (messagesLoading && loadingCards) return <BoardLoadingCards />;");
    expect(page).toContain("loadingCards={Boolean(boardKey)}");
    expect(page).toContain('<span className="sr-only">Loading channel…</span>');
    const css = read("client/src/baseboard/baseboard-board.css");
    expect(css).toContain(".bb-root .bb-board .bb-feedskeleton");
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*bb-skel/);
    expect(css).toContain("aspect-ratio: 4 / 3;");
  });
});
