// Talking back in the morning meeting on a REAL local TiDB (owner-approved 2026-12-20, server/maya/meeting.ts): a request
// from the meeting is posted on the teammate's board, in the thread of their update, the teammate answers it the way they
// answer chat, and the meeting gets their answer. Runs only when AGENT_PLANS_TEST_DB points at a local throwaway database
// (mysql://root@127.0.0.1:<port>/<db>). The AI, texts and team list are test doubles: nothing leaves this machine, nothing
// is texted or called. Invented people and numbers.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

const fakes = vi.hoisted(() => ({ sendSms: vi.fn(async () => ({ success: true, messageId: "MSG_INVENTED" })) }));
vi.mock("./openphone", () => ({ sendSms: fakes.sendSms }));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED" } }));
vi.mock("./sms/appendCsOutboundMessage", () => ({ appendCsOutboundMessage: vi.fn(async () => undefined) }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { answerAsMaya, type MayaClient, type MayaDeps } from "./maya/chat";
import { answerMeetingCall, createMeetingPass, doingItText, MEETING_DO_LINE, MEETING_DO_TOOL_NAME, MEETING_TOOL_NAME, meetingMembers, relayToAgent } from "./maya/meeting";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
const NOW = Date.parse("2026-12-20T13:00:00Z");

const said = (value: string) => ({ stop_reason: "end_turn", content: [{ type: "text", text: value }] });
const script: any[] = [];
const aiCalls: any[] = [];
const client: MayaClient = { create: vi.fn(async (params: any) => {
  aiCalls.push(JSON.parse(JSON.stringify(params)));
  const next = script.shift();
  if (!next) throw new Error("no answer scripted");
  return { usage: { input_tokens: 1, output_tokens: 1 }, ...next } as any;
}) };
const push = vi.fn(async () => undefined);
const chatDeps: MayaDeps = {
  switchOn: async () => true, client: () => client, model: "test-model", system: async (teammate) => `You are ${teammate.name}.`,
  tools: async () => ({ definitions: [], run: async () => ({ output: null }) }), broadcast: vi.fn(), push,
};
const relayDeps = { answer: async (id: number) => { await answerAsMaya(db, id, chatDeps); }, broadcast: vi.fn() };

async function messages(): Promise<any[]> {
  const [rows]: any = await pool.query("SELECT id, channel, authorName, authorRole, body, metadata, threadParentId FROM ops_chat_messages ORDER BY id");
  return rows;
}

run("morning meeting talk-back on a real local TiDB", () => {
  let updateId = 0;
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 8, timezone: "Z" });
    db = drizzle(pool);
    await pool.query("DELETE FROM ops_chat_messages");
    await pool.query("DELETE FROM agents");
    await pool.query("INSERT INTO agents (name, email, passwordHash, isActive) VALUES ('Jo Park', 'jo@example.invalid', 'x', 1)");
    const [result]: any = await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body) VALUES ('outbound-sales', 'Diego', 'agent', 'Morning. Payroll: 2 pay changes after completion.')");
    updateId = Number(result.insertId);
  });
  afterAll(async () => { await pool?.end(); });

  const agents = () => [
    { key: "outbound-sales:Diego", name: "Diego", role: "Payroll", channel: "outbound-sales", report: null, messageId: updateId },
    { key: "outbound-sales:Amara", name: "Amara", role: "Hiring", channel: "outbound-sales", report: null, messageId: null },
  ];

  it("a question in the meeting is posted on the board in the update's thread, answered there as in chat, and the answer comes back", async () => {
    const pass = createMeetingPass("Jo Park", meetingMembers(agents(), ["outbound-sales:Diego", "outbound-sales:Amara"]), NOW);
    script.push(said("Both changes were on **Dec 18**: Team Alba's job went from $120 to $96. See https://example.invalid/x"));
    const answer = await relayToAgent(db, pass, pass.members[0], "Which pay changes happened after the job was done?", relayDeps);
    expect(answer).toBe("Both changes were on Dec 18: Team Alba's job went from $120 to $96. See");
    const rows = await messages();
    const request = rows.find((row) => row.authorName === "Jo Park");
    expect(request).toMatchObject({ channel: "outbound-sales", authorRole: "office", body: "@Diego Which pay changes happened after the job was done?", threadParentId: updateId });
    expect(JSON.parse(request.metadata)).toEqual({ via: "morning_meeting" });
    const reply = rows.find((row) => row.authorName === "Diego" && row.id > request.id);
    expect(reply).toMatchObject({ authorRole: "agent", threadParentId: updateId });
    // Diego read his own update with the question, as he would in the thread.
    expect(JSON.stringify(aiCalls[0].messages)).toContain("2 pay changes after completion");
    expect(fakes.sendSms).not.toHaveBeenCalled();
  });

  it("through the call: the request for Amara (no update today, on the line) goes on her board and her answer is the call's result", async () => {
    const pass = createMeetingPass("Jo Park", meetingMembers(agents(), ["outbound-sales:Amara", "outbound-sales:Diego"]), NOW);
    script.push(said("Three applicants are waiting on an interview."));
    const result = await answerMeetingCall({ pass: pass.token, agent: "outbound-sales:Amara",
      message: { type: "tool-calls", toolCalls: [{ id: "call-1", function: { name: MEETING_TOOL_NAME, arguments: JSON.stringify({ request: "Who is stuck in hiring?" }) } }] } },
    async () => db, relayDeps, NOW);
    expect(result).toEqual({ results: [{ toolCallId: "call-1", result: "Three applicants are waiting on an interview." }] });
    const rows = await messages();
    const request = rows.find((row) => row.body === "@Amara Who is stuck in hiring?");
    expect(request).toMatchObject({ channel: "outbound-sales", authorName: "Jo Park", threadParentId: null });
    expect(rows.some((row) => row.authorName === "Amara" && row.authorRole === "agent" && row.id > request.id)).toBe(true);
    expect(pass.lastKey).toBe("outbound-sales:Amara");
  });

  it("an answer with a PDF: the meeting hears where the full detail is (owner-approved 2026-12-20)", async () => {
    const pass = createMeetingPass("Jo Park", meetingMembers(agents(), ["outbound-sales:Diego"]), NOW);
    script.push(said("Four cleanings won't be paid this week. The full list is in the PDF."));
    const withPdf: MayaDeps = { ...chatDeps, tools: async () => ({ definitions: [], run: async () => ({ output: null }),
      documents: () => JSON.stringify(["https://pub-invented.r2.dev/chat-files/abc123/Unpaid-cleanings-Dec-20.pdf"]) }) };
    const answer = await relayToAgent(db, pass, pass.members[0], "Which cleanings won't be paid?", { answer: async (id: number) => { await answerAsMaya(db, id, withPdf); }, broadcast: vi.fn() });
    expect(answer).toBe("Four cleanings won't be paid this week. The full list is in the PDF.\n\n(The full detail is in a PDF attached to this answer on the Human resources board: Unpaid-cleanings-Dec-20.pdf.)");
    const [rows]: any = await pool.query("SELECT mediaUrl FROM ops_chat_messages WHERE authorName = 'Diego' ORDER BY id DESC LIMIT 1");
    expect(JSON.parse(rows[0].mediaUrl)).toEqual(["https://pub-invented.r2.dev/chat-files/abc123/Unpaid-cleanings-Dec-20.pdf"]);
  });

  it("when the teammate's AI fails, the meeting hears the same note the board shows", async () => {
    const pass = createMeetingPass("Jo Park", meetingMembers(agents(), ["outbound-sales:Amara"]), NOW);
    script.length = 0;
    const answer = await relayToAgent(db, pass, pass.members[0], "Anything else?", relayDeps);
    expect(answer).toContain("Amara couldn't answer");
  });

  it("a slow answer: the meeting hears it is on the board, and the answer is still posted there", async () => {
    const pass = createMeetingPass("Jo Park", meetingMembers(agents(), ["outbound-sales:Amara"]), NOW);
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    script.push(said("Done: all five checked."));
    const slow = { answer: async (id: number) => { await held; await answerAsMaya(db, id, chatDeps); }, broadcast: vi.fn(), waitMs: 50 };
    expect(await relayToAgent(db, pass, pass.members[0], "Check all five.", slow)).toBe("That's taking a while. I'll post the answer on my board.");
    release();
    await vi.waitFor(async () => { expect((await messages()).some((row) => row.body === "Done: all five checked.")).toBe(true); });
    expect(fakes.sendSms).not.toHaveBeenCalled();
  });

  // Owner-approved 2026-12-21: "have it respond first go quiet and then do the thing".
  it("an instruction (do_on_my_board): the meeting hears back at once, and the work is still done and posted on the board", async () => {
    const pass = createMeetingPass("Jo Park", meetingMembers(agents(), ["outbound-sales:Amara"]), NOW);
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    script.push(said("Done: texted the customer."));
    // The meeting says the owner's line through the call's control address (faked here) once the request is checked.
    const spoken: unknown[] = [];
    const floor = { send: async (_url: string, body: Record<string, unknown>) => { spoken.push(body); return { ok: true, status: 200, error: "" }; }, controlWaitMs: 0 };
    const slow = { answer: async (id: number) => { await held; await answerAsMaya(db, id, chatDeps); }, broadcast: vi.fn(), floor };
    const message = { type: "tool-calls", call: { id: "call-1", monitor: { controlUrl: "https://invented.vapi.ai/call-1/control" } },
      toolCallList: [{ id: "d1", name: MEETING_DO_TOOL_NAME, parameters: { request: "yes, text her" } }] };
    const result = await answerMeetingCall({ pass: pass.token, agent: "outbound-sales:Amara", message }, async () => db as any, slow, NOW);
    expect(result).toEqual({ results: [{ toolCallId: "d1", result: doingItText(pass.members[0]) }] });
    expect(spoken).toEqual([{ type: "say", content: MEETING_DO_LINE }]);
    expect((await messages()).some((row) => row.body === "@Amara yes, text her")).toBe(true);
    expect((await messages()).some((row) => row.body === "Done: texted the customer.")).toBe(false);
    release();
    await vi.waitFor(async () => { expect((await messages()).some((row) => row.body === "Done: texted the customer.")).toBe(true); });
    expect(fakes.sendSms).not.toHaveBeenCalled();
  });

  // Owner-approved 2026-12-21: only the teammate with the floor acts.
  it("a request from a teammate without the floor: nothing posted on any board, nothing said, nothing done", async () => {
    const pass = createMeetingPass("Jo Park", meetingMembers(agents(), ["outbound-sales:Amara", "outbound-sales:Diego"]), NOW);
    const before = (await messages()).length;
    const spoken: any[] = [];
    const floor = { send: async (_url: string, body: Record<string, unknown>) => { spoken.push(body); return { ok: true, status: 200, error: "" }; }, controlWaitMs: 0, confirmMs: 20 };
    const message = { type: "tool-calls", call: { id: "call-1" }, toolCallList: [{ id: "w1", name: MEETING_DO_TOOL_NAME, parameters: { request: "approve the pay change" } }] };
    const result = await answerMeetingCall({ pass: pass.token, agent: "outbound-sales:Diego", message }, async () => db as any, { ...relayDeps, floor }, NOW);
    expect(result.results[0].result).toContain("Say nothing.");
    expect((await messages()).length).toBe(before);
    expect(spoken.filter((one) => one.type === "say")).toEqual([]);
    expect(fakes.sendSms).not.toHaveBeenCalled();
  });
});
