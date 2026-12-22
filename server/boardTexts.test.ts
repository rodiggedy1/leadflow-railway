// Texts on the boards (owner-approved 2026-12-22, "Approve board texts"): waiting strip, texts dock (T) and quick find
// (⌘K / Ctrl K) on every board. Display only: replies go through the existing Command Chat reply drawer.
// Offline: a small fake database, invented names and 555 numbers only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { beforeEach, describe, expect, it } from "vitest";
import { boardsForPhones, resetBoardRoutingForTests, type BoardRow } from "./boardRouting";
import {
  AMBER_AFTER_MS, CAUGHT_UP_SHOW_MS, RED_AFTER_MS, STRIP_WINDOW_MS, agoLabel, deepResultConversation, groupTexts, highlightParts, inScope,
  isDockKey, isFindKey, isWaiting, lastReplyAt, matchesText, newlyWaiting, phoneTen, stripMode, stripPeople, textName, waitLabel, waitTone,
  type BoardTextConversation,
} from "../client/src/baseboard/boardTextsModel";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const dialect = new MySqlDialect();
const text = (query: unknown) => dialect.sqlToQuery(query as any);

const NOW = Date.UTC(2026, 11, 22, 15, 0, 0); // 10 AM Eastern
const MIN = 60_000;

const convo = (id: number, over: Partial<BoardTextConversation> = {}): BoardTextConversation => ({
  id, leadName: `Customer ${id}`, leadPhone: `(555) 555-01${String(id).padStart(2, "0")}`, lastMessageText: `Text ${id}`,
  lastMsgTs: NOW - id * MIN, lastMessageTs: null, hasUnanswered: false, aiSummary: null, personType: "customer", teamName: null, ...over,
});

describe("waiting rules", () => {
  it("a customer who texted last is waiting; team texts never count as waiting customers", () => {
    expect(isWaiting(convo(1, { hasUnanswered: true }))).toBe(true);
    expect(isWaiting(convo(1, { hasUnanswered: false }))).toBe(false);
    expect(isWaiting(convo(1, { hasUnanswered: true, personType: "team" }))).toBe(false);
  });

  it("timers: green under 5 minutes, amber from 5, red from 15", () => {
    expect(waitTone(0)).toBe("fresh");
    expect(waitTone(AMBER_AFTER_MS - 1)).toBe("fresh");
    expect(waitTone(AMBER_AFTER_MS)).toBe("amber");
    expect(waitTone(RED_AFTER_MS - 1)).toBe("amber");
    expect(waitTone(RED_AFTER_MS)).toBe("red");
    expect(AMBER_AFTER_MS).toBe(5 * MIN);
    expect(RED_AFTER_MS).toBe(15 * MIN);
  });

  it("short labels", () => {
    expect(waitLabel(20_000)).toBe("now");
    expect(waitLabel(4 * MIN)).toBe("4m");
    expect(waitLabel(65 * MIN)).toBe("1h 5m");
    expect(waitLabel(120 * MIN)).toBe("2h");
    expect(waitLabel(50 * 60 * MIN)).toBe("2d");
    expect(agoLabel(10_000)).toBe("just now");
    expect(agoLabel(4 * MIN)).toBe("4 min ago");
    expect(agoLabel(3 * 60 * MIN)).toBe("3 hr ago");
    expect(agoLabel(30 * 60 * MIN)).toBe("yesterday");
  });

  it("groups: waiting longest first, team, and all newest first", () => {
    const list = [convo(2, { hasUnanswered: true }), convo(9, { hasUnanswered: true }), convo(4, { personType: "team", teamName: "Team Rosa" }), convo(1)];
    const groups = groupTexts(list);
    expect(groups.waiting.map((c) => c.id)).toEqual([9, 2]);
    expect(groups.team.map((c) => c.id)).toEqual([4]);
    expect(groups.all.map((c) => c.id)).toEqual([1, 2, 4, 9]);
    expect(textName(list[2])).toBe("Team Rosa");
  });

  it("the strip shows only people waiting from the last day; older ones stay in the dock's Waiting list", () => {
    const fresh = convo(1, { hasUnanswered: true, lastMsgTs: NOW - 30 * MIN });
    const old = convo(2, { hasUnanswered: true, lastMsgTs: NOW - STRIP_WINDOW_MS - MIN });
    expect(stripPeople([fresh, old], NOW).map((c) => c.id)).toEqual([1]);
    expect(groupTexts([fresh, old]).waiting.map((c) => c.id)).toEqual([2, 1]);
  });
});

describe("cool when nobody is waiting", () => {
  it("full strip while someone waits; 'All caught up' for a few seconds; then a quiet check", () => {
    expect(stripMode(2, null, NOW)).toBe("waiting");
    expect(stripMode(2, NOW, NOW)).toBe("waiting");
    expect(stripMode(0, NOW, NOW + 1_000)).toBe("caught-up");
    expect(stripMode(0, NOW, NOW + CAUGHT_UP_SHOW_MS)).toBe("quiet");
    expect(stripMode(0, null, NOW)).toBe("quiet");
  });

  it("last reply time comes from the newest conversation that is not waiting", () => {
    expect(lastReplyAt([convo(3), convo(1, { hasUnanswered: true }), convo(5)])).toBe(NOW - 3 * MIN);
    expect(lastReplyAt([convo(1, { hasUnanswered: true })])).toBeNull();
  });

  it("only someone who newly starts waiting gets a pulse (nobody on first load)", () => {
    expect(newlyWaiting(null, [convo(1)])).toEqual([]);
    expect(newlyWaiting(new Set([1]), [convo(1), convo(2)])).toEqual([2]);
    expect(newlyWaiting(new Set([1, 2]), [convo(1)])).toEqual([]);
  });
});

describe("search", () => {
  const lucia = convo(7, { leadName: "Lucía Gómez", leadPhone: "+1 (555) 555-0177", lastMessageText: "¿Pueden traer productos sin perfume?", aiSummary: "Asks for fragrance-free products (allergy)." });
  it("matches names, any digits of the number, the latest text and its summary", () => {
    expect(matchesText(lucia, "lucía")).toBe(true);
    expect(matchesText(lucia, "0177")).toBe(true);
    expect(matchesText(lucia, "555-0177")).toBe(true);
    expect(matchesText(lucia, "perfume")).toBe(true);
    expect(matchesText(lucia, "ALLERGY")).toBe(true);
    expect(matchesText(lucia, "refund")).toBe(false);
    expect(matchesText(lucia, "")).toBe(true);
  });
  it("highlights the match", () => {
    expect(highlightParts("Charged twice for Friday", "twice")).toEqual(["Charged ", "twice", " for Friday"]);
    expect(highlightParts("Charged twice", "nope")).toBeNull();
  });
  it("a past-text result opens in the reply drawer as a plain (not waiting) conversation", () => {
    const shaped = deepResultConversation({ id: 44, leadPhone: "+15555550144", leadName: "Dana Reyes", lastMessageText: "Thanks!", lastMessageTs: NOW, leadSource: "cs-inbound", csQueue: "Teams" });
    expect(shaped).toMatchObject({ id: 44, leadPhone: "+15555550144", hasUnanswered: false, personType: "team", lastMsgTs: NOW });
  });
});

describe("This board / All boards", () => {
  it("keeps only this board's texts once the board lookup answers; shows none while unknown", () => {
    const sales = convo(1, { leadPhone: "555-555-0101" });
    const schedule = convo(2, { leadPhone: "555-555-0102" });
    const boards = { "5555550101": "sales", "5555550102": "schedule" };
    expect(inScope(sales, "board", "sales", boards)).toBe(true);
    expect(inScope(schedule, "board", "sales", boards)).toBe(false);
    expect(inScope(schedule, "board", "sales", null)).toBe(false);
    expect(inScope(schedule, "all", "sales", null)).toBe(true);
    expect(phoneTen("+1 (555) 555-0102")).toBe("5555550102");
    expect(phoneTen("12345")).toBeNull();
  });
});

describe("keys", () => {
  it("T opens the dock only when not typing and without modifiers; ⌘K / Ctrl K opens quick find", () => {
    const key = (k: string, over: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) => ({ key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...over });
    expect(isDockKey(key("t"), false)).toBe(true);
    expect(isDockKey(key("T"), false)).toBe(true);
    expect(isDockKey(key("t"), true)).toBe(false);
    expect(isDockKey(key("t", { metaKey: true }), false)).toBe(false);
    expect(isFindKey(key("k", { metaKey: true }))).toBe(true);
    expect(isFindKey(key("k", { ctrlKey: true }))).toBe(true);
    expect(isFindKey(key("k"))).toBe(false);
    expect(isFindKey(key("k", { metaKey: true, shiftKey: true }))).toBe(false);
  });
});

// ── Server: read-only board lookup ───────────────────────────────────────────────────────────
const row = (over: Partial<BoardRow>): BoardRow => ({
  conversationKey: "phone:+15555550101", board: "sales", decidedBy: "ai", reason: null, lastItemAtMs: NOW - 10 * MIN,
  escalatedAtMs: null, escalatedBy: null, escalationReason: null, resolvedAtMs: null, resolvedBy: null, ...over,
});

function fakeDb(state: { boards: BoardRow[]; todayJobs?: Array<{ customerPhone: string | null; customerEmail: string | null; bookingId: number | null; teamId: number | null }> }) {
  const queries: string[] = [];
  return {
    queries,
    select: () => { throw new Error("no select expected"); },
    execute: async (query: unknown) => {
      const { sql, params } = text(query);
      queries.push(sql);
      const result = (rows: unknown[]) => [rows, []];
      if (/^\s*(INSERT|UPDATE|DELETE|REPLACE)/i.test(sql)) throw new Error(`write attempted: ${sql}`);
      if (sql.includes("FROM conversation_boards")) return result(state.boards.filter((b) => params.includes(b.conversationKey)));
      if (sql.includes("FROM leadflow_jobs") && sql.includes("jobDate")) { expect(params).toContain("2026-12-22"); return result(state.todayJobs ?? []); }
      if (sql.includes("FROM cleaner_profiles")) return result([]);
      throw new Error(`unexpected query: ${sql}`);
    },
  };
}

describe("textBoards lookup (read-only)", () => {
  beforeEach(() => resetBoardRoutingForTests());

  it("answers each number's board: saved board, Command Chat while escalated, Same day for today's cleanings, null when unknown", async () => {
    const db = fakeDb({
      boards: [
        row({ conversationKey: "phone:+15555550101", board: "sales" }),
        row({ conversationKey: "phone:+15555550102", board: "payments", escalatedAtMs: NOW - MIN, escalatedBy: "Jo" }),
        row({ conversationKey: "phone:+15555550103", board: "schedule" }),
      ],
      todayJobs: [{ customerPhone: "555-555-0103", customerEmail: null, bookingId: 1, teamId: null }],
    });
    const boards = await boardsForPhones(db, ["(555) 555-0101", "+15555550102", "555.555.0103", "555-555-0104", "not a phone"], NOW);
    expect(boards).toEqual({ "5555550101": "sales", "5555550102": "command", "5555550103": "same-day-operations", "5555550104": null });
  });

  it("never writes: no first board is saved, no escalation opened, nothing queued for sorting", async () => {
    const db = fakeDb({ boards: [] });
    await boardsForPhones(db, ["555-555-0199"], NOW);
    expect(db.queries.every((sql) => /^\s*SELECT/i.test(sql))).toBe(true);
    expect(await boardsForPhones(fakeDb({ boards: [] }), [], NOW)).toEqual({});
  });

  it("is a query (not a mutation) on the ops chat router, capped at 400 numbers", () => {
    const router = read("server/opsChatRouter.ts");
    const block = router.slice(router.indexOf("textBoards: opsChatProcedure"), router.indexOf("boardAgentLine: opsChatProcedure"));
    expect(block).toContain(".query(");
    expect(block).not.toContain(".mutation(");
    expect(block).toContain(".max(400)");
    const fn = read("server/boardRouting.ts");
    const body = fn.slice(fn.indexOf("export async function boardsForPhones"), fn.indexOf("async function openEscalation"));
    expect(body).not.toMatch(/INSERT|UPDATE|DELETE|queueSort|openEscalation|drainSortQueue/);
  });
});

// ── Page wiring: replies use the existing drawer; nothing new sends ───────────────────────────────
describe("wiring", () => {
  const component = read("client/src/baseboard/BoardTexts.tsx");
  const layout = read("client/src/baseboard/CommandBoardLayout.tsx");
  const page = read("client/src/pages/CommandChatExactLive.tsx");

  it("the board texts never send, save or change anything themselves", () => {
    expect(component).not.toMatch(/useMutation|sendSms|sendCustomerSms|\.mutate\(/);
    expect(component).toContain("trpc.opsChat.textBoards.useQuery");
    expect(component).toContain("trpc.leads.searchCsInbox.useQuery");
  });

  it("picking a text opens the same reply drawer as the SMS list", () => {
    const open = page.slice(page.indexOf("const openSmsFromBoardTexts"), page.indexOf("const openSmsDrawerFromLead"));
    expect(open).toContain("setSelectedSmsConversation(conversation as SmsInboxConversation)");
    expect(open).not.toMatch(/mutate|send/i);
    expect(page).toContain("texts={{ conversations: smsInbox, onOpen: openSmsFromBoardTexts, portraitFor: customerPortraitFor");
    expect(page).toContain("{selectedSmsConversation && <SmsConversationDrawer conversation={selectedSmsConversation}");
  });

  it("the strip sits under the board title and the dock/quick find in their own layer; the dock tab steps aside for side panels", () => {
    expect(layout).toContain("{props.texts ? texts.strip : null}");
    expect(layout).toContain('createPortal(<div className="bb-root bb-texts-layer">{texts.layer}</div>, document.body)');
    expect(layout).toContain("edgeHidden: tasksOpen || hasSidePanel || Boolean(props.texts?.drawerOpen)");
  });

  it("every texts style is scoped under .bb-root", () => {
    const css = read("client/src/baseboard/baseboard-texts.css").replace(/\/\*[\s\S]*?\*\//g, "");
    const heads = Array.from(css.matchAll(/([^{}]+)\{/g)).map((m) => m[1].trim()).filter((h) => !h.startsWith("@") && !/^(from|to|\d+%)/.test(h));
    const selectors = heads.flatMap((h) => h.split(",").map((s) => s.trim()));
    expect(selectors.length).toBeGreaterThan(40);
    expect(selectors.filter((s) => !s.startsWith(".bb-root"))).toEqual([]);
  });
});
