// After the card (owner-approved 2026-12-22): the rules, offline. The full flow on a real local database is in
// agentFollowThrough.localdb.test.ts. Invented names only.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  CARD_NOT_ALLOWED, CARD_RULES, CARD_RULES_POINTER, cardDetails, cardToolDefinitions, FINISH_CARD_TOOL, FOLLOW_THROUGH_AGENTS, FOLLOW_THROUGH_BATCH, FOLLOW_THROUGH_LEAVE_FOR_PERSON, FOLLOW_THROUGH_PLAYBOOK, followKey,
  followThroughNote, followThroughTeammate, needsFollowThrough, readFollowKey,
} from "./maya/followThrough";
import { emailThreadOf, portalJobOf } from "./maya/followThroughTools";
import { portalWords } from "./customerPortalCard";
import { followThroughByCard, followThroughText } from "../client/src/baseboard/followThroughLine";
import { boardChatTeammates } from "./maya/chat";

const card = (quickAction: string, metadata: Record<string, unknown> | null = {}, extra: Record<string, unknown> = {}) =>
  ({ quickAction, metadata: metadata ? JSON.stringify(metadata) : null, dmThread: null, threadParentId: null, cardStatus: "active", ...extra });

describe("which teammate picks up which card (the approved list)", () => {
  it("each kind goes to the named teammate, who is on that board", () => {
    for (const [kind, who] of Object.entries(FOLLOW_THROUGH_AGENTS)) {
      const mate = followThroughTeammate(kind);
      expect(mate?.name, kind).toBe(who.name);
      if (who.board !== "command") expect(boardChatTeammates(who.board).map((m) => m.name), kind).toContain(who.name);
    }
    expect(followThroughTeammate("possible_noshow")).toMatchObject({ name: "Felix", channel: "same-day-operations" });
    expect(followThroughTeammate("customer_portal_reschedule_request")).toMatchObject({ name: "Grant", channel: "schedule" });
    expect(followThroughTeammate("low_rating")).toMatchObject({ name: "Marcus", channel: "renewals" });
    expect(followThroughTeammate("claude_customer_task")).toMatchObject({ name: "Maya", channel: "command" });
    expect(followThroughTeammate("madison_sms_draft")).toBeNull();
    expect(followThroughTeammate(null)).toBeNull();
  });
});

describe("which cards are picked up", () => {
  it("a new card of a known kind, nobody on it", () => {
    expect(needsFollowThrough(card("possible_noshow"))).toBe(true);
    expect(needsFollowThrough(card("claude_customer_task", { status: "unclaimed" }))).toBe(true);
  });
  it("not: unknown kinds, private messages, dismissed, claimed or done by a person, claimed or done tasks", () => {
    expect(needsFollowThrough(card("madison_sms_draft"))).toBe(false);
    expect(needsFollowThrough(card("possible_noshow", {}, { dmThread: "a:b" }))).toBe(false);
    expect(needsFollowThrough(card("possible_noshow", {}, { cardStatus: "dismissed" }))).toBe(false);
    expect(needsFollowThrough(card("possible_noshow", { boardCard: { claimedBy: "Jo Park", claimedAt: 1, v: 1 } }))).toBe(false);
    expect(needsFollowThrough(card("possible_noshow", { boardCard: { doneBy: "Jo Park", doneAt: 1, v: 1 } }))).toBe(false);
    expect(needsFollowThrough(card("claude_customer_task", { status: "claimed" }))).toBe(false);
    expect(needsFollowThrough(card("claude_customer_task", { status: "done" }))).toBe(false);
    // Owner-approved 2026-12-28: a new lead no longer wakes Bloom (the salesperson AI texts the lead; nothing for him to do).
    expect(needsFollowThrough(card("new_lead"))).toBe(false);
    expect(followThroughTeammate("new_lead")).toBeNull();
    expect(Object.keys(FOLLOW_THROUGH_AGENTS)).not.toContain("new_lead");
    // Every other kind still wakes its teammate, as before.
    expect(needsFollowThrough(card("new_application"))).toBe(true);
    expect(needsFollowThrough(card("low_rating"))).toBe(true);
  });
  it("Payment declined cards wake Elena again (owner, 2026-12-29: restore her check)", () => {
    expect(needsFollowThrough(card("payment_recovery", { target: { kind: "visit", bookingId: 3, jobId: 4 }, newCard: null }))).toBe(true);
    expect(needsFollowThrough(card("payment_recovery", { target: { kind: "payments_page", customerPhone: "+15550100" } }))).toBe(true);
    expect(followThroughTeammate("payment_recovery")).toMatchObject({ name: "Elena", channel: "payments" });
    expect(boardChatTeammates("payments").map((m) => m.name)).toContain("Elena");
  });
  it("task cards in their real format ({ taskId, task }): only unclaimed ones Instinct hasn't already handled", () => {
    const task = (status: string, items: unknown[]) => ({ taskId: 5, task: { id: 5, status, items } });
    const open = { id: "item-1", completedBy: null, completedAt: null };
    const byAi = { id: "item-1", completedBy: { id: "leadflow-ai", name: "LeadFlow AI" }, completedAt: 1 };
    const byPerson = { id: "item-2", completedBy: { id: "staff-7", name: "Jo Park" }, completedAt: 1 };
    expect(needsFollowThrough(card("claude_customer_task", task("unclaimed", [open])))).toBe(true);
    expect(needsFollowThrough(card("claude_customer_task", task("unclaimed", [byAi, open])))).toBe(true);
    expect(needsFollowThrough(card("claude_customer_task", task("unclaimed", [byAi])))).toBe(false);
    expect(needsFollowThrough(card("claude_customer_task", task("unclaimed", [byAi, byPerson])))).toBe(true);
    expect(needsFollowThrough(card("claude_customer_task", task("claimed", [open])))).toBe(false);
    expect(needsFollowThrough(card("claude_customer_task", task("done", [byPerson])))).toBe(false);
  });
  it("the task copy of a Launch27 change or payment-declined card is left to that card's agent (owner, 2026-12-22)", () => {
    const open = { id: "item-1", completedBy: null, completedAt: null };
    const withSource = (sourceMessageId: string) => ({ taskId: 7, task: { id: 7, status: "unclaimed", items: [open], sourceMessageId } });
    expect(needsFollowThrough(card("claude_customer_task", withSource("launch27-change:812")))).toBe(false);
    expect(needsFollowThrough(card("claude_customer_task", withSource("payment-recovery:44")))).toBe(false);
    expect(needsFollowThrough(card("claude_customer_task", withSource("MSG-from-quo-123")))).toBe(true);
    // The cards themselves are still picked up by Grant and Elena.
    expect(needsFollowThrough(card("launch27_change"))).toBe(true);
    expect(needsFollowThrough(card("payment_recovery"))).toBe(true);
  });
  it("one card at a time per server", () => {
    expect(FOLLOW_THROUGH_BATCH).toBe(1);
  });
  it("thread messages: only a later portal message under the booking's card", () => {
    expect(needsFollowThrough(card("customer_portal_message", { leadflowJobId: 4 }, { threadParentId: 9 }))).toBe(true);
    expect(needsFollowThrough(card("possible_noshow", {}, { threadParentId: 9 }))).toBe(false);
  });
});

describe("the claim key", () => {
  it("follow:<card id>, the same before and after (so never taken twice)", () => {
    expect(followKey(12)).toBe("follow:12");
    expect(readFollowKey("follow:12")).toBe(12);
    expect(readFollowKey("follow:12:handled")).toBeNull();
    expect(readFollowKey("sms:+1302:active")).toBeNull();
    expect(readFollowKey(null)).toBeNull();
  });
});

describe("what the teammate is told", () => {
  const note = followThroughNote({ id: 77, quickAction: "customer_portal_message", authorName: "Customer Portal", body: "Customer portal message\nDana Reyes\nMessage: the key is under the mat",
    metadata: JSON.stringify({ leadflowJobId: 5, boardCard: { claimedBy: null } }), createdAt: new Date("2026-12-22T15:00:00Z") }, [{ authorName: "Jo Park", body: "on my list" }], followThroughTeammate("customer_portal_message")!);
  it("the card, its details, the thread, and that the card is the request", () => {
    expect(note).toContain("card id 77");
    expect(note).toContain("the key is under the mat");
    expect(note).toContain("\"leadflowJobId\":5");
    expect(note).not.toContain("boardCard");
    expect(note).toContain("Jo Park: on my list");
    expect(note).toContain("PERMISSION FOR THIS CARD");
    expect(note).toContain("LOOK FIRST");
    expect(note).toContain("finish_card");
  });
  it("a reschedule or arrival-time change is made for the customer, never asked of the team first (owner, 2026-12-30)", () => {
    expect(FOLLOW_THROUGH_PLAYBOOK).toMatch(/16\. Reschedule request \(portal, text, email or call\): move the cleaning \(change_booking, reschedule\)[^\n]*Never ask or text the team first, and never wait for them to say yes\./);
    expect(FOLLOW_THROUGH_PLAYBOOK).toMatch(/21\. Arrival time change \(also for tomorrow\): do it right away \(change_booking\)[^\n]*Never ask or text the team first, and never wait for them to say yes: LeadFlow tells the team\./);
    // Only a refusal from change_booking leaves it for a person.
    expect(FOLLOW_THROUGH_PLAYBOOK).toMatch(/21\. [^\n]*Only if change_booking says it can't be done, leave it for a person/);
  });
  it("all 39 items of the owner's list, and what stays with a person", () => {
    for (let item = 1; item <= 39; item++) expect(FOLLOW_THROUGH_PLAYBOOK, `item ${item}`).toMatch(new RegExp(`(^|\\n)${item}\\. `));
    expect(FOLLOW_THROUGH_PLAYBOOK).toMatch(/key under the mat[^\n]*If the cleaning is today, text the team/);
    for (const kept of ["refunds", "credits", "discounts", "charging a card", "free touch-up", "stopping a customer's service for good", "complaints about a specific cleaner", "damage claims", "switching which team"])
      expect(FOLLOW_THROUGH_LEAVE_FOR_PERSON).toContain(kept);
    // In the card's saved instructions (AI cost Phase 1, 2026-12-31): the same words, and the card's message points to them.
    expect(CARD_RULES).toContain(FOLLOW_THROUGH_PLAYBOOK);
    expect(CARD_RULES).toContain(FOLLOW_THROUGH_LEAVE_FOR_PERSON);
    expect(note).toContain(CARD_RULES_POINTER);
  });
  it("card details leave out the big and private parts", () => {
    expect(cardDetails(JSON.stringify({ a: 1, transcript: "long", bodyHtml: "<p>" }))).toBe("{\"a\":1}");
    expect(cardDetails("not json")).toBe("{}");
  });
});

describe("the tools on a card", () => {
  const definitions = [
    { name: "text_customer", description: "Text a customer. Only when the person in the chat asked.", input_schema: { type: "object" as const, properties: { text: { type: "string", description: "x" } } } },
    { name: "change_booking", description: "Change a booking.", input_schema: { type: "object" as const, properties: { textCustomer: { type: "boolean", description: "only when asked" } } } },
    { name: "read_customer", description: "Read.", input_schema: { type: "object" as const, properties: {} } },
  ];
  it("the card counts as the request on the ones that act; texting the customer waits for an OK (owner 2026-12-27); the originals untouched", () => {
    const changed = cardToolDefinitions(definitions);
    expect(changed.map((tool) => tool.name)).toEqual(["text_customer", "change_booking", "read_customer"]);
    // It waits on the card for a person's click (owner, 2026-12-30).
    expect(changed[0]!.description).toContain("SENDS NOTHING BY ITSELF");
    expect(changed[1]!.description).toContain("the card is the request");
    expect((changed[1]!.input_schema as any).properties.textCustomer).toBeUndefined();
    expect(changed[2]).toBe(definitions[2]);
    expect(definitions[0]!.description).not.toContain("card");
    expect((definitions[1]!.input_schema as any).properties.textCustomer).toBeDefined();
    expect(FINISH_CARD_TOOL.name).toBe("finish_card");
  });
  it("no prices from a card (owner 2026-12-24): get_price is taken off, and the list never tells an agent to text a price", () => {
    const withPrice = [...definitions, { name: "get_price", description: "Price.", input_schema: { type: "object" as const, properties: {} } }];
    const names = cardToolDefinitions(withPrice).map((tool) => tool.name);
    expect(names).not.toContain("get_price");
    expect(names).toEqual(["text_customer", "change_booking", "read_customer"]);
    expect(CARD_NOT_ALLOWED.has("get_price")).toBe(true);
    expect(FOLLOW_THROUGH_PLAYBOOK).not.toContain("get_price");
    expect(FOLLOW_THROUGH_PLAYBOOK).not.toMatch(/answer with a price|with the price/);
    expect(FOLLOW_THROUGH_PLAYBOOK).toMatch(/36\. [^\n]*salesperson AI handles it\. Don't text them a price/);
    expect(FOLLOW_THROUGH_PLAYBOOK).toMatch(/37\. [^\n]*Don't give a price yourself/);
  });
  it("portal reply only for a card with a booking; email reply only for an email task card", () => {
    expect(portalJobOf({ metadata: JSON.stringify({ leadflowJobId: 7 }) })).toBe(7);
    expect(portalJobOf({ metadata: "{}" })).toBeNull();
    expect(emailThreadOf({ metadata: JSON.stringify({ email: { threadId: "T1", recipientEmail: "dana@example.invalid", subject: "Receipt", rfcMessageId: "<m@x>" } }) }))
      .toEqual({ threadId: "T1", to: "dana@example.invalid", subject: "Receipt", rfcMessageId: "<m@x>" });
    expect(emailThreadOf({ metadata: JSON.stringify({ customerPhone: "+1302" }) })).toBeNull();
    // A real email task card keeps the email on its task.
    expect(emailThreadOf({ metadata: JSON.stringify({ taskId: 3, task: { email: { threadId: "T2", recipientEmail: "lee@example.invalid", subject: "Invoice", rfcMessageId: "<n@x>" } } }) }))
      .toEqual({ threadId: "T2", to: "lee@example.invalid", subject: "Invoice", rfcMessageId: "<n@x>" });
  });
});

describe("one portal card per booking: the customer's words", () => {
  it("from the card's Message line or a reply under it", () => {
    expect(portalWords("Customer portal message\nDana\nMessage: key under\nthe mat")).toBe("key under\nthe mat");
    expect(portalWords("Dana wrote again: thanks!")).toBe("thanks!");
  });
});

describe("the line on the card (board)", () => {
  const reply = (cardId: number, state: string, at: number, from = "Felix", summary: string | null = null) =>
    ({ threadParentId: cardId, role: "agent", from, ts: at, metadata: JSON.stringify({ agentFollowThrough: { cardId, state, summary, at } }) });
  it("the latest follow-through on each card; other messages ignored", () => {
    const map = followThroughByCard([
      reply(5, "handled", 100, "Felix", "Texted Krystle"),
      reply(5, "working", 50),
      reply(6, "needs_you", 10, "Grant", "No free team Friday"),
      { threadParentId: 5, role: "office", from: "Jo", ts: 200, metadata: JSON.stringify({ agentFollowThrough: { cardId: 5, state: "failed", at: 200 } }) },
      { threadParentId: null, role: "agent", from: "Maya", ts: 1, metadata: null },
      { threadParentId: 7, role: "agent", from: "Maya", ts: 1, metadata: "not json agentFollowThrough" },
    ]);
    expect(map.get(5)).toEqual({ name: "Felix", state: "handled", summary: "Texted Krystle", at: 100, startedAt: 100, actions: [], team: ["Felix"] });
    expect(map.get(6)?.state).toBe("needs_you");
    expect(map.has(7)).toBe(false);
  });
  it("what it says", () => {
    expect(followThroughText({ name: "Felix", state: "handled", summary: null, at: 1 })).toEqual({ label: "Handled by Felix", tone: "ok" });
    expect(followThroughText({ name: "Grant", state: "needs_you", summary: null, at: 1 })).toEqual({ label: "Grant: needs you", tone: "warn" });
    expect(followThroughText({ name: "Maya", state: "working", summary: null, at: 1 }).tone).toBe("busy");
    expect(followThroughText({ name: "Maya", state: "failed", summary: null, at: 1 }).label).toContain("couldn't finish");
  });
});

describe("wiring (pinned)", () => {
  it("the every-minute AI teammate job also starts the card pickup; the portal uses one card per booking", () => {
    const cron = readFileSync(new URL("./internalCron.ts", import.meta.url), "utf8");
    const job = cron.slice(cron.indexOf("AI teammate timers: every minute"), cron.indexOf("Ops Reminder fire: every minute"));
    expect(job).toContain("fireDueAgentTimersLive");
    expect(job).toContain("followThroughLive");
    const portal = readFileSync(new URL("./customerPortalRouter.ts", import.meta.url), "utf8");
    expect(portal).toContain("postPortalMessageCard(db,");
    // The office text and the cleaner's text are unchanged.
    expect(portal).toContain("await sendSms({ to: CS_OFFICE_SMS_NUMBER, content: officeMessage })");
    expect(portal).toContain("sent you a response: ${input.body}");
  });
});
