// No staff reply in 15 minutes, on a REAL local throwaway TiDB (invented data). Instinct's reply is a fake that records what it
// was given; one test runs the real reply checks (with a fake claim) to prove the text would be answered. Nothing is sent.
// Runs only when ETA_TEST_DB points at 127.0.0.1; skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { sql } from "drizzle-orm";
import type { CustomerSmsInput } from "./claudeCustomerSms";

const url = process.env.ETA_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any;
let seq = 0;
const MIN = 60_000;
const T0 = Date.now() - 60 * MIN; // the staff text
const rows = async (query: string, params: unknown[] = []) => (await pool.query(query, params))[0] as any[];

/** A customer Carolann texted at T0; the customer texts back `customerAfterMin` minutes later (unless null). */
async function conversation(opts: { customerAfterMin?: number | null; staffAfterCustomer?: boolean; source?: "leadflow" | "button" } = {}) {
  const n = ++seq, phone = `+1302555${String(7000 + n).padStart(4, "0")}`, msgId = `IN-NSR-${T0}-${n}`;
  const customerAt = opts.customerAfterMin === null ? null : T0 + (opts.customerAfterMin ?? 1) * MIN;
  const history: any[] = [{ role: "user", content: "Ty. And how can I add a tip?", ts: T0 - MIN, opMsgId: `${msgId}-a`, receivingPhoneNumberId: "PN-cs" },
    { role: "assistant", content: "Please let us know the amount.", ts: T0, sentBy: "Carolann" }];
  if (customerAt !== null) history.push({ role: "user", content: "Thanks. Please add $50.", ts: customerAt, opMsgId: msgId, receivingPhoneNumberId: "PN-cs" });
  if (opts.staffAfterCustomer) history.push({ role: "assistant", content: "Added, thank you!", ts: customerAt! + 2 * MIN, sentBy: "Carolann" });
  const [session] = await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory, lastInboundPhoneNumberId) VALUES (?, 'Nicole Example', ?, 'PN-cs')",
    [phone, JSON.stringify(history)]) as any;
  const { pauseInstinct } = await import("./conversationPause");
  const staffAt = opts.staffAfterCustomer ? customerAt! + 2 * MIN : T0;
  await pauseInstinct(db, { phone, source: opts.source ?? "leadflow", byName: "Carolann", at: staffAt }, staffAt);
  return { phone, sessionId: Number(session.insertId), msgId, customerAt };
}
const pauseRow = async (phone: string) => (await rows("SELECT pausedUntilMs, resumedAtMs, resumedByName FROM instinct_conversation_pauses WHERE phone = ?", [phone]))[0];

run("no staff reply in 15 minutes: real local TiDB", { timeout: 30_000 }, () => {
  const dispatched: CustomerSmsInput[] = [];
  const dispatch = async (input: CustomerSmsInput) => { dispatched.push(input); return { outcome: "accepted" }; };
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 4 });
    db = drizzle(pool);
    await pool.query(readFileSync(new URL("../versioned-migrations/0085_create_instinct_conversation_pauses.sql", import.meta.url), "utf8").replace(/--.*$/gm, ""));
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(() => { dispatched.length = 0; vi.spyOn(console, "log").mockImplementation(() => {}); });

  it("14 minutes: nothing. 15 minutes: AI back on, Instinct answers the latest text once", async () => {
    const { runStaffNoReplyFollowUps, NO_STAFF_REPLY_RESUMED_BY } = await import("./staffNoReply");
    const c = await conversation({ customerAfterMin: 1 });
    await runStaffNoReplyFollowUps(db, { now: () => c.customerAt! + 14 * MIN, dispatch });
    expect(dispatched).toEqual([]);
    expect(Number((await pauseRow(c.phone)).pausedUntilMs)).toBeGreaterThan(c.customerAt! + 14 * MIN);

    const at15 = c.customerAt! + 15 * MIN;
    await runStaffNoReplyFollowUps(db, { now: () => at15, dispatch });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(dispatched).toEqual([{ sessionId: c.sessionId, providerMessageId: c.msgId, fromPhone: c.phone, receivingPhoneNumberId: "PN-cs",
      inboundText: "Thanks. Please add $50.", createdAt: new Date(c.customerAt!).toISOString(), receivedAt: at15, isCleaner: false, direction: "incoming" }]);
    const row = await pauseRow(c.phone);
    expect([Number(row.pausedUntilMs), Number(row.resumedAtMs), row.resumedByName]).toEqual([at15, at15, NO_STAFF_REPLY_RESUMED_BY]);
    const { isInstinctPausedSafely } = await import("./conversationPause");
    expect(await isInstinctPausedSafely(db, c.phone, at15 + 1)).toBe(false);

    // The next runs find nothing to do: one answer only.
    await runStaffNoReplyFollowUps(db, { now: () => at15 + 2 * MIN, dispatch });
    await runStaffNoReplyFollowUps(db, { now: () => at15 + 4 * MIN, dispatch });
    expect(dispatched).toHaveLength(1);
  });

  it("staff replied within the 15 minutes, Pause AI was pressed, or the customer never texted back: nothing happens", async () => {
    const { runStaffNoReplyFollowUps } = await import("./staffNoReply");
    const replied = await conversation({ customerAfterMin: 1, staffAfterCustomer: true });
    const button = await conversation({ customerAfterMin: 1, source: "button" });
    const silent = await conversation({ customerAfterMin: null });
    for (const minutes of [16, 30, 90]) await runStaffNoReplyFollowUps(db, { now: () => T0 + minutes * MIN, dispatch });
    expect(dispatched.filter(input => [replied.phone, button.phone, silent.phone].includes(input.fromPhone))).toEqual([]);
    for (const c of [replied, button, silent]) expect((await pauseRow(c.phone)).resumedAtMs).toBeNull();
  });

  it("a staff text after the check read the pause wins: the AI stays paused", async () => {
    const { runStaffNoReplyFollowUps } = await import("./staffNoReply");
    const c = await conversation({ customerAfterMin: 1 });
    const at = c.customerAt! + 20 * MIN;
    // Simulate Carolann texting at the same moment: the pause the check saw is replaced before it turns the AI on.
    const racing = { execute: async (query: any) => {
      const result = await db.execute(query);
      const chunks: unknown[] = query?.queryChunks ?? [];
      const text = chunks.map((chunk: any) => Array.isArray(chunk?.value) ? chunk.value.join("") : "").join("");
      if (text.includes("SELECT id, messageHistory") && chunks.includes(c.phone)) {
        const { pauseInstinct } = await import("./conversationPause");
        await pauseInstinct(db, { phone: c.phone, source: "leadflow", byName: "Carolann", at }, at);
      }
      return result;
    } };
    expect(await runStaffNoReplyFollowUps(racing, { now: () => at, dispatch })).toMatchObject({ resumed: 0 });
    expect(dispatched.filter(input => input.fromPhone === c.phone)).toEqual([]);
    expect((await pauseRow(c.phone)).resumedAtMs).toBeNull();
  });

  it("the text it hands over passes Instinct's real reply checks (latest turn, same line, same customer)", async () => {
    const { runStaffNoReplyFollowUps } = await import("./staffNoReply");
    const { createClaudeCustomerSmsService } = await import("./claudeCustomerSms");
    const { createAlternativeSessionReader } = await import("./claudeSmsAlternativeSessionRead");
    const c = await conversation({ customerAfterMin: 2 });
    await runStaffNoReplyFollowUps(db, { now: () => c.customerAt! + 15 * MIN, dispatch });
    const input = dispatched.find(item => item.fromPhone === c.phone)!;
    const reader = createAlternativeSessionReader({ getDatabase: async () => db });
    const claimed: string[] = [];
    const service = createClaudeCustomerSmsService({
      config: () => ({ startAt: T0 - 24 * 60 * MIN, allowedPhone: "", testCustomerOverride: false, scope: "all_customers" }),
      readSession: async id => {
        const context = await reader(id);
        if (!context) return null;
        const [row] = (await db.execute(sql`SELECT leadSource, smsOptOut, csQueue FROM conversation_sessions WHERE id = ${id}`))[0];
        return { ...context, leadSource: row.leadSource, smsOptOut: row.smsOptOut, csQueue: row.csQueue } as any;
      },
      readReceivingLine: async () => "+13025559999",
      // Already claimed: the run stops right after every check passed, before any AI or text.
      store: { claim: async (binding: any) => { claimed.push(binding.providerMessageId); return null; } } as any,
      generate: async () => { throw new Error("not reached"); },
      send: async () => { throw new Error("not reached"); },
    } as any);
    expect(await service(input)).toEqual({ outcome: "duplicate" });
    expect(claimed).toEqual([c.msgId]);
  });
});
