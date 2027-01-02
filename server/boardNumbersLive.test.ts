// Board numbers update right away (owner-approved 2026-12-21). Offline: no database, no network.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  BOARD_NUMBERS_REFRESH_MS, createThrottledRefresh, shownBoardNumber, signalChangesBoardNumbers,
} from "../client/src/baseboard/boardNumbersRefresh";

function fakeTimers() {
  let now = 0;
  let next = 1;
  const waiting = new Map<number, { at: number; run: () => void }>();
  return {
    now: () => now,
    setTimeout: (run: () => void, ms: number) => { const id = next++; waiting.set(id, { at: now + ms, run }); return id; },
    clearTimeout: (id: unknown) => { waiting.delete(id as number); },
    advance(ms: number) {
      now += ms;
      for (const [id, timer] of [...waiting]) if (timer.at <= now) { waiting.delete(id); timer.run(); }
    },
    waitingCount: () => waiting.size,
  };
}

describe("live refresh of the board numbers", () => {
  it("refreshes at once on the first signal", () => {
    const timers = fakeTimers();
    const refresh = vi.fn();
    createThrottledRefresh(refresh, BOARD_NUMBERS_REFRESH_MS, timers).request();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("refreshes at most once every 3 seconds during a burst, and never drops the last signal", () => {
    const timers = fakeTimers();
    const refresh = vi.fn();
    const throttled = createThrottledRefresh(refresh, 3_000, timers);
    throttled.request();
    for (let i = 0; i < 20; i++) { timers.advance(100); throttled.request(); }
    expect(refresh).toHaveBeenCalledTimes(1);
    timers.advance(1_000);
    expect(refresh).toHaveBeenCalledTimes(2);
    timers.advance(10_000);
    expect(refresh).toHaveBeenCalledTimes(2);
    throttled.request();
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it("drops a waiting refresh when the sidebar goes away", () => {
    const timers = fakeTimers();
    const refresh = vi.fn();
    const throttled = createThrottledRefresh(refresh, 3_000, timers);
    throttled.request();
    throttled.request();
    throttled.cancel();
    timers.advance(5_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(timers.waitingCount()).toBe(0);
  });

  it("board messages and cards refresh the numbers; private messages and thread replies do not", () => {
    expect(signalChangesBoardNumbers("sales")).toBe(true);
    expect(signalChangesBoardNumbers("command")).toBe(true);
    expect(signalChangesBoardNumbers(undefined)).toBe(true);
    expect(signalChangesBoardNumbers("dm")).toBe(false);
    expect(signalChangesBoardNumbers("sales", 123)).toBe(false);
  });

  it("the board you are on shows no number; the others keep theirs", () => {
    const counts = { sales: 1, same_day: 2, command: 4 };
    expect(shownBoardNumber("sales", "sales", counts)).toBeUndefined();
    expect(shownBoardNumber("same_day", "sales", counts)).toBe(2);
    expect(shownBoardNumber("command", undefined, counts)).toBe(4);
  });
});

describe("sidebar wiring", () => {
  const shell = readFileSync("client/src/baseboard/BbShell.tsx", "utf8");
  it("keeps the 30-second check and refreshes when you come back to the tab", () => {
    expect(shell).toContain("trpc.opsChat.boardUnreadCounts.useQuery(undefined, { ...BACKGROUND, staleTime: 20_000, refetchInterval: 30_000, refetchOnWindowFocus: true });");
  });
  it("listens for the live signal (and catches up after a reconnect), only when signed in", () => {
    const stream = shell.slice(shell.indexOf("useOpsStream({"), shell.indexOf('label: "BoardNumbers", catchUp: liveBoard });'));
    expect(stream).toContain("if (signalChangesBoardNumbers(channel, threadParentId)) refreshBoardNumbers.current?.request();");
    expect(stream).toContain("onConnected: ({ caughtUp }) => { if (!caughtUp) refreshBoardNumbers.current?.request(); },");
    expect(stream).toContain("{ enabled: signedIn,");
    expect(shell).toContain("useEffect(() => () => refreshBoardNumbers.current?.cancel(), []);");
  });
  it("clears a board's number the moment you click it (not when opening it in a new tab)", () => {
    expect(shell).toContain("utils.opsChat.boardUnreadCounts.setData(undefined, (counts) => counts ? { ...(counts as Record<string, number>), [boardKey]: 0 } : counts);");
    expect(shell).toContain("onClick={(event) => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey) clearBoardNumber(board.key); }}");
    expect(shell).toContain("const unread = badge(shownBoardNumber(board.key, activeBoard, unreadByBoard));");
  });
});

describe("seen rules on the board", () => {
  const page = readFileSync("client/src/pages/CommandChatExactLive.tsx", "utf8");
  const seen = page.slice(page.indexOf("const markCommandReadIfSeen = useCallback("), page.indexOf("}, [chatIdentity, latestRootId, layout, markBoardReadAsync"));
  it("Command Chat's sidebar number refreshes as soon as it is saved as seen (like the other boards)", () => {
    expect(page).toContain("const markCommandRead = trpc.opsChat.markCommandRead.useMutation({ onSuccess: () => { void utils.opsChat.boardUnreadCounts.invalidate(); } });");
    expect(page).toContain("const markBoardRead = trpc.opsChat.markBoardRead.useMutation({ onSuccess: () => { void utils.opsChat.boardUnreadCounts.invalidate(); } });");
  });
  it("opening a board counts as seen once, only after its New messages line is fixed, only on the new boards", () => {
    expect(seen).toContain('const openingBoard = layout === "board" && !openedSeenRef.current && unreadAnchorSetRef.current;');
    expect(seen.indexOf("openingBoard")).toBeGreaterThan(seen.indexOf('if (document.visibilityState !== "visible" || !document.hasFocus()) return;'));
  });
  it("after that, new messages count as seen only while scrolled to the newest one", () => {
    expect(seen).toContain("if (!centerFeedNearBottomRef.current && !openingBoard) return;");
  });
  it("a failed save lets the board try again", () => {
    expect(seen).toContain("void saved.catch(() => { markedCommandReadRef.current = 0; if (openingBoard) openedSeenRef.current = false; });");
  });
});
