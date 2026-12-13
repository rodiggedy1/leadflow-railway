// "Lost" button + Undo on a REAL local TiDB (invented people and 555 phone numbers only).
// Runs only when LEAD_CALLS_TEST_DB points at a local throwaway database (mysql://root@127.0.0.1:<port>/<db>) that already
// has the base schema (conversation_sessions).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { markLeadLost, undoLeadLost } from "./leadLostStore";

const url = process.env.LEAD_CALLS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;

async function session(name: string, phone: string, extra: Record<string, unknown> = {}): Promise<number> {
  const row = { leadName: name, leadPhone: phone, stage: "QUOTE_SENT", messageHistory: "[]", leadSource: "form", ...extra };
  const columns = Object.keys(row);
  const [result] = await pool.query(`INSERT INTO conversation_sessions (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, Object.values(row)) as any;
  return Number(result.insertId);
}
async function state(id: number) {
  const [rows] = await pool.query("SELECT stage, aiMode, isBooked, lostReason, leadName, leadPhone, messageHistory FROM conversation_sessions WHERE id = ?", [id]) as any;
  return rows[0];
}

run("Lost button and Undo on a real local TiDB", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 4 });
    db = drizzle(pool);
    await pool.query("DELETE FROM conversation_sessions WHERE leadPhone LIKE '+1215555%'");
  });
  afterAll(async () => {
    await pool.query("DELETE FROM conversation_sessions WHERE leadPhone LIKE '+1215555%'");
    await pool.end();
  });

  it("marks a lead lost exactly like leads.markAsLost, and Undo puts every value back", async () => {
    const id = await session("Lena Test", "+12155550301", { stage: "FOLLOW_UP_SCHEDULED", aiMode: 1, lostReason: null });
    const other = await session("Other Test", "+12155550302", { aiMode: 1 });
    const before = await state(id);
    const marked = await markLeadLost(db, { sessionId: id, reason: "price" });
    expect(marked).toEqual({ previous: { stage: "FOLLOW_UP_SCHEDULED", aiMode: 1, isBooked: 0, lostReason: null }, alreadyLost: false, leadName: "Lena Test" });
    expect(await state(id)).toMatchObject({ stage: "LOST", aiMode: 0, isBooked: 0, lostReason: "price", leadName: "Lena Test", leadPhone: "+12155550301", messageHistory: "[]" });
    expect(await state(other)).toMatchObject({ stage: "QUOTE_SENT", aiMode: 1, lostReason: null }); // nobody else is touched

    expect(await undoLeadLost(db, { sessionId: id, previous: marked.previous! })).toEqual({ restored: true });
    expect(await state(id)).toEqual(before);
  });

  it("Undo leaves the lead alone when someone changed it after it was marked lost", async () => {
    const id = await session("Mark Test", "+12155550303");
    const marked = await markLeadLost(db, { sessionId: id, reason: "competitor" });
    await pool.query("UPDATE conversation_sessions SET stage = 'BOOKED', isBooked = 1 WHERE id = ?", [id]);
    expect(await undoLeadLost(db, { sessionId: id, previous: marked.previous! })).toEqual({ restored: false });
    expect(await state(id)).toMatchObject({ stage: "BOOKED", isBooked: 1 });
  });

  it("a lead that was already lost gets the new reason and no Undo; unknown leads and bad Undo values are refused", async () => {
    const id = await session("Nia Test", "+12155550304", { stage: "LOST", lostReason: "timing" });
    expect(await markLeadLost(db, { sessionId: id, reason: "other" })).toMatchObject({ previous: null, alreadyLost: true });
    expect(await state(id)).toMatchObject({ stage: "LOST", lostReason: "other" });
    await expect(markLeadLost(db, { sessionId: 999_999_999, reason: "other" })).rejects.toThrow(/not found/);
    await expect(undoLeadLost(db, { sessionId: id, previous: { stage: "NOT_A_STAGE", aiMode: 0, isBooked: 0, lostReason: null } })).rejects.toThrow(/nothing to undo/);
    expect(await state(id)).toMatchObject({ stage: "LOST", lostReason: "other" });
  });
});
