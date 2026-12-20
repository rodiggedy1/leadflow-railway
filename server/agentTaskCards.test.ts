// Cards an AI teammate makes while doing what someone asked on a board (owner-approved 2026-12-20, "Approve 1 and 2"):
// 1. the card's line is written knowing who asked, that the agent made the card itself and what the agent did;
// 2. the card shows "Rohan asked" and the request itself, not "Austin said" with the board prefix.
// Every other task (customer texts, emails, calls, Instinct) reads exactly as before. Invented data only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const create = vi.fn();
vi.mock("@anthropic-ai/sdk", () => ({ default: class { messages = { create }; } }));

import { agentRequest, agentRequestMessageId } from "../shared/agentRequest";
import { AGENT_REPLY_WAIT_MS, boardAgentLine, resetBoardAgentLinesForTests, settleBoardAgentLinesForTests, taskFacts } from "./boardAgentLines";

const read = (path: string) => readFileSync(resolve(__dirname, "..", path), "utf8");
const NOW = Date.now();
const REQUEST = "@Maya can you change Austin Example to 2:30 pm and text Austin and ask him if 2:30 pm is ok, let him know the team is running late today and apologize.";
const agentTask = (extra: any = {}): any => ({ id: 77, version: 1, kind: "claude_customer_task", sessionId: 9, customerName: "Austin Example", customerPhone: "+12025550161",
  sourceMessageId: "maya-chat:900:booking:1", sourceText: `Rohan Owner in the Same day operations board: ${REQUEST}`, receivedAt: NOW - 30_000,
  receivingPhoneNumberId: "PN1", receivingPhoneNumber: "+12025550100", title: "Reschedule today's cleaning to 2:30 PM",
  items: [{ id: "item-1", title: "Reschedule today's cleaning to 2:30 PM", evidenceQuote: REQUEST, completedBy: null, completedAt: null }],
  status: "unclaimed", owner: null, claimedAt: null, completedAt: null, completedBy: null, completionNote: null,
  reply: { text: "No reply was sent for this message.", status: "suppressed", providerMessageId: null }, activity: [{ action: "created", actor: null, at: 1, note: null }], ...extra });
const MAYA_ANSWER = "@Rohan Owner I moved Austin Example's cleaning today from 12:30 to 2:30 PM. I also texted him that the team is running late, apologized, and asked if 2:30 works.";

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
/** A pretend database: the task card, the agent's answer on the board (or none yet) and the saved lines. */
function fakeDb(task: any, reply: { body: string } | null) {
  const saved = new Map<string, string>();
  const replyReads: unknown[][] = [];
  return {
    saved, replyReads,
    execute: async (query: any) => {
      const { text, params } = flatten(query);
      if (text.includes("INSERT INTO board_agent_lines")) { if (!saved.has(params[0] as string)) saved.set(params[0] as string, params[3] as string); return [{ affectedRows: 1 }]; }
      if (text.includes("FROM board_agent_lines")) { const line = saved.get(params[0] as string); return [line ? [{ line }] : []]; }
      if (text.includes("authorRole = 'agent'")) { replyReads.push(params); return [reply ? [reply] : []]; }
      if (text.includes("FROM ops_chat_messages")) return [[{ id: task.id, quickAction: "claude_customer_task", body: "", createdAt: new Date(task.receivedAt), metadata: JSON.stringify({ taskId: task.id, task }) }]];
      return [[]];
    },
  };
}
const answer = (line: string) => ({ id: "msg_invented", model: "claude-sonnet-5-5", stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 },
  content: [{ type: "text", text: JSON.stringify({ line }) }] });
const STATUS = "Moved to Sunday 2:30 PM with Team Example.";

beforeEach(async () => { await settleBoardAgentLinesForTests(); resetBoardAgentLinesForTests(); create.mockReset(); vi.stubEnv("ANTHROPIC_API_KEY", "test-key-invented"); });
afterEach(() => { vi.unstubAllEnvs(); });

describe("which cards an agent made from a board request", () => {
  it("reads Maya's and a board teammate's cards: who asked, where, and the request itself", () => {
    expect(agentRequest(agentTask())).toEqual({ agent: "Maya", asker: "Rohan Owner", place: "the Same day operations board", request: REQUEST });
    expect(agentRequest({ sourceMessageId: "board-ai:amara:901:booking:2", sourceText: "Rohan Owner in the Human resources board: move Austin to 3" }))
      .toEqual({ agent: "Amara", asker: "Rohan Owner", place: "the Human resources board", request: "move Austin to 3" });
    expect(agentRequest({ sourceMessageId: "maya-chat:902:booking:1", sourceText: "Sam Example in Command Chat: skip Ana's cleaning" }))
      .toEqual({ agent: "Maya", asker: "Sam Example", place: "Command Chat", request: "skip Ana's cleaning" });
    expect(agentRequestMessageId("maya-chat:900:booking:1")).toBe(900);
    expect(agentRequestMessageId("board-ai:amara:901:booking:2")).toBe(901);
  });
  it("every other task is left alone: customer texts, calls, emails, Instinct", () => {
    for (const id of ["m1", "AC123", "call:vapi:abc", "gmail:xyz", "eta-mission:3"]) {
      expect(agentRequest({ sourceMessageId: id, sourceText: "Rohan Owner in the Same day operations board: hi" })).toBeNull();
      expect(agentRequestMessageId(id)).toBeNull();
    }
    // A customer whose text happens to look like a board request is still the customer.
    expect(agentRequest({ sourceMessageId: "m1", sourceText: "Jane in the kitchen: please clean the oven" })).toBeNull();
  });
});

describe("1. the line is written knowing what really happened", () => {
  it("says who asked whom, that the agent made the card, the request and the agent's answer; never 'their message'", () => {
    const facts = taskFacts(agentTask(), { status: STATUS, isCleaner: false, conversation: [], agentReply: MAYA_ANSWER });
    expect(facts).toContain("Customer: Austin Example");
    expect(facts).toContain("Came in by: Rohan Owner asked Maya in the Same day operations board. Maya made this card while doing it; it is not a message from the customer.");
    expect(facts).toContain(`Rohan Owner's request to Maya: ${REQUEST}`);
    expect(facts).toContain(`Maya's answer to Rohan Owner after doing it: ${MAYA_ANSWER}`);
    expect(facts).not.toContain("Their message:");
    expect(facts).not.toContain("From: Austin Example");
    expect(facts).not.toContain("Our AI's reply has not been sent.");
    expect(taskFacts(agentTask(), { status: STATUS, isCleaner: false, conversation: [] })).toContain("Maya hasn't answered Rohan Owner yet.");
  });
  it("a customer's own text reads exactly as before", () => {
    const facts = taskFacts(agentTask({ sourceMessageId: "m1", sourceText: "Can you move me to 2:30?", reply: { text: "Sure!", status: "sent", providerMessageId: "x" } }),
      { status: STATUS, isCleaner: false, conversation: [] });
    expect(facts).toContain("From: Austin Example");
    expect(facts).toContain("Came in by: text message");
    expect(facts).toContain("Their message: Can you move me to 2:30?");
    expect(facts).toContain("Our AI already replied: Sure!");
  });
  it("waits for the agent's answer on the board, then writes the line once with it", async () => {
    create.mockResolvedValue(answer("Done: Austin's moved to 2:30 and I've texted him with an apology."));
    const waiting = fakeDb(agentTask(), null);
    expect(await boardAgentLine(waiting, { taskId: 77, status: STATUS, agent: "Maya" })).toEqual({ line: null, pending: true });
    await settleBoardAgentLinesForTests();
    expect(create).not.toHaveBeenCalled();
    expect(waiting.replyReads[0]).toEqual([900, "Maya", 900]);

    const answered = fakeDb(agentTask(), { body: MAYA_ANSWER });
    expect(await boardAgentLine(answered, { taskId: 77, status: STATUS, agent: "Maya" })).toEqual({ line: null, pending: true });
    await settleBoardAgentLinesForTests();
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0].messages[0].content).toContain(`Maya's answer to Rohan Owner after doing it: ${MAYA_ANSWER}`);
    expect(await boardAgentLine(answered, { taskId: 77, status: STATUS, agent: "Maya" })).toEqual({ line: "Done: Austin's moved to 2:30 and I've texted him with an apology.", pending: false });
  });
  it("never waits forever: after the wait the line is written without the answer", async () => {
    create.mockResolvedValue(answer("Rohan asked me to move Austin to 2:30."));
    const old = fakeDb(agentTask({ receivedAt: NOW - AGENT_REPLY_WAIT_MS - 1_000 }), null);
    await boardAgentLine(old, { taskId: 77, status: STATUS, agent: "Maya" });
    await settleBoardAgentLinesForTests();
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0].messages[0].content).toContain("Maya hasn't answered Rohan Owner yet.");
  });
  it("other tasks never wait for an agent", async () => {
    create.mockResolvedValue(answer("Austin asked to move to 2:30."));
    const db = fakeDb(agentTask({ sourceMessageId: "m1", sourceText: "Can you move me to 2:30?" }), null);
    await boardAgentLine(db, { taskId: 77, status: STATUS, agent: "Maya" });
    await settleBoardAgentLinesForTests();
    expect(create).toHaveBeenCalledTimes(1);
    expect(db.replyReads).toEqual([]);
  });
});

describe("2. the card says who asked", () => {
  it("board card: 'Rohan asked' and the request without the board prefix; customers still 'said'", () => {
    const tasks = read("client/src/components/ClaudeCustomerTasks.tsx");
    expect(tasks).toContain("const source = agentRequest(task)?.request || latestTaskText(task)?.trim() || task.items[0]?.evidenceQuote?.trim() || \"\";");
    expect(tasks).toContain("<CardPanel label={askerFirst && excerpt ? `${askerFirst} asked` : bookingView && excerpt ? `${first} said` : undefined}>");
  });
  it("task popup: the same label and words", () => {
    const tasks = read("client/src/components/ClaudeCustomerTasks.tsx");
    expect(tasks).toContain('"email" in task ? "Customer email" : askerFirst ? `${askerFirst} asked` : "Customer message"}>');
    expect(tasks).toContain("`“${askedBy?.request || task.sourceText.trim()}”`");
    const booking = read("client/src/components/ClaudeBookingChangePanel.tsx");
    expect(booking).toContain("said = asked?.request || task.sourceText?.trim();");
    expect(booking).toContain("<PopupMessage label={asked ? `${asked.asker.split(/\\s+/)[0] || asked.asker} asked` : undefined}>“{said}”</PopupMessage>");
  });
});
