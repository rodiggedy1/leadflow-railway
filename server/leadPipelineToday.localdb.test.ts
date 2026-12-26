// "Leads right now" on a REAL local TiDB (owner-approved 2026-12-24). Runs only when AGENT_PLANS_TEST_DB points at a local
// throwaway database (mysql://root@127.0.0.1:<port>/<db>). The AI is a test double: nothing leaves this machine. Invented
// people and 555 numbers. Checks the real SQL, Thumbtack bought-only, the reply rule, and that Maya's reply carries the card
// and nothing in the database changes.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { answerAsMaya, type MayaClient, type MayaDeps, type Teammate } from "./maya/chat";
import { createMayaTools } from "./maya/tools";
import { readLeadPipelineToday } from "./leads/leadPipelineToday";
import { clearLiveCallsForTests, liveCallPhones, markCallLive } from "./leads/liveCalls";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
const NOW = Date.parse("2026-12-24T17:00:00Z"); // noon in New York
const MAYA: Teammate = { name: "Maya", role: "Operations lead", channel: "command", place: "Command Chat" };
const NOTICE = "We couldn't connect you yet. To contact this customer, accept the lead on Thumbtack.";

const toolUse = (name: string, input: Record<string, unknown>) => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: `t-${name}-${Math.random().toString(36).slice(2, 8)}`, name, input }] });
const said = (value: string) => ({ stop_reason: "end_turn", content: [{ type: "text", text: value }] });
let script: any[] = [];
const client: MayaClient = { create: vi.fn(async () => {
  const next = script.shift();
  if (!next) throw new Error("no answer scripted");
  return { usage: { input_tokens: 1, output_tokens: 1 }, ...next } as any;
}) };
const deps: MayaDeps = {
  switchOn: async () => true, client: () => client, model: "test-model", system: async (teammate) => `You are ${teammate.name}.`,
  tools: (message, teammate) => createMayaTools(db, message, { teammate, nowMs: () => NOW, post: { broadcast: deps.broadcast, push: deps.push } }),
  broadcast: vi.fn(), push: vi.fn(async () => undefined),
};
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000);
const history = (items: Array<[string, number, string]>) => JSON.stringify(items.map(([role, minutesAgo, content]) => ({ role, content, ts: NOW - minutesAgo * 60_000 })));

async function lead(values: { phone: string; name: string; source: string; minutesAgo: number; history?: string; stage?: string; isBooked?: number; gclid?: string | null; note?: string | null }) {
  await pool.query(`INSERT INTO conversation_sessions (leadPhone, leadName, leadSource, stage, isBooked, gclid, barkQA, messageHistory, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [values.phone, values.name, values.source, values.stage ?? "AVAILABILITY", values.isBooked ?? 0, values.gclid ?? null,
    values.note ?? null, values.history ?? "[]", at(values.minutesAgo), at(Math.max(0, values.minutesAgo - 1))]);
}
const snapshot = async () => {
  const out: Record<string, number> = {};
  for (const table of ["conversation_sessions", "webhook_events", "bookings", "booking_funnel_records"]) {
    const [[row]]: any = await pool.query(`SELECT COUNT(*) AS n FROM ${table}`);
    out[table] = Number(row.n);
  }
  const [[sum]]: any = await pool.query("SELECT COALESCE(SUM(CRC32(CONCAT_WS('|', id, stage, isBooked, messageHistory))), 0) AS h FROM conversation_sessions");
  out.sessionsHash = Number(sum.h);
  return out;
};

run("Leads right now on a real local TiDB", () => {
  beforeAll(async () => {
    // Same time zone setting as the app's own pool (server/db.ts keeps mysql2's default, local time).
    pool = mysql.createPool({ uri: url!, connectionLimit: 4 });
    db = drizzle(pool);
    await pool.query(`CREATE TABLE IF NOT EXISTS webhook_events (id BIGINT AUTO_INCREMENT PRIMARY KEY, source VARCHAR(32), event_type VARCHAR(64),
      event_id VARCHAR(255), from_phone VARCHAR(32), to_phone VARCHAR(32), raw_payload LONGTEXT, processed TINYINT DEFAULT 0, created_at DATETIME)`);
    for (const table of ["ops_chat_messages", "agents", "conversation_sessions", "webhook_events", "bookings", "booking_funnel_records"]) await pool.query(`DELETE FROM ${table}`);
    await pool.query("INSERT INTO agents (name, email, passwordHash, isActive) VALUES ('Jo Park', 'jo@example.invalid', 'x', 1)");
    // Thumbtack (owner 2026-12-24: bought means the line is connected; lead price does not matter):
    // Ava: no notice came back and she wrote in the inbox copy 4 minutes ago (bought). Ben and Hana: the notice answered our
    // text (not bought, whatever their lead price). Cara: an opportunity text (not bought). Maria: the notice came first, then
    // her own texts and our price (bought later: quoted).
    await lead({ phone: "+15555550101", name: "Ava Quinn", source: "thumbtack", minutesAgo: 150, note: "Thumbtack ID: neg-a", history: history([["assistant", 149, "Hi Ava! This is Maids in Black."]]) });
    await lead({ phone: "+15555550109", name: "Hana Kim", source: "thumbtack", minutesAgo: 100, note: "Thumbtack ID: neg-h", history: history([["assistant", 99, "Hi Hana!"], ["user", 98, NOTICE]]) });
    await lead({ phone: "+15555550101", name: "Ava Quinn", source: "inbound-sms", minutesAgo: 140, history: history([["user", 4, "Friday works, what's the price?"]]) });
    await lead({ phone: "+15555550102", name: "Ben Ortiz", source: "thumbtack", minutesAgo: 120, history: history([["assistant", 119, "Hi Ben!"], ["user", 119, NOTICE]]) });
    await lead({ phone: "+15555550110", name: "Maria Lopez", source: "thumbtack", minutesAgo: 70, history: history([["assistant", 69, "Hi Maria!"], ["user", 69, NOTICE], ["user", 40, "3 bed 2 bath please"], ["assistant", 39, "A standard cleaning is $189."]]) });
    await lead({ phone: "thumbtack-sms-1766590000", name: "Cara", source: "thumbtack-sms", minutesAgo: 110 });
    await pool.query("INSERT INTO webhook_events (source, event_type, raw_payload, created_at) VALUES ('thumbtack', 'NegotiationCreatedV4', ?, ?), ('thumbtack', 'NegotiationCreatedV4', ?, ?), ('thumbtack', 'NegotiationCreatedV4', ?, ?)", [
      JSON.stringify({ data: { negotiationID: "neg-a", leadPrice: "$22.00", customer: { phone: "+15555550101", firstName: "Ava" } } }), at(151),
      JSON.stringify({ data: { negotiationID: "neg-b", leadPrice: "$0.00", customer: { phone: "+15555550102", firstName: "Ben" } } }), at(121),
      JSON.stringify({ data: { negotiationID: "neg-h", leadPrice: "$22.00", customer: { phone: "+15555550109", firstName: "Hana" } } }), at(101)]);
    // Website from a Google ad, quoted; a website lead that booked; a phone caller Madison is talking to; a Yelp lead (left out).
    await lead({ phone: "+15555550104", name: "Dev Shah", source: "form", gclid: "g-test", minutesAgo: 90, history: history([["assistant", 89, "A standard cleaning is $189."]]) });
    await lead({ phone: "+15555550105", name: "Gia Romano", source: "widget", minutesAgo: 80, isBooked: 1, stage: "BOOKED" });
    await pool.query(`INSERT INTO bookings (publicBookingNumber, idempotencyKey, commandHash, source, customerName, customerPhone, customerEmail, serviceId, serviceName, bedrooms, bathrooms, extras, specialRequestNotes, address, requestedLocalDate, requestedLocalTime, requestedTimeZone, requestedStartAt, pricingVersion, firstCleaningTotalCents, priceSnapshot, status, createdAt, updatedAt) VALUES (?, ?, 'h', 'web', ?, ?, 'x@example.invalid', 'standard', 'Standard', 2, 1, '[]', '[]', '1 Test St', '2026-12-28', '10:00', 'America/New_York', 0, 'v1', ?, '{}', 'scheduled', ?, ?)`, ["MIB-T1", "00000000-0000-0000-0000-000000000001", "Gia Romano", "+15555550105", 21450, at(70), at(70)]);
    // A website booking today by someone who isn't one of today's leads (owner 2026-12-25: "count every booking"), and an
    // unfinished website checkout that doesn't count.
    await pool.query(`INSERT INTO bookings (publicBookingNumber, idempotencyKey, commandHash, source, customerName, customerPhone, customerEmail, serviceId, serviceName, bedrooms, bathrooms, extras, specialRequestNotes, address, requestedLocalDate, requestedLocalTime, requestedTimeZone, requestedStartAt, pricingVersion, firstCleaningTotalCents, priceSnapshot, status, createdAt, updatedAt) VALUES (?, ?, 'h', 'full_page', ?, ?, 'x@example.invalid', 'standard', 'Standard', 2, 1, '[]', '[]', '1 Test St', '2026-12-29', '10:00', 'America/New_York', 0, 'v1', ?, '{}', ?, ?, ?)`, ["MIB-T2", "00000000-0000-0000-0000-000000000002", "Nova Test", "+15555550150", 18900, "needs_attention", at(15), at(15)]);
    await pool.query(`INSERT INTO bookings (publicBookingNumber, idempotencyKey, commandHash, source, customerName, customerPhone, customerEmail, serviceId, serviceName, bedrooms, bathrooms, extras, specialRequestNotes, address, requestedLocalDate, requestedLocalTime, requestedTimeZone, requestedStartAt, pricingVersion, firstCleaningTotalCents, priceSnapshot, status, createdAt, updatedAt) VALUES (?, ?, 'h', 'full_page', ?, ?, 'x@example.invalid', 'standard', 'Standard', 2, 1, '[]', '[]', '1 Test St', '2026-12-29', '10:00', 'America/New_York', 0, 'v1', ?, '{}', ?, ?, ?)`, ["MIB-T3", "00000000-0000-0000-0000-000000000003", "Kit Noone", "+15555550151", 30000, "pending_payment", at(12), at(12)]);
    await lead({ phone: "+15555550106", name: "Eli Park", source: "voice", minutesAgo: 30 });
    await lead({ phone: "+15555550107", name: "Fay Lee", source: "yelp", minutesAgo: 20 });
    // Yesterday's lead (not today in New York).
    await lead({ phone: "+15555550108", name: "Hal Yu", source: "form", minutesAgo: 13 * 60 });
    markCallLive("call-local-1", "+15555550106", NOW);
  });
  afterAll(async () => { clearLiveCallsForTests(); await pool?.end(); });

  it("today's leads by source and stage, with the rings", async () => {
    const result = await readLeadPipelineToday(db, NOW, liveCallPhones(NOW));
    expect(result.date).toBe("2026-12-24");
    expect(result.leads.map((l) => [l.name, l.source, l.stage, l.ring])).toEqual([
      ["Ava Quinn", "thumbtack", "talking", "texting"],
      ["Dev Shah", "google", "quoted", null],
      ["Gia Romano", "website", "booked", null],
      ["Maria Lopez", "thumbtack", "quoted", null],
      ["Eli Park", "phone", "talking", "call"],
    ]);
    expect(Object.fromEntries(result.sources.map((s) => [s.source, s.count]))).toEqual({ thumbtack: 2, website: 1, phone: 1, google: 1, bark: 0, followups: 0, past: 0 });
    expect(result.leads.find((l) => l.name === "Gia Romano")?.bookedCents).toBe(21450);
    // Every booking made today counts (owner, 2026-12-26): Gia (a lead), Nova and Kit (waiting for the card: still booked).
    expect(result.otherBookings.map((b) => [b.name, b.bookedCents])).toEqual([["Nova Test", 18900], ["Kit Noone", 30000]]);
    expect(result.bookedCents).toBe(21450 + 18900 + 30000);
    // Lead cost: Ava's $22 Thumbtack lead; Hana's ($22) and Ben's are not bought, so they don't count.
    expect(result.leads.find((l) => l.name === "Ava Quinn")?.costCents).toBe(2200);
    expect(result.costCents).toBe(2200);
    expect(Object.fromEntries(result.stages.map((s) => [s.stage, s.count]))).toEqual({ new: 0, talking: 2, quoted: 2, booked: 1, lost: 0 });
    // Latest activity, newest first: the live call, Ava's reply, Eli calling in, Maria's price...
    expect(result.activity.slice(0, 4).map((a) => [result.leads.find((l) => l.key === a.leadKey)?.name, a.kind])).toEqual([
      ["Eli Park", "call"], ["Ava Quinn", "replied"], ["Eli Park", "new"], ["Maria Lopez", "quoted"],
    ]);
    expect(result.activity.some((a) => a.leadKey.endsWith("5555550109") || a.leadKey.endsWith("5555550102"))).toBe(false);
  });

  it("\"@Maya where are our leads?\": one reply with the card, and nothing in the database changed", async () => {
    const before = await snapshot();
    const [inserted]: any = await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body) VALUES ('command', 'Jo Park', 'office', '@Maya where are our leads right now?')");
    const id = Number(inserted.insertId);
    script = [toolUse("show_lead_pipeline", {}), said("4 leads so far today: Ava is texting and Eli is on a call with Madison.")];
    expect(await answerAsMaya(db, id, deps)).toBe("answered");
    const [rows]: any = await pool.query("SELECT authorName, authorRole, body, metadata FROM ops_chat_messages WHERE id > ? ORDER BY id", [id]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ authorName: "Maya", authorRole: "agent" });
    const metadata = JSON.parse(rows[0].metadata);
    expect(metadata.leadPipeline).toEqual({ date: "2026-12-24" });
    expect(metadata.mayaActions ?? []).toEqual([]);
    expect(await snapshot()).toEqual(before);
  });

  it("a longer reply with the card: a one-line intro with the card, then the rest as a second message", async () => {
    const [inserted]: any = await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body) VALUES ('command', 'Jo Park', 'office', '@Maya how are the leads today?')");
    const id = Number(inserted.insertId);
    script = [toolUse("show_lead_pipeline", {}), said("Here's today so far:\n\nAva is texting and Eli is on a call with Madison. Want me to draft a reply to Ava?")];
    expect(await answerAsMaya(db, id, deps)).toBe("answered");
    const [rows]: any = await pool.query("SELECT authorName, body, metadata, replyToId FROM ops_chat_messages WHERE id > ? ORDER BY id", [id]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ authorName: "Maya", body: "Here's today so far:" });
    expect(JSON.parse(rows[0].metadata).leadPipeline).toEqual({ date: "2026-12-24" });
    expect(rows[1]).toMatchObject({ authorName: "Maya", body: "Ava is texting and Eli is on a call with Madison. Want me to draft a reply to Ava?", metadata: null, replyToId: null });
  });
});
