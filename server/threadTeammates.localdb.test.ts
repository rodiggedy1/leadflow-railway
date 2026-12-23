// Thread teammates on a REAL local TiDB (owner-approved 2026-12-23): Add teammate posts "Grant joined the thread" and
// Grant answers the latest message; after that he answers in the thread with no @; after Remove he waits for an @ again.
// Runs only when AGENT_PLANS_TEST_DB points at a local throwaway database (mysql://root@127.0.0.1:<port>/<db>). The AI is a
// scripted test double: nothing leaves this machine. Invented people and messages.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

vi.mock("./openphone", () => ({ sendSms: vi.fn(async () => ({ success: true, messageId: "MSG_INVENTED" })) }));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED" } }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { answerAsMaya, answerThreadJoin, type MayaClient, type MayaDeps } from "./maya/chat";
import { THREAD_TEAMMATE_KEY, threadTeammateLine } from "../shared/threadTeammates";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;

const script: string[] = [];
const seen: any[] = [];
const client: MayaClient = { create: vi.fn(async (params: any) => {
  seen.push(JSON.parse(JSON.stringify(params)));
  const next = script.shift();
  if (!next) throw new Error("no answer scripted");
  return { usage: { input_tokens: 1, output_tokens: 1 }, stop_reason: "end_turn", content: [{ type: "text", text: next }] } as any;
}) };
const deps: MayaDeps = {
  switchOn: async () => true, client: () => client, model: "test-model", system: async (mate) => `You are ${mate.name}.`,
  tools: async () => ({ definitions: [], run: async () => ({ ok: false, text: "no tools in this test" }) }) as any,
  broadcast: vi.fn(), push: vi.fn(async () => undefined),
};

async function post(values: { author: string; role?: string; body: string; parent?: number | null; metadata?: string | null }) {
  const [result]: any = await pool.query(
    "INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, threadParentId, metadata) VALUES ('schedule', ?, ?, ?, ?, ?)",
    [values.author, values.role ?? "office", values.body, values.parent ?? null, values.metadata ?? null]);
  return Number(result.insertId);
}
const line = (parent: number, name: string, action: "joined" | "left") => post({ author: name, role: "system", body: threadTeammateLine(name, action), parent,
  metadata: JSON.stringify({ [THREAD_TEAMMATE_KEY]: { name, action, by: "Jo Park" } }) });
async function thread(parent: number) {
  const [rows]: any = await pool.query("SELECT id, authorName, authorRole, body, threadParentId FROM ops_chat_messages WHERE threadParentId = ? ORDER BY id", [parent]);
  return rows as Array<{ id: number; authorName: string; authorRole: string; body: string; threadParentId: number }>;
}

run("thread teammates on a real local TiDB", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 4, timezone: "Z" });
    db = drizzle(pool);
    await pool.query("DELETE FROM ops_chat_messages");
  });
  afterAll(async () => { await pool?.end(); });

  it("Add teammate → Grant answers the latest message, then answers without an @, and stops after Remove", async () => {
    const parent = await post({ author: "Jo Park", body: "Photos from the Maple Ave move-out. Do we need a second visit for the oven?" });
    await post({ author: "Robin Vale", body: "The oven looks rough. I'd say yes.", parent });
    const ask = await post({ author: "Jo Park", body: "Agreed. Who has room Friday afternoon?", parent });

    // Add teammate.
    const joined = await line(parent, "Grant", "joined");
    script.push("Team Blue has an opening Friday 1:00–3:00 PM. Want me to book it?");
    expect(await answerThreadJoin(db as any, joined, deps)).toBe("answered");
    let rows = await thread(parent);
    const grant1 = rows[rows.length - 1];
    expect(grant1).toMatchObject({ authorName: "Grant", authorRole: "agent", threadParentId: parent });
    expect(grant1.body).toContain("Team Blue");
    // He read the thread: the question he answered was in what the AI saw; the join line was not.
    const sent = JSON.stringify(seen[seen.length - 1].messages);
    expect(sent).toContain("Who has room Friday afternoon?");
    expect(sent).not.toContain("joined the thread");
    expect(ask).toBeLessThan(joined);

    // A second Add for the same teammate right after he spoke does nothing.
    const again = await line(parent, "Grant", "joined");
    expect(await answerThreadJoin(db as any, again, deps)).toBe("skipped");

    // No @: Grant answers because he is in the thread.
    const yes = await post({ author: "Jo Park", body: "Yes, book it and text them", parent });
    script.push("Done. Booked for Team Blue on Friday.");
    expect(await answerAsMaya(db as any, yes, deps)).toBe("answered");
    rows = await thread(parent);
    expect(rows[rows.length - 1]).toMatchObject({ authorName: "Grant", authorRole: "agent" });

    // @ only a person: nobody answers.
    const toPerson = await post({ author: "Jo Park", body: "@Robin can you check the oven photos?", parent });
    const callsBefore = seen.length;
    await answerAsMaya(db as any, toPerson, deps);
    expect(seen.length).toBe(callsBefore);

    // Remove: no answer without an @.
    await line(parent, "Grant", "left");
    const after = await post({ author: "Jo Park", body: "Thanks all", parent });
    await answerAsMaya(db as any, after, deps);
    expect(seen.length).toBe(callsBefore);
    rows = await thread(parent);
    expect(rows[rows.length - 1].body).toBe("Thanks all");

    // Someone not on the board is ignored.
    const stranger = await line(parent, "Rafael", "joined");
    expect(await answerThreadJoin(db as any, stranger, deps)).toBe("skipped");
    expect(script).toEqual([]);
  });
  it("never silent (owner, 2026-12-23): something unexpected breaks while Grant answers in a thread, so the failure note goes in the thread, once", async () => {
    const parent = await post({ author: "Jo Park", body: "@Grant can you pull the list of clients booked on the 25th?" });
    const ask = await post({ author: "Jo Park", body: "@Grant can you chat here?", parent });
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const broken: MayaDeps = { ...deps, client: () => { throw new Error("invented outage"); } };
    expect(await answerAsMaya(db as any, ask, broken)).toBe("failed");
    const rows = await thread(parent);
    const notes = rows.filter((row) => row.authorRole === "system" && row.authorName === "Grant");
    expect(notes).toHaveLength(1);
    expect(notes[0].body).toBe("Grant couldn't answer this one (something broke on our side while answering: try again in a minute).");
    expect(notes[0].body).not.toContain("invented outage");
    expect(String(errors.mock.calls.flat().join(" "))).toContain("invented outage");
    errors.mockRestore();

    // A normal answer afterwards still works and adds no note.
    script.push("Sure, I'm here.");
    const again = await post({ author: "Jo Park", body: "@Grant try again?", parent });
    expect(await answerAsMaya(db as any, again, deps)).toBe("answered");
    const after = await thread(parent);
    expect(after.filter((row) => row.authorRole === "system" && row.authorName === "Grant")).toHaveLength(1);
    expect(after[after.length - 1]).toMatchObject({ authorName: "Grant", authorRole: "agent", body: "Sure, I'm here." });
  });
});
