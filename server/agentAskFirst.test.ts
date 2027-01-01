// Ask first (owner, 2026-12-27): "for any messages that require texting a customer agents should ask. let's try that for
// now"; on same-day cards "mention me or other staff that are online and get approval first". Offline, invented names only.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type Anthropic from "@anthropic-ai/sdk";
import {
  askFirstDefinitions, askFirstRefusal, askFirstTools, askWho, CARD_PERMISSION_NOTE, cardPermissionNote, cardToolDefinitions, FOLLOW_THROUGH_AGENTS,
  followThroughNote, SAME_DAY_ASK_FIRST_KINDS,
} from "./maya/followThrough";
import { isOnlineNow, peopleToAsk, staffToAsk } from "./maya/askPeople";
import { cardThreadTeammate, type ChatRow, type Teammate } from "./maya/chat";
import { followThroughCardId } from "./maya/live";
import { sameDayCardFacts } from "../client/src/baseboard/sameDayCardFacts";

const tool = (name: string, props: Record<string, unknown> = {}, required?: string[]): Anthropic.Tool =>
  ({ name, description: `${name}.`, input_schema: { type: "object", properties: props, ...(required ? { required } : {}) } });
const ALL = [
  tool("text_customer"), tool("send_payment_link"), tool("reply_in_portal"), tool("team_emergency"),
  tool("get_eta", { textCustomer: { type: "boolean" }, bookingId: { type: "number" } }, ["bookingId", "textCustomer"]),
  tool("change_booking", { textCustomer: { type: "boolean" } }), tool("book_cleaning", { textCustomer: { type: "boolean" } }),
  tool("text_team"), tool("call_person"), tool("email_customer"), tool("reply_by_email"), tool("read_customer"), tool("group_text"), tool("set_timer"),
];
const names = (defs: Anthropic.Tool[]) => defs.map((d) => d.name);

describe("what a card's tools offer", () => {
  it("any card: nothing that texts a customer; no calls (owner, 2026-12-30); the textCustomer option is taken off; team texts stay", () => {
    const defs = askFirstDefinitions(ALL, "customer_portal_reschedule_request");
    expect(names(defs)).toEqual(["get_eta", "change_booking", "book_cleaning", "text_team", "read_customer", "group_text", "set_timer"]);
    for (const d of defs) expect(Object.keys((d.input_schema as any).properties ?? {})).not.toContain("textCustomer");
    expect((defs[0]!.input_schema as any).required).toEqual(["bookingId"]);
    expect((ALL[4]!.input_schema as any).properties.textCustomer).toBeDefined();
  });
  it("Felix's same-day cards: the same; texting the team stays (owner: felix doesn't need to ask before texting the team)", () => {
    for (const kind of SAME_DAY_ASK_FIRST_KINDS) {
      expect(names(askFirstDefinitions(ALL, kind)), kind).toEqual(["get_eta", "change_booking", "book_cleaning", "text_team", "read_customer", "group_text", "set_timer"]);
    }
    expect([...SAME_DAY_ASK_FIRST_KINDS].sort()).toEqual(["eta_call_result", "lockout_case", "noshow_alert", "possible_noshow", "post_start_overdue", "stale_eta"]);
  });
  it("cardToolDefinitions applies the same rule with the card's kind", () => {
    // What can wait on the card for one click is offered, and says that nothing goes out (owner, 2026-12-30, ./maya/cardSends).
    expect(cardToolDefinitions(ALL, "stale_eta").find((entry) => entry.name === "call_person")!.description).toContain("ON A CARD THIS SENDS NOTHING BY ITSELF");
    expect(names(cardToolDefinitions(ALL, "stale_eta"))).not.toContain("team_emergency");
    expect(names(cardToolDefinitions(ALL, "stale_eta"))).toContain("text_team");
    expect(names(cardToolDefinitions(ALL, null))).toContain("text_team");
    expect(cardToolDefinitions(ALL, null).find((entry) => entry.name === "text_customer")!.description).toContain("ON A CARD THIS SENDS NOTHING BY ITSELF");
    expect(names(askFirstDefinitions(ALL, null))).not.toContain("text_customer");
  });
});

describe("a tool call that needs an OK is refused (even if the AI tries)", () => {
  it("customer texts: always; option tools only with textCustomer true", () => {
    expect(askFirstRefusal("payment_recovery", "text_customer", {})).toMatch(/OK first/);
    expect(askFirstRefusal("payment_recovery", "send_payment_link", {})).toMatch(/needs_you/);
    expect(askFirstRefusal("payment_recovery", "change_booking", { textCustomer: true })).toMatch(/OK first/);
    expect(askFirstRefusal("payment_recovery", "change_booking", { textCustomer: false })).toBeNull();
    expect(askFirstRefusal("payment_recovery", "text_team", {})).toBeNull();
    expect(askFirstRefusal("payment_recovery", "email_customer", {})).toMatch(/OK first/);
    expect(askFirstRefusal("payment_recovery", "reply_by_email", {})).toMatch(/OK first/);
  });
  it("calls: on every card, whoever is called; no kind of card is an exception", () => {
    for (const kind of [...Object.keys(FOLLOW_THROUGH_AGENTS), null]) for (const name of ["call_person", "call_staff"]) {
      expect(askFirstRefusal(kind, name, { who: "cleaner" }), `${kind} ${name}`).toMatch(/OK first/);
    }
  });
  it("same-day cards: calls too; team texts and ETA requests go ahead", () => {
    expect(askFirstRefusal("stale_eta", "text_team", {})).toBeNull();
    expect(askFirstRefusal("noshow_alert", "call_person", {})).toMatch(/same-day card/);
    expect(askFirstRefusal("possible_noshow", "get_eta", { textCustomer: false })).toBeNull();
    expect(askFirstRefusal("possible_noshow", "get_eta", { textCustomer: true })).toMatch(/same-day card/);
    expect(askFirstRefusal("stale_eta", "text_customer", {})).toMatch(/same-day card/);
    expect(askFirstRefusal("lockout_case", "read_customer", {})).toBeNull();
  });
  it("askFirstTools (timers set on a card) wraps run and definitions", async () => {
    const ran: string[] = [];
    const wrapped = askFirstTools({ definitions: ALL, run: async (name) => { ran.push(name); return { output: { ok: true } }; } }, "stale_eta");
    expect(names(wrapped.definitions)).not.toContain("call_person");
    expect(await wrapped.run("call_person", {})).toMatchObject({ output: { error: expect.stringMatching(/OK first/) } });
    expect(await wrapped.run("read_customer", {})).toEqual({ output: { ok: true } });
    expect(ran).toEqual(["read_customer"]);
  });
});

describe("what the teammate is told", () => {
  it("names who to ask with @, or no one when nobody is online", () => {
    expect(askWho(["Pat Lee", "Sam"])).toBe("@Pat Lee @Sam");
    expect(askWho([])).toMatch(/tag no one/);
    expect(cardPermissionNote("stale_eta", ["Pat Lee"])).toMatch(/ASK FIRST ON SAME-DAY CARDS.*@Pat Lee.*needs_you/s);
    expect(cardPermissionNote("stale_eta", [])).toMatch(/never text or email the customer and never call anyone/);
    expect(cardPermissionNote("stale_eta", [])).toContain("text the team or a cleaner (text_team)");
    expect(cardPermissionNote("payment_recovery", ["Sam"])).toMatch(/ASK FIRST BEFORE TEXTING OR EMAILING A CUSTOMER OR CALLING ANYONE.*you never call anyone on your own.*@Sam.*needs_you/s);
    expect(cardPermissionNote("payment_recovery")).not.toMatch(/text the customer \(text_customer\)|call \(call_person\)/);
  });
  it("the default note keeps its heading; emailing a customer waits for an OK (owner 2026-12-27)", () => {
    expect(CARD_PERMISSION_NOTE).toContain("PERMISSION FOR THIS CARD");
    expect(CARD_PERMISSION_NOTE).toContain("never text or email a customer on your own");
    expect(CARD_PERMISSION_NOTE).not.toContain("may email the customer");
  });
  it("the pick-up note carries the card's own rule and the names", () => {
    const card = { id: 5, quickAction: "possible_noshow", authorName: "System", body: "Team Zed may be a no-show", metadata: null, createdAt: new Date(0) };
    const note = followThroughNote(card, [], { name: "Felix", channel: "same-day-operations", place: "x" } as unknown as Teammate, ["Pat Lee"]);
    expect(note).toContain("ASK FIRST ON SAME-DAY CARDS");
    expect(note).toContain("@Pat Lee");
  });
});

describe("who is asked", () => {
  const now = Date.UTC(2026, 11, 27, 15, 0, 0);
  const person = (name: string, minutesAgo: number | null, extra: Partial<{ awayStatus: string; onCallSince: number }> = {}) =>
    ({ name, lastSeenAt: minutesAgo == null ? null : new Date(now - minutesAgo * 60_000), awayStatus: extra.awayStatus ?? null, onCallSince: extra.onCallSince ?? null });
  it("online = seen in the last 2 minutes, not away, not on a call (a call over 2 hours old counts as over)", () => {
    expect(isOnlineNow(person("A", 1), now)).toBe(true);
    expect(isOnlineNow(person("A", 2.5), now)).toBe(true);
    expect(isOnlineNow(person("A", 3), now)).toBe(false);
    expect(isOnlineNow(person("A", null), now)).toBe(false);
    expect(isOnlineNow(person("A", 0, { awayStatus: "lunch" }), now)).toBe(false);
    expect(isOnlineNow(person("A", 0, { onCallSince: now - 60_000 }), now)).toBe(false);
    expect(isOnlineNow(person("A", 0, { onCallSince: now - 3 * 3_600_000 }), now)).toBe(true);
  });
  it("the staff online now (at most 5), else the owner, else nobody", () => {
    expect(peopleToAsk([person("Pat", 1), person("Sam", 10), person("Kim", 0)], "Owner One", now)).toEqual(["Pat", "Kim"]);
    expect(peopleToAsk([person("Sam", 10)], "Owner One", now)).toEqual(["Owner One"]);
    expect(peopleToAsk([], null, now)).toEqual([]);
    expect(peopleToAsk(["a", "b", "c", "d", "e", "f"].map((n) => person(n, 0)), null, now)).toHaveLength(5);
  });
  it("staffToAsk never throws (a broken database means nobody to tag)", async () => {
    const broken = { select: () => { throw new Error("down"); } };
    expect(await staffToAsk(broken, now)).toEqual([]);
  });
});

describe("a person's reply in a card thread reaches the teammate who worked the card", () => {
  const row = (id: number, over: Partial<ChatRow>): ChatRow => ({ id, channel: "command", cleanerJobId: null, dmThread: null, authorName: "Pat",
    authorRole: "user", body: "", quickAction: null, replyToId: null, threadParentId: 1, createdAt: new Date(0), metadata: null, ...over });
  const felix = { name: "Felix" } as Teammate;
  const find = (name: string) => (name === "Felix" ? felix : null);
  const thread = [
    row(1, { threadParentId: null, authorName: "System", authorRole: "system", quickAction: "stale_eta" }),
    row(2, { authorName: "Felix", authorRole: "agent", body: "Want me to text Team Zed? @Pat", metadata: JSON.stringify({ agentFollowThrough: { cardId: 1, state: "needs_you" } }) }),
  ];
  it("a plain yes wakes Felix", () => {
    expect(cardThreadTeammate(row(3, { body: "yes text them" }), thread, find)).toBe(felix);
    expect(cardThreadTeammate(row(3, { body: "@Felix yes" }), thread, find)).toBe(felix);
  });
  it("not: a message that tags only people, an agent's or system's own line, outside a thread, another board, no agent worked it", () => {
    expect(cardThreadTeammate(row(3, { body: "@Sam can you check?" }), thread, find)).toBeNull();
    expect(cardThreadTeammate(row(3, { body: "ok", authorRole: "agent", authorName: "Grant" }), thread, find)).toBeNull();
    expect(cardThreadTeammate(row(3, { body: "ok", threadParentId: null }), thread, find)).toBeNull();
    expect(cardThreadTeammate(row(3, { body: "ok", channel: "payments" }), thread, find)).toBeNull();
    expect(cardThreadTeammate(row(3, { body: "ok" }), [thread[0]!], find)).toBeNull();
    expect(cardThreadTeammate(row(3, { body: "  " }), thread, find)).toBeNull();
  });
});

describe("timers set while working a card", () => {
  it("find the card from the message's agentFollowThrough", () => {
    expect(followThroughCardId(JSON.stringify({ agentFollowThrough: { cardId: 42 } }))).toBe(42);
    expect(followThroughCardId(JSON.stringify({ via: "chat" }))).toBeNull();
    expect(followThroughCardId("not json")).toBeNull();
    expect(followThroughCardId(null)).toBeNull();
  });
});

describe("same-day card facts (grey box)", () => {
  it("shows team, customer, times for the same-day kinds; nothing for others", () => {
    expect(sameDayCardFacts("stale_eta", JSON.stringify({ cleanerName: "Team Zed", customerName: "Dana Roe", etaStr: "10:30 AM" })))
      .toEqual([["Team", "Team Zed"], ["Customer", "Dana Roe"], ["ETA", "10:30 AM"]]);
    expect(sameDayCardFacts("payment_recovery", JSON.stringify({ customerName: "Dana Roe" }))).toEqual([]);
  });
});

describe("wiring (pinned)", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  it("card work checks every tool call; hand-offs and timers carry the rule; who to ask is wired", () => {
    const ft = read("./maya/followThrough.ts");
    expect(ft).toContain("const refusal = askFirstRefusal(root.quickAction, name, input);");
    expect(ft).toContain("cardSendDefinitions(askFirstDefinitions(extra.definitions, root.quickAction, true))");
    expect(ft).toContain("cardPermissionNote(root.quickAction, await peopleToTag(deps), true)");
    expect(ft.indexOf("return called ? { output: { error: called } } : sends.add(name, input);")).toBeLessThan(ft.indexOf("const refusal = askFirstRefusal(root.quickAction, name, input);"));
    const live = read("./maya/live.ts");
    expect(live).toContain("askPeople: () => staffToAsk(db, Date.now())");
    expect(live).toContain("askFirstTools(await deps.tools(message, mate), kind)");
    // Owner, 2027-01-01: a card's teammate answers in its thread through the one who-is-it-for check (boardAddressee).
    expect(read("./maya/chat.ts")).toContain("mate = handoffTeammate(name) ?? anyBoardTeammate(name);");
  });
});
