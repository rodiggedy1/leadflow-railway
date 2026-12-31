import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const create = vi.fn();
vi.mock("@anthropic-ai/sdk", () => ({ default: class { messages = { create }; } }));

import { MESSAGES_API_EFFORT, MESSAGES_API_MAX_TOKENS, SESSION_MODEL_ID } from "./instinct/claudeAgentClient";
import { setAiModelReader } from "./aiModels";
import {
  LINE_INSTRUCTIONS, LINE_SCHEMA, agentInstructions, boardAgentLine, boardCardLine, boardNoteLine, cardLineKey, readLineAnswer,
  handledBy, resetBoardAgentLinesForTests, settleBoardAgentLinesForTests, taskFacts,
} from "./boardAgentLines";

const read = (path: string) => readFileSync(resolve(__dirname, "..", path), "utf8");
const NOW = Date.now();
const actor = (id: string, name: string) => ({ id, name });
const task = (extra: any = {}): any => ({ id: 41, version: 1, kind: "claude_customer_task", sessionId: 7, customerName: "Krystle Example", customerPhone: "+12025550148",
  sourceMessageId: "m1", sourceText: "Running about 15 min late to the 10am, sorry!", receivedAt: NOW - 5 * 60_000, receivingPhoneNumberId: "PN1", receivingPhoneNumber: "+12025550100",
  title: "Cleaner running late: customer texted", items: [{ id: "i1", title: "Let Jane know the team is running late", evidenceQuote: "Running about 15 min late", completedBy: null, completedAt: null }],
  status: "unclaimed", owner: null, claimedAt: null, completedAt: null, completedBy: null, completionNote: null,
  reply: { text: "Thanks Krystle, I'll let Jane know.", status: "sent", providerMessageId: "x" }, activity: [{ action: "created", actor: null, at: 1, note: null }], ...extra });

type SavedRow = { cardKey: string; cardKind: string; agent: string; line: string; cardPostedAtMs: number | null; createdAtMs: number };
/** A pretend database: answers the reads, keeps board_agent_lines like the real table (one row per cardKey, a second insert
 * for the same card is ignored) and records every statement it is given. `saved` can be shared to act as one database. */
/** A statement's text (nested sql`` and sql.raw included), with "?" for each value, and its values. */
function flatten(query: any): { text: string; params: unknown[] } {
  const params: unknown[] = [];
  const walk = (chunk: any): string => {
    if (chunk && typeof chunk === "object" && Array.isArray(chunk.queryChunks)) return chunk.queryChunks.map(walk).join("");
    if (chunk && typeof chunk === "object" && Array.isArray(chunk.value)) return chunk.value.join("");
    params.push(chunk);
    return "?";
  };
  return { text: walk(query), params };
}
function fakeDb(stored: any, { cleaner = true, history = [] as any[], saved = new Map<string, SavedRow>(), failSave = false, contactName = "Krystle Example" } = {}) {
  const statements: string[] = [];
  const db = {
    statements,
    saved,
    execute: async (query: any) => {
      const { text, params } = flatten(query);
      statements.push(text);
      // Instinct's session reader (owner, 2026-12-19: the agents get Instinct's context): the saved contact and conversation.
      if (text.includes("`leadName` FROM `conversation_sessions`")) return [stored ? [{ id: String(params[0]), leadPhone: stored.customerPhone, leadName: contactName }] : []];
      if (text.includes("`messageHistory`, `lastInboundPhoneNumberId` FROM `conversation_sessions`")) return [[{ id: String(params[0]), leadPhone: stored?.customerPhone, messageHistory: JSON.stringify(history), lastInboundPhoneNumberId: "PN1" }]];
      if (text.includes("INSERT INTO board_agent_lines")) {
        if (failSave) throw new Error("table missing");
        const [cardKey, cardKind, agent, line, cardPostedAtMs, createdAtMs] = params;
        if (!saved.has(cardKey)) saved.set(cardKey, { cardKey, cardKind, agent, line, cardPostedAtMs, createdAtMs });
        return [{ affectedRows: 1 }];
      }
      if (text.includes("FROM board_agent_lines")) { const row = saved.get(params[0]); return [row ? [{ line: row.line }] : []]; }
      if (text.includes("FROM ops_chat_messages")) return [stored ? [{ id: stored.id, quickAction: "claude_customer_task", body: "", createdAt: new Date(stored.receivedAt), metadata: JSON.stringify({ taskId: stored.id, task: stored }) }] : []];
      if (text.includes("FROM cleaner_profiles")) return [cleaner ? [{ id: 3 }] : []];
      if (text.includes("FROM conversation_sessions")) return [[{ messageHistory: JSON.stringify(history) }]];
      return [[]];
    },
  };
  return db;
}
const answer = (line: string) => ({ id: "msg_invented", model: "claude-sonnet-5-5", stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 },
  content: [{ type: "text", text: JSON.stringify({ line }) }] });
const STATUS = "Krystle texted that the team is running about 15 minutes late for Jane's cleaning. Can someone let Jane know?";

// AI cost Phase 3 (owner-approved 2026-12-31): these tests were written for Sonnet 5.6 and keep it chosen in Settings; the new
// default (Haiku 5.5, with Sonnet 5.6 taking over if it can't finish) has its own test at the end.
beforeEach(async () => { await settleBoardAgentLinesForTests(); resetBoardAgentLinesForTests(); create.mockReset(); vi.stubEnv("ANTHROPIC_API_KEY", "test-key-invented");
  setAiModelReader(async () => JSON.stringify({ card_introduction: "sonnet" })); });
afterEach(() => { vi.unstubAllEnvs(); setAiModelReader(null); });

describe("Maya's line is written by an AI (owner, 2026-12-18)", () => {
  it("asks the AI once, then shows the line; the same card state never asks again", async () => {
    create.mockResolvedValue(answer("Krystle's running about 15 min late for Jane's 10am. Can someone give Jane a heads-up?"));
    const db = fakeDb(task());
    expect(await boardAgentLine(db, { taskId: 41, status: STATUS })).toEqual({ line: null, pending: true });
    await settleBoardAgentLinesForTests();
    expect(await boardAgentLine(db, { taskId: 41, status: STATUS })).toEqual({ line: "Krystle's running about 15 min late for Jane's 10am. Can someone give Jane a heads-up?", pending: false });
    expect(await boardAgentLine(db, { taskId: 41, status: STATUS })).toMatchObject({ pending: false });
    expect(create).toHaveBeenCalledTimes(1);
    const request = create.mock.calls[0][0];
    // Fix 2026-12-18 (owner: "reuse what we already have"): the line goes through the salesperson's own call, which works on
    // production: same model, room, effort and answer format.
    expect(request.model).toBe(SESSION_MODEL_ID);
    expect(request.max_tokens).toBe(MESSAGES_API_MAX_TOKENS);
    expect(request.output_config.effort).toBe(MESSAGES_API_EFFORT);
    // AI cost (owner-approved 2026-12-29): the rules for a line first, then what every line shares, stored once; who the agent is comes last.
    expect(request.system.map((block: { text: string }) => block.text).join("").endsWith(agentInstructions("Maya").slice(LINE_INSTRUCTIONS.length).trim())).toBe(true);
    expect(request.system[0].text.startsWith(LINE_INSTRUCTIONS)).toBe(true);
    expect(request.output_config.format.schema).toEqual(LINE_SCHEMA);
    expect(request.messages[0].content).toContain("From: Krystle Example (one of our cleaners)");
    expect(request.messages[0].content).toContain(`What LeadFlow shows right now: ${STATUS}`);
  });

  it("never rewrites the line when the card changes: claimed, a step done, finished, a new status line (owner-approved 2026-12-19)", async () => {
    create.mockResolvedValue(answer("Krystle's running late for Jane. Can someone let her know?"));
    const db = fakeDb(task());
    await boardAgentLine(db, { taskId: 41, status: STATUS }); await settleBoardAgentLinesForTests();
    create.mockResolvedValue(answer("A second line that must never appear."));
    const changed = fakeDb(task({ status: "done", owner: actor("2", "Sam Owner"), completedBy: actor("2", "Sam Owner"), claimedAt: NOW, completedAt: NOW,
      items: [{ id: "i1", title: "Let Jane know", evidenceQuote: "late", completedBy: actor("2", "Sam Owner"), completedAt: NOW }] }), { saved: db.saved });
    for (const status of [STATUS, "Sam has it.", "Finished by Sam."]) {
      expect(await boardAgentLine(changed, { taskId: 41, status, agent: "Maya" })).toEqual({ line: "Krystle's running late for Jane. Can someone let her know?", pending: false });
    }
    await settleBoardAgentLinesForTests();
    expect(create).toHaveBeenCalledTimes(1);
    expect(db.saved.size).toBe(1);
  });

  it("saves the line with its agent, card and the card's own time; a restart or release never writes it again", async () => {
    create.mockResolvedValue(answer("Krystle's running late for Jane. Can someone let her know?"));
    const db = fakeDb(task());
    await boardAgentLine(db, { taskId: 41, status: STATUS, agent: "Maya" }); await settleBoardAgentLinesForTests();
    expect([...db.saved.values()]).toEqual([{ cardKey: "message:41", cardKind: "task", agent: "Maya", line: "Krystle's running late for Jane. Can someone let her know?",
      cardPostedAtMs: task().receivedAt, createdAtMs: expect.any(Number) }]);
    resetBoardAgentLinesForTests(); // the server restarted: nothing in memory
    expect(await boardAgentLine(db, { taskId: 41, status: "Finished by Sam." })).toEqual({ line: "Krystle's running late for Jane. Can someone let her know?", pending: false });
    // The same card shown through the general card lookup gets the same saved line.
    expect(await boardCardLine(db, { messageId: 41, status: "anything", agent: "Maya" })).toEqual({ line: "Krystle's running late for Jane. Can someone let her know?", pending: false });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("a saved line is shown even with no AI key (nothing is asked of the AI)", async () => {
    const db = fakeDb(task());
    db.saved.set("message:41", { cardKey: "message:41", cardKind: "task", agent: "Maya", line: "Saved earlier.", cardPostedAtMs: 1, createdAtMs: 2 });
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    expect(await boardAgentLine(db, { taskId: 41, status: STATUS })).toEqual({ line: "Saved earlier.", pending: false });
    expect(create).not.toHaveBeenCalled();
  });

  it("no duplicates: many boards asking at once write one line and save one row", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    create.mockImplementation(async () => { await gate; return answer("One line only."); });
    const db = fakeDb(task());
    await Promise.all(Array.from({ length: 6 }, (_, i) => boardAgentLine(db, { taskId: 41, status: `${STATUS} ${i}` })));
    await Promise.all(Array.from({ length: 6 }, () => boardCardLine(db, { messageId: 41, status: STATUS, agent: "Maya" })));
    release();
    await settleBoardAgentLinesForTests();
    expect(create).toHaveBeenCalledTimes(1);
    expect(db.saved.size).toBe(1);
    expect(db.statements.filter((statement) => statement.includes("INSERT INTO board_agent_lines"))).toHaveLength(1);
  });

  it("if another server saved the card's line first, that line is kept and shown (never a second one)", async () => {
    create.mockResolvedValue(answer("Our late answer."));
    const db = fakeDb(task());
    const first = boardAgentLine(db, { taskId: 41, status: STATUS });
    await first;
    db.saved.set("message:41", { cardKey: "message:41", cardKind: "task", agent: "Maya", line: "Saved first elsewhere.", cardPostedAtMs: 1, createdAtMs: 2 });
    await settleBoardAgentLinesForTests();
    expect(await boardAgentLine(db, { taskId: 41, status: STATUS })).toEqual({ line: "Saved first elsewhere.", pending: false });
    expect(db.saved.size).toBe(1);
  });

  it("if saving fails the line is still shown from memory (the card is never blocked)", async () => {
    create.mockResolvedValue(answer("Shown anyway."));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const db = fakeDb(task(), { failSave: true });
    await boardAgentLine(db, { taskId: 41, status: STATUS }); await settleBoardAgentLinesForTests();
    expect(await boardAgentLine(db, { taskId: 41, status: STATUS })).toEqual({ line: "Shown anyway.", pending: false });
    warn.mockRestore();
  });

  it("cards with no message of their own are named by the board: one line per card, whatever they show later", async () => {
    create.mockResolvedValue(answer("Dana asked for a manager about today's cleaning."));
    const db = fakeDb(null);
    const card = { subject: "Needs a manager", agent: "Maya", phone: "+13025550111", since: NOW - 60_000, cardId: "escalation:phone:+13025550111:1" };
    await boardNoteLine({ ...card, status: "First look." }, db); await settleBoardAgentLinesForTests();
    expect(await boardNoteLine({ ...card, status: "Today's cleaning: Finished." }, db)).toEqual({ line: "Dana asked for a manager about today's cleaning.", pending: false });
    expect([...db.saved.values()][0]).toMatchObject({ cardKey: "note:escalation:phone:+13025550111:1", cardKind: "note", agent: "Maya", cardPostedAtMs: card.since });
    // A new escalation is a new card with its own line.
    create.mockResolvedValue(answer("Dana's back asking for a manager."));
    await boardNoteLine({ ...card, cardId: "escalation:phone:+13025550111:2", status: "Again." }, db); await settleBoardAgentLinesForTests();
    expect(db.saved.size).toBe(2);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("every waiting line is written at once: no limit on how many at a time (owner, 2026-12-18)", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    create.mockImplementation(async () => { await gate; return answer("Felix has this one covered for now."); });
    for (let i = 0; i < 8; i += 1) await boardNoteLine({ subject: "Which board?", agent: "Felix", status: `card ${i}`, cardId: `sort:phone:+1302555010${i}` });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(create).toHaveBeenCalledTimes(8);
    release();
    await settleBoardAgentLinesForTests();
  });

  it("a line the AI could not write keeps the card waiting and is tried again a minute later (no daily cap)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const db = fakeDb(task());
      create.mockRejectedValueOnce(new Error("overloaded"));
      vi.spyOn(console, "warn").mockImplementation(() => {});
      await boardAgentLine(db, { taskId: 41, status: STATUS }); await settleBoardAgentLinesForTests();
      // Still waiting: the board keeps checking.
      expect(await boardAgentLine(db, { taskId: 41, status: STATUS })).toEqual({ line: null, pending: true });
      expect(create).toHaveBeenCalledTimes(1);
      vi.setSystemTime(Date.now() + 61_000);
      create.mockResolvedValue(answer("Krystle's running late for Jane. Can someone let Jane know?"));
      expect(await boardAgentLine(db, { taskId: 41, status: STATUS })).toEqual({ line: null, pending: true });
      await settleBoardAgentLinesForTests();
      expect((await boardAgentLine(db, { taskId: 41, status: STATUS })).line).toContain("running late");
      expect(create).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it("with no AI key and nothing saved, the card shows no line (never a fixed line) and only the saved line is looked up", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    const db = fakeDb(task());
    expect(await boardAgentLine(db, { taskId: 41, status: STATUS })).toEqual({ line: null, pending: false });
    expect(db.statements).toHaveLength(1);
    expect(db.statements[0]).toMatch(/^SELECT line FROM board_agent_lines WHERE cardKey = \?+ LIMIT 1$/);
    expect(create).not.toHaveBeenCalled();
  });

  it("a failed or unreadable answer keeps the card waiting (no line) and does not ask again straight away", async () => {
    create.mockRejectedValueOnce(new Error("overloaded"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const db = fakeDb(task());
    await boardAgentLine(db, { taskId: 41, status: STATUS }); await settleBoardAgentLinesForTests();
    expect(await boardAgentLine(db, { taskId: 41, status: STATUS })).toEqual({ line: null, pending: true });
    expect(create).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("missing tasks are left alone; old cards get a line too (owner: the agents always write their line)", async () => {
    expect(await boardAgentLine(fakeDb(null), { taskId: 41, status: STATUS })).toEqual({ line: null, pending: false });
    expect(create).not.toHaveBeenCalled();
    create.mockResolvedValue(answer("That one's from a few weeks back and it's all sorted."));
    expect(await boardAgentLine(fakeDb(task({ receivedAt: NOW - 20 * 24 * 60 * 60_000 })), { taskId: 41, status: STATUS })).toEqual({ line: null, pending: true });
  });

  it("the only write is the one saved line in board_agent_lines: tasks, messages and other tables are only read", async () => {
    create.mockResolvedValue(answer("All handled, Jane knows."));
    const db = fakeDb(task(), { history: [{ role: "user", content: "Running late", ts: NOW - 5 * 60_000 }] });
    await boardAgentLine(db, { taskId: 41, status: STATUS }); await settleBoardAgentLinesForTests();
    await boardAgentLine(db, { taskId: 41, status: STATUS });
    const writes = db.statements.filter((statement) => !/^SELECT /.test(statement.trim()));
    expect(writes).toHaveLength(1);
    expect(writes[0].trim()).toMatch(/^INSERT INTO board_agent_lines \(cardKey, cardKind, agent, line, cardPostedAtMs, createdAtMs\)/);
    expect(writes[0]).toContain("ON DUPLICATE KEY UPDATE id = id");
  });
});

describe("what the AI is given and what is accepted back", () => {
  it("facts: who, steps done or open, whether our reply was sent, the conversation and the current state; no phone numbers", () => {
    const facts = taskFacts(task({ items: [
      { id: "i1", title: "Let Jane know", evidenceQuote: "late", completedBy: actor("1", "Instinct AI"), completedAt: 1 },
      { id: "i2", title: "Move the 1pm", evidenceQuote: "late", completedBy: null, completedAt: null },
    ] }), { status: STATUS, isCleaner: true, conversation: ["Them: Running late", "Us: Thanks!"] });
    expect(facts).toContain("- Let Jane know: done by Instinct");
    expect(facts).toContain("- Move the 1pm: still open");
    expect(facts).toContain("Task: nobody has taken it yet");
    expect(facts).toContain("Our AI already replied: Thanks Krystle, I'll let Jane know.");
    expect(facts).toContain("The conversation since this request (oldest first):\nThem: Running late\nUs: Thanks!");
    expect(facts).not.toContain("2025550148");
    expect(taskFacts(task({ reply: { text: "Draft", status: "prepared", providerMessageId: null } }), { status: STATUS, isCleaner: false, conversation: [] }))
      .toContain("Our AI's reply has not been sent.");
  });

  it("the answer: dashes swapped, never cut short (owner: no limits), empty or wrong answers refused", () => {
    expect(readLineAnswer({ line: "Krystle's late — Jane knows." })).toBe("Krystle's late , Jane knows.");
    expect(readLineAnswer({ line: "x".repeat(400) })!.length).toBe(400);
    expect(LINE_INSTRUCTIONS).not.toMatch(/under \d+ characters/);
    // Owner, 2026-12-18: no minimum length; only an empty answer is refused.
    expect(readLineAnswer({ line: "On it." })).toBe("On it.");
    expect(readLineAnswer({ line: "   " })).toBeNull();
    expect(readLineAnswer({ text: "Krystle's late" })).toBeNull();
    expect(readLineAnswer(null)).toBeNull();
  });

  it("reads everything about the card in full: no character limits on what the AI is given (owner, 2026-12-18)", () => {
    const long = "word ".repeat(2000).trim();
    const call = taskFacts(task({ sourceText: long, title: long, reply: { text: long, status: "sent", providerMessageId: "x" } }),
      { status: long, isCleaner: false, conversation: [`Them: ${long}`] });
    expect(call.split(long).length - 1).toBe(5);
    expect(read("server/boardAgentLines.ts")).not.toMatch(/\.slice\(0, (7000|2500|12)\)|slice\(-8\)/);
    const router = read("server/opsChatRouter.ts");
    for (const name of ["boardAgentLine", "boardCardLine", "boardNoteLine"]) {
      const input = router.match(new RegExp(`${name}: opsChatProcedure\\s*\\.input\\(z\\.object\\(\\{([^}]*)\\}`))![1];
      expect(input).not.toContain(".max(");
    }
    expect(read("client/src/baseboard/BoardCard.tsx")).not.toMatch(/status\.slice\(0,/);
    expect(read("client/src/components/ClaudeCustomerTasks.tsx")).not.toMatch(/status: status\.slice\(0,/);
  });

  it("the conversation: Instinct's own window and shape, each message with its turnIndex, time and sender (owner, 2026-12-19)", async () => {
    create.mockResolvedValue(answer("Krystle's running late, Jane knows."));
    const t = task();
    const older = Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `Older message ${i}`, ts: t.receivedAt - (40 - i) * 60 * 60_000 }));
    const db = fakeDb(t, { history: [
      { role: "user", content: "Old question from last month", ts: t.receivedAt - 30 * 24 * 60 * 60_000 },
      ...older,
      { role: "user", content: "Running about 15 min late to the 10am, sorry!", ts: t.receivedAt },
      { role: "assistant", content: "Thanks Krystle, I'll let Jane know.", ts: t.receivedAt + 60_000, senderName: "Instinct" },
      { role: "user", content: "Actually make it 30 minutes", ts: t.receivedAt + 3 * 60 * 60_000 },
    ] });
    await boardAgentLine(db, { taskId: 41, status: STATUS }); await settleBoardAgentLinesForTests();
    const facts = create.mock.calls[0][0].messages[0].content as string;
    const payload = JSON.parse(facts.split("\n").find((line) => line.startsWith("{"))!);
    // 34 messages: Instinct shows the last 30 and says how many older ones are not shown.
    expect(payload.earlierMessagesOmitted).toBe(4);
    expect(facts).not.toContain("Old question from last month");
    expect(payload.originalConversation).toHaveLength(30);
    expect(payload.originalConversation.at(-3)).toEqual({ turnIndex: 31, role: "user", content: "Running about 15 min late to the 10am, sorry!", ts: t.receivedAt });
    expect(payload.originalConversation.at(-2)).toMatchObject({ turnIndex: 32, role: "assistant", senderName: "Instinct" });
    expect(payload.originalConversation.at(-1)).toMatchObject({ turnIndex: 33, content: "Actually make it 30 minutes" });
    expect(payload.contact).toMatchObject({ displayName: "Krystle Example" });
    // Nothing is hidden (owner, 2026-12-19: "at some point they will have to call or text a client").
    expect(facts).toContain("2025550148");
    expect(facts).toContain("The conversation is with: Krystle Example.");
  });

  it("a line belongs to its card only, never to what the card shows", () => {
    expect(cardLineKey("message", 41)).toBe("message:41");
    expect(cardLineKey("note", "lead:7:replied:123")).toBe("note:lead:7:replied:123");
    const long = cardLineKey("note", "x".repeat(400));
    expect(long.length).toBeLessThanOrEqual(255);
    expect(long).toBe(cardLineKey("note", "x".repeat(400)));
    expect(read("server/boardAgentLines.ts")).not.toMatch(/export function (lineKey|cardKey|noteKey)\b/);
  });

  it("instructions keep the AI honest: first person, only what is marked done, no invented facts", () => {
    expect(LINE_INSTRUCTIONS).toContain("in the first person");
    expect(LINE_INSTRUCTIONS).toContain("Only say something was done if the facts mark it done or sent.");
    expect(LINE_INSTRUCTIONS).toContain("Never invent names, times, prices, addresses or promises.");
  });
});

describe("where it is wired (display only)", () => {
  const card = read("client/src/components/ClaudeCustomerTasks.tsx");
  const router = read("server/opsChatRouter.ts");
  it("only board cards ask for the AI line, and there is no line (no typing, no fixed line) until it is ready", () => {
    expect(card).toContain("const boardLine = <BoardAgentLine taskId={task.id} status={intro.line} agent={announcer.name} />;");
    expect(card).toContain("<NoLineYet />");
    expect(card).not.toMatch(/is typing/);
    expect(card).not.toContain("fallback={intro.line}");
    expect(card.match(/<BoardAgentLine /g)?.length).toBe(1);
    expect(card).toContain("const boardCard = boardFeed ? <BoardDelivered name={announcer.name} photo={announcer.photo} time={feedTime(task.receivedAt)} line={boardLine}>");
  });
  it("the lookup is a read-only query and the old Command Chat page never uses it", () => {
    expect(router).toMatch(/boardAgentLine: opsChatProcedure\n\s+\.input\(z\.object\(\{ taskId: z\.number\(\)\.int\(\)\.positive\(\), status: z\.string\(\), agent: [^\n]+\}\)\)\n\s+\.query\(/);
    for (const page of ["client/src/pages/CommandChat.tsx", "client/src/pages/CommandChatExactLive.tsx"]) {
      try { expect(read(page)).not.toContain("boardAgentLine"); } catch (error: any) { if (error?.code !== "ENOENT") throw error; }
    }
    // Owner-approved 2026-12-19: the only write is saving a new line; a saved line is never updated or deleted.
    const source = read("server/boardAgentLines.ts").replace("ON DUPLICATE KEY UPDATE id = id", "");
    expect(source.match(/\bINSERT INTO (\w+)/g)).toEqual(["INSERT INTO board_agent_lines"]);
    expect(source).not.toMatch(/\b(UPDATE|DELETE)\b/);
  });
});

describe("migration 0091: the saved lines table (owner-approved 2026-12-19)", () => {
  // 2026-12-23: no longer the last one (0092/0093 group texts follow), so it is found by its id, as 0090's test does.
  it("adds one new table and changes nothing else, registered in the manifest with its checksum and postconditions", () => {
    const manifest = JSON.parse(read("server/versioned-migrations/manifest.json"));
    const ids = manifest.migrations.map((m: { id: string }) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.indexOf("0091_create_board_agent_lines")).toBe(ids.indexOf("0090_create_conversation_boards") + 1);
    const entry = manifest.migrations.find((m: { id: string }) => m.id === "0091_create_board_agent_lines");
    const sqlText = read(`server/versioned-migrations/${entry.sqlFile}`);
    expect(entry).toMatchObject({ mode: "create-table", replayMode: "verified-idempotent", sha256: createHash("sha256").update(sqlText).digest("hex") });
    expect(sqlText).toContain("CREATE TABLE IF NOT EXISTS `board_agent_lines`");
    expect((sqlText.match(/CREATE TABLE/g) ?? []).length).toBe(1);
    expect(sqlText).not.toMatch(/\b(DROP|ALTER|DELETE|UPDATE|INSERT)\b/i);
    const post = JSON.parse(read(`server/versioned-migrations/${entry.postconditionsFile}`));
    expect(post.table).toBe("board_agent_lines");
    for (const column of post.columns) expect(sqlText, column.name).toContain(`${column.name} `);
    expect(post.columns.map((column: { name: string }) => column.name)).toEqual(["id", "cardKey", "cardKind", "agent", "line", "cardPostedAtMs", "createdAtMs"]);
    expect(post.indexes.map((index: { name: string }) => index.name)).toEqual(["PRIMARY", "uq_bal_card"]);
  });

  it("no new scheduled job: lines are written when a board shows the card", () => {
    expect(read("server/internalCron.ts")).not.toContain("boardAgentLines");
    expect(read("server/internalCron.ts")).not.toContain("board_agent_lines");
  });
});

// Owner, 2026-12-30: "the language of the agents is always \"can someone handle this\" vs \"i'm working on this now\"" and
// "if it's something they are doing the language should reflect it".
describe("an agent working a card says what it is doing", () => {
  it("the facts tell Maya the card is hers, and the instructions say to speak in the first person, not ask someone", async () => {
    const facts = taskFacts(task(), { status: "Open", isCleaner: false, conversation: [], handling: "Maya" });
    expect(facts).toContain("Task: you (Maya) are handling this yourself right now; nobody else needs to pick it up");
    expect(facts).not.toContain("nobody has taken it yet");
    expect(taskFacts(task(), { status: "Open", isCleaner: false, conversation: [] })).toContain("Task: nobody has taken it yet");
    expect(LINE_INSTRUCTIONS).toContain("When the facts say you are handling this card yourself, say in the first person what you are doing about it now");
    expect(LINE_INSTRUCTIONS).toContain("Never ask someone else to do what you are doing.");
    expect(LINE_INSTRUCTIONS).toContain("Only if something is still open that you are not handling, say plainly what someone needs to do");
  });
  it("only while Maya works it: not once a person has it, not when finished, not for another agent's line", async () => {
    expect(await handledBy(task(), "Maya")).toBe("Maya");
    expect(await handledBy(task({ status: "claimed", owner: actor("maya-ai", "Maya") }), "Maya")).toBe("Maya");
    expect(await handledBy(task({ status: "claimed", owner: actor("staff-1", "Pat Fictional") }), "Maya")).toBeNull();
    expect(await handledBy(task({ status: "done", completedBy: actor("maya-ai", "Maya") }), "Maya")).toBeNull();
    expect(await handledBy(task(), "Felix")).toBeNull();
    // Instinct already handled every step (the "Handled" card): nothing for Maya to do.
    expect(await handledBy(task({ items: [{ id: "i1", title: "Done", evidenceQuote: "x", completedBy: actor("leadflow-ai", "LeadFlow AI"), completedAt: NOW }] }), "Maya")).toBeNull();
  });
});

describe("AI cost Phase 3: the card line's model (owner-approved 2026-12-31)", () => {
  it("by default Haiku 5.5 writes the line; if it can't, Sonnet 5.6 writes it, once", async () => {
    setAiModelReader(async () => "");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    create.mockRejectedValueOnce(new Error("overloaded")).mockResolvedValue(answer("The team is running about 15 minutes late. Can someone let the customer know?"));
    const db = fakeDb(task());
    await boardAgentLine(db, { taskId: 41, status: STATUS }); await settleBoardAgentLinesForTests();
    expect(await boardAgentLine(db, { taskId: 41, status: STATUS })).toEqual({ line: "The team is running about 15 minutes late. Can someone let the customer know?", pending: false });
    expect(create.mock.calls.map((call) => call[0].model)).toEqual(["claude-haiku-5-5", SESSION_MODEL_ID]);
    warn.mockRestore();
  });
});
