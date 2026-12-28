/**
 * Phase 2, Batch B lookups (owner-approved 2026-12-21): inbox_list, calls_list, emails_list, invoices_list and
 * payroll_report. Offline, invented data, fakes only: no database, no Gmail, no Stripe, no AI, nothing sent.
 * Also checks that they stay read-only, are on every board, and that Instinct never gets them.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));
const gmail = vi.hoisted(() => ({ getThreadDetail: vi.fn(), getInboxEmailAddress: vi.fn() }));
vi.mock("./gmailService", () => gmail);

import { createMayaTools } from "./maya/tools";
import { BOARD_TEAM_ROSTER } from "../shared/boardTeams";
import { READ_TOOL_PAGES } from "./maya/pageAccess";
import { inboxList, callsList, emailsList, invoicesList, payrollReport, payrollRows, emailWaitingOnCustomer, ago, nyDayStart } from "./maya/pageReadersB";
import { emailWaitingOnCustomer as pageWaitingOnCustomer } from "../client/src/baseboard/emailList";

const NOW = Date.parse("2026-12-21T17:00:00Z"); // Mon Dec 21, 12:00 PM New York
const TODAY = "2026-12-21";
const at = (iso: string) => Date.parse(iso);
const NEW = ["inbox_list", "calls_list", "emails_list", "invoices_list", "payroll_report"];
const message = { id: 500, channel: "command", cleanerJobId: null, dmThread: null, authorName: "Jo Park", authorRole: "office", body: "hi",
  quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date(NOW) };
/** Each select (any chain) and each raw read answers with the next queued result; any write throws. */
const fakeDb = (selects: unknown[][], executes: unknown[][] = []) => {
  const queue = [...selects], raw = [...executes];
  const chain = (): any => {
    const result = queue.shift() ?? [];
    const step: any = new Proxy(() => step, { get: (_t, key) => key === "then" ? (resolve: (v: unknown) => void) => resolve(result) : () => step });
    return step;
  };
  const writes = () => { throw new Error("no writes"); };
  return { select: () => chain(), execute: async () => [raw.shift() ?? []], insert: writes, update: writes, delete: writes, transaction: writes,
    left: () => ({ selects: queue.length, executes: raw.length }) };
};
const toolsFor = (channel: string, db: unknown) => createMayaTools(db, { ...message, channel }, { nowMs: () => NOW,
  teammate: channel === "command" ? { name: "Maya", channel, place: "Command Chat" } : { name: BOARD_TEAM_ROSTER[channel]!.team[0]!.name, channel, place: "a board" } });

beforeEach(() => { vi.clearAllMocks(); });

describe("every board gets the five lookups, read-only", () => {
  it("they are on every board, mapped to their pages, and record no action", async () => {
    for (const channel of ["command", ...Object.keys(BOARD_TEAM_ROSTER)]) {
      const names = (await toolsFor(channel, fakeDb([]))).definitions.map((tool) => tool.name);
      expect(names, channel).toEqual(expect.arrayContaining(NEW));
    }
    expect(NEW.map((name) => READ_TOOL_PAGES[name])).toEqual(["inbox", "calls", "emails", "payments", "payroll"]);
    expect(read("server/maya/tools.ts")).toMatch(/const READ_ONLY = \[[^\]]*"inbox_list", "calls_list", "emails_list", "invoices_list", "payroll_report"[,\]]/);
    const { run } = await toolsFor(Object.keys(BOARD_TEAM_ROSTER).at(-1)!, fakeDb([[], []]));
    const result = await run("calls_list", {});
    expect(result.action).toBeUndefined();
    expect((result.output as any).summary.calls).toBe(0);
  });
  it("the readers only read: no insert, update, delete, send, charge or draft", () => {
    const source = read("server/maya/pageReadersB.ts");
    expect(source).not.toMatch(/\.(insert|update|delete)\(|sendSms|sendGmailReply|triggerMadisonEmailDraft|enqueueScoring|markExistingInvoicePaid|\.issue\(|\.send\(|stripe\./i);
  });
  it("Instinct (the AI that texts customers) never gets them", () => {
    const files = walk("server/instinct").concat(["server/boardAgentContext.ts"]).filter((file) => file.endsWith(".ts") && !file.includes(".test."));
    for (const file of files) expect(read(file), file).not.toMatch(/pageReadersB|inboxList|callsList|emailsList|invoicesList|payrollReport/);
  });
});

describe("inbox_list: the Inbox page's list", () => {
  const session = (id: number, over: Record<string, unknown>) => ({ id, leadPhone: `+1202555${String(id).padStart(4, "0")}`, leadName: `Person ${id}`, lastMessageText: "hello",
    lastMessageTs: at("2026-12-21T15:00:00Z"), lastMessageRole: "user", csResolvedAt: null, csQueue: null, csStatusTier: null, csPriorityTag: null, assignedAgentName: null,
    leadSource: "sms", updatedAt: new Date(at("2026-12-21T15:00:00Z")), ...over });
  it("one per phone, the page's open rule and order, who waits and for how long, team members marked", async () => {
    const rows = [
      session(1, { lastMessageText: "Can you come Friday?", csStatusTier: "Needs reply", assignedAgentName: "Ana Cruz" }),
      session(2, { lastMessageRole: "assistant", lastMessageTs: at("2026-12-21T16:00:00Z"), leadName: "Rosa Diaz" }),
      session(3, { csResolvedAt: new Date(at("2026-12-20T12:00:00Z")), lastMessageTs: at("2026-12-20T11:00:00Z") }),
      session(4, { leadPhone: "+12025550001", lastMessageTs: at("2026-12-19T11:00:00Z"), lastMessageText: "older thread, same phone" }),
    ];
    const db = fakeDb([rows], [[{ sessionId: 3, latestCallTs: at("2026-12-21T16:30:00Z") }], [{ phone10: "2025550002" }], [{ sessionId: 3, outcome: "callback_requested", summary: "Wants a call back", durationSeconds: 90, createdAt: "2026-12-21T16:30:00Z" }]]);
    const result = await inboxList(db, {}, TODAY, NOW) as any;
    // Session 3 is resolved, but a call came in after: the Inbox page shows it as open again.
    expect(result.conversations.map((c: any) => c.sessionId)).toEqual([3, 2, 1]);
    expect(result.counts).toEqual({ conversations: 3, waitingOnUs: 2, customers: 2, teamMembers: 1 });
    expect(result.conversations[2]).toEqual({ sessionId: 1, name: "Person 1", phone: "+12025550001", who: "customer", lastMessage: "Can you come Friday?", lastFrom: "customer",
      lastAt: "Mon, Dec 21, 10:00 AM", waiting: "2h 0m", status: "open", tag: "Needs reply", assignedTo: "Ana Cruz" });
    expect(result.conversations[1]).toMatchObject({ who: "team member", lastFrom: "us" });
    expect(result.conversations[1].waiting).toBeUndefined();
    expect(result.conversations[0].latestCall).toEqual({ at: "Mon, Dec 21, 11:30 AM", outcome: "callback_requested", minutes: 1.5, summary: "Wants a call back" });
  });
  it("filters: waiting, who, view, search and dates", async () => {
    const rows = [session(1, {}), session(2, { lastMessageRole: "assistant" }), session(3, { csResolvedAt: new Date(at("2026-12-20T12:00:00Z")), lastMessageTs: at("2026-12-20T11:00:00Z") })];
    const run = (input: Record<string, unknown>) => inboxList(fakeDb([rows], [[], []]), input, TODAY, NOW) as any;
    expect((await run({ waiting: true })).conversations.map((c: any) => c.sessionId)).toEqual([1]);
    expect((await run({ view: "resolved" })).conversations.map((c: any) => c.sessionId)).toEqual([3]);
    expect((await run({ view: "all", from: "2026-12-20", to: "2026-12-20" })).conversations.map((c: any) => c.sessionId)).toEqual([3]);
    expect((await run({ who: "team" })).conversations).toEqual([]);
    expect((await inboxList(fakeDb([rows], [[], [], [], []]), { search: "Person 2" }, TODAY, NOW) as any).conversations.map((c: any) => c.sessionId)).toEqual([2]);
    expect(await run({ from: "Dec 1" })).toEqual({ error: "from must be a date like 2026-12-01." });
  });
});

describe("calls_list: AI calls (the Calls page) and Quo call recordings", () => {
  const ai = { id: 11, callerPhone: "+12025550101", durationSeconds: 120, summary: "Booked a deep clean", outcome: "booked", hasTranscript: 1, createdAt: new Date(at("2026-12-21T14:00:00Z")), callerName: "Dana Reyes" };
  const quo = { id: 21, callerPhone: "+12025550102", direction: "outgoing", durationSeconds: 300, callScore: 82, hasTranscript: 1, callStartedAt: new Date(at("2026-12-21T15:00:00Z")), callerName: "Lee Wong" };
  it("both sources together, newest first, with a summary; the last 7 days by default", async () => {
    const result = await callsList(fakeDb([[ai], [quo]]), {}, TODAY) as any;
    expect(result.from).toBe("2026-12-15"); expect(result.to).toBe("2026-12-21");
    expect(result.calls).toEqual([
      { source: "quo", id: 21, phone: "+12025550102", name: "Lee Wong", direction: "outgoing", score: 82, hasTranscript: true, at: "Mon, Dec 21, 10:00 AM", minutes: 5 },
      { source: "ai", id: 11, phone: "+12025550101", name: "Dana Reyes", outcome: "booked", summary: "Booked a deep clean", hasTranscript: true, at: "Mon, Dec 21, 9:00 AM", minutes: 2 },
    ]);
    expect(result.summary).toEqual({ calls: 2, totalMinutes: 7, averageMinutes: 3.5, aiCalls: { count: 1, minutes: 2, byOutcome: { booked: 1 } },
      quoCalls: { count: 1, minutes: 5, byDirection: { outgoing: 1 }, scored: 1, averageScore: 82 } });
  });
  it("an outcome means AI calls only, a direction Quo calls only; bad input answered plainly", async () => {
    const db = fakeDb([[ai]]);
    expect((await callsList(db, { outcome: "booked" }, TODAY) as any).calls.map((c: any) => c.source)).toEqual(["ai"]);
    expect(db.left().selects).toBe(0);
    expect((await callsList(fakeDb([[quo]]), { direction: "outgoing" }, TODAY) as any).calls.map((c: any) => c.source)).toEqual(["quo"]);
    expect(await callsList(fakeDb([]), { phone: "12" }, TODAY)).toEqual({ error: "That isn't a US phone number." });
    expect(await callsList(fakeDb([]), { from: "2026-01-01", to: "2026-12-21" }, TODAY)).toEqual({ error: "At most 92 days at a time." });
    expect(await callsList(fakeDb([]), { callId: 5 }, TODAY)).toEqual({ error: "Give source (ai or quo) with callId." });
  });
  it("one Quo call: transcript, score, debrief and recording; one AI call: transcript and summary", async () => {
    const quoRow = { id: 21, callerPhone: "+12025550102", direction: "incoming", durationSeconds: 60, recordingUrl: "https://example.invalid/rec.mp3", status: "completed",
      callStartedAt: new Date(at("2026-12-21T15:00:00Z")), transcript: JSON.stringify([{ identifier: "Agent", content: "Maids in Black, hi!" }, { identifier: "Caller", content: "Hi, a quote please" }]),
      callScore: 75, scoreData: null, callDebrief: JSON.stringify({ grade: "B", wentWell: "Friendly", improve: "Ask for the booking", nextLine: "Shall I book Friday?" }), callerName: null };
    const quoCall = (await callsList(fakeDb([[quoRow]]), { source: "quo", callId: 21 }, TODAY) as any).call;
    expect(quoCall).toMatchObject({ source: "quo", direction: "incoming", minutes: 1, score: 75, recording: "https://example.invalid/rec.mp3",
      transcript: "Agent: Maids in Black, hi!\nCaller: Hi, a quote please", debrief: { grade: "B", wentWell: "Friendly", improve: "Ask for the booking", nextLine: "Shall I book Friday?" } });
    const aiRow = { ...ai, transcript: "AI: Hello\nUser: Book me", recordingUrl: null, structuredData: "{\"bedrooms\":2}", endedReason: "customer-ended-call", successEvaluation: "true" };
    expect((await callsList(fakeDb([[aiRow]]), { source: "ai", callId: 11 }, TODAY) as any).call).toMatchObject({ source: "ai", outcome: "booked", transcript: "AI: Hello\nUser: Book me", details: { bedrooms: 2 } });
    expect(await callsList(fakeDb([[]]), { source: "ai", callId: 99 }, TODAY)).toEqual({ error: "No AI call 99." });
  });
  it("one Quo call with Quo's AI transcript: Staff and Customer lines, and Quo's summary read from Quo (owner, 2026-12-27)", async () => {
    const row = { id: 22, callerPhone: "+12025550102", direction: "incoming", durationSeconds: 184, recordingUrl: "https://example.invalid/r", status: "completed",
      callStartedAt: new Date(at("2026-12-21T15:00:00Z")), callScore: null, scoreData: null, callDebrief: null, callerName: null, openphoneCallId: "ACabc",
      transcript: JSON.stringify([{ identifier: "+12025550100", userId: "US1", content: "Maids in Black, hi!" }, { identifier: "+12025550102", userId: null, content: "Can you come Friday?" }]) };
    const asked: string[] = [];
    const call = (await callsList(fakeDb([[row]]), { source: "quo", callId: 22 }, TODAY, async (id) => { asked.push(id); return { summary: ["Wants Friday"], nextSteps: ["Send price"] }; }) as any).call;
    expect(asked).toEqual(["ACabc"]);
    expect(call).toMatchObject({ minutes: 3.1, transcript: "Staff: Maids in Black, hi!\nCustomer: Can you come Friday?", quoSummary: ["Wants Friday"], nextSteps: ["Send price"] });
    const failing = (await callsList(fakeDb([[row]]), { source: "quo", callId: 22 }, TODAY, async () => { throw new Error("Quo down"); }) as any).call;
    expect(failing).toMatchObject({ quoSummary: null, nextSteps: null, transcript: expect.stringContaining("Customer:") });
  });
});

describe("emails_list: the Emails page", () => {
  const thread = (id: string, over: Record<string, unknown>) => ({ threadId: id, senderName: "Kim Lee", senderEmail: "kim@example.com", subject: "Invoice question", snippet: "Hi there",
    lastMessageAt: at("2026-12-21T13:00:00Z"), messageCount: 2, isUnread: 1, ...over });
  it("the page's rows (one per sender), needs reply vs waiting on the customer, filters", async () => {
    gmail.getInboxEmailAddress.mockResolvedValue("office@example.com");
    const rows = [thread("t1", {}), thread("t0", { lastMessageAt: at("2026-12-20T13:00:00Z") }), thread("t2", { senderEmail: "office@example.com", senderName: "Office", isUnread: 0, subject: "Re: keys" })];
    const result = await emailsList(fakeDb([rows]), {}, TODAY) as any;
    expect(result.counts).toEqual({ threads: 2, needsReply: 1, unread: 1 });
    expect(result.threads[0]).toEqual({ threadId: "t1", from: "Kim Lee", email: "kim@example.com", subject: "Invoice question", preview: "Hi there", lastAt: "Mon, Dec 21, 8:00 AM", messages: 2, unread: true, waitingOn: "us" });
    expect(result.threads[1].waitingOn).toBe("customer");
    expect((await emailsList(fakeDb([rows]), { show: "sent" }, TODAY) as any).threads.map((t: any) => t.threadId)).toEqual(["t2"]);
    expect((await emailsList(fakeDb([rows]), { search: "keys" }, TODAY) as any).threads.map((t: any) => t.threadId)).toEqual(["t2"]);
  });
  it("uses the page's own waiting-on-customer rule", () => {
    for (const [sender, inbox] of [["a@x.com", "A@X.com"], ["a@x.com", ""], [null, "a@x.com"], ["b@x.com", "a@x.com"]] as const) {
      expect(emailWaitingOnCustomer({ senderEmail: sender }, inbox)).toBe(pageWaitingOnCustomer({ senderEmail: sender, isUnread: false }, inbox));
    }
  });
  it("one thread: newest messages, who on staff sent them, the waiting AI draft; no draft is started", async () => {
    gmail.getThreadDetail.mockResolvedValue({ subject: "Invoice question", from: "Kim Lee", fromEmail: "kim@example.com", messages: [
      { id: "m1", from: "Kim Lee", fromEmail: "kim@example.com", to: "office@example.com", date: at("2026-12-21T13:00:00Z"), bodyText: "Why was I charged twice?", attachments: [{ filename: "receipt.pdf" }] },
      { id: "m2", from: "Office", fromEmail: "office@example.com", to: "kim@example.com", date: at("2026-12-21T14:00:00Z"), bodyText: "Checking now.", attachments: [] },
    ] });
    const db = fakeDb([[{ refreshToken: "set" }], [{ messageId: "m2", agentName: "Ana Cruz" }], [{ intentSummary: "Double charge", generatedDraft: "Hi Kim, we refunded..." }]]);
    const result = (await emailsList(db, { threadId: "abc123def" }, TODAY) as any).thread;
    expect(gmail.getThreadDetail).toHaveBeenCalledWith("abc123def", "agentEmailsList");
    expect(result.messages).toEqual([
      { from: "Kim Lee", fromEmail: "kim@example.com", to: "office@example.com", at: "Mon, Dec 21, 8:00 AM", text: "Why was I charged twice?", attachments: ["receipt.pdf"] },
      { from: "Office", fromEmail: "office@example.com", to: "kim@example.com", at: "Mon, Dec 21, 9:00 AM", sentByStaff: "Ana Cruz", text: "Checking now." },
    ]);
    expect(result.aiDraftWaiting).toEqual({ about: "Double charge", draft: "Hi Kim, we refunded..." });
    expect(await emailsList(fakeDb([[{ refreshToken: null }]]), { threadId: "abc123def" }, TODAY)).toEqual({ error: "Gmail isn't connected, so the email can't be read right now." });
    expect(await emailsList(fakeDb([]), { threadId: "../x" }, TODAY)).toEqual({ error: "That isn't an email thread id from the list." });
  });
});

describe("invoices_list: the Invoices page", () => {
  const summary = (id: number, status: string, amountCents: number, paidCents: number, dueDate = "2026-12-15") =>
    ({ id, number: `INV-${id}`, clientName: "Acme Offices", from: "2026-11-01", to: "2026-11-30", dueDate, status, amountCents, paidCents, balanceCents: amountCents - paidCents });
  it("totals by status and outstanding, filters, and pages through like the page", async () => {
    const searchExisting = vi.fn().mockResolvedValueOnce({ invoices: [summary(3, "open", 50000, 0), summary(2, "paid", 20000, 20000)], nextBeforeId: 2 })
      .mockResolvedValueOnce({ invoices: [summary(1, "partially_paid", 30000, 10000, "2026-11-15")], nextBeforeId: null });
    const reader = { searchExisting, existingInvoice: vi.fn() };
    const result = await invoicesList({ search: "Acme" }, TODAY, reader) as any;
    expect(searchExisting.mock.calls).toEqual([[{ search: "Acme" }], [{ search: "Acme", beforeId: 2 }]]);
    expect(result.totals).toEqual({ invoices: 3, byStatus: { open: 1, paid: 1, partially_paid: 1 }, billed: 1000, paid: 300, outstanding: 700 });
    expect(result.invoices[0]).toEqual({ id: 3, number: "INV-3", client: "Acme Offices", period: "2026-11-01 to 2026-11-30", dueDate: "2026-12-15", status: "open", amount: 500, paid: 0, balance: 500 });
    searchExisting.mockReset().mockResolvedValue({ invoices: [summary(3, "open", 50000, 0), summary(2, "paid", 20000, 20000), summary(1, "partially_paid", 30000, 10000, "2026-11-15")], nextBeforeId: null });
    expect((await invoicesList({ status: "unpaid" }, TODAY, reader) as any).invoices.map((i: any) => i.id)).toEqual([3, 1]);
    expect((await invoicesList({ to: "2026-11-30" }, TODAY, reader) as any).invoices.map((i: any) => i.id)).toEqual([1]);
  });
  it("one invoice: lines, payments and contact, without the payment link; the page's errors passed on", async () => {
    const existingInvoice = vi.fn().mockResolvedValue({ url: "https://pay.example/secret-token", reviewHash: "f".repeat(64), client: { id: 1, name: "Acme Offices", phone: "+12025550188", email: "ap@acme.test" },
      invoice: { id: 3, number: "INV-3", clientName: "Acme Offices", from: "2026-11-01", to: "2026-11-30", dueDate: "2026-12-15", status: "partially_paid",
        lines: [{ id: 1, date: "2026-11-03", description: "Office cleaning", address: "1 Main St", amountCents: 30000, paidCents: 30000 }, { id: 2, date: "2026-11-10", description: "Office cleaning", address: "1 Main St", amountCents: 20000, paidCents: 0 }],
        receipts: [{ paymentId: "p1", amountCents: 30000, paidAt: "2026-11-20T15:00:00Z", lineIds: [1] }] } });
    const result = await invoicesList({ invoiceId: 3 }, TODAY, { searchExisting: vi.fn(), existingInvoice }) as any;
    expect(result.invoice).toMatchObject({ number: "INV-3", status: "partially_paid", amount: 500, paid: 300, balance: 200, client: { name: "Acme Offices", phone: "+12025550188", email: "ap@acme.test" },
      payments: [{ amount: 300, at: "Fri, Nov 20, 10:00 AM" }] });
    expect(result.invoice.lines).toHaveLength(2);
    expect(JSON.stringify(result)).not.toMatch(/secret-token|ffff/);
    const missing = Object.assign(new Error("Invoice unavailable."), { code: "NOT_FOUND" });
    expect(await invoicesList({ invoiceId: 9 }, TODAY, { searchExisting: vi.fn(), existingInvoice: vi.fn().mockRejectedValue(missing) })).toEqual({ error: "Invoice unavailable." });
    expect(await invoicesList({ invoiceId: 9 }, TODAY, { searchExisting: vi.fn(), existingInvoice: vi.fn().mockRejectedValue(new Error("ECONNREFUSED 10.0.0.1")) })).toEqual({ error: "Invoices couldn't be read right now." });
  });
});

describe("payroll_report: the Payroll page", () => {
  const job = (id: number, teamId: number, teamName: string, finalPay: number) => ({ id, teamId, teamName, jobDate: "2026-12-21", time: "9:00 AM", customer: `Customer ${id}`, address: "1 Main St",
    service: "Standard Cleaning", status: "confirmed", payrollMode: "percent", jobRevenue: 200, operationalCost: 10, netJobAmount: 190, payoutPct: 50, basePay: finalPay, manualAdj: 0, finalPay });
  const jobs = [job(1, 7, "Team Rosa", 95), job(2, 7, "Team Rosa", 100.005), job(3, 4, "Team Alba", 80)];
  const projection = vi.fn(async (_db: unknown, weekStart: string) => ({ jobs, weekStart, weekEnd: "2026-12-26" }));
  it("pay per team for the pay week that holds the day, with totals, the same rows as the Payroll page", async () => {
    const result = await payrollReport({}, { week: "2026-12-23" }, TODAY, projection) as any;
    expect(projection).toHaveBeenCalledWith({}, "2026-12-20");
    expect(result.teams.map((t: any) => [t.teamName, t.jobs, t.finalPay])).toEqual([["Team Alba", 1, 80], ["Team Rosa", 2, 195.01]]);
    expect(result.totals).toEqual({ teams: 2, cleanings: 3, jobRevenue: 600, basePay: 275.01, manualAdj: 0, finalPay: 275.01 });
    expect(payrollRows(jobs)[1]).toEqual({ teamId: 7, teamName: "Team Rosa", jobs: 2, payrollMode: "percent", jobRevenue: 400, operationalCost: 20, netJobAmount: 380, basePay: 195.01, manualAdj: 0, payoutPct: 50, finalPay: 195.01 });
  });
  it("one team's cleanings by name; unknown team answered plainly", async () => {
    const result = await payrollReport({}, { team: "rosa" }, TODAY, projection) as any;
    expect(result.cleanings.map((c: any) => c.customer)).toEqual(["Customer 1", "Customer 2"]);
    expect(result.totalFinalPay).toBe(195.01);
    expect((await payrollReport({}, { team: "Zed" }, TODAY, projection) as any).error).toBe('No team called "Zed" has payable cleanings that week. Teams paid that week: Team Alba, Team Rosa.');
    expect(await payrollReport({}, { week: "next week" }, TODAY, projection)).toEqual({ error: "week must be a date like 2026-12-01." });
  });
  it("the Payroll page's summary procedure builds its rows the same way", () => {
    const router = read("server/leadflowJobsRouter.ts");
    for (const field of ["jobRevenue", "operationalCost", "netJobAmount", "basePay", "manualAdj", "finalPay"]) {
      expect(router).toContain(`${field}: Math.round(jobs.reduce((sum, job) => sum + job.${field}, 0) * 100) / 100,`);
    }
  });
});

describe("every row (owner, 2026-12-27: \"Remove the caps that hide data\")", () => {
  it("the lists give every match by default: 60 in, 60 out, with no 'more' note", async () => {
    const sessions = Array.from({ length: 60 }, (_, i) => ({ id: i + 1, leadPhone: `+1202555${String(i + 1).padStart(4, "0")}`, leadName: `Person ${i + 1}`, lastMessageText: "hello",
      lastMessageTs: at("2026-12-21T15:00:00Z") - i * 60_000, lastMessageRole: "user", csResolvedAt: null, csQueue: null, csStatusTier: null, csPriorityTag: null, assignedAgentName: null,
      leadSource: "sms", updatedAt: new Date(at("2026-12-21T15:00:00Z")) }));
    const inbox = await inboxList(fakeDb([sessions], [[], []]), {}, TODAY, NOW) as any;
    expect(inbox.conversations).toHaveLength(60);
    expect(inbox.shown).toBe(60);
    expect(inbox.more).toBeUndefined();
    expect((await inboxList(fakeDb([sessions], [[], []]), { limit: 5 }, TODAY, NOW) as any)).toMatchObject({ shown: 5, more: "Showing 5 of 60; ask with a narrower date range or filter for the rest." });

    const aiCalls = Array.from({ length: 60 }, (_, i) => ({ id: i + 1, callerPhone: "+12025550101", durationSeconds: 60, summary: "s", outcome: "booked", hasTranscript: 0,
      createdAt: new Date(at("2026-12-21T14:00:00Z") - i * 60_000), callerName: null }));
    const calls = await callsList(fakeDb([aiCalls, []]), {}, TODAY) as any;
    expect(calls.calls).toHaveLength(60);
    expect(calls.summary.calls).toBe(60);

    gmail.getInboxEmailAddress.mockResolvedValue("office@example.com");
    const threads = Array.from({ length: 60 }, (_, i) => ({ threadId: `t${i}`, senderName: `Sender ${i}`, senderEmail: `s${i}@example.com`, subject: "Hi", snippet: "Hi",
      lastMessageAt: at("2026-12-21T13:00:00Z") - i * 60_000, messageCount: 1, isUnread: 0 }));
    expect((await emailsList(fakeDb([threads]), {}, TODAY) as any).threads).toHaveLength(60);
    gmail.getThreadDetail.mockResolvedValue({ subject: "Long", from: "Kim", fromEmail: "kim@example.com", messages: Array.from({ length: 15 }, (_, i) => ({ id: `m${i}`, from: "Kim",
      fromEmail: "kim@example.com", to: "office@example.com", date: at("2026-12-21T13:00:00Z") + i * 60_000, bodyText: `Message ${i}`, attachments: [] })) });
    const thread = (await emailsList(fakeDb([[{ refreshToken: "set" }], [], []]), { threadId: "abc123def" }, TODAY) as any).thread;
    expect(thread.messages).toHaveLength(15);
    expect(thread.note).toBeUndefined();

    const invoice = (id: number) => ({ id, number: `INV-${id}`, clientName: "Acme", from: "2026-11-01", to: "2026-11-30", dueDate: "2026-12-15", status: "open", amountCents: 100, paidCents: 0, balanceCents: 100 });
    const reader = { searchExisting: vi.fn().mockResolvedValue({ invoices: Array.from({ length: 60 }, (_, i) => invoice(60 - i)), nextBeforeId: null }),
      existingInvoice: vi.fn().mockResolvedValue({ client: { name: "Acme" }, invoice: { ...invoice(1), receipts: [],
        lines: Array.from({ length: 250 }, (_, i) => ({ id: i, date: "2026-11-03", description: "Office cleaning", address: "1 Main St", amountCents: 100, paidCents: 0 })) } }) };
    expect((await invoicesList({}, TODAY, reader) as any).invoices).toHaveLength(60);
    expect((await invoicesList({ invoiceId: 1 }, TODAY, reader) as any).invoice.lines).toHaveLength(250);

    const payJob = (id: number) => ({ id, teamId: 7, teamName: "Team Rosa", jobDate: "2026-12-21", time: "9:00 AM", customer: `Customer ${id}`, address: "1 Main St",
      service: "Standard Cleaning", status: "confirmed", payrollMode: "percent", jobRevenue: 200, operationalCost: 10, netJobAmount: 190, payoutPct: 50, basePay: 95, manualAdj: 0, finalPay: 95 });
    const payroll = await payrollReport({}, { team: "rosa" }, TODAY, async (_db, weekStart) => ({ jobs: Array.from({ length: 160 }, (_, i) => payJob(i + 1)), weekStart, weekEnd: "2026-12-26" })) as any;
    expect(payroll.cleanings).toHaveLength(160);
    expect(payroll.note).toBeUndefined();
  });
});

describe("helpers", () => {
  it("New York midnight and waiting time", () => {
    expect(new Date(nyDayStart("2026-12-21")).toISOString()).toBe("2026-12-21T05:00:00.000Z");
    expect(new Date(nyDayStart("2026-07-01")).toISOString()).toBe("2026-07-01T04:00:00.000Z");
    expect(ago(NOW - 5 * 60_000, NOW)).toBe("5m");
    expect(ago(NOW - 3 * 86_400_000, NOW)).toBe("3 days");
  });
});

function read(path: string) { return readFileSync(new URL(`../${path}`, import.meta.url), "utf8"); }
function walk(dir: string): string[] {
  const root = new URL(`../${dir}`, import.meta.url).pathname;
  return readdirSync(root).flatMap((name) => {
    const full = join(root, name), rel = `${dir}/${name}`;
    return statSync(full).isDirectory() ? walk(rel) : [rel];
  });
}
