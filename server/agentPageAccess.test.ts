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
import { allowedHrChecks, boardPages, EVERY_BOARD_PAGES, HIRING_CHECKS, PAGES, pagesLine, PAYROLL_CHECKS, READ_TOOL_PAGES } from "./maya/pageAccess";
import { cardBoards, easternMidnightMs, recentActivityBlock, recentBoardActivity, searchBoardHistory, type MemoryRow } from "./maya/boardMemory";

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
  "complete_task", "add_note", "call_person", "set_reminder", "text_team", "plan_steps", "tick_step", "my_duties", "attach_document", "post_on_board"];

beforeEach(() => { vi.clearAllMocks(); });

describe("the access list (owner's table)", () => {
  it("every board reads Bookings, Customers, Inbox, Calls and Emails", () => {
    expect(EVERY_BOARD_PAGES).toEqual(["bookings", "customers", "inbox", "calls", "emails"]);
    for (const channel of ["command", ...Object.keys(BOARD_TEAM_ROSTER)]) {
      for (const page of EVERY_BOARD_PAGES) expect(boardPages(channel)).toContain(page);
    }
  });
  it("each board's extra pages, exactly as approved", () => {
    const extra = (channel: string) => boardPages(channel).filter((page) => !EVERY_BOARD_PAGES.includes(page));
    expect(boardPages("command")).toEqual([...PAGES]);
    expect(extra("sales")).toEqual(["leads", "metrics"]);
    expect(extra("renewals")).toEqual(["metrics", "schedule"]);
    expect(extra("payments")).toEqual(["payments", "payroll"]);
    expect(extra("schedule")).toEqual(["schedule"]);
    expect(extra("same-day-operations")).toEqual(["schedule"]);
    expect(extra("office")).toEqual(["schedule", "quality"]);
    expect(extra("outbound-sales")).toEqual(["payroll", "hiring", "team"]);
    expect(extra("announcements")).toEqual(["metrics", "schedule"]);
  });
  it("every board in the roster has an entry; an unknown board gets only the every-board pages", () => {
    for (const channel of Object.keys(BOARD_TEAM_ROSTER)) expect(boardPages(channel).length).toBeGreaterThan(EVERY_BOARD_PAGES.length);
    expect(boardPages("nowhere")).toEqual([...EVERY_BOARD_PAGES]);
  });
  it("hr_check: hiring checks on Hiring, payroll checks on Payroll", () => {
    expect(allowedHrChecks(boardPages("outbound-sales"))).toEqual([...HIRING_CHECKS, ...PAYROLL_CHECKS]);
    expect(allowedHrChecks(boardPages("payments"))).toEqual([...PAYROLL_CHECKS]);
    expect(allowedHrChecks(boardPages("sales"))).toEqual([]);
  });
  it("the instructions say which pages the board reads", () => {
    expect(pagesLine("command")).toBe("You can read every page in LeadFlow with your lookups.");
    expect(pagesLine("sales")).toContain("Bookings (Booking CRM), Customers, Inbox (texts), Calls, Emails, Leads, Metrics.");
    expect(read("server/maya/live.ts")).toContain("pagesLine(teammate.channel)");
  });
});

describe("each board's tool list", () => {
  it("Command Chat (Maya) has every read tool plus the new readers", async () => {
    const list = await names("command");
    for (const tool of [...Object.keys(READ_TOOL_PAGES), "hr_check", "board_history"]) expect(list).toContain(tool);
  });
  it("actions are the same on every board (no new limits on what agents can do)", async () => {
    const maya = (await names("command")).filter((tool) => ACTIONS.includes(tool));
    expect(maya).toEqual(ACTIONS);
    for (const channel of Object.keys(BOARD_TEAM_ROSTER)) expect((await names(channel)).filter((tool) => ACTIONS.includes(tool))).toEqual(maya);
  });
  it("every board keeps the lookups actions need and the customer, bookings and history readers", async () => {
    for (const channel of Object.keys(BOARD_TEAM_ROSTER)) {
      const list = await names(channel);
      for (const tool of ["find_customer", "read_customer", "upcoming_visits", "bookings_report", "board_history", "find_team", "find_team_member", "open_tasks", "get_price"]) {
        expect(list, `${channel} ${tool}`).toContain(tool);
      }
    }
  });
  it("Sales: leads and metrics, no schedule, payments, quality, hiring or payroll", async () => {
    const list = await names("sales");
    expect(list).toEqual(expect.arrayContaining(["sales_check", "metrics_report"]));
    for (const tool of ["schedule_for_day", "team_availability", "payments_check", "quality_check", "ratings", "hr_check"]) expect(list).not.toContain(tool);
  });
  it("Payments: payment checks and payroll checks only", async () => {
    const { definitions } = await toolsOn("payments");
    const list = definitions.map((tool) => tool.name);
    expect(list).toContain("payments_check");
    for (const tool of ["sales_check", "schedule_for_day", "quality_check", "metrics_report"]) expect(list).not.toContain(tool);
    const hr = definitions.find((tool) => tool.name === "hr_check")!;
    const schema = hr.input_schema as { properties: { checks: { items: { enum: string[] } } } };
    expect(schema.properties.checks.items.enum).toEqual([...PAYROLL_CHECKS]);
    expect(hr.description).toContain("only the payroll checks");
  });
  it("Human resources: all hiring and payroll checks; Quality control: ratings and quality; Same day: the schedule", async () => {
    const hr = (await toolsOn("outbound-sales")).definitions.find((tool) => tool.name === "hr_check")!;
    expect((hr.input_schema as { properties: { checks: { items: { enum: string[] } } } }).properties.checks.items.enum).toEqual([...HIRING_CHECKS, ...PAYROLL_CHECKS]);
    expect(await names("office")).toEqual(expect.arrayContaining(["quality_check", "ratings", "schedule_for_day", "team_availability"]));
    expect(await names("same-day-operations")).toEqual(expect.arrayContaining(["schedule_for_day", "team_availability"]));
    expect(await names("same-day-operations")).not.toContain("sales_check");
  });
});

describe("asking for a page the board doesn't have", () => {
  it("is answered plainly (not an action, nothing read)", async () => {
    const { run } = await toolsOn("sales");
    const result = await run("schedule_for_day", { date: "2026-12-22" });
    expect(result.action).toBeUndefined();
    expect((result.output as { error: string }).error).toMatch(/^Schedule and team availability isn't available on this board\. This board reads: .*Maya/);
  });
  it("Payments asking for hiring checks is refused; payroll checks run; no checks runs only the payroll ones", async () => {
    fakes.hr.mockResolvedValue({ ok: true });
    const { run } = await toolsOn("payments");
    expect((await run("hr_check", { checks: ["new_applications"] })).output).toEqual({ error: expect.stringContaining("isn't available on this board") });
    expect(fakes.hr).not.toHaveBeenCalled();
    await run("hr_check", { checks: ["pay_totals", "new_applications"] });
    expect(fakes.hr).toHaveBeenLastCalledWith(noDb, NOW, ["pay_totals"]);
    await run("hr_check", {});
    expect(fakes.hr).toHaveBeenLastCalledWith(noDb, NOW, [...PAYROLL_CHECKS]);
  });
  it("Human resources and Command Chat run hr_check unchanged (empty means all twelve)", async () => {
    fakes.hr.mockResolvedValue({ ok: true });
    await (await toolsOn("outbound-sales")).run("hr_check", {});
    expect(fakes.hr).toHaveBeenLastCalledWith(noDb, NOW, []);
    await (await toolsOn("command")).run("hr_check", { checks: ["zero_pay"] });
    expect(fakes.hr).toHaveBeenLastCalledWith(noDb, NOW, ["zero_pay"]);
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
    expect(block).toContain("[Recent activity on the Sales board (its main chat and cards from the last 3 days");
    expect(block).toContain("Jo Park: Who's calling Dana back?");
    expect(block).toContain("Rafael: I did, she's booked for Friday.");
    expect(block).toContain("Ops Bot · new lead card: New lead: Lee Moss");
    expect(block).not.toContain("2 stars from Ana"); // a never-sorted low rating is a Renewals card
    expect(block).not.toContain("already in the convo");
    expect(db.calls).toEqual(["select", "select", "boards", "today"]);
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
    expect(read("server/maya/live.ts")).toContain("boardContext: (message, teammate, rows) => recentBoardActivity(db, {");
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
