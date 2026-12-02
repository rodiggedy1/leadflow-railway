// Owner-approved 2026-12-02: a quote that can't be saved is undone to a savepoint and left out, while the rest of the reply's
// save (the task, the reply) continues in the same transaction. Proven on a REAL local throwaway TiDB (BOOKING_ACTIONS_TEST_DB
// on 127.0.0.1); skipped otherwise. Invented rows only.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { sql } from "drizzle-orm";
import { opsChatMessages } from "../../drizzle/schema";

const url = process.env.BOOKING_ACTIONS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any;
const row = (body: string) => ({ channel: "savepoint_test", authorName: "Test", authorRole: "system", body, cardStatus: "active", lastActivityAt: Date.now() });

run("quote savepoint on a real local TiDB", () => {
  beforeAll(async () => { pool = mysql.createPool({ uri: url! }); db = drizzle(pool); await pool.query("DELETE FROM ops_chat_messages WHERE channel = 'savepoint_test'"); });
  afterAll(async () => { await pool.query("DELETE FROM ops_chat_messages WHERE channel = 'savepoint_test'"); await pool?.end(); });

  it("a failure inside the nested save undoes only its own writes; the outer save commits", async () => {
    await db.transaction(async (tx: any) => {
      await tx.insert(opsChatMessages).values(row("task before the quote"));
      await expect(tx.transaction(async (inner: any) => {
        await inner.insert(opsChatMessages).values(row("half-saved quote"));
        throw new Error("SMS_QUOTE_STATE_CONFLICT");
      })).rejects.toThrow("SMS_QUOTE_STATE_CONFLICT");
      await tx.insert(opsChatMessages).values(row("reply saved after"));
    });
    const bodies = ((await db.execute(sql`SELECT body FROM ops_chat_messages WHERE channel = 'savepoint_test' ORDER BY id`)) as any)[0].map((r: any) => r.body);
    expect(bodies).toEqual(["task before the quote", "reply saved after"]);
  });
});
