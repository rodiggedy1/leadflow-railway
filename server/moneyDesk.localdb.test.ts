// Money Desk (owner-approved 2026-12-25) on a real local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1), invented
// people and 555 numbers only: the readers, the stored lists, texted marks, drafts, the morning board posts and Maya's 9 AM line once a day.
// Skipped otherwise. Nothing is sent.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import {
  buildMoneyDesk, draftMoneyText, markTexted, postMoneyDeskMorningLine, readAtRiskVisits, readOneTimeFacts, readQuotedFacts, readRegularFacts,
  readTextedMarks, refreshMoneyDesk, todaysMoneyDesk, SNAPSHOT_SETTING, TEXTED_SETTING,
} from "./money/moneyDesk";
import { postMoneyDeskBoard } from "./money/moneyDeskBoard";
import { addDays, easternDate } from "./maya/paymentsCheck";
import { answerAsMaya, type MayaClient, type MayaDeps } from "./maya/chat";
import { createMayaTools } from "./maya/tools";

vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any;

const DAY = 86_400_000;
const now = Date.now();
const today = easternDate(now);
const P = { nova: "5555550181", rosa: "5555550182", kit: "5555550183", ann: "5555550184", bob: "5555550185", cat: "5555550186" };
const ALL = Object.values(P);

async function addLead(phone: string, name: string, booked: number, price: string, atMs: number) {
  await pool.query(`INSERT INTO conversation_sessions (leadPhone, leadName, leadSource, quotedPrice, isBooked, messageHistory, createdAt, updatedAt)
    VALUES (?, ?, 'thumbtack', ?, ?, ?, ?, ?)`, [`+1${phone}`, name, price, booked,
    JSON.stringify([{ role: "user", content: "How much for a deep clean?", ts: atMs - 60_000 }, { role: "assistant", content: `Your deep clean would be ${price}.`, ts: atMs }]),
    new Date(atMs - 60_000), new Date(atMs)]);
}
async function addJob(phone: string, name: string, date: string, frequency: string, status = "completed", cents = 16500, service = "Standard Cleaning") {
  await pool.query(`INSERT INTO leadflow_jobs (origin, jobDate, customerName, customerPhone, frequency, bookingStatus, jobTotalCents, serviceName)
    VALUES ('launch27', ?, ?, ?, ?, ?, ?, ?)`, [date, name, `+1${phone}`, frequency, status, cents, service]);
}
async function cleanup() {
  const marks = ALL.map(() => "?").join(",");
  await pool.query(`DELETE FROM conversation_sessions WHERE RIGHT(leadPhone, 10) IN (${marks})`, ALL);
  await pool.query(`DELETE FROM leadflow_jobs WHERE RIGHT(customerPhone, 10) IN (${marks})`, ALL);
  await pool.query("DELETE FROM app_settings WHERE `key` IN (?, ?)", [SNAPSHOT_SETTING, TEXTED_SETTING]);
  await pool.query("DELETE FROM ops_chat_messages WHERE activeDedupKey LIKE 'money-desk:%' OR activeDedupKey LIKE 'money-desk-board:%'");
  await pool.query("DELETE FROM ops_chat_messages WHERE channel = 'money-desk' AND authorName IN ('Jo Park', 'Rafael')");
}

run("Money Desk on a real local database", () => {
  beforeAll(async () => {
    pool = mysql.createPool(url!);
    db = drizzle(pool);
    await cleanup();
    // Nova: quoted $180 two days ago, not booked. Rosa: quoted, booked.
    await addLead(P.nova, "Nova Test", 0, "$180", now - 2 * DAY);
    await addLead(P.rosa, "Rosa Prueba", 1, "$240", now - 2 * DAY);
    // Kit: one-time deep clean 5 days ago, nothing since. Ann: one-time, booked again next week. Bob: a regular.
    await addJob(P.kit, "Kit Noone", addDays(today, -5), "One Time", "completed", 30000, "Deep Cleaning");
    await addJob(P.ann, "Ann Example", addDays(today, -10), "One Time");
    await addJob(P.ann, "Ann Example", addDays(today, 7), "One Time", "scheduled");
    await addJob(P.bob, "Bob Sample", addDays(today, -3), "Bi-weekly");
    // Cat: every 2 weeks, then stopped 58 days ago.
    for (const back of [100, 86, 72, 58]) await addJob(P.cat, "Cat Owner", addDays(today, -back), "Bi-weekly");
  });
  afterAll(async () => {
    await cleanup();
    await pool?.end();
  });

  it("reads quoted-not-booked leads", async () => {
    const facts = (await readQuotedFacts(db, now)).filter(fact => ALL.includes(fact.phone));
    const nova = facts.find(fact => fact.phone === P.nova);
    expect(nova).toMatchObject({ name: "Nova Test", amountCents: 18000, source: "thumbtack" });
    expect(facts.find(fact => fact.phone === P.rosa)?.outcome).toBe("booked");
  });

  it("reads one-time customers with nothing booked since, not regulars or rebooked ones", async () => {
    const facts = (await readOneTimeFacts(db, now)).filter(fact => ALL.includes(fact.phone));
    expect(facts.map(fact => fact.name)).toEqual(["Kit Noone"]);
    expect(facts[0]).toMatchObject({ service: "Deep Cleaning", jobDate: addDays(today, -5) });
  });

  it("reads regulars who stopped with their price and frequency", async () => {
    const facts = (await readRegularFacts(db, now)).filter(fact => ALL.includes(fact.phone));
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({ phone: P.cat, name: "Cat Owner", priceCents: 16500, frequency: "Bi-weekly", usualGapDays: 14 });
  });

  it("reads money at risk without errors", async () => {
    const result = await readAtRiskVisits(db, now);
    expect(result.today).toBe(today);
    expect(Array.isArray(result.visits)).toBe(true);
  });

  it("stores today's lists once and reads them back", async () => {
    const built = await refreshMoneyDesk(db, now);
    const quoted = built.cards.find(card => card.key === "quoted")!;
    expect(quoted.rows.some(row => row.phone === P.nova)).toBe(true);
    expect(quoted.rows.some(row => row.phone === P.rosa)).toBe(false);
    expect(built.cards.find(card => card.key === "regulars")!.rows.some(row => row.phone === P.cat)).toBe(true);
    expect(built.cards.find(card => card.key === "one_time")!.rows.some(row => row.phone === P.kit)).toBe(true);
    const again = await todaysMoneyDesk(db, now + 60_000);
    expect(again.builtAtMs).toBe(built.builtAtMs);
    const fresh = await buildMoneyDesk(db, now);
    expect(fresh.cards.map(card => card.key)).toEqual(["quoted", "regulars", "one_time", "at_risk"]);
  });

  it("marks a row as texted, by whom", async () => {
    await markTexted(db, "quoted", `+1${P.nova}`, "Lena Staff", now);
    const marks = await readTextedMarks(db);
    expect(marks[`quoted:${P.nova}`]).toEqual({ atMs: now, by: "Lena Staff" });
  });

  it("drafts with the AI when it answers, the plain draft when it doesn't; never for someone not on the list", async () => {
    const prompts: string[] = [];
    const ai = await draftMoneyText(db, "one_time", P.kit, now, async ({ userPrompt }) => { prompts.push(userPrompt); return JSON.stringify({ text: "Hi Kit! Want us every 2 weeks?" }); });
    expect(ai).toEqual({ text: "Hi Kit! Want us every 2 weeks?", fromAi: true });
    expect(prompts[0]).toContain("Customer's first name: Kit");
    const plain = await draftMoneyText(db, "quoted", P.nova, now, async () => { throw new Error("AI down"); });
    expect(plain.fromAi).toBe(false);
    expect(plain.text).toMatch(/^Hi Nova, it's Maids in Black\./);
    await expect(draftMoneyText(db, "quoted", P.rosa, now, null)).rejects.toThrow("isn't on today's list");
  });

  it("posts Maya's line on MIB Command once a day", async () => {
    const posts: string[] = [];
    const first = await postMoneyDeskMorningLine(db, now, (event) => posts.push(event));
    expect(first.posted).toBe(true);
    expect(first.line).toMatch(/^Money Desk: /);
    const second = await postMoneyDeskMorningLine(db, now, (event) => posts.push(event));
    expect(second.posted).toBe(false);
    const [rows] = await pool.query("SELECT channel, authorName, body FROM ops_chat_messages WHERE activeDedupKey = ?", [`money-desk:${today}`]) as any;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ channel: "command", authorName: "LeadFlow" });
    expect(posts).toEqual(["new_message"]);
  });

  it("posts the morning lists into the Money Desk board once a day, with each list in the message", async () => {
    const snapshot = await todaysMoneyDesk(db, now);
    const events: string[] = [];
    expect(await postMoneyDeskBoard(db, snapshot, (event) => events.push(event))).toEqual({ posted: 5 });
    expect(await postMoneyDeskBoard(db, snapshot, (event) => events.push(event))).toEqual({ posted: 0 });
    const [rows] = await pool.query("SELECT channel, authorName, authorRole, metadata FROM ops_chat_messages WHERE activeDedupKey LIKE ? ORDER BY id", [`money-desk-board:${today}:%`]) as any;
    expect(rows.map((row: any) => row.authorName)).toEqual(["LeadFlow", "Rafael", "Rafael", "Rafael", "Sofia"]);
    expect(rows.every((row: any) => row.channel === "money-desk" && row.authorRole === "agent")).toBe(true);
    const quoted = JSON.parse(rows[1].metadata).moneyDeskCard;
    expect(quoted).toMatchObject({ kind: "list", day: today, card: { key: "quoted" } });
    expect(quoted.card.rows.some((row: any) => row.phone === P.nova)).toBe(true);
    expect(events).toEqual(["new_message"]);
  });

  // Owner, 2026-12-25: "could i ask the bots to post their money desk reports at any time?", then "Add post on request".
  it("\"@Rafael post the money desk\": his reply carries today's lists as cards, and nothing is texted", async () => {
    const toolUse = (name: string) => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: `t-${name}`, name, input: {} }] });
    const script: any[] = [toolUse("show_money_desk"), { stop_reason: "end_turn", content: [{ type: "text", text: "Here's the Money Desk right now:" }] }];
    const client: MayaClient = { create: vi.fn(async () => ({ usage: { input_tokens: 1, output_tokens: 1 }, ...script.shift() }) as any) };
    const deps: MayaDeps = {
      switchOn: async () => true, client: () => client, model: "test-model", system: async (teammate) => `You are ${teammate.name}.`,
      tools: (message, teammate) => createMayaTools(db, message, { teammate, nowMs: () => now, post: { broadcast: deps.broadcast, push: deps.push } }),
      broadcast: vi.fn(), push: vi.fn(async () => undefined),
    };
    const [[before]] = await pool.query("SELECT COUNT(*) AS n FROM ops_chat_messages") as any;
    const [inserted] = await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body) VALUES ('money-desk', 'Jo Park', 'office', '@Rafael post the money desk')") as any;
    const id = Number(inserted.insertId);
    expect(await answerAsMaya(db, id, deps)).toBe("answered");
    const [rows] = await pool.query("SELECT channel, authorName, authorRole, body, metadata FROM ops_chat_messages WHERE id > ? ORDER BY id", [id]) as any;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ channel: "money-desk", authorName: "Rafael", authorRole: "agent", body: "Here's the Money Desk right now:" });
    const card = JSON.parse(rows[0].metadata).moneyDeskCard;
    expect(card).toMatchObject({ kind: "desk", day: today });
    expect(card.cards.map((one: any) => one.key)).toEqual(["quoted", "regulars", "one_time", "at_risk"]);
    expect(card.cards[0].rows.some((row: any) => row.phone === P.nova)).toBe(true);
    expect(JSON.parse(rows[0].metadata).mayaActions ?? []).toEqual([]);
    const [[after]] = await pool.query("SELECT COUNT(*) AS n FROM ops_chat_messages") as any;
    expect(Number(after.n)).toBe(Number(before.n) + 2); // the question and Rafael's reply, nothing else
  });
});

// Owner, 2026-12-27: "Remove the caps that hide data" — the agents and the board get everyone on a list, not the first 40.
run("Money Desk: everyone on the list, past the stored 40", () => {
  const MANY = Array.from({ length: 60 }, (_, i) => `55555502${String(i).padStart(2, "0")}`);
  let pool2: mysql.Pool, db2: any;
  const clear = async () => {
    const marks = MANY.map(() => "?").join(",");
    await pool2.query(`DELETE FROM conversation_sessions WHERE RIGHT(leadPhone, 10) IN (${marks})`, MANY);
    await pool2.query("DELETE FROM app_settings WHERE `key` IN (?, ?)", [SNAPSHOT_SETTING, TEXTED_SETTING]);
  };
  beforeAll(async () => {
    pool2 = mysql.createPool(url!);
    db2 = drizzle(pool2);
    await clear();
    for (const [i, phone] of MANY.entries()) {
      const atMs = now - (2 * DAY + i * 60_000);
      await pool2.query(`INSERT INTO conversation_sessions (leadPhone, leadName, leadSource, quotedPrice, isBooked, messageHistory, createdAt, updatedAt)
        VALUES (?, ?, 'thumbtack', '$200', 0, ?, ?, ?)`, [`+1${phone}`, `Many Test${i}`,
        JSON.stringify([{ role: "user", content: "Price?", ts: atMs - 60_000 }, { role: "assistant", content: "It would be $200.", ts: atMs }]), new Date(atMs - 60_000), new Date(atMs)]);
    }
  });
  afterAll(async () => { await clear(); await pool2?.end(); });

  it("refresh returns all 60, the stored copy keeps its size limit, a draft works for someone past it, and the agent's tool lists everyone", async () => {
    const built = await refreshMoneyDesk(db2, now);
    const quoted = built.cards.find(card => card.key === "quoted")!;
    expect(MANY.every(phone => quoted.rows.some(row => row.phone === phone))).toBe(true);
    expect(quoted.count).toBeGreaterThanOrEqual(60);
    const [[setting]] = await pool2.query("SELECT value FROM app_settings WHERE `key` = ?", [SNAPSHOT_SETTING]) as any;
    const stored = JSON.parse(setting.value);
    const storedPhones = new Set(stored.cards.find((card: any) => card.key === "quoted").rows.map((row: any) => row.phone));
    expect(storedPhones.size).toBeLessThan(quoted.rows.length);
    const pastStored = MANY.find(phone => !storedPhones.has(phone))!;
    const draft = await draftMoneyText(db2, "quoted", pastStored, now, null);
    expect(draft.text).toMatch(/^Hi Many, it's Maids in Black\./);

    const message = { id: 1, channel: "money-desk", cleanerJobId: null, dmThread: null, authorName: "Jo Park", authorRole: "office", body: "money desk",
      quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date(now) };
    const { run: runTool, moneyDesk } = await createMayaTools(db2, message as any, { nowMs: () => now, teammate: { name: "Rafael", channel: "money-desk", place: "the Money Desk board" } } as any);
    const result = await runTool("show_money_desk", {});
    const list = (result.output as any).lists.find((one: any) => one.key === "quoted");
    expect(MANY.every(phone => list.everyone.some((person: any) => person.phone === phone))).toBe(true);
    expect(list.everyone.find((person: any) => person.phone === MANY[0])).toMatchObject({ name: "Many Test0", amount: expect.stringContaining("$200"), textedFromMoneyDesk: null });
    expect(result.action).toBeUndefined();
    const card = moneyDesk() as any;
    expect(MANY.every(phone => card.cards[0].rows.some((row: any) => row.phone === phone))).toBe(true);
  });
});
