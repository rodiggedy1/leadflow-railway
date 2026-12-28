// Mention cards (owner-approved 2026-12-26): "i need mentions to have an in app popup ... folks miss their mentions now".
// Invented names only.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  MENTION_CARD_MAX_AGE_MS, OPEN_MENTION_EVENT, awayGroup, claimSound, findMentionAlerts, mentionTabTitle, mentionWhen, nextSeenId,
  readHandled, writeHandled, type FeedMessage,
} from "../client/src/lib/mentionAlertsModel";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const NOW = Date.parse("2026-12-26T15:00:00Z");
const msg = (id: number, from: string, body: string, extra: Partial<FeedMessage> = {}): FeedMessage =>
  ({ id, ts: NOW - 60_000, from, body, threadParentId: null, metadata: null, ...extra });
const ME = ["Jordan Reyes", "Jordan"];
const find = (messages: FeedMessage[], seenId = 0, handled = new Set<number>()) =>
  findMentionAlerts({ messages, myNames: ME, seenId, handled, now: NOW });

function memoryStorage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) };
}

describe("which messages get a mention card", () => {
  const feed = [
    msg(10, "Casey Lin", "@Jordan can you call the Parker lead back?"),
    msg(11, "Jordan Reyes", "@Jordan note to self"),
    msg(12, "Maya", "Morning summary for everyone"),
    msg(13, "Casey Lin", "@Jordan *deleted*", { metadata: JSON.stringify({ chatDeleted: true }) }),
    msg(20, "Sam Ortiz", "Parker kitchen lead"),
    msg(21, "Sam Ortiz", "@jordan the key is under the mat", { threadParentId: 20 }),
    msg(5, "Casey Lin", "@Jordan old one", { ts: NOW - MENTION_CARD_MAX_AGE_MS - 1 }),
  ];

  it("mentions of me from others, newest first, with where they were written", () => {
    const alerts = find(feed);
    expect(alerts.map((alert) => alert.id)).toEqual([21, 10]);
    expect(alerts[0]).toMatchObject({ from: "Sam Ortiz", parentId: 20, where: "Thread · Parker kitchen lead", text: "@jordan the key is under the mat" });
    expect(alerts[1]).toMatchObject({ where: "Command Chat", parentId: null });
  });

  it("never my own messages, deleted ones, ones without my name, or ones older than a day", () => {
    const ids = find(feed).map((alert) => alert.id);
    for (const id of [11, 12, 13, 5]) expect(ids).not.toContain(id);
  });

  it("nothing already seen in Command Chat or handled on a card", () => {
    expect(find(feed, 10).map((alert) => alert.id)).toEqual([21]);
    expect(find(feed, 0, new Set([21])).map((alert) => alert.id)).toEqual([10]);
  });

  it("formatting marks are removed from the card text", () => {
    expect(find([msg(30, "Casey Lin", "**@Jordan**  please   _check_ this")])[0]?.text).toBe("@Jordan please check this");
  });
});

describe("seen and handled", () => {
  it("the shared seen mark only moves past a mention once every earlier one is handled", () => {
    const alerts = [{ id: 30 }, { id: 20 }, { id: 10 }];
    expect(nextSeenId(alerts, new Set([30]), 5)).toBe(5); // dismissing the newest leaves the older two unread in Command Chat
    expect(nextSeenId(alerts, new Set([10, 30]), 5)).toBe(10);
    expect(nextSeenId(alerts, new Set([10, 20, 30]), 5)).toBe(30);
    expect(nextSeenId([], new Set(), 7)).toBe(7);
  });

  it("handled ids survive a reload and ignore junk", () => {
    const storage = memoryStorage();
    writeHandled(storage, "k", new Set([3, 1, 2]));
    expect(Array.from(readHandled(storage, "k")).sort()).toEqual([1, 2, 3]);
    storage.setItem("bad", "{not json");
    expect(readHandled(storage, "bad").size).toBe(0);
    storage.setItem("mixed", JSON.stringify([4, "x", -1, 2.5]));
    expect(Array.from(readHandled(storage, "mixed"))).toEqual([4]);
  });
});

describe("while you were away", () => {
  const alerts = find([msg(10, "Casey Lin", "@Jordan one"), msg(11, "Sam Ortiz", "@Jordan two"), msg(12, "Casey Lin", "@Jordan three")]);
  it("two or more that came in while away make one card", () => {
    expect(awayGroup(alerts, new Set([10, 11])).map((alert) => alert.id)).toEqual([11, 10]);
  });
  it("a single one shows as a normal card", () => {
    expect(awayGroup(alerts, new Set([12]))).toEqual([]);
  });
});

describe("sound once per new mention, across tabs", () => {
  it("only the first tab to see an id plays it", () => {
    const storage = memoryStorage();
    expect(claimSound(storage, "s", 10)).toBe(true);
    expect(claimSound(storage, "s", 10)).toBe(false);
    expect(claimSound(storage, "s", 9)).toBe(false);
    expect(claimSound(storage, "s", 11)).toBe(true);
  });
});

describe("words on the card and tab", () => {
  it("time and tab title", () => {
    expect(mentionWhen(NOW - 20_000, NOW)).toBe("now");
    expect(mentionWhen(NOW - 4 * 60_000, NOW)).toBe("4 min ago");
    expect(mentionWhen(Date.parse("2026-12-26T14:05:00Z") - 60 * 60_000, NOW)).toBe("8:05 AM");
    expect(mentionTabTitle(2)).toBe("(2) @ Mentioned you");
    expect(mentionTabTitle(150)).toBe("(99+) @ Mentioned you");
  });
});

describe("where the cards show and what they open", () => {
  it("on every Baseboard page, and on the classic Command Chat page (not twice on the board)", () => {
    const shell = read("client/src/baseboard/BbShell.tsx");
    expect(shell).toContain("{signedIn && queryClient ? <MentionAlertLayer /> : null}");
    expect(shell).toContain('if (channel === "command") liveRefresh.request("feed:command", () => utils.opsChat.listChannelMessages.invalidate({ channel: "command" }));');
    const chat = read("client/src/pages/CommandChatExactLive.tsx");
    expect(chat).toContain("<StaffCallLayer />\n      {/* Mention cards");
    expect(chat.match(/<MentionAlertLayer \/>/g)).toHaveLength(1);
  });

  it("Open shows the message or its thread in Command Chat, or goes to the Command Chat board", () => {
    const chat = read("client/src/pages/CommandChatExactLive.tsx");
    expect(chat).toContain("window.addEventListener(OPEN_MENTION_EVENT, onOpen);");
    expect(chat).toContain("if (detail.parentId) openThreadAt(detail.parentId, detail.messageId);\n      else focusCommandMessage(detail.messageId);");
    const layer = read("client/src/components/MentionAlerts.tsx");
    expect(OPEN_MENTION_EVENT).toBe("leadflow:open-mention");
    expect(layer).toContain("if (!handledHere) showBoard(`${BOARD_HREF}?thread=${alert.parentId ?? alert.id}`, navigate);");
  });

  it("reads only: no sends, saves or other server changes", () => {
    const layer = read("client/src/components/MentionAlerts.tsx");
    expect(layer).not.toMatch(/useMutation|\.mutate\(/);
  });

  it("looks like the approved demo: LeadFlow font, green Open button, soft square photos", () => {
    const css = read("client/src/components/mention-alerts.css");
    expect(css).toContain('font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif');
    expect(css).toContain(".ma-stack .ma-open{flex:1;height:36px;border:1px solid #315a49;border-radius:8px;background:#315a49;color:#fff;font-weight:500;display:inline-flex;align-items:center;justify-content:center;text-align:center;padding:0 14px}"); // "Open" centred (owner, 2026-12-26)
    expect(css).toContain("border-radius:10px;object-fit:cover;display:grid;place-items:center;background:#e9efe9;color:#315a49");
    expect(css).toContain("box-shadow:0 12px 45px rgba(0,0,0,.13)");
  });
});
