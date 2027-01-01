// Who a board message is for, decided in code before any AI call (owner, 2027-01-01: "I want deterministic routing before
// any AI execution. Messages addressed to humans should not wake an AI. Messages addressed to a specific AI should only wake
// that AI. Replies to human teammates should not wake Maya. General staff conversations should not automatically wake Maya.").
// Offline, invented names only.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { THREAD_TEAMMATE_KEY, threadTeammateLine } from "../shared/threadTeammates";
import { boardAddressee, calledPersonByName, cardThreadTeammate, mayaShouldAnswer, teammatesToAnswer, threadSpeaker, type ChatRow } from "./maya/chat";
import { eventsOnCard } from "./maya/cardFollowUp";
import { handoffTeammate } from "./maya/handoffs";

const TEAM = ["Jo Park", "Rita Vale", "Casey Lark", "Will Stone"];
const at = new Date("2027-01-01T15:00:00Z");
const row = (id: number, over: Partial<ChatRow> = {}): ChatRow => ({ id, channel: "command", cleanerJobId: null, dmThread: null, authorName: "Jo Park",
  authorRole: "office", body: "hi", quickAction: null, replyToId: null, threadParentId: null, createdAt: at, metadata: null, ...over });
const ai = (id: number, name: string, over: Partial<ChatRow> = {}) => row(id, { authorName: name, authorRole: "agent", body: "On it.", ...over });
const inThread = (id: number, body: string, over: Partial<ChatRow> = {}) => row(id, { body, threadParentId: 1, ...over });
const event = (name: string, action: "joined" | "left") => JSON.stringify({ [THREAD_TEAMMATE_KEY]: { name, action, by: "Jo Park" } });
const joined = (id: number, name: string, over: Partial<ChatRow> = {}) => row(id, { authorName: name, authorRole: "system", body: threadTeammateLine(name, "joined"), metadata: event(name, "joined"), threadParentId: 1, ...over });
const left = (id: number, name: string) => row(id, { authorName: name, authorRole: "system", body: threadTeammateLine(name, "left"), metadata: event(name, "left"), threadParentId: 1 });
const parent = (over: Partial<ChatRow> = {}) => row(1, { body: "Sofa stain at the Elm St cleaning", ...over });
const to = (message: ChatRow, around: Parameters<typeof boardAddressee>[1] = {}) => {
  const result = boardAddressee(message, { people: TEAM, ...around });
  return result.to === "ai" ? result.names : result.to;
};

describe("@ tags decide", () => {
  it("only the tagged AI teammates; a message that tags only people is for people", () => {
    expect(to(row(5, { body: "@Maya close this" }))).toEqual(["Maya"]);
    expect(to(row(5, { body: "@Jo did you call her?" }))).toBe("people");
    expect(to(row(5, { body: "@Jo @Maya can one of you call her?" }))).toEqual(["Maya"]);
    expect(to(row(5, { body: "@Grant @Kai drive time?" }))).toEqual(["Grant", "Kai"]);
  });
  it("a quote-reply to Maya that tags a person is for the person (no Maya)", () => {
    expect(to(row(5, { body: "@Rita can you take this one?", replyToId: 4 }), { repliedTo: ai(4, "Maya") })).toBe("people");
    expect(mayaShouldAnswer(row(5, { body: "@Rita can you take this one?", replyToId: 4 }), { repliedTo: ai(4, "Maya"), people: TEAM })).toBe(false);
  });
  it("in a thread Maya is in, a message tagging a coworker wakes nobody", () => {
    const rows = [parent(), ai(2, "Maya", { threadParentId: 1 })];
    expect(to(inThread(3, "@Rita did you call her?"), { threadRows: rows })).toBe("people");
  });
});

describe("a name at the start or end works like a tag", () => {
  it("an AI teammate's name: that teammate only", () => {
    expect(to(row(5, { body: "Maya, close this" }))).toEqual(["Maya"]);
    const rows = [parent(), ai(2, "Grant", { threadParentId: 1 })];
    expect(to(inThread(3, "Maya, can you check this?"), { threadRows: rows })).toEqual(["Maya"]);
  });
  it("a coworker's name: for people, nobody wakes", () => {
    const rows = [parent(), ai(2, "Maya", { threadParentId: 1 })];
    for (const body of ["Jo, did you call her?", "hey Jo can you take this", "Rita can you call her back?", "thanks Rita", "can you take this one, Casey?", "ok Jo"]) {
      expect(to(inThread(3, body, { authorName: "Robin Vale" }), { threadRows: rows }), body).toBe("people");
    }
  });
  it("talking about a coworker is not talking to them", () => {
    const rows = [parent(), ai(2, "Maya", { threadParentId: 1 })];
    expect(to(inThread(3, "Jo called her already"), { threadRows: rows })).toEqual(["Maya"]);
    expect(to(inThread(3, "ask Rita about the key"), { threadRows: rows })).toEqual(["Maya"]);
    expect(to(inThread(3, "will you text her the new time?"), { threadRows: rows })).toEqual(["Maya"]);
  });
  it("the name reader", () => {
    expect(calledPersonByName("Jo, did you call her?", TEAM)).toBe(true);
    expect(calledPersonByName("Jo Park can you call her?", TEAM)).toBe(true);
    expect(calledPersonByName("Will, can you check?", TEAM)).toBe(true);
    expect(calledPersonByName("will you check?", TEAM)).toBe(false);
    expect(calledPersonByName("Jo is on it", TEAM)).toBe(false);
    expect(calledPersonByName("did you text Jo?", TEAM)).toBe(false);
    expect(calledPersonByName("Maya, close this", [...TEAM, "Maya"])).toBe(false);
    expect(calledPersonByName("@Jo thanks", TEAM)).toBe(false);
    expect(calledPersonByName("Jo, did you call her?", [])).toBe(false);
  });
});

describe("quote-replies", () => {
  it("to an AI teammate's message: that teammate; to a coworker's message: people", () => {
    expect(to(row(5, { body: "thanks, and Friday?", replyToId: 4 }), { repliedTo: ai(4, "Maya") })).toEqual(["Maya"]);
    expect(to(row(5, { body: "ok", replyToId: 4 }), { repliedTo: row(4, { authorName: "Rita Vale" }) })).toBe("people");
    const rows = [parent(), ai(2, "Maya", { threadParentId: 1 }), inThread(3, "the key is under the mat", { authorName: "Rita Vale" })];
    expect(to(inThread(4, "thanks!", { replyToId: 3 }), { threadRows: rows, repliedTo: rows[2] })).toBe("people");
  });
});

describe("thread messages with no tag, name or quote", () => {
  it("right after the AI teammate: that teammate", () => {
    const rows = [parent(), ai(2, "Maya", { threadParentId: 1 })];
    expect(to(inThread(3, "ok do it"), { threadRows: rows })).toEqual(["Maya"]);
    expect(to(inThread(3, "I handled it"), { threadRows: rows })).toEqual(["Maya"]);
  });
  it("the same person keeps talking to the teammate they were talking to", () => {
    const rows = [parent(), ai(2, "Maya", { threadParentId: 1 }), inThread(3, "can you text her?")];
    expect(to(inThread(4, "and ask about Friday too"), { threadRows: rows })).toEqual(["Maya"]);
  });
  it("after a coworker's message: staff talking, nobody wakes", () => {
    const rows = [parent(), ai(2, "Maya", { threadParentId: 1 }), inThread(3, "I'll call her", { authorName: "Rita Vale" })];
    expect(to(inThread(4, "ok thanks"), { threadRows: rows })).toBe("nobody");
    expect(mayaShouldAnswer(inThread(4, "ok thanks"), { threadRows: rows, people: TEAM })).toBe(false);
  });
  it("after the same person's message to a coworker: nobody", () => {
    const rows = [parent(), ai(2, "Maya", { threadParentId: 1 }), inThread(3, "@Rita can you call?")];
    expect(to(inThread(4, "thanks"), { threadRows: rows })).toBe("nobody");
  });
  it("'Add teammate': the join line counts as that teammate's turn", () => {
    const rows = [parent({ channel: "schedule" }), joined(2, "Grant", { channel: "schedule" })];
    expect(to(inThread(3, "can we do Friday instead?", { channel: "schedule" }), { threadRows: rows })).toEqual(["Grant"]);
    expect(threadSpeaker(inThread(3, "can we do Friday instead?", { channel: "schedule" }), rows)).toBe("Grant");
  });
  it("after Remove the teammate waits for an @ or their name", () => {
    const rows = [parent(), ai(2, "Maya", { threadParentId: 1 }), left(3, "Maya")];
    expect(to(inThread(4, "ok thanks"), { threadRows: rows })).toBe("nobody");
    expect(to(inThread(4, "Maya, one more thing"), { threadRows: rows })).toEqual(["Maya"]);
  });
  it("no AI teammate in the thread: nobody", () => {
    expect(to(inThread(3, "anyone free at 2?"), { threadRows: [parent()] })).toBe("nobody");
  });
  it("main chat with no tag: nobody (as before)", () => {
    expect(to(row(5, { body: "lunch?" }))).toBe("nobody");
  });
});

describe("never an AI's or a system line", () => {
  it("AI, system, failure note and empty messages wake nobody", () => {
    expect(to(ai(5, "Maya", { body: "@Grant over to you" }))).toBe("nobody");
    expect(to(row(5, { body: "@Maya alert", authorRole: "system" }))).toBe("nobody");
    expect(to(row(5, { body: "   " }))).toBe("nobody");
  });
});

describe("boards and card threads use the same check", () => {
  it("on a board, a quote-reply to its teammate that tags a person wakes nobody", () => {
    expect(teammatesToAnswer(row(5, { channel: "schedule", body: "@Jo can you?", replyToId: 4 }), { repliedTo: ai(4, "Grant", { channel: "schedule" }), people: TEAM })).toEqual([]);
    expect(teammatesToAnswer(row(5, { channel: "schedule", body: "and Friday?", replyToId: 4 }), { repliedTo: ai(4, "Grant", { channel: "schedule" }), people: TEAM }).map((mate) => mate.name)).toEqual(["Grant"]);
  });
  it("a card's teammate answers only a message for them", () => {
    const work = JSON.stringify({ agentFollowThrough: { state: "needs_you" } });
    const rows = [parent({ authorRole: "system" }), ai(2, "Grant", { threadParentId: 1, metadata: work })];
    expect(cardThreadTeammate(inThread(3, "I handled it"), rows, handoffTeammate)?.name).toBe("Grant");
    expect(cardThreadTeammate(inThread(3, "Rita, did you call her?"), rows, handoffTeammate, TEAM)).toBeNull();
    const after = [...rows, inThread(3, "I'll call her", { authorName: "Rita Vale" })];
    expect(cardThreadTeammate(inThread(4, "ok"), after, handoffTeammate, TEAM)).toBeNull();
  });
});

describe("card look-again counts a staff message only when it is for an AI teammate", () => {
  const card = { metadata: null };
  const trow = (id: number, authorName: string, body: string, authorRole = "office") => ({ id, cardId: 1, authorName, authorRole, body, at: 1_000 + id, metadata: null });
  it("a message to a coworker, or staff talking after one, is not news", () => {
    const rows = [trow(2, "Grant", "I texted her, waiting to hear back.", "agent"), trow(3, "Jo Park", "Rita, did you call her?"), trow(4, "Rita Vale", "yes, no answer")];
    expect(eventsOnCard(card, rows, 0, [], TEAM)).toEqual([]);
  });
  it("a message to the teammate is news, marked as known to be for an AI", () => {
    const rows = [trow(2, "Grant", "I texted her, waiting to hear back.", "agent"), trow(3, "Jo Park", "I handled it")];
    expect(eventsOnCard(card, rows, 0, [], TEAM)).toEqual([{ at: 1_003, from: "person", toAi: true, text: 'Jo Park wrote in the card\'s thread: "I handled it"' }]);
    const tagged = [trow(2, "Grant", "I texted her.", "agent"), trow(3, "Rita Vale", "@Jo I'll call her"), trow(4, "Jo Park", "@Grant close it, she booked")];
    expect(eventsOnCard(card, tagged, 0, [], TEAM).map((news) => news.toAi)).toEqual([true]);
  });
});

describe("wiring (pinned)", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  it("the chat answer decides in code first; a look the code knows is for an AI skips the Haiku check", () => {
    const chat = read("./maya/chat.ts");
    expect(chat).toContain("const to = boardAddressee(message, { repliedTo, threadRows: threadSoFar, people: await boardPeople(db) });");
    expect(read("./maya/followThrough.ts")).toContain("!look.events.some((event) => event.toAi)");
    expect(read("./maya/cardFollowUp.ts")).toContain("addressed.get(row.id)?.to === \"ai\"");
  });
});
