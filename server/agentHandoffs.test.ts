// Agents asking each other (owner-approved 2026-12-23): offline checks of the rules, the prompt lines and what the screens
// show. Invented data only. The real-database checks are in agentHandoffs.localdb.test.ts.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  ANSWER_KEY_PREFIX, HANDOFF_MAX_PER_CARD, HANDOFF_NAMES, HANDOFF_TEAM, HANDOFF_WAIT_MS, answerKey, askKey, askTeammateTool, handoffFromMetadata,
  handoffNote, handoffTeammate, readAnswerKey, timeoutText,
} from "./maya/handoffs";
import { CARD_PERMISSION_NOTE } from "./maya/followThrough";
import { MAYA_TEAMMATE } from "./maya/chat";
import { followThroughByCard, followThroughText } from "../client/src/baseboard/followThroughLine";
import { followThroughSteps, taskReceipt } from "../client/src/baseboard/doneReceiptModel";
import { cardThreadLink, handoffChipFromMetadata, handoffNoteFromMetadata, listNames, readOpenThread, withoutOpenThread } from "../client/src/baseboard/agentHandoffsModel";

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const T0 = Date.UTC(2026, 11, 23, 15, 0, 0);

describe("the rules", () => {
  it("defaults the owner chose: 3 asks per card, 10 minutes to answer", () => {
    expect(HANDOFF_MAX_PER_CARD).toBe(3);
    expect(HANDOFF_WAIT_MS).toBe(10 * 60_000);
  });
  it("the team: Maya on command, Grant schedule, Felix same-day, Elena payments, Marcus renewals, Bloom sales, Amara outbound", () => {
    expect(Object.fromEntries(HANDOFF_NAMES.map(name => [name, HANDOFF_TEAM[name]!.board]))).toEqual({
      Maya: "command", Grant: "schedule", Felix: "same-day-operations", Elena: "payments", Marcus: "renewals", Bloom: "sales", Amara: "outbound-sales" });
    expect(handoffTeammate("Maya")).toBe(MAYA_TEAMMATE);
    expect(handoffTeammate("Grant")?.name).toBe("Grant");
    expect(handoffTeammate("Nobody")).toBeNull();
  });
  it("one ask per teammate per card, one answer per ask (the keys that make it happen once)", () => {
    expect(askKey(41, "Grant")).toBe("ask:41:grant");
    expect(answerKey(77)).toBe(`${ANSWER_KEY_PREFIX}77`);
    expect(readAnswerKey("answer:77")).toBe(77);
    expect(readAnswerKey("follow:77")).toBeNull();
  });
  // One list for every teammate since 2026-12-29 (AI cost change 1); asking yourself is refused in code (sharedInstructions.test.ts).
  it("the tool lists everyone with their areas and says never yourself", () => {
    const tool = askTeammateTool();
    expect(tool.name).toBe("ask_teammate");
    const schema = tool.input_schema as any;
    expect(schema.properties.teammate.enum).toEqual(HANDOFF_NAMES);
    expect(schema.properties.teammate.description).toContain("never yourself");
    expect(tool.description).toContain("Grant: the schedule");
    expect(tool.description).toContain("nobody already on this card (you included) can be asked.");
  });
  it("reads an ask back from its saved message", () => {
    const metadata = JSON.stringify({ agentHandoff: { cardId: 41, from: "Felix", to: "Grant", request: "push the 12:30", hop: 1, askedAt: T0 } });
    expect(handoffFromMetadata(metadata)).toEqual({ cardId: 41, from: "Felix", to: "Grant", request: "push the 12:30", hop: 1, askedAt: T0 });
    expect(handoffFromMetadata(JSON.stringify({ agentHandoff: { cardId: 41, from: "Felix" } }))).toBeNull();
    expect(handoffFromMetadata("not json")).toBeNull();
  });
  it("no answer in time: says who didn't pick it up and what's left, for a person", () => {
    expect(timeoutText({ cardId: 1, from: "Felix", to: "Grant", request: "push the 12:30", hop: 1, askedAt: T0 }))
      .toBe("Grant didn't pick this up within 10 minutes, so it's over to a person: push the 12:30");
  });
});

describe("what the asked teammate is told", () => {
  const note = (canAsk: boolean) => handoffNote({ id: 41, quickAction: "stale_eta", authorName: "System", body: "Team 3 is running late" },
    { cardId: 41, from: "Felix", to: "Grant", request: "push the 12:30 to 1:15", hop: 1, askedAt: T0 }, "{}", [{ authorName: "Felix", body: "Asked Grant." }],
    handoffTeammate("Grant")!, CARD_PERMISSION_NOTE, "LEAVE FOR A PERSON: …", canAsk);
  it("who asked, what, the card, the thread, the card's permission, look first, do only what was asked", () => {
    const text = note(true);
    expect(text).toContain("Felix ASKED YOU: push the 12:30 to 1:15");
    expect(text).toContain("Team 3 is running late");
    expect(text).toContain("Felix: Asked Grant.");
    expect(text).toContain(CARD_PERMISSION_NOTE);
    expect(text).toContain("LOOK FIRST");
    expect(text).toContain("Do only what you were asked");
    expect(text).toContain("don't claim it or close it");
    expect(text).toContain("you can ask them (ask_teammate)");
  });
  it("after 3 asks: told nobody else can be asked", () => {
    expect(note(false)).toContain("No more teammates can be asked on this card");
  });
  it("the card's own teammate gets one new line about asking; the rest of their note is unchanged", () => {
    const source = read("server/maya/followThrough.ts");
    expect(source).toContain("ANOTHER TEAMMATE'S AREA: if a part of this card is clearly another AI teammate's area (see ask_teammate) and you haven't done it, you can ask them for that part instead of leaving it for a person. Do the rest yourself.");
  });
});

describe("source checks", () => {
  const handoffs = read("server/maya/handoffs.ts");
  it("asks are saved straight to the board (they never start the chat reply that answers people's messages)", () => {
    expect(handoffs).not.toMatch(/answerAsMaya|opsChat\.send|sendMessage\(/);
    expect(handoffs).toContain("db.insert(opsChatMessages)");
  });
  it("no new table, no new scheduled job: the every-minute check that already runs picks asks up", () => {
    expect(read("drizzle/schema.ts")).not.toMatch(/agent_handoffs|agentHandoffs/);
    expect(read("server/internalCron.ts")).not.toMatch(/handoff/i);
    expect(read("server/maya/followThrough.ts")).toMatch(/waitingAsks\(db, nowMs\)/);
  });
  it("governed by the AI teammates' switch: checked before anything else", () => {
    const source = read("server/maya/followThrough.ts");
    const body = source.slice(source.indexOf("export async function followThroughNewCards"));
    expect(body.indexOf("switchOn")).toBeGreaterThan(-1);
    expect(body.indexOf("switchOn")).toBeLessThan(body.indexOf("waitingAsks"));
  });
  it("only a task an AI teammate claimed (or nobody claimed: owner, 2026-12-26) is closed for them; a person's task is never touched", () => {
    expect(handoffs).toMatch(/\^\[a-z\]\+-ai\$/);
    expect(handoffs).toContain('let owner = task.status === "claimed" ? task.owner : null;');
    expect(handoffs).toContain('if (task.status === "unclaimed" && !task.owner && names[0]) {');
  });
});

describe("the line under the card", () => {
  type Row = { id: number; threadParentId: number | null; role: string; from: string; metadata: string | null; ts: number };
  const follow = (id: number, from: string, state: string, at: number, extra: Record<string, unknown> = {}, actions: unknown[] = []): Row =>
    ({ id, threadParentId: 41, role: "agent", from, ts: at - 30_000, metadata: JSON.stringify({ agentFollowThrough: { cardId: 41, triggerId: 41, state, summary: `${from} ${state}`, at, ...extra }, mayaActions: actions }) });
  const ask = (id: number, from: string, to: string, at: number): Row =>
    ({ id, threadParentId: 41, role: "agent", from, ts: at, metadata: JSON.stringify({ agentHandoff: { cardId: 41, from, to, request: "help", hop: 1, askedAt: at } }) });
  const handoff = (from: string, to: string) => ({ handoff: { from, to, askId: 1 } });

  it("one teammate: exactly as before", () => {
    const info = followThroughByCard([follow(1, "Felix", "handled", T0)]).get(41)!;
    expect(info).toMatchObject({ name: "Felix", state: "handled", summary: "Felix handled", team: ["Felix"] });
    expect(followThroughText(info).label).toBe("Handled by Felix");
  });
  it("asked, nobody picked it up yet: \"Felix asked Grant…\"", () => {
    const info = followThroughByCard([follow(1, "Felix", "asked", T0), ask(2, "Felix", "Grant", T0 - 1_000)]).get(41)!;
    expect(info).toMatchObject({ state: "asked", askedName: "Grant" });
    expect(followThroughText(info)).toEqual({ label: "Felix asked Grant…", tone: "busy" });
  });
  it("Grant is on it: \"Grant is on it…\"", () => {
    const info = followThroughByCard([follow(1, "Felix", "asked", T0), follow(3, "Grant", "working", T0 + 60_000, handoff("Felix", "Grant"))], T0 + 120_000).get(41)!;
    expect(followThroughText(info)).toEqual({ label: "Grant is on it…", tone: "busy" });
  });
  it("all done: \"Handled by Felix, Grant and Maya\", with every teammate's steps in order", () => {
    const info = followThroughByCard([
      follow(1, "Felix", "asked", T0, {}, [{ tool: "text_team", ok: true, summary: "Texted Team 3: \"How far out?\"", at: T0 - 20_000 }, { tool: "ask_teammate", ok: true, summary: "Asked Grant: push the 12:30", at: T0 - 10_000 }]),
      follow(3, "Grant", "asked", T0 + 60_000, handoff("Felix", "Grant"), [{ tool: "ask_teammate", ok: true, summary: "Asked Maya: tell the customer", at: T0 + 50_000 }]),
      follow(5, "Maya", "handled", T0 + 120_000, handoff("Grant", "Maya"), [{ tool: "text_customer", ok: true, summary: "Texted Dana: \"Now 1:15\"", at: T0 + 110_000 }]),
    ]).get(41)!;
    expect(info).toMatchObject({ name: "Felix", state: "handled", team: ["Felix", "Grant", "Maya"], summary: "Maya handled" });
    expect(followThroughText(info)).toEqual({ label: "Handled by Felix, Grant and Maya", tone: "ok" });
    const steps = followThroughSteps(info.actions, info.at, info.summary);
    expect(steps.map(step => [step.by, step.text])).toEqual([["Felix", "Texted Team 3"], ["Felix", "Asked Grant"], ["Grant", "Asked Maya"], ["Maya", "Texted Dana"]]);
    expect(steps[1]!.detail).toBe("“push the 12:30”");
  });
  it("anyone left something for a person: needs you, with what's left", () => {
    const info = followThroughByCard([follow(1, "Felix", "asked", T0), follow(3, "Grant", "needs_you", T0 + 60_000, handoff("Felix", "Grant"))]).get(41)!;
    expect(info).toMatchObject({ state: "needs_you", summary: "Grant needs_you" });
    expect(followThroughText(info).tone).toBe("warn");
  });
  it("timed out: needs you", () => {
    const info = followThroughByCard([follow(1, "Felix", "asked", T0), follow(3, "Felix", "needs_you", T0 + HANDOFF_WAIT_MS, { handoff: { from: "Felix", to: "Grant", askId: 2, timedOut: true } })]).get(41)!;
    expect(info.state).toBe("needs_you");
  });
  it("a later message under a portal card starts again (as before): the earlier pick-up doesn't count", () => {
    const info = followThroughByCard([follow(1, "Maya", "needs_you", T0), follow(4, "Maya", "handled", T0 + 3_600_000)]).get(41)!;
    expect(info).toMatchObject({ state: "handled", team: ["Maya"] });
  });
  it("an ask that wasn't sent (a limit) isn't listed as something they did", () => {
    expect(followThroughSteps([{ tool: "ask_teammate", ok: false, summary: "This card already has 3 asks" }], T0, null)).toEqual([]);
  });
  it("a task the chain finished: the receipt names every teammate", () => {
    const info = followThroughByCard([follow(1, "Maya", "asked", T0), follow(3, "Grant", "handled", T0 + 60_000, handoff("Maya", "Grant"))]).get(41)!;
    const receipt = taskReceipt({ title: "Move Friday", status: "done", receivedAt: T0 - 120_000, completedAt: T0 + 61_000, completedBy: { id: "maya-ai", name: "Maya" }, items: [] },
      { announcer: "Maya", record: null, followThrough: info, handledAt: null, first: "Rhea", quote: null, source: "text" })!;
    expect(receipt).toMatchObject({ agent: "Maya", state: "closed", team: ["Maya", "Grant"], closer: null });
  });
});

describe("the chip and the link back to the card", () => {
  it("\"Felix → Grant\" on an ask", () => {
    expect(handoffChipFromMetadata(JSON.stringify({ agentHandoff: { cardId: 1, from: "Felix", to: "Grant" } }))).toEqual({ from: "Felix", to: "Grant" });
    expect(handoffChipFromMetadata(null)).toBeNull();
  });
  it("the line on Grant's board opens the card's board with its thread", () => {
    const note = handoffNoteFromMetadata(JSON.stringify({ agentHandoffNote: { cardId: 41, cardChannel: "same-day-operations", askId: 2, from: "Felix", to: "Grant" } }))!;
    expect(cardThreadLink(note)).toBe("/admin/boards/same-day-operations?thread=41");
    expect(cardThreadLink({ cardId: 9, cardChannel: "command" })).toBe("/admin/boards/mib-command?thread=9");
    expect(readOpenThread("?thread=41&x=1")).toBe(41);
    expect(readOpenThread("?thread=abc")).toBeNull();
    expect(withoutOpenThread("?thread=41&x=1")).toBe("?x=1");
    expect(withoutOpenThread("?thread=41")).toBe("");
  });
  it("names read naturally", () => {
    expect(listNames(["Felix"])).toBe("Felix");
    expect(listNames(["Felix", "Grant"])).toBe("Felix and Grant");
    expect(listNames(["Felix", "Grant", "Maya"])).toBe("Felix, Grant and Maya");
  });
  it("the board page opens a thread from the link and shows the chip and the link", () => {
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    expect(page).toContain("readOpenThread(locationSearch)");
    expect(page).toContain("<HandoffChip metadata={entry.metadata} />");
    expect(page).toContain("{agent && <HandoffOpenCard metadata={metadata} />}");
  });
});
