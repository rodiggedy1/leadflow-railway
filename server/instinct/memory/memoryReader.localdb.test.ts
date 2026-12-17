// Instinct Memory reader on a REAL local TiDB (invented people, 555 numbers; the "AI" is scripted, so nothing leaves the
// machine). Runs only when INSTINCT_MEMORY_TEST_DB points at a local throwaway database (mysql://root@127.0.0.1:<port>/<db>)
// that already has the base schema; the test creates the two new tables from migrations 0088 and 0089.
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { MemoryModelError, type MemoryModelCall } from "./memoryExtractor";
import { DAY_MS, type ProposedRecord, type ProposedUpdate } from "./memoryRules";
import {
  expirePassedRecords, listRecordsForSubject, readMemorySettings, readProgress, saveMemorySettings, staffSetRecordStatus, startCatchUp, type Executor,
} from "./memoryStore";
import { runMemoryReader } from "./memoryReader";

const url = process.env.INSTINCT_MEMORY_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: Executor;

const MIN = 60_000;
const T0 = Date.parse("2027-04-05T14:00:00Z"); // switched on here
const ANA = "+15550107001", BEN = "+15550107002", CLEO = "+15550107003", OLD = "+15550107004", DEV = "+15550107006", EVA = "+15550107007";
const SETTINGS = "('instinctMemoryEnabled', 'instinctMemoryDailyLimit', 'instinctMemoryModel', 'instinctMemoryState')";
const calls: string[] = [];

/** Inserts a row, filling required columns the test does not care about. {ms} values become FROM_UNIXTIME. */
async function insert(table: string, values: Record<string, unknown>): Promise<number> {
  const [cols] = await pool.query(`SELECT COLUMN_NAME c, DATA_TYPE t, COLUMN_TYPE ct, EXTRA e FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = ? AND IS_NULLABLE = 'NO' AND COLUMN_DEFAULT IS NULL`, [table]) as any;
  const row: Record<string, unknown> = {};
  for (const col of cols as any[]) {
    if (String(col.e).includes("auto_increment") || col.c in values) continue;
    row[col.c] = col.t === "enum" ? String(col.ct).match(/'([^']*)'/)![1] : /int|decimal|float|double/.test(col.t) ? 0
      : /date|time/.test(col.t) ? new Date(T0) : col.t === "json" ? "[]" : "x";
  }
  Object.assign(row, values);
  const names = Object.keys(row);
  const params: unknown[] = [];
  const marks = names.map(name => {
    const value = row[name] as any;
    if (value && typeof value === "object" && "ms" in value) { params.push(value.ms / 1000); return "FROM_UNIXTIME(?)"; }
    params.push(value); return "?";
  });
  const [result] = await pool.query(`INSERT INTO ${table} (${names.map(n => `\`${n}\``).join(", ")}) VALUES (${marks.join(", ")})`, params) as any;
  return Number(result.insertId);
}
const msg = (role: string, content: string, ts: number, senderName?: string) => ({ role, content, ts, ...(senderName ? { senderName } : {}), opMsgId: `MSG-${ts}-${role}` });
async function session(phone: string, history: any[], updatedMs: number, leadSource = "cs-inbound"): Promise<number> {
  return insert("conversation_sessions", { leadPhone: phone, leadName: "Invented Person", leadSource, stage: "BOOKED", messageHistory: JSON.stringify(history),
    createdAt: { ms: updatedMs }, updatedAt: { ms: updatedMs } });
}
async function setHistory(id: number, history: any[], updatedMs: number) {
  await pool.query("UPDATE conversation_sessions SET messageHistory = ?, updatedAt = FROM_UNIXTIME(?) WHERE id = ?", [JSON.stringify(history), updatedMs / 1000, id]);
}
async function records(phone: string) {
  const [rows] = await pool.query("SELECT id, memoryType, scopeKind, statement, evidenceQuote, sourceKind, sourceRef, saidBy, status, dueAtMs, visitDate FROM instinct_memory_records WHERE subjectKey = ? ORDER BY id", [phone]) as any;
  return rows as any[];
}

/** The scripted "AI": proposes items for known phrases, quoting the new message it saw. */
const scripted: MemoryModelCall = async ({ message }) => {
  calls.push(message);
  const fresh = Array.from(message.matchAll(/\[(n\d+)\] [^\n]*\n([\s\S]*?)(?=\n\n\[|\n\nLATER|$)/g)).map(m => ({ id: m[1], text: m[2] }));
  const recordsOut: ProposedRecord[] = [];
  const updates: ProposedUpdate[] = [];
  const base = { saidBy: null, visitDate: null, address: null, dueAt: null, validUntil: null, aboutOther: null, initialStatus: "active", replacesRecordId: null, confidence: 0.9 };
  for (const item of fresh) {
    if (item.text.includes("FAIL-PLEASE")) throw new MemoryModelError("PROVIDER_ERROR", "provider error 529");
    if (item.text.includes("SLOW-PLEASE")) throw new MemoryModelError("TIMEOUT", "timed out after 2 minutes");
    if (item.text.includes("lockbox at the rental")) recordsOut.push({ ...base, itemId: item.id, type: "fact", scope: "address", statement: "Lockbox at the rental property.",
      quote: "lockbox at the rental", saidBy: "customer" });
    if (item.text.includes("refund the $20")) {
      const later = Array.from(message.matchAll(/\[(l\d+)\] [^\n]*\n([^\n]*)/g)).find(m => m[2].includes("refund of $20 sent"));
      recordsOut.push({ ...base, itemId: item.id, type: "commitment", scope: "customer", statement: "We will refund $20.", quote: "refund the $20", owedBy: "us",
        initialStatus: "fulfilled", statusItemId: later?.[1] ?? null, statusQuote: "refund of $20 sent" });
    }
    if (item.text.includes("skip upstairs for 3 weeks")) recordsOut.push({ ...base, itemId: item.id, type: "preference", scope: "customer", statement: "Skip upstairs for 3 weeks.",
      quote: "skip upstairs for 3 weeks", temporary: true });
    if (item.text.includes("gate code is")) recordsOut.push({ ...base, itemId: item.id, type: "fact", scope: "customer", statement: "Gate code 4411.", quote: "the gate code is 4411", saidBy: "customer" });
    if (item.text.includes("text you the arrival time")) recordsOut.push({ ...base, itemId: item.id, type: "commitment", scope: "visit", statement: "We will text the arrival time.",
      quote: "we'll text you the arrival time", visitDate: "2027-04-07", dueAt: "2027-04-06T18:00:00-04:00" });
    if (item.text.includes("made-up")) recordsOut.push({ ...base, itemId: item.id, type: "preference", scope: "customer", statement: "Likes jazz.", quote: "I love jazz music" });
    if (item.text.includes("got the arrival time")) {
      const id = Number(message.match(/#(\d+) commitment/)?.[1]);
      updates.push({ recordId: id, status: "fulfilled", itemId: item.id, quote: "got the arrival time", reason: "time was sent" });
    }
    if (item.text.includes("Dog in back yard")) recordsOut.push({ ...base, itemId: item.id, type: "fact", scope: "booking", statement: "Dog in the back yard; keep the gate shut.", quote: "Dog in back yard", saidBy: "staff" });
    if (item.text.includes("bring the steam mop")) recordsOut.push({ ...base, itemId: item.id, type: "preference", scope: "customer", statement: "Wants the steam mop used.", quote: "bring the steam mop", saidBy: "customer" });
    if (item.text.includes("only work in Virginia")) recordsOut.push({ ...base, itemId: item.id, type: "preference", scope: "customer", statement: "Works in Virginia only.", quote: "only work in Virginia" });
    if (item.text.includes("old fact")) recordsOut.push({ ...base, itemId: item.id, type: "preference", scope: "customer", statement: "Old fact from before.", quote: "old fact" });
  }
  return { proposals: { records: recordsOut, updates }, usage: { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 }, model: "claude-haiku-5-5" };
};
const reader = (nowMs: number) => runMemoryReader(db, { callModel: scripted, now: () => nowMs });

run("Instinct memory reader on a real local TiDB", () => {
  let anaSession = 0;
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 6, multipleStatements: true });
    db = drizzle(pool) as unknown as Executor;
    for (const file of ["0088_create_instinct_memory_records", "0089_create_instinct_memory_progress"]) {
      await pool.query(readFileSync(`server/versioned-migrations/${file}.sql`, "utf8"));
      await pool.query(readFileSync(`server/versioned-migrations/${file}.sql`, "utf8")); // runs twice safely (IF NOT EXISTS)
    }
    await pool.query("DELETE FROM instinct_memory_records"); await pool.query("DELETE FROM instinct_memory_progress");
    await pool.query(`DELETE FROM app_settings WHERE \`key\` IN ${SETTINGS}`);
    await pool.query("DELETE FROM conversation_sessions WHERE leadPhone LIKE '+155501070%'");
    await pool.query("DELETE FROM voice_calls WHERE callerPhone LIKE '+155501070%'");
    await pool.query("DELETE FROM bookings WHERE customerPhone LIKE '+155501070%'");
  });
  afterAll(async () => {
    await pool?.query("DELETE FROM conversation_sessions WHERE leadPhone LIKE '+155501070%'");
    await pool?.query("DELETE FROM voice_calls WHERE callerPhone LIKE '+155501070%'");
    await pool?.query("DELETE FROM bookings WHERE customerPhone LIKE '+155501070%'");
    await pool?.query(`DELETE FROM app_settings WHERE \`key\` IN ${SETTINGS}`);
    await pool?.end();
  });

  it("the tables match the postconditions files", async () => {
    for (const file of ["0088_create_instinct_memory_records", "0089_create_instinct_memory_progress"]) {
      const post = JSON.parse(readFileSync(`server/versioned-migrations/${file}.postconditions.json`, "utf8"));
      const [cols] = await pool.query(`SELECT COLUMN_NAME name, COLUMN_TYPE columnType, IS_NULLABLE n FROM information_schema.columns
        WHERE table_schema = DATABASE() AND table_name = ? ORDER BY ORDINAL_POSITION`, [post.table]) as any;
      expect((cols as any[]).map(c => ({ name: c.name, columnType: String(c.columnType).toLowerCase(), nullable: c.n === "YES" })))
        .toEqual(post.columns.map((c: any) => ({ name: c.name, columnType: c.columnType, nullable: c.nullable })));
    }
  });

  it("does nothing while switched off (the default)", async () => {
    anaSession = await session(ANA, [msg("user", "old fact from last year", T0 - 30 * DAY_MS)], T0 - 30 * DAY_MS);
    const result = await reader(T0);
    expect(result.skipped).toBe("switched off");
    expect(calls).toHaveLength(0);
    expect((await readMemorySettings(db)).enabled).toBe(false);
  });

  it("when switched on, reads only what is said from then on, keeps checked items and refuses invented quotes", async () => {
    await saveMemorySettings(db, { enabled: true, dailyLimit: 50, model: "claude-haiku-5-5" }, T0);
    const history = [msg("user", "old fact from last year", T0 - 30 * DAY_MS), msg("user", "hi! the gate code is 4411 btw", T0 + 2 * MIN),
      msg("assistant", "Thanks! We'll text you the arrival time tomorrow.", T0 + 3 * MIN, "Priya"), msg("user", "here is a made-up thing", T0 + 4 * MIN)];
    await setHistory(anaSession, history, T0 + 4 * MIN);
    const result = await reader(T0 + 10 * MIN);
    expect(result).toMatchObject({ skipped: null, subjects: 1, calls: 1, stored: 2, rejected: 1 });
    // Said before the switch-on: shown only as background (context), never as a new message to remember.
    expect(calls[0].split("NEW MESSAGES")[0]).toContain("old fact from last year");
    expect(calls[0].split("NEW MESSAGES")[1]).not.toContain("old fact from last year");
    expect((await records(ANA)).some(r => r.statement.includes("Old fact"))).toBe(false);
    const rows = await records(ANA);
    expect(rows.map(r => [r.memoryType, r.saidBy, r.sourceKind])).toEqual([["fact", "customer", "sms"], ["commitment", "staff", "sms"]]);
    expect(rows[1]).toMatchObject({ scopeKind: "visit", visitDate: "2027-04-07", dueAtMs: Date.parse("2027-04-06T18:00:00-04:00") });
    const progress = (await readProgress(db, [ANA])).get(ANA)!;
    expect(progress).toMatchObject({ subjectKind: "customer", textsUpToMs: T0 + 4 * MIN, attempts: 0, lastError: null });
    const settings = await readMemorySettings(db);
    expect(settings.state.lastRun).toMatchObject({ calls: 1, stored: 2 });
    expect(Object.values(settings.state.usage)[0]).toMatchObject({ calls: 1, stored: 2 });
  });

  it("a second run with nothing new makes no AI call", async () => {
    const before = calls.length;
    const result = await reader(T0 + 15 * MIN);
    expect(result.calls).toBe(0);
    expect(calls.length).toBe(before);
  });

  it("a later message can close a promise, quoting the message that shows it", async () => {
    const [[session]] = await pool.query("SELECT messageHistory FROM conversation_sessions WHERE id = ?", [anaSession]) as any;
    const history = [...JSON.parse(session.messageHistory), msg("user", "got the arrival time, thank you!", T0 + 20 * MIN)];
    await setHistory(anaSession, history, T0 + 20 * MIN);
    const result = await reader(T0 + 25 * MIN);
    expect(result).toMatchObject({ calls: 1, updated: 1 });
    expect(calls.at(-1)).toMatch(/#\d+ commitment\/visit 2027-04-07/);
    expect(calls.at(-1)).toContain("[c"); // earlier messages are given as context
    const rows = await records(ANA);
    expect(rows.find(r => r.memoryType === "commitment").status).toBe("fulfilled");
  });

  it("reads calls and booking notes too, and the same item is never stored twice", async () => {
    await insert("voice_calls", { callerPhone: ANA, transcript: "Customer: please bring the steam mop next time", createdAt: { ms: T0 + 30 * MIN } });
    const bookingId = await insert("bookings", { customerPhone: ANA, customerName: "Invented Person", address: "1 Invented St", extras: "[]" });
    await insert("ops_chat_messages", { channel: "booking_notes", quickAction: "booking_note", authorName: "Priya", authorRole: "office", body: "note", cardStatus: "resolved",
      metadata: JSON.stringify({ version: 1, kind: "general_instructions", bookingId, text: "Dog in back yard; keep gate shut", by: { id: 1, name: "Priya" }, at: T0 + 31 * MIN }),
      lastActivityAt: T0 + 31 * MIN });
    const result = await reader(T0 + 35 * MIN);
    expect(result).toMatchObject({ calls: 1, stored: 2 });
    const rows = await records(ANA);
    expect(rows.filter(r => r.sourceKind === "call")[0]).toMatchObject({ memoryType: "preference", saidBy: "customer" });
    expect(rows.filter(r => r.sourceKind === "note")[0]).toMatchObject({ memoryType: "fact", scopeKind: "booking", saidBy: "staff" });
    // Forget the read point: everything is read again, but nothing is stored twice.
    const count = rows.length;
    await pool.query("DELETE FROM instinct_memory_progress WHERE subjectKey = ?", [ANA]);
    const state = (await readMemorySettings(db)).state;
    await startCatchUp(db, 1, "test", T0 + 40 * MIN);
    const again = await reader(T0 + 40 * MIN);
    expect(again.stored).toBe(0);
    expect((await records(ANA)).length).toBe(count);
    expect(state.startedAtMs).toBe(T0);
  });

  it("finds our cleaners by their text line and keeps their own facts on them", async () => {
    await session(CLEO, [msg("user", "fyi I only work in Virginia now", T0 + 50 * MIN)], T0 + 50 * MIN, "cs-inbound-cleaner");
    await reader(T0 + 55 * MIN);
    expect(await records(CLEO)).toEqual([expect.objectContaining({ memoryType: "preference", saidBy: "cleaner" })]);
    expect((await readProgress(db, [CLEO])).get(CLEO)!.subjectKind).toBe("cleaner");
  });

  it("a failing AI call is retried on later runs, then those messages are skipped after three tries", async () => {
    await session(BEN, [msg("user", "FAIL-PLEASE", T0 + 60 * MIN)], T0 + 60 * MIN);
    for (let i = 1; i <= 3; i++) {
      const result = await reader(T0 + (60 + i * 5) * MIN);
      expect(result.failed).toBe(1);
      expect((await readProgress(db, [BEN])).get(BEN)).toMatchObject({ attempts: i, lastError: "PROVIDER_ERROR: provider error 529" });
    }
    const fourth = await reader(T0 + 80 * MIN);
    expect(fourth.failed).toBe(1);
    expect((await readProgress(db, [BEN])).get(BEN)).toMatchObject({ attempts: 0, textsUpToMs: T0 + 60 * MIN });
    expect((await readProgress(db, [BEN])).get(BEN)!.lastError).toMatch(/skipped 1 item/);
    expect((await reader(T0 + 85 * MIN)).calls).toBe(0);
  });

  it("stops for the day at the daily limit", async () => {
    await saveMemorySettings(db, { enabled: true, dailyLimit: 0, model: "claude-haiku-5-5" }, T0 + 90 * MIN);
    await session("+15550107005", [msg("user", "the gate code is 4411", T0 + 90 * MIN)], T0 + 90 * MIN);
    const result = await reader(T0 + 95 * MIN);
    expect(result.calls).toBe(0);
    expect(result.note).toMatch(/Daily limit/);
    await saveMemorySettings(db, { enabled: true, dailyLimit: 50, model: "claude-haiku-5-5" }, T0 + 96 * MIN);
    expect((await reader(T0 + 97 * MIN)).calls).toBe(1);
  });

  it("the one-time catch-up reads older messages for people not read yet", async () => {
    await session(OLD, [msg("user", "the gate code is 4411 for the side door", T0 - 3 * DAY_MS)], T0 + 100 * MIN);
    const before = await reader(T0 + 101 * MIN);
    expect(before.calls).toBe(0); // it said this before the reader was switched on
    await startCatchUp(db, 7, "Owner", T0 + 102 * MIN);
    const after = await reader(T0 + 103 * MIN);
    expect(after.calls).toBe(1);
    expect(await records(OLD)).toHaveLength(1);
  });

  it("a timed-out AI call is counted on its own and the same messages are read again next run", async () => {
    await session(DEV, [msg("user", "SLOW-PLEASE", T0 + 110 * MIN)], T0 + 110 * MIN);
    const result = await reader(T0 + 111 * MIN);
    expect(result).toMatchObject({ calls: 1, failed: 1, timedOut: 1, stored: 0 });
    expect((await readProgress(db, [DEV])).get(DEV)).toMatchObject({ attempts: 1, lastError: "TIMEOUT: timed out after 2 minutes" });
    const settings = await readMemorySettings(db);
    expect(settings.state.lastRun).toMatchObject({ timedOut: 1, failed: 1 });
    expect(Object.values(settings.state.usage)[0].timedOut).toBe(1);
    const before = calls.length;
    expect(await reader(T0 + 112 * MIN)).toMatchObject({ calls: 1, timedOut: 1 });
    expect(calls.slice(before).join("")).toContain("SLOW-PLEASE");
  });

  it("keeps the property-not-identified scope, the temporary mark, who owes a promise and the evidence it was kept", async () => {
    await session(EVA, [msg("user", "the lockbox at the rental is 2290. also skip upstairs for 3 weeks please", T0 + 120 * MIN),
      msg("assistant", "So sorry! We'll refund the $20 today.", T0 + 121 * MIN, "Priya")], T0 + 121 * MIN);
    await reader(T0 + 122 * MIN);
    const view = await listRecordsForSubject(db, EVA);
    const lockbox = view.open.find(r => r.statement.includes("Lockbox"))!;
    expect(lockbox).toMatchObject({ scopeKind: "address", addressText: null, memoryType: "fact" });
    expect(view.open.find(r => r.statement.includes("upstairs"))).toMatchObject({ temporary: true, validUntilMs: null });
    // No later message showed the refund was sent, so it stays open.
    expect(view.open.find(r => r.memoryType === "commitment")).toMatchObject({ owedBy: "us", status: "active", statusEvidence: null });
  });

  it("end dates close items automatically; staff Done and Wrong are recorded with who pressed them", async () => {
    const [anaRows] = [await records(ANA)];
    const access = anaRows.find(r => r.memoryType === "fact" && r.sourceKind === "sms");
    await pool.query("UPDATE instinct_memory_records SET validUntilMs = ? WHERE id = ?", [T0, access.id]);
    // Promises never expire by themselves, even with a past end date (old rows or a hand edit).
    await pool.query("UPDATE instinct_memory_records SET status = 'active', validUntilMs = ? WHERE memoryType = 'commitment' AND subjectKey = ?", [T0, ANA]);
    expect(await expirePassedRecords(db, T0 + 2 * DAY_MS)).toBe(1);
    expect((await records(ANA)).find(r => r.memoryType === "commitment").status).toBe("active");
    await pool.query("UPDATE instinct_memory_records SET status = 'fulfilled', validUntilMs = NULL WHERE memoryType = 'commitment' AND subjectKey = ?", [ANA]);
    const steam = anaRows.find(r => r.sourceKind === "call");
    const wrong = await staffSetRecordStatus(db, { id: steam.id, action: "wrong", by: "Priya" });
    expect(wrong).toMatchObject({ status: "disputed", statusChangedBy: "Priya" });
    await expect(staffSetRecordStatus(db, { id: steam.id, action: "done", by: "Priya" })).rejects.toThrow(/Only open items/);
    const panel = await listRecordsForSubject(db, ANA);
    expect(panel.open.every(r => r.status === "active")).toBe(true);
    expect(panel.closed.map(r => r.status).sort()).toEqual(["disputed", "expired", "fulfilled"]);
  });
});
