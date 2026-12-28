// Money Desk cohorts (owner-approved 2026-12-28) on a real local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1),
// invented people and 555 numbers only. The send uses a fake sender: nothing leaves this machine. Skipped otherwise.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import {
  COHORT_SETTING, changeCohort, clearCohortCache, cohortSummaries, createCohortGroupText, loadCohorts, postCohortMorningLine, refreshCohorts, sendCohortFromBoard,
} from "./money/moneyCohorts";
import { loadRecipients, type GroupTextDeps } from "./groupTexts";
import { createMayaTools } from "./maya/tools";
import { easternDate } from "./maya/paymentsCheck";

vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any;

const DAY = 86_400_000;
const now = Date.now();
const today = easternDate(now);
const P = { dana: "5555550411", eli: "5555550412", fay: "5555550413", gus: "5555550414" };
const ALL = Object.values(P);

async function addLead(phone: string, name: string, price: string, atMs: number, address: string, optOut = 0) {
  await pool.query(`INSERT INTO conversation_sessions (leadPhone, leadName, leadSource, quotedPrice, isBooked, address, smsOptOut, messageHistory, createdAt, updatedAt)
    VALUES (?, ?, 'thumbtack', ?, 0, ?, ?, ?, ?, ?)`, [`+1${phone}`, name, price, address, optOut,
    JSON.stringify([{ role: "user", content: "How much for a deep clean?", ts: atMs - 60_000 }, { role: "assistant", content: `Your deep clean would be ${price}.`, ts: atMs }]),
    new Date(atMs - 60_000), new Date(atMs)]);
}
async function cleanup() {
  const marks = ALL.map(() => "?").join(",");
  await pool.query(`DELETE FROM conversation_sessions WHERE RIGHT(leadPhone, 10) IN (${marks})`, ALL);
  await pool.query("DELETE FROM app_settings WHERE `key` = ?", [COHORT_SETTING]);
  await pool.query("DELETE FROM ops_chat_messages WHERE channel = 'money-desk' AND authorName IN ('Rafael', 'Maya', 'Jo Park')");
  await pool.query(`DELETE r FROM group_text_recipients r JOIN group_texts g ON g.id = r.groupTextId WHERE g.channel = 'money-desk'`);
  await pool.query("DELETE FROM group_texts WHERE channel = 'money-desk'");
}

run("Money Desk cohorts on a real local database", () => {
  beforeAll(async () => {
    pool = mysql.createPool(url!);
    db = drizzle(pool);
    await cleanup();
    clearCohortCache();
    await addLead(P.dana, "Dana Test", "$220", now - 1 * DAY, "12 Elm St NW, Washington, DC 20001");
    await addLead(P.eli, "Eli Sample", "$150", now - 2 * DAY, "55 Oak Ave, Arlington, VA 22201");
    await addLead(P.fay, "Fay Example", "$300", now - 6 * DAY, "9 Pine Rd, Bethesda, MD 20814");
    await addLead(P.gus, "Gus Stop", "$180", now - 2 * DAY, "1 Main St, Washington, DC 20002", 1);
  });
  afterAll(async () => { await cleanup(); await pool?.end(); });

  it("builds the cohorts with areas and without opted-out people, and stores only a small row", async () => {
    const { people, store } = await refreshCohorts(db, now);
    const hot = people.hot.filter(person => ALL.includes(person.phone));
    expect(hot.map(person => [person.name, person.state])).toEqual([["Dana Test", "DC"], ["Eli Sample", "VA"]]);
    expect(people.cooling.some(person => person.phone === P.fay && person.state === "MD")).toBe(true);
    expect(Object.values(people).flat().some(person => person.phone === P.gus)).toBe(false);
    expect(store.day).toBe(today);
    const [[row]] = await pool.query("SELECT value FROM app_settings WHERE `key` = ?", [COHORT_SETTING]) as any;
    expect(row.value.length).toBeLessThan(60_000);
  });

  it("\"only DC\" from the board keeps Dana; the send makes one group text for her with her price, and she's marked texted", async () => {
    const changed = await changeCohort(db, "hot", { state: "DC" }, "Jo Park", now);
    expect(changed.ok && changed.view.rows.filter(row => ALL.includes(row.phone)).map(row => [row.name, row.gets])).toEqual([["Dana Test", true], ["Eli Sample", false]]);
    const sent: string[] = [];
    const deps: GroupTextDeps = { send: async (phone, text) => { sent.push(`${phone}|${text}`); return { ok: true } as any; }, gapMs: 0, nowMs: () => now };
    const result = await sendCohortFromBoard(db, "hot", "Jo Park", { nowMs: now, groupTexts: deps, broadcast: () => undefined });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const recipients = await loadRecipients(db, result.draft.id);
    const ours = recipients.filter((person: any) => ALL.includes(String(person.phone).replace(/\D/g, "").slice(-10)));
    expect(ours.map((person: any) => [person.name, person.note])).toEqual([["Dana Test", "Quoted $220"]]);
    const [[card]] = await pool.query("SELECT authorName, metadata FROM ops_chat_messages WHERE channel = 'money-desk' AND authorName = 'Rafael' ORDER BY id DESC LIMIT 1") as any;
    expect(JSON.parse(card.metadata)).toEqual({ groupText: { id: result.draft.id } });
    await vi.waitFor(() => expect(sent.some(line => line.includes("0411") && line.includes("$220"))).toBe(true), { timeout: 5000 });
    expect(sent.some(line => line.includes("0412"))).toBe(false);
    // Nobody gets a second cohort text today.
    const after = await loadCohorts(db, now);
    expect(after.store.sent[P.dana]).toBe(now);
    await expect(createCohortGroupText(db, "hot", { by: "Jo Park", nowMs: now })).rejects.toThrow(/Nobody on Hot quotes gets the text/);
  });

  it("Rafael: reads and fine-tunes on a teammate's message, but sends only when a person asked", async () => {
    const message = (authorRole: string, body: string) => ({ id: 77, channel: "money-desk", cleanerJobId: null, dmThread: null, authorName: authorRole === "agent" ? "Maya" : "Jo Park",
      authorRole, body, quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date(now) });
    const teammate = { name: "Rafael", channel: "money-desk", place: "the Money Desk board" };
    const asAgent = await createMayaTools(db, message("agent", "tidy the cooling list") as any, { nowMs: () => now, teammate } as any);
    const listed = await asAgent.run("money_cohorts", { cohort: "cooling" });
    expect((listed.output as any).everyone.some((person: any) => person.name === "Fay Example")).toBe(true);
    const tuned = await asAgent.run("money_cohort_change", { cohort: "cooling", text: "Hi {name}! Saturday openings for your {price} clean. Reply YES." });
    expect(tuned.action).toMatchObject({ ok: true });
    expect((await asAgent.run("money_cohort_send", { cohort: "cooling" })).action).toMatchObject({ ok: false });
    const [[before]] = await pool.query("SELECT COUNT(*) AS n FROM group_texts WHERE channel = 'money-desk'") as any;
    const asPerson = await createMayaTools(db, message("office", "send the cooling quotes") as any, { nowMs: () => now, teammate } as any);
    const sending = await asPerson.run("money_cohort_send", { cohort: "cooling" });
    expect(sending.action).toMatchObject({ ok: true, sent: expect.stringContaining("Saturday openings") });
    const [[after]] = await pool.query("SELECT COUNT(*) AS n FROM group_texts WHERE channel = 'money-desk'") as any;
    expect(Number(after.n)).toBe(Number(before.n) + 1);
  });

  it("posts Maya's one morning line once a day", async () => {
    const { people, store, texted } = await loadCohorts(db, now);
    const summaries = cohortSummaries(people, store, texted, now);
    expect(await postCohortMorningLine(db, summaries, today, () => undefined)).toEqual({ posted: true });
    expect(await postCohortMorningLine(db, summaries, today, () => undefined)).toEqual({ posted: false });
  });
});
