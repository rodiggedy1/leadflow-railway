import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

// Command Chat, Slack-style basics (owner-approved 2026-12-12): the screen pieces, offline with invented data.
// Nothing here talks to a server, a database or any outside service.
vi.mock("@/lib/trpc", () => {
  const mutation = () => ({ useMutation: () => ({ mutateAsync: vi.fn(), mutate: vi.fn(), isPending: false }) });
  const invalidate = { invalidate: vi.fn() };
  return {
    trpc: {
      useUtils: () => ({ opsChat: new Proxy({}, { get: () => invalidate }) }),
      opsChat: {
        editChatMessage: mutation(),
        deleteChatMessage: mutation(),
        sendDirectMessage: mutation(),
        markDirectMessagesRead: mutation(),
        uploadOpsPhoto: mutation(),
        // Part 2: files, "Typing…" and "Seen".
        uploadChatFile: mutation(),
        setTyping: mutation(),
        getTyping: { useQuery: () => ({ data: { typers: [] } }) },
        directMessageSeen: { useQuery: () => ({ data: undefined }) },
        searchTeamChat: { useQuery: () => ({ data: [], isFetching: false, isError: false }) },
        directMessageConversation: { useQuery: () => ((globalThis as any).__dmConversation ? { data: (globalThis as any).__dmConversation, isLoading: false, isError: false } : { data: undefined, isLoading: true, isError: false }) },
        // Private-message upgrades (2026-12-25): reactions.
        toggleDirectMessageReaction: mutation(),
        // Staff calls (2026-12-25): the 📞 button reads whether calls are on.
        staffCallState: { useQuery: () => ({ data: undefined }) },
        startStaffCall: mutation(),
      },
    },
  };
});

const slack = await import("../client/src/components/CommandChatSlack");
const root = path.resolve(import.meta.dirname, "..");
const page = readFileSync(path.join(root, "client/src/pages/CommandChatExactLive.tsx"), "utf8");
const component = readFileSync(path.join(root, "client/src/components/CommandChatSlack.tsx"), "utf8");
const router = readFileSync(path.join(root, "server/opsChatRouter.ts"), "utf8");
const styles = readFileSync(path.join(root, "client/src/pages/command-chat-exact-live.css"), "utf8");

const ann = { name: "Ann Example", names: ["Ann Example", "Ann"], key: "ann@invented.test", canModerate: false };
const admin = { name: "Cat Admin", names: ["Cat Admin"], key: "cat@invented.test", canModerate: true };
const edited = JSON.stringify({ chatEdit: { at: 1_800_000_000_000 } });
const deletedByAdmin = JSON.stringify({ chatDeleted: { at: 1, by: "Cat Admin" } });
const typed = (values: Partial<{ id: number; from: string; role: string; quickAction: string | null; metadata: string | null; mine: boolean }> = {}) =>
  ({ id: 10, from: "Ann Example", role: "office", quickAction: null, metadata: null, ...values });

function withIdentity(identity: typeof ann | null, child: React.ReactElement) {
  return renderToStaticMarkup(React.createElement(slack.CommandChatSlackProvider, { identity, onNotice: vi.fn() }, child));
}

describe("edited and deleted messages", () => {
  it("reads the public flags and ignores anything unreadable", () => {
    expect(slack.chatMessageFlags(edited)).toEqual({ editedAt: 1_800_000_000_000, deleted: false, deletedBy: null });
    expect(slack.chatMessageFlags(deletedByAdmin)).toEqual({ editedAt: null, deleted: true, deletedBy: "Cat Admin" });
    expect(slack.chatMessageFlags(null)).toEqual({ editedAt: null, deleted: false, deletedBy: null });
    expect(slack.chatMessageFlags("{not json chatEdit")).toEqual({ editedAt: null, deleted: false, deletedBy: null });
    expect(slack.chatMessageFlags(JSON.stringify({ bookedByAgentName: "Ann" }))).toEqual({ editedAt: null, deleted: false, deletedBy: null });
  });

  it("shows (edited) and the deleted wording, naming who removed someone else's message", () => {
    expect(renderToStaticMarkup(React.createElement(slack.ChatEditedMark, { metadata: edited }))).toContain(">(edited)</span>");
    expect(renderToStaticMarkup(React.createElement(slack.ChatEditedMark, { metadata: null }))).toBe("");
    const removed = renderToStaticMarkup(React.createElement(slack.ChatDeletedBody, { from: "Bob Sample", metadata: deletedByAdmin }));
    expect(removed).toContain("This message was deleted.");
    expect(removed).toContain("Removed by Cat Admin");
    const own = renderToStaticMarkup(React.createElement(slack.ChatDeletedBody, { from: "Cat Admin", metadata: deletedByAdmin }));
    expect(own).toContain("This message was deleted.");
    expect(own).not.toContain("Removed by");
  });
});

describe("who sees Edit and Delete (the server checks every request again)", () => {
  it("your own typed messages: Edit and Delete; someone else's: nothing", () => {
    expect(slack.chatMessageChangeRights(typed(), ann, "channel")).toEqual({ canEdit: true, canDelete: true });
    expect(slack.chatMessageChangeRights(typed({ from: "ann example" }), ann, "channel")).toEqual({ canEdit: true, canDelete: true });
    expect(slack.chatMessageChangeRights(typed({ from: "Bob Sample" }), ann, "channel")).toEqual({ canEdit: false, canDelete: false });
  });
  it("an admin may delete (not edit) anyone's typed message in the channel, never in someone's private messages", () => {
    expect(slack.chatMessageChangeRights(typed({ from: "Bob Sample" }), admin, "channel")).toEqual({ canEdit: false, canDelete: true });
    expect(slack.chatMessageChangeRights(typed({ from: "Bob Sample", mine: false }), admin, "dm")).toEqual({ canEdit: false, canDelete: false });
  });
  it("cards, system messages, unsent messages and deleted messages can't be changed", () => {
    for (const message of [typed({ quickAction: "new_lead" }), typed({ quickAction: "announce_booking" }), typed({ role: "system" }), typed({ id: -5 }), typed({ metadata: deletedByAdmin })]) {
      expect(slack.chatMessageChangeRights(message, admin.names.includes(message.from) ? admin : { ...ann, canModerate: true }, "channel")).toEqual({ canEdit: false, canDelete: false });
    }
    expect(slack.chatMessageChangeRights(typed(), null, "channel")).toEqual({ canEdit: false, canDelete: false });
  });
  it("renders the buttons only where they apply", () => {
    const mine = withIdentity(ann, React.createElement(slack.ChatMessageChangeTools, { message: typed(), scope: "channel", onEdit: vi.fn() }));
    expect(mine).toContain('aria-label="Edit message"');
    expect(mine).toContain('aria-label="Delete message"');
    const theirs = withIdentity(ann, React.createElement(slack.ChatMessageChangeTools, { message: typed({ from: "Bob Sample" }), scope: "channel", onEdit: vi.fn() }));
    expect(theirs).toBe("");
    const moderated = withIdentity(admin, React.createElement(slack.ChatMessageChangeTools, { message: typed({ from: "Bob Sample" }), scope: "channel", onEdit: vi.fn() }));
    expect(moderated).not.toContain("Edit message");
    expect(moderated).toContain(`aria-label="Delete Bob Sample&#x27;s message"`);
    expect(withIdentity(null, React.createElement(slack.ChatMessageChangeTools, { message: typed(), scope: "channel", onEdit: vi.fn() }))).toBe("");
  });
  it("the editor starts with the message wording and explains its keys", () => {
    const html = withIdentity(ann, React.createElement(slack.ChatMessageEditor, { messageId: 10, initialBody: "gate code is 1234", onDone: vi.fn() }));
    expect(html).toContain('aria-label="Edit message"');
    expect(html).toContain("gate code is 1234");
    expect(html).toContain("Enter to save · Esc to cancel");
  });
});

describe("desktop alerts", () => {
  const base = { quickAction: null as string | null, threadParentId: null as number | null, threadParentFrom: null as string | null };
  const mention = /@(Ann Example|Ann)(?:\b|\s|$)/i;
  it("a new lead, an @mention of me, and replies in threads I started or joined; never my own messages or old ones", () => {
    const messages = [
      { ...base, id: 1, from: "Ann Example", body: "my thread" },
      { ...base, id: 2, from: "Bob Sample", body: "someone else's thread" },
      { ...base, id: 3, from: "Ann Example", body: "joined", threadParentId: 2, threadParentFrom: "Bob Sample" },
      { ...base, id: 4, from: "Bob Sample", body: "old @Ann mention" },
      { ...base, id: 10, from: "Lead Bot", body: "**New lead** Jane\nphone", quickAction: "new_lead" },
      { ...base, id: 11, from: "Bob Sample", body: "hey @Ann can you call?" },
      { ...base, id: 12, from: "Bob Sample", body: "reply to Ann", threadParentId: 1, threadParentFrom: "Ann Example" },
      { ...base, id: 13, from: "Dee Other", body: "reply in joined thread", threadParentId: 2, threadParentFrom: "Bob Sample" },
      { ...base, id: 14, from: "Bob Sample", body: "unrelated thread", threadParentId: 99, threadParentFrom: "Dee Other" },
      { ...base, id: 15, from: "Ann Example", body: "@Ann note to self" },
      { ...base, id: 16, from: "System", body: "booking card @Ann", quickAction: "announce_booking" },
      { ...base, id: 17, from: "Bob Sample", body: "plain chatter" },
    ];
    expect(slack.channelDesktopAlerts(messages, 4, ann, mention).map(({ kind, message }) => [kind, message.id])).toEqual([
      ["lead", 10], ["mention", 11], ["thread", 12], ["thread", 13],
    ]);
  });
  it("private messages: only new ones to me that are still unread, and the first look is silent", () => {
    const person = (key: string, id: number, mine: boolean, unread: number) => ({ agentId: id, name: key, key, photoUrl: null, unread, lastMessage: { id, ts: id, from: key, body: "hi", mine } });
    const first = slack.directMessageDesktopAlerts(null, [person("bob", 5, false, 1)]);
    expect(first.alerts).toEqual([]);
    const second = slack.directMessageDesktopAlerts(first.next, [person("bob", 6, false, 2), person("cat", 7, true, 0), person("dee", 8, false, 0)]);
    expect(second.alerts.map((item) => item.key)).toEqual(["bob"]);
    expect(slack.directMessageDesktopAlerts(second.next, [person("bob", 6, false, 2)]).alerts).toEqual([]);
  });
  it("the browser tab shows how many things are unread", () => {
    expect(slack.unreadTabTitle(0)).toBe("Command Chat");
    expect(slack.unreadTabTitle(3)).toBe("(3) Command Chat");
    expect(slack.unreadTabTitle(250)).toBe("(99+) Command Chat");
  });
  it("only the leader tab pops up, only when switched on and Command Chat is in the background; no phone or web push", () => {
    expect(page).toContain("const desktopAlertsOn = desktopAlerts.enabled && isNotifLeader;");
    expect(component).toContain('if (document.visibilityState === "visible" && document.hasFocus()) return false;');
    expect(component).toContain('localStorage.getItem(DESKTOP_ALERTS_STORAGE_KEY) === "on"');
    for (const text of [component, page]) {
      expect(text).not.toContain("serviceWorker");
      expect(text).not.toContain("pushManager");
      expect(text).not.toContain("VAPID");
    }
    // New-text alerts (owner-approved 2026-12-24): unopened texts also count in the tab title.
    expect(page).toContain("useUnreadTabTitle(directUnreadTotal + unreadMentionIds.length + unreadThreadCount + smsUnreadCount);");
  });
});

describe("search", () => {
  it("highlights every match, keeps special characters literal, and trims long messages around the match", () => {
    const html = renderToStaticMarkup(React.createElement("p", null, slack.highlightSearchTerm("Gate code (50%) — gate", "gate")));
    expect(html).toBe('<p><mark class="ccc-live-search-hit">Gate</mark> code (50%) — <mark class="ccc-live-search-hit">gate</mark></p>');
    expect(renderToStaticMarkup(React.createElement("p", null, slack.highlightSearchTerm("costs $5.00 (approx)", "(approx)")))).toContain('<mark class="ccc-live-search-hit">(approx)</mark>');
    const long = `${"a".repeat(400)} needle ${"b".repeat(400)}`;
    const snippet = slack.searchSnippet(long, "needle");
    expect(snippet.startsWith("…")).toBe(true);
    expect(snippet.endsWith("…")).toBe(true);
    expect(snippet).toContain("needle");
    expect(slack.searchSnippet("short", "x")).toBe("short");
  });
  it("asks for 2 letters first and says what it covers", () => {
    const html = renderToStaticMarkup(React.createElement(slack.TeamChatSearchPanel, { onClose: vi.fn(), onOpenResult: vi.fn() }));
    expect(html).toContain('aria-label="Search team chat"');
    expect(html).toContain("Type at least 2 letters. Searches the command channel, its threads and your own private messages.");
  });
  it("opens results in the right place: private → that conversation, thread reply → its thread, older channel message → side panel", () => {
    expect(page).toContain('if (result.dmWithKey) { setLeftRailTab("direct"); openDirectMessage(result.dmWithKey, result.id); }');
    expect(page).toContain('if (result.kind === "thread" && result.threadParentId) { openThreadAt(result.threadParentId, result.id); return; }');
    expect(page).toContain("if (!element) { openThreadAt(messageId, null); return; }");
  });
});

describe("private messages", () => {
  const people = [
    { agentId: 1, name: "Bob Sample", key: "bob@invented.test", photoUrl: null, unread: 2, lastMessage: { id: 9, ts: Date.now(), from: "Bob Sample", body: "**Hi**\nsecond line", mine: false } },
    { agentId: 2, name: "Cat Admin", key: "cat@invented.test", photoUrl: "/cat.png", unread: 0, lastMessage: { id: 8, ts: Date.now(), from: "Ann Example", body: "sent", mine: true } },
    { agentId: 3, name: "Dee Other", key: "dee@invented.test", photoUrl: null, unread: 0, lastMessage: null },
  ];
  const list = (filter = "", extra: Record<string, unknown> = {}) => renderToStaticMarkup(React.createElement(slack.DirectMessageList, {
    people, filter, loading: false, failed: false, activeKey: "cat@invented.test", presenceByAgentId: new Map([[1, "online" as const], [2, "away" as const]]), onOpen: vi.fn(), ...extra,
  }));
  it("lists staff with presence, preview, and unread counts", () => {
    const html = list();
    expect(html).toContain("Private between the two of you");
    expect(html).toContain('aria-label="Private messages with Bob Sample, 2 unread"');
    expect(html).toContain('class="ccc-live-dm-presence is-online"');
    expect(html).toContain('class="ccc-live-dm-presence is-away"');
    expect(html).toContain('class="ccc-live-dm-presence is-offline"');
    expect(html).toContain(">Hi</small>");
    expect(html).toContain(">You: sent</small>");
    expect(html).toContain(">No messages yet</small>");
    expect(html).toContain('<b class="ccc-live-dm-unread">2</b>');
    expect(html).toContain("ccc-live-dm-row is-active");
  });
  it("filters by name and explains empty states", () => {
    expect(list("dee")).toContain("Dee Other");
    expect(list("dee")).not.toContain("Bob Sample");
    expect(list("zzz")).toContain("No one matches your search.");
    expect(list("", { people: [], loading: true })).toContain("Loading staff…");
    expect(list("", { people: [], failed: true })).toContain("Private messages couldn&#x27;t be loaded.");
  });
  it("the conversation panel is clearly private and loads before showing messages", () => {
    const html = withIdentity(ann, React.createElement(slack.DirectMessagePanel, {
      withKey: "bob@invented.test", person: people[0], presence: "online", focusMessageId: null, mediaDisplayUrl: (url: string) => url, onClose: vi.fn(), onOpenPhoto: vi.fn(), onNotice: vi.fn(),
    }));
    expect(html).toContain('aria-label="Private messages with Bob Sample"');
    expect(html).toContain("Private · only the two of you can see this");
    expect(html).toContain("Loading messages…");
    expect(html).toContain('aria-label="Send private message"');
    expect(html).toContain('placeholder="Message Bob…"');
  });
  it("live updates never carry who or what; each person reloads only their own messages", () => {
    expect(router).toContain('broadcastOpsUpdate("new_message", { channel: "dm" });');
    expect(page).toContain('if (updatedChannel === "dm") {');
    expect(page).toContain('liveRefresh.request("dm-inbox", () => utils.opsChat.directMessageInbox.invalidate());');
  });
  it("the thread viewer refuses private messages to anyone outside the conversation", () => {
    const threadReplies = router.slice(router.indexOf("  getThreadReplies: opsChatProcedure"), router.indexOf("const mapMsg = (m: typeof parent)"));
    expect(threadReplies).toContain("if (parent.dmThread) {");
    expect(threadReplies).toContain("if (!slackChat.isDmParticipant(parent.dmThread, identity)) return { parent: null, replies: [] };");
  });
  it("browsers never receive the private copy of earlier wording", () => {
    expect(router).toContain("metadata: slackChat.publicChatMetadata(m.metadata)");
    expect(component).not.toContain("chatAudit");
  });
});

describe("private messages: reactions, replies, day dividers, New line and status (2026-12-25)", () => {
  const now = new Date(2026, 4, 15, 15, 0).getTime(); // Friday, May 15 2026, 3 PM
  const at = (daysAgo: number, h: number, m: number) => new Date(2026, 4, 15 - daysAgo, h, m).getTime();
  const msg = (id: number, ts: number, from: string, mine: boolean, extra: Record<string, unknown> = {}) =>
    ({ id, ts, from, body: `message ${id}`, mediaUrl: null, metadata: null, mine, replyTo: null, reactions: [], ...extra });
  it("status reads like Slack: active, on a call, away, or when they were last seen", () => {
    expect(slack.presenceLabel("online", null, now)).toBe("Active now");
    expect(slack.presenceLabel("on-call", null, now)).toBe("On a call");
    expect(slack.presenceLabel("away", null, now)).toBe("Away");
    expect(slack.presenceLabel("offline", now - 5 * 60_000, now)).toBe("Last seen 5m ago");
    expect(slack.presenceLabel("offline", now - 3 * 3_600_000, now)).toBe("Last seen 3h ago");
    expect(slack.presenceLabel("offline", new Date(2026, 4, 3, 9).getTime(), now)).toBe("Last seen May 3");
    expect(slack.presenceLabel("offline", null, now)).toBe("Offline");
  });
  it("day dividers say Today, Yesterday, then the weekday and date (with the year when it isn't this year)", () => {
    expect(slack.dmDayLabel(at(0, 9, 0), now)).toBe("Today");
    expect(slack.dmDayLabel(at(1, 23, 59), now)).toBe("Yesterday");
    expect(slack.dmDayLabel(at(1, 0, 0), now)).toBe("Yesterday");
    expect(slack.dmDayLabel(at(2, 12, 0), now)).toBe("Wednesday, May 13");
    expect(slack.dmDayLabel(new Date(2025, 11, 31, 12).getTime(), now)).toBe("Wednesday, December 31, 2025");
  });
  it("groups back-to-back messages from the same person, but never across a day, the New line, a reply or a 5-minute gap", () => {
    const rows = slack.directMessageLayout([
      msg(1, at(1, 9, 0), "Bob Sample", false),
      msg(2, at(1, 9, 2), "Bob Sample", false),
      msg(3, at(1, 9, 10), "Bob Sample", false),
      msg(4, at(1, 9, 11), "Ann Example", true),
      msg(5, at(0, 9, 12), "Ann Example", true),
      msg(6, at(0, 9, 13), "Ann Example", true, { replyTo: { id: 1, from: "Bob Sample", body: "message 1" } }),
      msg(7, at(0, 9, 14), "Bob Sample", false),
      msg(8, at(0, 9, 15), "Bob Sample", false),
    ], 8, now);
    expect(rows.map((row) => [row.message.id, row.day, row.unreadBefore, row.grouped])).toEqual([
      [1, "Yesterday", false, false], [2, null, false, true], [3, null, false, false], [4, null, false, false],
      [5, "Today", false, false], [6, null, false, false], [7, null, false, false], [8, null, true, false],
    ]);
  });
  it("a reaction tap updates at once: adds you, removes you, and drops a pill nobody is left on", () => {
    const start = [{ emoji: "👍", count: 1, names: ["Bob Sample"], mine: false }];
    const added = slack.toggleReactionLocally(start, "👍", "Ann Example");
    expect(added).toEqual([{ emoji: "👍", count: 2, names: ["Bob Sample", "Ann Example"], mine: true }]);
    expect(slack.toggleReactionLocally(added, "👍", "Ann Example")).toEqual(start);
    expect(slack.toggleReactionLocally([], "✅", "Ann Example")).toEqual([{ emoji: "✅", count: 1, names: ["Ann Example"], mine: true }]);
    expect(slack.toggleReactionLocally([{ emoji: "✅", count: 1, names: ["Ann Example"], mine: true }], "✅", "Ann Example")).toEqual([]);
  });
  it("the conversation shows avatars, day dividers, the New line, quoted replies, reactions and the reply and react buttons", () => {
    const today = Date.now();
    (globalThis as any).__dmConversation = {
      with: { agentId: 1, name: "Bob Sample", key: "bob@invented.test", photoUrl: null, active: true },
      myLastReadId: 2,
      messages: [
        msg(1, today - 60 * 60_000, "Ann Example", true),
        msg(2, today - 59 * 60_000, "Ann Example", true),
        msg(3, today - 10 * 60_000, "Bob Sample", false, { body: "On my way", replyTo: { id: 2, from: "Ann Example", body: "Where are you?" }, reactions: [{ emoji: "👍", count: 1, names: ["Ann Example"], mine: true }] }),
      ],
    };
    try {
      const html = withIdentity(ann, React.createElement(slack.DirectMessagePanel, {
        withKey: "bob@invented.test", person: null, presence: "offline", lastSeenAt: today - 5 * 60_000, focusMessageId: null, mediaDisplayUrl: (url: string) => url, onClose: vi.fn(), onOpenPhoto: vi.fn(), onNotice: vi.fn(),
      }));
      expect(html).toContain("Private · only the two of you can see this");
      expect(html).toContain('class="dmx-status is-offline"');
      expect(html).toContain("Last seen 5m ago");
      expect(html).toContain("This is the start of your private conversation with Bob.");
      expect(html).toContain('<div class="dmx-day" role="separator"');
      expect(html).toContain(">Today<");
      expect(html).toContain('id="ccc-dm-message-3"');
      expect(html).toContain("is-grouped"); // message 2 follows message 1 from you within 5 minutes
      expect(html).toContain('class="dmx-quote"');
      expect(html).toContain("Where are you?");
      expect(html).toContain('class="dmx-reaction is-mine"');
      expect(html).toContain('aria-pressed="true"');
      expect(html).toContain('aria-label="Reply"');
      expect(html).toContain('aria-label="React with 👍"');
      expect(html).toContain('aria-label="Send private message"');
      expect(html).toContain('placeholder="Message Bob…"');
      expect(html).not.toContain("ccc-live-dm-entry"); // the old look's rules never reach the new messages
    } finally {
      delete (globalThis as any).__dmConversation;
    }
  });
  it("the new look stays inside the private panel and the server checks every reaction and reply", () => {
    const css = readFileSync(path.join(root, "client/src/components/dm-panel.css"), "utf8");
    const selectors = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@media[^{]*\{/g, "").split("}").map((rule) => rule.split("{")[0].trim()).filter(Boolean);
    expect(selectors.length).toBeGreaterThan(50);
    for (const group of selectors) for (const one of group.split(",")) expect(one).toMatch(/\.dmx-panel|\.ccc-live-dm-panel/);
    expect(component).toContain('import "./dm-panel.css";');
    const toggle = router.slice(router.indexOf("  toggleDirectMessageReaction: opsChatProcedure"), router.indexOf("  markDirectMessagesRead: opsChatProcedure"));
    expect(toggle).toContain("slackChat.toggleDirectMessageReaction(");
    expect(toggle).toContain('broadcastOpsUpdate("new_message", { channel: "dm" });');
    expect(router).toContain("replyToId: z.number().int().positive().optional()");
  });
});

describe("the page keeps everything it had", () => {
  it("adds the Direct tab, header search and alert buttons, and the private panel beside the thread panel", () => {
    expect(page).toContain('aria-label="Search team chat" aria-expanded={teamSearchOpen}');
    expect(page).toContain('aria-label={desktopAlerts.enabled ? "Turn desktop alerts off" : "Turn desktop alerts on"}');
    expect(page).toContain('onClick={() => setLeftRailTab("direct")}>Direct');
    // The private/thread panel is built once (sidePanel) and shown beside the feed (shared with the Baseboard board).
    expect(page).toContain("const sidePanel = dmOpenKey ? <DirectMessagePanel withKey={dmOpenKey}");
    expect(page).toContain("{sidePanel ?? <>");
    expect(page).toContain(': threadId !== null ? <ThreadPanel thread={threadDetail}');
    expect(page).toContain("<CommandChatSlackProvider identity={chatIdentity} onNotice={showNotice}>");
    expect(page).toContain('{!editing && <ChatMessageChangeTools message={message} scope="channel" onEdit={() => setEditing(true)} />}');
    expect(page).toContain("if (chatMessageFlags(message.metadata).deleted) return <DeletedLiveMessage");
  });
  it("styles every new piece", () => {
    for (const selector of [".ccc-header-tool-button", ".ccc-live-team-search", ".ccc-live-search-hit", ".ccc-live-flash", ".ccc-live-edited", ".ccc-live-deleted-body", ".ccc-live-message-editor", ".ccc-live-delete-confirm", ".ccc-live-tab-badge", ".ccc-live-dm-presence", ".ccc-live-dm-unread", ".ccc-live-dm-composer"]) {
      expect(styles).toContain(selector);
    }
  });
});
