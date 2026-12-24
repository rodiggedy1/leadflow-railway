// Lead side panel: the server list of one lead's calls and texts (invented people and 555 numbers). Pure checks, plus a
// fake database that records every statement to prove the reader only reads.
import { describe, expect, it } from "vitest";
import { easternToMs } from "./leadFollowUpRules";
import { MAX_HISTORY_ITEMS, buildLeadHistory, historyTexts, readLeadHistory } from "./leadHistory";
import type { StoredAttempt } from "./leadCallStore";

const et = (day: number, hour: number, minute = 0) => easternToMs(2026, 12, day, hour, minute);
const NOW = et(9, 13);
const call = (partial: Partial<StoredAttempt> = {}): StoredAttempt => ({
  callKey: "quo:c1", source: "quo", direction: "outgoing", startedAtMs: et(9, 11), durationSec: 185, outcome: "answered", result: "talked",
  callbackAtMs: null, agentName: "Pat Staff", sessionId: 7, leadPhone: "2155550401", resultNote: "Wants Friday", resultByName: "Pat Staff", ...partial,
});

describe("lead history: texts", () => {
  it("keeps customer and our texts with the drawer's sender line, and leaves out notes and system lines", () => {
    const texts = historyTexts(7, JSON.stringify([
      { role: "user", ts: et(9, 9), content: "Hi, how much for a deep clean?" },
      { role: "assistant", ts: et(9, 9, 2), content: "Hi! It's $289.", senderName: "Madison" },
      { role: "assistant", ts: et(9, 9, 3), content: "Sent by someone" },
      { role: "note", ts: et(9, 9, 4), content: "internal note" },
      { role: "system", ts: et(9, 9, 5), content: "system line" },
      { role: "user", content: "no time" },
      { role: "user", ts: et(9, 9, 6), content: "", media: ["https://example.test/a.jpg", "https://example.test/b.jpg"] },
      { role: "user", ts: et(9, 9, 7), content: "   " },
    ]));
    expect(texts.map(t => [t.from, t.sender, t.body, t.media])).toEqual([
      ["them", null, "Hi, how much for a deep clean?", 0],
      ["us", "Madison", "Hi! It's $289.", 0],
      ["us", "Agent", "Sent by someone", 0],
      ["them", null, "", 2],
    ]);
  });
  it("bad history is ignored, not an error", () => {
    expect(historyTexts(1, "not json")).toEqual([]);
    expect(historyTexts(1, null)).toEqual([]);
    expect(historyTexts(1, { role: "user" })).toEqual([]);
  });
});

describe("lead history: one list", () => {
  it("mixes calls and texts newest first, lists a repeated text once, and counts both", () => {
    const history = JSON.stringify([
      { role: "user", ts: et(9, 9), content: "Hi" },
      { role: "assistant", ts: et(9, 12), content: "Following up!", senderName: "Madison" },
    ]);
    const view = buildLeadHistory({
      name: "Nova Test", phone: "+12155550401", nowMs: NOW,
      sessions: [{ id: 7, messageHistory: history }, { id: 8, messageHistory: history }],
      calls: [call(), call()], // the same call twice (phone and conversation match) is listed once
      madisonCalls: [{ id: 3, createdAtMs: et(8, 16), durationSec: 240, outcome: "quote_given", summary: "Caller asked about a deep clean." }],
    });
    expect(view.items.map(i => i.kind === "text" ? `text ${i.from} ${i.body}` : `call ${i.via} ${i.outcome}`)).toEqual([
      "text us Following up!", "call quo answered", "text them Hi", "call madison quote_given",
    ]);
    expect(view.counts).toEqual({ texts: 2, calls: 2 });
    expect(view.items[1]).toMatchObject({ direction: "outgoing", by: "Pat Staff", result: "talked", note: "Wants Friday", durationSec: 185 });
    expect(view.items[3]).toMatchObject({ direction: "incoming", by: "Madison", summary: "Caller asked about a deep clean." });
    expect(view.more).toBe(0);
  });
  it("office-line calls say so; the list keeps the newest items", () => {
    const office = buildLeadHistory({ name: null, phone: null, nowMs: NOW, sessions: [], madisonCalls: [], calls: [call({ callKey: "bridge:9", source: "bridge", result: null, resultNote: null })] });
    expect(office.items[0]).toMatchObject({ via: "office", id: "c:bridge:9" });
    const many = JSON.stringify(Array.from({ length: MAX_HISTORY_ITEMS + 5 }, (_, i) => ({ role: "user", ts: et(1, 9) + i * 60_000, content: `text ${i}` })));
    const big = buildLeadHistory({ name: null, phone: null, nowMs: NOW, sessions: [{ id: 1, messageHistory: many }], calls: [], madisonCalls: [] });
    expect(big.items).toHaveLength(MAX_HISTORY_ITEMS);
    expect(big.more).toBe(5);
    expect(big.items[0]).toMatchObject({ body: `text ${MAX_HISTORY_ITEMS + 4}` });
  });
});

describe("lead history: reading", () => {
  function fakeDb(answers: Record<string, any[]>) {
    const statements: string[] = [];
    const db = {
      async execute(query: any) {
        const chunks: string[] = (query?.queryChunks ?? []).map((chunk: any) => Array.isArray(chunk?.value) ? chunk.value.join("") : typeof chunk?.value === "string" ? chunk.value : "");
        const text = chunks.join(" ").replace(/\s+/g, " ").trim();
        statements.push(text);
        const table = Object.keys(answers).find(name => text.includes(`FROM ${name}`));
        return [table ? answers[table] : []];
      },
    };
    return { db, statements };
  }
  it("reads one lead by conversation and phone with SELECTs only", async () => {
    const { db, statements } = fakeDb({
      conversation_sessions: [{ id: 7, leadPhone: "+12155550401", leadName: "Nova Test", messageHistory: JSON.stringify([{ role: "user", ts: et(9, 9), content: "Hi" }]) }],
      voice_calls: [{ id: 3, durationSeconds: 60, outcome: "faq_answered", summary: "Asked about pets.", createdAt: new Date(et(9, 10)) }],
    });
    const view = await readLeadHistory(db as any, { sessionId: 7, phone: null }, NOW);
    expect(view.name).toBe("Nova Test");
    expect(view.phone).toBe("+12155550401");
    expect(view.items.map(i => i.kind)).toEqual(["call", "text"]);
    expect(statements.length).toBeGreaterThanOrEqual(4);
    for (const statement of statements) expect(statement).toMatch(/^SELECT /);
  });
  it("no conversation and no phone: an empty list, no queries", async () => {
    const { db, statements } = fakeDb({});
    const view = await readLeadHistory(db as any, { sessionId: null, phone: "abc" }, NOW);
    expect(view.items).toEqual([]);
    expect(statements).toEqual([]);
  });
});
