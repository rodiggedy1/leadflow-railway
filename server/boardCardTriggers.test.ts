// Board card triggers (owner-approved 2026-12-21, "Approve A B C"): a 10:46 AM "Needs a manager" card sat under a 3:07 PM
// card and stayed up after the problem was handled, and a card's line raised another task.
// A: the manager card shows the time of where it sits, with when it was first raised.
// B: while a conversation is raised, each new text has the AI look again; Maya closes the flag when it is handled.
// C: a card's line is about that card only.
// Offline: a small fake database, a fake AI, invented names and numbers only (555 numbers).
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
  FLAG_CLOSER, SORT_INSTRUCTIONS, SORT_SCHEMA, cardActivityMs, closeHandledFlag, readFlagCheck, readSortAnswer, resetBoardRoutingForTests, routeFeed, type BoardRow,
} from "./boardRouting";
import { LINE_INSTRUCTIONS, agentInstructions } from "./boardAgentLines";
import { escalationTiming } from "../client/src/baseboard/boardFeed";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const dialect = new MySqlDialect();
const text = (query: unknown) => dialect.sqlToQuery(query as any);

const MIN = 60_000;
const RAISED = Date.parse("2026-12-20T15:46:00Z"); // 10:46 AM Eastern
const CARD_307 = Date.parse("2026-12-20T20:07:00Z"); // 3:07 PM Eastern
const TEXT_343 = Date.parse("2026-12-20T20:43:00Z"); // 3:43 PM Eastern
const NOW = Date.parse("2026-12-20T20:45:00Z");
const KEY = "phone:+15555550188";

const row = (over: Partial<BoardRow>): BoardRow => ({
  conversationKey: KEY, board: "schedule", decidedBy: "ai", reason: null, lastItemAtMs: CARD_307,
  escalatedAtMs: null, escalatedBy: null, escalationReason: null, resolvedAtMs: null, resolvedBy: null, ...over,
});

type Card = { id: number; quickAction: string | null; metadata: string | null; sessionId: number | null; authorName: string; authorRole: string; body: string;
  createdAt: Date; lastActivityAt?: number | null; cardStatus?: string | null };
const draft = (over: Partial<Card> = {}): Card => ({
  id: 7, quickAction: "madison_sms_draft", metadata: JSON.stringify({ customerPhone: "555-555-0188" }), sessionId: null, authorName: "Maya", authorRole: "agent",
  body: "Onilda texted", createdAt: new Date(CARD_307), lastActivityAt: TEXT_343, cardStatus: "active", ...over,
});

function fakeDb(state: { cards: Card[]; boards: BoardRow[]; history?: Array<{ role: string; content: string; ts: number }>; updated?: number }) {
  const writes: Array<{ sql: string; params: unknown[] }> = [];
  const inserts: Array<Record<string, unknown>> = [];
  const boards = new Map(state.boards.map((board) => [board.conversationKey, { ...board }]));
  return {
    writes, inserts, boards,
    select: () => ({ from: () => ({ where: async () => state.cards }) }),
    insert: () => ({ values: async (values: Record<string, unknown>) => { inserts.push(values); return [{ insertId: 900 }]; } }),
    execute: async (query: unknown) => {
      const { sql, params } = text(query);
      if (sql.startsWith("INSERT") || sql.startsWith("UPDATE")) {
        writes.push({ sql, params });
        return [{ affectedRows: sql.includes("resolvedBy = ?") ? state.updated ?? 1 : 1 }, []];
      }
      if (sql.includes("SELECT leadName FROM conversation_sessions")) return [[{ leadName: "Onilda Villalobos" }], []];
      if (sql.includes("FROM conversation_sessions WHERE leadPhone IN")) return [[{ messageHistory: JSON.stringify(state.history ?? []) }], []];
      if (sql.includes("FROM conversation_boards")) return [Array.from(boards.values()).filter((b) => params.includes(b.conversationKey)), []];
      if (sql.includes("FROM leadflow_jobs")) return [[], []];
      if (sql.includes("FROM cleaner_profiles")) return [[], []];
      throw new Error(`unexpected query: ${sql}`);
    },
  };
}

const flagged = row({ escalatedAtMs: RAISED, escalatedBy: "AI", escalationReason: "Onilda had an accident on the way to a job" });
const history = [
  { role: "user", content: "I had a small accident, I'm ok but I'll be late", ts: RAISED - 2 * MIN },
  { role: "assistant", content: "Sounds good, Onilda! Rizalina will cover the 2 PM.", ts: TEXT_343 },
];

beforeEach(() => { resetBoardRoutingForTests(); aiAnswers.length = 0; aiRequests.length = 0; process.env.ANTHROPIC_API_KEY = "test-key-not-real"; });
afterEach(() => { delete process.env.ANTHROPIC_API_KEY; vi.restoreAllMocks(); });

describe("A: the manager card's time matches where it sits", () => {
  it("shows the newest card's time and keeps when it was first raised", () => {
    const moved = escalationTiming(KEY, RAISED, CARD_307);
    expect(moved).toEqual({ shownAt: CARD_307, movedOn: true, lineId: `escalation:${KEY}:${RAISED}:${CARD_307}` });
    // Not moved on (or the card is the newest thing): exactly as before.
    expect(escalationTiming(KEY, RAISED, RAISED)).toEqual({ shownAt: RAISED, movedOn: false, lineId: `escalation:${KEY}:${RAISED}` });
    expect(escalationTiming(KEY, RAISED, undefined)).toEqual({ shownAt: RAISED, movedOn: false, lineId: `escalation:${KEY}:${RAISED}` });
    expect(escalationTiming(KEY, RAISED, RAISED - 5 * MIN).shownAt).toBe(RAISED);
  });

  it("the card uses it: time, a First raised row, and the line written for the new moment", () => {
    const strip = read("client/src/baseboard/BoardRouteStrip.tsx");
    expect(strip).toContain("const timing = escalationTiming(control.key, control.at, at);");
    expect(strip).toContain("time={feedTime(timing.shownAt)}");
    expect(strip).toContain("since={timing.shownAt} cardId={timing.lineId}");
    expect(strip).toContain('firstRaised ? ["First raised", firstRaised] : null');
    expect(strip).toContain("First raised: ${firstRaised}; the conversation has moved on since.");
    expect(strip).not.toContain("time={feedTime(control.at)}");
  });
});

describe("B: Maya re-checks an open manager flag when the conversation moves on", () => {
  it("an open text-conversation card counts from its newest text; others from when they were posted", () => {
    expect(cardActivityMs({ quickAction: "madison_sms_draft", cardStatus: "active", lastActivityAt: TEXT_343, atMs: CARD_307 })).toBe(TEXT_343);
    expect(cardActivityMs({ quickAction: "madison_sms_draft", cardStatus: "done", lastActivityAt: TEXT_343, atMs: CARD_307 })).toBe(CARD_307);
    expect(cardActivityMs({ quickAction: "issue", cardStatus: "active", lastActivityAt: TEXT_343, atMs: CARD_307 })).toBe(CARD_307);
    expect(cardActivityMs({ quickAction: "madison_sms_draft", cardStatus: "active", lastActivityAt: null, atMs: CARD_307 })).toBe(CARD_307);
  });

  it("closes a handled flag: same flag only, resolved by Maya, and her note in Command Chat", async () => {
    aiAnswers.push({ board: "schedule", confident: true, needsManagement: false, reason: "Cleaner running late",
      flagHandled: true, handledNote: "Closing Onilda's manager flag: she's OK and Rizalina covered her 2 PM. 🙌" });
    const db = fakeDb({ cards: [draft()], boards: [flagged], history });
    await routeFeed(db, { messageIds: [7], teamSessionIds: [] }, NOW);
    await vi.waitFor(() => expect(db.inserts).toHaveLength(1));
    // The AI was told about the open flag, with its date, and the name on file.
    const asked = String((aiRequests[0]!.messages as Array<{ content: string }>)[0]!.content);
    expect(asked).toContain("Open manager flag: raised on Sun, Dec 20, 10:46 AM by our AI for: Onilda had an accident on the way to a job");
    expect(asked).toContain("Name on file: Onilda Villalobos");
    expect(asked).toContain("NEW Us: Sounds good, Onilda!");
    const close = db.writes.find((write) => write.sql.includes("resolvedBy = ?"))!;
    expect(close.sql).toContain("WHERE conversationKey = ? AND escalatedAtMs = ? AND (resolvedAtMs IS NULL OR resolvedAtMs < escalatedAtMs)");
    expect(close.params).toEqual(expect.arrayContaining([FLAG_CLOSER, KEY, RAISED]));
    expect(db.inserts[0]).toEqual({ channel: "command", authorName: "Maya", authorRole: "agent", body: "Closing Onilda's manager flag: she's OK and Rizalina covered her 2 PM. 🙌",
      metadata: JSON.stringify({ closedManagerFlag: { conversation: KEY, raisedAtMs: RAISED } }) });
    // Nothing reopened it.
    expect(db.writes.some((write) => write.sql.startsWith("UPDATE conversation_boards SET escalatedAtMs"))).toBe(false);
  });

  it("keeps the flag open when the AI says it isn't handled, can't tell, or wrote no note", async () => {
    for (const answer of [
      { flagHandled: false, handledNote: "" },
      { flagHandled: true, handledNote: "  " },
      {},
    ]) {
      resetBoardRoutingForTests();
      aiRequests.length = 0;
      aiAnswers.push({ board: "schedule", confident: true, needsManagement: false, reason: "Still waiting", ...answer });
      const db = fakeDb({ cards: [draft()], boards: [flagged], history });
      await routeFeed(db, { messageIds: [7], teamSessionIds: [] }, NOW);
      await vi.waitFor(() => expect(db.writes.some((write) => write.sql.includes("decidedBy = 'ai'"))).toBe(true));
      expect(db.writes.some((write) => write.sql.includes("resolvedBy = ?"))).toBe(false);
      expect(db.inserts).toHaveLength(0);
    }
  });

  it("still needs a manager: the flag is raised again for the new text, never closed", async () => {
    aiAnswers.push({ board: "schedule", confident: true, needsManagement: true, reason: "Says she is hurt", flagHandled: true, handledNote: "x" });
    const db = fakeDb({ cards: [draft()], boards: [flagged], history });
    await routeFeed(db, { messageIds: [7], teamSessionIds: [] }, NOW);
    await vi.waitFor(() => expect(db.writes.some((write) => write.sql.startsWith("UPDATE conversation_boards SET escalatedAtMs"))).toBe(true));
    expect(db.writes.some((write) => write.sql.includes("resolvedBy = ?"))).toBe(false);
    expect(db.inserts).toHaveLength(0);
  });

  it("a person resolved it or it was raised again meanwhile: no second close and no note", async () => {
    const db = fakeDb({ cards: [], boards: [flagged], updated: 0 });
    expect(await closeHandledFlag(db, KEY, RAISED, "Closing it.", NOW)).toBe(false);
    expect(db.inserts).toHaveLength(0);
  });

  it("nothing changes for conversations that aren't raised: a resurfaced card alone does not re-sort", async () => {
    const db = fakeDb({ cards: [draft()], boards: [row({})], history });
    await routeFeed(db, { messageIds: [7], teamSessionIds: [] }, NOW);
    await new Promise((done) => setTimeout(done, 10));
    expect(aiRequests).toHaveLength(0);
    expect(db.writes).toHaveLength(0);
  });

  it("no re-check once the newest text was already looked at", async () => {
    const db = fakeDb({ cards: [draft()], boards: [{ ...flagged, lastItemAtMs: TEXT_343 }], history });
    await routeFeed(db, { messageIds: [7], teamSessionIds: [] }, NOW);
    await new Promise((done) => setTimeout(done, 10));
    expect(aiRequests).toHaveLength(0);
  });

  it("the AI's answer and instructions", () => {
    expect(SORT_SCHEMA.required).toEqual(["board", "confident", "needsManagement", "reason", "flagHandled", "handledNote"]);
    expect(SORT_INSTRUCTIONS).toContain("set flagHandled to true only when the messages since it was raised show that problem is settled");
    expect(SORT_INSTRUCTIONS).toContain("If it is still going on, or you cannot tell, set it to false.");
    expect(readFlagCheck({ flagHandled: true, handledNote: " Done. " })).toEqual({ handled: true, note: "Done." });
    expect(readFlagCheck({ flagHandled: "yes", handledNote: "Done." }).handled).toBe(false);
    expect(readFlagCheck(null)).toEqual({ handled: false, note: "" });
    // The board answer itself is read exactly as before.
    expect(readSortAnswer({ board: "office", confident: true, needsManagement: false, reason: "x", flagHandled: true, handledNote: "y" })).toEqual({ board: "office", needsManagement: false, reason: "x" });
  });
});

describe("C: a card's line is about that card only", () => {
  it("every agent is told not to bring up other tasks", () => {
    const rule = "Your line is about this card only. Everything else you are given (other open tasks, other conversations, the customer's history) is background to understand this card: never bring up another task or issue unless it is the same problem this card is about.";
    expect(LINE_INSTRUCTIONS).toContain(rule);
    for (const agent of ["Maya", "Felix", "Mabel", "Rafael", "Madison", "Someone new"]) expect(agentInstructions(agent)).toContain(rule);
  });
});
