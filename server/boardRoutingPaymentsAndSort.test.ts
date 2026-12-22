// Board routing fixes (owner-approved 2026-12-20). Offline, invented 555 numbers only.
// 1. "we just had a payments declined showing on the old commandchat but nothing ... in new chat": the Payment declined
//    card (and its task) followed the customer's conversation to Same day operations only. It now always shows on Payments
//    too.
// 2. "a heart reaction on today's schedule caused maya to surface an issue from yesterday": the board sorter saw the last
//    8 messages with no dates and no sign a manager had already handled them. It now sees when each message was sent,
//    which ones are new since it last sorted, and when a manager last resolved the conversation.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  PAYMENTS_BOARD, SORT_INSTRUCTIONS, conversationText, isPaymentCard, paymentRoute, sortContext, sortLine, sortTime, type BoardRow, type RouteEntry,
} from "./boardRouting";
import { boardShowsMessage, routeControl, type FeedRoutes } from "../client/src/baseboard/boardFeed";
import { keepOnlyBoards } from "../client/src/baseboard/boardRouteMemory";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");

const YESTERDAY_9PM = Date.parse("2026-12-20T02:00:00Z"); // Sat Dec 19, 9:00 PM Eastern
const TODAY_444 = Date.parse("2026-12-20T09:44:00Z"); // Sun Dec 20, 4:44 AM Eastern
const RESOLVED = Date.parse("2026-12-20T03:30:00Z"); // Sat Dec 19, 10:30 PM Eastern

const entry = (board: string, escalated = false): RouteEntry => ({
  board: board as RouteEntry["board"], key: "phone:+13025550101",
  escalation: escalated ? { by: "AI", reason: "x", atMs: 1 } : null, unsorted: false,
});
const row = (over: Partial<BoardRow>): BoardRow => ({
  conversationKey: "phone:+13025550101", board: "schedule", decidedBy: "ai", reason: null, lastItemAtMs: 0,
  escalatedAtMs: null, escalatedBy: null, escalationReason: null, resolvedAtMs: null, resolvedBy: null, ...over,
});

describe("declined payments also show on Payments", () => {
  it("knows the Payment declined card and its task, and nothing else", () => {
    expect(isPaymentCard({ quickAction: "payment_recovery", metadata: null })).toBe(true);
    const task = (sourceMessageId: string) => JSON.stringify({ taskId: 9, task: { sourceMessageId, customerPhone: "+13025550101" } });
    expect(isPaymentCard({ quickAction: "claude_customer_task", metadata: task("payment-recovery:41") })).toBe(true);
    expect(isPaymentCard({ quickAction: "claude_customer_task", metadata: task("sms-123") })).toBe(false);
    expect(isPaymentCard({ quickAction: "claude_customer_task", metadata: "not json" })).toBe(false);
    expect(isPaymentCard({ quickAction: "launch27_change", metadata: null })).toBe(false);
    expect(isPaymentCard({ quickAction: null, metadata: null })).toBe(false);
  });

  it("goes to Payments; with a cleaning today or raised to Command Chat it stays there and also shows on Payments", () => {
    expect(paymentRoute(entry("schedule"))).toMatchObject({ board: PAYMENTS_BOARD });
    expect(paymentRoute(entry("schedule")).alsoOn).toBeUndefined();
    expect(paymentRoute(entry("renewals"))).toMatchObject({ board: PAYMENTS_BOARD });
    expect(paymentRoute(entry("same-day-operations"))).toMatchObject({ board: "same-day-operations", alsoOn: [PAYMENTS_BOARD] });
    expect(paymentRoute(entry("command", true))).toMatchObject({ board: "command", alsoOn: [PAYMENTS_BOARD], escalation: { by: "AI" } });
  });

  it("the declined card with Retry also always shows on Command Chat (owner, 2026-12-20); its task does not", () => {
    expect(paymentRoute(entry("schedule"), true)).toMatchObject({ board: PAYMENTS_BOARD, alsoOn: ["command"] });
    expect(paymentRoute(entry("same-day-operations"), true)).toMatchObject({ board: "same-day-operations", alsoOn: [PAYMENTS_BOARD, "command"] });
    expect(paymentRoute(entry("command", true), true)).toMatchObject({ board: "command", alsoOn: [PAYMENTS_BOARD] });
    expect(paymentRoute(entry("schedule"), false).alsoOn).toBeUndefined();
    const routes: FeedRoutes = { "m:8": paymentRoute(entry("schedule"), true) };
    const show = (board: string) => boardShowsMessage(board, { id: 8, quickAction: "payment_recovery" }, routes, new Set(), false);
    expect([show("payments"), show("command"), show("schedule")]).toEqual([true, true, false]);
    // Not raised: Command Chat shows the card with no Resolve or Sort button under it.
    expect(routeControl("command", routes["m:8"])).toBeNull();
  });

  it("the boards show a card on every board it is on, and remember that", () => {
    const routes: FeedRoutes = { "m:7": { board: "same-day-operations", key: "phone:+13025550101", escalation: null, unsorted: false, alsoOn: ["payments"] } };
    const show = (board: string) => boardShowsMessage(board, { id: 7, quickAction: "payment_recovery" }, routes, new Set(), false);
    expect(show("same-day-operations")).toBe(true);
    expect(show("payments")).toBe(true);
    expect(show("schedule")).toBe(false);
    expect(show("command")).toBe(false);
    // Payments can still send it to Command Chat (same control as any board).
    expect(routeControl("payments", routes["m:7"])).toEqual({ kind: "escalate", key: "phone:+13025550101" });
    // Remembered for the next load (board names only, no phone numbers).
    const kept = keepOnlyBoards(routes);
    expect(kept["m:7"]).toEqual({ board: "same-day-operations", unsorted: false, alsoOn: ["payments"] });
    expect(JSON.stringify(kept)).not.toContain("555");
    // Older remembered entries without alsoOn read the same as before.
    expect(keepOnlyBoards({ "m:8": { board: "sales", key: null, escalation: null, unsorted: false } })["m:8"]).toEqual({ board: "sales", unsorted: false });
  });

  it("the sidebar numbers count a card on each board it shows on", () => {
    const source = read("server/boardRooms.ts");
    expect(source).toContain("for (const board of [route?.board ?? COMMAND_CHANNEL, ...(route?.alsoOn ?? [])])");
  });
});

describe("the board sorter sees dates, what is new, and what a manager already handled", () => {
  it("tells it which messages arrived since it last sorted, and when a manager resolved it", () => {
    expect(sortContext(row({ decidedBy: "rules", lastItemAtMs: 500 }))).toEqual({ newSinceMs: 0, resolved: null }); // only a first guess: all new
    expect(sortContext(row({ decidedBy: "ai", lastItemAtMs: YESTERDAY_9PM, escalatedAtMs: YESTERDAY_9PM, escalatedBy: "AI",
      escalationReason: "Cleaner reports a client had a gun", resolvedAtMs: RESOLVED, resolvedBy: "Rohan" })))
      .toEqual({ newSinceMs: YESTERDAY_9PM, resolved: { atMs: RESOLVED, by: "Rohan", reason: "Cleaner reports a client had a gun" } });
  });

  it("writes each line with its Eastern time and NEW only for what is new", () => {
    expect(sortTime(TODAY_444)).toBe("Sun, Dec 20, 4:44 AM");
    expect(sortLine(TODAY_444, YESTERDAY_9PM, "Them: ❤️")).toBe("[Sun, Dec 20, 4:44 AM] NEW Them: ❤️");
    expect(sortLine(YESTERDAY_9PM, YESTERDAY_9PM, "Them: help")).toBe("[Sat, Dec 19, 9:00 PM] Them: help");
    expect(sortLine(0, 0, "Them: no time")).toBe("Them: no time");
  });

  it("the heart-reaction case: yesterday's emergency is background, today's heart is NEW, the resolve is shown", async () => {
    const history = [
      { role: "user", content: "A client had a gun, we are scared", ts: YESTERDAY_9PM - 60_000 },
      { role: "assistant", content: "I'm getting a manager now.", ts: YESTERDAY_9PM },
      { role: "user", content: "❤️", ts: TODAY_444 },
      { role: "assistant", content: "Thanks, Team! Got your heart reaction.", ts: Math.floor((TODAY_444 + 30_000) / 1000) }, // seconds
    ];
    const db = { execute: async () => [[{ messageHistory: JSON.stringify(history) }]] };
    const text = await conversationText(db, {
      key: "phone:+13025550101", itemAtMs: TODAY_444, isCleaner: true,
      cardBodies: [{ atMs: YESTERDAY_9PM, text: "Cleaner safety alert" }],
      ...sortContext(row({ lastItemAtMs: YESTERDAY_9PM, escalationReason: "Cleaner reports a client had a gun", resolvedAtMs: RESOLVED, resolvedBy: "Rohan" })),
    });
    expect(text.split("\n")).toEqual([
      "[Sat, Dec 19, 8:59 PM] Them: A client had a gun, we are scared",
      "[Sat, Dec 19, 9:00 PM] Us: I'm getting a manager now.",
      "[Sun, Dec 20, 4:44 AM] NEW Them: ❤️",
      "[Sun, Dec 20, 4:44 AM] NEW Us: Thanks, Team! Got your heart reaction.",
      "",
      "Latest staff cards about this conversation:",
      "- [Sat, Dec 19, 9:00 PM] Cleaner safety alert",
      "",
      "Already handled: a manager (Rohan) resolved this conversation on Sat, Dec 19, 10:30 PM. It had been raised for: Cleaner reports a client had a gun",
    ]);
  });

  it("the instructions explain the dates, NEW and Already handled, and keep the earlier rules", () => {
    expect(SORT_INSTRUCTIONS).toContain("Messages marked NEW arrived since this conversation was last sorted; the others were already seen. Decide needsManagement from the NEW messages and use the earlier ones as background.");
    expect(SORT_INSTRUCTIONS).toContain("If a manager already resolved an earlier problem in this conversation (shown under \"Already handled\"), it needs management again only when the NEW messages show it is still going on or has come back.");
    expect(SORT_INSTRUCTIONS).toContain("Set needsManagement to true only for: an emergency (injury, property damage, theft, police, a safety risk)");
    expect(read("server/boardRouting.ts")).toContain("const facts = [`Now: ${sortTime(Date.now())} (Eastern time)`");
  });
});
