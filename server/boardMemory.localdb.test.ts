/**
 * Agent board memory on a real local TiDB (owner, 2026-12-27: "agent memory where threads aren't read and search is too
 * literal"). Invented data only; runs only against a 127.0.0.1 database (AGENT_PLANS_TEST_DB), skipped otherwise.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { recentBoardActivity, searchBoardHistory } from "./maya/boardMemory";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
const NOW = Date.now();

async function post(values: { author: string; role?: string; body: string; parent?: number | null; metadata?: unknown; channel?: string; minutesAgo?: number }) {
  const [result]: any = await pool.query(
    "INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, threadParentId, metadata, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [values.channel ?? "sales", values.author, values.role ?? "office", values.body, values.parent ?? null,
      values.metadata ? JSON.stringify(values.metadata) : null, new Date(NOW - (values.minutesAgo ?? 10) * 60_000)]);
  return Number(result.insertId);
}

run("board memory on a real local TiDB", () => {
  let parent = 0;
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 4, timezone: "Z" });
    db = drizzle(pool);
    await pool.query("DELETE FROM ops_chat_messages");
    parent = await post({ author: "Jo Park", body: "Card declined for Vinu Example, can someone handle it?", minutesAgo: 60 });
    await post({ author: "Bloom", role: "agent", body: "Here you go.", parent, minutesAgo: 50,
      metadata: { mayaActions: [{ tool: "make_proposal", ok: true, summary: "Made a proposal for Vinu Example" }] } });
    await post({ author: "Jo Park", body: "Thanks Bloom", parent, minutesAgo: 40 });
    await post({ author: "Robin Vale", body: "Lunch order is in", minutesAgo: 30 });
    await post({ author: "Robin Vale", body: "Private note", channel: "payments", minutesAgo: 20 });
  });
  afterAll(async () => { await pool?.query("DELETE FROM ops_chat_messages"); await pool?.end(); });

  it("recent activity includes the thread replies, which thread they are in, and what was done", async () => {
    const block = (await recentBoardActivity(db, { channel: "sales", place: "the Sales board", beforeId: 10_000_000, skipIds: [], nowMs: NOW }))!;
    expect(block).toContain('Bloom · in the thread "Card declined for Vinu Example, can someone handle it?": Here you go. · did: Made a proposal for Vinu Example');
    expect(block).toContain('Jo Park · in the thread "Card declined for Vinu Example, can someone handle it?": Thanks Bloom');
    expect(block).toContain("Robin Vale: Lunch order is in");
    expect(block).not.toContain("Private note");
  });

  it("finds the proposal from a loose question: any word, any case, plural, and what was done", async () => {
    const result = await searchBoardHistory(db, "sales", { query: "did bloom make proposals for vinu" }, NOW) as { results: string[] };
    expect(result.results[0]).toContain("Made a proposal for Vinu Example");
    expect(result.results.some((line) => line.includes("Card declined for Vinu Example"))).toBe(true);
    expect(result.results.some((line) => line.includes("Lunch order"))).toBe(false);
    const none = await searchBoardHistory(db, "sales", { query: "zebra" }, NOW) as { results: string[] };
    expect(none.results).toEqual([]);
  });
});
