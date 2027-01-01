// AI cost Phase 1 (owner-approved 2026-12-31: "full access to information, minimal context loaded upfront"). Invented people,
// phones and messages only; no AI, no database, no network.
import { describe, expect, it } from "vitest";
import { briefRecords, cardBriefNote, conversationWindow, MESSAGES_BEFORE_CARD, turnMs, WHOLE_CONVERSATION_UP_TO } from "./maya/cardBrief";
import { readCustomerPart } from "./maya/tools";
import { leanAnswer, repeatNote, sameAnswerNote } from "./maya/leanAnswer";
import { focusedActivityBlock, focusedRows, savedValues, wordsMatched, type MemoryRow } from "./maya/boardMemory";
import { runMayaTurn, systemText, withCardRules, withOwnInstructions, type MayaClient } from "./maya/chat";
import { CARD_RULES, CARD_RULES_POINTER, FOLLOW_THROUGH_LEAVE_FOR_PERSON, FOLLOW_THROUGH_PLAYBOOK, followThroughNote, followThroughTeammate } from "./maya/followThrough";
import { ANSWER_CHARS, LONG_VALUE_PART_CHARS, shapeAnswer } from "./maya/dataLookup";

const OPENED = Date.parse("2026-12-30T15:00:00Z");
const turn = (i: number, ms: number | null) => ({ turnIndex: i, role: i % 2 ? "assistant" : "user", content: `Invented message ${i}`, ...(ms === null ? {} : { ts: new Date(ms).toISOString() }) });
const hour = 3_600_000;

describe("the card summary: everything, except the older text messages", () => {
  it("a short conversation is shown whole", () => {
    const turns = Array.from({ length: WHOLE_CONVERSATION_UP_TO }, (_, i) => turn(i, OPENED - (40 - i) * hour));
    expect(conversationWindow(turns, OPENED)).toEqual({ shown: turns, omitted: 0 });
  });
  it("a long one: the first message, the ten before the card and everything since; how many are left out is said", () => {
    const turns = Array.from({ length: 60 }, (_, i) => turn(i, OPENED + (i - 50) * hour));
    const { shown, omitted } = conversationWindow(turns, OPENED);
    expect(shown.map((t) => t.turnIndex)).toEqual([0, ...Array.from({ length: 20 }, (_, i) => 40 + i)]);
    expect(omitted).toBe(39);
    expect(shown.filter((t) => (turnMs(t) ?? 0) < OPENED)).toHaveLength(1 + MESSAGES_BEFORE_CARD);
  });
  it("no times on the messages: the first and the last ten", () => {
    const turns = Array.from({ length: 30 }, (_, i) => turn(i, null));
    expect(conversationWindow(turns, OPENED).shown.map((t) => t.turnIndex)).toEqual([0, ...Array.from({ length: 10 }, (_, i) => 20 + i)]);
  });
  it("times as milliseconds or seconds are read too", () => {
    expect(turnMs({ ts: OPENED })).toBe(OPENED);
    expect(turnMs({ ts: OPENED / 1000 })).toBe(OPENED);
    expect(turnMs({ ts: String(OPENED) })).toBe(OPENED);
    expect(turnMs({ ts: "not a time" })).toBeNull();
  });
  it("every other record is kept word for word, and the note says how to read the rest", () => {
    const records = { currentLocalDate: "2026-12-30", currentLocalTime: "10:00", contact: { displayName: "Casey Lark", phone: "+13025550101" },
      bookingContext: { upcomingBooking: { date: "2027-01-04", team: "Rita & Jo" } }, openStaffTasks: [{ title: "Save the gate code", status: "unclaimed", items: [] }],
      salesAgentMemory: { facts: ["has a dog"] }, originalConversation: Array.from({ length: 50 }, (_, i) => turn(i, OPENED + (i - 45) * hour)) };
    const answer = { customerName: "Casey Lark", records, readingRulesForTheseRecords: "Invented rule text." };
    const brief = briefRecords(answer, OPENED).answer as { records: Record<string, unknown> };
    for (const key of ["currentLocalDate", "currentLocalTime", "contact", "bookingContext", "openStaffTasks"]) expect(brief.records[key]).toEqual((records as Record<string, unknown>)[key]);
    // owner-2027-01-01: the salesperson's memory is one read_customer away, and the note says so.
    expect(brief.records.salesAgentMemory).toBeUndefined();
    expect(brief.records.earlierMessagesOmitted).toBe(34);
    const note = cardBriefNote({ phone: "+13025550101", readCustomer: answer, openTasks: { tasks: [{ id: 3, title: "Save the gate code" }], total: 1 }, cardOpenedMs: OPENED });
    expect(note).toContain("Invented rule text.");
    expect(note).toContain("Rita & Jo");
    expect(note).toContain("Invented message 49");
    expect(note).not.toContain("Invented message 20\"");
    expect(note).toContain("the 34 older ones in between are not");
    expect(note).toContain('read_customer with section "conversation"');
    expect(note).toContain("Not shown here, one read away: the salesperson's memory of them");
    expect(note).not.toContain("has a dog");
  });
});

describe("read_customer gives any part, and everything by default", () => {
  const first = { currentLocalDate: "2026-12-31", currentLocalTime: "09:00", contact: { displayName: "Nora Fictional" }, bookingContext: { upcomingBooking: null } };
  const conversation = [turn(0, Date.parse("2026-12-01T15:00:00Z")), turn(1, Date.parse("2026-12-29T15:00:00Z")), turn(2, null), turn(3, Date.parse("2026-12-31T13:00:00Z"))];
  const whole = { customerName: "Nora Fictional", first, originalConversation: conversation };
  it("nothing asked: the whole answer, as always", () => expect(readCustomerPart({ phone: "x" }, whole)).toEqual({ answer: null }));
  it("the conversation only, or since a day (a message without a time is kept)", () => {
    expect(readCustomerPart({ section: "conversation" }, whole)).toEqual({ answer: { customerName: "Nora Fictional", records: { currentLocalDate: "2026-12-31", currentLocalTime: "09:00", contact: first.contact, originalConversation: conversation } } });
    const since = readCustomerPart({ since: "2026-12-29" }, whole) as { answer: { records: Record<string, unknown> } };
    expect((since.answer.records.originalConversation as Array<{ turnIndex: number }>).map((t) => t.turnIndex)).toEqual([1, 2, 3]);
    expect(since.answer.records.earlierMessagesOmitted).toBe(1);
    expect(since.answer.records.bookingContext).toEqual(first.bookingContext);
  });
  it("the records without the conversation", () => expect(readCustomerPart({ section: "records" }, whole)).toEqual({ answer: { customerName: "Nora Fictional", records: first } }));
  it("a wrong section or day is said", () => {
    expect(readCustomerPart({ section: "texts" }, whole)).toHaveProperty("error");
    expect(readCustomerPart({ since: "Dec 29" }, whole)).toHaveProperty("error");
  });
});

describe("a re-read that differs in a few places is given as what changed", () => {
  const answer = (time: string, extra: string[] = []) => leanAnswer({ customerName: "Jo Park", records: { currentLocalTime: time, notes: ["a".repeat(700)],
    originalConversation: [...Array.from({ length: 12 }, (_, i) => ({ role: "user", content: `Invented message ${i}` })), ...extra.map((content) => ({ role: "user", content }))] } });
  it("exactly the same: pointed to", () => expect(repeatNote("read_customer", answer("09:00"), answer("09:00"))).toBe(sameAnswerNote("read_customer")));
  it("only the clock and one new message: those, and nothing else", () => {
    const note = repeatNote("read_customer", answer("09:00"), answer("09:05", ["Can you come at 10 instead?"]))!;
    const parsed = JSON.parse(note) as { sameAnswerExcept: string; changed: Record<string, unknown>; earlierAnswerStarts: string };
    expect(parsed.sameAnswerExcept).toContain("earlier read_customer call");
    expect(Object.values(parsed.changed)).toEqual(expect.arrayContaining(["09:05", "Can you come at 10 instead?"]));
    expect(parsed.earlierAnswerStarts).toContain("Jo Park");
    expect(note.length).toBeLessThan(answer("09:05").length / 2);
  });
  it("many changes, or a different customer: given in full", () => {
    const other = leanAnswer({ customerName: "Robin Vale", records: { notes: Array.from({ length: 40 }, (_, i) => `Other invented note ${i}`) } });
    expect(repeatNote("read_customer", answer("09:00"), other)).toBeNull();
    expect(repeatNote("read_customer", "not json", "also not json")).toBeNull();
  });
  it("in the AI turn: the second read of the same records comes back as the changes", async () => {
    let clock = "09:00";
    const sent: any[] = [];
    const script = [
      { stop_reason: "tool_use", content: [{ type: "tool_use", id: "a", name: "read_customer", input: {} }], usage: { input_tokens: 1, output_tokens: 1 } },
      { stop_reason: "tool_use", content: [{ type: "tool_use", id: "b", name: "read_customer", input: {} }], usage: { input_tokens: 1, output_tokens: 1 } },
      { stop_reason: "end_turn", content: [{ type: "text", text: "Done." }], usage: { input_tokens: 1, output_tokens: 1 } },
    ];
    const client: MayaClient = { create: async (params: any) => { sent.push(JSON.parse(JSON.stringify(params))); return script.shift() as never; } };
    const runTool = async () => { const output = JSON.parse(answer(clock)); clock = "09:01"; return { output }; };
    await runMayaTurn({ client, model: "m", system: "S", tools: [], conversation: [{ role: "user", content: "Card" }], runTool, retryWaitMs: 0 });
    const second = JSON.stringify(sent[2].messages.at(-1));
    expect(second).toContain("sameAnswerExcept");
    expect(second).toContain("09:01");
    expect(JSON.stringify(sent[1].messages.at(-1))).toContain("Invented message 11");
  });
});

describe("the card rules are kept in the instructions for an hour, the same words", () => {
  it("every rule is in CARD_RULES, and a card's message points to them", () => {
    expect(CARD_RULES).toContain(FOLLOW_THROUGH_PLAYBOOK);
    expect(CARD_RULES).toContain(FOLLOW_THROUGH_LEAVE_FOR_PERSON);
    const card = { id: 9, quickAction: "claude_customer_task", authorName: "Instinct", body: "Save the gate code", metadata: null, createdAt: new Date() };
    const note = followThroughNote(card, [], followThroughTeammate("claude_customer_task")!);
    expect(note).toContain(CARD_RULES_POINTER);
    expect(note).not.toContain(FOLLOW_THROUGH_PLAYBOOK);
    // The rest of the card's own note is unchanged.
    for (const kept of ["PERMISSION FOR THIS CARD", "LOOK FIRST", "A TASK CARD", "THE WHOLE CARD IS YOURS", "WHEN YOU'RE DONE"]) expect(note).toContain(kept);
  });
  it("sent as their own part right after the shared one, with the hour marker; the teammate's own part keeps working", async () => {
    const system = withOwnInstructions(withCardRules({ shared: "SHARED", own: "OWN" }, "RULES"), "EXTRA");
    expect(systemText(system)).toBe("SHARED\n\nRULES\n\nOWN\n\nEXTRA");
    const sent: any[] = [];
    const client: MayaClient = { create: async (params: any) => { sent.push(params); return { stop_reason: "end_turn", content: [{ type: "text", text: "ok" }], usage: { input_tokens: 1, output_tokens: 1 } } as never; } };
    await runMayaTurn({ client, model: "m", system, tools: [], conversation: [{ role: "user", content: "Card" }], runTool: async () => ({ output: {} }) });
    expect(sent[0].system).toEqual([
      { type: "text", text: "SHARED", cache_control: { type: "ephemeral", ttl: "1h" } },
      { type: "text", text: "RULES", cache_control: { type: "ephemeral", ttl: "1h" } },
      { type: "text", text: "OWN\n\nEXTRA" },
    ]);
    // Without card rules: as before.
    sent.length = 0;
    await runMayaTurn({ client, model: "m", system: { shared: "SHARED", own: "OWN" }, tools: [], conversation: [{ role: "user", content: "Hi" }], runTool: async () => ({ output: {} }) });
    expect(sent[0].system).toHaveLength(2);
  });
});

describe("the board activity on a card: what is about this card and this customer", () => {
  const at = new Date("2026-12-30T14:00:00Z");
  const row = (id: number, body: string, extra: Partial<MemoryRow> = {}): MemoryRow => ({ id, channel: "schedule", authorName: "Jo Park", authorRole: "staff", body, quickAction: null, metadata: null, threadParentId: null, createdAt: at, ...extra });
  const focus = { cardId: 50, phone: "(302) 555-0101", sessionId: 7, names: ["Casey Lark"] };
  const rows = [
    row(1, "Lunch order is in"),
    row(2, "Casey Lark asked about Friday"),
    row(3, "call back 302-555-0101 please"),
    row(4, "card", { quickAction: "booking_change", metadata: JSON.stringify({ customerPhone: "+13025550101" }) }),
    row(5, "text card", { quickAction: "claude_customer_task", metadata: JSON.stringify({ sessionId: 7 }) }),
    row(6, "on it", { threadParentId: 50 }),
    row(7, "done", { threadParentId: 2 }),
    row(8, "Dana Reyes moved to Monday"),
    row(9, "card", { quickAction: "booking_change", metadata: JSON.stringify({ customerPhone: "+13025550199" }) }),
  ];
  it("keeps the card's thread, the same phone or conversation, the customer's name or number, and replies under those", () => {
    const { rows: kept, others } = focusedRows(rows, focus);
    expect(kept.map((r) => r.id)).toEqual([2, 3, 4, 5, 6, 7]);
    expect(others).toBe(3);
  });
  it("says how many other lines there are and that board_history has them", () => {
    const block = focusedActivityBlock("the Schedule board", rows, focus)!;
    expect(block).toContain("Casey Lark asked about Friday");
    expect(block).not.toContain("Lunch order");
    expect(block).toContain("3 other lines from those days are about other things");
    expect(block).toContain("board_history");
    expect(focusedActivityBlock("the Schedule board", [rows[0]!], focus)).toContain("nothing in its main chat, its threads or its cards from the last 3 days was about this card or this customer");
    expect(focusedActivityBlock("the Schedule board", [], focus)).toBeNull();
  });
});

describe("board_history matches what a message says, not its saved field names", () => {
  it("a word that is only a field name doesn't match; a saved value does", () => {
    const card = { body: "Booking change", metadata: JSON.stringify({ boardCard: { claimedBy: null }, task: { customerName: "Robin Vale" } }) };
    expect(wordsMatched(card, ["boardcard"])).toBe(0);
    expect(wordsMatched(card, ["robin"])).toBe(1);
    expect(savedValues("not json")).toBe("not json");
  });
});

describe("look_up_data: a record bigger than one answer stays within one answer, and says how to read the rest", () => {
  it("many long values: their starts while there is room, then how to read each one", () => {
    const columns = Array.from({ length: 12 }, (_, i) => `note${i}`);
    const raw = Object.fromEntries(columns.map((column) => [column, `${column} `.repeat(10_000)]));
    const answer = shapeAnswer(columns, [raw]);
    expect(JSON.stringify(answer.rows).length).toBeLessThan(ANSWER_CHARS + 5_000);
    expect(answer.more).toContain("SUBSTRING(CAST(`note0` AS CHAR), " + (LONG_VALUE_PART_CHARS + 1));
    expect(answer.more).toContain("SUBSTRING(CAST(`note11` AS CHAR), 1, ");
    expect(Object.keys(answer.rows[0]!)).toEqual(columns);
  });
  it("one long value: as before", () => {
    const answer = shapeAnswer(["body"], [{ body: "x".repeat(ANSWER_CHARS + 10) }]);
    expect(String(answer.rows[0]!.body)).toHaveLength(LONG_VALUE_PART_CHARS);
  });
});
