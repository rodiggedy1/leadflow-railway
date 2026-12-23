// PDFs and board posts on a REAL local TiDB (owner-approved 2026-12-20: "kill these long messages ... create a pdf", and
// "i can tell them to post something in the sales board and they get it"). Runs only when AGENT_PLANS_TEST_DB points at a
// local throwaway database (mysql://root@127.0.0.1:<port>/<db>). The AI and the file storage are test doubles: nothing
// leaves this machine. Invented people, leads and numbers.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { PDFDocument } from "pdf-lib";

const fakes = vi.hoisted(() => ({ sendSms: vi.fn(async () => ({ success: true, messageId: "MSG_INVENTED" })) }));
vi.mock("./openphone", () => ({ sendSms: fakes.sendSms }));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED" } }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { answerAsMaya, type MayaClient, type MayaDeps, type Teammate } from "./maya/chat";
import { createMayaTools } from "./maya/tools";
import { documentPdf, type DocumentStore } from "./maya/documents";
import { checkOneTeammate, reportFromMetadata, type DutyAgent, type MorningDeps } from "./maya/morning";

const url = process.env.AGENT_PLANS_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool;
let db: ReturnType<typeof drizzle>;
const NOW = Date.parse("2026-12-20T14:00:00Z");
const RAFAEL: Teammate = { name: "Rafael", role: "Sales lead", channel: "sales", place: "the Sales board" };
const FELIX: Teammate = { name: "Felix", role: "Operations", channel: "same-day-operations", place: "the Same day operations board" };

const toolUse = (name: string, input: Record<string, unknown>) => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: `t-${name}-${Math.random().toString(36).slice(2, 8)}`, name, input }] });
const said = (value: string) => ({ stop_reason: "end_turn", content: [{ type: "text", text: value }] });
let script: any[] = [];
const client: MayaClient = { create: vi.fn(async () => {
  const next = script.shift();
  if (!next) throw new Error("no answer scripted");
  return { usage: { input_tokens: 1, output_tokens: 1 }, ...next } as any;
}) };

// The PDF is really made (pdf-lib); only storing it is faked.
const stored: Array<{ title: string; text: string; byline: string; bytes: Uint8Array }> = [];
const store: DocumentStore = async (title, text, byline) => {
  const bytes = await documentPdf(title, text, byline);
  stored.push({ title, text, byline, bytes });
  const name = `${title.replace(/[^A-Za-z0-9]+/g, "-").replace(/-+$/, "")}.pdf`;
  return { url: `https://pub-invented.r2.dev/chat-files/doc${stored.length}/${name}`, name };
};

const LONG_LIST = ["CALLS DUE:", ...Array.from({ length: 26 }, (_, i) => `- Lead ${i + 1} Invented (202) 555-01${String(i).padStart(2, "0")}, Standard $179`)].join("\n");

const deps: MayaDeps = {
  switchOn: async () => true, client: () => client, model: "test-model", system: async (teammate) => `You are ${teammate.name}.`,
  tools: (message, teammate) => createMayaTools(db, message, { teammate, nowMs: () => NOW, post: { broadcast: deps.broadcast, push: deps.push }, document: store }),
  broadcast: vi.fn(), push: vi.fn(async () => undefined),
};

async function insertMessage(channel: string, authorName: string, body: string): Promise<number> {
  const [result]: any = await pool.query("INSERT INTO ops_chat_messages (channel, authorName, authorRole, body) VALUES (?, ?, 'office', ?)", [channel, authorName, body]);
  return Number(result.insertId);
}
async function rowsAfter(id: number): Promise<any[]> {
  const [rows]: any = await pool.query("SELECT id, channel, authorName, authorRole, body, metadata, mediaUrl, threadParentId FROM ops_chat_messages WHERE id > ? ORDER BY id", [id]);
  return rows;
}

run("PDFs and board posts on a real local TiDB", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 4, timezone: "Z" });
    db = drizzle(pool);
    await pool.query("DELETE FROM ops_chat_messages");
    await pool.query("DELETE FROM agents");
    await pool.query("INSERT INTO agents (name, email, passwordHash, isActive) VALUES ('Jo Park', 'jo@example.invalid', 'x', 1)");
  });
  afterAll(async () => { await pool?.end(); });

  it("a long answer: a short reply in the chat with the full list in an attached PDF", async () => {
    const id = await insertMessage("sales", "Jo Park", "@Rafael who do I need to call today?");
    script = [toolUse("sales_check", { checks: ["calls_due"] }), toolUse("attach_document", { title: "Lead calls due, Dec 20", text: LONG_LIST }),
      said("26 calls due, all overdue since Dec 14-18. The full list with phones is in the PDF.")];
    // The sales check itself isn't under test here (no lead tables): it answers with an error and Rafael carries on.
    expect(await answerAsMaya(db, id, deps)).toBe("answered");
    const [reply] = await rowsAfter(id);
    expect(reply).toMatchObject({ channel: "sales", authorName: "Rafael", authorRole: "agent", body: "26 calls due, all overdue since Dec 14-18. The full list with phones is in the PDF." });
    expect(JSON.parse(reply.mediaUrl)).toEqual(["https://pub-invented.r2.dev/chat-files/doc1/Lead-calls-due-Dec-20.pdf"]);
    // Attaching a PDF isn't an action (nothing changed), so no action chip.
    expect(JSON.parse(reply.metadata ?? "{}").mayaActions ?? []).not.toContainEqual(expect.objectContaining({ tool: "attach_document" }));
    expect(stored[0]).toMatchObject({ title: "Lead calls due, Dec 20", text: LONG_LIST, byline: "Rafael · the Sales board · Sun, Dec 20, 2026" });
    const pdf = await PDFDocument.load(stored[0].bytes);
    expect(pdf.getPageCount()).toBeGreaterThanOrEqual(1);
    expect(pdf.getTitle()).toBe("Lead calls due, Dec 20");
  });

  it("at most two PDFs on one reply", async () => {
    const tools = await createMayaTools(db, { id: 1, channel: "sales", cleanerJobId: null, dmThread: null, authorName: "Jo Park", authorRole: "office", body: "x", quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date(NOW) },
      { teammate: RAFAEL, nowMs: () => NOW, document: store });
    await tools.run("attach_document", { title: "One", text: "a" });
    await tools.run("attach_document", { title: "Two", text: "b" });
    expect((await tools.run("attach_document", { title: "Three", text: "c" })).output).toMatchObject({ error: "You already attached 2 PDFs to this reply." });
    expect((await tools.run("attach_document", { title: "", text: "c" })).output).toMatchObject({ error: "Give the PDF a title and its text." });
    expect(JSON.parse(tools.documents()!)).toHaveLength(2);
  });

  it("\"post the list on the sales board\": a new message from the teammate in that board's main chat, with the PDF", async () => {
    const id = await insertMessage("same-day-operations", "Jo Park", "@Felix post today's lead call list on the sales board");
    script = [toolUse("post_on_board", { board: "Sales", text: "Morning team, here's today's lead call list from ops.", documentTitle: "Lead calls, Dec 20", documentText: LONG_LIST }),
      said("Done, it's on the Sales board.")];
    expect(await answerAsMaya(db, id, { ...deps, tools: (message, teammate) => createMayaTools(db, message, { teammate, nowMs: () => NOW, post: { broadcast: deps.broadcast, push: deps.push }, document: store }) })).toBe("answered");
    const rows = await rowsAfter(id);
    const post = rows.find((row) => row.channel === "sales");
    expect(post).toMatchObject({ authorName: "Felix", authorRole: "agent", body: "Morning team, here's today's lead call list from ops.", threadParentId: null });
    expect(JSON.parse(post.mediaUrl)[0]).toMatch(/Lead-calls-Dec-20\.pdf$/);
    const reply = rows.find((row) => row.channel === "same-day-operations");
    expect(reply).toMatchObject({ authorName: "Felix", body: "Done, it's on the Sales board." });
    expect(JSON.parse(reply.metadata).mayaActions).toEqual([{ tool: "post_on_board", ok: true, summary: expect.stringContaining("Posted on the Sales board with Lead-calls-Dec-20.pdf"), at: expect.any(Number) }]);
    expect(deps.broadcast).toHaveBeenCalledWith("new_message", { channel: "sales", threadParentId: undefined });
  });

  it("post_on_board: an unknown board, or no message, posts nothing", async () => {
    const before = (await rowsAfter(0)).length;
    const tools = await createMayaTools(db, { id: 1, channel: "same-day-operations", cleanerJobId: null, dmThread: null, authorName: "Jo Park", authorRole: "office", body: "x", quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date(NOW) },
      { teammate: FELIX, nowMs: () => NOW, post: { broadcast: vi.fn(), push: vi.fn(async () => undefined) }, document: store });
    expect((await tools.run("post_on_board", { board: "Marketing", text: "hi" })).output).toMatchObject({ error: expect.stringContaining("There's no board called \"Marketing\"") });
    expect((await tools.run("post_on_board", { board: "Sales", text: "" })).output).toMatchObject({ error: "Write the message to post." });
    expect((await rowsAfter(0)).length).toBe(before);
    // "Human resources" and Command Chat by name.
    await tools.run("post_on_board", { board: "Human resources", text: "Payroll list is ready." });
    await tools.run("post_on_board", { board: "Command Chat", text: "Heads up from ops." });
    const latest = (await rowsAfter(0)).slice(-2);
    expect(latest.map((row) => [row.channel, row.body, row.mediaUrl])).toEqual([["outbound-sales", "Payroll list is ready.", null], ["command", "Heads up from ops.", null]]);
  });

  it("the morning post: intro and list in the chat, the write-up as a PDF on the post (and still in the text the teammate reads)", async () => {
    const agent: DutyAgent = { ...RAFAEL, forPerson: "Jo Park", duties: [{ text: "List lead calls due", by: "Jo Park", at: NOW }] };
    script = [toolUse("morning_report", { status: "needs_attention", title: "26 lead calls overdue", intro: "Morning @Jo, 26 lead calls are overdue.", spoken: "Morning Jo. Twenty-six lead calls are overdue.",
      checks: [{ text: "26 lead calls overdue", ok: false }], details: LONG_LIST }), said("OK")];
    const morningDeps: MorningDeps = { ...deps, speak: async () => null, nowMs: () => NOW, document: store };
    const result = await checkOneTeammate(db, agent, morningDeps, "2026-12-20");
    expect(result.ok).toBe(true);
    const [row]: any = (await pool.query("SELECT body, metadata, mediaUrl FROM ops_chat_messages WHERE id = ?", [result.ok ? result.messageId : 0]))[0];
    const shown = JSON.parse(row.metadata).agentMorning;
    expect(shown.details).toBeUndefined();
    expect(shown.detailsPdf).toBe("Rafael-morning-report-Sunday-December-20.pdf");
    expect(JSON.parse(row.mediaUrl)).toEqual([expect.stringMatching(/Rafael-morning-report-Sunday-December-20\.pdf$/)]);
    expect(row.body).toContain("Lead 26 Invented");
    expect(reportFromMetadata(row.metadata)).toMatchObject({ name: "Rafael", status: "needs_attention" });
    const last = stored[stored.length - 1];
    expect(last.byline).toBe("Rafael · Sales lead · the Sales board");
    expect(last.text).toContain("CHECKS:\n- Needs attention: 26 lead calls overdue");
    expect(last.text).toContain("Lead 1 Invented");
  });

  it("the morning post: if the PDF can't be made, the write-up shows in the post as before", async () => {
    const agent: DutyAgent = { ...RAFAEL, forPerson: "Jo Park", duties: [{ text: "List lead calls due", by: "Jo Park", at: NOW }] };
    script = [toolUse("morning_report", { status: "on_track", title: "All good", intro: "All good.", spoken: "All good.", checks: [{ text: "No calls due", ok: true }], details: "Nothing due." }), said("OK")];
    const result = await checkOneTeammate(db, agent, { ...deps, speak: async () => null, nowMs: () => NOW, document: async () => { throw new Error("storage down"); } }, "2026-12-20");
    const [row]: any = (await pool.query("SELECT metadata, mediaUrl FROM ops_chat_messages WHERE id = ?", [result.ok ? result.messageId : 0]))[0];
    expect(JSON.parse(row.metadata).agentMorning.details).toBe("Nothing due.");
    expect(row.mediaUrl).toBeNull();
  });
});
