// Thread teammates (owner-approved 2026-12-23): "in threads in a board, you should not have to @ the bot anymore, need a
// way to get a bot into a thread as well." A teammate is in a thread once it posted there, was @'d there or was added;
// members answer with no @ unless the message @'s only people; only one answers. Offline, invented data only.
import { describe, expect, it } from "vitest";
import { THREAD_TEAMMATE_KEY, mentionsName, threadMembers, threadTeammateEvent, threadTeammateLine } from "../shared/threadTeammates";
import { failedText, mayaShouldAnswer, tagsSomeone, teammatesToAnswer, UNEXPECTED_FAILURE, type ChatRow } from "./maya/chat";
import { readFileSync } from "node:fs";

const SCHEDULE_TEAM = ["Grant", "Kai", "Sofia", "Maya"];
const event = (name: string, action: "joined" | "left") => JSON.stringify({ [THREAD_TEAMMATE_KEY]: { name, action, by: "Jo Park" } });
const row = (over: Partial<ChatRow>): ChatRow => ({ id: 20, channel: "schedule", cleanerJobId: null, dmThread: null, authorName: "Jo Park",
  authorRole: "office", body: "hi", quickAction: null, replyToId: null, threadParentId: 1, createdAt: new Date("2026-12-23T15:00:00Z"), metadata: null, ...over });
const parent = row({ id: 1, threadParentId: null, body: "Photos from the Maple Ave move-out. Do we need a second visit for the oven?" });
const joined = (name: string, id = 5) => row({ id, authorName: name, authorRole: "system", body: threadTeammateLine(name, "joined"), metadata: event(name, "joined") });
const left = (name: string, id = 6) => row({ id, authorName: name, authorRole: "system", body: threadTeammateLine(name, "left"), metadata: event(name, "left") });
const said = (name: string, id: number, body = "On it.") => row({ id, authorName: name, authorRole: "agent", body });
const person = (id: number, body: string) => row({ id, body });
const names = (list: Array<{ name: string }>) => list.map((mate) => mate.name);
const members = (rows: ChatRow[]) => threadMembers(rows.map((r) => ({ from: r.authorRole === "agent" ? r.authorName : "", body: r.body, metadata: r.metadata ?? null })), SCHEDULE_TEAM);

describe("the join / leave lines", () => {
  it("reads only well-formed join and leave lines", () => {
    expect(threadTeammateEvent(event("Grant", "joined"))).toEqual({ name: "Grant", action: "joined" });
    expect(threadTeammateEvent(event("Grant", "left"))).toEqual({ name: "Grant", action: "left" });
    expect(threadTeammateEvent(null)).toBeNull();
    expect(threadTeammateEvent("not json")).toBeNull();
    expect(threadTeammateEvent(JSON.stringify({ via: "morning_meeting" }))).toBeNull();
    expect(threadTeammateEvent(JSON.stringify({ threadTeammate: { name: "Grant", action: "waved" } }))).toBeNull();
    expect(threadTeammateEvent(JSON.stringify({ threadTeammate: { name: " ", action: "joined" } }))).toBeNull();
    expect(threadTeammateLine("Grant", "joined")).toBe("Grant joined the thread");
    expect(threadTeammateLine("Kai", "left")).toBe("Kai left the thread");
  });

  it("an @ counts only for the whole name", () => {
    expect(mentionsName("@Grant can you look?", "Grant")).toBe(true);
    expect(mentionsName("thanks @grant", "Grant")).toBe(true);
    expect(mentionsName("@Grantham is here", "Grant")).toBe(false);
    expect(mentionsName("email grant@example.com", "Grant")).toBe(false);
    expect(mentionsName("Grant, can you look?", "Grant")).toBe(false);
    expect(tagsSomeone("@Robin can you take it?")).toBe(true);
    expect(tagsSomeone("write to jo@example.com")).toBe(false);
    expect(tagsSomeone("no tags here")).toBe(false);
  });
});

describe("who is in a thread", () => {
  it("posting, being @'d or being added brings a teammate in; Remove takes them out", () => {
    expect(members([parent])).toEqual([]);
    expect(members([parent, joined("Grant")])).toEqual(["Grant"]);
    expect(members([parent, person(3, "@Kai how far is Arlington?")])).toEqual(["Kai"]);
    expect(members([parent, said("Sofia", 3)])).toEqual(["Sofia"]);
    expect(members([parent, joined("Grant", 3), left("Grant", 4)])).toEqual([]);
    expect(members([parent, joined("Grant", 3), left("Grant", 4), person(7, "@Grant back in please")])).toEqual(["Grant"]);
    // A person named like a teammate does not make that teammate a member; only an agent post does.
    expect(members([parent, row({ id: 3, authorName: "Grant", authorRole: "office", body: "I'm a person" })])).toEqual([]);
    // Someone not on this board is never a member.
    expect(members([parent, joined("Rafael")])).toEqual([]);
  });
});

describe("who answers in a board thread", () => {
  it("a member answers without an @", () => {
    const rows = [parent, joined("Grant", 3), said("Grant", 4)];
    expect(names(teammatesToAnswer(person(9, "Yes, book it and text them"), { threadParent: parent, previousInThread: rows[2], threadRows: rows }))).toEqual(["Grant"]);
  });

  it("an added teammate answers the next message even before they have spoken", () => {
    const rows = [parent, person(2, "Agreed."), joined("Grant", 3)];
    expect(names(teammatesToAnswer(person(9, "Who has room Friday?"), { threadParent: parent, previousInThread: rows[1], threadRows: rows }))).toEqual(["Grant"]);
  });

  it("a message that @'s only people is left to them", () => {
    const rows = [parent, joined("Grant", 3), said("Grant", 4)];
    expect(teammatesToAnswer(person(9, "@Robin can you take this one?"), { threadParent: parent, previousInThread: rows[2], threadRows: rows })).toEqual([]);
  });

  it("an @'d teammate answers, not the member", () => {
    const rows = [parent, joined("Grant", 3), said("Grant", 4)];
    expect(names(teammatesToAnswer(person(9, "@Kai can you double-check the drive?"), { threadParent: parent, previousInThread: rows[2], threadRows: rows }))).toEqual(["Kai"]);
  });

  it("with two members only one answers: the one who spoke last", () => {
    const rows = [parent, joined("Grant", 3), said("Grant", 4), person(5, "@Kai drive time?"), said("Kai", 6)];
    expect(names(teammatesToAnswer(person(9, "Great, thanks"), { threadParent: parent, previousInThread: rows[4], threadRows: rows }))).toEqual(["Kai"]);
    const rows2 = [parent, joined("Grant", 3), joined("Kai", 4)];
    // Owner, 2027-01-01: the teammate right before the message answers; "Kai joined the thread" is the last line here.
    expect(names(teammatesToAnswer(person(9, "Anyone?"), { threadParent: parent, previousInThread: parent, threadRows: rows2 }))).toEqual(["Kai"]);
  });

  it("after Remove nobody answers without an @", () => {
    const rows = [parent, joined("Grant", 3), said("Grant", 4), left("Grant", 5)];
    expect(teammatesToAnswer(person(9, "ok thanks"), { threadParent: parent, previousInThread: rows[2], threadRows: rows })).toEqual([]);
  });

  it("a teammate's own message never starts another answer", () => {
    const rows = [parent, joined("Grant", 3)];
    expect(teammatesToAnswer(said("Kai", 9), { threadParent: parent, previousInThread: parent, threadRows: rows })).toEqual([]);
  });

  it("outside a thread nothing changes: no @, no answer", () => {
    expect(teammatesToAnswer(row({ id: 9, threadParentId: null, body: "morning all" }), {})).toEqual([]);
  });
});

describe("Maya in Command Chat threads", () => {
  const cParent = row({ id: 1, channel: "command", threadParentId: null, body: "Hensley oven visit?" });
  const cRow = (over: Partial<ChatRow>) => row({ channel: "command", ...over });
  it("once added she answers with no @", () => {
    const rows = [cParent, cRow({ id: 3, authorName: "Maya", authorRole: "system", body: "Maya joined the thread", metadata: event("Maya", "joined") })];
    expect(mayaShouldAnswer(cRow({ id: 9, body: "Can you book Friday?" }), { threadParent: cParent, previousInThread: cParent, threadRows: rows })).toBe(true);
    expect(mayaShouldAnswer(cRow({ id: 9, body: "@Robin can you?" }), { threadParent: cParent, previousInThread: cParent, threadRows: rows })).toBe(false);
  });
  it("not in the thread: she waits for an @", () => {
    expect(mayaShouldAnswer(cRow({ id: 9, body: "Can you book Friday?" }), { threadParent: cParent, previousInThread: cParent, threadRows: [cParent] })).toBe(false);
    expect(mayaShouldAnswer(cRow({ id: 9, body: "@Maya can you book Friday?" }), { threadParent: cParent, previousInThread: cParent, threadRows: [cParent] })).toBe(true);
  });
});

describe("thread fixes (owner, 2026-12-23)", () => {
  const css = readFileSync(new URL("../client/src/baseboard/baseboard-thread.css", import.meta.url), "utf8");
  it("an unexpected error gets a plain failure note, without the error itself", () => {
    expect(failedText({ name: "Grant", role: "Scheduling lead", channel: "schedule", place: "the Schedule board" }, UNEXPECTED_FAILURE))
      .toBe("Grant couldn't answer this one (something broke on our side while answering: try again in a minute).");
  });
  it("the thread typing box has the same size as the text drawn over it, so the cursor stays on the words", () => {
    expect(css).toMatch(/\.ccc-live-thread-panel \.bb-mention-field > textarea \{ padding: 2px; font-size: 15px; line-height: 1\.5;/);
    expect(css).toMatch(/\.bb-mention-field > textarea \{ box-sizing: border-box; width: 100%; min-height: 48px; max-height: 200px; margin: 0; padding: 2px 2px; border: 0; font: inherit; font-size: 15px; line-height: 1\.5;/);
  });
  it("a thread opens at half the window on a wide screen and the board keeps 380px", () => {
    expect(css).toContain(".bb-root .bb-board-side:has(.bb-thread-panel) { flex: 0 1 50vw; }");
    expect(css).toContain(".bb-root:has(> .bb-board-side .bb-thread-panel) > .bb-main { min-width: 380px; }");
  });
});

describe("board threads show teammates' answers, and agent posts can be threaded (owner, 2026-12-23)", () => {
  const page = readFileSync(new URL("../client/src/pages/CommandChatExactLive.tsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("../client/src/baseboard/baseboard-thread.css", import.meta.url), "utf8");
  it("an open thread refreshes on its own board's signal, not only Command Chat's", () => {
    expect(page).toContain('(!updatedChannel || updatedChannel === "command" || updatedChannel === roomChannel) && signalMayChangeThread(openThread, threadParentId)');
  });
  it("agent cards, alerts and task cards on a board carry Reply in thread, reactions and the replies line", () => {
    const chat = page.slice(page.indexOf("const cardChat = <>"), page.indexOf("if (boardLook && message.quickAction !== CLAUDE_CUSTOMER_TASK_ACTION)"));
    expect(chat).toContain('className="ccc-live-thread-action" onClick={onThread}');
    expect(chat).toContain("<ThreadSummaryButton");
    expect(chat).toContain("ccc-live-reaction-strip");
    expect(page).toContain("</CardFold>{cardChat}</BoardDelivered>");
    expect(page).toContain('<ClaudeCustomerTaskStreamCard taskId={customerTaskIdFromMessage(message)} />{boardLook && <div className="bb-card-host-chat">{cardChat}</div>}');
    expect(css).toContain(".bb-card-host:hover .bb-delivered-tools");
  });
});
