// New-text alerts in Command Chat and the 15-minute pause wording (owner-approved 2026-12-24). Offline, invented data.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadSmsSeenStore, markSmsSeen, newIncomingTexts, unreadSmsIds } from "../client/src/lib/smsTextAlerts";
import { pauseLengthLabel } from "../client/src/components/InstinctPauseBar";
import { INSTINCT_PAUSE_MS } from "./instinct/conversationPause";

const text = (id: number, ts: number, from: "user" | "assistant" = "user") => ({ id, lastSenderRole: from, lastMsgTs: ts });

describe("new-text alerts", () => {
  it("opening the page is silent; each new customer text alerts once; staff or AI replies never alert", () => {
    const first = newIncomingTexts(null, [text(1, 100), text(2, 90)]);
    expect(first.arrived).toEqual([]);
    const second = newIncomingTexts(first.next, [text(1, 100), text(2, 120), text(3, 130)]);
    expect(second.arrived.map(c => c.id)).toEqual([2, 3]);
    const third = newIncomingTexts(second.next, [text(1, 100), text(2, 120), text(3, 130)]);
    expect(third.arrived).toEqual([]); // same texts on the next refresh: no second alert
    const reply = newIncomingTexts(third.next, [text(1, 140, "assistant"), text(2, 120), text(3, 130)]);
    expect(reply.arrived).toEqual([]);
    const again = newIncomingTexts(reply.next, [text(1, 150), text(2, 120), text(3, 130)]);
    expect(again.arrived.map(c => c.id)).toEqual([1]);
  });

  it("a customer text the AI answered before the page checked still alerts once and counts as new (owner, 2026-12-25)", () => {
    // Customer texted at 150, the AI answered at 155; the page's next look only sees the AI's reply as the newest message.
    const answered = (id: number, customerTs: number, replyTs: number) => ({ id, lastSenderRole: "assistant", lastMsgTs: replyTs, lastCustomerMessageTs: customerTs });
    const first = newIncomingTexts(null, [answered(1, 100, 105)]);
    expect(first.arrived).toEqual([]); // opening the page stays silent
    const second = newIncomingTexts(first.next, [answered(1, 150, 155)]);
    expect(second.arrived.map(c => c.id)).toEqual([1]);
    expect(newIncomingTexts(second.next, [answered(1, 150, 160)]).arrived).toEqual([]); // another AI reply: no second alert
    let store = loadSmsSeenStore(null, 120);
    expect(unreadSmsIds(store, [answered(1, 150, 155), answered(2, 110, 130)])).toEqual([1]); // 2's text is older than this computer
    store = markSmsSeen(store, answered(1, 150, 155));
    expect(unreadSmsIds(store, [answered(1, 150, 155)])).toEqual([]);
    expect(unreadSmsIds(store, [answered(1, 170, 175)])).toEqual([1]); // a newer customer text counts again
  });

  it("without the customer-text time, the newest message counts only when it is the customer's (as before)", () => {
    const first = newIncomingTexts(null, [{ id: 1, lastSenderRole: "user", lastMsgTs: 100, lastCustomerMessageTs: null }]);
    expect(newIncomingTexts(first.next, [{ id: 1, lastSenderRole: "user", lastMsgTs: 130, lastCustomerMessageTs: null }]).arrived.map(c => c.id)).toEqual([1]);
    expect(newIncomingTexts(first.next, [{ id: 1, lastSenderRole: "assistant", lastMsgTs: 130, lastCustomerMessageTs: null }]).arrived).toEqual([]);
  });

  it("an old conversation showing up in the list later doesn't alert unless its text is new", () => {
    const first = newIncomingTexts(null, [text(1, 100)]);
    expect(newIncomingTexts(first.next, [text(1, 100), text(9, 50)]).arrived).toEqual([]);
  });

  it("the SMS count covers texts not yet opened on this computer, and opening a conversation clears it", () => {
    let store = loadSmsSeenStore(null, 100); // first time on this computer: older texts don't count
    const list = [text(1, 90), text(2, 110), text(3, 120, "assistant"), text(4, 130)];
    expect(unreadSmsIds(store, list)).toEqual([2, 4]);
    store = markSmsSeen(store, list[1]);
    expect(unreadSmsIds(store, list)).toEqual([4]);
    expect(markSmsSeen(store, list[1])).toBe(store); // nothing new: unchanged
    expect(unreadSmsIds(store, [text(2, 140), text(4, 130)])).toEqual([2, 4]); // a newer text in an opened conversation counts again
  });

  it("the count survives a reload (stored in this browser) and a damaged store starts fresh", () => {
    const store = markSmsSeen(loadSmsSeenStore(null, 100), text(2, 110));
    expect(loadSmsSeenStore(JSON.stringify(store), 999)).toEqual(store);
    expect(loadSmsSeenStore("{not json", 500)).toEqual({ since: 500, seen: {} });
  });
});

describe("Command Chat wiring", () => {
  const page = readFileSync(new URL("../client/src/pages/CommandChatExactLive.tsx", import.meta.url), "utf8");
  it("uses the existing sound (one tab, mute respected), the existing desktop pop-ups, the SMS tab badge and the tab title", () => {
    expect(page).toContain("if (isNotifLeader && !notifMuted && arrived.some(");
    expect(page).toContain("if (!desktopAlertsOn) return;");
    expect(page).toContain("title: `Text from ${smsConversationName(conversation)}`");
    expect(page).toContain("useUnreadTabTitle(directUnreadTotal + unreadMentionIds.length + unreadThreadCount + smsUnreadCount);");
    expect(page).toMatch(/SMS\{smsUnreadCount > 0 && <span className="ccc-live-tab-badge">/);
  });
  it("the conversation already open in front of you still makes no sound and doesn't pop the list (owner kept this, 2026-12-25)", () => {
    expect(page).toContain("arrived.some((conversation) => !(watching && conversation.id === openSmsId))) playSound();");
    expect(page).toContain("arrived.some((conversation) => !(watching && conversation.id === openSmsId))) setSmsArrivals(");
  });
  it("the texts list sends the time of the customer's last text", () => {
    const router = readFileSync(new URL("./commandCenterRouter.ts", import.meta.url), "utf8");
    const list = router.slice(router.indexOf("listCommandChatInbox:"), router.indexOf(".from(conversationSessions)", router.indexOf("listCommandChatInbox:")));
    expect(list).toContain("lastCustomerMessageTs: conversationSessions.lastCustomerMessageTs,");
  });
});

describe("the AI pause is 15 minutes (owner, 2026-12-24)", () => {
  it("lasts 15 minutes and the pause bar says so", () => {
    expect(INSTINCT_PAUSE_MS).toBe(15 * 60_000);
    expect(pauseLengthLabel(INSTINCT_PAUSE_MS / 3_600_000)).toBe("15 minutes");
    expect(pauseLengthLabel(3)).toBe("3 hours");
    expect(pauseLengthLabel(1)).toBe("1 hour");
  });
});
