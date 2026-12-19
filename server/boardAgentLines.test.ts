import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const create = vi.fn();
vi.mock("@anthropic-ai/sdk", () => ({ default: class { messages = { create }; } }));

import { MESSAGES_API_EFFORT, MESSAGES_API_MAX_TOKENS, SESSION_MODEL_ID } from "./instinct/claudeAgentClient";
import {
  LINE_INSTRUCTIONS, LINE_SCHEMA, agentInstructions, boardAgentLine, boardNoteLine, lineKey, readLineAnswer,
  resetBoardAgentLinesForTests, settleBoardAgentLinesForTests, taskFacts,
} from "./boardAgentLines";

const read = (path: string) => readFileSync(resolve(__dirname, "..", path), "utf8");
const NOW = Date.now();
const actor = (id: string, name: string) => ({ id, name });
const task = (extra: any = {}): any => ({ id: 41, version: 1, kind: "claude_customer_task", sessionId: 7, customerName: "Krystle Example", customerPhone: "+12025550148",
  sourceMessageId: "m1", sourceText: "Running about 15 min late to the 10am, sorry!", receivedAt: NOW - 5 * 60_000, receivingPhoneNumberId: "PN1", receivingPhoneNumber: "+12025550100",
  title: "Cleaner running late: customer texted", items: [{ id: "i1", title: "Let Jane know the team is running late", evidenceQuote: "Running about 15 min late", completedBy: null, completedAt: null }],
  status: "unclaimed", owner: null, claimedAt: null, completedAt: null, completedBy: null, completionNote: null,
  reply: { text: "Thanks Krystle, I'll let Jane know.", status: "sent", providerMessageId: "x" }, activity: [{ action: "created", actor: null, at: 1, note: null }], ...extra });

/** A pretend database: answers the three reads and records every statement it is given. */
function fakeDb(stored: any, { cleaner = true, history = [] as any[] } = {}) {
  const statements: string[] = [];
  const db = {
    statements,
    execute: async (query: any) => {
      const text = (query?.queryChunks ?? []).map((chunk: any) => (Array.isArray(chunk?.value) ? chunk.value.join("") : "")).join("?");
      statements.push(text);
      if (text.includes("FROM ops_chat_messages")) return [stored ? [{ metadata: JSON.stringify({ taskId: stored.id, task: stored }) }] : []];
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

beforeEach(() => { resetBoardAgentLinesForTests(); create.mockReset(); vi.stubEnv("ANTHROPIC_API_KEY", "test-key-invented"); });
afterEach(() => { vi.unstubAllEnvs(); });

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
    expect(request.system[0].text).toBe(agentInstructions("Maya"));
    expect(request.system[0].text.startsWith(LINE_INSTRUCTIONS)).toBe(true);
    expect(request.output_config.format.schema).toEqual(LINE_SCHEMA);
    expect(request.messages[0].content).toContain("From: Krystle Example (one of our cleaners)");
    expect(request.messages[0].content).toContain(`What LeadFlow shows right now: ${STATUS}`);
  });

  it("writes the line again when the card changes (claimed, a step done, a new status line)", async () => {
    create.mockResolvedValue(answer("First version of the line."));
    let db = fakeDb(task());
    await boardAgentLine(db, { taskId: 41, status: STATUS }); await settleBoardAgentLinesForTests();
    create.mockResolvedValue(answer("Sam's on it now."));
    db = fakeDb(task({ status: "claimed", owner: actor("2", "Sam Owner"), claimedAt: NOW }));
    expect(await boardAgentLine(db, { taskId: 41, status: STATUS })).toEqual({ line: null, pending: true });
    await settleBoardAgentLinesForTests();
    expect((await boardAgentLine(db, { taskId: 41, status: STATUS })).line).toBe("Sam's on it now.");
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("every waiting line is written at once: no limit on how many at a time (owner, 2026-12-18)", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    create.mockImplementation(async () => { await gate; return answer("Felix has this one covered for now."); });
    for (let i = 0; i < 8; i += 1) await boardNoteLine({ subject: "Which board?", agent: "Felix", status: `card ${i}` });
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

  it("with no AI key it does nothing and the card shows no line (never a fixed line)", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    const db = fakeDb(task());
    expect(await boardAgentLine(db, { taskId: 41, status: STATUS })).toEqual({ line: null, pending: false });
    expect(db.statements).toEqual([]);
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

  it("only ever reads: no insert, update or delete is sent to the database", async () => {
    create.mockResolvedValue(answer("All handled, Jane knows."));
    const db = fakeDb(task(), { history: [{ role: "user", content: "Running late", ts: NOW - 5 * 60_000 }] });
    await boardAgentLine(db, { taskId: 41, status: STATUS }); await settleBoardAgentLinesForTests();
    await boardAgentLine(db, { taskId: 41, status: STATUS });
    expect(db.statements.length).toBeGreaterThan(0);
    for (const statement of db.statements) expect(statement.trim()).toMatch(/^SELECT /);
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

  it("the conversation: the message that created the card and everything after it, nothing older (owner-agreed 2026-12-18)", async () => {
    create.mockResolvedValue(answer("Krystle's running late, Jane knows."));
    const t = task();
    const db = fakeDb(t, { history: [
      { role: "user", content: "Old question from last month", ts: t.receivedAt - 30 * 24 * 60 * 60_000 },
      { role: "user", content: "Running about 15 min late to the 10am, sorry!", ts: t.receivedAt },
      { role: "assistant", content: "Thanks Krystle, I'll let Jane know.", ts: t.receivedAt + 60_000 },
      { role: "user", content: "Actually make it 30 minutes", ts: t.receivedAt + 3 * 60 * 60_000 },
    ] });
    await boardAgentLine(db, { taskId: 41, status: STATUS }); await settleBoardAgentLinesForTests();
    const facts = create.mock.calls[0][0].messages[0].content as string;
    expect(facts).not.toContain("Old question from last month");
    // Each message carries its time (the customer picture, owner-approved 2026-12-18).
    expect(facts).toMatch(/Them \([^)]+\): Running about 15 min late to the 10am, sorry!\nUs \([^)]+\): Thanks Krystle, I'll let Jane know\.\nThem \([^)]+\): Actually make it 30 minutes/);
  });

  it("the card state key ignores nothing that changes what the line should say", () => {
    const base = lineKey(task(), STATUS);
    expect(lineKey(task(), STATUS)).toBe(base);
    expect(lineKey(task(), `${STATUS} more`)).not.toBe(base);
    expect(lineKey(task({ status: "done", owner: actor("2", "Sam"), completedBy: actor("2", "Sam") }), STATUS)).not.toBe(base);
    expect(lineKey(task({ reply: { text: "x", status: "uncertain", providerMessageId: null } }), STATUS)).not.toBe(base);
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
    expect(read("server/boardAgentLines.ts")).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/);
  });
});
