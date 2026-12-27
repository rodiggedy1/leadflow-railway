// One task per person (owner, 2026-12-19), on a REAL local throwaway TiDB: simultaneous texts and staff clicks never make a
// second open card for the same person and never lose each other's steps. Invented data only; nothing is sent, no AI is called.
// Runs only when ETA_TEST_DB points at 127.0.0.1; skipped otherwise.
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

vi.mock("../db", async importOriginal => ({ ...(await importOriginal<object>()), getDb: async () => (globalThis as any).__oneTaskDb }));
vi.mock("../sseBroadcast", () => ({ broadcastOpsUpdate: () => {} }));

const url = process.env.ETA_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any;
let seq = 0;
const rows = async (query: string, params: unknown[] = []) => (await pool.query(query, params))[0] as any[];
const insert = async (query: string, params: unknown[]) => Number(((await pool.query(query, params))[0] as any).insertId);
const staff = { id: "17", name: "Sam Example" };

async function person() {
  const n = ++seq, phone = `+1302557${String(1000 + n).padStart(4, "0")}`;
  const sessionId = await insert(`INSERT INTO conversation_sessions (leadPhone, messageHistory, lastInboundPhoneNumberId, smsOptOut, messageCount)
    VALUES (?, '[]', 'PN-team', 0, 0)`, [phone]);
  return { sessionId, phone };
}
const source = (p: { sessionId: number; phone: string }, id: string, text: string) => ({ sessionId: p.sessionId, customerName: "Andrea Example",
  customerPhone: p.phone, sourceMessageId: id, sourceText: text, receivedAt: Date.now(), receivingPhoneNumberId: "PN-team", receivingPhoneNumber: "+13025559999" });
const cards = async (sessionId: number) => (await rows(`SELECT id, metadata FROM ops_chat_messages WHERE quickAction = 'claude_customer_task' AND sessionId = ? ORDER BY id`, [sessionId]))
  .map(row => JSON.parse(row.metadata).task);

run("one task per person — simultaneous texts on a real local TiDB", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 20 });
    db = drizzle(pool); (globalThis as any).__oneTaskDb = db;
  });
  afterAll(async () => { await pool?.end(); });

  it("eight texts from one person processed at the same moment: one card, all eight steps, nothing lost", async () => {
    const { createInstinctTask } = await import("./etaRequest");
    const p = await person();
    await Promise.all(Array.from({ length: 8 }, (_, n) => createInstinctTask(db, source(p, `IN-${p.sessionId}-${n}`, `Text number ${n}`),
      { title: `Issue ${n}`, items: [{ title: `Step for text ${n}` }] }, `race:${p.sessionId}:${n}`, Date.now, { mergeIntoOpenTask: { itemPrefix: "handled" } })));
    const found = await cards(p.sessionId);
    expect(found).toHaveLength(1);
    expect(found[0].items.map((item: any) => item.title).sort()).toEqual(Array.from({ length: 8 }, (_, n) => `Step for text ${n}`).sort());
  });

  it("the same piece of work arriving twice at once is added once", async () => {
    const { createInstinctTask } = await import("./etaRequest");
    const p = await person();
    await createInstinctTask(db, source(p, `IN-${p.sessionId}-a`, "First"), { title: "Open", items: [{ title: "Open step" }] }, `dup:${p.sessionId}:a`);
    await Promise.all([1, 2, 3].map(() => createInstinctTask(db, source(p, `IN-${p.sessionId}-b`, "Thanks"), { title: "Answered", items: [{ title: "Answered", done: true }] },
      `dup:${p.sessionId}:b`, Date.now, { mergeIntoOpenTask: { itemPrefix: "handled" } })));
    const found = await cards(p.sessionId);
    expect(found).toHaveLength(1); expect(found[0].items).toHaveLength(2);
  });

  it("staff claiming and ticking steps while new texts arrive: every click and every new step is kept", async () => {
    const { createInstinctTask } = await import("./etaRequest");
    const { createClaudeCustomerTasksStore } = await import("./claudeCustomerTasksStore");
    const store = createClaudeCustomerTasksStore(db);
    const p = await person();
    const id = (await createInstinctTask(db, source(p, `IN-${p.sessionId}-0`, "Car broke down"),
      { title: "Find cover", items: [{ title: "Find cover" }, { title: "Tell the customer" }] }, `staff:${p.sessionId}:0`))!;
    await store.claimTask(id, staff);
    await Promise.all([
      store.completeItem(id, "item-1", staff),
      ...[1, 2, 3, 4].map(n => createInstinctTask(db, source(p, `IN-${p.sessionId}-${n}`, `Update ${n}`), { title: "More", items: [{ title: `New step ${n}` }] },
        `staff:${p.sessionId}:${n}`, Date.now, { mergeIntoOpenTask: { itemPrefix: "added" } })),
      store.completeItem(id, "item-2", staff),
    ]);
    const [task] = await cards(p.sessionId);
    expect(await cards(p.sessionId)).toHaveLength(1);
    expect(task.owner).toEqual(staff);
    expect(task.items).toHaveLength(6);
    expect(task.items.filter((item: any) => item.id.startsWith("item-")).every((item: any) => item.completedBy?.id === staff.id)).toBe(true);
    expect(task.items.filter((item: any) => !item.id.startsWith("item-")).map((item: any) => item.title).sort()).toEqual(["New step 1", "New step 2", "New step 3", "New step 4"]);
  });

  it("an Instinct reply for a new text and other work for the same person at the same moment: one card, both steps kept", async () => {
    const { createInstinctTask } = await import("./etaRequest");
    const { createClaudeCustomerTasksStore } = await import("./claudeCustomerTasksStore");
    const store = createClaudeCustomerTasksStore(db);
    const p = await person();
    const msgId = `IN-${p.sessionId}-reply`, text = "Also the gate code changed to 4321";
    const history = JSON.stringify([{ role: "user", content: text, ts: Date.now(), opMsgId: msgId }]);
    await pool.query("UPDATE conversation_sessions SET messageHistory = ?, messageCount = 1 WHERE id = ?", [history, p.sessionId]);
    const binding = { account: "openphone", sessionId: p.sessionId, providerMessageId: msgId, fromPhone: p.phone, receivingPhoneNumberId: "PN-team",
      receivingPhoneNumber: "+13025559999", inboundText: text, createdAt: Date.now(), receivedAt: Date.now(), customerName: "Andrea Example",
      historyHash: createHash("sha256").update(history).digest("hex") };
    const claim = await store.claim(binding as never);
    expect(claim).not.toBeNull();
    const [prepared] = await Promise.all([
      store.prepare(claim!, { replyText: "Thanks, noted.", task: { title: "Update the gate code", items: [{ title: "Update the gate code", evidenceQuote: "gate code" }] } }),
      createInstinctTask(db, source(p, `IN-${p.sessionId}-other`, "I'm off Friday"), { title: "Team availability", items: [{ title: "Off Friday", done: true }] },
        `mix:${p.sessionId}`, Date.now, { mergeIntoOpenTask: { itemPrefix: "availability" } }),
    ]);
    expect(prepared).toBe(true);
    const found = await cards(p.sessionId);
    expect(found).toHaveLength(1);
    expect(found[0].items.map((item: any) => item.title).sort()).toEqual(["Off Friday", "Update the gate code"]);
  });

  it("owner, 2026-12-27: a cleaner's two different texts get two cards; the same text's work still joins its card", async () => {
    const { createInstinctTask } = await import("./etaRequest");
    const p = await person();
    // The cleaner's number saved with brackets, spaces and a dash, as staff type it: matched on its last ten digits.
    const digits = p.phone.slice(-10);
    const cleaner = await insert("INSERT INTO cleaner_profiles (name) VALUES (?)", ["Team Example"]);
    await pool.query("UPDATE cleaner_profiles SET phone = ? WHERE id = ?", [`(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`, cleaner]);
    try {
      const first = await createInstinctTask(db, source(p, `IN-${p.sessionId}-1`, "We're at the 9am"), { title: "First job", items: [{ title: "First step" }] },
        `team:${p.sessionId}:1`);
      const sameText = await createInstinctTask(db, source(p, `IN-${p.sessionId}-1`, "We're at the 9am"), { title: "Handled", items: [{ title: "Noted", done: true }] },
        `team:${p.sessionId}:1b`, Date.now, { mergeIntoOpenTask: { itemPrefix: "handled" } });
      const other = await createInstinctTask(db, source(p, `IN-${p.sessionId}-2`, "Other client call I be there 11:30"), { title: "Second job",
        items: [{ title: "Second step" }] }, `team:${p.sessionId}:2`, Date.now, { mergeIntoOpenTask: { itemPrefix: "added" } });
      expect(sameText).toBe(first);
      expect(other).not.toBe(first);
      const found = await cards(p.sessionId);
      expect(found).toHaveLength(2);
      expect(found[0].items.map((item: any) => item.title)).toEqual(["First step", "Noted"]);
      expect(found[1].items.map((item: any) => item.title)).toEqual(["Second step"]);
    } finally {
      await pool.query("DELETE FROM cleaner_profiles WHERE id = ?", [cleaner]);
    }
  });
});
