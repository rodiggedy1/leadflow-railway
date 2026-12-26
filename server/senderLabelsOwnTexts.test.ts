/**
 * Sender labels (owner, 2026-12-26: "i did not send any of these messages" ... "everything else should be an agent (human
 * or ai) or 'instinct'"). LeadFlow sends every text through Quo on the owner's Quo account, so Quo reports each one as sent by
 * the owner. Texts this server sent itself are labelled Instinct; an agent's own save (Maya, staff) puts its name back when
 * Quo's report got saved first. Invented phones and names only; no network, no database.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isOwnText, noteOwnText, noteOwnTextId, OWN_TEXT_SENDER, isQuoStaffText, simulateServerStartForTests, OWN_TEXT_MEMORY_MS } from "./instinct/quoStaffTexts";
import { appendCsOutboundMessage } from "./sms/appendCsOutboundMessage";

const PHONE = "+12025550177";
let network: ReturnType<typeof vi.spyOn>;
beforeEach(() => { network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("OFFLINE_ONLY")); simulateServerStartForTests(0); });
afterEach(() => { expect(network).not.toHaveBeenCalled(); vi.restoreAllMocks(); });

describe("which texts LeadFlow sent itself", () => {
  it("knows its own text by Quo's message ID, or by recipient + wording (spacing ignored)", () => {
    const now = 10 * 60 * 60_000;
    noteOwnTextId("OM_OWN", now);
    expect(isOwnText(PHONE, { id: "OM_OWN", text: "anything" }, now)).toBe(true);
    noteOwnText("(202) 555-0177", "Hi Team, your customer is asking for your ETA.", now);
    expect(isOwnText(PHONE, { id: "OM_OTHER", text: "Hi Team,  your customer is asking\nfor your ETA." }, now + 1000)).toBe(true);
  });
  it("a text typed in the Quo app (or by a person in LeadFlow) is not LeadFlow's own", () => {
    const now = 10 * 60 * 60_000;
    noteOwnText(PHONE, "Automatic text", now);
    expect(isOwnText(PHONE, { id: "OM_TYPED", text: "Hello team, typed by a person" }, now)).toBe(false);
    expect(isOwnText("+12025550100", { text: "Automatic text" }, now)).toBe(false); // same words, someone else
  });
  it("forgets after 2 hours, and never throws on odd input", () => {
    const now = 10 * 60 * 60_000;
    noteOwnTextId("OM_OLD", now);
    expect(isOwnText(PHONE, { id: "OM_OLD" }, now + OWN_TEXT_MEMORY_MS + 1)).toBe(false);
    expect(isOwnText("", {} as never, now)).toBe(false);
    expect(isOwnText(PHONE, null as never, now)).toBe(false);
  });
  it("the Instinct pause rule is unchanged: own texts never pause, typed ones still do", () => {
    const start = 0, at = 60 * 60_000;
    simulateServerStartForTests(start);
    noteOwnText(PHONE, "Automatic text", at);
    const iso = new Date(at).toISOString();
    expect(isQuoStaffText(PHONE, { direction: "outgoing", text: "Automatic text", createdAt: iso }, at + 1000)).toBe(false);
    expect(isQuoStaffText(PHONE, { direction: "outgoing", text: "Typed in Quo", createdAt: iso }, at + 1000)).toBe(true);
    expect(OWN_TEXT_SENDER).toBe("Instinct");
  });
});

describe("Quo's reports of LeadFlow's own texts are labelled Instinct, not the owner", () => {
  const src = readFileSync("server/webhooks.ts", "utf8");
  it("live outgoing notice: own text → Instinct, otherwise the Quo user's name as before", () => {
    expect(src).toContain('import { isOwnText, OWN_TEXT_SENDER } from "./instinct/quoStaffTexts";');
    expect(src).toMatch(/if \(isOwnText\(leadPhone, msg\)\) outboundSenderName = OWN_TEXT_SENDER;\n  history\.push\(\{ role: "assistant", content: outboundText, ts: now, senderName: outboundSenderName, opMsgId: messageId \}\);/);
  });
  it("history sync: own text → Instinct, otherwise the Quo user's name as before", () => {
    expect(src).toContain('const senderName = isInbound ? undefined : isOwnText(leadPhone, m) ? OWN_TEXT_SENDER : ((m.userId && opUserMap[m.userId]) ? opUserMap[m.userId] : "OpenPhone");');
  });
});

describe("an agent's own save puts its name on a text Quo reported first", () => {
  function fakeDb(history: unknown[]) {
    const updates: Array<Record<string, unknown>> = [];
    const chain = { from: () => chain, where: () => chain, orderBy: () => chain, limit: async () => [{ id: 7, messageHistory: JSON.stringify(history) }] };
    const db = {
      select: () => chain,
      insert: vi.fn(),
      update: () => ({ set: (values: Record<string, unknown>) => ({ where: async () => { updates.push(values); } }) }),
    };
    return { db, updates };
  }
  const reported = { role: "assistant", content: "Hi team, the customer is running late.", ts: 5, senderName: "Owner Name", opMsgId: "OM_1" };

  it("relabels the same text (by Quo's message ID) without adding a second copy", async () => {
    const { db, updates } = fakeDb([{ role: "user", content: "hi", ts: 1 }, reported]);
    await appendCsOutboundMessage({ db: db as never, recipientPhone: PHONE, message: reported.content, senderName: "Maya", openPhoneMessageId: "OM_1" });
    expect(updates).toHaveLength(1);
    expect(Object.keys(updates[0]!)).toEqual(["messageHistory"]);
    const saved = JSON.parse(String(updates[0]!.messageHistory));
    expect(saved).toEqual([{ role: "user", content: "hi", ts: 1 }, { ...reported, senderName: "Maya" }]);
    expect(db.insert).not.toHaveBeenCalled();
  });
  it("leaves it alone when the name is already right, or the ID matches a customer's text", async () => {
    const same = fakeDb([{ ...reported, senderName: "Maya" }]);
    await appendCsOutboundMessage({ db: same.db as never, recipientPhone: PHONE, message: reported.content, senderName: "Maya", openPhoneMessageId: "OM_1" });
    expect(same.updates).toHaveLength(0);
    const inbound = fakeDb([{ role: "user", content: "x", ts: 1, opMsgId: "OM_1" }]);
    await appendCsOutboundMessage({ db: inbound.db as never, recipientPhone: PHONE, message: "x", senderName: "Maya", openPhoneMessageId: "OM_1" });
    expect(inbound.updates).toHaveLength(0);
  });
});
