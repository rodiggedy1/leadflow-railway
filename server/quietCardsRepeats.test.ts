/**
 * Quiet cards, part B (owner-approved 2027-01-01): the same message is never put on a card twice (waiting or already sent),
 * a draft a person texted by hand is recorded as sent without waking the AI, and a staff text that says something new still
 * wakes it. Invented data only; the database reads are stand-ins.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ sends: [] as any[], texts: [] as any[], metadata: new Map<number, Record<string, any>>(), recorded: [] as any[], recordOk: true }));

vi.mock("./maya/cardSends", async (original) => ({ ...(await original<typeof import("./maya/cardSends")>()), sendsOnCard: async () => state.sends }));
vi.mock("./maya/cardFollowUp", async (original) => {
  const real = await original<typeof import("./maya/cardFollowUp")>();
  return { ...real, textsWith: async (_db: unknown, phone: string) => (String(phone).replace(/\D/g, "").endsWith("3025550101") ? state.texts : []) };
});
// The conversation read inside cardFollowUp itself: the stand-in texts.
vi.mock("./leads/conversationThread", async (original) => ({ ...(await original<typeof import("./leads/conversationThread")>()), threadMessages: () => state.texts }));
vi.mock("./maya/timers", async (original) => ({
  ...(await original<typeof import("./maya/timers")>()),
  changeMetadata: async (_db: unknown, id: number, change: (metadata: Record<string, any>) => Record<string, any> | null) => {
    const now = state.metadata.get(id);
    const next = now ? change(structuredClone(now)) : null;
    if (!next) return false;
    state.metadata.set(id, next);
    return true;
  },
}));
vi.mock("./maya/followThrough", async (original) => ({
  ...(await original<typeof import("./maya/followThrough")>()),
  recordSentByHand: async (_db: unknown, cardId: number, match: unknown, by: string) => { state.recorded.push({ cardId, match, by }); return state.recordOk; },
}));

import { repeatOf } from "./maya/cardRepeats";
import { markSentByHand } from "./maya/cardSends";
import { staffTextNews } from "./maya/cardFollowUp";

const PHONE = "+13025550101", OPENED = Date.parse("2027-01-01T14:00:00Z");
const item = (text: string, extra: Record<string, unknown> = {}) => ({ tool: "send_sms", input: { phone: PHONE }, to: "Casey Lark", contact: PHONE, text, ...extra }) as any;
const card = { id: 7, openedAt: OPENED };
const db = { execute: async () => [[{ messageHistory: "[]" }]] };

beforeEach(() => {
  state.sends = []; state.texts = []; state.metadata.clear(); state.recorded = []; state.recordOk = true;
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});

describe("the same message is not put on the card twice", () => {
  it("still waiting for a click: refused, and the waiting one stays", async () => {
    state.sends = [{ id: 20, authorName: "Maya", send: { state: "waiting", items: [item("Hi Casey, where can the team park on Saturday?")] } }];
    const found = await repeatOf({}, card, item("hi casey — where can the team park on saturday"));
    expect(found).toMatchObject({ waiting: true });
    expect(found!.why).toContain("already waiting");
  });
  it("already sent from the card: refused", async () => {
    state.sends = [{ id: 21, authorName: "Maya", send: { state: "sent", items: [item("Hi Casey, where can the team park on Saturday?", { sentAt: OPENED + 1 })] } }];
    expect(await repeatOf({}, card, item("Hi Casey, where can the team park on Saturday?"))).toMatchObject({ waiting: false });
  });
  it("already texted since the card opened (by a person or an AI): refused; before it opened: allowed", async () => {
    state.texts = [{ from: "us", text: "Hi Casey, where can the team park on Saturday?", atMs: OPENED + 60_000 }];
    expect(await repeatOf({}, card, item("Hi Casey, where can the team park on Saturday?"))).toMatchObject({ waiting: false });
    state.texts = [{ from: "us", text: "Hi Casey, where can the team park on Saturday?", atMs: OPENED - 60_000 }, { from: "customer", text: "Hi Casey, where can the team park on Saturday?", atMs: OPENED + 1 }];
    expect(await repeatOf({}, card, item("Hi Casey, where can the team park on Saturday?"))).toBeNull();
  });
  it("a real follow-up or reminder says something new: allowed; another person, calls and emails to others: allowed", async () => {
    state.sends = [{ id: 21, authorName: "Maya", send: { state: "sent", items: [item("Hi Casey, where can the team park on Saturday?", { sentAt: OPENED + 1 })] } }];
    state.texts = [{ from: "us", text: "Hi Casey, where can the team park on Saturday?", atMs: OPENED + 1 }];
    expect(await repeatOf({}, card, item("Hi Casey, just checking: is street parking OK for tomorrow's cleaning, or is there a garage code?"))).toBeNull();
    expect(await repeatOf({}, card, item("Hi Casey, where can the team park on Saturday?", { contact: "+13025550199", to: "Rita" }))).toBeNull();
    expect(await repeatOf({}, card, { tool: "call_person", input: {}, to: "Casey Lark", contact: PHONE, text: "Hi Casey, where can the team park on Saturday?" } as any)).toBeNull();
  });
});

describe("a draft texted by hand is recorded as sent, in code", () => {
  it("one item: the send becomes sent, by that person; twice: nothing more", async () => {
    state.metadata.set(30, { cardSend: { id: "s1", cardId: 7, state: "waiting", at: OPENED, by: null, items: [item("Is street parking OK?")] } });
    const send = await markSentByHand({}, 30, 0, "Jo Park");
    expect(send).toMatchObject({ state: "sent", by: "Jo Park" });
    expect(state.metadata.get(30)!.cardSend.items[0].sentAt).toEqual(expect.any(Number));
    expect(await markSentByHand({}, 30, 0, "Jo Park")).toBeNull();
  });
  it("two items, one texted by hand: that one is marked, the send still waits for the other", async () => {
    state.metadata.set(31, { cardSend: { id: "s2", cardId: 7, state: "waiting", at: OPENED, items: [item("Is street parking OK?"), item("Thanks!", { contact: "+13025550199", to: "Rita" })] } });
    const send = await markSentByHand({}, 31, 0, "Jo Park");
    expect(send!.state).toBe("waiting");
    expect(send!.items[0]!.sentAt).toEqual(expect.any(Number));
    expect(send!.items[1]!.sentAt).toBeUndefined();
    expect(await markSentByHand({}, 31, 5, "Jo Park")).toBeNull();
  });
});

describe("a text from the office: quiet when it is the card's own message, a wake-up when it says something new", () => {
  const at = OPENED + 3_600_000;
  const staff = { at, text: "Jo Park texted the customer", by: "Jo Park" };
  it("the exact draft waiting on the card: recorded as sent, and minor (no AI)", async () => {
    state.sends = [{ id: 40, authorName: "Maya", send: { state: "waiting", items: [item("Is street parking OK for Saturday?")] } }];
    state.texts = [{ from: "us", text: "Is street parking OK for Saturday?", atMs: at + 20_000 }];
    const event = await staffTextNews(db, 101, PHONE, staff, OPENED);
    expect(event.minor).toBe(true);
    expect(state.recorded).toEqual([{ cardId: 101, match: { messageId: 40, index: 0, authorName: "Maya", waiting: true }, by: "Jo Park" }]);
  });
  it("a message already sent from the card: minor", async () => {
    state.sends = [{ id: 41, authorName: "Maya", send: { state: "sent", items: [item("Is street parking OK for Saturday?", { sentAt: OPENED })] } }];
    state.texts = [{ from: "us", text: "Is street parking OK for Saturday?", atMs: at }];
    expect((await staffTextNews(db, 102, PHONE, staff, OPENED)).minor).toBe(true);
    expect(state.recorded).toEqual([]);
  });
  it("something new: a wake-up, with the words, so Maya can reassess", async () => {
    state.sends = [{ id: 42, authorName: "Maya", send: { state: "waiting", items: [item("Is street parking OK for Saturday?")] } }];
    state.texts = [{ from: "us", text: "We moved your cleaning to Sunday at 10.", atMs: at }];
    const event = await staffTextNews(db, 103, PHONE, staff, OPENED);
    expect(event.minor).toBeFalsy();
    expect(event.text).toContain('Jo Park texted the customer: "We moved your cleaning to Sunday at 10."');
  });
  it("can't tell (no words found, or the record failed): as before, a wake-up", async () => {
    state.texts = [];
    expect(await staffTextNews(db, 104, PHONE, staff, OPENED)).toEqual({ at, text: staff.text });
    state.sends = [{ id: 43, authorName: "Maya", send: { state: "waiting", items: [item("Is street parking OK for Saturday?")] } }];
    state.texts = [{ from: "us", text: "Is street parking OK for Saturday?", atMs: at }];
    state.recordOk = false;
    expect((await staffTextNews(db, 105, PHONE, staff, OPENED)).minor).toBeFalsy();
  });
});
