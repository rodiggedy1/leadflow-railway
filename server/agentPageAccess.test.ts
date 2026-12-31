/**
 * Agent page access, Bookings and Metrics readers, and board memory (owner-approved 2026-12-21). Offline, invented data,
 * fakes only: no database, no AI, nothing sent.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

const fakes = vi.hoisted(() => ({ unified: vi.fn(), overview: vi.fn(), hr: vi.fn() }));
vi.mock("./unifiedBookingMetrics", () => ({ getUnifiedBookingDetails: fakes.unified }));
vi.mock("./metricsRouter", () => ({ metricsOverview: fakes.overview }));
vi.mock("./maya/hrCheck", async (original) => ({ ...(await original<typeof import("./maya/hrCheck")>()), hrCheck: fakes.hr }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { createMayaTools } from "./maya/tools";
import { answerAsMaya, withRecentActivity, type ChatRow, type MayaDeps } from "./maya/chat";
import { BOARD_TEAM_ROSTER } from "../shared/boardTeams";
import { allowedHrChecks, boardPages, HIRING_CHECKS, notOnBoard, PAGES, pagesLine, PAYROLL_CHECKS, READ_TOOL_PAGES, toolsForBoard } from "./maya/pageAccess";
import { cardBoards, easternMidnightMs, HISTORY_MAX_CHARS, recentActivityBlock, recentBoardActivity, searchBoardHistory, searchWords, type MemoryRow } from "./maya/boardMemory";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const NOW = Date.parse("2026-12-21T17:00:00Z"); // Mon Dec 21, 12:00 PM New York
const ask = (channel: string, body = "hi"): ChatRow => ({ id: 500, channel, cleanerJobId: null, dmThread: null, authorName: "Jo Park", authorRole: "office",
  body, quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date(NOW) });
const teammateOn = (channel: string) => channel === "command" ? { name: "Maya", channel, place: "Command Chat" }
  : { name: BOARD_TEAM_ROSTER[channel]!.team[0]!.name, channel, place: `the ${BOARD_TEAM_ROSTER[channel]!.label} board` };
const noDb = { select: () => { throw new Error("no database in this test"); }, execute: () => { throw new Error("no database in this test"); } };
const toolsOn = (channel: string, db: unknown = noDb) => createMayaTools(db, ask(channel), { nowMs: () => NOW, teammate: teammateOn(channel) });
const names = async (channel: string) => (await toolsOn(channel)).definitions.map((tool) => tool.name);

const ACTIONS = ["text_customer", "change_booking", "book_cleaning", "send_payment_link", "get_eta", "create_task", "claim_task", "complete_task_item",
  "complete_task", "add_note", "call_person", "set_reminder", "text_team", "group_text", "plan_steps", "tick_step", "my_duties", "attach_document", "post_on_board"];

beforeEach(() => { vi.clearAllMocks(); });

describe("the access list (owner, 2026-12-21: full access on every board, payroll and hiring included)", () => {
  it("every board, Command Chat and an unknown board read every page", () => {
    for (const channel of ["command", ...Object.keys(BOARD_TEAM_ROSTER), "nowhere", null]) expect(boardPages(channel)).toEqual([...PAGES]);
  });
  it("hr_check runs every hiring and payroll check on every board", () => {
    for (const channel of ["command", ...Object.keys(BOARD_TEAM_ROSTER)]) expect(allowedHrChecks(boardPages(channel))).toEqual([...HIRING_CHECKS, ...PAYROLL_CHECKS]);
  });
  it("the instructions say the teammate reads every page", () => {
    for (const channel of ["command", ...Object.keys(BOARD_TEAM_ROSTER)]) expect(pagesLine(channel)).toBe("You can read every page in LeadFlow with your lookups.");
    expect(read("server/maya/live.ts")).toContain("pagesLine(teammate.channel)");
  });
});

describe("each board's tool list", () => {
  it("every board has exactly Maya's tools, every read tool and the new readers included", async () => {
    const maya = await names("command");
    for (const tool of [...Object.keys(READ_TOOL_PAGES), "hr_check", "bookings_report", "metrics_report", "board_history"]) expect(maya).toContain(tool);
    for (const channel of Object.keys(BOARD_TEAM_ROSTER)) expect(await names(channel), channel).toEqual(maya);
  });
  it("actions are the same on every board (no new limits on what agents can do)", async () => {
    const maya = (await names("command")).filter((tool) => ACTIONS.includes(tool));
    expect(maya).toEqual(ACTIONS);
    for (const channel of Object.keys(BOARD_TEAM_ROSTER)) expect((await names(channel)).filter((tool) => ACTIONS.includes(tool))).toEqual(maya);
  });
  it("hr_check keeps its full list of twelve checks on every board", async () => {
    for (const channel of ["command", ...Object.keys(BOARD_TEAM_ROSTER)]) {
      const hr = (await toolsOn(channel)).definitions.find((tool) => tool.name === "hr_check")!;
      expect((hr.input_schema as { properties: { checks: { items: { enum: string[] } } } }).properties.checks.items.enum, channel).toEqual([...HIRING_CHECKS, ...PAYROLL_CHECKS]);
    }
  });
});

describe("reading payroll, hiring, schedule and quality from any board", () => {
  it("Sales reads the schedule (nothing refused)", async () => {
    const { run } = await toolsOn("sales", { select: () => ({ from: () => ({ where: () => ({ orderBy: async () => [] }) }) }) });
    expect(await run("schedule_for_day", { date: "2026-12-22" })).toEqual({ output: { date: "2026-12-22", cleanings: [], count: 0 } });
  });
  it("Sales and Payments run hiring and payroll checks; empty means all twelve, as before", async () => {
    fakes.hr.mockResolvedValue({ ok: true });
    await (await toolsOn("sales")).run("hr_check", { checks: ["new_applications", "pay_totals"] });
    expect(fakes.hr).toHaveBeenLastCalledWith(noDb, NOW, ["new_applications", "pay_totals"]);
    await (await toolsOn("payments")).run("hr_check", {});
    expect(fakes.hr).toHaveBeenLastCalledWith(noDb, NOW, []);
    await (await toolsOn("command")).run("hr_check", { checks: ["zero_pay"] });
    expect(fakes.hr).toHaveBeenLastCalledWith(noDb, NOW, ["zero_pay"]);
  });
});

describe("the limit machinery, kept for later (not used by any board today)", () => {
  it("a page list without schedule leaves out the schedule tools and answers plainly", () => {
    const pages = PAGES.filter((page) => page !== "schedule" && page !== "hiring");
    const defs = [{ name: "schedule_for_day", input_schema: {} }, { name: "text_customer", input_schema: {} },
      { name: "hr_check", input_schema: { properties: { checks: { items: { enum: [] } } } } }];
    const kept = toolsForBoard(defs, pages);
    expect(kept.map((tool) => tool.name)).toEqual(["text_customer", "hr_check"]);
    expect((kept[1]!.input_schema as { properties: { checks: { items: { enum: string[] } } } }).properties.checks.items.enum).toEqual([...PAYROLL_CHECKS]);
    expect(notOnBoard("schedule_for_day", pages).error).toMatch(/^Schedule and team availability isn't available on this board\./);
  });
});

describe("bookings_report: the Metrics page's own booked count", () => {
  const rows = [
    { customerName: "Dana Reyes", bookedByAgentId: 1, bookedByAgentName: "Rafael", totalCents: 18950, identityKey: "+12025550101" },
    { customerName: "Lee Moss", bookedByAgentId: null, bookedByAgentName: null, totalCents: 22000, identityKey: "+12025550102" },
    { customerName: "Ana Ruiz", bookedByAgentId: 1, bookedByAgentName: "Rafael", totalCents: 15000, identityKey: "+12025550103" },
  ];
  it("today by default, New York midnight to midnight, with totals per person", async () => {
    fakes.unified.mockResolvedValue(rows);
    const { output } = await (await toolsOn("sales")).run("bookings_report", {});
    const [, start, end] = fakes.unified.mock.calls[0]!;
    expect((start as Date).toISOString()).toBe("2026-12-21T05:00:00.000Z");
    expect((end as Date).toISOString()).toBe("2026-12-22T05:00:00.000Z");
    expect(output).toEqual({ from: "2026-12-21", to: "2026-12-21", count: 3, revenueDollars: 190 + 220 + 150,
      byPerson: [{ bookedBy: "Rafael", count: 2, revenue: 340 }, { bookedBy: "Not recorded", count: 1, revenue: 220 }],
      bookings: [{ customer: "Dana Reyes", bookedBy: "Rafael", amountDollars: 190 }, { customer: "Lee Moss", bookedBy: null, amountDollars: 220 }, { customer: "Ana Ruiz", bookedBy: "Rafael", amountDollars: 150 }] });
  });
  it("lists every booking (owner, 2026-12-27: \"Remove the caps that hide data\"): 160 in, 160 out", async () => {
    fakes.unified.mockResolvedValue(Array.from({ length: 160 }, (_, i) => ({ ...rows[0], customerName: `Customer ${i}` })));
    const { output } = await (await toolsOn("sales")).run("bookings_report", {}) as { output: any };
    expect(output.count).toBe(160);
    expect(output.bookings).toHaveLength(160);
    expect(output.note).toBeUndefined();
  });
  it("a range of days (summer time handled), and bad input is explained", async () => {
    fakes.unified.mockResolvedValue([]);
    const { run } = await toolsOn("schedule");
    await run("bookings_report", { from: "2026-07-01", to: "2026-07-03" });
    const [, start, end] = fakes.unified.mock.calls[0]!;
    expect((start as Date).toISOString()).toBe("2026-07-01T04:00:00.000Z");
    expect((end as Date).toISOString()).toBe("2026-07-04T04:00:00.000Z");
    expect((await run("bookings_report", { from: "Monday" })).output).toEqual({ error: "Give the days as YYYY-MM-DD." });
    expect((await run("bookings_report", { from: "2026-12-10", to: "2026-12-01" })).output).toEqual({ error: "The last day is before the first day." });
    expect((await run("bookings_report", { from: "2026-01-01", to: "2026-12-01" })).output).toEqual({ error: "At most 92 days at a time." });
    expect(fakes.unified).toHaveBeenCalledTimes(1);
  });
  it("the reader is the one the Metrics page's booked-today number uses", () => {
    expect(read("server/bookingsRouter.ts")).toContain("const bookingDetails = await getUnifiedBookingDetails(db, startOfToday, startOfTomorrow);");
    expect(read("server/maya/tools.ts")).toContain('import("../unifiedBookingMetrics")');
  });
});

describe("metrics_report: the Metrics page overview", () => {
  it("passes the period through (12m by default) and returns the page's numbers", async () => {
    fakes.overview.mockResolvedValue({ kpis: { totalRevenue: 1000 } });
    const { run } = await toolsOn("sales");
    expect((await run("metrics_report", { range: "7d" })).output).toEqual(expect.objectContaining({ range: "7d", kpis: { totalRevenue: 1000 } }));
    expect(fakes.overview).toHaveBeenLastCalledWith(noDb, "7d");
    await run("metrics_report", { range: "forever" });
    expect(fakes.overview).toHaveBeenLastCalledWith(noDb, "12m");
  });
  it("the Metrics page calls the very same function (moved, not changed)", () => {
    const router = read("server/metricsRouter.ts");
    expect(router).toContain("export async function metricsOverview(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, range: string) {");
    expect(router).toContain("      return metricsOverview(db, input.range);");
    expect(router.match(/getOverview: agentProcedure/g)).toHaveLength(1);
  });
});

// A stand-in database: each select() returns the next queued rows; execute() answers by the SQL it is given.
function queuedDb(selects: unknown[][], execute: (text: string) => unknown[] = () => []) {
  const calls: string[] = [];
  const chain = (result: unknown): unknown => {
    const proxy: unknown = new Proxy(function () { /* chainable */ }, {
      get(_target, prop) {
        if (prop === "then") return (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) => Promise.resolve(result).then(resolve, reject);
        return () => proxy;
      },
      apply: () => proxy,
    });
    return proxy;
  };
  return {
    calls,
    select: () => { calls.push("select"); return chain(selects.shift() ?? []); },
    execute: async (query: { queryChunks?: unknown[] }) => {
      const text = JSON.stringify(query?.queryChunks ?? query);
      calls.push(text.includes("conversation_boards") ? "boards" : text.includes("leadflow_jobs") ? "today" : text.includes("conversation_sessions") ? "sessions" : "sql");
      return [execute(text)];
    },
    insert: () => { throw new Error("board memory never writes"); },
    update: () => { throw new Error("board memory never writes"); },
    delete: () => { throw new Error("board memory never writes"); },
  };
}
const row = (over: Partial<MemoryRow>): MemoryRow => ({ id: 1, channel: "sales", authorName: "Jo Park", authorRole: "office", body: "hello", quickAction: null,
  metadata: null, threadParentId: null, createdAt: new Date(NOW - 60 * 60 * 1000), sessionId: null, ...over });

describe("board memory: which board a card is on (the boards' own rules, read-only)", () => {
  const card = (quickAction: string, metadata: Record<string, unknown> | null = null) => ({ quickAction, metadata: metadata ? JSON.stringify(metadata) : null });
  const saved = (board: string, over: Record<string, unknown> = {}) => ({ conversationKey: "phone:+12025550101", board, decidedBy: "ai", reason: null, lastItemAtMs: 1,
    escalatedAtMs: null, escalatedBy: null, escalationReason: null, resolvedAtMs: null, resolvedBy: null, ...over });
  it("a sorted conversation's card is on its saved board; a cleaning today puts it on Same day; a raised one on Command Chat", () => {
    expect(cardBoards(card("madison_sms_draft"), "phone:+12025550101", saved("renewals"), false)).toEqual(["renewals"]);
    expect(cardBoards(card("madison_sms_draft"), "phone:+12025550101", saved("renewals"), true)).toEqual(["same-day-operations"]);
    expect(cardBoards(card("madison_sms_draft"), "phone:+12025550101", saved("renewals", { escalatedAtMs: 5 }), true)).toEqual(["command"]);
  });
  it("never sorted: the card type's board; cards with nobody on them: by card type, else Command Chat", () => {
    expect(cardBoards(card("new_lead"), "phone:+12025550101", null, false)).toEqual(["sales"]);
    expect(cardBoards(card("kudos_card"), null, null, false)).toEqual(["announcements"]);
    expect(cardBoards(card("cron_error"), null, null, false)).toEqual(["command"]);
  });
  it("declined payments show on Payments too, and the charge card on Command Chat", () => {
    expect(cardBoards(card("payment_recovery"), "phone:+12025550101", saved("sales"), false)).toEqual(["payments", "command"]);
    expect(cardBoards(card("payment_recovery"), "phone:+12025550101", saved("sales"), true)).toEqual(["same-day-operations", "payments", "command"]);
  });
});

describe("board memory: recent activity before every answer", () => {
  it("reads the board's main chat and its cards, leaves out the conversation being answered, and writes nothing", async () => {
    const chat = [row({ id: 10, body: "Who's calling Dana back?" }), row({ id: 11, authorName: "Rafael", authorRole: "agent", body: "I did, she's booked for Friday." }), row({ id: 12, body: "already in the convo" })];
    const cards = [row({ id: 20, channel: "command", quickAction: "new_lead", authorName: "Ops Bot", body: "New lead: Lee Moss", metadata: JSON.stringify({ leadPhone: "(202) 555-0102" }) }),
      row({ id: 21, channel: "command", quickAction: "low_rating", authorName: "Ops Bot", body: "2 stars from Ana", metadata: JSON.stringify({ customerPhone: "2025550103" }) })];
    const db = queuedDb([chat, cards], (text) => text.includes("conversation_boards") ? [{ conversationKey: "phone:+12025550102", board: "sales", decidedBy: "ai", lastItemAtMs: 1 }] : []);
    const block = await recentBoardActivity(db, { channel: "sales", place: "the Sales board", beforeId: 500, skipIds: [12], nowMs: NOW });
    expect(block).toContain("[Recent activity on the Sales board (its main chat, its threads and its cards from the last 3 days");
    expect(block).toContain("Jo Park: Who's calling Dana back?");
    expect(block).toContain("Rafael: I did, she's booked for Friday.");
    expect(block).toContain("Ops Bot · new lead card: New lead: Lee Moss");
    expect(block).not.toContain("2 stars from Ana"); // a never-sorted low rating is a Renewals card
    expect(block).not.toContain("already in the convo");
    expect(db.calls).toEqual(["select", "select", "boards", "today", "select"]);
  });
  // Owner, 2026-12-27: "agent memory where threads aren't read".
  it("also reads the board's thread replies, says which thread, and what an AI teammate did", async () => {
    const chat = [row({ id: 10, body: "Card declined for Vinu Example" })];
    const replies = [row({ id: 40, threadParentId: 10, authorName: "Bloom", authorRole: "agent", body: "Here's the proposal.",
      metadata: JSON.stringify({ mayaActions: [{ tool: "make_proposal", ok: true, summary: "Made a proposal for Vinu Example" }, { tool: "text_customer", ok: false, summary: "Text failed" }] }) }),
      row({ id: 41, threadParentId: 7, body: "Done, thanks" })];
    const db = queuedDb([chat, [], replies, [{ id: 7, body: "Lee Moss wants a deep clean" }]]);
    const block = (await recentBoardActivity(db, { channel: "sales", place: "the Sales board", beforeId: 500, skipIds: [], nowMs: NOW }))!;
    expect(block).toContain('Bloom · in the thread "Card declined for Vinu Example": Here\'s the proposal. · did: Made a proposal for Vinu Example');
    expect(block).not.toContain("Text failed");
    expect(block).toContain('Jo Park · in the thread "Lee Moss wants a deep clean": Done, thanks');
    expect(db.calls).toEqual(["select", "select", "select", "select"]);
  });
  it("nothing recent: no block, and the conversation is unchanged", async () => {
    expect(await recentBoardActivity(queuedDb([[], []]), { channel: "sales", place: "the Sales board", beforeId: 500, skipIds: [], nowMs: NOW })).toBeNull();
    const turns = [{ role: "user" as const, content: "Jo Park: hi" }];
    expect(withRecentActivity(turns, null)).toBe(turns);
  });
  it("the block goes in front of the first message, oldest first", () => {
    const block = recentActivityBlock("the Sales board", [row({ id: 2, body: "second", createdAt: new Date(NOW - 1000) }), row({ id: 1, body: "first", createdAt: new Date(NOW - 5000) })])!;
    expect(block.indexOf("first")).toBeLessThan(block.indexOf("second"));
    const turns = withRecentActivity([{ role: "user", content: "Jo Park: total bookings today?" }, { role: "assistant", content: "x" }], block);
    expect(turns[0]!.content).toBe(`${block}\n\nJo Park: total bookings today?`);
    expect(turns[1]).toEqual({ role: "assistant", content: "x" });
  });
  it("is read before the teammate answers and sent to the AI with the conversation", async () => {
    const message = ask("command", "@Maya how many bookings today?");
    const sent: Array<{ messages: Array<{ content: unknown }> }> = [];
    const client = { create: vi.fn(async (params: never) => { sent.push(params); return { content: [{ type: "text", text: "12 so far." }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }; }) };
    const boardContext = vi.fn(async () => "[Recent activity on Command Chat]");
    const deps: MayaDeps = { switchOn: async () => true, client: () => client as never, model: "test-model", system: async () => "rules",
      tools: async () => ({ definitions: [], run: async () => ({ output: null }) }), broadcast: () => undefined, push: async () => undefined, boardContext };
    const db = { select: () => chainOf([message]), insert: () => chainOf([{ insertId: 900 }]), update: () => chainOf([]) };
    expect(await answerAsMaya(db, message.id, deps)).toBe("answered");
    expect(boardContext).toHaveBeenCalledWith(message, expect.objectContaining({ name: "Maya", channel: "command" }), [message]);
    expect(String(sent[0]!.messages[0]!.content instanceof Array ? (sent[0]!.messages[0]!.content as Array<{ text: string }>)[0]!.text : sent[0]!.messages[0]!.content))
      .toMatch(/^\[Recent activity on Command Chat\]\n\nJo Park \(.*\): @Maya how many bookings today\?$/);
  });
  it("if it can't be read, the teammate still answers", async () => {
    const message = ask("command", "@Maya hi");
    const client = { create: vi.fn(async () => ({ content: [{ type: "text", text: "Hi!" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } })) };
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const deps: MayaDeps = { switchOn: async () => true, client: () => client as never, model: "test-model", system: async () => "rules",
      tools: async () => ({ definitions: [], run: async () => ({ output: null }) }), broadcast: () => undefined, push: async () => undefined,
      boardContext: async () => { throw new Error("offline"); } };
    const db = { select: () => chainOf([message]), insert: () => chainOf([{ insertId: 900 }]), update: () => chainOf([]) };
    expect(await answerAsMaya(db, message.id, deps)).toBe("answered");
  });
  it("the live app reads it for every answer and after a call or timer", () => {
    const chat = read("server/maya/chat.ts");
    expect(chat.match(/withRecentActivity\(conversationTurns\(rows, teammate\), await recentActivityFor\(deps, message, teammate, rows\)\)/g)).toHaveLength(2);
    expect(read("server/maya/live.ts")).toContain("boardContext: (message, teammate, rows, focus) => recentBoardActivity(db, {");
  });
});

function chainOf(result: unknown): unknown {
  const proxy: unknown = new Proxy(function () { /* chainable */ }, {
    get(_target, prop) {
      if (prop === "then") return (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) => Promise.resolve(result).then(resolve, reject);
      return () => proxy;
    },
    apply: () => proxy,
  });
  return proxy;
}

describe("board memory: board_history", () => {
  it("searches the board's chat and the cards that were on it, newest first", async () => {
    const chat = [row({ id: 30, body: "Dana's deep clean moved to Friday", createdAt: new Date(NOW - 3 * 86_400_000) })];
    const cards = [row({ id: 31, channel: "command", quickAction: "new_lead", authorName: "Ops Bot", body: "New lead: Dana Reyes", metadata: JSON.stringify({ leadPhone: "2025550101" }), createdAt: new Date(NOW - 86_400_000) })];
    const db = queuedDb([chat, cards], (text) => text.includes("conversation_boards") ? [{ conversationKey: "phone:+12025550101", board: "sales", decidedBy: "ai", lastItemAtMs: 1 }] : []);
    const result = await searchBoardHistory(db, "sales", { query: "Dana" }, NOW) as { results: string[]; total: number; board: string };
    expect(result.board).toBe("sales");
    expect(result.total).toBe(2);
    expect(result.results[0]).toContain("New lead: Dana Reyes");
    expect(result.results[1]).toContain("Dana's deep clean moved to Friday");
  });
  // Owner, 2026-12-27: "search is too literal".
  it("is not literal: any of the words, endings and small words ignored, in the text or what was done, best matches first", async () => {
    expect(searchWords("What proposals did Bloom make for Vinu's cleaning?")).toEqual(["proposal", "bloom", "make", "vinu", "clean"]);
    expect(searchWords("texted declined cards")).toEqual(["text", "declin", "card"]);
    const chat = [
      row({ id: 50, body: "Vinu asked about Friday", createdAt: new Date(NOW - 1000) }),
      row({ id: 51, authorName: "Bloom", body: "Here you go", threadParentId: 50, createdAt: new Date(NOW - 5000),
        metadata: JSON.stringify({ mayaActions: [{ tool: "make_proposal", ok: true, summary: "Made a proposal for Vinu Example" }] }) }),
      row({ id: 52, body: "Nothing to do with it", createdAt: new Date(NOW - 500) }),
    ];
    const db = queuedDb([chat, []]);
    const result = await searchBoardHistory(db, "sales", { query: "Vinu proposals" }, NOW) as { results: string[] };
    expect(result.results).toHaveLength(2);
    expect(result.results[0]).toContain('Bloom · in the thread "Vinu asked about Friday": Here you go · did: Made a proposal for Vinu Example');
    expect(result.results[1]).toContain("Vinu asked about Friday");
  });
  it("gives every match (owner, 2026-12-27: \"Remove the caps that hide data\"): 60 in, 60 out; an answer too long to read says so", async () => {
    const chat = Array.from({ length: 60 }, (_, i) => row({ id: 100 + i, body: `Message ${i}`, createdAt: new Date(NOW - i * 60_000) }));
    const result = await searchBoardHistory(queuedDb([chat, []]), "sales", {}, NOW) as { results: string[]; total: number; note?: string };
    expect(result.results).toHaveLength(60);
    expect(result.total).toBe(60);
    expect(result.note).toBeUndefined();
    const long = Array.from({ length: 2000 }, (_, i) => row({ id: 1000 + i, body: `${i} ${"x".repeat(270)}`, createdAt: new Date(NOW - i * 60_000) }));
    const capped = await searchBoardHistory(queuedDb([long, []]), "sales", {}, NOW) as { results: string[]; total: number; note?: string };
    expect(capped.total).toBe(2000);
    expect(capped.results.length).toBeLessThan(2000);
    expect(capped.results.join("\n").length).toBeLessThanOrEqual(HISTORY_MAX_CHARS);
    expect(capped.note).toBe(`Showing the first ${capped.results.length} of 2000 found (all of them don't fit in one answer); narrow it down with words, a person or dates for the rest.`);
  });
  it("checks dates", async () => {
    expect(await searchBoardHistory(noDb, "sales", { from: "Dec 1" }, NOW)).toEqual({ error: "Give dates as YYYY-MM-DD." });
    expect(await searchBoardHistory(noDb, "sales", { from: "2026-12-10", to: "2026-12-01" }, NOW)).toEqual({ error: "The last day is before the first day." });
    expect(easternMidnightMs("2026-12-21")).toBe(Date.parse("2026-12-21T05:00:00Z"));
    expect(easternMidnightMs("2026-07-01")).toBe(Date.parse("2026-07-01T04:00:00Z"));
  });
  it("a board teammate only searches their own board; Maya can search any board", async () => {
    const db = queuedDb([[], []]);
    const rafael = await toolsOn("sales", db);
    expect(await rafael.run("board_history", { board: "Payments" })).toEqual({ output: { results: [], total: 0, board: "sales" } });
    const maya = await toolsOn("command", queuedDb([[], []]));
    expect(await maya.run("board_history", { board: "Payments" })).toEqual({ output: { results: [], total: 0, board: "payments" } });
    expect((await maya.run("board_history", { board: "Nowhere" })).output).toEqual({ error: expect.stringContaining('There\'s no board called "Nowhere"') });
  });
});
