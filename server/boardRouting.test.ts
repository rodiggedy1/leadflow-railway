// Board routing (owner-approved 2026-12-18): "Command Chat must no longer function as the master inbox displaying every
// conversation ... Every incoming message should be classified and routed directly to the appropriate departmental board."
// Offline: a small fake database, a fake AI, invented names and numbers only (555 numbers, example.com addresses).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const aiAnswers: unknown[] = [];
const aiRequests: Array<Record<string, unknown>> = [];
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = {
      create: async (request: Record<string, unknown>) => {
        aiRequests.push(request);
        const answer = aiAnswers.shift();
        if (answer instanceof Error) throw answer;
        return { content: [{ type: "text", text: JSON.stringify(answer) }] };
      },
    };
  },
}));

import {
  BOARD_SORT_MODEL, CARD_BOARD_HINTS, CONVERSATION_KEY_PATTERN, SORTABLE_BOARDS, SORT_INSTRUCTIONS, SORT_SCHEMA, contactFromMetadata, displayBoard,
  emailKey, escalateConversation, escalationOpen, firstBoard, needsSorting, phoneKey, readSortAnswer, resetBoardRoutingForTests,
  resolveConversation, routeFeed, sameDayKeys, type BoardRow,
} from "./boardRouting";
import { boardUnreadCounts } from "./boardRooms";
import {
  SORTABLE_BOARD_KEYS, boardLabel, boardShowsMessage, escalatedByAi, escalationIntro, firstNameOf, nameFromMetadata, unsortedIntro, boardShowsTeamEvent, newestOfEachConversation, routeControl, routeRequest, type FeedRoutes,
} from "../client/src/baseboard/boardFeed";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const dialect = new MySqlDialect();
const text = (query: unknown) => dialect.sqlToQuery(query as any);

// 10 AM Eastern on 2026-12-18.
const NOW = Date.UTC(2026, 11, 18, 15, 0, 0);
const MIN = 60_000;

const row = (over: Partial<BoardRow> = {}): BoardRow => ({
  conversationKey: "phone:+15555550101", board: "sales", decidedBy: "ai", reason: null, lastItemAtMs: NOW - 10 * MIN,
  escalatedAtMs: null, escalatedBy: null, escalationReason: null, resolvedAtMs: null, resolvedBy: null, ...over,
});

beforeEach(() => { resetBoardRoutingForTests(); aiAnswers.length = 0; aiRequests.length = 0; delete process.env.ANTHROPIC_API_KEY; });
afterEach(() => { delete process.env.ANTHROPIC_API_KEY; });

describe("who a card is about", () => {
  it("reads US phone numbers and email addresses into one conversation key each", () => {
    expect(phoneKey("(555) 555-0101")).toBe("phone:+15555550101");
    expect(phoneKey("+1 555 555 0101")).toBe("phone:+15555550101");
    expect(phoneKey("15555550101")).toBe("phone:+15555550101");
    expect(phoneKey("555-0101")).toBeNull();
    expect(phoneKey(null)).toBeNull();
    expect(emailKey("Avery Stone <Avery@Example.com>")).toBe("email:avery@example.com");
    expect(emailKey("not an email")).toBeNull();
    expect(emailKey(`${"a".repeat(180)}@example.com`)).toBeNull();
    for (const key of ["phone:+15555550101", "email:avery@example.com"]) expect(CONVERSATION_KEY_PATTERN.test(key)).toBe(true);
    for (const key of ["phone:5555550101", "email:nope", "sales", "phone:+15555550101; DROP"]) expect(CONVERSATION_KEY_PATTERN.test(key)).toBe(false);
  });

  it("finds the person on a card's saved details, phone first, one or two levels deep", () => {
    expect(contactFromMetadata(JSON.stringify({ customerPhone: "555-555-0101", fromEmail: "a@example.com" })).key).toBe("phone:+15555550101");
    expect(contactFromMetadata(JSON.stringify({ email: { fromEmail: "Jordan <jordan@example.com>", threadId: "t-1" } }))).toEqual({
      key: "email:jordan@example.com", vapiCallId: null, emailThreadId: "t-1", sessionId: null,
    });
    expect(contactFromMetadata(JSON.stringify({ vapiCallId: "call-9", sessionId: 42 }))).toEqual({ key: null, vapiCallId: "call-9", emailThreadId: null, sessionId: 42 });
    // Our own mailbox is never the person.
    expect(contactFromMetadata(JSON.stringify({ mailboxEmail: "office@example.com" })).key).toBeNull();
    expect(contactFromMetadata("not json").key).toBeNull();
    expect(contactFromMetadata(null).key).toBeNull();
  });
});

describe("which board a conversation is on", () => {
  it("an open escalation shows in Command Chat; resolving returns it to its own board", () => {
    expect(escalationOpen(row())).toBe(false);
    expect(escalationOpen(row({ escalatedAtMs: NOW }))).toBe(true);
    expect(escalationOpen(row({ escalatedAtMs: NOW - MIN, resolvedAtMs: NOW }))).toBe(false);
    expect(escalationOpen(row({ escalatedAtMs: NOW, resolvedAtMs: NOW - MIN }))).toBe(true);
    expect(displayBoard(row({ board: "payments", escalatedAtMs: NOW }), false, "schedule")).toBe("command");
    expect(displayBoard(row({ board: "payments", escalatedAtMs: NOW - MIN, resolvedAtMs: NOW }), false, "schedule")).toBe("payments");
  });

  it("today's appointments put a conversation on Same day operations (unless escalated); otherwise its saved board", () => {
    expect(displayBoard(row({ board: "sales" }), true, "schedule")).toBe("same-day-operations");
    expect(displayBoard(row({ board: "sales", escalatedAtMs: NOW }), true, "schedule")).toBe("command");
    expect(displayBoard(row({ board: "command" }), false, "schedule")).toBe("command");
    expect(displayBoard(row({ board: "nonsense" }), false, "schedule")).toBe("schedule");
    expect(displayBoard(null, false, "sales")).toBe("sales");
  });

  it("a brand-new conversation gets a first board at once: cleaners to Schedule, then the card's kind, new people to Sales", () => {
    expect(firstBoard({ isCleaner: true, isCustomer: false, hint: "payments" }).board).toBe("schedule");
    expect(firstBoard({ isCleaner: false, isCustomer: true, hint: "payments" }).board).toBe("payments");
    expect(firstBoard({ isCleaner: false, isCustomer: false, hint: "command" }).board).toBe("sales");
    expect(firstBoard({ isCleaner: false, isCustomer: true, hint: null }).board).toBe("schedule");
  });

  it("is sorted again only when it has something newer, or only had a first guess", () => {
    expect(needsSorting(null, NOW)).toBe(true);
    expect(needsSorting(row({ decidedBy: "ai", lastItemAtMs: NOW }), NOW)).toBe(false);
    expect(needsSorting(row({ decidedBy: "staff", lastItemAtMs: NOW }), NOW)).toBe(false);
    expect(needsSorting(row({ decidedBy: "ai", lastItemAtMs: NOW - MIN }), NOW)).toBe(true);
    expect(needsSorting(row({ decidedBy: "rules", lastItemAtMs: NOW }), NOW)).toBe(true);
  });

  it("Same day operations: customers with an appointment today and cleaners whose team is on one (each visit's own team)", () => {
    const jobs = [
      { customerPhone: "555-555-0101", customerEmail: "avery@example.com", bookingId: null, teamId: 7 }, // imported: Launch27 team 7
      { customerPhone: "555-555-0102", customerEmail: null, bookingId: 31, teamId: 3 }, // LeadFlow visit: scheduling team 3
      { customerPhone: "555-555-0103", customerEmail: null, bookingId: 32, teamId: null }, // Unassigned: nobody's
    ];
    const cleaners = [
      { phone: "555-555-0201", launch27TeamId: 7, schedulingTeamId: 99 },
      { phone: "555-555-0202", launch27TeamId: 8, schedulingTeamId: 3 },
      { phone: "555-555-0203", launch27TeamId: 3, schedulingTeamId: 4 }, // Launch27 team 3 is not scheduling team 3
      { phone: null, launch27TeamId: 7, schedulingTeamId: 7 },
    ];
    expect(Array.from(sameDayKeys(jobs, cleaners)).sort()).toEqual([
      "email:avery@example.com", "phone:+15555550101", "phone:+15555550102", "phone:+15555550103", "phone:+15555550201", "phone:+15555550202",
    ]);
  });

  it("card kinds point at the owner's boards; management and system-health cards stay in Command Chat", () => {
    expect(CARD_BOARD_HINTS.new_lead).toBe("sales");
    expect(CARD_BOARD_HINTS.payment_recovery).toBe("payments");
    expect(CARD_BOARD_HINTS.cleaner_status).toBe("same-day-operations");
    expect(CARD_BOARD_HINTS.kudos_card).toBe("announcements");
    // Office became Quality control (owner-approved 2026-12-20): sync notices go to Command Chat. Outbound Sales became
    // Human resources (owner-approved 2026-12-20, "with cards"): job applications go there.
    expect(CARD_BOARD_HINTS.new_application).toBe("outbound-sales");
    expect(CARD_BOARD_HINTS.sync_ok).toBe("command");
    expect(Object.values(CARD_BOARD_HINTS)).not.toContain("office");
  });

  it("the sorter sends quality issues to Quality control (owner-approved 2026-12-20); the other boards' rules are unchanged", () => {
    const office = SORT_INSTRUCTIONS.split("\n").find((line) => line.startsWith("- office"))!;
    for (const topic of ["complaints", "missed areas", "reclean", "low ratings", "specific cleaning team", "damage"]) expect(office, topic).toContain(topic);
    expect(office).not.toMatch(/hiring|applicant/);
    const hr = SORT_INSTRUCTIONS.split("\n").find((line) => line.startsWith("- outbound-sales"))!;
    for (const topic of ["Human resources", "job applicants", "hiring", "payroll", "pay questions"]) expect(hr, topic).toContain(topic);
    expect(SORT_INSTRUCTIONS).toContain("- renewals: an existing customer stopping, pausing or cancelling their regular service");
    expect(SORT_INSTRUCTIONS).toContain("- payments: charges, cards, invoices, receipts, refunds, billing.");
    expect(SORT_INSTRUCTIONS).toContain("Today's appointments are handled elsewhere automatically");
    for (const kind of ["issue", "unanswered_alarm", "cron_error", "gmail_reauth_required"]) expect(CARD_BOARD_HINTS[kind], kind).toBe("command");
  });
});

// ── A small fake database ─────────────────────────────────────────────────────────────────────────────────────────────
type Card = { id: number; quickAction: string | null; metadata: string | null; sessionId: number | null; authorName: string; authorRole: string; body: string; createdAt: Date };
function fakeDb(state: {
  cards?: Card[];
  boards?: BoardRow[];
  sessions?: Array<{ id: number; leadPhone: string; messageHistory?: string }>;
  calls?: Array<{ vapiCallId: string; callerPhone: string }>;
  threads?: Array<{ threadId: string; senderEmail: string }>;
  todayJobs?: Array<{ customerPhone: string | null; customerEmail: string | null; bookingId: number | null; teamId: number | null }>;
  cleaners?: Array<{ phone: string; launch27TeamId: number | null; schedulingTeamId: number | null }>;
  customers?: string[];
}) {
  const writes: Array<{ sql: string; params: unknown[] }> = [];
  const boards = new Map((state.boards ?? []).map((board) => [board.conversationKey, { ...board }]));
  const db = {
    writes,
    boards,
    select: () => ({ from: () => ({ where: async () => state.cards ?? [] }) }),
    execute: async (query: unknown) => {
      const { sql, params } = text(query);
      const result = (rows: unknown[]) => [rows, []];
      if (sql.startsWith("INSERT") || sql.startsWith("UPDATE")) {
        writes.push({ sql, params });
        if (sql.startsWith("INSERT INTO conversation_boards") && sql.includes("'rules'")) {
          for (let index = 0; index < params.length; index += 6) {
            const [key, board, reason, lastItemAtMs] = params.slice(index, index + 4) as [string, string, string, number];
            if (!boards.has(key)) boards.set(key, row({ conversationKey: key, board, decidedBy: "rules", reason, lastItemAtMs }));
          }
        }
        return result([]);
      }
      if (sql.includes("FROM conversation_sessions WHERE id IN")) return result((state.sessions ?? []).filter((s) => params.includes(s.id)));
      if (sql.includes("FROM conversation_sessions WHERE leadPhone IN")) return result((state.sessions ?? []).filter((s) => params.includes(s.leadPhone)));
      if (sql.includes("FROM voice_calls")) return result((state.calls ?? []).filter((c) => params.includes(c.vapiCallId)));
      if (sql.includes("FROM gmail_thread_meta")) return result((state.threads ?? []).filter((t) => params.includes(t.threadId)));
      if (sql.includes("FROM conversation_boards")) return result(Array.from(boards.values()).filter((b) => params.includes(b.conversationKey)));
      if (sql.includes("FROM leadflow_jobs") && sql.includes("jobDate")) { expect(params).toContain("2026-12-18"); return result(state.todayJobs ?? []); }
      if (sql.includes("FROM cleaner_profiles")) return result(state.cleaners ?? []);
      if (sql.includes("SELECT DISTINCT RIGHT(")) return result((state.customers ?? []).filter((k) => k.startsWith("phone:") && params.includes(k.slice(-10))).map((k) => ({ ten: k.slice(-10) })));
      if (sql.includes("SELECT DISTINCT LOWER(customerEmail)")) return result((state.customers ?? []).filter((k) => k.startsWith("email:") && params.includes(k.slice(6))).map((k) => ({ email: k.slice(6) })));
      throw new Error(`unexpected query: ${sql}`);
    },
  };
  return db;
}
const card = (id: number, over: Partial<Card> = {}): Card => ({
  id, quickAction: null, metadata: null, sessionId: null, authorName: "Ops Bot", authorRole: "system", body: `Card ${id}`, createdAt: new Date(NOW - (100 - id) * MIN), ...over,
});

describe("routing the feed", () => {
  it("returns saved boards at once, saves a first board for new people, and never changes a message", async () => {
    const db = fakeDb({
      cards: [
        card(1, { quickAction: "new_lead", metadata: JSON.stringify({ leadPhone: "555-555-0101" }) }), // new person → Sales
        card(2, { quickAction: "payment_recovery", metadata: JSON.stringify({ customerPhone: "555-555-0102" }) }), // saved: Renewals
        card(3, { quickAction: null, authorName: "Avery Stone", authorRole: "office", body: "Staff note" }), // staff message
        card(4, { quickAction: "cron_error", body: "A job failed" }), // system card, nobody on it
        card(5, { quickAction: "weekly_schedule", body: "Schedule posted" }), // nobody on it, schedule kind
        card(6, { sessionId: 70 }), // a text conversation (session) → its phone
        card(7, { metadata: JSON.stringify({ vapiCallId: "call-1" }) }), // an AI call → caller
        card(8, { metadata: JSON.stringify({ threadId: "t-1" }) }), // an email thread → sender
      ],
      boards: [row({ conversationKey: "phone:+15555550102", board: "renewals", decidedBy: "ai", lastItemAtMs: NOW })],
      sessions: [{ id: 70, leadPhone: "+15555550103" }, { id: 71, leadPhone: "+15555550201" }],
      calls: [{ vapiCallId: "call-1", callerPhone: "555-555-0104" }],
      threads: [{ threadId: "t-1", senderEmail: "Jordan Lake <jordan@example.com>" }],
      customers: ["phone:+15555550103"],
      cleaners: [{ phone: "+15555550201", launch27TeamId: 5, schedulingTeamId: 6 }],
    });
    const { refs } = await routeFeed(db, { messageIds: [1, 2, 3, 4, 5, 6, 7, 8], teamSessionIds: [71, 72] }, NOW);
    expect(refs["m:1"]).toMatchObject({ board: "sales", key: "phone:+15555550101", escalation: null, unsorted: false });
    // A declined payment shows on Payments (owner, 2026-12-20); the conversation's saved board stays Renewals (checked below).
    expect(refs["m:2"]).toMatchObject({ board: "payments", key: "phone:+15555550102" });
    expect(refs["m:3"]).toEqual({ board: "command", key: null, escalation: null, unsorted: false });
    expect(refs["m:4"]).toEqual({ board: "command", key: null, escalation: null, unsorted: false });
    expect(refs["m:5"]).toEqual({ board: "schedule", key: null, escalation: null, unsorted: false });
    expect(refs["m:6"]).toMatchObject({ board: "schedule", key: "phone:+15555550103" }); // existing customer
    expect(refs["m:7"]).toMatchObject({ board: "sales", key: "phone:+15555550104" });
    expect(refs["m:8"]).toMatchObject({ board: "sales", key: "email:jordan@example.com" });
    expect(refs["s:71"]).toMatchObject({ board: "schedule", key: "phone:+15555550201" }); // a cleaner
    expect(refs["s:72"]).toEqual({ board: "schedule", key: null, escalation: null, unsorted: false });
    // Only the routing table is written: one batch of first boards for the five new people.
    expect(db.writes.every((write) => /conversation_boards/.test(write.sql))).toBe(true);
    expect(db.writes.filter((write) => write.sql.startsWith("INSERT"))).toHaveLength(1);
    expect(db.writes[0]!.sql).toContain("ON DUPLICATE KEY UPDATE id = id");
    expect(db.boards.get("phone:+15555550102")!.board).toBe("renewals");
  });

  it("does not sort anything without an AI key, and sorts nothing unchanged", async () => {
    process.env.ANTHROPIC_API_KEY = "test-key-not-real";
    const db = fakeDb({
      cards: [card(10, { metadata: JSON.stringify({ customerPhone: "555-555-0105" }), createdAt: new Date(NOW - MIN) })],
      boards: [row({ conversationKey: "phone:+15555550105", board: "payments", decidedBy: "ai", lastItemAtMs: NOW - MIN })],
    });
    await routeFeed(db, { messageIds: [10], teamSessionIds: [] }, NOW);
    await new Promise((done) => setTimeout(done, 10));
    expect(aiRequests).toHaveLength(0);
    delete process.env.ANTHROPIC_API_KEY;
    const db2 = fakeDb({ cards: [card(11, { metadata: JSON.stringify({ customerPhone: "555-555-0106" }) })] });
    await routeFeed(db2, { messageIds: [11], teamSessionIds: [] }, NOW);
    await new Promise((done) => setTimeout(done, 10));
    expect(aiRequests).toHaveLength(0);
  });

  it("today's appointments move a conversation to Same day operations with no new message; an escalation card opens an escalation", async () => {
    const db = fakeDb({
      cards: [
        card(20, { metadata: JSON.stringify({ customerPhone: "555-555-0107" }) }),
        card(21, { quickAction: "unanswered_alarm", body: "Nobody answered Avery", metadata: JSON.stringify({ customerPhone: "555-555-0108" }) }),
      ],
      boards: [
        row({ conversationKey: "phone:+15555550107", board: "sales", decidedBy: "ai", lastItemAtMs: NOW }),
        row({ conversationKey: "phone:+15555550108", board: "payments", decidedBy: "ai", lastItemAtMs: NOW }),
      ],
      todayJobs: [{ customerPhone: "(555) 555-0107", customerEmail: null, bookingId: 40, teamId: null }],
    });
    const { refs } = await routeFeed(db, { messageIds: [20, 21], teamSessionIds: [] }, NOW);
    expect(refs["m:20"]!.board).toBe("same-day-operations");
    expect(refs["m:21"]).toMatchObject({ board: "command", escalation: { by: "Ops Bot", reason: "Nobody answered Avery" } });
    const escalate = db.writes.find((write) => write.sql.startsWith("UPDATE conversation_boards SET escalatedAtMs"));
    expect(escalate?.sql).toContain("(resolvedAtMs IS NULL OR resolvedAtMs < ?) AND (escalatedAtMs IS NULL OR escalatedAtMs < ?)");
    // The departmental board is kept during the escalation.
    expect(db.writes.some((write) => /SET board/.test(write.sql))).toBe(false);
  });

  it("a resolved escalation does not come back for the same old card", async () => {
    const at = NOW - 79 * MIN; // card 21's time
    const db = fakeDb({
      cards: [card(21, { quickAction: "unanswered_alarm", metadata: JSON.stringify({ customerPhone: "555-555-0108" }) })],
      boards: [row({ conversationKey: "phone:+15555550108", board: "payments", lastItemAtMs: NOW, escalatedAtMs: at, resolvedAtMs: at + MIN })],
    });
    const { refs } = await routeFeed(db, { messageIds: [21], teamSessionIds: [] }, NOW);
    expect(refs["m:21"]!.board).toBe("payments");
    expect(db.writes).toHaveLength(0);
  });

  it("the AI sorts after the answer: confident → its board; unsure → Command Chat (not sorted); management → escalation", async () => {
    process.env.ANTHROPIC_API_KEY = "test-key-not-real";
    aiAnswers.push(
      { board: "payments", confident: true, needsManagement: false, reason: "Asking about a charge" },
      { board: "sales", confident: false, needsManagement: true, reason: "Threatens a chargeback" },
    );
    const db = fakeDb({
      cards: [
        card(30, { metadata: JSON.stringify({ customerPhone: "555-555-0109" }) }),
        card(31, { metadata: JSON.stringify({ customerPhone: "555-555-0110" }) }),
      ],
      sessions: [{ id: 80, leadPhone: "+15555550109", messageHistory: JSON.stringify([{ role: "user", content: "Why was I charged twice?", ts: NOW - 5 * MIN }]) }],
    });
    const started = Date.now();
    await routeFeed(db, { messageIds: [30, 31], teamSessionIds: [] }, NOW);
    expect(Date.now() - started).toBeLessThan(1_000);
    await vi.waitFor(() => expect(db.writes.filter((write) => write.sql.includes("decidedBy = 'ai'"))).toHaveLength(2));
    expect(aiRequests).toHaveLength(2);
    expect(aiRequests[0]).toMatchObject({ model: BOARD_SORT_MODEL, output_config: { format: { type: "json_schema", schema: SORT_SCHEMA } } });
    expect(String((aiRequests[0]!.messages as Array<{ content: string }>)[0]!.content)).toContain("Them: Why was I charged twice?");
    const sorted = db.writes.filter((write) => write.sql.includes("decidedBy = 'ai'"));
    expect(sorted[0]!.sql).toContain("(lastItemAtMs < ? OR (lastItemAtMs = ? AND decidedBy = 'rules'))");
    expect(sorted.map((write) => write.params[0])).toEqual(["payments", "command"]);
    expect(sorted[1]!.params[1]).toBe("AI not sure: Threatens a chargeback");
    await vi.waitFor(() => expect(db.writes.some((write) => write.sql.startsWith("UPDATE conversation_boards SET escalatedAtMs") && write.params.includes("AI"))).toBe(true));
  });

  it("keeps the current board when the AI fails, and waits before trying that conversation again", async () => {
    process.env.ANTHROPIC_API_KEY = "test-key-not-real";
    aiAnswers.push(new Error("offline"));
    const db = fakeDb({ cards: [card(40, { metadata: JSON.stringify({ customerPhone: "555-555-0111" }) })] });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await routeFeed(db, { messageIds: [40], teamSessionIds: [] }, NOW);
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    await routeFeed(db, { messageIds: [40], teamSessionIds: [] }, NOW);
    await new Promise((done) => setTimeout(done, 10));
    expect(aiRequests).toHaveLength(1);
    expect(db.writes.some((write) => write.sql.includes("decidedBy = 'ai'"))).toBe(false);
    warn.mockRestore();
  });

  it("reads the AI's answer strictly", () => {
    expect(readSortAnswer({ board: "office", confident: true, needsManagement: false, reason: " Applicant " })).toEqual({ board: "office", needsManagement: false, reason: "Applicant" });
    expect(readSortAnswer({ board: "office", confident: false, needsManagement: false, reason: "?" })!.board).toBeNull();
    expect(readSortAnswer({ board: "command", confident: true, needsManagement: false, reason: "" })!.board).toBeNull();
    expect(readSortAnswer({ board: "office" })).toBeNull();
    expect(readSortAnswer("office")).toBeNull();
  });
});

describe("escalate and resolve", () => {
  it("escalating keeps the board and records who and why", async () => {
    const db = fakeDb({});
    await escalateConversation(db, "phone:+15555550112", "Avery Stone", "Customer wants the owner", NOW);
    expect(db.writes[0]!.sql).toContain("ON DUPLICATE KEY UPDATE id = id");
    expect(db.writes[1]!.sql.replace(/\s+/g, " ")).toContain("SET escalatedAtMs = ?, escalatedBy = ?, escalationReason = ?, resolvedAtMs = NULL");
    expect(db.writes[1]!.sql).not.toContain("board =");
    expect(db.writes[1]!.params).toEqual([NOW, "Avery Stone", "Customer wants the owner", NOW, "phone:+15555550112"]);
    await expect(escalateConversation(db, "sales", "Avery Stone", "x", NOW)).rejects.toThrow("BAD_CONVERSATION_KEY");
  });

  it("resolving closes the escalation and returns it to its board; an unsorted one is given the chosen board", async () => {
    const db = fakeDb({});
    await resolveConversation(db, "phone:+15555550112", "Jordan Lake", null, NOW);
    expect(db.writes[0]!.sql).toContain("SET resolvedAtMs = ?, resolvedBy = ?");
    expect(db.writes[1]!.sql).toContain("AND board = ?");
    expect(db.writes[1]!.params).toContain("command");
    const db2 = fakeDb({});
    await resolveConversation(db2, "email:avery@example.com", "Jordan Lake", "office", NOW);
    expect(db2.writes[1]!.sql).toContain("SET board = ?, decidedBy = 'staff'");
    expect(db2.writes[1]!.params[0]).toBe("office");
  });
});

describe("sidebar numbers", () => {
  it("count Command Chat's cards on the board they are routed to", async () => {
    const reads = [{ channel: "command", lastReadMessageId: 100 }, { channel: "sales", lastReadMessageId: 100 }];
    const recent = [{ id: 103, createdAt: new Date(NOW - MIN) }, { id: 102, createdAt: new Date(NOW - 2 * MIN) }, { id: 101, createdAt: new Date(NOW - 3 * MIN) }];
    const cards = [
      card(101, { metadata: JSON.stringify({ customerPhone: "555-555-0113" }) }),
      card(102, { metadata: JSON.stringify({ customerPhone: "555-555-0114" }) }),
      card(103, { quickAction: null, authorName: "Avery Stone", authorRole: "office", body: "Hi team" }),
    ];
    const routing = fakeDb({ cards, boards: [row({ conversationKey: "phone:+15555550114", board: "payments", lastItemAtMs: NOW })] });
    let selects = 0;
    const db = {
      ...routing,
      select: () => {
        selects += 1;
        if (selects === 1) return { from: () => ({ where: async () => reads }) };
        // One read per counted channel: Command Chat and the boards (ten since Money Desk, 2026-12-25).
        if (selects <= 11) return { from: () => ({ where: () => ({ limit: async () => [] }) }) };
        if (selects === 12) return { from: () => ({ where: () => ({ orderBy: () => ({ limit: async () => recent }) }) }) };
        return routing.select();
      },
    };
    const identity = { key: "test@example.com", legacyKey: "test", agentId: 1, name: "Test Owner", names: ["Test Owner"], canModerate: true } as any;
    const counts = await boardUnreadCounts(db, identity, NOW);
    expect(counts.sales).toBe(1); // 101: a new person
    expect(counts.payments).toBe(1); // 102: saved on Payments (first visit: last day)
    expect(counts.command).toBe(1); // 103: a staff message
    expect(counts.office).toBe(0);
  });
});

describe("migration 0090 and the server", () => {
  it("adds one table, registered in the manifest with its checksum and postconditions", () => {
    const manifest = JSON.parse(read("server/versioned-migrations/manifest.json"));
    const ids = manifest.migrations.map((m: { id: string }) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("0090_create_conversation_boards");
    const entry = manifest.migrations.find((m: { id: string }) => m.id === "0090_create_conversation_boards");
    const sqlText = read(`server/versioned-migrations/${entry.sqlFile}`);
    expect(entry).toMatchObject({ mode: "create-table", replayMode: "verified-idempotent", sha256: createHash("sha256").update(sqlText).digest("hex") });
    expect(sqlText).toContain("CREATE TABLE IF NOT EXISTS `conversation_boards`");
    expect((sqlText.match(/CREATE TABLE/g) ?? []).length).toBe(1);
    expect(sqlText).not.toMatch(/\b(DROP|ALTER|DELETE|UPDATE|INSERT)\b/i);
    const post = JSON.parse(read(`server/versioned-migrations/${entry.postconditionsFile}`));
    expect(post.table).toBe("conversation_boards");
    for (const column of post.columns) expect(sqlText, column.name).toContain(`${column.name} `);
    expect(post.indexes.map((index: { name: string }) => index.name)).toEqual(["PRIMARY", "uq_cb_conversation", "idx_cb_board", "idx_cb_escalated"]);
  });

  it("adds three opsChat procedures with checked input; the production Command Chat page is unchanged", () => {
    const router = read("server/opsChatRouter.ts");
    expect(router).toContain("messageIds: z.array(z.number().int().positive()).max(600)");
    expect(router).toContain("teamSessionIds: z.array(z.number().int().positive()).max(300)");
    expect(router).toContain("key: z.string().regex(boardRouting.CONVERSATION_KEY_PATTERN).max(191), reason: z.string().trim().min(1).max(255)");
    expect(router).toContain("board: z.enum(boardRouting.SORTABLE_BOARDS).optional()");
    const chat = read("client/src/pages/CommandChatExactLive.tsx");
    // Filtering only happens with layout="board"; the full page passes no board and shows everything.
    expect(chat).toContain('const boardKey = layout === "board" ? (board ?? COMMAND_BOARD_KEY) : null;');
    expect(chat).toContain("() => boardKey ? unroutedVisibleRootMessages.filter(");
    expect(chat).toContain(": unroutedVisibleRootMessages,");
    expect(read("client/src/App.tsx")).toMatch(/path=\{?"\/admin\/command-chat"/);
  });

  it("no new scheduled job: the AI sort runs in the request's process after the answer", () => {
    const source = read("server/boardRouting.ts");
    expect(source).toContain("void drainSortQueue(db);");
    expect(read("server/internalCron.ts")).not.toContain("boardRouting");
  });
});

describe("board page filter (client)", () => {
  const routes: FeedRoutes = {
    "m:1": { board: "sales", key: "phone:+15555550101", escalation: null, unsorted: false },
    "m:2": { board: "command", key: "phone:+15555550102", escalation: { by: "AI", reason: "Wants a manager", atMs: NOW }, unsorted: false },
    "m:3": { board: "command", key: "phone:+15555550103", escalation: null, unsorted: true },
    "m:4": { board: "command", key: null, escalation: null, unsorted: false },
    "s:9": { board: "same-day-operations", key: "phone:+15555550201", escalation: null, unsorted: false },
  };
  const none = new Set<number>();

  it("uses the same sortable boards as the server, with the sidebar's names", () => {
    expect([...SORTABLE_BOARD_KEYS]).toEqual([...SORTABLE_BOARDS]);
    expect(boardLabel("outbound-sales")).toBe("Human resources");
  });

  it("shows each card only on its board; your sending message and the board's own chat always show", () => {
    expect(boardShowsMessage("sales", { id: 1, quickAction: "new_lead" }, routes, none, false)).toBe(true);
    expect(boardShowsMessage("command", { id: 1, quickAction: "new_lead" }, routes, none, false)).toBe(false);
    expect(boardShowsMessage("command", { id: 2, quickAction: null }, routes, none, false)).toBe(true);
    expect(boardShowsMessage("sales", { id: -5, quickAction: null }, routes, none, false)).toBe(true);
    expect(boardShowsMessage("sales", { id: 500, quickAction: null }, routes, new Set([500]), false)).toBe(true);
    // Not routed yet: a staff message shows on Command Chat, a card waits; if routing fails Command Chat shows everything.
    expect(boardShowsMessage("command", { id: 600, quickAction: null }, routes, none, false)).toBe(true);
    expect(boardShowsMessage("command", { id: 601, quickAction: "new_lead" }, routes, none, false)).toBe(false);
    expect(boardShowsMessage("command", { id: 601, quickAction: "new_lead" }, null, none, true)).toBe(true);
    expect(boardShowsMessage("sales", { id: 601, quickAction: "new_lead" }, null, none, true)).toBe(false);
    expect(boardShowsTeamEvent("same-day-operations", 9, routes, false)).toBe(true);
    // Team texts in Command Chat (owner-approved 2026-12-19): Command Chat shows every team text; the others keep their rule.
    expect(boardShowsTeamEvent("command", 9, routes, false)).toBe(true);
    expect(boardShowsTeamEvent("command", 10, null, true)).toBe(true);
    expect(boardShowsTeamEvent("command", 11, null, false)).toBe(true);
    expect(boardShowsTeamEvent("schedule", 9, routes, false)).toBe(false);
    expect(boardShowsTeamEvent("schedule", 11, null, true)).toBe(false);
  });

  it("gives one set of controls per conversation, under its newest item", () => {
    expect(routeControl("command", routes["m:2"]!)).toEqual({ kind: "resolve", key: "phone:+15555550102", by: "AI", reason: "Wants a manager", at: NOW });
    expect(routeControl("command", routes["m:3"]!)).toEqual({ kind: "sort", key: "phone:+15555550103" });
    expect(routeControl("command", routes["m:4"]!)).toBeNull();
    expect(routeControl("sales", routes["m:1"]!)).toEqual({ kind: "escalate", key: "phone:+15555550101" });
    expect(routeControl("sales", null)).toBeNull();
    const ids = newestOfEachConversation([
      { id: "a", route: routes["m:1"]! }, { id: "b", route: null }, { id: "c", route: routes["m:1"]! }, { id: "d", route: routes["m:3"]! },
    ]);
    expect(Array.from(ids)).toEqual(["c", "d"]);
  });

  it("asks about the newest 600 cards and 300 cleaner conversations, skipping unsent ones", () => {
    const request = routeRequest([{ id: -1 }, { id: 5 }, { id: 3 }, { id: 5 }], [7, 7, 0, 2]);
    expect(request).toEqual({ messageIds: [3, 5], teamSessionIds: [2, 7] });
    const many = routeRequest(Array.from({ length: 700 }, (_, index) => ({ id: index + 1 })), []);
    expect(many.messageIds).toHaveLength(600);
    expect(many.messageIds[0]).toBe(101);
  });

  // Owner, 2026-12-18: escalations and unsorted conversations arrive as full cards introduced by an AI teammate.
  it("words escalations like an employee: AI in the first person, a person's escalation as theirs", () => {
    expect(escalationIntro({ name: "Sheila Grant", by: "AI", reason: "Existing customer is unhappy after missed visit.", sameAsCard: false }))
      .toEqual({ fromAi: true, line: "Sheila is unhappy after missed visit. I need a manager to decide on this one.", detail: null });
    expect(escalationIntro({ name: "Sheila Grant", by: "Ops Bot", reason: "UNANSWERED — text", sameAsCard: true }))
      .toEqual({ fromAi: true, line: "I flagged Sheila's conversation for a manager. Once it's sorted, hit Resolve and I'll send it back to its board.", detail: null });
    expect(escalationIntro({ name: null, by: "Rizalina", reason: "Wants a refund", sameAsCard: false }))
      .toEqual({ fromAi: false, line: "Sending this conversation to management.", detail: "Wants a refund" });
    expect(unsortedIntro("Dana Lee")).toBe("I wasn't sure which board Dana's conversation belongs on. Can you pick one? I'll keep it there from now on.");
    expect(unsortedIntro(null)).toBe("I wasn't sure which board this conversation belongs on. Can you pick one? I'll keep it there from now on.");
  });

  it("tells AI escalations from a person's, and reads who a card is about", () => {
    for (const by of [null, "", "AI", "Ops Bot", "Instinct", "Escalation Engine", "Unanswered alarm"]) expect(escalatedByAi(by)).toBe(true);
    for (const by of ["Rizalina", "Kai Moore", "Aiden"]) expect(escalatedByAi(by)).toBe(false);
    expect(nameFromMetadata(JSON.stringify({ customerName: "Sheila Grant", customerPhone: "+15555550102" }))).toBe("Sheila Grant");
    expect(nameFromMetadata(JSON.stringify({ task: { leadName: "Dana Lee" } }))).toBe("Dana Lee");
    expect(nameFromMetadata(JSON.stringify({ customerName: "+1 555 555 0102" }))).toBeNull();
    expect(nameFromMetadata("not json")).toBeNull();
    expect(firstNameOf("  Sheila   Grant ")).toBe("Sheila");
    expect(firstNameOf(null)).toBeNull();
  });
});
