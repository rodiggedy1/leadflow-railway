// "Follow-ups right now" on a REAL local TiDB (invented people, 555 numbers). Proves the card's reader only reads: every
// statement it sends is recorded and must be a SELECT. Runs only when LEAD_CALLS_TEST_DB points at a local throwaway
// database (mysql://root@127.0.0.1:<port>/<db>) that already has the base schema plus tables 0086 and 0087.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { easternToMs } from "./leadFollowUpRules";
import { readFollowUpBoard } from "./followUpBoard";

const url = process.env.LEAD_CALLS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
const et = (day: number, hour: number, minute = 0) => easternToMs(2026, 12, day, hour, minute); // Tue Dec 8 2026 …
const NOW = et(9, 13);
let pool: mysql.Pool;
const statements: string[] = [];

/** The pool as drizzle sees it, recording every statement sent. */
function recording(target: mysql.Pool): mysql.Pool {
  return new Proxy(target, {
    get(obj, prop, receiver) {
      const value = Reflect.get(obj, prop, receiver);
      if ((prop === "query" || prop === "execute") && typeof value === "function") {
        return (...args: any[]) => {
          const first = args[0];
          statements.push(String(typeof first === "string" ? first : first?.sql ?? ""));
          return value.apply(obj, args);
        };
      }
      return typeof value === "function" ? value.bind(obj) : value;
    },
  });
}
async function lead(name: string, phone: string, createdAtMs: number, history: Array<{ role: string; ts: number; content: string }> = []): Promise<number> {
  const row = { leadName: name, leadPhone: phone, stage: "QUOTE_SENT", messageHistory: JSON.stringify(history), leadSource: "form", serviceType: "Deep Cleaning",
    createdAt: new Date(createdAtMs), updatedAt: new Date(createdAtMs) };
  const columns = Object.keys(row);
  const [result] = await pool.query(`INSERT INTO conversation_sessions (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, Object.values(row)) as any;
  return Number(result.insertId);
}
async function cleanup() {
  await pool.query("DELETE FROM conversation_sessions WHERE leadPhone LIKE '+1215555030%'");
  await pool.query("DELETE FROM lead_call_attempts WHERE leadPhone LIKE '215555030%'");
  await pool.query("DELETE FROM lead_followup_texts WHERE leadPhone LIKE '215555030%'");
}

run("follow-ups card on a real local TiDB (read only)", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 4 });
    await cleanup();
    // Never replied: came in at 12:00, an unanswered call at 12:30 → Text 1 is due.
    const never = await lead("Nova Test", "+12155550301", et(9, 12));
    await pool.query(`INSERT INTO lead_call_attempts (callKey, source, sessionId, leadPhone, direction, startedAtMs, outcome, createdAtMs, updatedAtMs)
      VALUES ('quo:fu-test-1', 'quo', ?, '2155550301', 'outgoing', ?, 'no_answer', ?, ?)`, [never, et(9, 12, 30), et(9, 12, 30), et(9, 12, 30)]);
    // Came back: Text 2 went out at 10:30 today, then the customer replied at 11:15.
    const back = await lead("Remy Test", "+12155550302", et(8, 15), [
      { role: "assistant", ts: et(9, 10, 30), content: "Morning Remy! Madison again." },
      { role: "user", ts: et(9, 11, 15), content: "Yes, does Friday work?" },
    ]);
    await pool.query(`INSERT INTO lead_followup_texts (leadPhone, sessionId, planStartMs, step, status, sentAtMs, createdAtMs, updatedAtMs)
      VALUES ('2155550302', ?, ?, 't2', 'sent', ?, ?, ?)`, [back, et(8, 15), et(9, 10, 30), et(9, 10, 30), et(9, 10, 30)]);
  });
  afterAll(async () => {
    await cleanup();
    await pool.end();
  });

  it("shows who is next and who came back, and sends nothing but SELECTs", async () => {
    statements.length = 0;
    const board = await readFollowUpBoard(drizzle(recording(pool)) as any, NOW);
    const mine = board.people.filter(p => p.phone.startsWith("215555030"));
    expect(mine.find(p => p.phone === "2155550301")).toMatchObject({ plan: "never", nextLabel: "Text 1 of 4", column: "hour", name: "Nova Test" });
    expect(mine.find(p => p.phone === "2155550301")!.nextBody).toMatch(/^Hi Nova! 👋 Madison from Maids in Black\./);
    expect(mine.find(p => p.phone === "2155550302")).toMatchObject({ column: "back", nextLabel: "Replied", nextAtMs: et(9, 11, 15) });
    expect(mine.find(p => p.phone === "2155550302")!.detail.reply).toBe("Yes, does Friday work?");
    expect(board.modes).toEqual({ texts: "off", conversations: "off" });
    expect(statements.length).toBeGreaterThan(3);
    for (const statement of statements) expect(statement.trim()).toMatch(/^(select|SELECT|\(select)/);
  });

  it("left the database exactly as it was", async () => {
    const [texts] = await pool.query("SELECT COUNT(*) n FROM lead_followup_texts WHERE leadPhone LIKE '215555030%'") as any;
    const [settings] = await pool.query("SELECT COUNT(*) n FROM app_settings WHERE `key` LIKE 'leadFollowUp%' OR `key` LIKE 'conversationFollowUps%'") as any;
    expect(Number(texts[0].n)).toBe(1);
    expect(Number(settings[0].n)).toBe(0);
  });
});
