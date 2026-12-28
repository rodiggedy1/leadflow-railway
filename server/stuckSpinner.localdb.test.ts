// Stuck "On it…" (owner, 2026-12-28, approved): a teammate's "On it…" cut off by a restart is finished by the minute check
// after 15 minutes, never started again. On a REAL local TiDB only (AGENT_PLANS_TEST_DB at 127.0.0.1); no AI, nothing sent.
// Invented names.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { opsChatMessages } from "../drizzle/schema";
import { finishStuckClaims, followThroughNewCards, FOLLOW_THROUGH_STUCK_TEXT, type FollowThroughDeps } from "./maya/followThrough";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
const NOW = Date.now();
const broadcast = vi.fn();

async function insert(values: Record<string, unknown>): Promise<number> {
  const [result]: any = await db.insert(opsChatMessages).values({ channel: "command", ...values } as any);
  return Number(result.insertId);
}
async function card(): Promise<number> {
  return insert({ authorName: "System", authorRole: "system", body: "Cancel Pat Lee's cleaning", quickAction: "claude_customer_task", createdAt: new Date(NOW - 60 * 60_000) });
}
async function onIt(cardId: number, ageMs: number, state = "working"): Promise<number> {
  return insert({ authorName: "Maya", authorRole: "agent", body: "On it…", threadParentId: cardId, activeDedupKey: `follow:${cardId}`, createdAt: new Date(NOW - ageMs),
    metadata: JSON.stringify({ agentFollowThrough: { cardId, triggerId: cardId, state, at: NOW - ageMs } }) });
}
async function row(id: number): Promise<any> {
  const [rows]: any = await pool.query("SELECT * FROM ops_chat_messages WHERE id = ?", [id]);
  return rows[0];
}

run("stuck \"On it…\" on a real local TiDB", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 4, timezone: "Z" });
    db = drizzle(pool);
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => { await pool.query("DELETE FROM ops_chat_messages"); broadcast.mockClear(); });

  it("an \"On it…\" still working after 15 minutes is finished as couldn't finish; the card's screen refreshes", async () => {
    const id = await card();
    const reply = await onIt(id, 40 * 60_000);
    expect(await finishStuckClaims(db, NOW, { broadcast })).toBe(1);
    const saved = await row(reply);
    expect(saved.body).toBe(FOLLOW_THROUGH_STUCK_TEXT);
    expect(JSON.parse(saved.metadata).agentFollowThrough).toMatchObject({ cardId: id, triggerId: id, state: "failed" });
    // The card's key stays, so the card is never picked up a second time.
    expect(saved.activeDedupKey).toBe(`follow:${id}`);
    expect(broadcast).toHaveBeenCalledWith("new_message", { channel: "command", threadParentId: id });
    // Once only.
    expect(await finishStuckClaims(db, NOW, { broadcast })).toBe(0);
  });

  it("a new \"On it…\" (under 15 minutes), a finished one, and a card this server is still working on are left alone", async () => {
    const fresh = await card();
    const freshReply = await onIt(fresh, 5 * 60_000);
    const done = await card();
    const doneReply = await onIt(done, 40 * 60_000, "handled");
    const busy = await card();
    const busyReply = await onIt(busy, 40 * 60_000);
    expect(await finishStuckClaims(db, NOW, { broadcast }, new Set([busy]))).toBe(0);
    expect((await row(freshReply)).body).toBe("On it…");
    expect(JSON.parse((await row(freshReply)).metadata).agentFollowThrough.state).toBe("working");
    expect(JSON.parse((await row(doneReply)).metadata).agentFollowThrough.state).toBe("handled");
    expect(JSON.parse((await row(busyReply)).metadata).agentFollowThrough.state).toBe("working");
    expect(broadcast).not.toHaveBeenCalled();
  });

  it("the every-minute check finishes them even with the switch off, and starts no AI work", async () => {
    const id = await card();
    const reply = await onIt(id, 40 * 60_000);
    const client = vi.fn();
    const deps = { switchOn: async () => false, client, broadcast } as unknown as FollowThroughDeps;
    expect(await followThroughNewCards(db, deps, NOW)).toBe(0);
    expect(JSON.parse((await row(reply)).metadata).agentFollowThrough.state).toBe("failed");
    expect(client).not.toHaveBeenCalled();
  });
});
