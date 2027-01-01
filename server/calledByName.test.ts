// Naming an AI teammate in a thread is enough, no @ needed (owner-approved 2026-12-30): "maya close this" was answered by Grant,
// who spoke there last. Offline, invented messages.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { answerAsMaya, calledByName, type ChatRow, type MayaDeps } from "./maya/chat";

const NAMES = ["Maya", "Grant", "Elena", "Felix", "Kai", "Marcus", "Bloom", "Amara"];

describe("who a message speaks to by name", () => {
  it.each([
    ["maya close this", "Maya"], ["Maya close this task", "Maya"], ["Maya, can you close it?", "Maya"], ["hey maya close it", "Maya"], ["ok Maya go ahead", "Maya"],
    ["close this maya", "Maya"], ["Close this one, Maya!", "Maya"], ["thanks maya", "Maya"], ["maya", "Maya"], ["maya is this done?", "Maya"], ["Maya Can you close it", "Maya"],
    ["grant move it to Friday", "Grant"], ["Grant, her cleaning moved", "Grant"], ["elena check the card", "Elena"],
  ])("%s → %s", (body, name) => { expect(calledByName(body, NAMES)).toBe(name); });
  it.each(["close this", "Maya's cleaning is Friday", "call Maya", "did you text maya?", "tell grant", "Maya Lopez wants Friday", "maya called, she wants Friday", "grant her the discount",
    "Grant the refund", "the cleaning is for Maya", "@Sam ask maya", "@Maya close this", "mayan tiles", "", "yes"])("nobody: %s", (body) => { expect(calledByName(body, NAMES)).toBeNull(); });
});

describe("who answers in the thread", () => {
  const row = (id: number, over: Partial<ChatRow>): ChatRow => ({ id, channel: "command", cleanerJobId: null, dmThread: null, authorName: "Pat Fictional", authorRole: "office", body: "",
    quickAction: null, replyToId: null, threadParentId: 1, createdAt: new Date(id * 1000), metadata: null, ...over });
  const answered: string[] = [];
  beforeEach(() => { answered.length = 0; });
  /** Only the choice of teammate is under test: the instructions are asked for per teammate, and stop there. */
  const deps = { switchOn: async () => true, client: () => ({}), system: async (mate: { name: string }) => { answered.push(mate.name); throw new Error("stop here"); }, broadcast: vi.fn(), model: "x" } as unknown as MayaDeps;
  const dbWith = (rows: ChatRow[]) => {
    const read = (list: ChatRow[]): any => Object.assign(Promise.resolve(list), { where: () => read(list), orderBy: () => read(list), limit: (n: number) => read(list.slice(0, n)) });
    // Reads by id come first (the message, then the thread's first message), then the thread.
    let step = 0;
    return { select: () => ({ from: () => { step += 1; return read(step === 1 ? [rows.at(-1)!] : step === 2 ? [rows[0]!] : rows.slice(1)); } }), insert: () => ({ values: async () => [{ insertId: 99 }] }), update: () => ({ set: () => ({ where: async () => [] }) }) } as never;
  };
  const card = row(1, { threadParentId: null, authorName: "LeadFlow", authorRole: "system", body: "A card" });
  const said = (id: number, name: string) => row(id, { authorName: name, authorRole: "agent", body: "Checked." });
  const who = async (body: string, thread = [card, said(2, "Maya"), said(3, "Grant")]) => { const ask = row(9, { body }); await answerAsMaya(dbWith([...thread, ask]), 9, deps); return answered; };

  it("maya close this: Maya, not Grant who spoke last, and only one answers", async () => { expect(await who("maya close this")).toEqual(["Maya"]); });
  it("no name: still the one who spoke last", async () => { expect(await who("close this")).toEqual(["Grant"]); });
  it("grant by name when Maya spoke last", async () => { expect(await who("grant can you move it?", [card, said(2, "Grant"), said(3, "Maya")])).toEqual(["Grant"]); });
  // Owner, 2027-01-01: a name at the start works like an @ ("Maya, close this" goes to Maya), in any thread.
  it("a name at the start works like an @, even in a thread no AI teammate is in yet", async () => { expect(await who("maya close this", [card])).toEqual(["Maya"]); });
});
