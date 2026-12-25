// Lead side panel on a REAL local TiDB (invented people, 555 numbers). Proves the reader finds the lead's texts, Quo calls
// and Madison calls, and only reads: every statement it sends is recorded and must be a SELECT. Runs only when
// LEAD_CALLS_TEST_DB points at a local throwaway database (mysql://root@127.0.0.1:<port>/<db>) with the base schema plus 0086.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { easternToMs } from "./leadFollowUpRules";
import { readLeadHistory } from "./leadHistory";

const url = process.env.LEAD_CALLS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
const et = (day: number, hour: number, minute = 0) => easternToMs(2026, 12, day, hour, minute);
const NOW = et(9, 13);
let pool: mysql.Pool;
let sessionId = 0;
const statements: string[] = [];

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
async function counts() {
  const [[a]] = await pool.query("SELECT COUNT(*) n FROM conversation_sessions WHERE leadPhone LIKE '+1215555060%'") as any;
  const [[b]] = await pool.query("SELECT COUNT(*) n FROM lead_call_attempts WHERE leadPhone LIKE '215555060%'") as any;
  const [[c]] = await pool.query("SELECT COUNT(*) n FROM voice_calls WHERE callerPhone LIKE '+1215555060%'") as any;
  return [Number(a.n), Number(b.n), Number(c.n)];
}
async function cleanup() {
  await pool.query("DELETE FROM conversation_sessions WHERE leadPhone LIKE '+1215555060%'");
  await pool.query("DELETE FROM lead_call_attempts WHERE leadPhone LIKE '215555060%'");
  await pool.query("DELETE FROM voice_calls WHERE callerPhone LIKE '+1215555060%'");
}

run("lead side panel on a real local TiDB (read only)", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 4 });
    await cleanup();
    const history = [
      { role: "user", ts: et(9, 9), content: "Hi, how much for a deep clean?" },
      { role: "assistant", ts: et(9, 9, 2), content: "Hi Nova! It's $289.", senderName: "Madison" },
      { role: "note", ts: et(9, 9, 3), content: "staff note" },
    ];
    const row = { leadName: "Nova Test", leadPhone: "+12155550601", stage: "QUOTE_SENT", messageHistory: JSON.stringify(history), leadSource: "form",
      createdAt: new Date(et(9, 9)), updatedAt: new Date(et(9, 9)) };
    const columns = Object.keys(row);
    const [result] = await pool.query(`INSERT INTO conversation_sessions (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, Object.values(row)) as any;
    sessionId = Number(result.insertId);
    await pool.query(`INSERT INTO lead_call_attempts (callKey, source, sessionId, leadPhone, direction, agentName, startedAtMs, durationSec, outcome, result, resultNote, createdAtMs, updatedAtMs)
      VALUES ('quo:lh-test-1', 'quo', ?, '2155550601', 'outgoing', 'Pat Staff', ?, 185, 'answered', 'talked', 'Wants Friday', ?, ?)`, [sessionId, et(9, 11), et(9, 11), et(9, 11)]);
    await pool.query(`INSERT INTO voice_calls (vapiCallId, sessionId, callerPhone, durationSeconds, summary, outcome, createdAt)
      VALUES ('lh-test-vapi-1', NULL, '+12155550601', 240, 'Caller asked about a deep clean.', 'quote_given', ?)`, [new Date(et(8, 16))]);
  });
  afterAll(async () => {
    await cleanup();
    await pool.end();
  });

  it("lists the texts and both kinds of calls, newest first, with SELECTs only", async () => {
    const before = await counts();
    statements.length = 0;
    const view = await readLeadHistory(drizzle(recording(pool)) as any, { sessionId, phone: null }, NOW);
    expect(view.name).toBe("Nova Test");
    expect(view.items.map(item => item.kind === "text" ? `${item.from}: ${item.body}` : `${item.via} ${item.outcome}`)).toEqual([
      "quo answered", "us: Hi Nova! It's $289.", "them: Hi, how much for a deep clean?", "madison quote_given",
    ]);
    expect(view.items[0]).toMatchObject({ by: "Pat Staff", result: "talked", note: "Wants Friday", durationSec: 185 });
    expect(view.items[3]).toMatchObject({ summary: "Caller asked about a deep clean.", durationSec: 240 });
    // By phone alone it finds the same lead.
    const byPhone = await readLeadHistory(drizzle(recording(pool)) as any, { sessionId: null, phone: "(215) 555-0601" }, NOW);
    expect(byPhone.counts).toEqual({ texts: 2, calls: 2 });
    expect(statements.length).toBeGreaterThan(4);
    for (const statement of statements) expect(statement.trim()).toMatch(/^(select|SELECT|\(select)/);
    expect(await counts()).toEqual(before);
  });
});
