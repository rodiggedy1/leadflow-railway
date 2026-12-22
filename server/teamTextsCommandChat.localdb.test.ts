// Team texts in Command Chat (owner-approved 2026-12-19): "don't make mistakes on who the teams are". The text list names a
// team from its own ACTIVE cleaner profile (matched by phone), never from the conversation's own name, and customers stay
// customers. End to end on a REAL local throwaway TiDB; invented data only; nothing is sent. Runs only when ETA_TEST_DB
// points at 127.0.0.1; skipped otherwise.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

vi.mock("./db", async importOriginal => ({ ...(await importOriginal<object>()), getDb: async () => (globalThis as any).__teamTextsTestDb }));
vi.mock("./_core/agentAuth", async importOriginal => ({ ...(await importOriginal<object>()),
  getAgentFromRequest: async () => ({ agentId: 7, agentName: "Jane Office (fictional)", agentEmail: "jane@example.invalid", isAdmin: true }) }));

const url = process.env.ETA_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
const NOW = Date.now();
const ctx = { req: { headers: {}, originalUrl: "/test" }, res: {} } as any;

async function textedIn(phone: string, leadName: string, text: string, csQueue: string | null = null) {
  const history = JSON.stringify([{ role: "user", content: text, ts: NOW - 60_000 }]);
  const [result] = await pool.query(`INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory, lastMessageRole, lastMessageTs, lastMessageText, csQueue)
    VALUES (?, ?, ?, 'user', ?, ?, ?)`, [phone, leadName, history, NOW - 60_000, text, csQueue]) as any;
  return Number(result.insertId);
}
const profile = (name: string, phone: string, isActive = 1) =>
  pool.query("INSERT INTO cleaner_profiles (name, phone, isActive) VALUES (?, ?, ?)", [name, phone, isActive]);

run("team texts: who the teams are (real local TiDB)", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 4 });
    (globalThis as any).__teamTextsTestDb = drizzle(pool);
  });
  afterAll(async () => { await pool?.end(); });

  it("names each team from its active cleaner profile, ignores inactive profiles, and keeps customers as customers", async () => {
    // An old, inactive profile on the same phone must never name the team; the active one does (formats differ on purpose).
    await profile("Old Crew (fictional, inactive)", "+1 (202) 555-0142", 0);
    await profile("Team Ana (fictional)", "202-555-0142");
    await profile("Team Ana Duplicate (fictional)", "(202) 555-0142");
    await profile("Team Luz (fictional)", "+12025550188");
    const ana = await textedIn("+12025550142", "Wrong Name On Conversation", "Lockbox code?");
    const luz = await textedIn("(202) 555-0188", "", "Can we start at 10:30?");
    const customer = await textedIn("+12025550199", "Invented Customer", "Can you come Tuesday?");
    // Put in the Teams queue by staff, but no active profile: still a team, named as the conversation is.
    const queued = await textedIn("+12025550177", "Rosa crew (fictional)", "Running late", "Teams");

    const { commandCenterRouter } = await import("./commandCenterRouter");
    const inbox = await commandCenterRouter.createCaller(ctx).listCommandChatInbox();
    const byId = new Map(inbox.map((row: any) => [row.id, row]));

    expect(byId.get(ana)).toMatchObject({ personType: "team", teamName: "Team Ana (fictional)" });
    expect(byId.get(luz)).toMatchObject({ personType: "team", teamName: "Team Luz (fictional)" });
    expect(byId.get(customer)).toMatchObject({ personType: "customer", teamName: null });
    expect(byId.get(queued)).toMatchObject({ personType: "team", teamName: null, leadName: "Rosa crew (fictional)" });
  });

  it("team text events are read only and come from the team conversations asked for", async () => {
    const [[before]] = await pool.query("SELECT COUNT(*) AS n, MAX(updatedAt) AS u FROM conversation_sessions") as any;
    const [[anaRow]] = await pool.query("SELECT id FROM conversation_sessions WHERE leadPhone = '+12025550142'") as any;
    const { commandCenterRouter } = await import("./commandCenterRouter");
    const events = await commandCenterRouter.createCaller(ctx).listInboundTeamSmsEvents({ sessionIds: [Number(anaRow.id)] });
    expect(events.map((event: any) => [event.sessionId, event.body])).toEqual([[Number(anaRow.id), "Lockbox code?"]]);
    const [[after]] = await pool.query("SELECT COUNT(*) AS n, MAX(updatedAt) AS u FROM conversation_sessions") as any;
    expect(after).toEqual(before);
  });
});
