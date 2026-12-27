// Owner-approved 2026-12-27 ("Approved"): the sidebar Threads number drops right away when a thread is opened on a board,
// "Mark all as read" on the Threads page, and a clicked notification closes the panel. Offline, invented data only.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { allReadMarks, type ThreadSummary } from "./threadsInbox";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const thread = (parentId: number, unread: boolean, lastReplyId: number | null): ThreadSummary => ({
  parentId, channel: "command", boardLabel: "Command Chat", boardHref: `/admin/boards/mib-command?thread=${parentId}`, title: "Maple St",
  parentFrom: "Jo Park", parentAi: false, parentTs: 1, replyCount: lastReplyId ? 1 : 0,
  lastReply: lastReplyId ? { id: lastReplyId, from: "Sam Rivera", ai: false, body: "ok", ts: 2 } : null, lastActivityTs: 2,
  participants: ["Jo Park", "Sam Rivera"], unread, newCount: unread ? 1 : 0, inIt: true, following: true, mentioned: false, mine: true,
  waitingOnMe: false, working: null, searchText: "",
});

describe("Mark all as read", () => {
  it("marks every unread thread read up to its newest reply, and leaves read ones alone", () => {
    expect(allReadMarks([thread(1, true, 50), thread(2, false, 60), thread(3, true, 40), thread(4, true, null)]))
      .toEqual([{ parentId: 1, mark: 50 }, { parentId: 3, mark: 40 }]);
    expect(allReadMarks([])).toEqual([]);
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
    expect(page).toContain("channel: `thread:${threadId}` }).then(() => Promise.all([utils.opsChat.listActiveThreads.invalidate(), utils.opsChat.threadsUnreadCount.invalidate(), utils.opsChat.threadsInbox.invalidate()]))");
  });
});

describe("notifications", () => {
  it("clicking one closes the panel", () => {
    expect(read("client/src/baseboard/BbUtility.tsx")).toContain('className={`bb-noticerow${notice.unread ? " has-unread" : ""}`} onClick={() => setOpen(false)}>');
  });
});
