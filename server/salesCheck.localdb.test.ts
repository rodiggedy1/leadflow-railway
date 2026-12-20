// Sales check on a REAL local TiDB (owner-approved 2026-12-20): every agent's read-only sales_check over LeadFlow's own
// lead records. Runs only when AGENT_PLANS_TEST_DB points at a local throwaway database (mysql://root@127.0.0.1:<port>/<db>).
// Nothing leaves this machine: no texts, no calls. Invented customers and 555 phone numbers only.
// The test creates lead_call_attempts / lead_followup_texts from migrations 0086 / 0087 (existing tables, no new ones).
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

const fakes = vi.hoisted(() => ({ sendSms: vi.fn(async () => ({ success: true, messageId: "MSG_INVENTED" })) }));
vi.mock("./openphone", () => ({ sendSms: fakes.sendSms }));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED" } }));
vi.mock("./sms/appendCsOutboundMessage", () => ({ appendCsOutboundMessage: vi.fn(async () => undefined) }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { type ChatRow, type Teammate } from "./maya/chat";
import { createMayaTools } from "./maya/tools";
import { salesCheck, SALES_CHECKS } from "./maya/salesCheck";
import { easternToMs } from "./leads/leadFollowUpRules";
import { setLeadFollowUp } from "./leads/leadFollowUpStore";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
const NOW = easternToMs(2026, 12, 22, 7, 0); // Tuesday 7:00 AM New York
const MON = (hour: number, minute = 0) => easternToMs(2026, 12, 21, hour, minute);
const HOUR = 60 * 60 * 1000;
const TABLES = ["conversation_sessions", "quote_leads", "lead_call_attempts", "lead_followup_texts", "booking_funnel_records", "bookings", "ops_chat_messages"];
const BLOOM: Teammate = { name: "Bloom", role: "New inquiries", channel: "sales", place: "the Sales board" };
const RAFAEL: Teammate = { name: "Rafael", role: "Sales lead", channel: "sales", place: "the Sales board" };

const phone = (n: number) => `+1202555${3000 + n}`;
const key = (n: number) => `202555${3000 + n}`;
const history = (...items: Array<[string, number, string]>) => JSON.stringify(items.map(([role, ts, content]) => ({ role, ts, content })));
async function session(name: string, n: number, at: number, extra: Record<string, unknown> = {}) {
  const row = { leadName: name, leadPhone: phone(n), stage: "QUOTE_SENT", messageHistory: "[]", leadSource: "form", quotedPrice: "180", serviceType: "Standard Cleaning",
    createdAt: new Date(at), updatedAt: new Date(at), ...extra };
  const columns = Object.keys(row);
  await pool.query(`INSERT INTO conversation_sessions (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, Object.values(row));
}
let callSeq = 0;
async function call(n: number, at: number, direction: "outgoing" | "incoming", outcome = "no_answer") {
  callSeq += 1;
  await pool.query(`INSERT INTO lead_call_attempts (callKey, source, sessionId, leadPhone, direction, agentName, startedAtMs, durationSec, outcome, createdAtMs, updatedAtMs)
    VALUES (?, 'quo', NULL, ?, ?, 'Tia', ?, 0, ?, ?, ?)`, [`test-call-${callSeq}`, key(n), direction, at, outcome, at, at]);
}
async function counts() {
  const result: Record<string, number> = {};
  for (const table of TABLES) { const [rows]: any = await pool.query(`SELECT COUNT(*) AS n FROM \`${table}\``); result[table] = Number(rows[0].n); }
  return result;
}
const row = (authorName: string): ChatRow => ({ id: 1, channel: "sales", cleanerJobId: null, dmThread: null, authorName, authorRole: "office",
  body: "sales?", quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date(NOW) });
const names = (section: any) => section.items.map((item: any) => item.customer).sort();

run("sales check on a real local TiDB", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 8 }) // the app's own setting (server/db.ts: local time);
    db = drizzle(pool);
    for (const [table, file] of [["lead_call_attempts", "0086_create_lead_call_attempts"], ["lead_followup_texts", "0087_create_lead_followup_texts"]]) {
      await pool.query(`DROP TABLE IF EXISTS ${table}`);
      await pool.query(readFileSync(new URL(`./versioned-migrations/${file}.sql`, import.meta.url), "utf8"));
    }
    for (const table of TABLES) await pool.query(`DELETE FROM \`${table}\``);

    // Ana: website quote 3 hours ago, our price text, never called (the first call comes when the office opens).
    await session("Ana Invented", 1, NOW - 3 * HOUR, { messageHistory: history(["assistant", NOW - 3 * HOUR, "Hi Ana! Your cleaning is $180."]) });
    await pool.query("INSERT INTO quote_leads (name, phone, serviceType, bedrooms, bathrooms, createdAt) VALUES ('Ana Invented', ?, 'Standard Cleaning', '2', '1', ?)", [phone(1), new Date(NOW - 3 * HOUR)]);
    // Ben: Thumbtack, texted back last night and nobody answered; claimed by Tia.
    await session("Ben Invented", 2, MON(14), { leadSource: "thumbtack", assignedAgentName: "Tia",
      messageHistory: history(["assistant", MON(14), "Hi Ben, it's $210"], ["user", MON(18), "Can you come Friday?"]) });
    // Cara: we called, then she called us back and nobody picked up.
    await session("Cara Invented", 3, MON(10), { messageHistory: history(["assistant", MON(10), "Hi Cara!"]) });
    await call(3, MON(10, 5), "outgoing");
    await call(3, MON(17), "incoming");
    // Eve: a week ago she was checking with her husband; follow-up was due yesterday.
    const eveAt = easternToMs(2026, 12, 15, 10, 0);
    await session("Eve Invented", 4, eveAt, { messageHistory: history(["assistant", eveAt, "Hi Eve!"], ["user", eveAt + 30 * 60_000, "Let me check with my husband"], ["assistant", eveAt + 31 * 60_000, "Sure!"]) });
    await setLeadFollowUp(db as any, { phone: phone(4), sessionId: null, dueAtMs: MON(10), reason: "Checking with her husband", byName: "Instinct", byAgentId: null, setAtMs: eveAt + 30 * 60_000 }, eveAt + 30 * 60_000);
    // Hal: got the booking link and started paying, didn't finish.
    await session("Hal Invented", 5, MON(13), { messageHistory: history(["assistant", MON(13), "Hi Hal, it's $180"], ["user", MON(13, 30), "Book me"],
      ["assistant", MON(15), "Here you go: https://quote.example.com/book/mib-hal-1a2b3c4d5e"]) });
    await pool.query(`INSERT INTO booking_funnel_records (publicFunnelNumber, idempotencyKey, commandHash, source, stage, customerName, customerPhone, firstCleaningTotalCents, createdAt, updatedAt)
      VALUES ('mib-hal-1a2b3c4d5e', 'idem-hal-000000000000000000000000001', REPEAT('a', 64), 'customer-booking-link', 'payment_incomplete', 'Hal Invented', ?, 18000, ?, ?)`,
      [phone(5), new Date(MON(15)), new Date(MON(15, 10))]);
    // Kim: lost (timing). Leo: booked yesterday.
    await session("Kim Invented", 6, MON(11), { stage: "LOST", lostReason: "timing" });
    await session("Leo Invented", 7, MON(12), { stage: "BOOKED", isBooked: 1, bookedAt: new Date(MON(15)), bookedAmount: 180 });
    // Quinn: a website quote whose conversation is missing (quote record only).
    await pool.query("INSERT INTO quote_leads (name, phone, serviceType, bedrooms, bathrooms, createdAt) VALUES ('Quinn Invented', ?, 'Deep Cleaning', '3', '2', ?)", [phone(8), new Date(MON(13))]);
    // Not a lead: a customer-service thread (not a lead source) is left out.
    await session("Cs Invented", 9, MON(9), { leadSource: "cs-inbound", messageHistory: history(["user", MON(9), "Hi"]) });
  });
  afterAll(async () => { await pool?.end(); });

  it("finds every kind of lead from the real tables, website quotes with no conversation included", async () => {
    const report: any = await salesCheck(db, NOW);
    expect(names(report.new_not_called)).toEqual(["Ana Invented", "Hal Invented", "Quinn Invented"]);
    expect(report.new_not_called.items.find((item: any) => item.customer === "Ana Invented")).toMatchObject({ source: "Website quote", textedByUs: true, phone: "(202) 555-3001" });
    expect(names(report.waiting_on_us)).toEqual(["Ben Invented"]);
    expect(names(report.missed_calls)).toEqual(["Cara Invented"]);
    expect(names(report.unclaimed)).toEqual(["Ana Invented", "Cara Invented", "Eve Invented", "Hal Invented"]);
    expect(report.follow_ups_due.items).toEqual([expect.objectContaining({ customer: "Eve Invented", kind: "follow-up", overdue: true, why: "Checking with her husband" })]);
    expect(names(report.started_paying)).toEqual(["Hal Invented"]);
    expect(names(report.lost_leads)).toEqual(["Kim Invented"]);
    expect(report.lost_leads.items[0].reason).toBe("Timing");
    // Monday: Ben, Cara, Hal, Kim, Leo and Quinn's quote (Ana came in this morning, Eve last week).
    expect(report.yesterday_results).toMatchObject({ date: "2026-12-21", newLeads: 6, bookedSoFar: 1, lostSoFar: 1, bookingRate: "17%" });
    expect(report.yesterday_results.leadBookingsMadeYesterday).toEqual({ total: 1, items: [{ customer: "Leo Invented", source: "Website quote", amount: "$180" }] });
    const everyone = SALES_CHECKS.filter((check) => check !== "yesterday_results").flatMap((check) => report[check].items.map((item: any) => item.customer));
    expect(everyone).not.toContain("Cs Invented");
  });

  it("Bloom and Rafael can run it from chat (all or some checks); nothing is written, texted or called", async () => {
    const before = await counts();
    for (const teammate of [BLOOM, RAFAEL]) {
      const tools = await createMayaTools(db, row("Jo Park"), { teammate, nowMs: () => NOW });
      expect(tools.definitions.some((tool) => tool.name === "sales_check")).toBe(true);
      const all: any = (await tools.run("sales_check", {})).output;
      expect(Object.keys(all)).toEqual(["today", "yesterday", "note", ...SALES_CHECKS]);
      const some: any = (await tools.run("sales_check", { checks: ["follow_ups_due", "calls_due", "not_a_check"] })).output;
      expect(Object.keys(some)).toEqual(["today", "yesterday", "note", "follow_ups_due", "calls_due"]);
    }
    expect(await counts()).toEqual(before);
    expect(fakes.sendSms).not.toHaveBeenCalled();
    const source = readFileSync(new URL("./maya/salesCheck.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/\bdb\.(insert|update|delete)\(|\b(INSERT|UPDATE|DELETE|REPLACE)\s/);
    expect(source).not.toMatch(/sendSms|openphone|startAgentCall/i);
  });
});
