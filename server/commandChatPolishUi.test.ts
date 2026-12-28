import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

// Command Chat polish (owner-approved 2026-12-12): quieter messages, grouped runs, alert cards, compact quotes,
// "3 replies" lines. Display only, plus who-replied/when on the channel list. Offline, invented data only.
vi.mock("@/lib/trpc", () => ({ trpc: { opsChat: {} } }));

const root = path.resolve(__dirname, "..");
const page = readFileSync(path.join(root, "client/src/pages/CommandChatExactLive.tsx"), "utf8");
const styles = readFileSync(path.join(root, "client/src/pages/command-chat-exact-live.css"), "utf8");
const router = readFileSync(path.join(root, "server/opsChatRouter.ts"), "utf8");

describe("grouping back-to-back messages", async () => {
  const { groupsWithPrevious, CHAT_GROUP_WINDOW_MS } = await import("../client/src/components/CommandChatSlackExtras");
  const at = new Date(2026, 11, 12, 9, 0).getTime();
  const ann = (ts: number) => ({ from: "Ann Example", role: "office", ts });
  it("groups the same person within 5 minutes", () => {
    expect(CHAT_GROUP_WINDOW_MS).toBe(5 * 60 * 1000);
    expect(groupsWithPrevious(ann(at), ann(at + 60_000))).toBe(true);
    expect(groupsWithPrevious(ann(at), ann(at + 5 * 60_000))).toBe(true);
  });
  it("does not group a different person, role, a longer gap, another day or the first message", () => {
    expect(groupsWithPrevious(ann(at), { from: "Bob Sample", role: "office", ts: at + 1000 })).toBe(false);
    expect(groupsWithPrevious(ann(at), { from: "Ann Example", role: "agent", ts: at + 1000 })).toBe(false);
    expect(groupsWithPrevious(ann(at), ann(at + 5 * 60_000 + 1))).toBe(false);
    expect(groupsWithPrevious(ann(at), ann(at - 1000))).toBe(false);
    const late = new Date(2026, 11, 12, 23, 58).getTime();
    expect(groupsWithPrevious(ann(late), ann(late + 3 * 60_000))).toBe(false);
    expect(groupsWithPrevious(null, ann(at))).toBe(false);
  });
  it("the page only groups plain person-written messages and never across the unread line or a Seen-by line", () => {
    expect(page).toContain("if (entry.message.id === unreadAnchorId || seenBy?.messageId === previous.message.id) continue;");
    expect(page).toContain("if (superAlertMessageIdSet.has(previous.message.id) || superAlertMessageIdSet.has(entry.message.id)) continue;");
    expect(page).toContain("if (!isPlainChatMessage(previous.message) || !isPlainChatMessage(entry.message)) continue;");
    expect(page).toContain('return message.role !== "system"');
    expect(page).toContain('grouped={groupedIds.has(entry.message.id)}');
    expect(styles).toContain(".ccc-live .ccc-group-message.is-grouped>.ccc-group-avatar{visibility:hidden");
  });
  it("a grouped message still shows (edited) and Pinned", () => {
    expect(page).toContain('{grouped && (pinned || chatMessageFlags(message.metadata).editedAt) && <div className="ccc-live-grouped-notes">');
  });
});

describe("thread reply line", async () => {
  const { threadSummaryText } = await import("../client/src/components/CommandChatSlackExtras");
  const { threadReplySummaries } = await import("./commandChatSlack");
  const now = new Date(2026, 11, 12, 15, 0).getTime();
  it("says how many replies and when the last one came", () => {
    expect(threadSummaryText(1, null, now)).toEqual({ count: "1 reply", last: null });
    const today = threadSummaryText(3, new Date(2026, 11, 12, 9, 31).getTime(), now);
    expect(today.count).toBe("3 replies");
    expect(today.last).toMatch(/^Last reply 9:31/);
    expect(threadSummaryText(2, new Date(2026, 11, 11, 9, 31).getTime(), now).last).toMatch(/^Last reply Dec 11$/);
  });
  it("server summary: newest reply time and up to 3 repliers, most recent first", () => {
    const d = (minute: number) => new Date(2026, 11, 12, 9, minute);
    const map = threadReplySummaries([
      { threadParentId: 5, authorName: "Ann Example", createdAt: d(1) },
      { threadParentId: 5, authorName: "Bob Sample", createdAt: d(3) },
      { threadParentId: 5, authorName: "Ann Example", createdAt: d(4) },
      { threadParentId: 5, authorName: "Cat Other", createdAt: d(2) },
      { threadParentId: 5, authorName: "Dee Fourth", createdAt: d(0) },
      { threadParentId: 9, authorName: " ", createdAt: d(7) },
      { threadParentId: null, authorName: "Nobody", createdAt: d(9) },
    ]);
    expect(map.get(5)).toEqual({ lastReplyAt: d(4).getTime(), authors: ["Ann Example", "Bob Sample", "Cat Other"] });
    expect(map.get(9)).toEqual({ lastReplyAt: d(7).getTime(), authors: [] });
    expect(map.size).toBe(2);
  });
  it("the channel list adds who replied and when, without changing the count", () => {
    expect(router).toContain("select({ threadParentId: opsChatMessages.threadParentId, authorName: opsChatMessages.authorName, createdAt: opsChatMessages.createdAt })");
    expect(router).toContain("replyCount: m.threadParentId ? 0 : (replyCounts[m.id] ?? 0),");
    expect(router).toContain("lastReplyAt: m.threadParentId ? null : (replySummaries.get(m.id)?.lastReplyAt ?? null),");
    expect(router).toContain("replyAuthors: m.threadParentId ? [] : (replySummaries.get(m.id)?.authors ?? []),");
  });
  it("the page shows the line under the message, on deleted messages that still have a thread, and under agent cards on a board", () => {
    // Third place: agent cards, alerts and task cards on a board (owner-approved 2026-12-23).
    expect(page.match(/<ThreadSummaryButton count=\{message\.replyCount\}/g)?.length).toBe(3);
  });
  it("every card with replies shows the faces and reply count, even while an agent works on it or after it finished (owner, 2026-12-27)", () => {
    expect(page).toContain("{message.replyCount > 0 && <ThreadSummaryButton count={message.replyCount} lastReplyAt={message.lastReplyAt} authors={message.replyAuthors ?? []} photoMap={photoMap} onOpen={onThread} />}");
    expect(page).not.toContain("message.replyCount > 0 && !followThrough && !followDone");
  });
});

describe("alert cards (display only)", async () => {
  const { systemAlertView } = await import("../client/src/components/CommandChatSlackExtras");
  it("the unanswered-text alarm reads as a title, who, and the quoted text", () => {
    expect(systemAlertView('🚨 UNANSWERED — 34 MIN\nUnknown\n"🚨 No-Show Alert Cleaner: Sparkle Team Client: Pat Invented"')).toEqual({
      title: "Unanswered text · 34 min", tone: "urgent", lines: ["Unknown sender"], quote: "No-Show Alert Cleaner: Sparkle Team Client: Pat Invented",
    });
    expect(systemAlertView('🔴 UNANSWERED — 61 MIN\nPat Invented\n"Hi, can I move my cleaning?"')?.title).toBe("Unanswered text · 61 min");
    expect(systemAlertView("🚨🚨 OVERDUE — 1h 30m\nPat Invented\n(no preview)")).toEqual({ title: "Overdue text · 1h 30m", tone: "urgent", lines: ["Pat Invented", "(no preview)"], quote: null });
  });
  it("other multi-line notices become calm cards; all-capital titles are softened", () => {
    expect(systemAlertView("WEEKLY SUMMARY READY\n12 bookings this week")).toEqual({ title: "Weekly summary ready", tone: "info", lines: ["12 bookings this week"], quote: null });
    expect(systemAlertView("🚨 No-Show Alert\nCleaner: Sparkle Team")?.tone).toBe("urgent");
  });
  it("short one-line notices keep the small pill", () => {
    expect(systemAlertView("Booking announced")).toBeNull();
    expect(systemAlertView("")).toBeNull();
  });
  it("the page uses the card before the pill and never changes the saved text", () => {
    expect(page).toContain("const systemAlert = system ? systemAlertView(message.body) : null;");
    expect(page.indexOf("if (systemAlert) return <SystemAlertCard")).toBeLessThan(page.indexOf('if (system) return <div className="ccc-message ccc-message-system">'));
  });
});

describe("quieter message actions", () => {
  it("added reactions stay under the message; the action bar holds the buttons", () => {
    expect(page).toContain('{reactionEntries.length > 0 && <div className="ccc-live-reaction-strip">');
    expect(page).toContain('<div className="ccc-live-message-tools ccc-live-hover-tools" role="toolbar" aria-label="Message actions">');
    expect(page).toContain('aria-label="Reply" title="Reply with a quote"><Reply /></button>');
    expect(page).toContain('aria-label="Thread" title="Reply in thread"><MessageSquareText /></button>');
  });
  it("the bar only floats where there is a mouse; hidden bars ignore clicks; focus and open menus keep it shown", () => {
    expect(styles).toContain("@media (hover:hover){");
    expect(styles).toContain("opacity:0;pointer-events:none;");
    expect(styles).toContain(".ccc-live .ccc-group-message:hover .ccc-live-hover-tools,.ccc-live .ccc-group-message:focus-within .ccc-live-hover-tools,.ccc-live .ccc-live-hover-tools:has(.ccc-live-reaction-grid),.ccc-live .ccc-live-hover-tools:has(.ccc-live-delete-confirm){opacity:1;pointer-events:auto;transform:none}");
  });
  it("my messages stay on the right with their bar beside them, and the mouse can reach the bar", () => {
    expect(styles).toContain(".ccc-live .ccc-group-message-right .ccc-live-hover-tools{top:22px;right:calc(100% + 6px)}");
    // Owner report (staging, 2026-12-12): the bar hid while the mouse crossed the gap between my message and the bar.
    // The space to the left of my message (where the bar sits, about 202px wide) now counts as part of the message.
    expect(styles).toContain('.ccc-live .ccc-group-message-right::before{content:"";position:absolute;top:0;bottom:0;right:100%;width:216px}');
    const hoverBlock = styles.slice(styles.indexOf("@media (hover:hover){"));
    expect(hoverBlock).toContain(".ccc-group-message-right::before");
    // The "Jump to unread" pill stays above a hovered message (z-index 9) and that space, so it can always be clicked.
    expect(hoverBlock).toContain(".ccc-live .ccc-live-jump-unread{z-index:10}");
    expect(hoverBlock).toContain(".ccc-live .ccc-live-jump-unread+.ccc-message-stream{padding-top:60px}");
    // There is room for it: my messages leave at least 230px free on their left.
    expect(styles).toContain(".ccc-widget-app.ccc-live .ccc-group-message-right{max-width:min(79%,calc(100% - 230px))}");
  });
  it("the reply quote sits above the message as one line", () => {
    expect(page).toContain('<button type="button" className="ccc-live-quoted-reply" onClick={onThread} title={`Replying to ${message.replyToAuthor ?? "a message"}: ${message.replyToBody}`}><b>{message.replyToAuthor}</b><span>{message.replyToBody}</span></button>');
    expect(styles).toContain("text-align:left;white-space:nowrap;cursor:pointer}");
  });
});
