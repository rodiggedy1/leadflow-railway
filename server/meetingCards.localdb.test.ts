/**
 * The morning meeting's live cards on a REAL local TiDB (owner-approved 2026-12-20, server/maya/meetingCards.ts and
 * meetingFeed in server/maya/meeting.ts): the records the AI picked are looked up now, read-only; the feed shows the
 * update's cards, the answers' cards, the fix offered and waiting for an OK, and what was done during the meeting.
 * Runs only when AGENT_PLANS_TEST_DB points at a local throwaway database. Invented people and numbers.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

vi.mock("./openphone", () => ({ sendSms: vi.fn() }));
vi.mock("./_core/env", () => ({ ENV: {} }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { buildCards } from "./maya/meetingCards";
import { CARD_CACHE_MS, createMeetingPass, meetingFeed, relayToAgent, type MeetingMember } from "./maya/meeting";
import { newPlan } from "./maya/plans";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
const NOW = Date.parse("2026-12-20T13:00:00Z");
const TODAY = "2026-12-20";
const ids: Record<string, number> = {};

async function count(table: string): Promise<number> {
  const [rows]: any = await pool.query(`SELECT COUNT(*) AS n FROM ${table}`);
  return Number(rows[0].n);
}

run("live meeting cards on a real local TiDB", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 8, timezone: "Z" });
    db = drizzle(pool);
    for (const table of ["ops_chat_messages", "leadflow_jobs", "conversation_sessions"]) await pool.query(`DELETE FROM ${table}`);
    const job = async (name: string, bookingId: number, date: string, status: string, team: string | null, phone = "(555) 010-0001") => {
      const [result]: any = await pool.query(
        "INSERT INTO leadflow_jobs (origin, bookingId, jobDate, serviceDateTime, customerName, customerPhone, serviceName, teamName, bookingStatus, jobTotalCents, frequency) VALUES ('native', ?, ?, ?, ?, ?, 'Standard cleaning', ?, ?, 17900, 'biweekly')",
        [bookingId, date, `${date}T13:30:00.000Z`, name, phone, team, status]);
      return Number(result.insertId);
    };
    ids.past = await job("Sadie Example-Moore", 501, "2026-12-08", "completed", "Team Invented A");
    ids.cancelled = await job("Sadie Example-Moore", 501, "2026-12-21", "cancelled", "Team Invented A");
    ids.next = await job("Sadie Example-Moore", 501, "2026-12-22", "scheduled", "Team Invented A");
    ids.noTeam = await job("Gabe Sample", 601, "2026-12-21", "scheduled", null, "555-010-0002");
    await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, leadSource, messageHistory, isBooked) VALUES (?, 'Riley Placeholder', 'Thumbtack', ?, 0)",
      ["+15550100005", JSON.stringify([{ role: "assistant", content: "Hi Riley, the price is $159." }, { role: "user", content: "Can you come Tuesday?", timestamp: "2026-12-18T15:00:00Z" }])]);
  });
  afterAll(async () => { await pool?.end(); });

  it("looks up real records: a booking's next cleaning (skipping cancelled), a customer by phone, a lead; unknown records are left out", async () => {
    const before = { jobs: await count("leadflow_jobs"), sessions: await count("conversation_sessions"), messages: await count("ops_chat_messages") };
    const cards = await buildCards(db, [
      { title: "Complaint", tag: "complaint", why: "Kitchen not finished.", records: [{ kind: "cleaning", bookingId: 501 }, { kind: "customer", phone: "5550100001" }] },
      { records: [{ kind: "lead", phone: "5550100005" }, { kind: "cleaning", jobId: 999999 }] },
      { records: [{ kind: "lead", phone: "5550109999" }] },
    ], { teammate: "Leela", teammateKey: "a:Leela", at: NOW, source: "update", id: "u:a:Leela" }, TODAY);
    expect(cards).toHaveLength(2);
    expect(cards[0].items[0]).toMatchObject({ kind: "cleaning", jobId: ids.next, bookingId: 501, date: "2026-12-22", team: "Team Invented A", priceCents: 17900, phone: "5550100001" });
    expect(cards[0].items[1]).toMatchObject({ kind: "customer", name: "Sadie Example-Moore", next: { jobId: ids.next } });
    expect(cards[1].items).toEqual([expect.objectContaining({ kind: "lead", name: "Riley Placeholder", source: "Thumbtack", status: null,
      last: { fromCustomer: true, text: "Can you come Tuesday?", at: "2026-12-18T15:00:00Z" } })]);
    // Read-only.
    expect({ jobs: await count("leadflow_jobs"), sessions: await count("conversation_sessions"), messages: await count("ops_chat_messages") }).toEqual(before);
  });

  it("the feed: update cards, answer cards and done work from this meeting only, and the fix waiting for this person's OK", async () => {
    const member = (name: string, channel: string, extra: Partial<MeetingMember> = {}): MeetingMember =>
      ({ name, role: "Role", channel, place: "", key: `${channel}:${name}`, update: "", messageId: null, ...extra } as MeetingMember);
    const members = [
      member("Leela", "same-day-operations", { cards: [{ tag: "complaint", records: [{ kind: "cleaning", bookingId: 501 }] }], offer: { question: "Want me to move Sadie to Team B?", steps: ["Change the team"] } }),
      member("Diego", "payroll"),
    ];
    // Leela's morning plan waits for Jo's OK in her main chat.
    await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, metadata) VALUES ('same-day-operations', 'Leela', 'agent', 'Plan', ?)",
      [JSON.stringify({ agentPlan: newPlan("I'll fix it.", ["Change the team"], "Jo Park") })]);
    // Before the meeting: Diego's earlier work doesn't count.
    await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, metadata) VALUES ('payroll', 'Diego', 'agent', 'Old', ?)",
      [JSON.stringify({ mayaActions: [{ tool: "add_note", ok: true, summary: "Old note" }] })]);
    const pass = createMeetingPass("Jo Park", members, NOW);
    const [request]: any = await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, metadata) VALUES ('payroll', 'Jo Park', 'office', '@Diego which cleanings have no team?', ?)",
      [JSON.stringify({ via: "morning_meeting" })]);
    pass.requests = [Number(request.insertId)];
    await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, metadata) VALUES ('payroll', 'Diego', 'agent', 'Gabe has none.', ?)",
      [JSON.stringify({ meetingCards: [{ title: "No team yet", tag: "no_team", records: [{ kind: "cleaning", jobId: ids.noTeam }] }],
        mayaActions: [{ tool: "add_note", ok: true, summary: "Added a note to Gabe's booking" }, { tool: "send_text", ok: false, summary: "Not sent" }] })]);
    // Someone else's message in the same channel isn't Diego's work.
    await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, metadata) VALUES ('payroll', 'Dana', 'office', 'hi', ?)",
      [JSON.stringify({ mayaActions: [{ tool: "x", ok: true, summary: "Not a teammate" }] })]);

    const feed = await meetingFeed(db, pass, NOW);
    expect(feed.updates["same-day-operations:Leela"][0].items[0]).toMatchObject({ jobId: ids.next });
    expect(feed.answers.map((card) => [card.teammate, card.title, card.items[0]])).toEqual([["Diego", "No team yet", expect.objectContaining({ jobId: ids.noTeam, team: null })]]);
    expect(feed.offers).toEqual({ "same-day-operations:Leela": { question: "Want me to move Sadie to Team B?", steps: ["Change the team"] } });
    expect(feed.done.map((item) => [item.teammate, item.text])).toEqual([["Diego", "Added a note to Gabe's booking"]]);

    // Someone else's meeting doesn't get Jo's waiting fix.
    const other = createMeetingPass("Sam Other", members, NOW);
    expect((await meetingFeed(db, other, NOW)).offers).toEqual({});

    // Records are looked up again after the cache time (the team was assigned meanwhile).
    await pool.query("UPDATE leadflow_jobs SET teamName = 'Team Invented C' WHERE id = ?", [ids.noTeam]);
    expect((await meetingFeed(db, pass, NOW + 1000)).answers[0].items[0]).toMatchObject({ team: null });
    expect((await meetingFeed(db, pass, NOW + CARD_CACHE_MS + 1)).answers[0].items[0]).toMatchObject({ team: "Team Invented C" });
  });

  it("a yes in the meeting goes to the fix waiting for this person's OK (main chat); anyone else's question goes to the update's thread", async () => {
    const [update]: any = await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body) VALUES ('same-day-operations', 'Leela', 'agent', 'Morning update')");
    const leela = { name: "Leela", role: "Complaints", channel: "same-day-operations", place: "", key: "same-day-operations:Leela", update: "", messageId: Number(update.insertId) } as MeetingMember;
    const deps = { answer: async () => undefined, broadcast: vi.fn(), waitMs: 50 };
    const jo = createMeetingPass("Jo Park", [leela], NOW);
    await relayToAgent(db, jo, leela, "yes, go ahead", deps);
    const sam = createMeetingPass("Sam Other", [leela], NOW);
    await relayToAgent(db, sam, leela, "what happened with Sadie?", deps);
    const [rows]: any = await pool.query("SELECT authorName, body, threadParentId FROM ops_chat_messages WHERE id IN (?, ?) ORDER BY id", [jo.requests![0], sam.requests![0]]);
    expect(rows).toEqual([
      { authorName: "Jo Park", body: "@Leela yes, go ahead", threadParentId: null },
      { authorName: "Sam Other", body: "@Leela what happened with Sadie?", threadParentId: Number(update.insertId) },
    ]);
  });
});
