// Thread fixes (owner-approved 2026-12-28, "go ahead with the plan"): @Grant anywhere, teammates in a thread answer with
// no @, Slack-like follow cards, the first message shows at once, three photos + "+N" while a thread is open, and a soft
// thread edge. Offline, invented data only.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { THREAD_TEAMMATE_KEY, threadTeammateLine } from "../shared/threadTeammates";
import { anyBoardTeammate, taggedThreadTeammates, threadSpeaker, type ChatRow, type Teammate } from "./maya/chat";
import { followedReplies, summarizeThread, type ThreadRow } from "./threadsInbox";
import { findFollowAlerts, followHandledKey, type FollowedReply } from "../client/src/lib/mentionAlertsModel";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const row = (id: number, over: Partial<ChatRow> = {}): ChatRow => ({ id, channel: "schedule", cleanerJobId: null, dmThread: null, authorName: "Jo Park",
  authorRole: "office", body: "hi", quickAction: null, replyToId: null, threadParentId: 1, createdAt: new Date(Date.UTC(2026, 11, 28, 15, 0, id)), metadata: null, ...over });
const parent = (over: Partial<ChatRow> = {}) => row(1, { threadParentId: null, body: "Sofa stain on Elm St: second visit?", ...over });
const joined = (name: string, id: number, channel = "schedule") => row(id, { channel, authorName: name, authorRole: "system", body: threadTeammateLine(name, "joined"),
  metadata: JSON.stringify({ [THREAD_TEAMMATE_KEY]: { name, action: "joined", by: "Jo Park" } }) });
const said = (name: string, id: number, channel = "schedule") => row(id, { channel, authorName: name, authorRole: "agent", body: "On it." });

describe("1. any board's AI teammate in any thread", () => {
  const find = (name: string): Teammate | null => anyBoardTeammate(name);
  it("@Elena (Payments) in a Schedule thread and @Grant in a Sales thread answer", () => {
    expect(taggedThreadTeammates(row(3, { body: "@Elena is the card on file?" }), find).map((mate) => mate.name)).toEqual(["Elena"]);
    expect(taggedThreadTeammates(row(3, { channel: "sales", body: "@Grant can we move it?" }), find).map((mate) => mate.name)).toEqual(["Grant"]);
  });
  it("still not: outside a thread, a person's @, an AI's own line, a private message", () => {
    expect(taggedThreadTeammates(row(3, { body: "@Grant", threadParentId: null }), find)).toEqual([]);
    expect(taggedThreadTeammates(row(3, { body: "@Sam can you check?" }), find)).toEqual([]);
    expect(taggedThreadTeammates(row(3, { body: "@Grant", authorRole: "agent", authorName: "Kai" }), find)).toEqual([]);
    expect(taggedThreadTeammates(row(3, { body: "@Grant", channel: null, dmThread: "a::b" }), find)).toEqual([]);
  });
  it("Add teammate takes any board's teammate on a board thread; the lists on screen show every board's teammates", () => {
    const router = read("server/opsChatRouter.ts");
    expect(router).toContain(": BOARD_TEAM_ROSTER[channel] ? Array.from(new Set([...(BOARD_TEAM_ROSTER[channel]?.team ?? []).map((member) => member.name), ...everyBoardMate])) : [];");
    const chat = read("server/maya/chat.ts");
    expect(chat).toContain(": boardChatTeammates(parent.channel).find((mate) => mate.name === event.name) ?? anyBoardTeammate(event.name);");
    const live = read("client/src/pages/CommandChatExactLive.tsx");
    expect(live).toContain("function threadAiTeam(own: readonly AiTeammate[]): readonly AiTeammate[] {");
    expect(live).toContain("aiTeam: threadAiTeam(commandAiTeam)");
    expect(live).toContain('const aiTeam: readonly AiTeammate[] = threadAiTeam(channel === "command" ? COMMAND_AI_TEAM : boardTeam(channel));');
    expect(read("client/src/baseboard/BoardThread.tsx")).toContain("<p>AI teammates</p>");
    expect(read("client/src/baseboard/baseboard-thread.css")).toContain(".bb-thread-team-menu { width: 290px; max-height: min(480px, 72vh); overflow-y: auto; color-scheme: light; scrollbar-width: thin; scrollbar-color: #dcdcd7 transparent; }");
  });
});

describe("2. no @ needed: the teammate in the thread answers", () => {
  it("Grant joined a Schedule thread: a plain message goes to Grant", () => {
    expect(threadSpeaker(row(4, { body: "can we do Friday instead?" }), [parent(), joined("Grant", 2)])).toBe("Grant");
  });
  it("a teammate from another board (Elena on Schedule) answers too", () => {
    expect(threadSpeaker(row(5, { body: "and the card?" }), [parent(), said("Grant", 2), joined("Elena", 3), said("Elena", 4)])).toBe("Elena");
  });
  it("of two, the last to speak answers", () => {
    expect(threadSpeaker(row(6, { body: "ok thanks" }), [parent(), said("Elena", 2), said("Grant", 3)])).toBe("Grant");
  });
  it("Command Chat threads: Maya and board teammates both count", () => {
    expect(threadSpeaker(row(4, { channel: "command", body: "anything else?" }), [parent({ channel: "command" }), joined("Grant", 2, "command")])).toBe("Grant");
    expect(threadSpeaker(row(4, { channel: "command", body: "anything else?" }), [parent({ channel: "command" }), said("Maya", 2, "command")])).toBe("Maya");
  });
  it("nobody when: an @ is in the message, no teammate is in the thread, a system or AI line, outside a thread", () => {
    const rows = [parent(), joined("Grant", 2)];
    expect(threadSpeaker(row(4, { body: "@Sam can you check?" }), rows)).toBeNull();
    expect(threadSpeaker(row(4, { body: "hello" }), [parent()])).toBeNull();
    expect(threadSpeaker(row(4, { body: "hello", authorRole: "system" }), rows)).toBeNull();
    expect(threadSpeaker(row(4, { body: "hello", authorRole: "agent", authorName: "Kai" }), rows)).toBeNull();
    expect(threadSpeaker(row(4, { body: "hello", threadParentId: null }), rows)).toBeNull();
    expect(threadSpeaker(row(4, { body: "hello", channel: "not-a-board" }), rows)).toBeNull();
  });
  // Owner, 2027-01-01: one check in code decides who a message is for (boardAddressee); the thread rule is part of it.
  it("is wired in through the one who-is-it-for check; a quote-reply to a teammate or an @ comes first", () => {
    const chat = read("server/maya/chat.ts");
    expect(chat).toContain("const to = boardAddressee(message, { repliedTo, threadRows: threadSoFar, people: await boardPeople(db) });");
    expect(chat).toContain("if (to.to === \"ai\") teammates = await teammatesNamed(message, to.names);");
  });
});

describe("3. Slack-like follow cards", () => {
  const viewer = { names: ["Jo Park"] };
  const trow = (id: number, over: Partial<ThreadRow> = {}): ThreadRow => ({ id, channel: "schedule", authorName: "Jo Park", authorRole: "office", body: "hi",
    createdAt: new Date(Date.UTC(2026, 11, 28, 15, 0, id)), metadata: null, threadParentId: 1, ...over });
  const top = trow(1, { threadParentId: null, body: "Sofa stain on Elm St" });
  it("you follow a thread you started; a new reply from someone else gives one card (no @ needed)", () => {
    const thread = summarizeThread(top, [trow(2, { authorName: "Sam Ortiz", body: "I can go Friday" })], { lastRead: 0, follow: null }, viewer, null);
    expect(followedReplies([thread], viewer)).toEqual([expect.objectContaining({ parentId: 1, replyId: 2, from: "Sam Ortiz", body: "I can go Friday", title: "Sofa stain on Elm St" })]);
  });
  it("no card: read already, your own reply, an @ of you (the @ card shows it), Unfollow pressed, a thread you are not in", () => {
    const reply = [trow(2, { authorName: "Sam Ortiz", body: "I can go Friday" })];
    expect(followedReplies([summarizeThread(top, reply, { lastRead: 2, follow: null }, viewer, null)], viewer)).toEqual([]);
    expect(followedReplies([summarizeThread(top, [trow(2, { body: "mine" })], { lastRead: 0, follow: null }, viewer, null)], viewer)).toEqual([]);
    expect(followedReplies([summarizeThread(top, [trow(2, { authorName: "Sam Ortiz", body: "@Jo Park look" })], { lastRead: 0, follow: null }, viewer, null)], viewer)).toEqual([]);
    expect(followedReplies([summarizeThread(top, reply, { lastRead: 0, follow: 0 }, viewer, null)], viewer)).toEqual([]);
    const others = trow(1, { threadParentId: null, authorName: "Nora Patel" });
    expect(followedReplies([summarizeThread(others, reply, { lastRead: 0, follow: null }, viewer, null)], viewer)).toEqual([]);
    expect(followedReplies([summarizeThread(others, reply, { lastRead: 0, follow: 1 }, viewer, null)], viewer)).toHaveLength(1);
  });
  it("the screen shows only replies that came in after it opened, not dismissed ones, newest first, three at most", () => {
    const reply = (replyId: number): FollowedReply => ({ parentId: replyId * 10, channel: "schedule", boardHref: "/b", title: "t", replyId, from: "Sam Ortiz", ai: false, body: "b", ts: replyId, newCount: 1 });
    expect(findFollowAlerts([reply(1), reply(2)], new Set([1, 2]), new Set())).toEqual([]);
    expect(findFollowAlerts([reply(3), reply(1)], new Set([1]), new Set()).map((item) => item.replyId)).toEqual([3]);
    expect(findFollowAlerts([reply(3), reply(4)], new Set(), new Set([4])).map((item) => item.replyId)).toEqual([3]);
    expect(findFollowAlerts([reply(3), reply(4), reply(5), reply(6)], new Set(), new Set()).map((item) => item.replyId)).toEqual([6, 5, 4]);
    expect(followHandledKey("Jo Park")).toBe("thread_follow_cards_done_Jo Park");
  });
  it("wiring: one request feeds the sidebar number and the cards; Follow / Following in the thread header saves the person's own mark", () => {
    const router = read("server/opsChatRouter.ts");
    expect(router).toContain("return { count: counts.unread, replies: followedReplies(threads, viewer) };");
    expect(router).toContain("threadFollowState: opsChatProcedure");
    const alerts = read("client/src/components/MentionAlerts.tsx");
    expect(alerts).toContain("trpc.opsChat.threadsUnreadCount.useQuery(undefined, { ...QUIET, enabled: signedIn, staleTime: 30_000, refetchInterval: 30_000 });");
    expect(alerts).toContain("replied in a thread</strong>");
    expect(alerts).not.toMatch(/followAlerts[^\n]*play(Mention|SuperAlert)Sound/);
    const header = read("client/src/baseboard/BoardThread.tsx");
    expect(header).toContain('{following ? "Following" : "Follow"}</button>');
    const live = read("client/src/pages/CommandChatExactLive.tsx");
    expect(live).toContain("setFollow.mutate({ parentId, following: next })");
  });
});

describe("4. a thread opens at once", () => {
  it("the first message is taken from the board while the replies load", () => {
    const live = read("client/src/pages/CommandChatExactLive.tsx");
    expect(live).toContain("const threadShown = useMemo(() => {");
    expect(live).toContain("channelMessages.find((message) => message.id === threadId) ?? roomMessages.find((message) => message.id === threadId)");
    expect(live).toContain("<ThreadPanel thread={threadShown} loadingReplies={!threadDetail}");
    expect(live).toContain("Loading replies…");
  });
});

describe("5. layout while a thread is open", () => {
  const css = read("client/src/baseboard/baseboard-thread.css");
  it("the header shows three photos and \"+N\" on one line", () => {
    expect(css).toContain(".ccc-live-header-presence > :nth-child(n+4),");
    expect(css).toContain(".bb-roomfaces > .bb-roomface:nth-child(n+4) { display: none; }");
    expect(css).toContain(".bb-root .bb-faces-more { display: none; }");
    const layout = read("client/src/baseboard/CommandBoardLayout.tsx");
    expect(layout).toContain("export const HEADER_FACES_WITH_THREAD = 3;");
    expect(layout).toContain("<FacesMore count={team.length} />");
    expect(layout).toContain("<FacesMore count={props.faceCount ?? 0} />");
    expect(read("client/src/pages/CommandChatExactLive.tsx")).toContain("faceCount={commandAiTeam.length}");
  });
  it("the thread is a soft rounded card, no hard left line (wide screens; phones keep the full-width pane)", () => {
    expect(css).toContain("border-left: 0; border-radius: 16px; box-shadow: -10px 0 30px rgba(20, 20, 18, .07)");
    expect(css).toMatch(/@media \(min-width: 721px\) \{\n {2}\.bb-root:has\(> \.bb-board-side \.bb-thread-panel\)/);
  });
});

describe("look fixes after the owner tried it (2026-12-28)", () => {
  const css = read("client/src/baseboard/baseboard-thread.css");
  const live = read("client/src/pages/CommandChatExactLive.tsx");
  it("Follow never shrinks to \"Foll\"", () => {
    expect(css).toContain(".bb-thread-follow { display: inline-flex; flex: 0 0 auto; align-items: center; width: auto; min-width: max-content;");
  });
  it("the @ list in a thread is the light card: AI teammates with photo and job, then people", () => {
    expect(live).toContain('className="ccc-live-mention-picker ccc-live-thread-mention-picker bb-mention-picker"');
    expect(live).toContain("<small>{mate ? mate.role : `@${name}`}</small>");
    expect(css).toContain(".bb-root .bb-board-side .bb-thread-composer .ccc-live-mention-picker.bb-mention-picker { display: block;");
    expect(css).toContain("background: #ffffff;");
  });
  it("the board's grey scroll marker hides beside an open thread, and shows only while scrolling", () => {
    expect(css).toContain(".bb-root:has(> .bb-board-side .bb-thread-panel) .bb-scroll-pill { opacity: 0; }");
    expect(css).toContain(".bb-root:has(> .bb-board-side .bb-thread-panel) .bb-scroll-pill-root.is-scrolling .bb-scroll-pill,");
    expect(read("client/src/baseboard/baseboard-board.css")).toContain(".bb-root .bb-scroll-pill { position: absolute;");
  });
});
