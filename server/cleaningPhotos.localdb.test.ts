// Before/after photos on agent posts, on a REAL local TiDB (owner-approved 2026-12-23: "post before after photos from a
// claening in boards or in threads"). Runs only when AGENT_PLANS_TEST_DB points at a local throwaway database
// (mysql://root@127.0.0.1:<port>/<db>). The AI is a test double: nothing leaves this machine. Invented people, 555 numbers
// and made-up photo links. Covers a LeadFlow cleaning and a moved-over Launch27 one, a board post and a thread reply.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";

vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { answerAsMaya, type MayaClient, type MayaDeps, type Teammate } from "./maya/chat";
import { createMayaTools } from "./maya/tools";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
const NOW = Date.parse("2026-12-23T17:00:00Z");
const GRANT: Teammate = { name: "Grant", role: "Scheduling lead", channel: "schedule", place: "the Schedule board" };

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

async function insertJob(values: { origin: string; jobDate: string; name: string; phone: string; team: string; bookingId?: number | null }): Promise<number> {
  const [result]: any = await pool.query(
    "INSERT INTO leadflow_jobs (origin, jobDate, serviceDateTime, customerName, customerPhone, teamName, bookingStatus, bookingId) VALUES (?, ?, ?, ?, ?, ?, 'scheduled', ?)",
    [values.origin, values.jobDate, `${values.jobDate}T10:30:00`, values.name, values.phone, values.team, values.bookingId ?? null]);
  return Number(result.insertId);
}
async function insertPhoto(jobId: number, kind: string, n: number) {
  await pool.query("INSERT INTO cleaner_portal_job_photos (leadflowJobId, cleanerProfileId, photoUrl, photoKey, thumbnailUrl, photoType, createdAt) VALUES (?, 1, ?, ?, ?, ?, ?)",
    [jobId, `https://pub-invented.r2.dev/portal/${jobId}/${kind}${n}.jpg`, `portal/${jobId}/${kind}${n}.jpg`, `https://pub-invented.r2.dev/portal/${jobId}/${kind}${n}-t.jpg`, kind,
      new Date(NOW - 86_400_000 + n * 60_000)]);
}
async function insertMessage(channel: string, body: string, threadParentId: number | null = null): Promise<number> {
  const [result]: any = await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, threadParentId) VALUES (?, 'Jo Park', 'office', ?, ?)", [channel, body, threadParentId]);
  return Number(result.insertId);
}
async function rowsAfter(id: number): Promise<any[]> {
  const [rows]: any = await pool.query("SELECT id, channel, authorName, authorRole, body, metadata, threadParentId FROM ops_chat_messages WHERE id > ? ORDER BY id", [id]);
  return rows;
}
const counts = async () => {
  const [[jobs]]: any = await pool.query("SELECT COUNT(*) AS n FROM leadflow_jobs");
  const [[photos]]: any = await pool.query("SELECT COUNT(*) AS n FROM cleaner_portal_job_photos");
  return { jobs: Number(jobs.n), photos: Number(photos.n) };
};

run("cleaning photos on a real local TiDB", () => {
  let native = 0, older = 0, moved = 0;
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 4, timezone: "Z" });
    db = drizzle(pool);
    for (const table of ["ops_chat_messages", "agents", "cleaner_portal_job_photos", "leadflow_jobs"]) await pool.query(`DELETE FROM ${table}`);
    await pool.query("INSERT INTO agents (name, email, passwordHash, isActive) VALUES ('Jo Park', 'jo@example.invalid', 'x', 1)");
    // A LeadFlow customer with two cleanings (the newer has photos), a future one, and a moved-over Launch27 customer.
    older = await insertJob({ origin: "leadflow", jobDate: "2026-12-01", name: "Dana Whitfield", phone: "(555) 555-0142", team: "Team Ivy" });
    native = await insertJob({ origin: "leadflow", jobDate: "2026-12-22", name: "Dana Whitfield", phone: "+1 555-555-0142", team: "Team Ivy" });
    await insertJob({ origin: "leadflow", jobDate: "2026-12-29", name: "Dana Whitfield", phone: "5555550142", team: "Team Ivy" });
    moved = await insertJob({ origin: "launch27", jobDate: "2026-12-21", name: "Omar Bell", phone: "555-555-0177", team: "Team Fern", bookingId: 88001 });
    for (let n = 1; n <= 8; n++) await insertPhoto(native, "before", n);
    for (let n = 1; n <= 3; n++) await insertPhoto(native, "after", n);
    await insertPhoto(native, "general", 1);
    await insertPhoto(older, "after", 1);
    await insertPhoto(moved, "before", 1);
    await insertPhoto(moved, "after", 1);
  });
  afterAll(async () => { await pool?.end(); });

  it("finds the most recent cleaning with photos by phone (any format), not the future one", async () => {
    const tools = await createMayaTools(db, { id: 1, channel: "schedule", cleanerJobId: null, dmThread: null, authorName: "Jo Park", authorRole: "office", body: "x",
      quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date(NOW) }, { teammate: GRANT, nowMs: () => NOW });
    const out: any = (await tools.run("cleaning_photos", { phone: "555.555.0142" })).output;
    expect(out.cleaning).toMatchObject({ jobId: native, customer: "Dana Whitfield", date: "2026-12-22", time: "10:30 AM", team: "Team Ivy", photos: { before: 8, after: 3, other: 1 } });
    expect(out.otherCleaningsWithPhotos).toEqual([{ jobId: older, date: "2026-12-01" }]);
    const byDate: any = (await tools.run("cleaning_photos", { phone: "5555550142", date: "2026-12-01" })).output;
    expect(byDate.cleaning).toMatchObject({ jobId: older, photos: { before: 0, after: 1, other: 0 } });
    const movedOver: any = (await tools.run("cleaning_photos", { phone: "(555) 555-0177" })).output;
    expect(movedOver.cleaning).toMatchObject({ jobId: moved, customer: "Omar Bell", team: "Team Fern", photos: { before: 1, after: 1, other: 0 } });
  });

  it("\"post Dana's before and after\" on a board: one post from Grant with the photos under it, and nothing changed", async () => {
    const before = await counts();
    const id = await insertMessage("schedule", "@Grant post the before and after from Dana Whitfield's cleaning yesterday (555) 555-0142");
    script = [toolUse("cleaning_photos", { phone: "(555) 555-0142", date: "2026-12-22" }), toolUse("attach_photos", { jobId: native }),
      said("Here's Dana's Tuesday clean by Team Ivy. Kitchen and bath came out great.")];
    expect(await answerAsMaya(db, id, deps)).toBe("answered");
    const rows = await rowsAfter(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ channel: "schedule", authorName: "Grant", authorRole: "agent", body: "Here's Dana's Tuesday clean by Team Ivy. Kitchen and bath came out great." });
    const metadata = JSON.parse(rows[0].metadata);
    expect(metadata.cleaningPhotos).toMatchObject({ jobId: native, customer: "Dana Whitfield", date: "2026-12-22", time: "10:30 AM", team: "Team Ivy" });
    const photos = metadata.cleaningPhotos.photos as Array<{ url: string; kind: string }>;
    expect(photos).toHaveLength(11);
    expect(photos.filter((p) => p.kind === "after")).toHaveLength(3);
    expect(photos.every((p) => p.url.startsWith(`https://pub-invented.r2.dev/portal/${native}/`))).toBe(true);
    expect(metadata.mayaActions ?? []).toEqual([]);
    expect(await counts()).toEqual(before);
  });

  it("in a thread: the reply with the photos stays in that thread", async () => {
    const parent = await insertMessage("schedule", "Omar Bell asked how the cleaning went");
    const id = await insertMessage("schedule", "@Grant show the after photos here", parent);
    script = [toolUse("cleaning_photos", { phone: "555-555-0177" }), toolUse("attach_photos", { jobId: moved, which: "after" }), said("After photos from Monday.")];
    expect(await answerAsMaya(db, id, deps)).toBe("answered");
    const [reply] = await rowsAfter(id);
    expect(reply).toMatchObject({ authorName: "Grant", threadParentId: parent, body: "After photos from Monday." });
    expect(JSON.parse(reply.metadata).cleaningPhotos.photos).toEqual([{ url: `https://pub-invented.r2.dev/portal/${moved}/after1.jpg`, thumb: `https://pub-invented.r2.dev/portal/${moved}/after1-t.jpg`, kind: "after" }]);
  });

  it("a reply without attach_photos has no photos", async () => {
    const id = await insertMessage("schedule", "@Grant thanks");
    script = [said("Anytime.")];
    expect(await answerAsMaya(db, id, deps)).toBe("answered");
    const [reply] = await rowsAfter(id);
    expect(JSON.parse(reply.metadata ?? "{}").cleaningPhotos).toBeUndefined();
  });
});
