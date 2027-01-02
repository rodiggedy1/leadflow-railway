// Owner-approved 2026-12-27 ("Approved"): the sidebar Threads number drops right away when a thread is opened on a board,
// "Mark all as read" on the Threads page, and a clicked notification closes the panel. Offline, invented data only.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { allReadMarks, summarizeThread, type ThreadSummary } from "./threadsInbox";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const thread = (parentId: number, unread: boolean, lastReplyId: number | null): ThreadSummary => ({
  parentId, channel: "command", boardLabel: "Command Chat", boardHref: `/admin/boards/mib-command?thread=${parentId}`, title: "Maple St",
  parentFrom: "Jo Park", parentAi: false, parentTs: 1, replyCount: lastReplyId ? 1 : 0,
  lastReply: lastReplyId ? { id: lastReplyId, from: "Sam Rivera", ai: false, body: "ok", ts: 2 } : null, lastActivityTs: 2,
  participants: ["Jo Park", "Sam Rivera"], unread, newCount: unread ? 1 : 0, inIt: true, following: true, mentioned: false, mine: true,
  waitingOnMe: false, readUpTo: lastReplyId ?? 0, working: null, searchText: "",
});

describe("Mark all as read", () => {
  it("marks every unread thread read up to its newest reply, and leaves read ones alone", () => {
    expect(allReadMarks([thread(1, true, 50), thread(2, false, 60), thread(3, true, 40), thread(4, true, null)]))
      .toEqual([{ parentId: 1, mark: 50 }, { parentId: 3, mark: 40 }]);
    expect(allReadMarks([])).toEqual([]);
  });

  it("saves the highest reply number, even when the newest reply by time has a lower number", () => {
    expect(allReadMarks([{ ...thread(5, true, 70), readUpTo: 90 }])).toEqual([{ parentId: 5, mark: 90 }]);
  });

  it("the server saves only the person's own read marks, for the threads in their list", () => {
    const router = read("server/opsChatRouter.ts");
    const block = router.slice(router.indexOf("markAllThreadsRead: opsChatProcedure"), router.indexOf("Channel message counts for the sidebar badges."));
    expect(block).toContain("const { threads } = await loadThreadsInbox(db, viewer, { days: input?.days });");
    expect(block).toContain("await saveThreadMark(db, { readerId: ctx.opsCaller.id, name: ctx.opsCaller.name }, readKey(parentId), mark);");
    expect(block).not.toMatch(/insert\(|delete\(|update\(/);
  });

  it("a button on the Threads page, off when nothing is unread, refreshes the list and the sidebar", () => {
    const page = read("client/src/pages/BaseboardThreads.tsx");
    expect(page).toContain("const markAll = trpc.opsChat.markAllThreadsRead.useMutation();");
    expect(page).toContain('disabled={!anyUnread || markAll.isPending} onClick={markAllRead}>{markAll.isPending ? "Marking…" : "Mark all as read"}</button>');
    expect(page).toContain("markAll.mutate({ days }, { onSuccess: refresh,");
    expect(page).toContain("void utils.opsChat.threadsUnreadCount.invalidate();");
  });
});

describe("opening a thread on a board", () => {
  it("refreshes the sidebar Threads number and the Threads list right away, not only the bell", () => {
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    expect(page).toContain("const threadLatestId = (threadDetail?.replies ?? []).reduce((max, reply) => Math.max(max, reply.id), 0) || (threadDetail?.parent?.id ?? 0);");
    expect(page).toContain("channel: `thread:${threadId}` }).then(() => Promise.all([utils.opsChat.listActiveThreads.invalidate(), utils.opsChat.threadsUnreadCount.invalidate(), utils.opsChat.threadsInbox.invalidate()]))");
  });
});

describe("notifications", () => {
  it("clicking one closes the panel", () => {
    expect(read("client/src/baseboard/BbUtility.tsx")).toContain('className={`bb-noticerow${notice.unread ? " has-unread" : ""}`} onClick={() => setOpen(false)}>');
  });
});

// Owner, 2026-12-27: "read should be you clicking on a card" — and a read thread is not "waiting on you".
const row = (id: number, authorName: string, body: string, ai = false) => ({
  id, channel: "command", authorName, authorRole: ai ? "agent" : "staff", body, createdAt: new Date(1_700_000_000_000 + id * 1000),
  metadata: ai ? JSON.stringify({ aiTeammate: true }) : null, threadParentId: id === 1 ? null : 1,
});
describe("read means you clicked the card", () => {
  const viewer = { names: ["Jo Park"] };
  const parent = row(1, "Jo Park", "Move the Maple St cleaning?");
  const replies = [row(2, "Maya", "@Jo Park which day works?", true)];

  it("an unread question from an agent is waiting on you; once read it is not, until a new reply comes", () => {
    const unreadOne = summarizeThread(parent as never, replies as never, { lastRead: 0, follow: null }, viewer, null);
    expect(unreadOne.unread).toBe(true);
    expect(unreadOne.waitingOnMe).toBe(true);
    const readOne = summarizeThread(parent as never, replies as never, { lastRead: 2, follow: null }, viewer, null);
    expect(readOne.unread).toBe(false);
    expect(readOne.waitingOnMe).toBe(false);
    const again = summarizeThread(parent as never, [...replies, row(3, "Maya", "@Jo Park still need a day?", true)] as never, { lastRead: 2, follow: null }, viewer, null);
    expect(again.unread).toBe(true);
    expect(again.waitingOnMe).toBe(true);
  });

  it("the Threads page marks a thread read only after you click it (or move to it with J / K), not when it opens by itself", () => {
    const page = read("client/src/pages/BaseboardThreads.tsx");
    expect(page).toContain("{clickedId === open.parentId ? <ReadMarker parentId={open.parentId} onChanged={refresh} /> : null}");
    expect(page).toContain("onOpen={() => { autoOpen.current = true; scrollOnOpen.current = false; setClickedId(thread.parentId); openThread(thread.parentId); }}");
    expect(page).not.toMatch(/\n\s*<ReadMarker /);
  });

  it("cards: no board-colour stripe or dark outline; unread cards light blue", () => {
    const page = read("client/src/pages/BaseboardThreads.tsx");
    const css = read("client/src/baseboard/threads-page.css");
    expect(page).not.toContain('<span className="th-stripe"');
    expect(page).toContain('<span className="th-board"># {thread.boardLabel}</span>');
    expect(css).toContain(".bb-root .th-ring, .bb-root .th-stripe { display: none; }");
    expect(css).toContain(".bb-root .th-row.is-unread { background: #eef4fe; border-color: #cddff8; }");
  });
});
