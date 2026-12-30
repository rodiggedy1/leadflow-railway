/**
 * Shared instructions (owner-approved 2026-12-29, AI cost change 1): every AI teammate sends the same shared part and the
 * same tool list, kept for an hour, with their own part after it. Nothing they were told before is left out, and what a
 * card may not do is still not offered and still refused. Offline; invented data; no AI is called.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { readFileSync } from "node:fs";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  boardChatTeammates, MAYA_TEAMMATE, runMayaTurn, splitTeammateInstructions, systemText, teammateInstructions, THREAD_POST_PARTS,
  withOwnInstructions, type SystemParts, type Teammate,
} from "./maya/chat";
import { AGENT_PERSONAS } from "./boardAgentLines";
import { mayaSystemPrompt } from "./maya/live";
import { createMayaTools } from "./maya/tools";
import { createCardTools } from "./maya/followThroughTools";
import { askFirstDefinitions, askFirstRefusal, CARD_NOT_ALLOWED, cardToolDefinitions, FINISH_CARD_TOOL, FOLLOW_THROUGH_AGENTS, followThroughTeammate } from "./maya/followThrough";
import { askTeammateTool, createAskTeammate, HANDOFF_NAMES } from "./maya/handoffs";
import { pagesLine } from "./maya/pageAccess";
import { MORNING_LOOKUPS } from "./maya/morning";
import { BOARD_TEAM_ROSTER } from "../shared/boardTeams";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const everyone: Teammate[] = [MAYA_TEAMMATE, ...Object.keys(BOARD_TEAM_ROSTER).flatMap((board) => boardChatTeammates(board))];
const id = (mate: Teammate) => `${mate.name}@${mate.channel}`;
const rowFor = (mate: Teammate, quickAction: string | null = null) => ({ id: 7, channel: mate.channel, cleanerJobId: null, dmThread: null, authorName: "Jo Test", authorRole: "office",
  body: "invented", quickAction, replyToId: null, threadParentId: null, createdAt: new Date(0), metadata: null }) as never;
const toolsFor = async (mate: Teammate, nowMs = 0) => (await createMayaTools({} as never, rowFor(mate), { teammate: mate, nowMs: () => nowMs, continueAfterCall: async () => undefined,
  lookup: async () => ({ ok: false, error: "" }) })).definitions;
const cardTools = async (kind: string) => {
  const mate = followThroughTeammate(kind)!;
  const extra = await createCardTools({} as never, rowFor(mate, kind), mate);
  return [...cardToolDefinitions(await toolsFor(mate), kind), ...askFirstDefinitions(extra.definitions, kind), askTeammateTool(), FINISH_CARD_TOOL];
};

let prompts: Map<string, SystemParts>;
beforeAll(async () => { prompts = new Map(await Promise.all(everyone.map(async (mate) => [id(mate), await mayaSystemPrompt(mate)] as const))); });
afterEach(() => { vi.useRealTimers(); });

describe("the shared part", () => {
  it("is word for word the same for every teammate on every board", () => {
    expect(everyone.length).toBeGreaterThan(20);
    expect(new Set(Array.from(prompts.values()).map((prompt) => prompt.shared)).size).toBe(1);
  });
  it("is the same at another time of another day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-07-04T21:15:00Z"));
    expect((await mayaSystemPrompt(MAYA_TEAMMATE)).shared).toBe(prompts.get(id(MAYA_TEAMMATE))!.shared);
  });
  it("holds nearly everything; a teammate's own part is short and comes after it", () => {
    for (const prompt of prompts.values()) {
      expect(prompt.own.startsWith("=== YOUR ROLE ===\n")).toBe(true);
      expect(prompt.own.length).toBeLessThan(2000);
      expect(prompt.shared.length).toBeGreaterThan(20_000);
      expect(prompt.shared).toContain("under YOUR ROLE");
    }
  });
});

describe("nothing a teammate was told is left out", () => {
  it("every line of their instructions is there once, in the same order within its part", () => {
    for (const mate of everyone) {
      const persona = AGENT_PERSONAS[mate.name] ?? null;
      const before = teammateInstructions(mate, persona).split("\n");
      const { shared, own } = splitTeammateInstructions(mate, persona);
      expect([...own, ...shared].sort(), id(mate)).toEqual([...before].sort());
      const prompt = prompts.get(id(mate))!;
      for (const line of shared) expect(prompt.shared.split("\n").filter((one) => one === line), line).toHaveLength(1);
      for (const line of own) expect(prompt.own.split("\n").filter((one) => one === line), line).toHaveLength(1);
      expect(prompt.own).toContain(pagesLine(mate.channel));
      expect(prompt.own).toContain(`the team's request in ${mate.place}.`);
    }
  });
  it("each keeps their own name, chat, voice and (for Maya on a board she manages) the manager line", () => {
    const grant = prompts.get("Grant@schedule")!;
    expect(grant.own).toContain("You are Grant, an AI teammate at Maids in Black");
    expect(grant.own).toContain("You are on the Schedule board");
    expect(grant.own).toContain(`Your voice: ${AGENT_PERSONAS.Grant?.voice ?? "Friendly, clear and to the point."}`);
    expect(prompts.get("Mabel@same-day-operations")!.own).toContain(`Your voice: ${AGENT_PERSONAS.Mabel!.voice}`);
    expect(prompts.get("Maya@schedule")!.own).toContain("You are also the manager on this board");
    expect(prompts.get("Maya@command")!.own).toContain("You are in Command Chat");
    expect(prompts.get("Maya@command")!.own).not.toContain("manager on this board");
  });
  it("the safeguards are in the shared part, and so are the records rules and the company knowledge", () => {
    const { shared } = prompts.get("Felix@same-day-operations")!;
    for (const rule of ["Only say something is done when a tool result says it was done.", "Never text or email a customer unless the person in the chat told you to",
      "You can't charge cards or give refunds", "=== CUSTOMER RECORDS (read_customer) ===", "=== HOW INSTINCT READS THESE RECORDS AND MAKES BOOKING CHANGES ===",
      "=== COMPANY KNOWLEDGE AND HOW INSTINCT WRITES TO CUSTOMERS ==="]) expect(shared).toContain(rule);
  });
  it("what is only for one request (thread layout, duties, the morning check) goes in the own part", () => {
    const base = prompts.get("Grant@schedule")!;
    const threaded = withOwnInstructions(base, THREAD_POST_PARTS) as SystemParts;
    expect(threaded.shared).toBe(base.shared);
    expect(threaded.own.endsWith(THREAD_POST_PARTS)).toBe(true);
    expect(withOwnInstructions("You are Maya.", "More.")).toBe("You are Maya.\n\nMore.");
    expect(read("./maya/live.ts")).toContain("return section ? withOwnInstructions(base, section) : base;");
    expect(read("./maya/morning.ts")).toContain("system: withOwnInstructions(system, morningSystem(boardActions))");
  });
});

describe("the tool lists", () => {
  it("are the same for every teammate, at any time", async () => {
    const lists = await Promise.all(everyone.map(async (mate) => JSON.stringify(await toolsFor(mate))));
    lists.push(JSON.stringify(await toolsFor(MAYA_TEAMMATE, Date.parse("2027-07-04T21:15:00Z"))));
    expect(new Set(lists).size).toBe(1);
  });
  it("cards have one, whoever works them and whatever the card", async () => {
    const kinds = Object.keys(FOLLOW_THROUGH_AGENTS);
    const lists = await Promise.all(kinds.map(async (kind) => ({ kind, json: JSON.stringify(await cardTools(kind)) })));
    expect(new Set(lists.map(({ json }) => json)).size).toBe(1);
  });
  it("a card is still not offered what needs a person's OK, and it is still refused if tried", async () => {
    for (const kind of ["claude_customer_task", "stale_eta"]) {
      const tools = await cardTools(kind), names = tools.map((tool) => tool.name);
      for (const waits of ["text_customer", "email_customer", "send_payment_link", "call_person"]) {
        const shown = tools.find((tool) => tool.name === waits)!;
        expect(shown.description).toContain("ON A CARD THIS SENDS NOTHING BY ITSELF");
        expect((shown.input_schema.properties as Record<string, unknown>).wait_for_ok).toBeUndefined();
        expect(askFirstRefusal(kind, waits, {})).toContain("needs a person's OK first");
      }
      for (const blocked of ["team_emergency", "call_staff"]) {
        expect(names).not.toContain(blocked);
        expect(askFirstRefusal(kind, blocked, {})).toContain("needs a person's OK first");
      }
      for (const blocked of CARD_NOT_ALLOWED) expect(names).not.toContain(blocked);
    }
  });
  it("ask_teammate names everyone, and asking yourself is refused before anything is saved", async () => {
    const schema = askTeammateTool().input_schema as { properties: { teammate: { enum: string[] } } };
    expect(schema.properties.teammate.enum).toEqual(HANDOFF_NAMES);
    for (const name of HANDOFF_NAMES) {
      const db = new Proxy({}, { get: () => { throw new Error("the database must not be used"); } });
      const asked = vi.fn();
      const result = await createAskTeammate(db as never, { id: 1, channel: "command" }, { name } as never, {}, asked)({ teammate: name, request: "x" });
      expect(result.output).toEqual({ error: "That's you: do it yourself, or leave it for a person." });
      expect(asked).not.toHaveBeenCalled();
    }
  });
});

describe("what is sent to the AI", () => {
  const usage = { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  const scripted = () => {
    const sent: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const answers = [{ stop_reason: "tool_use", content: [{ type: "tool_use", id: "t1", name: "look", input: {} }], usage }, { stop_reason: "end_turn", content: [{ type: "text", text: "Hi." }], usage }];
    return { sent, client: { create: async (params: Anthropic.MessageCreateParamsNonStreaming) => { sent.push(structuredClone(params)); return answers[sent.length - 1] as never; } } };
  };
  const tools = [{ name: "look", description: "x", input_schema: { type: "object" as const, properties: {} } }];
  const markers = (value: unknown): number => JSON.stringify(value).split('"cache_control"').length - 1;

  it("the shared part is kept for an hour, the own part follows it, and the newest message keeps its five-minute marker", async () => {
    const { sent, client } = scripted();
    const system = prompts.get("Grant@schedule")!;
    expect(await runMayaTurn({ client, model: "test-model", system, tools, conversation: [{ role: "user", content: "hello" }], runTool: async () => ({ output: { ok: 1 } }) })).toMatchObject({ ok: true, text: "Hi." });
    expect(sent).toHaveLength(2);
    for (const params of sent) {
      expect(params.system).toEqual([{ type: "text", text: system.shared, cache_control: { type: "ephemeral", ttl: "1h" } }, { type: "text", text: system.own }]);
      expect(markers(params.messages)).toBe(1);
      expect(JSON.stringify(params.messages)).not.toContain('"ttl"');
      expect(markers({ system: params.system, tools: params.tools, messages: params.messages })).toBeLessThanOrEqual(4);
    }
    // Two teammates send the same start: the tools, then the shared part.
    const other = scripted();
    await runMayaTurn({ client: other.client, model: "test-model", system: prompts.get("Rafael@sales")!, tools, conversation: [{ role: "user", content: "hello" }], runTool: async () => ({ output: {} }) });
    expect(JSON.stringify([other.sent[0].tools, (other.sent[0].system as unknown[])[0]])).toBe(JSON.stringify([sent[0].tools, (sent[0].system as unknown[])[0]]));
  });
  it("plain text instructions (the meeting's opening) are sent as before", async () => {
    const { sent, client } = scripted();
    await runMayaTurn({ client, model: "test-model", system: "You are Maya.", tools, conversation: [{ role: "user", content: "hello" }], runTool: async () => ({ output: {} }) });
    expect(sent[0].system).toEqual([{ type: "text", text: "You are Maya.", cache_control: { type: "ephemeral" } }]);
  });
  it("the whole text is counted for the size limit and the cost figures", () => {
    const system = prompts.get("Grant@schedule")!;
    expect(systemText(system)).toBe(`${system.shared}\n\n${system.own}`);
    expect(read("./maya/chat.ts")).toContain("const systemChars = systemText(input.system).length;");
  });
  it("the morning check still offers only lookups", () => {
    for (const action of ["text_customer", "call_person", "change_booking"]) expect(MORNING_LOOKUPS).not.toContain(action);
  });
});
