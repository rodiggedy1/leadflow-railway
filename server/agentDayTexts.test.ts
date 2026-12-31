/**
 * Owner-approved 2026-12-21 ("60 days is fine. go ahead and do both"):
 *  1. The size limit: an agent request never grows past what the AI can take in; the agent answers with what it read
 *     and says what it didn't get to. A failure note says the reason in plain words when it is a known one.
 *  2. day_texts: a day's customers' texts (last 60 days) and recorded complaints in one read-only call.
 * Offline, invented data, fakes only: no database, no AI, nothing sent.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { MAYA_REQUEST_CHAR_LIMIT, SIZE_LIMIT_RESULT, failedText, plainFailureReason, runMayaTurn, type MayaClient } from "./maya/chat";
import { DAY_TEXTS_MAX_CHARS, dayTexts } from "./maya/dayTexts";
import { createMayaTools } from "./maya/tools";
import { READ_TOOL_PAGES } from "./maya/pageAccess";
import { BOARD_TEAM_ROSTER } from "../shared/boardTeams";

const NOW = Date.parse("2026-12-21T17:00:00Z"); // Mon Dec 21, 12:00 PM New York
const TODAY = "2026-12-21";
const DAY = 86_400_000;
const read = (file: string) => readFileSync(file, "utf8");
const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => { const path = join(dir, name); return statSync(path).isDirectory() ? walk(path) : [path]; });

function fakeClient(answers: Array<Record<string, unknown>>): MayaClient & { calls: any[] } {
  const calls: any[] = [];
  return { calls, create: vi.fn(async (params: any) => { calls.push(JSON.parse(JSON.stringify(params))); const next = answers.shift(); if (!next) throw new Error("no answer scripted");
    return { usage: { input_tokens: 10, output_tokens: 5 }, ...next } as any; }) };
}
const text = (value: string) => ({ stop_reason: "end_turn", content: [{ type: "text", text: value }] });
const toolUses = (...calls: Array<[string, string]>) => ({ stop_reason: "tool_use", content: calls.map(([id, name]) => ({ type: "tool_use", id, name, input: {} })) });
const base = { model: "claude-sonnet-5-5", system: "You are Grant.", tools: [{ name: "read_customer", description: "x", input_schema: { type: "object" as const, properties: {} } }] };

beforeEach(() => { vi.clearAllMocks(); vi.spyOn(console, "warn").mockImplementation(() => undefined); });

describe("the size limit", () => {
  it("small lookups are untouched", async () => {
    const client = fakeClient([toolUses(["a", "read_customer"]), text("Done.")]);
    const result = await runMayaTurn({ ...base, client, conversation: [{ role: "user", content: "Jo: check Dana" }], runTool: async () => ({ output: { ok: 1 } }) });
    expect(result.ok).toBe(true);
    expect(client.calls[1].messages.at(-1).content[0]).toMatchObject({ tool_use_id: "a", content: '{"ok":1}' });
    expect(client.calls[1].tool_choice).toBeUndefined();
  });
  it("a lookup that would pass the limit is not added; the agent answers with what it has, without tools", async () => {
    const big = "x".repeat(Math.floor(MAYA_REQUEST_CHAR_LIMIT * 0.6));
    let customer = 0;
    const client = fakeClient([toolUses(["a", "read_customer"]), toolUses(["b", "read_customer"], ["c", "read_customer"]), text("Here is what I found; I didn't get to two customers.")]);
    const result = await runMayaTurn({ ...base, client, conversation: [{ role: "user", content: "Jo: check tomorrow's customers" }], runTool: async () => ({ output: { customer: ++customer, history: `${customer}${big}` } }) });
    // (Each customer's history is different: answers that differ in only a few values are given as what changed, AI cost Phase 1.)
    expect(result).toMatchObject({ ok: true, text: "Here is what I found; I didn't get to two customers." });
    // The first lookup fits; the next two would pass the limit, so neither is added.
    const last = client.calls[2];
    const results = last.messages.at(-1).content;
    expect(results).toHaveLength(2);
    expect(results[0]).toEqual({ type: "tool_result", tool_use_id: "b", is_error: true, content: SIZE_LIMIT_RESULT });
    expect(results[1]).toMatchObject({ type: "tool_result", tool_use_id: "c", is_error: true, content: SIZE_LIMIT_RESULT });
    expect(last.tool_choice).toEqual({ type: "none" });
    expect(JSON.stringify(last.messages).length + base.system.length + JSON.stringify(base.tools).length).toBeLessThan(MAYA_REQUEST_CHAR_LIMIT);
    expect(client.calls[1].tool_choice).toBeUndefined();
  });
  it("the limit stays well under the AI's own limit (about 4 characters a token, 1,000,000 tokens)", () => {
    expect(MAYA_REQUEST_CHAR_LIMIT).toBe(400_000);
    expect(SIZE_LIMIT_RESULT).toMatch(/Answer now with what you have/);
  });
});

describe("failure notes say the reason in plain words", () => {
  const grant = { name: "Grant", channel: "sales", place: "#sales" } as any;
  const maya = { name: "Maya", channel: "command", place: "Command Chat" } as any;
  it("too big, cut off and declined get plain words", () => {
    expect(plainFailureReason("AI call failed: 400 prompt is too long: 1204312 tokens > 1000000 maximum")).toMatch(/request was too big/);
    expect(plainFailureReason("AI call failed: 413 request_too_large")).toMatch(/request was too big/);
    expect(plainFailureReason("the answer was cut off")).toMatch(/too long to finish/);
    expect(failedText(grant, "AI call failed: 400 prompt is too long")).toBe("Grant couldn't answer this one (the request was too big: ask about fewer customers or a shorter period).");
  });
  it("any other reason, or none, keeps the note exactly as before", () => {
    expect(plainFailureReason("AI call failed: 529 overloaded")).toBeNull();
    expect(plainFailureReason(undefined)).toBeNull();
    expect(failedText(grant, "AI call failed: 529 overloaded")).toBe(failedText(grant));
    expect(failedText(grant)).toBe("Grant couldn't answer this one (the AI call failed).");
    expect(failedText(maya, "nothing to answer")).toBe(failedText(maya));
  });
});

// ---- day_texts ----
/** Raw reads answer in order: the day's jobs, the conversations, the complaints. Any write throws. */
const fakeDb = (...executes: unknown[][]) => {
  const raw = [...executes];
  const writes = () => { throw new Error("no writes"); };
  return { execute: vi.fn(async () => [raw.shift() ?? []]), select: writes, insert: writes, update: writes, delete: writes, transaction: writes, left: () => raw.length };
};
const job = (id: number, name: string, phone: string | null, over: Record<string, unknown> = {}) => ({ id, bookingId: 900 + id, customerName: name, customerPhone: phone,
  serviceDateTime: "2026-12-22 09:00", serviceName: "Standard", teamName: "Team A", bookingStatus: "booked", ...over });
const turn = (role: string, content: string, daysAgo: number, over: Record<string, unknown> = {}) => ({ role, content, ts: NOW - daysAgo * DAY, ...over });

describe("day_texts: a day's customers' texts and complaints", () => {
  it("tomorrow by default; the day's active cleanings, grouped per customer; texts of the last 60 days, newest first, from every conversation", async () => {
    const db = fakeDb(
      [job(1, "Dana Reyes", "(202) 555-0101"), job(2, "Dana Reyes", "+1 202 555 0101", { serviceDateTime: "2026-12-22 14:00" }), job(3, "Rosa Diaz", "2025550102"),
        job(4, "Cancelled Carl", "2025550103", { bookingStatus: "Cancelled" }), job(5, "No Phone", null)],
      [
        { id: 11, leadPhone: "+12025550101", messageHistory: JSON.stringify([turn("user", "Please don't send Team B again, they missed the kitchen.", 20), turn("assistant", "So sorry, noted!", 20, { senderName: "Ana" }), turn("user", "old text", 61)]) },
        { id: 12, leadPhone: "2025550101", messageHistory: [turn("customer", "Can you come at 9 sharp? I leave at 11.", 2), { role: "user", content: "no date" }, turn("system", "internal", 1)] },
      ],
      [{ reportedAtMs: NOW - 20 * DAY, channel: "sms", category: "missed_area", severity: "medium", evidenceQuote: "they missed the kitchen", status: "resolved",
        recleanStatus: "done", refundStatus: "none", phone: "+1 (202) 555-0101", teamName: "Team B" }, { reportedAtMs: NOW, phone: "2025559999", category: "x" }],
    );
    const result = await dayTexts(db, {}, TODAY, NOW) as any;
    expect(result.date).toBe("2026-12-22");
    expect(result.lookBackDays).toBe(60);
    expect(result.customers.map((c: any) => c.customer)).toEqual(["Dana Reyes", "Rosa Diaz"]);
    const dana = result.customers[0];
    expect(dana.cleanings.map((c: any) => c.time)).toEqual(["2026-12-22 09:00", "2026-12-22 14:00"]);
    expect(dana.texts.map((t: any) => [t.from, t.text])).toEqual([
      ["customer", "Can you come at 9 sharp? I leave at 11."], ["Ana", "So sorry, noted!"], ["customer", "Please don't send Team B again, they missed the kitchen."]]);
    expect(dana.textsInPeriod).toBe(3);
    expect(dana.complaints).toEqual([expect.objectContaining({ category: "missed_area", said: "they missed the kitchen", team: "Team B", reclean: "done" })]);
    expect(result.customers[1]).toMatchObject({ textsInPeriod: 0, texts: [], complaints: [] });
    expect(result.customersWithoutPhone).toEqual(["No Phone"]);
    expect(result).toMatchObject({ customersWithTexts: 1, customersWithComplaints: 1 });
    expect(db.left()).toBe(0);
  });
  it("a date and a shorter look-back can be asked for; the look-back is capped at 90 days", async () => {
    const db = fakeDb([job(1, "Dana Reyes", "2025550101")], [{ id: 1, leadPhone: "2025550101", messageHistory: [turn("user", "recent", 3), turn("user", "older", 10)] }], []);
    const result = await dayTexts(db, { date: "2026-12-24", days: 7 }, TODAY, NOW) as any;
    expect(result).toMatchObject({ date: "2026-12-24", lookBackDays: 7 });
    expect(result.customers[0].texts.map((t: any) => t.text)).toEqual(["recent"]);
    expect((await dayTexts(fakeDb([]), { days: 500 }, TODAY, NOW) as any).lookBackDays).toBe(90);
    expect(await dayTexts(fakeDb(), { date: "Dec 24" }, TODAY, NOW)).toEqual({ error: "Give the date as YYYY-MM-DD." });
  });
  it("an empty day answers at once without reading texts", async () => {
    const db = fakeDb([]);
    expect(await dayTexts(db, {}, TODAY, NOW)).toMatchObject({ date: "2026-12-22", customers: [], count: 0 });
    expect(db.execute).toHaveBeenCalledTimes(1);
  });
  it("long texts are cut; a very busy day shows fewer of each customer's newest texts so the answer stays small", async () => {
    const jobs = Array.from({ length: 30 }, (_, i) => job(i + 1, `Customer ${i + 1}`, `20255502${String(i).padStart(2, "0")}`));
    const sessions = jobs.map((j, i) => ({ id: i, leadPhone: j.customerPhone, messageHistory: Array.from({ length: 50 }, (_, k) => turn("user", `${k} `.repeat(300), k * 0.5)) }));
    const result = await dayTexts(fakeDb(jobs, sessions, []), {}, TODAY, NOW) as any;
    expect(result.customers).toHaveLength(30);
    expect(result.customers[0].texts[0].text.length).toBeLessThanOrEqual(400);
    expect(result.newestTextsShownPerCustomer).toBeLessThan(40);
    expect(result.customers[0].texts).toHaveLength(result.newestTextsShownPerCustomer);
    expect(result.customers[0]).toMatchObject({ textsInPeriod: 50, olderTextsNotShown: 50 - result.newestTextsShownPerCustomer });
    expect(result.customers[0].texts[0].text.startsWith("0 0")).toBe(true);
    expect(JSON.stringify(result.customers).length).toBeLessThanOrEqual(DAY_TEXTS_MAX_CHARS);
  });
  it("every text when the answer fits (owner, 2026-12-27: \"Remove the caps that hide data\"): 60 texts in, 60 out", async () => {
    const jobs = [job(1, "Dana Reyes", "2025550101"), job(2, "Rosa Diaz", "2025550102")];
    const sessions = jobs.map((j, i) => ({ id: i, leadPhone: j.customerPhone, messageHistory: Array.from({ length: 60 }, (_, k) => turn("user", `text ${k}`, k * 0.5)) }));
    const result = await dayTexts(fakeDb(jobs, sessions, []), {}, TODAY, NOW) as any;
    expect(result.newestTextsShownPerCustomer).toBe("all");
    for (const customer of result.customers) {
      expect(customer.texts).toHaveLength(60);
      expect(customer).toMatchObject({ textsInPeriod: 60 });
      expect(customer.olderTextsNotShown).toBeUndefined();
    }
  });
});

describe("day_texts is on every board, read-only", () => {
  const message = { id: 500, channel: "command", cleanerJobId: null, dmThread: null, authorName: "Jo Park", authorRole: "office", body: "hi",
    quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date(NOW) };
  const toolsFor = (channel: string, db: unknown) => createMayaTools(db, { ...message, channel }, { nowMs: () => NOW,
    teammate: channel === "command" ? { name: "Maya", channel, place: "Command Chat" } : { name: BOARD_TEAM_ROSTER[channel]!.team[0]!.name, channel, place: "a board" } } as any);
  it("every board has it, it is mapped to the Inbox page, and running it records no action", async () => {
    for (const channel of ["command", ...Object.keys(BOARD_TEAM_ROSTER)]) {
      expect((await toolsFor(channel, fakeDb())).definitions.map((tool) => tool.name), channel).toContain("day_texts");
    }
    expect(READ_TOOL_PAGES.day_texts).toBe("inbox");
    expect(read("server/maya/tools.ts")).toMatch(/const READ_ONLY = \[[^\]]*"day_texts"/);
    const { run } = await toolsFor("sales", fakeDb([]));
    const result = await run("day_texts", {});
    expect(result.action).toBeUndefined();
    expect(result.output).toMatchObject({ date: "2026-12-22", count: 0 });
  });
  it("the reader only reads, and Instinct (the AI that texts customers) never gets it", () => {
    expect(read("server/maya/dayTexts.ts")).not.toMatch(/\.(insert|update|delete)\(|sendSms|send\(|stripe\./i);
    const files = walk("server/instinct").concat(["server/boardAgentContext.ts"]).filter((file) => file.endsWith(".ts") && !file.includes(".test."));
    for (const file of files) expect(read(file), file).not.toMatch(/dayTexts|day_texts/);
  });
});
