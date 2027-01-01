// Waiting on reply (owner-approved 2026-12-25) on a real local throwaway TiDB (BOOKING_ACTIONS_TEST_DB on 127.0.0.1),
// invented people and 555 numbers only: the list read from saved conversations, Done / Not needed, and Maya's 9 AM line
// posted once a day. Skipped otherwise. Nothing is sent.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { dismissWaiting, listWaitingOnReply, postWaitingOnReplyMorningLine, DISMISSED_SETTING } from "./leads/waitingOnReply";
import { easternToMs } from "./leads/leadFollowUpRules";

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any;

const PHONES = ["+15555550191", "+15555550192", "+15555550193", "+15555550194"];
const KEYS = PHONES.map(phone => phone.slice(-10));
const now = Date.now();
// A question asked two days ago at 10 AM Eastern: well past 1 in-window hour.
const d = new Date(now - 2 * 86_400_000);
const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "numeric", day: "numeric" })
  .formatToParts(d).map(part => [part.type, part.value]));
const askedAt = easternToMs(Number(parts.year), Number(parts.month), Number(parts.day), 10);

async function addSession(phone: string, name: string, source: string, history: unknown[], optOut = 0) {
  await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, leadSource, smsOptOut, messageHistory) VALUES (?, ?, ?, ?, ?)",
    [phone, name, source, optOut, JSON.stringify(history)]);
}
async function cleanup() {
  await pool.query(`DELETE FROM conversation_sessions WHERE leadPhone IN (${PHONES.map(() => "?").join(",")})`, PHONES);
  await pool.query("DELETE FROM app_settings WHERE `key` = ?", [DISMISSED_SETTING]);
  await pool.query("DELETE FROM ops_chat_messages WHERE activeDedupKey LIKE 'waiting-on-reply:%'");
}

run("Waiting on reply on a real local database", () => {
  beforeAll(async () => {
    pool = mysql.createPool(url!);
    db = drizzle(pool);
    await cleanup();
    // Nova: asked on the customer line, no answer. Rosa: asked on Thumbtack, then answered. Kit: opted out.
    await addSession(PHONES[0], "Nova Test", "cs-inbound", [{ role: "assistant", content: "Which time works, 1-3 or 3-5?", ts: askedAt, senderName: "Instinct" }]);
    await addSession(PHONES[1], "Rosa Prueba", "thumbtack", [
      { role: "assistant", content: "How many bathrooms?", ts: askedAt, senderName: "Lena Staff" },
      { role: "user", content: "Two", ts: askedAt + 60_000 },
    ]);
    await addSession(PHONES[2], "Kit Noone", "widget", [{ role: "assistant", content: "Still interested?", ts: askedAt }], 1);
    // Ann: asked, no answer, but nothing in the conversation for 8 days: outside the 7-day look-back.
    await addSession(PHONES[3], "Ann Example", "widget", [{ role: "assistant", content: "Which day works?", ts: now - 8 * 86_400_000 }]);
    await pool.query("UPDATE conversation_sessions SET updatedAt = ? WHERE leadPhone = ?", [new Date(now - 8 * 86_400_000), PHONES[3]]);
  });
  afterAll(async () => {
    await cleanup();
    await pool?.end();
  });

  const mine = async () => (await listWaitingOnReply(db, now)).filter(row => KEYS.includes(row.phoneKey));

  it("lists only the customer who hasn't answered (not one quiet for over 7 days)", async () => {
    const rows = await mine();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ leadName: "Nova Test", line: "Customer line", askedBy: "Instinct", question: "Which time works, 1-3 or 3-5?", askedAtMs: askedAt });
  });

  it("Maya's line is posted once a day", async () => {
    const posts: string[] = [];
    const first = await postWaitingOnReplyMorningLine(db, now, (event) => posts.push(event));
    const second = await postWaitingOnReplyMorningLine(db, now, (event) => posts.push(event));
    expect(first.posted).toBe(true);
    expect(second.posted).toBe(false);
    expect(posts).toEqual(["new_message"]);
    const [rows] = await pool.query("SELECT channel, authorName, authorRole, body FROM ops_chat_messages WHERE activeDedupKey LIKE 'waiting-on-reply:%'");
    expect(rows).toHaveLength(1);
    expect((rows as any[])[0]).toMatchObject({ channel: "command", authorName: "LeadFlow", authorRole: "agent" });
    expect((rows as any[])[0].body).toMatch(/haven't answered us\. Oldest: \d+ days?\.|hasn't answered us\. Oldest: \d+ days?\./);
  });

  it("Done takes the row off and keeps other settings untouched; a new question brings it back", async () => {
    await dismissWaiting(db, PHONES[0], askedAt, now);
    expect(await mine()).toEqual([]);
    await dismissWaiting(db, PHONES[0], askedAt, now); // twice is fine
    const [saved] = await pool.query("SELECT value FROM app_settings WHERE `key` = ?", [DISMISSED_SETTING]);
    expect((saved as any[])).toHaveLength(1);
    await pool.query("UPDATE conversation_sessions SET messageHistory = ? WHERE leadPhone = ?", [JSON.stringify([
      { role: "assistant", content: "Which time works, 1-3 or 3-5?", ts: askedAt, senderName: "Instinct" },
      { role: "user", content: "3-5", ts: askedAt + 3_600_000 },
      { role: "assistant", content: "Should we bring a ladder?", ts: askedAt + 7_200_000, senderName: "Lena Staff" },
    ]), PHONES[0]]);
    const rows = await mine();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ question: "Should we bring a ladder?", askedBy: "Lena Staff" });
  });
});
