// The board agents' customer picture (owner-approved 2026-12-18): the clock, the customer's cleanings with live status,
// Instinct's customer card and the conversation around a card. Offline: pretend readers, a pretend database and a pretend
// AI. Invented data only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const create = vi.fn();
vi.mock("@anthropic-ai/sdk", () => ({ default: class { messages = { create }; } }));

import {
  customerPicture, easternWhen, historyMessages, messageLine, messagesAround, phoneInDetails, pictureFacts, type PictureReaders, type PictureVisit,
} from "./boardCustomerPicture";
import { boardNoteLine, resetBoardAgentLinesForTests, settleBoardAgentLinesForTests } from "./boardAgentLines";
import { visitSlotLabel } from "../client/src/baseboard/cardContext";

const read = (path: string) => readFileSync(resolve(__dirname, "..", path), "utf8");
/** Fri Dec 18 2026, 1:15 PM in New York. */
const NOW = Date.UTC(2026, 11, 18, 18, 15);
const MIN = 60_000;
const visit = (over: Partial<PictureVisit>): PictureVisit => ({ date: "2026-12-18", serviceDateTime: "2026-12-18T14:00:00.000Z", serviceName: "Standard Cleaning",
  teamName: "Team Example", bookingStatus: "confirmed", portalStatus: null, ...over });

describe("what the agent is told", () => {
  it("Jen's case: a complaint at 1:15 PM after this morning's cleaning finished is about today's cleaning", () => {
    const facts = pictureFacts({ nowMs: NOW, postedAt: NOW - 5 * MIN, arrival: null, card: null, visits: [
      visit({ portalStatus: "completed" }),
      visit({ date: "2026-12-04", serviceDateTime: "2026-12-04T14:00:00.000Z", portalStatus: "completed" }),
      visit({ date: "2027-01-01", serviceDateTime: "2027-01-01T14:00:00.000Z" }),
    ] }).join("\n");
    expect(facts).toContain("Right now: Fri, Dec 18, 1:15 PM (New York time).");
    expect(facts).toContain("This card was posted: Fri, Dec 18, 1:10 PM.");
    expect(facts).toContain("- Today: Fri, Dec 18 · 9:00 AM · Standard Cleaning · Team Example · booking: confirmed · cleaner app: finished");
    expect(facts).toContain("- Earlier (most recent first): Fri, Dec 4 · 9:00 AM");
    expect(facts).toContain("- Coming up: Fri, Jan 1 · 9:00 AM");
    expect(facts).not.toMatch(/Coming up: Fri, Dec 18/);
  });

  it("a complaint before today's visit: the clock shows the visit is still ahead and the cleaner app has nothing yet", () => {
    const morning = Date.UTC(2026, 11, 18, 15, 0); // 10 AM
    const facts = pictureFacts({ nowMs: morning, postedAt: morning, arrival: null, card: null,
      visits: [visit({ serviceDateTime: "2026-12-18T19:30:00.000Z" })] }).join("\n");
    expect(facts).toContain("Right now: Fri, Dec 18, 10:00 AM (New York time).");
    expect(facts).toContain("- Today: Fri, Dec 18 · 2:30 PM · Standard Cleaning · Team Example · booking: confirmed");
    expect(facts).not.toContain("cleaner app:");
  });

  it("a complaint about last week's cleaning: no cleaning today, last week's is the most recent", () => {
    const facts = pictureFacts({ nowMs: NOW, postedAt: NOW, arrival: null, card: null, visits: [
      visit({ date: "2026-12-11", serviceDateTime: "2026-12-11T14:00:00.000Z", portalStatus: "completed" }),
      visit({ date: "2026-12-25", serviceDateTime: "2026-12-25T14:00:00.000Z" }),
      visit({ date: "2026-12-22", bookingStatus: "cancelled" }),
    ] }).join("\n");
    expect(facts).toContain("- Today: no cleaning today");
    expect(facts).toContain("- Earlier (most recent first): Fri, Dec 11 · 9:00 AM · Standard Cleaning · Team Example · booking: confirmed · cleaner app: finished");
    expect(facts).toContain("- Coming up: Fri, Dec 25");
    expect(facts).not.toContain("Tue, Dec 22");
  });

  it("today's live status and Instinct's customer card are passed on as they are", () => {
    const facts = pictureFacts({ nowMs: NOW, postedAt: null, visits: [],
      arrival: { currentTime: "1:15 PM", cleanings: [{ scheduledTime: "9:00 AM", status: "finished" }], askTeam: "not_needed" },
      card: { name: "Jen Example", lastCleaning: { date: "2026-12-18", team: "Team Example" } } }).join("\n");
    expect(facts).toContain("Their cleanings: none on file for this phone number.");
    expect(facts).toContain('Today\'s cleaning, live (cleaner app, ETA calls and cleaner texts): {"currentTime":"1:15 PM","cleanings":[{"scheduledTime":"9:00 AM","status":"finished"}]');
    expect(facts).toContain('Their bookings (the customer card Instinct uses): {"name":"Jen Example"');
    expect(facts).not.toContain("This card was posted");
  });

  it("every read is independent: a failed one is left out; no phone or database means just the clock", async () => {
    const readers: PictureReaders = {
      visits: async () => [visit({ portalStatus: "in_progress" })],
      arrival: async () => { throw new Error("down"); },
      card: async () => ({ name: "Jen Example" }),
    };
    const facts = (await customerPicture({}, "+12025550199", { postedAt: NOW, nowMs: NOW, readers })).join("\n");
    expect(facts).toContain("cleaner app: cleaning in progress");
    expect(facts).toContain("Their bookings");
    expect(facts).not.toContain("live (cleaner app");
    expect(await customerPicture(null, "+12025550199", { postedAt: null, nowMs: NOW })).toEqual(["Right now: Fri, Dec 18, 1:15 PM (New York time)."]);
    expect(await customerPicture({}, null, { postedAt: null, nowMs: NOW })).toEqual(["Right now: Fri, Dec 18, 1:15 PM (New York time)."]);
  });
});

describe("the conversation around a card", () => {
  const history = [
    { role: "user", content: "Old question from last month", ts: NOW - 30 * 24 * 60 * MIN },
    { role: "assistant", content: "Your cleaning is confirmed for Friday at 9.", ts: NOW - 2 * 24 * 60 * MIN },
    { role: "user", content: "They rushed out and didn't check the tub", ts: NOW - 40 * MIN },
    { role: "user", content: "The water is still sitting there", ts: NOW - 39 * MIN },
    { role: "assistant", content: "I'm really sorry about that, Jen!", ts: NOW + 10 * MIN },
    { role: "user", content: "My place was already pretty clean", ts: NOW + 43 * MIN },
  ];

  it("the customer's messages that led to the card (with our text just before), then everything after; nothing older", () => {
    const lines = messagesAround(historyMessages(history), NOW - 5 * MIN).map(messageLine);
    expect(lines).toEqual([
      `Us (${easternWhen(NOW - 2 * 24 * 60 * MIN)}): Your cleaning is confirmed for Friday at 9.`,
      `Them (${easternWhen(NOW - 40 * MIN)}): They rushed out and didn't check the tub`,
      `Them (${easternWhen(NOW - 39 * MIN)}): The water is still sitting there`,
      `Us (${easternWhen(NOW + 10 * MIN)}): I'm really sorry about that, Jen!`,
      `Them (${easternWhen(NOW + 43 * MIN)}): My place was already pretty clean`,
    ]);
    expect(lines.join("\n")).not.toContain("Old question");
  });

  it("no message before the card: only what came after it", () => {
    expect(messagesAround(historyMessages(history), NOW - 60 * 24 * 60 * MIN).length).toBe(6);
    expect(messagesAround(historyMessages(history.slice(4)), NOW).map((m) => m.text)).toEqual(["I'm really sorry about that, Jen!", "My place was already pretty clean"]);
  });

  it("finds the customer's phone in a card's details, never a cleaner's", () => {
    expect(phoneInDetails({ cleanerPhone: "+12025550100", customer: { customerPhone: "+12025550161" } })).toBe("+12025550161");
    expect(phoneInDetails({ cleanerPhone: "+12025550100" })).toBeNull();
    expect(phoneInDetails({ phone: "202-555-0161" })).toBe("202-555-0161");
  });
});

describe("Needs a manager card end to end (pretend database and AI)", () => {
  const answer = (line: string) => ({ id: "msg_invented", model: "claude-sonnet-5-5", stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 },
    content: [{ type: "text", text: JSON.stringify({ line }) }] });
  beforeEach(async () => { await settleBoardAgentLinesForTests(); resetBoardAgentLinesForTests(); create.mockReset(); vi.stubEnv("ANTHROPIC_API_KEY", "test-key-invented"); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it("Maya gets Jen's own words, the clock and her saved name through Instinct's context (owner, 2026-12-19)", async () => {
    create.mockResolvedValue(answer("Oof, Jen says this morning's team rushed out without checking the tub."));
    const messageHistory = JSON.stringify([
      { role: "user", content: "They rushed out and didn't check the tub", ts: Date.now() - 40 * MIN },
      { role: "assistant", content: "I'm really sorry about that, Jen!", ts: Date.now() - 20 * MIN, senderName: "Instinct" },
    ]);
    const flat = (q: any): string => Array.isArray(q?.queryChunks) ? q.queryChunks.map(flat).join("") : Array.isArray(q?.value) ? q.value.join("") : "?";
    const db = { execute: async (query: any) => {
      const text = flat(query);
      if (text.includes("SELECT id FROM conversation_sessions")) return [[{ id: 9 }]];
      if (text.includes("`leadName` FROM `conversation_sessions`")) return [[{ id: "9", leadPhone: "+12025550199", leadName: "Jen Example" }]];
      if (text.includes("`messageHistory`, `lastInboundPhoneNumberId`")) return [[{ id: "9", leadPhone: "+12025550199", messageHistory, lastInboundPhoneNumberId: "PN1" }]];
      return [[]];
    } };
    const input = { subject: "Needs a manager", agent: "Maya", status: "Today's cleaning: Today · 9 AM · Finished.", phone: "+12025550199", since: Date.now() - 30 * MIN };
    expect(await boardNoteLine(input, db)).toEqual({ line: null, pending: true });
    await settleBoardAgentLinesForTests();
    const facts = create.mock.calls[0][0].messages[0].content as string;
    expect(facts).toContain("They rushed out and didn't check the tub");
    expect(facts).toContain("Right now: ");
    expect(facts).toContain("This card was posted: ");
    expect(facts).toContain("The conversation is with: Jen Example.");
    expect((await boardNoteLine(input, db)).line).toContain("rushed out");
  });
});

describe("the card label and the read-only rules", () => {
  it("today's visit that started or finished reads \"Today's cleaning\", otherwise \"Next cleaning\"", () => {
    const now = Date.now();
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(now));
    expect(visitSlotLabel({ date: today, jobStatus: "completed" }, now)).toEqual({ label: "Today's cleaning", state: "Finished" });
    expect(visitSlotLabel({ date: today, jobStatus: "in_progress" }, now)).toEqual({ label: "Today's cleaning", state: "Cleaning in progress" });
    expect(visitSlotLabel({ date: today, jobStatus: "assigned" }, now)).toEqual({ label: "Next cleaning", state: null });
    expect(visitSlotLabel({ date: today }, now)).toEqual({ label: "Next cleaning", state: null });
    expect(visitSlotLabel({ date: "2099-01-01", jobStatus: "completed" }, now)).toEqual({ label: "Next cleaning", state: null });
  });

  it("the board passes whose conversation and when; the card shows the label", () => {
    const route = read("client/src/baseboard/BoardRouteStrip.tsx");
    // Owner-approved 2026-12-21: the time is where the card sits now, and its line id (escalationTiming) is unchanged until
    // the conversation moves on (boardCardTriggers.test.ts).
    expect(route).toContain("<AgentNoteLine subject={title} agent={who.name} status={status} phone={phone} since={timing.shownAt} cardId={timing.lineId} />");
    expect(route).toContain("label: slot.label");
    expect(read("client/src/pages/CommandChatExactLive.tsx")).toContain("phone={moment.lead.phone || null} since={ts} cardId={`lead:${moment.lead.id}:${moment.reason}:${ts}`} />");
    expect(read("server/opsChatRouter.ts")).toContain("boardNoteLine(input, await getDb())");
  });

  it("read only: no writes, and today's arrival is read without the field-jobs top-up", () => {
    const picture = read("server/boardCustomerPicture.ts");
    expect(picture).not.toMatch(/\.(insert|update|delete)\(|INSERT |UPDATE |DELETE /);
    expect(picture).toContain("readTodayArrivalStatus(db, phone, nowMs, { readOnly: true })");
    expect(read("server/instinct/todayArrivalStatus.ts")).toContain("if (missing.length && !options.readOnly) {");
  });

  it("the agents' instructions are unchanged (only the facts got richer)", () => {
    expect(read("server/boardAgentLines.ts")).toContain('"Only say something was done if the facts mark it done or sent. \\"What LeadFlow shows right now\\" is the current state and always wins.",');
  });
});
