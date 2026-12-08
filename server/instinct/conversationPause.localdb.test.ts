// instinct_conversation_pauses on a REAL local TiDB (fictional phones only). Runs only when INSTINCT_PAUSE_TEST_DB points at a
// local throwaway database (mysql://root@127.0.0.1:<port>/<db>); the test creates the table from migration 0085 itself.
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { INSTINCT_PAUSE_MS, pauseInstinct, readInstinctPause, resumeInstinct } from "./conversationPause";

const url = process.env.INSTINCT_PAUSE_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
const H = 3_600_000, T = Date.parse("2026-12-02T15:00:00Z");

run("instinct_conversation_pauses on a real local TiDB", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 8 });
    db = drizzle(pool);
    await pool.query("DROP TABLE IF EXISTS instinct_conversation_pauses");
    const ddl = readFileSync("server/versioned-migrations/0085_create_instinct_conversation_pauses.sql", "utf8");
    await pool.query(ddl);
    await pool.query(ddl); // replay is harmless (IF NOT EXISTS)
  });
  afterAll(async () => { await pool.end(); });

  it("pauses for 3 hours; a later staff text extends it; an older one never shortens it", async () => {
    const phone = "+13025550101";
    expect(await pauseInstinct(db, { phone, source: "leadflow", byName: "Maria", byAgentId: 3, at: T }, T)).toBe(true);
    let s = await readInstinctPause(db, "(302) 555-0101", T + 1);
    expect(s).toMatchObject({ paused: true, pausedAtMs: T, pausedUntilMs: T + INSTINCT_PAUSE_MS, source: "leadflow", byName: "Maria" });
    await pauseInstinct(db, { phone, source: "leadflow", byName: "Ana", at: T + H }, T + H);
    s = await readInstinctPause(db, phone, T + H);
    expect(s).toMatchObject({ pausedAtMs: T + H, pausedUntilMs: T + H + INSTINCT_PAUSE_MS, source: "leadflow", byName: "Ana" });
    await pauseInstinct(db, { phone, source: "leadflow", byName: "Late sync", at: T + 30 * 60_000 }, T + H + 1); // older text arrives late
    s = await readInstinctPause(db, phone, T + H + 1);
    expect(s).toMatchObject({ pausedAtMs: T + H, pausedUntilMs: T + H + INSTINCT_PAUSE_MS, source: "leadflow", byName: "Ana" });
    expect((await readInstinctPause(db, phone, T + H + INSTINCT_PAUSE_MS)).paused).toBe(false); // ends by itself
  });

  it("Turn AI back on ends it now; an older staff text can't re-pause; a new staff text or the button can", async () => {
    const phone = "+13025550102";
    await pauseInstinct(db, { phone, source: "leadflow", byName: "Maria", at: T }, T);
    await resumeInstinct(db, { phone, byName: "Rohan" }, T + 10 * 60_000);
    let s = await readInstinctPause(db, phone, T + 10 * 60_000);
    expect(s).toMatchObject({ paused: false, pausedUntilMs: T + 10 * 60_000, resumedAtMs: T + 10 * 60_000, resumedByName: "Rohan" });
    await pauseInstinct(db, { phone, source: "leadflow", byName: "Ana", at: T + 5 * 60_000 }, T + 11 * 60_000); // sent before the hand-back
    expect((await readInstinctPause(db, phone, T + 11 * 60_000)).paused).toBe(false);
    await pauseInstinct(db, { phone, source: "leadflow", byName: "Ana", at: T + 20 * 60_000 }, T + 20 * 60_000); // sent after it
    s = await readInstinctPause(db, phone, T + 20 * 60_000);
    expect(s).toMatchObject({ paused: true, pausedAtMs: T + 20 * 60_000, pausedUntilMs: T + 20 * 60_000 + INSTINCT_PAUSE_MS, byName: "Ana" });
    await resumeInstinct(db, { phone, byName: "Rohan" }, T + 30 * 60_000);
    await pauseInstinct(db, { phone, source: "button", byName: "Maria" }, T + 40 * 60_000);
    expect(await readInstinctPause(db, phone, T + 40 * 60_000)).toMatchObject({ paused: true, source: "button", byName: "Maria" });
  });

  it("a staff text typed in the Quo app is stored and read back as source quo, with no table change (owner, 2026-12-08)", async () => {
    const phone = "+13025550109";
    expect(await pauseInstinct(db, { phone, source: "quo", byName: "Rizalina", at: T }, T)).toBe(true);
    expect(await readInstinctPause(db, phone, T + 1)).toMatchObject({ paused: true, source: "quo", byName: "Rizalina", pausedUntilMs: T + INSTINCT_PAUSE_MS });
  });

  it("many staff texts at the same moment leave one row with the latest pause; other customers are separate", async () => {
    const phone = "+13025550103";
    await Promise.all(Array.from({ length: 12 }, (_, i) => pauseInstinct(db, { phone, source: "leadflow", byName: `S${i}`, at: T + i * 1000 }, T + 20_000)));
    const [rows] = await pool.query("SELECT COUNT(*) AS n, MAX(pausedUntilMs) AS latestUntil FROM instinct_conversation_pauses WHERE phone = ?", [phone]) as any;
    expect(Number(rows[0].n)).toBe(1);
    expect(Number(rows[0].latestUntil)).toBe(T + 11_000 + INSTINCT_PAUSE_MS);
    expect((await readInstinctPause(db, "+13025550199", T)).paused).toBe(false);
  });
});
