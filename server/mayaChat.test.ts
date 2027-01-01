import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  MAYA_FAILED_ACTION, MAYA_FAILED_TEXT, MAYA_MAX_STEPS, conversationTurns, isMayaMessage, mayaShouldAnswer, mayaSwitchOn,
  replyPlacement, runMayaTurn, tagsMaya, type ChatRow, type MayaClient,
} from "./maya/chat";

// Invented data only.
const row = (over: Partial<ChatRow>): ChatRow => ({ id: 10, channel: "command", cleanerJobId: null, dmThread: null, authorName: "Jo",
  authorRole: "office", body: "hi", quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date("2026-12-19T15:00:00Z"), ...over });
const maya = (over: Partial<ChatRow> = {}) => row({ id: 5, authorName: "Maya", authorRole: "agent", body: "Done, moved Dana to Thursday.", ...over });

function fakeClient(answers: Array<Record<string, unknown>>): MayaClient & { calls: any[] } {
  const calls: any[] = [];
  return { calls, create: vi.fn(async (params: any) => { calls.push(params); const next = answers.shift(); if (!next) throw new Error("no answer scripted");
    return { usage: { input_tokens: 10, output_tokens: 5 }, ...next } as any; }) };
}
const text = (value: string) => ({ stop_reason: "end_turn", content: [{ type: "text", text: value }] });
const toolUse = (name: string, input: Record<string, unknown>, id = `t-${name}`) => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id, name, input }] });

describe("Maya in Command Chat: when she answers", () => {
  it("answers a tag in the command channel, in the main chat or a thread", () => {
    expect(mayaShouldAnswer(row({ body: "@Maya where is Dana's cleaning?" }), {})).toBe(true);
    expect(mayaShouldAnswer(row({ body: "hey @maya can you text Dana", threadParentId: 3 }), {})).toBe(true);
  });
  it("answers a quote-reply to her and a thread reply right after her (or in her own thread)", () => {
    expect(mayaShouldAnswer(row({ body: "thanks, also skip next week", replyToId: 5 }), { repliedTo: maya() })).toBe(true);
    expect(mayaShouldAnswer(row({ body: "and Friday?", threadParentId: 3 }), { threadParent: row({ id: 3 }), previousInThread: maya() })).toBe(true);
    // Owner, 2027-01-01 ("Replies to human teammates should not wake Maya"): after a coworker's message, a plain reply is for people.
    expect(mayaShouldAnswer(row({ body: "ok", threadParentId: 5 }), { threadParent: maya(), previousInThread: row({ id: 8, authorName: "Ana" }) })).toBe(false);
  });
  it("stays out of everything else", () => {
    expect(mayaShouldAnswer(row({ body: "lunch?" }), {})).toBe(false);
    expect(mayaShouldAnswer(row({ body: "ok", replyToId: 4 }), { repliedTo: row({ id: 4, authorName: "Ana" }) })).toBe(false);
    expect(mayaShouldAnswer(row({ body: "ok", threadParentId: 3 }), { threadParent: row({ id: 3 }), previousInThread: row({ id: 8, authorName: "Ana" }) })).toBe(false);
    expect(mayaShouldAnswer(row({ body: "@Maya hi", channel: null, dmThread: "jo::maya" }), {})).toBe(false);
    expect(mayaShouldAnswer(row({ body: "@Maya hi", channel: "sales" }), {})).toBe(false);
    expect(mayaShouldAnswer(row({ body: "@Maya hi", cleanerJobId: 7 }), {})).toBe(false);
    expect(mayaShouldAnswer(maya({ body: "@Maya talking to myself" }), {})).toBe(false);
    expect(mayaShouldAnswer(row({ body: "@Maya alert", authorRole: "system" }), {})).toBe(false);
    expect(mayaShouldAnswer(row({ body: MAYA_FAILED_TEXT, quickAction: MAYA_FAILED_ACTION, authorName: "Maya", authorRole: "system", replyToId: 5 }), { repliedTo: maya() })).toBe(false);
  });
  it("reads @Maya as a tag only on its own (not an email or a longer name)", () => {
    expect(tagsMaya("@Maya")).toBe(true);
    expect(tagsMaya("ok @MAYA!")).toBe(true);
    expect(tagsMaya("mail maya@example.com")).toBe(false);
    expect(tagsMaya("@Mayara can you")).toBe(false);
    expect(isMayaMessage({ authorName: "Maya", authorRole: "office" })).toBe(false);
  });
  it("the switch is on unless staff turned it off (a failed read keeps her on)", async () => {
    expect(await mayaSwitchOn(async (_key, fallback) => fallback)).toBe(true);
    expect(await mayaSwitchOn(async () => "false")).toBe(false);
    expect(await mayaSwitchOn(async () => { throw new Error("db down"); })).toBe(true);
  });
});

describe("Maya in Command Chat: what she reads and where she answers", () => {
  it("turns the chat into the AI's turns: her messages are hers, everyone else's carry name and time", () => {
    const turns = conversationTurns([row({ id: 1, body: "@Maya is Dana booked Friday?" }), maya({ id: 2, body: "Yes, 10am with Team Pilar." }), row({ id: 3, authorName: "Ana", body: "move her to 2pm" })]);
    expect(turns.map((turn) => turn.role)).toEqual(["user", "assistant", "user"]);
    expect(turns[0].content).toMatch(/^Jo \(.+\): @Maya is Dana booked Friday\?$/);
    expect(turns[2].content).toMatch(/^Ana \(/);
  });
  it("a thread she started begins with a note so the AI's turns start with the team; failure notes are left out", () => {
    const turns = conversationTurns([maya({ id: 2 }), row({ id: 3, quickAction: MAYA_FAILED_ACTION, authorName: "Maya", authorRole: "system", body: MAYA_FAILED_TEXT }), row({ id: 4, body: "and Friday?" })]);
    expect(turns[0]).toEqual({ role: "user", content: "[Command Chat: you started this thread; the replies follow.]" });
    expect(turns).toHaveLength(3);
  });
  it("answers in the same thread; in the main chat she quotes the message only when the chat moved on", () => {
    expect(replyPlacement(row({ threadParentId: 3 }), 0)).toEqual({ threadParentId: 3, quote: false });
    expect(replyPlacement(row({}), 0)).toEqual({ threadParentId: null, quote: false });
    expect(replyPlacement(row({}), 1)).toEqual({ threadParentId: null, quote: true });
  });
});

describe("Maya in Command Chat: the AI call", () => {
  const base = { model: "claude-sonnet-5-5", system: "You are Maya.", tools: [{ name: "find_customer", description: "x", input_schema: { type: "object" as const, properties: {} } }] };

  it("uses the salesperson's settings: same model, 8000 tokens (owner-approved 2026-12-28), medium effort, cached instructions", async () => {
    const client = fakeClient([text("Dana is on Friday at 10.")]);
    const result = await runMayaTurn({ ...base, client, conversation: [{ role: "user", content: "Jo: @Maya Dana?" }], runTool: async () => ({ output: {} }) });
    expect(result).toMatchObject({ ok: true, text: "Dana is on Friday at 10.", steps: 1 });
    expect(client.calls[0]).toMatchObject({ model: "claude-sonnet-5-5", max_tokens: 8000, output_config: { effort: "medium" } });
    expect(client.calls[0].system[0].cache_control).toEqual({ type: "ephemeral" });
  });

  it("calls tools, records what was done, and only then answers", async () => {
    const client = fakeClient([toolUse("text_customer", { phone: "2025550101", text: "Hi Dana!" }), text("Texted Dana 🙌")]);
    const runTool = vi.fn(async () => ({ output: { sent: true }, action: { tool: "text_customer", ok: true, summary: "Texted Dana" } }));
    const result = await runMayaTurn({ ...base, client, conversation: [{ role: "user", content: "Jo: @Maya text Dana" }], runTool });
    expect(runTool).toHaveBeenCalledWith("text_customer", { phone: "2025550101", text: "Hi Dana!" });
    expect(result).toMatchObject({ ok: true, text: "Texted Dana 🙌", actions: [{ tool: "text_customer", ok: true }] });
    expect(client.calls[1].messages.at(-1).content[0]).toMatchObject({ type: "tool_result", tool_use_id: "t-text_customer", content: "{\"sent\":true}" });
  });

  it("a tool error goes back to the AI as an error (she can say what failed)", async () => {
    const client = fakeClient([toolUse("send_payment_link", { bookingId: 1 }), text("The link didn't go out, can someone check?")]);
    const result = await runMayaTurn({ ...base, client, conversation: [{ role: "user", content: "x" }], runTool: async () => { throw new Error("no phone on booking"); } });
    expect(result.ok).toBe(true);
    expect(client.calls[1].messages.at(-1).content[0]).toMatchObject({ is_error: true, content: "{\"error\":\"no phone on booking\"}" });
  });

  it(`stops tools after ${MAYA_MAX_STEPS} steps (owner-approved) and makes her write what she has`, async () => {
    const answers = Array.from({ length: MAYA_MAX_STEPS + 1 }, (_, index) => toolUse("find_customer", { q: String(index) }, `t${index}`));
    const client = fakeClient([...answers, text("I got stuck looking for her, can someone help?")]);
    const runTool = vi.fn(async () => ({ output: { found: [] } }));
    const result = await runMayaTurn({ ...base, client, conversation: [{ role: "user", content: "x" }], runTool });
    expect(runTool).toHaveBeenCalledTimes(MAYA_MAX_STEPS);
    expect(client.calls[MAYA_MAX_STEPS + 1].messages.at(-1).content[0]).toMatchObject({ is_error: true, content: expect.stringContaining("Step limit reached") });
    expect(client.calls[MAYA_MAX_STEPS + 1].tool_choice).toEqual({ type: "none" });
    expect(result).toMatchObject({ ok: true, text: "I got stuck looking for her, can someone help?" });
  });

  it("never makes up a reply: a failed call, a refusal, a cut-off or an empty answer is a failure", async () => {
    const conversation = [{ role: "user" as const, content: "x" }];
    const runTool = async () => ({ output: {} });
    expect(await runMayaTurn({ ...base, client: { create: async () => { throw new Error("overloaded"); } }, conversation, runTool })).toMatchObject({ ok: false, reason: "AI call failed: overloaded" });
    expect(await runMayaTurn({ ...base, client: fakeClient([{ stop_reason: "refusal", content: [] }]), conversation, runTool })).toMatchObject({ ok: false });
    expect(await runMayaTurn({ ...base, client: fakeClient([{ stop_reason: "max_tokens", content: [{ type: "text", text: "Dana is" }] }]), conversation, runTool })).toMatchObject({ ok: false });
    expect(await runMayaTurn({ ...base, client: fakeClient([text("  ")]), conversation, runTool })).toMatchObject({ ok: false });
  });
});

describe("Maya in Command Chat: wiring", () => {
  const router = readFileSync(new URL("./opsChatRouter.ts", import.meta.url), "utf8");
  const chat = readFileSync(new URL("./maya/chat.ts", import.meta.url), "utf8");
  const page = readFileSync(new URL("../client/src/pages/CommandChatExactLive.tsx", import.meta.url), "utf8");
  const team = readFileSync(new URL("../client/src/baseboard/aiTeammates.tsx", import.meta.url), "utf8");
  const settings = readFileSync(new URL("./settingsRouter.ts", import.meta.url), "utf8");
  const settingsPage = readFileSync(new URL("../client/src/pages/SettingsExactLive.tsx", import.meta.url), "utf8");

  it("sending a command message starts Maya in the background, after the message is saved", () => {
    const send = router.slice(router.indexOf("sendMessage: opsChatProcedure"), router.indexOf("return { success: true, messageId: newMessageId"));
    expect(send).toContain('void import("./maya/live").then((maya) => maya.answerCommandMessage(newMessageId))');
    expect(send.indexOf("maya.answerCommandMessage")).toBeGreaterThan(send.indexOf("db.insert(opsChatMessages)"));
    expect(send).toContain('const aiChat = input.channel === "command" || (boardRooms.BOARD_ROOM_KEYS as readonly string[]).includes(input.channel ?? "");');
    expect(send).toMatch(/if \(aiChat && !input\.cleanerJobId && input\.authorRole !== "system"/);
  });
  it("her replies are ordinary chat messages from Maya; the failure note is a system note", () => {
    expect(chat).toContain('channel, authorName: teammate.name, authorRole: "agent", body');
    // Owner-approved 2026-12-23: the note also lists work already done before the failure (failureNoteBody keeps failedText).
    expect(chat).toContain('channel: teammate.channel, authorName: teammate.name, authorRole: "system", body: failureNoteBody(teammate, reason, done), quickAction: MAYA_FAILED_ACTION');
    expect(chat).toContain("const base = failedText(teammate, reason);\n  if (!done.length) return base;");
    expect(team).toContain('export const MAYA_FAILED_ACTION = "maya_failed";');
  });
  it("the board shows her photo on her messages and the failure note as a small grey note", () => {
    expect(page).toContain("...Object.fromEntries(commandAiTeam.map((member) => [member.name, member.photo]))");
    expect(page).toMatch(/message\.quickAction === MAYA_FAILED_ACTION\) return <div [^>]*className="ccc-message ccc-message-system bb-maya-failed"/);
  });
  it("the Settings switch is on by default and admin-only", () => {
    expect(settings).toMatch(/key: "mayaCommandChat",\s+value: "true"/);
    expect(settings).toContain("mayaSwitch: adminAgentProcedure.query");
    expect(settings).toContain("setMayaSwitch: adminAgentProcedure.input");
    expect(settingsPage).toContain("<SalesAgentSwitchLive /><AiModelsLive /><AutopilotSwitchesLive /><MayaSwitchLive />");
  });
  it("uses no new model: the salesperson's model", () => {
    expect(chat).not.toMatch(/claude-[a-z]+-\d/);
  });
});
