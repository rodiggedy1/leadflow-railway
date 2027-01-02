// Speed stage 2 (owner-approved 2027-01-02, "Build upgraded stage 2"): numbered live signals with catch-up, changes-only board
// feeds, instant card clicks with rollback, no whole-board redraw, fewer full checks, and the
// "Live board updates" switch (off = exactly as before). Invented data only.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { applyFeedChanges, FEED_VERSIONS_KEPT, type FeedChanges } from "../shared/boardFeedChanges";
import { feedChangesSince, forgetFeedVersionsForTests } from "./boardFeedVersions";
import { broadcastOpsUpdate, OPS_EVENTS_KEPT, opsEventsSince, opsStreamPosition, registerOpsClient } from "./sseBroadcast";
import { liveBoardUpdatesOn, readLiveBoardUpdates } from "./liveBoardUpdates";
import { nextBoardCardState, readBoardCardState } from "../shared/boardCardState";
import { refreshChannelFeed } from "../client/src/lib/liveBoardUpdates";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
type Row = { id: number; body: string };
const row = (id: number, body = `Invented note ${id} about Casey Lark's cleaning`): Row => ({ id, body });

describe("changes-only board feed: applying an answer", () => {
  const base = applyFeedChanges<Row>(null, { version: "v1", full: true, rows: [row(1), row(2), row(3)] })!;

  it("a whole-feed answer becomes the board's copy", () => {
    expect(base.rows.map((r) => r.id)).toEqual([1, 2, 3]);
    expect(base.base.version).toBe("v1");
  });

  it("only changed messages are new objects; unchanged ones stay the very same (no redraw)", () => {
    const changed = row(2, "Invented note 2, edited by Nora Fictional");
    const result = applyFeedChanges(base.base, { version: "v2", full: false, since: "v1", order: [1, 2, 3, 4], changed: [changed, row(4)] })!;
    expect(result.rows.map((r) => r.body)).toEqual([row(1).body, changed.body, row(3).body, row(4).body]);
    expect(result.rows[0]).toBe(base.rows[0]);
    expect(result.rows[2]).toBe(base.rows[2]);
    expect(result.base.version).toBe("v2");
  });

  it("removed messages drop out and the new order is kept", () => {
    const result = applyFeedChanges(base.base, { version: "v3", full: false, since: "v1", order: [3, 1], changed: [] })!;
    expect(result.rows.map((r) => r.id)).toEqual([3, 1]);
  });

  it("an answer for another version, or one that needs a message the board doesn't have, is refused (whole feed instead)", () => {
    expect(applyFeedChanges(base.base, { version: "v9", full: false, since: "v8", order: [1], changed: [] })).toBeNull();
    expect(applyFeedChanges(base.base, { version: "v9", full: false, since: "v1", order: [1, 77], changed: [] })).toBeNull();
    expect(applyFeedChanges(null, { version: "v9", full: false, since: "v1", order: [1], changed: [] })).toBeNull();
  });
});

describe("changes-only board feed: the server's versions (memory only)", () => {
  it("first ask gets the whole feed; the same copy again gets nothing new", () => {
    forgetFeedVersionsForTests();
    const rows = [row(1), row(2)];
    const first = feedChangesSince("command", rows, null);
    expect(first.full).toBe(true);
    const again = feedChangesSince("command", rows, first.version);
    expect(again).toEqual({ version: first.version, full: false, since: first.version, order: [1, 2], changed: [] });
  });

  it("a rebuilt feed with the same messages keeps its version name", () => {
    forgetFeedVersionsForTests();
    const first = feedChangesSince("command", [row(1), row(2)], null);
    const rebuilt = feedChangesSince("command", [row(1), row(2)], first.version);
    expect(rebuilt.version).toBe(first.version);
    expect(rebuilt.full).toBe(false);
  });

  it("only new and changed messages are sent, with the full order", () => {
    forgetFeedVersionsForTests();
    const first = feedChangesSince("command", [row(1), row(2), row(3)], null);
    const next = feedChangesSince("command", [row(1), row(3, "Invented note 3, claimed by Jo Park"), row(4)], first.version) as Extract<FeedChanges<Row>, { full: false }>;
    expect(next.full).toBe(false);
    expect(next.order).toEqual([1, 3, 4]);
    expect(next.changed.map((r) => r.id)).toEqual([3, 4]);
    // The board's copy after applying it equals the server's feed exactly.
    const board = applyFeedChanges<Row>(null, first as FeedChanges<Row>)!;
    expect(applyFeedChanges(board.base, next)!.rows).toEqual([row(1), row(3, "Invented note 3, claimed by Jo Park"), row(4)]);
  });

  it("an unknown or too-old version, or another channel's, gets the whole feed", () => {
    forgetFeedVersionsForTests();
    const first = feedChangesSince("command", [row(1)], null);
    expect(feedChangesSince("command", [row(1)], "nope.1").full).toBe(true);
    expect(feedChangesSince("sales", [row(1)], first.version).full).toBe(true);
    for (let index = 0; index < FEED_VERSIONS_KEPT + 1; index += 1) feedChangesSince("command", [row(1, `Invented version ${index}`)], null);
    expect(feedChangesSince("command", [row(1, "Invented latest")], first.version).full).toBe(true);
  });

  it("the board router serves it from the same shared copy, staff only, and the old list is built by unchanged code", () => {
    const router = read("server/opsChatRouter.ts");
    expect(router).toContain("channelFeedChanges: opsChatProcedure");
    expect(router).toContain("feedChangesSince(input.channel, await sharedChannelFeed(input.channel), input.since)");
    expect(router).toContain(".query(({ input }) => sharedChannelFeed(input.channel)),");
    expect(router).toContain('return sharedRead("board", `opsChat.listChannelMessages:${channel}`, () => buildChannelFeed(channel));');
    expect(router).toContain("liveBoardUpdates: opsChatProcedure.query(");
  });
});

describe("numbered live signals and catch-up", () => {
  const capture = () => {
    const written: string[] = [];
    const unregister = registerOpsClient({ write: (text: string) => { written.push(text); return true; } } as never);
    return { written, unregister };
  };

  it("every signal but the keepalive is numbered; a board that was away gets exactly what it missed", () => {
    const { written, unregister } = capture();
    const before = opsStreamPosition();
    broadcastOpsUpdate("new_message", { channel: "command" });
    broadcastOpsUpdate("ping");
    broadcastOpsUpdate("task_update", { channel: "command" });
    unregister();
    const events = written.map((text) => JSON.parse(text.split("data: ")[1]));
    expect(events.map((event) => event.type)).toEqual(["new_message", "ping", "task_update"]);
    expect(events[0].seq + 1).toBe(events[2].seq);
    expect(events[1].seq).toBeUndefined();
    const missed = opsEventsSince(before)!;
    expect(missed.map((text) => JSON.parse(text.split("data: ")[1]).type)).toEqual(["new_message", "task_update"]);
    expect(opsEventsSince(opsStreamPosition())).toEqual([]);
  });

  it("signals are kept even while nobody is connected (boards reconnecting can still catch up)", () => {
    const before = opsStreamPosition();
    broadcastOpsUpdate("reaction_update");
    expect(opsEventsSince(before)!.length).toBe(1);
  });

  it("after a restart (another start id), too big a gap, or a made-up position: no catch-up, the board reloads as before", () => {
    expect(opsEventsSince("00000000.1")).toBeNull();
    expect(opsEventsSince("garbage")).toBeNull();
    const start = opsStreamPosition().split(".")[0];
    expect(opsEventsSince(`${start}.999999999`)).toBeNull();
    const old = opsStreamPosition();
    for (let index = 0; index < OPS_EVENTS_KEPT + 2; index += 1) broadcastOpsUpdate("job_update");
    expect(opsEventsSince(old)).toBeNull();
  });

  it("the stream replays missed signals in the same step as registering, then says whether it caught up", () => {
    const stream = read("server/opsStream.ts");
    const register = stream.indexOf("const unregister = registerOpsClient(res);");
    const replay = stream.indexOf("if (missed) for (const payload of missed) res.write(payload);");
    const connected = stream.indexOf("caughtUp: Boolean(missed)");
    expect(register).toBeGreaterThan(0);
    expect(replay).toBeGreaterThan(register);
    expect(connected).toBeGreaterThan(replay);
    expect(stream.slice(register, connected)).not.toContain("await");
  });

  it("the browser asks to catch up only with the switch on, and skips a signal it already handled", () => {
    const hook = read("client/src/hooks/useOpsStream.ts");
    expect(hook).toContain("const since = catchUpRef.current && stream ? `?since=${encodeURIComponent(`${stream}.${lastSeq}`)}` : \"\";");
    expect(hook).toContain("if (catchUpRef.current && event.stream === stream && event.seq <= lastSeq) return;");
    expect(hook).toContain("caughtUp = catchUpRef.current && info.caughtUp === true;");
  });
});

describe("board page, sidebar and Leads board", () => {
  const board = read("client/src/pages/CommandChatExactLive.tsx");

  it("switch off keeps today's checks (30 s feed, 8 s team chat); on, the full check is every 2 minutes", () => {
    expect(board).toContain("refetchInterval: liveBoard ? LIVE_BOARD_SAFETY_CHECK_MS : 30_000");
    expect(board).toContain("refetchInterval: liveBoard ? LIVE_BOARD_SAFETY_CHECK_MS : 8_000");
    expect(read("client/src/lib/liveBoardUpdates.ts")).toContain("export const LIVE_BOARD_SAFETY_CHECK_MS = 120_000;");
  });

  it("the Leads cards keep their 30-second safety check; with the switch on it asks only for changes", () => {
    const leads = read("client/src/baseboard/useBaseboardLeads.ts");
    expect(leads).toContain("refetchInterval: liveBoard ? false : 30_000, refetchIntervalInBackground: true");
    expect(leads).toContain("const timer = setInterval(() => { void refreshChannelFeed(utils, CHANNEL, true); }, 30_000);");
    expect(leads).toContain("if (!isAuthenticated || !liveBoard) return;");
  });

  it("a reconnect that caught up reloads nothing in full; otherwise it reloads exactly as before", () => {
    expect(board).toContain("onConnected: ({ caughtUp }) => {\n      // Caught up");
    expect(board).toContain("      if (!caughtUp) {\n        void utils.claudeCustomerTasks.invalidate();");
    expect(board).toContain('}, { enabled: isAuthenticated, label: "CommandChatExactLive", catchUp: liveBoard });');
    expect(read("client/src/baseboard/BbShell.tsx")).toContain('}, { enabled: signedIn, label: "BoardNumbers", catchUp: liveBoard });');
  });

  it("live signals use the changes-only refresh (board, team chat, sidebar, Leads board)", () => {
    expect(board).toContain("liveRefresh.request(`feed:${channel}`, () => refreshChannelFeed(utils, channel, liveBoard));");
    expect(board).toContain("if (!updatedChannel || updatedChannel === roomChannel) refreshRoom();");
    expect(read("client/src/baseboard/BbShell.tsx")).toContain('liveRefresh.request("feed:command", () => refreshChannelFeed(utils, "command", liveBoard));');
    expect(read("client/src/baseboard/useBaseboardLeads.ts")).toContain("liveRefresh.request(`feed:${CHANNEL}`, () => refreshChannelFeed(utils, CHANNEL, liveBoard));");
  });

  it("each card redraws on its own (memo), with the same pieces as before", () => {
    expect(board).toContain("const FeedMessageRow = memo(function FeedMessageRow(");
    expect(board).toContain("reactions={reactionsByMessage[entry.message.id] ?? NO_REACTIONS}");
    expect(board).toContain("{unreadAnchor && <UnreadDivider />}<LiveMessage message={message}");
    expect(board).toContain("{seenNames && <SeenByLine names={seenNames} />}");
  });

  it("every card is still drawn (skipping off-screen cards made jumps to older cards miss, so it is not used)", () => {
    expect(board).toContain('<div className="ccc-message-stream" ref={messageStreamRef} onScroll={trackCommandFeedScroll}>');
    expect(board).not.toContain("data-live-draw");
    expect(read("client/src/baseboard/baseboard-board.css")).not.toContain("content-visibility");
  });

  it("sign-out forgets the versions kept in the tab (and the saved board copy, as before)", () => {
    expect(board).toContain("useEffect(() => { if (agentChecked && !agentMe) forgetFeedVersions(); }, [agentChecked, agentMe]);");
  });
});

describe("refreshChannelFeed", () => {
  type Data = Row[] | undefined;
  const fakeUtils = (start: Data, answers: Array<FeedChanges<Row> | Error>) => {
    let data = start;
    const calls: Array<string | null> = [];
    const utils = {
      opsChat: { listChannelMessages: {
        getData: vi.fn(() => data),
        setData: vi.fn((_input: unknown, next: Row[]) => { data = next; }),
        invalidate: vi.fn(async () => undefined),
      } },
      client: { opsChat: { channelFeedChanges: { query: vi.fn(async (input: { since: string | null }) => {
        calls.push(input.since);
        const answer = answers.shift();
        if (!answer || answer instanceof Error) throw answer ?? new Error("no answer");
        return answer;
      }) } } },
    };
    return { utils, calls, data: () => data };
  };

  it("switch off, or nothing shown yet: the whole feed reloads exactly as before", async () => {
    const off = fakeUtils([row(1)], []);
    await refreshChannelFeed(off.utils as never, "test-off", false);
    expect(off.utils.opsChat.listChannelMessages.invalidate).toHaveBeenCalledWith({ channel: "test-off" });
    expect(off.calls).toEqual([]);
    const empty = fakeUtils(undefined, []);
    await refreshChannelFeed(empty.utils as never, "test-empty", true);
    expect(empty.utils.opsChat.listChannelMessages.invalidate).toHaveBeenCalled();
  });

  it("switch on: the first refresh gets the feed once, the next only the changes, and the screen keeps unchanged cards", async () => {
    const shown = [row(1), row(2)];
    const fake = fakeUtils(shown, [
      { version: "a", full: true, rows: [row(1), row(2)] },
      { version: "b", full: false, since: "a", order: [1, 2, 3], changed: [row(3)] },
    ]);
    await refreshChannelFeed(fake.utils as never, "test-on", true);
    await refreshChannelFeed(fake.utils as never, "test-on", true);
    expect(fake.calls).toEqual([null, "a"]);
    expect(fake.data()!.map((r) => r.id)).toEqual([1, 2, 3]);
    expect(fake.utils.opsChat.listChannelMessages.invalidate).not.toHaveBeenCalled();
  });

  it("if the changes can't be fetched, it falls back to the old whole-feed reload", async () => {
    const fake = fakeUtils([row(1)], [new Error("offline")]);
    await refreshChannelFeed(fake.utils as never, "test-fail", true);
    expect(fake.utils.opsChat.listChannelMessages.invalidate).toHaveBeenCalledWith({ channel: "test-fail" });
  });
});

describe("instant Claim / Mark done", () => {
  it("the screen's guess uses the server's own rule, so a click shows what the save will do", () => {
    const empty = readBoardCardState(null);
    const claimed = nextBoardCardState(empty, "claim", "Jo Park", 1_000);
    expect(claimed).toMatchObject({ ok: true, state: { claimedBy: "Jo Park", v: 1 } });
    expect(nextBoardCardState(claimed.state!, "claim", "Dana Reyes", 2_000)).toMatchObject({ ok: false, reason: "claimed_by_someone_else" });
  });

  it("the card shows the guess at once and goes back (with the error note) if the save fails or is refused", () => {
    const card = read("client/src/baseboard/BoardCard.tsx");
    expect(card).toContain("const guess = nextBoardCardState(state, kind, people.me, Date.now(), note ?? null);");
    expect(card).toContain("if (guess.ok && guess.state.v > state.v) setOptimistic(guess.state);");
    expect(card).toContain("else if (live) setOptimistic(beforeClick.current);");
    expect(card).toContain("if (live) setOptimistic(beforeClick.current);\n      setError(failure.message || \"That didn't save. Try again.\");");
  });
});

describe("Live board updates switch", () => {
  it("on unless saved as off; read failures count as on", async () => {
    expect(readLiveBoardUpdates(undefined)).toBe(true);
    expect(readLiveBoardUpdates("true")).toBe(true);
    expect(readLiveBoardUpdates("false")).toBe(false);
    expect(await liveBoardUpdatesOn(async () => "false")).toBe(false);
    expect(await liveBoardUpdatesOn(async () => { throw new Error("db down"); })).toBe(true);
  });

  it("admin staff change it in Settings; every staff board reads it", () => {
    const settings = read("server/settingsRouter.ts");
    expect(settings).toContain("liveBoardUpdates: adminAgentProcedure.query(");
    expect(settings).toContain("setLiveBoardUpdates: adminAgentProcedure.input(z.object({ enabled: z.boolean() }))");
    expect(read("client/src/pages/SettingsExactLive.tsx")).toContain("<UrgentSameDayTextsLive /><LiveBoardUpdatesLive />");
  });
});
