// Owner-approved 2027-01-01: "I approve distributing Instinct tasks among the appropriate AI teammates. Verify their existing
// departmental responsibilities before finalizing the routing map. Route by the actual responsibility, using the board as a
// fallback. Keep Felix paused." Offline, invented data only.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { boardWasChosen, sortedBoardOf } from "./boardRouting";
import { HANDOFF_TEAM } from "./maya/handoffs";
import { cardTeammateName, instinctTaskTeammateName, routedTaskTeammate, TASK_BOARD_TEAMMATES, workingTeammateName } from "./maya/taskRouting";
import { BOARD_TEAM_ROSTER } from "../shared/boardTeams";

const source = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
const done = { id: "ai-maya", name: "Maya" };
const step = (id: string, title: string, completed = false) => ({ id, title, evidenceQuote: "x", ...(completed ? { completedBy: done, completedAt: 1 } : {}) });
const task = (...items: ReturnType<typeof step>[]) => ({ items });
const NOW = Date.parse("2027-01-05T17:00:00Z");
const PHONE = "+15555550142";

/** A fake database: answers by the words in the query, and keeps what was asked. */
function fakeDb(answers: { board?: Record<string, unknown> | null; sameDay?: boolean; pickup?: string | null; card?: Record<string, unknown> | null }) {
  const asked: string[] = [];
  const text = (query: any) => (query?.queryChunks ?? []).map((chunk: any) => (Array.isArray(chunk?.value) ? chunk.value.join("") : typeof chunk === "string" ? chunk : "?")).join("");
  const db = {
    asked,
    execute: async (query: any) => {
      const q = text(query);
      asked.push(q);
      if (q.includes("FROM conversation_boards")) return [answers.board ? [{ conversationKey: `phone:${PHONE}`, lastItemAtMs: 0, ...answers.board }] : []];
      if (q.includes("FROM leadflow_jobs")) return [answers.sameDay ? [{ customerPhone: PHONE, customerEmail: null, bookingId: 1, teamId: null }] : []];
      if (q.includes("FROM cleaner_profiles")) return [[]];
      if (q.includes("activeDedupKey")) return [answers.pickup ? [{ authorName: answers.pickup }] : []];
      if (q.includes("SELECT quickAction, metadata")) return [answers.card ? [answers.card] : []];
      return [[]];
    },
  };
  return db;
}
const card = (items: ReturnType<typeof step>[], quickAction = "claude_customer_task") => ({ quickAction, metadata: JSON.stringify({ task: { customerPhone: PHONE, items } }) });

describe("the routing map follows each teammate's written responsibility", () => {
  it("the teammates it names are the board leads in the roster and pick up cards on their own", () => {
    expect(BOARD_TEAM_ROSTER.schedule.team[0]).toMatchObject({ name: "Grant", role: "Scheduling lead" });
    expect(BOARD_TEAM_ROSTER.payments.team[0]).toMatchObject({ name: "Elena", role: "Finance lead" });
    expect(BOARD_TEAM_ROSTER.renewals.team[0]).toMatchObject({ name: "Marcus", role: "Customer success" });
    expect(HANDOFF_TEAM.Grant.board).toBe("schedule");
    expect(HANDOFF_TEAM.Grant.area).toContain("moving, skipping or adding a cleaning");
    expect(HANDOFF_TEAM.Elena.board).toBe("payments");
    expect(HANDOFF_TEAM.Elena.area).toContain("card links, receipts, what a customer owes");
    expect(HANDOFF_TEAM.Marcus).toBeDefined();
    expect(TASK_BOARD_TEAMMATES).toEqual({ schedule: "Grant", payments: "Elena", renewals: "Marcus" });
  });
  it("Maya's area no longer lists Instinct's tasks; everything else in it stays", () => {
    expect(HANDOFF_TEAM.Maya.area).toBe("customers: texting or emailing a customer, their questions, notes on their cleanings");
  });
});

describe("who works an Instinct task (pure)", () => {
  it("an open booking change, or a conflict, short gap or untold change it left: Grant", () => {
    expect(instinctTaskTeammateName(task(step("change-42", "Move Tuesday's cleaning to Thursday")), null).name).toBe("Grant");
    expect(instinctTaskTeammateName(task(step("flag-conflict-42", "Schedule conflict with another cleaning")), "payments").name).toBe("Grant");
    expect(instinctTaskTeammateName(task(step("flag-gap-42", "Short gap before the next cleaning")), null).name).toBe("Grant");
    expect(instinctTaskTeammateName(task(step("flag-untold-42", "Tell the customer about the new time")), null).name).toBe("Grant");
  });
  it("open money or payments work: Elena", () => {
    expect(instinctTaskTeammateName(task(step("flag-fee-42", "Late fee?")), null).name).toBe("Elena");
    expect(instinctTaskTeammateName(task(step("flag-money-42", "Money on the booking")), "schedule").name).toBe("Elena");
    expect(instinctTaskTeammateName(task(step("i1", "Refund the customer for the missed bathroom")), null).name).toBe("Elena");
    expect(instinctTaskTeammateName(task(step("i1", "Send the customer a card link to update their card")), null).name).toBe("Elena");
    expect(instinctTaskTeammateName(task(step("i1", "Email the receipt for last week's cleaning")), null).name).toBe("Elena");
    expect(instinctTaskTeammateName(task(step("i1", "Card declined for Friday's cleaning")), null).name).toBe("Elena");
  });
  it("schedule work comes before money on the same card", () => {
    expect(instinctTaskTeammateName(task(step("flag-fee-42", "Late fee?"), step("change-42", "Move the cleaning")), null).name).toBe("Grant");
  });
  it("a price alone is not money work: adding an extra stays with the board's teammate", () => {
    expect(instinctTaskTeammateName(task(step("i1", "Add inside the fridge ($35) to Tuesday's cleaning")), null).name).toBe("Maya");
    expect(instinctTaskTeammateName(task(step("i1", "Add inside the fridge ($35) to Tuesday's cleaning")), "schedule").name).toBe("Grant");
  });
  it("only what is still open counts: a finished change or money step says nothing", () => {
    expect(instinctTaskTeammateName(task(step("change-42", "Move the cleaning", true), step("i1", "Tell the customer the gate code is saved")), null).name).toBe("Maya");
    expect(instinctTaskTeammateName(task(step("i1", "Refund $20", true), step("i2", "Confirm the new address")), "renewals").name).toBe("Marcus");
  });
  it("otherwise the board: Schedule → Grant, Payments → Elena, Renewals → Marcus", () => {
    const other = task(step("i1", "Reply to the customer's question about parking"));
    expect(instinctTaskTeammateName(other, "schedule")).toEqual({ name: "Grant", why: "schedule board" });
    expect(instinctTaskTeammateName(other, "payments")).toEqual({ name: "Elena", why: "payments board" });
    expect(instinctTaskTeammateName(other, "renewals")).toEqual({ name: "Marcus", why: "renewals board" });
  });
  it("everything else stays with Maya, and Felix is never chosen (he stays paused)", () => {
    const other = task(step("i1", "Reply to the customer's question about parking"));
    for (const board of ["command", "same-day-operations", "sales", "office", "outbound-sales", "announcements", null, undefined]) {
      expect(instinctTaskTeammateName(other, board).name).toBe("Maya");
    }
    expect(instinctTaskTeammateName({ items: "not a list" }, null).name).toBe("Maya");
    expect(instinctTaskTeammateName(null, null).name).toBe("Maya");
    expect(source("./maya/taskRouting.ts")).not.toMatch(/"Felix"/);
  });
});

describe("the board a card's conversation is on (read-only)", () => {
  it("only a board someone chose counts: the sorter, or a person sorting it; not LeadFlow's first guess or a closed flag's parking", () => {
    expect(boardWasChosen({ decidedBy: "ai", reason: "About a refund" })).toBe(true);
    expect(boardWasChosen({ decidedBy: "staff", reason: "Sorted by Casey Lark" })).toBe(true);
    expect(boardWasChosen({ decidedBy: "rules", reason: "Existing customer" })).toBe(false);
    expect(boardWasChosen({ decidedBy: "staff", reason: "Resolved by Maya" })).toBe(false);
    expect(boardWasChosen(null)).toBe(false);
  });
  it("reads the saved board, an open manager flag, or a cleaning today; null when not known", async () => {
    const metadata = JSON.stringify({ task: { customerPhone: PHONE } });
    expect(await sortedBoardOf(fakeDb({ board: { board: "payments", decidedBy: "ai", reason: "x" } }), metadata, NOW)).toBe("payments");
    expect(await sortedBoardOf(fakeDb({ board: { board: "schedule", decidedBy: "rules", reason: "x" } }), metadata, NOW)).toBeNull();
    expect(await sortedBoardOf(fakeDb({ board: null }), metadata, NOW)).toBeNull();
    expect(await sortedBoardOf(fakeDb({ board: { board: "payments", decidedBy: "ai", reason: "x", escalatedAtMs: NOW - 1000 } }), metadata, NOW)).toBe("command");
    expect(await sortedBoardOf(fakeDb({}), JSON.stringify({ task: {} }), NOW)).toBeNull();
    expect(await sortedBoardOf({ execute: async () => { throw new Error("down"); } }, metadata, NOW)).toBeNull();
  });
  it("only reads: no query that writes", async () => {
    const db = fakeDb({ board: { board: "payments", decidedBy: "ai", reason: "x" } });
    await sortedBoardOf(db, JSON.stringify({ customerPhone: PHONE }), NOW);
    expect(db.asked.length).toBeGreaterThan(0);
    for (const query of db.asked) expect(query).toMatch(/^\s*SELECT/);
  });
});

describe("picking the card up", () => {
  it("routes an Instinct task to its teammate (their board chat identity), never another kind of card", async () => {
    expect((await routedTaskTeammate(fakeDb({}), card([step("change-42", "Move the cleaning")]), NOW))?.name).toBe("Grant");
    expect((await routedTaskTeammate(fakeDb({ board: { board: "renewals", decidedBy: "ai", reason: "x" } }), card([step("i1", "Ask about the pause")]), NOW))?.name).toBe("Marcus");
    expect((await routedTaskTeammate(fakeDb({}), card([step("i1", "Reply about parking")]), NOW))?.name).toBe("Maya");
    expect(await routedTaskTeammate(fakeDb({}), card([step("change-42", "Move the cleaning")], "payment_recovery"), NOW)).toBeNull();
  });
  it("does not read the board when an open step already decides it", async () => {
    const db = fakeDb({ board: { board: "renewals", decidedBy: "ai", reason: "x" } });
    expect((await routedTaskTeammate(db, card([step("flag-money-42", "Money on the booking")]), NOW))?.name).toBe("Elena");
    expect(db.asked.some((q) => q.includes("conversation_boards"))).toBe(false);
  });
  it("anything unreadable leaves it with Maya, as before", async () => {
    expect((await routedTaskTeammate(fakeDb({}), { quickAction: "claude_customer_task", metadata: "{not json" }, NOW))?.name).toBe("Maya");
    expect((await routedTaskTeammate({ execute: async () => { throw new Error("down"); } }, card([step("i1", "Reply")]), NOW))?.name).toBe("Maya");
  });
  it("the teammate who picked it up keeps it: later news, ticks and lines read the pickup message's author", async () => {
    expect(await cardTeammateName(fakeDb({ pickup: "Grant" }), 7)).toBe("Grant");
    expect(await cardTeammateName(fakeDb({ pickup: null }), 7)).toBeNull();
    expect(await workingTeammateName(fakeDb({ pickup: "Elena", board: { board: "renewals", decidedBy: "ai", reason: "x" } }), 7, NOW)).toBe("Elena");
    expect(await workingTeammateName(fakeDb({ pickup: null, card: card([step("i1", "Reply")]), board: { board: "renewals", decidedBy: "ai", reason: "x" } }), 7, NOW)).toBe("Marcus");
    expect(await workingTeammateName(fakeDb({ pickup: null, card: null }), 7, NOW)).toBeNull();
  });
});

describe("wired in where a card's teammate is decided", () => {
  it("the pickup uses the routed teammate for Instinct tasks and the card's kind otherwise", () => {
    expect(source("./maya/followThrough.ts")).toContain("const teammate = await (await import(\"./taskRouting\")).routedTaskTeammate(db, card).catch(() => null) ?? teammateForCard(card);");
  });
  it("news on the card, the flag check's ticks and the card's one-line note follow the teammate working it", () => {
    expect(source("./instinct/cardUpdates.ts")).toContain("const author = owner ?? working ?? followThroughTeammate(\"claude_customer_task\")?.name ?? \"Maya\";");
    expect(source("./instinct/changeFlags.ts")).toContain("const TEAMMATE = await cardActor(db, card.id, DEFAULT_TEAMMATE);");
    expect(source("./boardAgentLines.ts")).toContain("if ((working ?? followThroughTeammate(CLAUDE_CUSTOMER_TASK_ACTION)?.name) !== agent) return null;");
    expect(source("./boardAgentLines.ts")).toContain("handling: await handledBy(task, job.agent, db)");
  });
  it("no schema change: the teammate is kept on the card's existing pickup message", () => {
    expect(source("./maya/taskRouting.ts")).not.toMatch(/\b(?:INSERT|UPDATE|ALTER|CREATE)\b/);
  });
});
