// Threads page (owner-approved 2026-12-24, "Approve Threads plan"). The list rules, the page and its sidebar link.
// Pure rules here; the database side is in threadsInbox.localdb.test.ts. Invented names only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  THREAD_CHANNELS, boardHrefFor, boardLabelFor, firstLine, followKey, isAiPost, isPersonStarted, isWaitingOnMe, readKey, summarizeThread, threadSearchText, threadsCounts,
  type ThreadMarks, type ThreadRow,
} from "./threadsInbox";
import { markTyping } from "./chatTyping";
import { filterThreads, groupThreads, inTab, matchesSearch, mediaList, attachmentUrl, replyLabel, threadTeamFor, type ThreadItem } from "../client/src/baseboard/threadsModel";

const read = (path: string) => readFileSync(resolve(import.meta.dirname, "..", path), "utf8");
const T0 = Date.parse("2026-12-20T15:00:00Z");
let nextId = 100;
function row(values: Partial<ThreadRow> & { authorName: string }): ThreadRow {
  nextId += 1;
  return { id: nextId, channel: "schedule", authorRole: "office", body: "", createdAt: new Date(T0 + nextId * 60_000), metadata: null, threadParentId: null, ...values };
}
const me = { names: ["Jo Park"] };
const NO_MARKS: ThreadMarks = { lastRead: 0, follow: null };
const DELETED = JSON.stringify({ chatDeleted: { by: "Jo Park", at: 1 } });

function thread() {
  const parent = row({ authorName: "Grant", authorRole: "agent", body: "Vince Day asked to move Friday's cleaning.\nMore detail here." });
  const replies = [
    row({ authorName: "Jo Park", body: "@Grant can Team 3 take it?", threadParentId: parent.id }),
    row({ authorName: "Grant", authorRole: "agent", body: "Team 3 is free at 10. Should I move it?", threadParentId: parent.id }),
  ];
  return { parent, replies };
}

describe("thread rules", () => {
  // Owner, 2026-12-27 ("add cards"): the list no longer uses this rule; threads under cards and agents' posts are listed too.
  it("tells a person's post from an AI teammate's, the system's or the app's cards", () => {
    // a teammate's post (every message is saved with cardStatus "active" by default, so that is not looked at)
    expect(isPersonStarted({ authorRole: "office", quickAction: null })).toBe(true);
    // AI teammates and the system
    expect(isPersonStarted({ authorRole: "agent", quickAction: null })).toBe(false);
    expect(isPersonStarted({ authorRole: "system", quickAction: null })).toBe(false);
    // the app's own posts as "office": new lead, booking, review, dispatch alert, lead assignment, notes, away status
    for (const quickAction of ["new_lead", "announce_booking", "review_confirmed", "issue", "lead_assignment", "booking_note", "away_status:lunch"]) {
      expect(isPersonStarted({ authorRole: "office", quickAction })).toBe(false);
    }
  });

  it("tells AI teammates from people", () => {
    expect(isAiPost({ authorName: "Grant", authorRole: "agent" })).toBe(true);
    expect(isAiPost({ authorName: "maya", authorRole: "agent" })).toBe(true);
    expect(isAiPost({ authorName: "Grant", authorRole: "office" })).toBe(false);
    expect(isAiPost({ authorName: "Jo Park", authorRole: "agent" })).toBe(false);
  });

  it("names the board and links to the thread on it", () => {
    expect(THREAD_CHANNELS).toHaveLength(10); // Command Chat + nine boards (Money Desk added 2026-12-25)
    expect(THREAD_CHANNELS[0]).toBe("command");
    expect(boardLabelFor("command")).toBe("Command Chat");
    expect(boardLabelFor("office")).toBe("Quality control");
    expect(boardHrefFor("command", 7)).toBe("/admin/boards/mib-command?thread=7");
    expect(boardHrefFor("schedule", 7)).toBe("/admin/boards/schedule?thread=7");
    expect([readKey(7), followKey(7)]).toEqual(["thread:7", "thread-follow:7"]);
  });

  it("uses the first non-empty line as the title", () => {
    expect(firstLine("\n  Hello there \nsecond")).toBe("Hello there");
    expect(firstLine("x".repeat(300), 10)).toBe(`${"x".repeat(9)}…`);
    expect(firstLine(null)).toBe("");
  });

  it("summarizes a thread you are in: unread, waiting on you, following", () => {
    const { parent, replies } = thread();
    const summary = summarizeThread(parent, replies, NO_MARKS, me, null);
    expect(summary).toMatchObject({
      parentId: parent.id, channel: "schedule", boardLabel: "Schedule", title: "Vince Day asked to move Friday's cleaning.", replyCount: 2,
      mine: true, inIt: true, following: true, unread: true, newCount: 1, waitingOnMe: true, parentAi: true,
    });
    expect(summary.lastReply).toMatchObject({ from: "Grant", ai: true, body: "Team 3 is free at 10. Should I move it?" });
    expect(summary.participants).toEqual(["Grant", "Jo Park"]);
  });

  it("counts only replies from others after the read mark", () => {
    const { parent, replies } = thread();
    expect(summarizeThread(parent, replies, { ...NO_MARKS, lastRead: replies[1].id }, me, null)).toMatchObject({ unread: false, newCount: 0 });
    expect(summarizeThread(parent, replies, { ...NO_MARKS, lastRead: replies[0].id }, me, null)).toMatchObject({ unread: true, newCount: 1 });
  });

  it("is not yours when you never posted and nobody @'d you, unless you follow it", () => {
    const parent = row({ authorName: "Grant", authorRole: "agent", body: "Route for Monday" });
    const replies = [row({ authorName: "Sam Lee", body: "Looks good", threadParentId: parent.id })];
    expect(summarizeThread(parent, replies, NO_MARKS, me, null)).toMatchObject({ inIt: false, following: false, mine: false, mentioned: false, unread: true });
    expect(summarizeThread(parent, replies, { ...NO_MARKS, follow: 1 }, me, null)).toMatchObject({ inIt: false, following: true });
  });

  it("an @mention by someone else puts you in it; your own @ of yourself does not", () => {
    const parent = row({ authorName: "Sam Lee", body: "Can someone check this?" });
    const byOther = [row({ authorName: "Grant", authorRole: "agent", body: "@Jo Park this one is yours", threadParentId: parent.id })];
    expect(summarizeThread(parent, byOther, NO_MARKS, me, null)).toMatchObject({ mentioned: true, inIt: true, following: true, mine: false });
    const bySelf = [row({ authorName: "Jo Park", body: "@Jo Park note to self", threadParentId: parent.id })];
    expect(summarizeThread(parent, bySelf, NO_MARKS, me, null)).toMatchObject({ mentioned: false, mine: true });
  });

  it("Unfollow keeps the thread in the list but out of your counts", () => {
    const { parent, replies } = thread();
    const summary = summarizeThread(parent, replies, { ...NO_MARKS, follow: 0 }, me, null);
    expect(summary).toMatchObject({ inIt: true, following: false, unread: true });
    expect(threadsCounts([summary])).toEqual({ unread: 0, waiting: 0, mentions: 0 });
  });

  it("read takes it out of the count; a newer reply brings it back (like Slack)", () => {
    const { parent, replies } = thread();
    const readNow = summarizeThread(parent, replies, { ...NO_MARKS, lastRead: replies[1].id }, me, null);
    expect(readNow).toMatchObject({ unread: false, newCount: 0 });
    expect(threadsCounts([readNow]).unread).toBe(0);
    const newer = [...replies, row({ authorName: "Grant", authorRole: "agent", body: "Moved it.", threadParentId: parent.id })];
    expect(summarizeThread(parent, newer, { ...NO_MARKS, lastRead: replies[1].id }, me, null)).toMatchObject({ unread: true, newCount: 1 });
  });

  it("waiting on you needs an AI question aimed at you", () => {
    const { parent, replies } = thread();
    const noQuestion = [replies[0], { ...replies[1], body: "Team 3 is free at 10." }];
    expect(isWaitingOnMe(parent, noQuestion, me)).toBe(false);
    const personAsks = [replies[0], { ...replies[1], authorName: "Sam Lee", authorRole: "office" }];
    expect(isWaitingOnMe(parent, personAsks, me)).toBe(false);
    const someoneElseLast = [replies[0], row({ authorName: "Sam Lee", body: "I'll look", threadParentId: parent.id }), replies[1]];
    expect(isWaitingOnMe(parent, someoneElseLast, me)).toBe(false);
    const atsMe = [...someoneElseLast.slice(0, 2), { ...replies[1], body: "@Jo Park should I move it?" }];
    expect(isWaitingOnMe(parent, atsMe, me)).toBe(true);
    const deletedQuestion = [replies[0], { ...replies[1], metadata: DELETED }];
    expect(isWaitingOnMe(parent, deletedQuestion, me)).toBe(false);
  });

  it("leaves deleted replies out of the count and the last line", () => {
    const { parent, replies } = thread();
    const withDeleted = [...replies, row({ authorName: "Sam Lee", body: "oops", metadata: DELETED, threadParentId: parent.id })];
    const summary = summarizeThread(parent, withDeleted, { ...NO_MARKS, lastRead: replies[1].id }, me, null);
    expect(summary).toMatchObject({ replyCount: 2, unread: false });
    expect(summary.lastReply?.from).toBe("Grant");
    expect(summarizeThread({ ...parent, metadata: DELETED }, replies, NO_MARKS, me, null).title).toBe("Deleted message");
  });

  it("search text holds every word of the thread, the first message and all replies, without deleted ones (owner, 2026-12-27)", () => {
    const { parent, replies } = thread();
    const middle = row({ authorName: "Sam Lee", body: "Dana Whitfield called about this too", threadParentId: parent.id });
    const gone = row({ authorName: "Sam Lee", body: "secret oops", metadata: DELETED, threadParentId: parent.id });
    const text = summarizeThread(parent, [replies[0], middle, gone, replies[1]], NO_MARKS, me, null).searchText;
    expect(text).toContain("vince day asked to move friday's cleaning.");
    expect(text).toContain("dana whitfield called about this too");
    expect(text).toContain("sam lee");
    expect(text).not.toContain("secret oops");
    expect(threadSearchText(parent, [row({ body: "x".repeat(5000), threadParentId: parent.id })]).length).toBe(2000);
  });

  it("leaves system lines out of the faces", () => {
    const { parent, replies } = thread();
    const joined = [...replies, row({ authorName: "System", authorRole: "system", body: "Kai joined the thread", threadParentId: parent.id })];
    expect(summarizeThread(parent, joined, NO_MARKS, me, null).participants).not.toContain("System");
  });

  it("counts for the sidebar: followed threads with new replies", () => {
    const { parent, replies } = thread();
    const a = summarizeThread(parent, replies, NO_MARKS, me, null);
    const mention = { ...a, parentId: 2, waitingOnMe: false, mentioned: true };
    const read = { ...a, parentId: 3, unread: false, waitingOnMe: false };
    expect(threadsCounts([a, mention, read])).toEqual({ unread: 2, waiting: 1, mentions: 1 });
  });

  it("the working line comes from the thread's typing state", async () => {
    markTyping(readKey(4242), "agent:Felix", "Felix", 6_000, true, Date.now(), "Checking the schedule");
    const { typersFor } = await import("./chatTyping");
    expect(typersFor(readKey(4242), "", Date.now()).agents).toEqual(["Felix"]);
  });
});

function item(values: Partial<ThreadItem> = {}): ThreadItem {
  return {
    parentId: 1, channel: "schedule", boardLabel: "Schedule", boardHref: "/admin/boards/schedule?thread=1", title: "Move Friday", parentFrom: "Grant", parentAi: true,
    parentTs: T0, replyCount: 2, lastReply: { id: 3, from: "Grant", ai: true, body: "Should I move it?", ts: T0 }, lastActivityTs: T0, participants: ["Grant", "Jo Park"],
    unread: true, newCount: 1, inIt: true, following: true, mentioned: false, mine: true, waitingOnMe: false, working: null, ...values,
  };
}

describe("Threads page list model", () => {
  it("tabs pick the right threads", () => {
    expect(inTab(item(), "all")).toBe(true);
    expect(inTab(item({ unread: false }), "all")).toBe(true);
    expect(inTab(item({ following: false }), "unread")).toBe(false);
    expect(inTab(item({ unread: false }), "unread")).toBe(false);
    expect(inTab(item({ waitingOnMe: true }), "waiting")).toBe(true);
    expect(inTab(item({ mentioned: true }), "mentions")).toBe(true);
    expect(inTab(item({ mine: false }), "mine")).toBe(false);
  });

  it("search matches every word in title, board, names or last reply", () => {
    expect(matchesSearch(item(), "friday grant")).toBe(true);
    expect(matchesSearch(item(), "schedule move")).toBe(true);
    expect(matchesSearch(item(), "friday payroll")).toBe(false);
    expect(matchesSearch(item(), "  ")).toBe(true);
  });

  it("filters by board", () => {
    const list = [item(), item({ parentId: 2, channel: "sales" })];
    expect(filterThreads(list, "all", "sales", "").map((t) => t.parentId)).toEqual([2]);
    expect(filterThreads(list, "all", "all", "").length).toBe(2);
  });

  it("groups: today, yesterday, earlier, newest reply first; waiting on you no longer pins old threads on top (owner, 2026-12-27)", () => {
    const now = Date.parse("2026-12-24T18:00:00Z");
    const list = [
      item({ parentId: 1, lastActivityTs: now - 60_000 }),
      item({ parentId: 2, lastActivityTs: now - 26 * 3_600_000 }),
      item({ parentId: 3, lastActivityTs: now - 5 * 86_400_000 }),
      item({ parentId: 4, lastActivityTs: now - 4 * 86_400_000, waitingOnMe: true }),
      item({ parentId: 5, lastActivityTs: now - 30_000 }),
    ];
    expect(groupThreads(list, "all", now).map((g) => [g.key, g.items.map((t) => t.parentId)])).toEqual([["today", [5, 1]], ["yesterday", [2]], ["earlier", [4, 3]]]);
  });

  it("search finds a name anywhere in the thread, not only the first and last lines (owner, 2026-12-27)", () => {
    const thread = item({ searchText: "felix new card for dana whitfield: wants friday moved jo park i called her back grant done" });
    expect(matchesSearch(thread, "whitfield")).toBe(true);
    expect(matchesSearch(thread, "dana called")).toBe(true);
    expect(matchesSearch(thread, "whitfield payroll")).toBe(false);
    expect(matchesSearch(item(), "whitfield")).toBe(false);
  });

  it("small helpers", () => {
    expect(replyLabel(1)).toBe("1 reply");
    expect(replyLabel(3)).toBe("3 replies");
    expect(mediaList('["a.jpg","b.jpg"]')).toEqual(["a.jpg", "b.jpg"]);
    expect(mediaList("https://x.test/a.jpg")).toEqual(["https://x.test/a.jpg"]);
    expect(mediaList(null)).toEqual([]);
    expect(attachmentUrl("https://pub-x.r2.dev/a.jpg")).toBe(`/api/media-proxy?url=${encodeURIComponent("https://pub-x.r2.dev/a.jpg")}`);
    expect(threadTeamFor("command").map((bot) => bot.name)).toEqual(["Maya"]);
    expect(threadTeamFor("schedule").map((bot) => bot.name)).toContain("Grant");
  });
});

describe("Threads page wiring (source checks)", () => {
  it("has a route, a sidebar link with its own icon and a count", () => {
    expect(read("client/src/App.tsx")).toContain('<Route path={"/admin/threads"} component={BaseboardThreads} />');
    expect(read("client/src/baseboard/shellModel.ts")).toContain('{ key: "threads", label: "Threads", href: "/admin/threads", icon: "threads" }');
    expect(read("client/src/baseboard/BbIcon.tsx")).toContain('threads: <><path d="M4 5h11');
    expect(read("client/src/baseboard/boardNav.ts")).toContain('threads: SidebarThreadsPage');
    const shell = read("client/src/baseboard/BbShell.tsx");
    expect(shell).toContain("trpc.opsChat.threadsUnreadCount.useQuery");
    expect(shell).toMatch(/threads: badge\(/);
  });

  it("the open thread is the boards' own thread pane (owner: \"they use the new thread design\")", () => {
    const page = read("client/src/pages/BaseboardThreads.tsx");
    expect(page).toContain('import("@/pages/CommandChatExactLive").then((module) => ({ default: module.StandaloneBoardThread }))');
    expect(page).toContain("<StandaloneBoardThread parentId={open.parentId} channel={open.channel}");
    expect(page).toContain("trpc.opsChat.markRead.useMutation");
    expect(page).toContain("channel: `thread:${parentId}`");
    expect(page).toContain("trpc.opsChat.setThreadFollow.useMutation");
    expect(page).toContain("trpc.opsChat.setThreadRead.useMutation");
    expect(page).toContain("<BbShell active=\"threads\">");
    // no thread drawing of its own any more
    expect(page).not.toMatch(/function ReplyEntry|function OpenThread|th-compose|sendMessage|deleteMessage|editMessage/);

    const live = read("client/src/pages/CommandChatExactLive.tsx");
    const start = live.indexOf("export function StandaloneBoardThread(");
    expect(start).toBeGreaterThan(0);
    const block = live.slice(start, live.indexOf("\nfunction SmsInboxRow(", start));
    // the same ThreadPanel the boards use, in the board pane wrapper, with the board's send and teammate calls
    expect(block).toContain('<aside className="bb-board-side ccc-app ccc-widget-app ccc-live" aria-label="Thread">');
    expect(block).toContain("<ThreadPanel thread={thread}");
    expect(block).toContain("aiTeam={aiTeam} onTeammate={changeTeammate}");
    expect(block).toContain('authorRole: "office", threadParentId: parentId');
    expect(block).toContain("trpc.opsChat.threadTeammate.useMutation");
    expect(block).toContain("teammate.mutate({ parentId, name, action, authorName: callerName || \"MIB Team\" }");
    expect(block).not.toMatch(/deleteMessage|editMessage/);
    // the board page itself still uses the same ThreadPanel as before
    // The pane shows the first message at once (owner, 2026-12-28), then the replies.
    expect(live).toContain("threadId !== null ? <ThreadPanel thread={threadShown} loadingReplies={!threadDetail}");
  });

  it("the router checks the thread exists before saving a mark, and uses the caller's own id", () => {
    const router = read("server/opsChatRouter.ts");
    const block = router.slice(router.indexOf("threadsInbox: opsChatProcedure"), router.indexOf("Channel message counts for the sidebar badges"));
    expect(block).toContain("readerId: ctx.opsCaller.id");
    expect(block.match(/latestReplyId\(db, input\.parentId\)/g)?.length).toBe(1);
    expect(block).toContain("const mark = await threadReadMark(db, input.parentId, ");
    expect(block).toContain("if (mark === null) throw new TRPCError");
    expect(block).not.toContain("setThreadDone");
    expect(block.match(/throw new TRPCError\(\{ code: "NOT_FOUND"/g)?.length).toBe(2);
    expect(block).not.toMatch(/\.delete\(|insert\(opsChatMessages|update\(opsChatMessages/);
  });

  it("the old command-only thread list (bell, board popup) is unchanged", () => {
    const router = read("server/opsChatRouter.ts");
    expect(router).toContain("listActiveThreads:");
    expect(router).toContain("markAllActiveThreadsRead:");
  });

  it("the page styles stay inside the Baseboard", () => {
    const css = read("client/src/baseboard/threads-page.css").replace(/\/\*[\s\S]*?\*\//g, "");
    const selectors: string[] = [];
    let buffer = "";
    let inKeyframes = 0;
    for (const char of css) {
      if (char === "{") {
        const head = buffer.trim();
        buffer = "";
        if (head.startsWith("@keyframes")) { inKeyframes = 1; continue; }
        if (head.startsWith("@")) continue;
        if (inKeyframes) { inKeyframes += 1; continue; }
        selectors.push(...head.split(",").map((part) => part.trim()).filter(Boolean));
      } else if (char === "}") {
        if (inKeyframes) inKeyframes -= 1;
        buffer = "";
      } else if (char === ";") buffer = "";
      else buffer += char;
    }
    expect(selectors.length).toBeGreaterThan(80);
    expect(selectors.filter((selector) => !selector.startsWith(".bb-root"))).toEqual([]);
  });
});
