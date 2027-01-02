import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  COMMAND_CHAT_INBOX_FRESH_MS,
  markCommandChatInboxChanged,
  resetCommandChatInboxSharedForTests,
  sharedCommandChatInbox,
  commandChatInboxResponseMeta,
  markSharedChanged,
  sharedRead,
} from "./commandChatInboxShared";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("one shared Command Chat text list (owner, 2026-12-28: database cost)", () => {
  afterEach(() => resetCommandChatInboxSharedForTests());

  const at = (ms: number) => () => ms;
  const later = () => new Promise<void>(resolve => setTimeout(resolve, 0));

  it("several boards asking within 15 seconds share one database read and get the same list", async () => {
    const build = vi.fn(async () => [{ id: 1 }]);
    const a = await sharedCommandChatInbox(build, at(1_000));
    const b = await sharedCommandChatInbox(build, at(6_000));
    const c = await sharedCommandChatInbox(build, at(1_000 + COMMAND_CHAT_INBOX_FRESH_MS - 1));
    expect(build).toHaveBeenCalledTimes(1);
    expect(b).toBe(a);
    expect(c).toBe(a);
  });

  it("after 15 seconds the next request reads again (same freshness as before)", async () => {
    const build = vi.fn(async () => [{ id: 1 }]);
    await sharedCommandChatInbox(build, at(1_000));
    await sharedCommandChatInbox(build, at(1_000 + COMMAND_CHAT_INBOX_FRESH_MS));
    expect(build).toHaveBeenCalledTimes(2);
  });

  it("a new text or call makes the next request read fresh at once, then boards share that copy again", async () => {
    let rows = [{ id: 1 }];
    const build = vi.fn(async () => rows);
    expect(await sharedCommandChatInbox(build, at(1_000))).toEqual([{ id: 1 }]);
    rows = [{ id: 2 }, { id: 1 }];
    markCommandChatInboxChanged();
    expect(await sharedCommandChatInbox(build, at(1_500))).toEqual([{ id: 2 }, { id: 1 }]);
    expect(await sharedCommandChatInbox(build, at(2_000))).toEqual([{ id: 2 }, { id: 1 }]);
    expect(build).toHaveBeenCalledTimes(2);
  });

  it("boards asking while a read is running wait for that read instead of starting another", async () => {
    let finish!: (rows: Array<{ id: number }>) => void;
    const build = vi.fn(() => new Promise<Array<{ id: number }>>(resolve => { finish = resolve; }));
    const requests = [1_000, 1_100, 1_200, 1_300].map(ms => sharedCommandChatInbox(build, at(ms)));
    await later();
    finish([{ id: 7 }]);
    for (const request of requests) expect(await request).toEqual([{ id: 7 }]);
    expect(build).toHaveBeenCalledTimes(1);
  });

  it("a burst of texts during a read never starts overlapping reads: exactly one more read follows, shared by all", async () => {
    const finishers: Array<(rows: Array<{ id: number }>) => void> = [];
    let active = 0, mostAtOnce = 0;
    const build = vi.fn(() => new Promise<Array<{ id: number }>>(resolve => {
      active += 1; mostAtOnce = Math.max(mostAtOnce, active);
      finishers.push(rows => { active -= 1; resolve(rows); });
    }));
    const first = sharedCommandChatInbox(build, at(1_000));
    await later();
    // Five texts arrive while the first read runs; each board asks again.
    const afterBurst: Array<Promise<unknown>> = [];
    for (let i = 0; i < 5; i += 1) {
      markCommandChatInboxChanged();
      afterBurst.push(sharedCommandChatInbox(build, at(1_100 + i)));
    }
    await later();
    expect(build).toHaveBeenCalledTimes(1);
    finishers[0]([{ id: 1 }]);
    expect(await first).toEqual([{ id: 1 }]);
    await later();
    expect(build).toHaveBeenCalledTimes(2);
    finishers[1]([{ id: 6 }, { id: 1 }]);
    for (const request of afterBurst) expect(await request).toEqual([{ id: 6 }, { id: 1 }]);
    expect(build).toHaveBeenCalledTimes(2);
    expect(mostAtOnce).toBe(1);
  });

  it("a failed read is not kept: the next request tries again", async () => {
    const build = vi.fn()
      .mockRejectedValueOnce(new Error("Database unavailable"))
      .mockResolvedValueOnce([{ id: 3 }]);
    await expect(sharedCommandChatInbox(build, at(1_000))).rejects.toThrow("Database unavailable");
    expect(await sharedCommandChatInbox(build, at(1_100))).toEqual([{ id: 3 }]);
    expect(build).toHaveBeenCalledTimes(2);
  });

  it("a refresh that fails after a text is not kept: the next request reads again and gets the new list", async () => {
    const build = vi.fn().mockResolvedValueOnce([{ id: 1 }]).mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce([{ id: 2 }]);
    expect(await sharedCommandChatInbox(build, at(1_000))).toEqual([{ id: 1 }]);
    markCommandChatInboxChanged();
    await expect(sharedCommandChatInbox(build, at(2_000))).rejects.toThrow("timeout");
    expect(await sharedCommandChatInbox(build, at(3_000))).toEqual([{ id: 2 }]);
  });

  it("a staff change through the app marks the list out of date; reads, typing, presence and failed changes do not", async () => {
    const mutation = (path: string) => ({ path, procedure: { _def: { type: "mutation" } } });
    const query = (path: string) => ({ path, procedure: { _def: { type: "query" } } });
    const build = vi.fn(async () => [{ id: 1 }]);
    const reads = () => build.mock.calls.length;
    await sharedCommandChatInbox(build, at(1_000));
    const quiet = [
      { info: { calls: [query("commandCenter.listCommandChatInbox")] }, data: [{ result: {} }] },
      { info: { calls: [mutation("opsChat.setTyping")] }, data: [{ result: {} }] },
      { info: { calls: [mutation("leads.setTyping")] }, data: [{ result: {} }] },
      { info: { calls: [mutation("opsChat.pingPresence")] }, data: [{ result: {} }] },
      { info: { calls: [mutation("opsChat.markRead")] }, data: [{ result: {} }] },
      { info: { calls: [mutation("gmail.markRead")] }, data: [{ result: {} }] },
      { info: { calls: [mutation("leads.sendMessage")] }, data: [{ error: { message: "no" } }] },
      { info: undefined, data: [] },
    ];
    for (const opts of quiet) {
      expect(commandChatInboxResponseMeta(opts as never)).toEqual({});
      await sharedCommandChatInbox(build, at(2_000));
    }
    expect(reads()).toBe(1);
    for (const path of ["leads.sendMessage", "leads.markRead", "commandCenter.resolveConversation"]) {
      expect(commandChatInboxResponseMeta({ info: { calls: [query("x.y"), mutation(path)] }, data: [{ result: {} }, { result: {} }] } as never)).toEqual({});
      await sharedCommandChatInbox(build, at(3_000));
    }
    expect(reads()).toBe(4);
    expect(commandChatInboxResponseMeta({ info: { calls: null } } as never)).toEqual({});
  });

  it("new calls, staff changes and new texts are all wired to refresh the shared list", () => {
    const index = read("server/_core/index.ts");
    expect(index).toContain('import { commandChatInboxResponseMeta } from "../commandChatInboxShared";');
    expect(index).toContain("      allowMethodOverride: true,\n      // A staff change (send, resolve, rename, read...) refreshes the shared Command Chat text list (owner, 2026-12-28: database cost).\n      responseMeta: commandChatInboxResponseMeta,\n    })");
    const vapi = read("server/vapiService.ts");
    expect(vapi.split("markCommandChatInboxChanged(); // the shared Command Chat text list shows the new call").length - 1).toBe(2);
  });

  it("the text list uses the shared copy, built by the same code as before", () => {
    const router = read("server/commandCenterRouter.ts");
    expect(router).toContain("listCommandChatInbox: agentProcedure\n    // One shared copy for every open board");
    expect(router).toContain(".query(() => sharedCommandChatInbox(async () => {");
    expect(router).toContain("JSON_SEARCH(${conversationSessions.messageHistory}, 'one', 'user', NULL, '$[*].role') IS NOT NULL");
    expect(router).toContain(".sort((left, right) => right.lastMsgTs - left.lastMsgTs);\n    })),");
  });

  it("the live signal for new texts and calls marks the shared copy out of date, even with nobody connected", () => {
    const sse = read("server/sseBroadcast.ts");
    const mark = sse.indexOf('if (type === "lead_update") markCommandChatInboxChanged();');
    expect(mark).toBeGreaterThan(0);
    expect(mark).toBeLessThan(sse.indexOf("if (clients.size === 0) return;"));
  });
});

describe("shared board lists: lead list, board feed, thread list (owner, 2026-12-28: database cost)", () => {
  afterEach(() => resetCommandChatInboxSharedForTests());
  const at = (ms: number) => () => ms;

  it("each list and each channel has its own copy; boards asking for the same one share a single read", async () => {
    const command = vi.fn(async () => ["command"]), dispatch = vi.fn(async () => ["dispatch"]), leads = vi.fn(async () => ["lead"]);
    expect(await sharedRead("board", "opsChat.listChannelMessages:command", command, at(1_000))).toEqual(["command"]);
    expect(await sharedRead("board", "opsChat.listChannelMessages:dispatch", dispatch, at(1_000))).toEqual(["dispatch"]);
    expect(await sharedRead("board", "thumbtackLead.listNative", leads, at(1_000))).toEqual(["lead"]);
    for (const t of [2_000, 9_000, 15_999]) {
      await sharedRead("board", "opsChat.listChannelMessages:command", command, at(t));
      await sharedRead("board", "opsChat.listChannelMessages:dispatch", dispatch, at(t));
      await sharedRead("board", "thumbtackLead.listNative", leads, at(t));
    }
    expect([command.mock.calls.length, dispatch.mock.calls.length, leads.mock.calls.length]).toEqual([1, 1, 1]);
    await sharedRead("board", "thumbtackLead.listNative", leads, at(16_000));
    expect(leads).toHaveBeenCalledTimes(2);
  });

  it("a board signal refreshes the board lists at once and leaves the text list alone; a text or call refreshes both", async () => {
    const board = vi.fn(async () => ["board"]), texts = vi.fn(async () => ["texts"]);
    await sharedRead("board", "thumbtackLead.listNative", board, at(1_000));
    await sharedCommandChatInbox(texts, at(1_000));
    markSharedChanged("board");
    await sharedRead("board", "thumbtackLead.listNative", board, at(2_000));
    await sharedCommandChatInbox(texts, at(2_000));
    expect([board.mock.calls.length, texts.mock.calls.length]).toEqual([2, 1]);
    markCommandChatInboxChanged();
    await sharedRead("board", "thumbtackLead.listNative", board, at(3_000));
    await sharedCommandChatInbox(texts, at(3_000));
    expect([board.mock.calls.length, texts.mock.calls.length]).toEqual([3, 2]);
  });

  it("the lead list, board feed and thread list use the shared copy; who has read a thread is still read per person", () => {
    const leads = read("server/thumbtackLeadRouter.ts");
    expect(leads).toContain('listNative: opsChatProcedure.query(() => sharedRead("board", "thumbtackLead.listNative", async () => {');
    const ops = read("server/opsChatRouter.ts");
    expect(ops).toContain('.query(({ input }) => sharedChannelFeed(input.channel)),');
    expect(ops).toContain('return sharedRead("board", `opsChat.listChannelMessages:${channel}`, () => buildChannelFeed(channel));');
    const threads = ops.slice(ops.indexOf("listActiveThreads: opsChatProcedure"), ops.indexOf("threads.sort((a, b) => b.lastReplyTs - a.lastReplyTs);"));
    const shared = threads.slice(threads.indexOf('sharedRead("board", "opsChat.listActiveThreads"'), threads.indexOf("return { replies, parents };"));
    expect(shared).not.toContain("ctx");
    expect(shared).not.toContain("opsChatReads");
    expect(threads.indexOf("eq(opsChatReads.callerId, callerId)")).toBeGreaterThan(threads.indexOf("return { replies, parents };"));
  });

  it("every live board signal except presence pings refreshes the board lists, even with nobody connected", () => {
    const sse = read("server/sseBroadcast.ts");
    const mark = sse.indexOf('else if (type !== "ping" && type !== "agent_status") markSharedChanged("board");');
    expect(mark).toBeGreaterThan(0);
    expect(mark).toBeLessThan(sse.indexOf("if (clients.size === 0) return;"));
  });
});
