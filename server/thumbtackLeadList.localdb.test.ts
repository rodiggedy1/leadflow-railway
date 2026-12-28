// Lead list (database cost, owner-approved 2026-12-28) on a REAL local TiDB. Runs only when AGENT_PLANS_TEST_DB points at a
// local throwaway database (mysql://root@127.0.0.1:<port>/<db>); it works in its own scratch database next to it.
// The production code before this change is copied below unchanged (oldListNative). The new code must give exactly the same
// list on the same invented data: before and after the new indexes, with the payload cache cold and warm, and when a lead
// arrives late or with an out-of-order id. It must also stop re-reading payloads it has, and look phones up in one query.
// Invented 555 numbers and names only.
import { readFile } from "fs/promises";
import path from "path";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { projectThumbtackNativeLead, type ThumbtackNativeLeadPayload as NativePayload } from "../shared/thumbtackNativeLead";
import { listNativeThumbtackLeads, resetNativeLeadPayloadCacheForTests } from "./thumbtackLeadRouter";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
const SCRATCH = "dbcost_leadlist_check";
let admin: mysql.Connection;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;

// ---- unchanged copy of the production code before this change (server/thumbtackLeadRouter.ts on main) ----
function namesMatch(left: string, right: string) {
  const a = left.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  const b = right.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  return a.length >= 2 && b.length >= 2 && a[0] === b[0] && (a[1] === b[1] || a[1][0] === b[1][0]);
}
function metadataSessionId(metadata: string | null): number | null {
  try {
    const value = (JSON.parse(metadata ?? "{}") as Record<string, unknown>).sessionId;
    const id = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : null;
    return id && Number.isSafeInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}
function metadataClaimedBy(metadata: string | null): string | null {
  try {
    const value = (JSON.parse(metadata ?? "{}") as Record<string, unknown>).claimedBy;
    return typeof value === "string" && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
}
async function oldListNative(db: any) {
    const rows = (await db.execute(sql`
      SELECT raw_payload
      FROM webhook_events
      WHERE source = ${"thumbtack"} AND event_type = ${"NegotiationCreatedV4"}
      ORDER BY id DESC
      LIMIT 100
    `) as any)[0] as Array<{ raw_payload: string }>;
    const messageRows = (await db.execute(sql`
      SELECT id, metadata, sessionId
      FROM ops_chat_messages
      WHERE channel = ${"command"} AND quickAction = ${"new_lead"}
      ORDER BY id DESC LIMIT 500
    `) as any)[0] as Array<{ id: number; metadata: string | null; sessionId: number | null }>;
    const seen = new Set<string>();
    const leads: Array<Record<string, unknown>> = [];

    for (const row of rows) {
      let payload: NativePayload;
      try { payload = JSON.parse(row.raw_payload) as NativePayload; } catch { continue; }
      const data = payload.data;
      const negotiationId = data?.negotiationID?.trim();
      if (!negotiationId || seen.has(negotiationId)) continue;
      seen.add(negotiationId);
      const customer = data?.customer ?? {};
      const phone = customer.phone?.trim() || null;
      const phoneDigits = phone?.replace(/\D/g, "").slice(-10) ?? "";
      const hasRealPhone = phoneDigits.length === 10;
      const linkedMessage = messageRows.find((message) => {
        try {
          const metadata = JSON.parse(message.metadata ?? "{}") as Record<string, unknown>;
          const cardPhone = typeof metadata.leadPhone === "string" ? metadata.leadPhone : "";
          const cardName = typeof metadata.leadName === "string" ? metadata.leadName : "";
          return hasRealPhone
            ? cardPhone.replace(/\D/g, "").slice(-10) === phoneDigits
            : Boolean(cardName && namesMatch(cardName, [customer.firstName, customer.lastName].filter(Boolean).join(" ")));
        } catch { return false; }
      });
      const linkedSessionId = linkedMessage ? metadataSessionId(linkedMessage.metadata) : null;
      const linkedClaimedBy = linkedMessage ? metadataClaimedBy(linkedMessage.metadata) : null;
      // Card metadata can point to an email/placeholder session even when the
      // card has the real phone. Verify the actual session phone first.
      const sessionRows = hasRealPhone
        ? (await db.execute(sql`
            SELECT id, isBooked, bookedByAgentName FROM conversation_sessions
            WHERE RIGHT(REGEXP_REPLACE(leadPhone, '[^0-9]', ''), 10) = ${phoneDigits}
            ORDER BY id DESC LIMIT 1
          `) as any)[0] as Array<{ id: number; isBooked: number; bookedByAgentName: string | null }>
        : linkedSessionId
        ? (await db.execute(sql`
            SELECT id, isBooked, bookedByAgentName FROM conversation_sessions
            WHERE id = ${linkedSessionId}
            LIMIT 1
          `) as any)[0] as Array<{ id: number; isBooked: number; bookedByAgentName: string | null }>
        : phone
          ? (await db.execute(sql`
              SELECT id, isBooked, bookedByAgentName FROM conversation_sessions
              WHERE leadPhone LIKE ${`%${phone.replace(/[^0-9]/g, "").slice(-10)}`}
              ORDER BY id DESC LIMIT 1
            `) as any)[0] as Array<{ id: number; isBooked: number; bookedByAgentName: string | null }>
          : [];
      const linkedSession = sessionRows[0] ?? null;
      leads.push({
        ...projectThumbtackNativeLead(payload),
        sessionId: hasRealPhone ? linkedSession?.id ?? null : linkedSessionId ?? linkedSession?.id ?? null,
        messageId: linkedMessage?.id ?? null,
        claimedBy: linkedClaimedBy,
        isBooked: linkedSession?.isBooked === 1,
        bookedByAgentName: linkedSession?.bookedByAgentName ?? null,
      });
    }
    return leads;
}
// ---- end of unchanged copy ----

const payload = (id: string, customer: Record<string, string>) => JSON.stringify({ event: { eventType: "NegotiationCreatedV4" },
  data: { negotiationID: id, status: "new", customer, request: { requestID: `r-${id}`, location: { city: "Testville", state: "NY" }, details: [{ question: "Home size", answer: "2 bed 1 bath" }] } } });
const phoneFormats = (n: number) => {
  const local = `555${String(n).padStart(4, "0")}`;
  return [`+1555${local}`, `(555) ${local.slice(0, 3)}-${local.slice(3)}`, `555.${local.slice(0, 3)}.${local.slice(3)}`, `1555${local}`, `555${local}`][n % 5];
};
const first = ["Ava", "Ben", "Cara", "Dev", "Eli", "Fay", "Gus", "Hana"];
const last = ["Quinn", "Ortiz", "Lane", "Park", "Stone", "Moss"];
async function seed() {
  for (const table of ["webhook_events", "ops_chat_messages", "conversation_sessions"]) await pool.query(`DROP TABLE IF EXISTS \`${table}\``);
  await pool.query(`CREATE TABLE webhook_events (id BIGINT AUTO_INCREMENT PRIMARY KEY, source VARCHAR(32), event_type VARCHAR(64),
    event_id VARCHAR(255), from_phone VARCHAR(32), to_phone VARCHAR(32), raw_payload LONGTEXT, processed TINYINT DEFAULT 0,
    processed_at DATETIME NULL, created_at DATETIME)`);
  const schema = await readFile(path.resolve(process.cwd(), "docs", "claude", "staging", "staging-base-schema.sql"), "utf8");
  for (const table of ["ops_chat_messages", "conversation_sessions"]) {
    const start = schema.indexOf(`CREATE TABLE IF NOT EXISTS \`${table}\` (`);
    await pool.query(schema.slice(start, schema.indexOf("\n);", start) + 3));
  }
  // Conversations: several per phone (newest must win), every phone format, booked and not.
  const sessions: unknown[][] = [];
  for (let n = 0; n < 400; n++) sessions.push([phoneFormats(n % 150), `${first[n % 8]} ${last[n % 6]}`, n % 3 === 0 ? 1 : 0, n % 4 === 0 ? "Jo Park" : null, "[]"]);
  sessions.push(["5550042", "Short Number", 0, null, "[]"], ["thumbtack-sms-1766590000", "Cara Lane", 1, "Jo Park", "[]"]);
  await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, isBooked, bookedByAgentName, messageHistory) VALUES ?", [sessions]);
  // Leads: 140 Thumbtack leads (more than the 100 shown), other webhook traffic between them, repeats of the same lead,
  // unreadable payloads, a lead with no id, leads without a phone (matched by name), a short phone (old LIKE fallback).
  const events: unknown[][] = [];
  for (let n = 0; n < 140; n++) {
    const customer: Record<string, string> = { firstName: first[n % 8], lastName: last[n % 6] };
    if (n % 9 !== 0) customer.phone = phoneFormats((n * 7) % 170);
    if (n % 31 === 0) customer.phone = "555-0042";
    events.push(["thumbtack", "NegotiationCreatedV4", n % 23 === 0 ? "{not json" : n % 29 === 0 ? payload(" ", customer) : payload(`neg-${n % 120}`, customer)]);
    events.push(["openphone", "message.received", "{}"], ["thumbtack", "MessageCreatedV4", "{}"]);
  }
  await pool.query("INSERT INTO webhook_events (source, event_type, raw_payload) VALUES ?", [events]);
  // Board lead cards: more than the 500 read, some unreadable, some pointing at other sessions, some claimed.
  const cards: unknown[][] = [];
  for (let n = 0; n < 650; n++) {
    const metadata = n % 37 === 0 ? "not json" : n % 41 === 0 ? "null" : JSON.stringify({
      leadPhone: n % 5 === 0 ? "" : phoneFormats((n * 3) % 170), leadName: `${first[n % 8]} ${last[(n + (n % 2)) % 6]}`,
      sessionId: n % 6 === 0 ? String(n) : n % 7 === 0 ? n : undefined, claimedBy: n % 4 === 0 ? " Jo Park " : undefined });
    cards.push([n % 10 === 0 ? "sales" : "command", "system", "LeadFlow", "New lead", n % 13 === 0 ? "note" : "new_lead", metadata]);
  }
  await pool.query("INSERT INTO ops_chat_messages (channel, authorRole, authorName, body, quickAction, metadata) VALUES ?", [cards]);
}
function counting() {
  const seen: string[] = [];
  const wrapped = { execute: async (query: any) => {
    const text = (db as any).dialect.sqlToQuery(query).sql as string;
    seen.push(text.replace(/\s+/g, " ").trim());
    return db.execute(query);
  } };
  return { wrapped, seen };
}
async function addIndexes() {
  const directory = path.resolve(process.cwd(), "server", "versioned-migrations");
  for (const file of ["0103_add_webhook_events_source_type_index", "0104_add_ops_chat_messages_lookup_indexes", "0105_add_conversation_sessions_phone10", "0106_add_conversation_sessions_phone10_index"]) {
    for (const statement of (await readFile(path.join(directory, `${file}.sql`), "utf8")).split("--> statement-breakpoint")) if (statement.trim()) await pool.query(statement);
  }
  for (const table of ["webhook_events", "ops_chat_messages", "conversation_sessions"]) await pool.query(`ANALYZE TABLE \`${table}\``);
}

run("lead list: same answers, less reading (real local TiDB)", () => {
  beforeAll(async () => {
    admin = await mysql.createConnection({ uri: url! });
    await admin.query(`CREATE DATABASE IF NOT EXISTS \`${SCRATCH}\``);
    pool = mysql.createPool({ uri: url!.replace(/\/[^/?]+(\?|$)/, `/${SCRATCH}$1`), connectionLimit: 4 });
    db = drizzle(pool);
  });
  afterAll(async () => {
    await pool?.end();
    if (admin) { await admin.query(`DROP DATABASE IF EXISTS \`${SCRATCH}\``); await admin.end(); }
  });
  beforeEach(() => resetNativeLeadPayloadCacheForTests());

  it("gives exactly the old list, before and after the indexes, cold and warm", async () => {
    await seed();
    const before = await oldListNative(db);
    expect(before.length).toBeGreaterThan(50);
    expect(before.some(lead => lead.sessionId && lead.messageId && lead.claimedBy && lead.isBooked)).toBe(true);
    expect(before.some(lead => !lead.phone && lead.messageId)).toBe(true);
    expect(await listNativeThumbtackLeads(db)).toEqual(before);
    expect(await listNativeThumbtackLeads(db)).toEqual(before);
    await addIndexes();
    expect(await oldListNative(db)).toEqual(before);
    expect(await listNativeThumbtackLeads(db)).toEqual(before);
    resetNativeLeadPayloadCacheForTests();
    expect(await listNativeThumbtackLeads(db)).toEqual(before);
  });

  it("reads each payload once, and looks every real phone up in one query", async () => {
    await seed();
    await addIndexes();
    const cold = counting();
    await listNativeThumbtackLeads(cold.wrapped);
    expect(cold.seen.filter(text => text.includes("raw_payload"))).toHaveLength(1);
    expect(cold.seen.filter(text => text.includes("RIGHT(REGEXP_REPLACE"))).toHaveLength(1);
    const warm = counting();
    await listNativeThumbtackLeads(warm.wrapped);
    expect(warm.seen.filter(text => text.includes("raw_payload"))).toHaveLength(0);
    const [old] = [counting()];
    await oldListNative(old.wrapped);
    expect(old.seen.filter(text => text.includes("RIGHT(REGEXP_REPLACE")).length).toBeGreaterThan(50);
  });

  it("shows a new lead on the next refresh, including one that commits late with a smaller id", async () => {
    await seed();
    await addIndexes();
    await listNativeThumbtackLeads(db); // warm cache
    const [[top]]: any = await pool.query("SELECT MAX(id) AS id FROM webhook_events");
    // A newer lead with the next id, and a late commit that got a smaller id than the newest lead (TiDB ids are not in
    // commit order across servers): the gap id below sits inside the latest 100, and was never seen before.
    const [[gap]]: any = await pool.query("SELECT id FROM webhook_events WHERE source = 'thumbtack' AND event_type = 'NegotiationCreatedV4' ORDER BY id DESC LIMIT 1 OFFSET 5");
    await pool.query("DELETE FROM webhook_events WHERE id = ?", [Number(gap.id) + 1]);
    await pool.query("INSERT INTO webhook_events (id, source, event_type, raw_payload) VALUES (?, 'thumbtack', 'NegotiationCreatedV4', ?)",
      [Number(gap.id) + 1, payload("neg-late", { firstName: "Late", lastName: "Lead", phone: "+15555550199" })]);
    await pool.query("INSERT INTO webhook_events (id, source, event_type, raw_payload) VALUES (?, 'thumbtack', 'NegotiationCreatedV4', ?)",
      [Number(top.id) + 1, payload("neg-new", { firstName: "New", lastName: "Lead", phone: "+15555550198" })]);
    const after = await listNativeThumbtackLeads(db);
    expect(after.map(lead => lead.negotiationId)).toEqual(expect.arrayContaining(["neg-new", "neg-late"]));
    expect(after).toEqual(await oldListNative(db));
    // A claim, a booking and a new card all show at once (nothing about them is cached).
    await pool.query("UPDATE conversation_sessions SET isBooked = 1, bookedByAgentName = 'Sam Lee' WHERE leadPhone = '+15555550198'");
    await pool.query("INSERT INTO conversation_sessions (leadPhone, leadName, isBooked, bookedByAgentName, messageHistory) VALUES ('+15555550198', 'New Lead', 1, 'Sam Lee', '[]')");
    await pool.query("INSERT INTO ops_chat_messages (channel, authorRole, authorName, body, quickAction, metadata) VALUES ('command', 'system', 'LeadFlow', 'New lead', 'new_lead', ?)",
      [JSON.stringify({ leadPhone: "+15555550198", leadName: "New Lead", claimedBy: "Sam Lee" })]);
    const latest = await listNativeThumbtackLeads(db);
    expect(latest.find(lead => lead.negotiationId === "neg-new")).toMatchObject({ claimedBy: "Sam Lee", isBooked: true, bookedByAgentName: "Sam Lee" });
    expect(latest).toEqual(await oldListNative(db));
  });
});
