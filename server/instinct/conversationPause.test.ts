// Owner-approved 2026-12-02: staff take over a customer's texts; Instinct pauses for 3 hours. Offline: no database, no texts.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { INSTINCT_PAUSE_MS, STAFF_TYPING_SIGNAL_MS, isInstinctPausedSafely, isStaffTextFromQuoApp, maskPhone, noteStaffTyping, pauseInstinct, pausePhoneKey,
  readInstinctPause, recordStaffSendSafely, recordStaffText, resetStaffTypingForTests, resumeInstinct, staffTypingNow, waitWhileStaffTyping } from "./conversationPause";
import { LEADFLOW_SENT_MEMORY_MS, rememberLeadflowText, resetLeadflowSentTextsForTests, wasSentByLeadflow } from "../leadflowSentTexts";
const dbModule = vi.hoisted(() => ({ getDb: vi.fn(async (): Promise<any> => null) }));
vi.mock("../db", () => ({ getDb: dbModule.getDb }));

const dialect = new MySqlDialect();
const T = Date.parse("2026-12-02T15:00:00Z");
function fakeDb(rows: any[] = []) {
  const queries: { sql: string; params: unknown[] }[] = [];
  return { queries, execute: vi.fn(async (query: any) => { const q = dialect.sqlToQuery(query); queries.push({ sql: q.sql, params: q.params }); return [rows, []]; }) };
}
beforeEach(() => { resetStaffTypingForTests(); resetLeadflowSentTextsForTests(); });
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
    const row = { pausedAtMs: String(T), pausedUntilMs: String(T + INSTINCT_PAUSE_MS), source: "quo_app", byName: "Maria", resumedAtMs: null, resumedByName: null };
    const db = fakeDb([row]);
    expect(await readInstinctPause(db, "(202) 555-0123", T + 60_000)).toEqual({ paused: true, pausedAtMs: T, pausedUntilMs: T + INSTINCT_PAUSE_MS, source: "quo_app", byName: "Maria", resumedAtMs: null, resumedByName: null });
    expect(db.queries[0].params).toEqual(["+12025550123"]);
    expect((await readInstinctPause(db, "+12025550123", T + INSTINCT_PAUSE_MS)).paused).toBe(false); // exactly 3 hours later it is over
    expect((await readInstinctPause(fakeDb([]), "+12025550123", T)).paused).toBe(false);
    expect((await readInstinctPause(fakeDb([{ ...row, source: "weird" }]), "+12025550123", T)).source).toBeNull();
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
    await pauseInstinct(db, { phone: "+12025550123", source: "quo_app", at: T + 3_600_000 }, T);
    expect(db.queries[0].params[1]).toBe(T);
    expect(await pauseInstinct(db, { phone: "+12025550123", source: "quo_app", at: T - INSTINCT_PAUSE_MS }, T)).toBe(false);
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
    await recordStaffText(fakeDb(), { phone: "+12025550123", source: "quo_app", byName: "Maria" });
    expect(log.mock.calls.at(-1)?.[0]).toMatch(/^\[InstinctPause\] Maria texted …0123 \(quo_app\) — Instinct paused for this customer until /);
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

describe("telling a staff text in the Quo app apart from LeadFlow's own texts", () => {
  const base = { phone: "+12025550123", text: "Hi Jane, Maria here — I'll call you in 5 minutes.", sentAtMs: T, staffUser: true, history: [] as any[], now: T };
  it("a staff user's text that LeadFlow did not send is a staff text", () => expect(isStaffTextFromQuoApp(base)).toBe(true));
  it("no staff user named by Quo → not a staff text", () => expect(isStaffTextFromQuoApp({ ...base, staffUser: false })).toBe(false));
  it("empty text → not a staff text", () => expect(isStaffTextFromQuoApp({ ...base, text: "   " })).toBe(false));
  it("a text LeadFlow itself sent in the last 30 minutes (Instinct, reminders, follow-ups) → not a staff text", () => {
    rememberLeadflowText("(202) 555-0123", base.text, T - 10 * 60_000);
    expect(isStaffTextFromQuoApp(base)).toBe(false);
    expect(isStaffTextFromQuoApp({ ...base, phone: "+12025550999" })).toBe(true); // other customer
    expect(isStaffTextFromQuoApp({ ...base, now: T - 10 * 60_000 + LEADFLOW_SENT_MEMORY_MS + 1 })).toBe(true); // memory over
  });
  it("the same words already in the conversation from LeadFlow around that time → not a staff text (e.g. after a restart)", () => {
    expect(isStaffTextFromQuoApp({ ...base, history: [{ role: "assistant", content: base.text, ts: T - 5 * 60_000 }] })).toBe(false);
    expect(isStaffTextFromQuoApp({ ...base, history: [{ role: "user", content: base.text, ts: T }] })).toBe(true); // the customer's words don't count
    expect(isStaffTextFromQuoApp({ ...base, history: [{ role: "assistant", content: base.text, ts: T - 2 * 3_600_000 }] })).toBe(true); // long ago
  });
  it("LeadFlow's memory never changes a send and ignores empty input", () => {
    expect(() => rememberLeadflowText("", "x")).not.toThrow();
    expect(wasSentByLeadflow("+12025550123", "")).toBe(false);
    rememberLeadflowText("+12025550123", "  Same text  ", T);
    expect(wasSentByLeadflow("202-555-0123", "Same text", T + 1)).toBe(true);
  });
});

describe("Instinct waits while staff type", () => {
  it("a typing signal lasts a few seconds and is cleared when staff stop", () => {
    noteStaffTyping("(202) 555-0123", "Maria", true, T);
    expect(staffTypingNow("+12025550123", T + STAFF_TYPING_SIGNAL_MS - 1)).toBe("Maria");
    expect(staffTypingNow("+12025550123", T + STAFF_TYPING_SIGNAL_MS)).toBeNull();
    noteStaffTyping("+12025550123", "Maria", true, T);
    noteStaffTyping("+12025550123", "Maria", false, T + 1);
    expect(staffTypingNow("+12025550123", T + 2)).toBeNull();
  });
  it("no one typing → no wait at all", async () => {
    const sleep = vi.fn(async () => undefined);
    expect(await waitWhileStaffTyping("+12025550123", { sleep })).toEqual({ waitedMs: 0, stillTyping: false, typist: null });
    expect(sleep).not.toHaveBeenCalled();
  });
  it("waits while staff type and continues once they stop", async () => {
    let clock = T; noteStaffTyping("+12025550123", "Maria", true, T);
    const sleep = async (ms: number) => { clock += ms; if (clock - T === 4_000) noteStaffTyping("+12025550123", "Maria", false, clock); };
    expect(await waitWhileStaffTyping("+12025550123", { now: () => clock, sleep })).toEqual({ waitedMs: 4_000, stillTyping: false, typist: "Maria" });
  });
  it("stands down if staff are still typing after 2 minutes", async () => {
    let clock = T; noteStaffTyping("+12025550123", "Maria", true, T);
    const sleep = async (ms: number) => { clock += ms; noteStaffTyping("+12025550123", "Maria", true, clock); }; // composer keeps signalling
    expect(await waitWhileStaffTyping("+12025550123", { now: () => clock, sleep })).toEqual({ waitedMs: 120_000, stillTyping: true, typist: "Maria" });
  });
});

describe("scope", () => {
  it("every LeadFlow staff send pauses Instinct, and LeadFlow remembers its own texts before asking Quo", () => {
    // Recorded in the existing manual-send check that runs for both LeadFlow sends; the send procedures are unchanged.
    const trpc = readFileSync("server/_core/trpc.ts", "utf8");
    const middleware = trpc.slice(trpc.indexOf("const customerReplyManualSendMiddleware"), trpc.indexOf("export const publicProcedure"));
    expect(middleware.indexOf("recordStaffSendSafely({ sessionId: input.sessionId, phone: input.phone,")).toBeGreaterThan(middleware.indexOf("await guardClaudeCustomerManualSend("));
    expect(middleware.indexOf("recordStaffSendSafely(")).toBeLessThan(middleware.lastIndexOf("return opts.next();"));
    expect(trpc).toContain('"leads.sendMessage": z.object({'); expect(trpc).toContain('"leads.sendWorkspaceMessage": z.object({');
    const routers = readFileSync("server/routers.ts", "utf8");
    expect(routers).not.toContain("recordStaffText");
    expect(routers).toContain("instinctPause: instinctPauseRouter,");
    const openphone = readFileSync("server/openphone.ts", "utf8");
    expect(openphone.indexOf("rememberLeadflowText(normalizedTo || to, content);")).toBeGreaterThan(-1);
    expect(openphone.indexOf("rememberLeadflowText(normalizedTo || to, content);")).toBeLessThan(openphone.indexOf("quoFetch(", openphone.indexOf("rememberLeadflowText(normalizedTo || to, content);") - 2000));
  });
  it("staff texts typed in the Quo app pause Instinct (live webhook and the sync job)", () => {
    const webhooks = readFileSync("server/webhooks.ts", "utf8");
    expect(webhooks.match(/source: "quo_app"/g)).toHaveLength(2);
    expect(webhooks.match(/isStaffTextFromQuoApp\(/g)!.length).toBeGreaterThanOrEqual(2);
  });
  it("the pause module never sends a text, calls a provider or changes a booking", () => {
    const source = readFileSync("server/instinct/conversationPause.ts", "utf8") + readFileSync("server/leadflowSentTexts.ts", "utf8") + readFileSync("server/instinctPauseRouter.ts", "utf8");
    expect(source).not.toMatch(/sendSms|quoFetch|openphone|stripe|fetch\(|bookingAutopilot|nativeBooking/i);
    expect(readFileSync("server/instinctPauseRouter.ts", "utf8").match(/agentProcedure/g)!.length).toBeGreaterThanOrEqual(5); // signed-in staff only
  });
  it("Instinct checks the pause before answering, waits for typing before saving its reply, and makes no booking change while paused", () => {
    const app = readFileSync("server/instinct/claudeCustomerSmsApplication.ts", "utf8");
    expect(app.indexOf("isInstinctPausedSafely(db, input.fromPhone)")).toBeLessThan(app.indexOf("createClaudeCustomerSmsService({"));
    expect(app).toContain('if (result?.outcome !== "paused") {');
    const service = readFileSync("server/instinct/claudeCustomerSms.ts", "utf8");
    expect(service.indexOf("options.staffHandling.waitWhileTyping(phone)")).toBeLessThan(service.indexOf("const prepared = await options.store.prepare(claim, plan);"));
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
