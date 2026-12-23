/**
 * Owner-approved 2026-12-23 (after Grant failed twice and the teams got the same text twice): a failed AI turn keeps a
 * record of what it already did, the teammate sees it next time so asking again never repeats it, and a temporary AI
 * error ("overloaded", a timeout) gets one more try before the turn gives up. Invented names only.
 */
import { describe, expect, it, vi } from "vitest";
import {
  MAYA_FAILED_ACTION, MAYA_FAILED_TEXT, conversationTurns, doneBeforeFailure, failedText, failureNoteBody, isTemporaryAiError,
  postMayaFailure, runMayaTurn, type ChatRow, type MayaClient, type Teammate,
} from "./maya/chat";

const GRANT: Teammate = { name: "Grant", role: "Office", channel: "schedule", place: "the Schedule board" };
const row = (over: Partial<ChatRow>): ChatRow => ({ id: 10, channel: "schedule", cleanerJobId: null, dmThread: null, authorName: "Theo Tester",
  authorRole: "office", body: "hi", quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date("2026-12-23T10:30:00Z"), ...over });

function scripted(answers: Array<Record<string, unknown> | Error>): MayaClient & { calls: number } {
  const client = { calls: 0, create: vi.fn(async () => {
    client.calls += 1;
    const next = answers.shift();
    if (!next) throw new Error("no answer scripted");
    if (next instanceof Error) throw next;
    return { usage: { input_tokens: 10, output_tokens: 5 }, ...next } as never;
  }) };
  return client;
}
const text = (value: string) => ({ stop_reason: "end_turn", content: [{ type: "text", text: value }] });
const toolUse = (name: string, input: Record<string, unknown>, id: string) => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id, name, input }] });
const apiError = (status: number, message: string) => Object.assign(new Error(message), { status });
const base = { model: "test-model", system: "You are Grant.", tools: [], retryWaitMs: 0 };

describe("a temporary AI error gets one more try", () => {
  it("knows which errors are temporary", () => {
    for (const status of [408, 429, 500, 502, 503, 504, 529]) expect(isTemporaryAiError(apiError(status, "x")), String(status)).toBe(true);
    for (const status of [400, 401, 403, 404, 413, 422]) expect(isTemporaryAiError(apiError(status, "x")), String(status)).toBe(false);
    expect(isTemporaryAiError(new Error("Overloaded"))).toBe(true);
    expect(isTemporaryAiError(new Error("Request timed out."))).toBe(true);
    expect(isTemporaryAiError(Object.assign(new Error("Connection error."), { name: "APIConnectionError" }))).toBe(true);
    expect(isTemporaryAiError(new Error("socket hang up"))).toBe(true);
    expect(isTemporaryAiError(new Error("prompt is too long"))).toBe(false);
  });

  it("an overloaded answer halfway through is tried again and the turn finishes; nothing is done twice", async () => {
    const sent: string[] = [];
    const runTool = vi.fn(async (name: string, input: Record<string, unknown>) => {
      sent.push(String(input.team));
      return { output: { sent: true }, action: { tool: name, ok: true, summary: `Texted ${input.team}` } };
    });
    const client = scripted([
      toolUse("text_team", { team: "Team Rosa", text: "Working tomorrow?" }, "a"),
      apiError(529, "Overloaded"),
      toolUse("text_team", { team: "Team Dana", text: "Working tomorrow?" }, "b"),
      text("Texted both teams."),
    ]);
    const result = await runMayaTurn({ ...base, client, conversation: [{ role: "user", content: "@Grant text Rosa and Dana" }], runTool });
    expect(result).toMatchObject({ ok: true, text: "Texted both teams." });
    expect(client.calls).toBe(4);
    expect(sent).toEqual(["Team Rosa", "Team Dana"]);
  });

  it("only one more try: a second failure ends the turn, with what was already done", async () => {
    const runTool = vi.fn(async (name: string, input: Record<string, unknown>) => ({ output: { sent: true }, action: { tool: name, ok: true, summary: `Texted ${input.team}` } }));
    const client = scripted([toolUse("text_team", { team: "Team Rosa", text: "Hi" }, "a"), apiError(529, "Overloaded"), apiError(529, "Overloaded")]);
    const result = await runMayaTurn({ ...base, client, conversation: [{ role: "user", content: "@Grant text Rosa" }], runTool });
    expect(result).toMatchObject({ ok: false, reason: "AI call failed: Overloaded" });
    expect(client.calls).toBe(3);
    expect(result.actions.map((action) => action.summary)).toEqual(["Texted Team Rosa"]);
  });

  it("a non-temporary error is not tried again", async () => {
    const client = scripted([apiError(400, "bad request")]);
    const result = await runMayaTurn({ ...base, client, conversation: [{ role: "user", content: "@Grant hi" }], runTool: vi.fn() });
    expect(result).toMatchObject({ ok: false, reason: "AI call failed: bad request" });
    expect(client.calls).toBe(1);
  });
});

describe("the failure note keeps what was already done", () => {
  it("unchanged when nothing was done", () => {
    expect(failureNoteBody(GRANT, "AI call failed: Overloaded", [])).toBe(failedText(GRANT, "AI call failed: Overloaded"));
    expect(failureNoteBody({ ...GRANT, name: "Maya" }, undefined, [])).toBe(MAYA_FAILED_TEXT);
  });

  it("lists what was done, shortened, with a count past 8", () => {
    const done = Array.from({ length: 10 }, (_, i) => `Texted Team ${i + 1}: "Are you working tomorrow?"`);
    const body = failureNoteBody(GRANT, "AI call failed: Overloaded", done);
    expect(body.startsWith("Grant couldn't answer this one (the AI call failed). Already done before it stopped: Texted Team 1")).toBe(true);
    expect(body).toContain("Texted Team 8");
    expect(body).not.toContain("Texted Team 9");
    expect(body.endsWith(", and 2 more.")).toBe(true);
  });

  it("saves the done list with the note, leaves out failed actions, and the note is still a system note", async () => {
    const inserted: Record<string, unknown>[] = [];
    const db = { insert: () => ({ values: async (values: Record<string, unknown>) => { inserted.push(values); } }) };
    const broadcast = vi.fn();
    await postMayaFailure(db, row({ id: 40 }), { broadcast, push: vi.fn() }, GRANT, "AI call failed: Overloaded", [
      { tool: "text_team", ok: true, summary: "Texted Team Rosa" },
      { tool: "text_team", ok: false, summary: "Text to Team Dana not sent" },
      { tool: "text_team", ok: true, summary: "Texted Team Lina" },
    ]);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ channel: "schedule", authorName: "Grant", authorRole: "system", quickAction: MAYA_FAILED_ACTION, replyToId: 40 });
    expect(inserted[0]!.body).toBe("Grant couldn't answer this one (the AI call failed). Already done before it stopped: Texted Team Rosa; Texted Team Lina.");
    expect(doneBeforeFailure(inserted[0]!.metadata as string)).toEqual(["Texted Team Rosa", "Texted Team Lina"]);
    expect(broadcast).toHaveBeenCalledWith("new_message", { channel: "schedule", threadParentId: undefined });
  });

  it("no metadata when nothing was done (the note is exactly as before)", async () => {
    const inserted: Record<string, unknown>[] = [];
    const db = { insert: () => ({ values: async (values: Record<string, unknown>) => { inserted.push(values); } }) };
    await postMayaFailure(db, row({ id: 41 }), { broadcast: vi.fn(), push: vi.fn() }, GRANT, "AI call failed: Overloaded");
    expect(inserted[0]).not.toHaveProperty("metadata");
    expect(inserted[0]!.body).toBe("Grant couldn't answer this one (the AI call failed).");
  });

  it("reads a saved list safely", () => {
    expect(doneBeforeFailure(null)).toEqual([]);
    expect(doneBeforeFailure("not json")).toEqual([]);
    expect(doneBeforeFailure(JSON.stringify({ doneBeforeFailure: ["a", "", 3, "b"] }))).toEqual(["a", "b"]);
  });
});

describe("asking again never repeats it (today's case)", () => {
  const failedNote = (over: Partial<ChatRow> = {}) => row({ id: 21, authorName: "Grant", authorRole: "system", quickAction: MAYA_FAILED_ACTION,
    body: "Grant couldn't answer this one (the AI call failed). Already done before it stopped: Texted Team Rosa; Texted Team Lina.",
    metadata: JSON.stringify({ doneBeforeFailure: ["Texted Team Rosa: \"Working tomorrow?\"", "Texted Team Lina: \"¿Trabajas mañana?\""] }), ...over });

  it("Grant reads what he already did, as his own words, before the new question", () => {
    const turns = conversationTurns([
      row({ id: 20, body: "@Grant yes proceed" }),
      failedNote(),
      row({ id: 22, body: "@Grant did you fail? text them again" }),
    ], GRANT);
    expect(turns.map((turn) => turn.role)).toEqual(["user", "assistant", "user"]);
    expect(turns[1]!.content).toContain("Already done before it stopped, so don't do these again:");
    expect(turns[1]!.content).toContain("- Texted Team Rosa: \"Working tomorrow?\"");
    expect(turns[1]!.content).toContain("- Texted Team Lina");
  });

  it("a failure note with nothing done, or another teammate's, is still left out as before", () => {
    const turns = conversationTurns([
      row({ id: 20, body: "@Grant yes proceed" }),
      failedNote({ metadata: null }),
      failedNote({ id: 23, authorName: "Maya" }),
      row({ id: 24, body: "@Grant try again" }),
    ], GRANT);
    expect(turns).toHaveLength(1);
    expect(turns[0]!.role).toBe("user");
    expect(String(turns[0]!.content)).not.toContain("Already done");
  });
});
