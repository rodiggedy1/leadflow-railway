// Owner-approved 2026-12-02: staff take over a customer's texts; Instinct pauses for 3 hours. Offline: no database, no texts.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { INSTINCT_PAUSE_MS, isInstinctPausedSafely, maskPhone, pauseInstinct, pausePhoneKey,
  readInstinctPause, recordStaffSendSafely, recordStaffText, resumeInstinct } from "./conversationPause";
const dbModule = vi.hoisted(() => ({ getDb: vi.fn(async (): Promise<any> => null) }));
vi.mock("../db", () => ({ getDb: dbModule.getDb }));

const dialect = new MySqlDialect();
const T = Date.parse("2026-12-02T15:00:00Z");
function fakeDb(rows: any[] = []) {
  const queries: { sql: string; params: unknown[] }[] = [];
  return { queries, execute: vi.fn(async (query: any) => { const q = dialect.sqlToQuery(query); queries.push({ sql: q.sql, params: q.params }); return [rows, []]; }) };
}
afterEach(() => { vi.restoreAllMocks(); });

describe("the pause is kept per customer phone", () => {
  it("normalizes every phone format to one key and masks phones in logs", () => {
    expect(pausePhoneKey("(202) 555-0123")).toBe("+12025550123");
    expect(pausePhoneKey("+1 202 555 0123")).toBe("+12025550123");
    expect(pausePhoneKey("")).toBeNull();
    expect(pausePhoneKey(undefined)).toBeNull();
    expect(maskPhone("+12025550123")).toBe("…0123");
  });
  it("reads an active pause, an ended pause and no pause", async () => {
    const row = { pausedAtMs: String(T), pausedUntilMs: String(T + INSTINCT_PAUSE_MS), source: "leadflow", byName: "Maria", resumedAtMs: null, resumedByName: null };
    const db = fakeDb([row]);
    expect(await readInstinctPause(db, "(202) 555-0123", T + 60_000)).toEqual({ paused: true, pausedAtMs: T, pausedUntilMs: T + INSTINCT_PAUSE_MS, source: "leadflow", byName: "Maria", resumedAtMs: null, resumedByName: null });
    expect(db.queries[0].params).toEqual(["+12025550123"]);
    expect((await readInstinctPause(db, "+12025550123", T + INSTINCT_PAUSE_MS)).paused).toBe(false); // exactly 3 hours later it is over
    expect((await readInstinctPause(fakeDb([]), "+12025550123", T)).paused).toBe(false);
    expect((await readInstinctPause(fakeDb([{ ...row, source: "weird" }]), "+12025550123", T)).source).toBeNull();
    expect((await readInstinctPause(fakeDb([{ ...row, source: "button" }]), "+12025550123", T)).source).toBe("button");
    expect((await readInstinctPause(fakeDb([{ ...row, source: "quo" }]), "+12025550123", T)).source).toBe("quo"); // Quo-app staff text (2026-12-08)
  });
  it("pauses for 3 hours from the staff text, with the conditional write that never shortens a pause or undoes a hand-back", async () => {
    const db = fakeDb();
    expect(await pauseInstinct(db, { phone: "202-555-0123", source: "leadflow", byName: "  Maria  ", byAgentId: 4, at: T - 60_000 }, T)).toBe(true);
    const q = db.queries[0];
    expect(q.params.slice(0, 7)).toEqual(["+12025550123", T - 60_000, T - 60_000 + INSTINCT_PAUSE_MS, "leadflow", "Maria", 4, T]);
    expect(q.sql).toContain("ON DUPLICATE KEY UPDATE");
    expect(q.sql).toMatch(/VALUES\(pausedAtMs\) > COALESCE\(resumedAtMs, 0\) AND VALUES\(pausedUntilMs\) > pausedUntilMs/);
    expect(q.sql.trim().split("\n").at(-1)).toMatch(/^\s*pausedUntilMs = IF\(/); // assigned last
  });
  it("a future time is treated as now; a staff text whose 3 hours are over stores nothing", async () => {
    const db = fakeDb();
    await pauseInstinct(db, { phone: "+12025550123", source: "leadflow", at: T + 3_600_000 }, T);
    expect(db.queries[0].params[1]).toBe(T);
    expect(await pauseInstinct(db, { phone: "+12025550123", source: "leadflow", at: T - INSTINCT_PAUSE_MS }, T)).toBe(false);
    expect(await pauseInstinct(db, { phone: "not a phone", source: "button" }, T)).toBe(false);
    expect(db.execute).toHaveBeenCalledTimes(1);
  });
  it("Turn AI back on ends the pause now and records who did it", async () => {
    const db = fakeDb();
    await resumeInstinct(db, { phone: "(202) 555-0123", byName: "Rohan" }, T);
    expect(db.queries[0].sql).toMatch(/UPDATE instinct_conversation_pauses SET resumedAtMs = \?, resumedByName = \?,\s+pausedUntilMs = LEAST\(pausedUntilMs, \?\)/);
    expect(db.queries[0].params).toEqual([T, "Rohan", T, T, "+12025550123"]);
  });
  it("recording a staff text never throws, even with no database or a failing one", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    await expect(recordStaffText(null, { phone: "+12025550123", source: "leadflow" })).resolves.toBeUndefined();
    await expect(recordStaffText({ execute: async () => { throw new Error("db down"); } }, { phone: "+12025550123", source: "leadflow" })).resolves.toBeUndefined();
    await recordStaffText(fakeDb(), { phone: "+12025550123", source: "leadflow", byName: "Maria" });
    expect(log.mock.calls.at(-1)?.[0]).toMatch(/^\[InstinctPause\] Maria texted …0123 \(leadflow\) — Instinct paused for this customer until /);
    expect(JSON.stringify(log.mock.calls)).not.toContain("5550123");
  });
  it("a LeadFlow staff send: finds the phone from the conversation, records who sent it, never throws", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const db = fakeDb([{ leadPhone: "(202) 555-0123" }]);
    dbModule.getDb.mockResolvedValue(db);
    await recordStaffSendSafely({ sessionId: 71, byName: "Maria", byAgentId: 4 });
    expect(db.queries[0].sql).toContain("SELECT leadPhone FROM conversation_sessions WHERE id = ?");
    expect(db.queries[0].params).toEqual([71]);
    expect(db.queries[1].sql).toContain("INSERT INTO instinct_conversation_pauses");
    expect(db.queries[1].params.slice(0, 1)).toEqual(["+12025550123"]); expect(db.queries[1].params.slice(3, 6)).toEqual(["leadflow", "Maria", 4]);
    expect(log.mock.calls.at(-1)?.[0]).toMatch(/Maria texted …0123 \(leadflow\)/);
    const direct = fakeDb(); dbModule.getDb.mockResolvedValue(direct);
    await recordStaffSendSafely({ phone: "+12025550188", byName: null });
    expect(direct.queries).toHaveLength(1); expect(direct.queries[0].params[0]).toBe("+12025550188"); // no lookup needed
    const none = fakeDb([]); dbModule.getDb.mockResolvedValue(none);
    await recordStaffSendSafely({ sessionId: 999 }); expect(none.queries).toHaveLength(1); // unknown conversation: nothing stored
    dbModule.getDb.mockRejectedValue(new Error("db down"));
    await expect(recordStaffSendSafely({ sessionId: 71 })).resolves.toBeUndefined();
    dbModule.getDb.mockResolvedValue(null);
    await expect(recordStaffSendSafely({ phone: "+12025550123" })).resolves.toBeUndefined();
  });
  it("if the pause can't be read, Instinct answers as before (logged)", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await isInstinctPausedSafely({ execute: async () => { throw new Error("timeout"); } }, "+12025550123")).toBe(false);
    expect(err).toHaveBeenCalledTimes(1);
    expect(await isInstinctPausedSafely(fakeDb([{ pausedAtMs: Date.now(), pausedUntilMs: Date.now() + 60_000, source: "button" }]), "+12025550123")).toBe(true);
  });
});

describe("scope", () => {
  it("every LeadFlow staff send pauses Instinct, recorded in the existing manual-send check; the send procedures are unchanged", () => {
    const trpc = readFileSync("server/_core/trpc.ts", "utf8");
    const middleware = trpc.slice(trpc.indexOf("const customerReplyManualSendMiddleware"), trpc.indexOf("export const publicProcedure"));
    expect(middleware.indexOf("recordStaffSendSafely({ sessionId: input.sessionId, phone: input.phone,")).toBeGreaterThan(middleware.indexOf("await guardClaudeCustomerManualSend("));
    expect(middleware.indexOf("recordStaffSendSafely(")).toBeLessThan(middleware.lastIndexOf("return opts.next();"));
    expect(trpc).toContain('"leads.sendMessage": z.object({'); expect(trpc).toContain('"leads.sendWorkspaceMessage": z.object({');
    const routers = readFileSync("server/routers.ts", "utf8");
    expect(routers).not.toContain("recordStaffText");
    expect(routers).toContain("instinctPause: instinctPauseRouter,");
  });
  // Owner, 2026-12-08: staff texts typed in the Quo app pause Instinct too (replaces the 2026-12-02 "LeadFlow texts only" design).
  // The sender only notes its own texts; the webhook only asks quoStaffTexts. Neither touches the pause table directly.
  it("the webhook and the Quo text sender reach the pause only through quoStaffTexts", () => {
    for (const file of ["server/webhooks.ts", "server/openphone.ts"]) {
      const source = readFileSync(file, "utf8");
      expect(source).not.toMatch(/conversationPause|recordStaffText|InstinctPause/);
    }
    const sender = readFileSync("server/openphone.ts", "utf8");
    expect(sender.match(/noteOwnText\(|noteOwnTextId\(/g)).toHaveLength(2);
    expect(sender.indexOf("noteOwnText(normalizedTo, content);")).toBeLessThan(sender.indexOf("await quoFetch(OPENPHONE_API_URL"));
    expect(readFileSync("server/webhooks.ts", "utf8").match(/pauseForQuoStaffText\(/g)).toHaveLength(3);
  });
  it("the pause module never sends a text, calls a provider or changes a booking", () => {
    const source = readFileSync("server/instinct/conversationPause.ts", "utf8") + readFileSync("server/instinctPauseRouter.ts", "utf8");
    expect(source).not.toMatch(/sendSms|quoFetch|openphone|stripe|fetch\(|bookingAutopilot|nativeBooking/i);
    expect(readFileSync("server/instinctPauseRouter.ts", "utf8").match(/agentProcedure/g)!.length).toBeGreaterThanOrEqual(3); // signed-in staff only
  });
  it("Instinct checks the pause before answering, checks again before saving its reply, and makes no booking change while paused", () => {
    const app = readFileSync("server/instinct/claudeCustomerSmsApplication.ts", "utf8");
    expect(app.indexOf("isInstinctPausedSafely(db, input.fromPhone)")).toBeLessThan(app.indexOf("createClaudeCustomerSmsService({"));
    expect(app).toContain('if (result?.outcome !== "paused") {');
    const service = readFileSync("server/instinct/claudeCustomerSms.ts", "utf8");
    expect(service.indexOf("options.staffHandling.isPaused(phone)")).toBeLessThan(service.indexOf("const prepared = await options.store.prepare(claim, plan);"));
  });
});

describe("migration 0085 (owner-approved table, 2026-12-02)", () => {
  it("is appended after 0084 with the exact SQL hash, verified postconditions, and creates one table only", async () => {
    const { createHash } = await import("node:crypto");
    const manifest = JSON.parse(readFileSync("server/versioned-migrations/manifest.json", "utf8"));
    const entry = manifest.migrations.find((m: { id: string }) => m.id === "0085_create_instinct_conversation_pauses");
    const sqlText = readFileSync(`server/versioned-migrations/${entry.sqlFile}`, "utf8");
    expect(entry).toMatchObject({ mode: "create-table", replayMode: "verified-idempotent", sha256: createHash("sha256").update(sqlText).digest("hex") });
    const ids = manifest.migrations.map((m: { id: string }) => m.id);
    expect(ids.indexOf("0085_create_instinct_conversation_pauses")).toBe(ids.indexOf("0084_create_team_weekly_reports") + 1);
    const post = JSON.parse(readFileSync(`server/versioned-migrations/${entry.postconditionsFile}`, "utf8"));
    expect(post.table).toBe("instinct_conversation_pauses");
    expect(post.indexes).toEqual([{ name: "PRIMARY", columns: ["phone"], unique: true }]);
    expect(post.columns.map((c: { name: string }) => c.name)).toEqual(["phone", "pausedAtMs", "pausedUntilMs", "source", "byName", "byAgentId", "resumedAtMs", "resumedByName", "updatedAtMs"]);
    expect(sqlText).toMatch(/CREATE TABLE IF NOT EXISTS `instinct_conversation_pauses`/);
    expect(sqlText).not.toMatch(/\b(ALTER|DROP|INSERT|UPDATE|DELETE)\b/i);
    const columnLines = sqlText.split("\n").filter(line => !line.startsWith("--"));
    expect(columnLines.join("\n")).not.toMatch(/\b(TEXT|JSON|content|body|message)\b/i); // holds no message content
  });
});
