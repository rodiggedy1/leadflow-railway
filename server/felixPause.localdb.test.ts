// Felix on his own (owner, 2026-12-30) on a REAL local TiDB. Runs only when AGENT_PLANS_TEST_DB points at a local throwaway
// database (mysql://root@127.0.0.1:<port>/<db>) with the LeadFlow tables. The AI is scripted; texts are test doubles: nothing
// leaves this machine. Invented people and numbers.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

const fakes = vi.hoisted(() => ({ sendSms: vi.fn(async () => ({ success: true, messageId: "MSG_INVENTED" })) }));
vi.mock("./openphone", () => ({ sendSms: fakes.sendSms }));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED", ownerOpenId: "owner-open-id-invented" } }));
vi.mock("./sms/appendCsOutboundMessage", () => ({ appendCsOutboundMessage: vi.fn(async () => undefined) }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { appSettings, opsChatMessages } from "../drizzle/schema";
import { type MayaClient } from "./maya/chat";
import { createMayaTools } from "./maya/tools";
import { followThroughNewCards, forgetNeverPickedUp, type FollowThroughDeps } from "./maya/followThrough";
import { felixSwitch, FELIX_ON_OWN_SETTING, type FelixSwitch } from "./maya/felixPause";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
const NOW = Date.now();

const asked: string[] = [];
const client: MayaClient = { create: vi.fn(async (params: any) => {
  const who = JSON.stringify(params.system).match(/You are (\w+)\./)?.[1] ?? "?";
  if (!asked.length || asked[asked.length - 1] !== who) asked.push(who);
  const done = params.messages.some((m: any) => Array.isArray(m.content) && m.content.some((c: any) => c.type === "tool_result"));
  return (done ? { stop_reason: "end_turn", content: [{ type: "text", text: "Done." }] }
    : { stop_reason: "tool_use", content: [{ type: "tool_use", id: `t-${Math.random().toString(36).slice(2, 8)}`, name: "finish_card", input: { outcome: "handled", summary: "Looked at it." } }] }) as any;
}) };
let felix: FelixSwitch = { on: false, since: null };
const deps: FollowThroughDeps = {
  switchOn: async () => true, felix: async () => felix, client: () => client, model: "test-model", system: async (teammate) => `You are ${teammate.name}.`,
  tools: (message, teammate) => createMayaTools(db, message, { teammate, nowMs: () => NOW, post: { broadcast: deps.broadcast, push: deps.push }, continueAfterCall: async () => undefined }),
  broadcast: vi.fn(), push: vi.fn(async () => undefined),
};

async function card(quickAction: string, ageMs: number): Promise<number> {
  const [result]: any = await db.insert(opsChatMessages).values({ channel: "command", authorName: "System", authorRole: "system", body: `Card ${quickAction}`,
    quickAction, createdAt: new Date(NOW - ageMs) } as any);
  return Number(result.insertId);
}
async function replies(id: number): Promise<any[]> {
  const [rows]: any = await pool.query("SELECT authorName FROM ops_chat_messages WHERE threadParentId = ?", [id]);
  return rows;
}
async function sweep() { for (let i = 0; i < 4; i++) await followThroughNewCards(db, deps, NOW); }

run("Felix on his own, on a real local TiDB", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 8, timezone: "Z" });
    db = drizzle(pool);
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => {
    await pool.query("DELETE FROM ops_chat_messages");
    await pool.query("DELETE FROM app_settings WHERE `key` = ?", [FELIX_ON_OWN_SETTING]);
    asked.length = 0; felix = { on: false, since: null }; forgetNeverPickedUp();
  });

  it("off: Felix's card is left for people (nobody else takes it); another teammate's card is picked up as before", async () => {
    const felixCard = await card("possible_noshow", 2 * 60_000);
    const mayaCard = await card("cron_error", 2 * 60_000);
    await sweep();
    expect(asked).not.toContain("Felix");
    expect(asked).toContain("Maya");
    expect(await replies(felixCard)).toEqual([]);
    expect((await replies(mayaCard)).map((r) => r.authorName)).toContain("Maya");
    // The card itself is still there, open, unchanged.
    const [[row]]: any = await pool.query("SELECT body, cardStatus, metadata FROM ops_chat_messages WHERE id = ?", [felixCard]);
    expect(row).toMatchObject({ body: "Card possible_noshow", metadata: null });
  });

  it("on again: Felix picks up cards made from then on, not the ones from while he was off", async () => {
    const before = await card("stale_eta", 2 * 60_000);
    const after = await card("possible_noshow", 60_000);
    felix = { on: true, since: NOW - 90_000 };
    await sweep();
    expect(await replies(before)).toEqual([]);
    expect((await replies(after)).map((r) => r.authorName)).toContain("Felix");
  });

  it("the saved switch: no row reads as off; the Settings value turns him on from that moment", async () => {
    // getSetting reads the app's own database connection; here the value is read through the same table the switch writes.
    const readLocal = async (key: string, fallback: string) => {
      const [rows]: any = await pool.query("SELECT value FROM app_settings WHERE `key` = ? LIMIT 1", [key]);
      return rows[0]?.value ?? fallback;
    };
    expect(await felixSwitch(readLocal)).toEqual({ on: false, since: null });
    await db.insert(appSettings).values({ key: FELIX_ON_OWN_SETTING, value: `on:${NOW}`, label: "Felix works on his own", description: "test", fieldType: "text" } as any)
      .onDuplicateKeyUpdate({ set: { value: `on:${NOW}` } });
    expect(await felixSwitch(readLocal)).toEqual({ on: true, since: NOW });
    await db.insert(appSettings).values({ key: FELIX_ON_OWN_SETTING, value: "off", label: "Felix works on his own", description: "test", fieldType: "text" } as any)
      .onDuplicateKeyUpdate({ set: { value: "off" } });
    expect(await felixSwitch(readLocal)).toEqual({ on: false, since: null });
  });
});
