// Database cost Release A (owner-approved 2026-12-28): one shared copy of the dashboard numbers, the unanswered-texts badge,
// team texts and the lead board for every open board and tab.
// Proves that each person's access check still runs on every request (a fresh shared copy is never handed to someone the
// page would refuse), that the shared part never depends on who asks, and that any new text, call, board signal or staff
// change rebuilds the copy at once. No database, no network.
import { readFileSync } from "fs";
import path from "path";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ agent: vi.fn() }));
vi.mock("./_core/agentAuth", async importOriginal => ({ ...(await importOriginal<any>()), getAgentFromRequest: mocks.agent }));

import { markCommandChatInboxChanged, markSharedChanged, resetCommandChatInboxSharedForTests, sharedRead } from "./commandChatInboxShared";
import { leadBoardRouter } from "./leadBoardRouter";

const read = (file: string) => readFileSync(path.resolve(process.cwd(), file), "utf8");
const context = { req: { headers: {} } as any, res: {} as any, user: null };
const STAFF_A = { agentId: 1, agentName: "Invented One", agentEmail: "one@example.test", isAdmin: false };
const STAFF_B = { agentId: 2, agentName: "Invented Two", agentEmail: "two@example.test", isAdmin: false };

/** The text of one procedure, from its name to the next procedure at the same depth. */
function procedure(source: string, start: string): string {
  const at = source.indexOf(start);
  expect(at, start).toBeGreaterThan(0);
  return source.slice(at, at + 12_000);
}
/** The part rebuilt for everyone: from sharedRead( to the end of the procedure (its closing `}))`). */
function sharedPart(text: string): string {
  const at = text.indexOf("sharedRead(");
  expect(at).toBeGreaterThan(0);
  const ends = ["})),", ")))),"].map(end => text.indexOf(end, at)).filter(i => i > 0);
  return text.slice(at, Math.min(...ends));
}

describe("Release A shared copies keep every person's access check", () => {
  afterEach(() => { resetCommandChatInboxSharedForTests(); mocks.agent.mockReset(); });

  it("a fresh shared lead board is still refused to someone who is not signed in, and served to every signed-in person", async () => {
    const input = { leads: [], includeUnlisted: false };
    const build = vi.fn(async () => ({ serverNow: 1, officeOpen: true, states: [], unlisted: [] }));
    // Another board has just built the board for this exact lead list.
    await sharedRead("board", `leadBoard.board:${JSON.stringify(input)}`, build);
    mocks.agent.mockResolvedValue(null);
    await expect(leadBoardRouter.createCaller(context).board(input as any)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    mocks.agent.mockResolvedValue(STAFF_A);
    await expect(leadBoardRouter.createCaller(context).board(input as any)).resolves.toEqual({ serverNow: 1, officeOpen: true, states: [], unlisted: [] });
    mocks.agent.mockResolvedValue(STAFF_B);
    await expect(leadBoardRouter.createCaller(context).board(input as any)).resolves.toEqual({ serverNow: 1, officeOpen: true, states: [], unlisted: [] });
    expect(build).toHaveBeenCalledTimes(1); // both people got the one shared read
    expect(mocks.agent).toHaveBeenCalledTimes(3); // and each request was checked
  });

  it("each shared list keeps its original access check, and nothing in the shared part depends on who asks", () => {
    const cases: Array<[string, string, string, string]> = [
      ["server/leadflowJobsRouter.ts", "dashboardOverview: agentProcedure", "leadflowJobs.dashboardOverview:${input.date}", "agentProcedure"],
      ["server/routers.ts", "getUnansweredCsCount: opsChatProcedure", '"leads.getUnansweredCsCount"', "opsChatProcedure"],
      ["server/commandCenterRouter.ts", "listInboundTeamSmsEvents: agentProcedure", "commandCenter.listInboundTeamSmsEvents:", "agentProcedure"],
      ["server/leadBoardRouter.ts", "board: agentProcedure", "leadBoard.board:${JSON.stringify(input)}", "agentProcedure"],
    ];
    for (const [file, start, key, guard] of cases) {
      const text = procedure(read(file), start);
      if (guard) expect(text.startsWith(start), file).toBe(true);
      expect(text, file).toContain(`sharedRead("board", `);
      expect(text, file).toContain(key);
      const shared = sharedPart(text);
      expect(shared, `${file} ${start}`).not.toMatch(/\bctx\b/);
    }
    // The dashboard keeps its own access check (unchanged procedure type).
    const jobs = read("server/leadflowJobsRouter.ts");
    const dash = jobs.slice(jobs.lastIndexOf("\n", jobs.indexOf("dashboardOverview:")), jobs.indexOf("dashboardOverview:") + 200);
    expect(dash).toMatch(/dashboardOverview: \w+Procedure/);
  });

  it("team texts share one copy per set of conversations, whatever order the board lists them in", () => {
    const text = read("server/commandCenterRouter.ts");
    expect(text).toContain('sharedRead("board", `commandCenter.listInboundTeamSmsEvents:${Array.from(new Set(input.sessionIds)).sort((a, b) => a - b).join(",")}`');
  });

  it("a new text, call, board signal (including a task change) or staff change rebuilds the shared lists at once", async () => {
    const at = (ms: number) => () => ms;
    const lists = ["leadflowJobs.dashboardOverview:2026-12-28", "leads.getUnansweredCsCount", "commandCenter.listInboundTeamSmsEvents:1,2", "leadBoard.board:{}"];
    const builds = lists.map(() => vi.fn(async () => Math.random()));
    const readAll = (ms: number) => Promise.all(lists.map((key, i) => sharedRead("board", key, builds[i], at(ms))));
    await readAll(1_000);
    await readAll(5_000); // within 15 seconds: shared
    expect(builds.map(b => b.mock.calls.length)).toEqual([1, 1, 1, 1]);
    markSharedChanged("board"); // e.g. task_update, booking or lead signal on the live channel
    await readAll(5_001);
    expect(builds.map(b => b.mock.calls.length)).toEqual([2, 2, 2, 2]);
    markCommandChatInboxChanged(); // new text, new call, or a staff change through the app
    await readAll(5_002);
    expect(builds.map(b => b.mock.calls.length)).toEqual([3, 3, 3, 3]);
    await readAll(20_003); // and never older than 15 seconds otherwise (same as the screens' own refresh)
    expect(builds.map(b => b.mock.calls.length)).toEqual([4, 4, 4, 4]);
  });

  it("every live board signal except presence pings rebuilds the shared lists, even with nobody connected", () => {
    const sse = read("server/sseBroadcast.ts");
    expect(sse).toContain('else if (type !== "ping" && type !== "agent_status") markSharedChanged("board");');
  });
});

describe("Release A index hints and phone lookups (same rows; database checks in dbCostSharedReads.localdb.test.ts)", () => {
  it("the lead list phone lookups name the phone index", () => {
    expect(read("server/leads/phone10.ts")).toContain('sql.raw("/*+ USE_INDEX(conversation_sessions, ix_conversation_sessions_phone10) */")');
    const store = read("server/leads/leadCallStore.ts");
    expect(store.split("SELECT ${PHONE10_INDEX_HINT}").length - 1).toBe(3);
    expect(read("server/thumbtackLeadRouter.ts")).toContain("SELECT ${PHONE10_INDEX_HINT} id, isBooked, bookedByAgentName, leadPhone10 AS phone10");
  });

  it("the thread list names the thread index and the badge names its index", () => {
    expect(read("server/opsChatRouter.ts")).toContain('.from(opsChatMessages, { useIndex: ["ix_ocm_thread_parent_created"] })');
    expect(read("server/leads/openCsSessions.ts")).toContain("/*+ USE_INDEX(conversation_sessions, ix_conversation_sessions_source_resolved) */");
  });

  it("every plain phone lookup changed in this release keeps its exact phone match and only adds the indexed column", () => {
    const files = ["server/routers.ts", "server/vapiService.ts", "server/opsChatRouter.ts", "server/quoOutboundReconciliation.ts"];
    let added = 0;
    for (const file of files) {
      const text = read(file);
      for (const match of text.matchAll(/eq\(conversationSessions\.leadPhone, ([\w.]+)\),? samePhone10\(\[([\w.]+)\]\)/g)) {
        expect(match[2], file).toBe(match[1]);
        added++;
      }
    }
    expect(added).toBe(7);
    expect(read("server/instinct/staffNoReply.ts")).toContain("WHERE leadPhone = ${phone} AND ${samePhone10([phone])}");
    expect(read("server/instinct/callInstinctParity.ts")).toContain("WHERE leadPhone = ${phone} AND ${samePhone10([phone])}");
  });
});
