// AI Handling Audit (owner-approved 2026-12-05): the counting, reasons, exclusions, CSV removals and admin-only access.
// Offline, invented data; the database is a fake that only answers SELECTs.
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ACTION_LABELS, CHANNEL_NOT_AUTOMATIC, DID_NOT_RUN, NO_ACTION_REASON, NOT_ALLOWED_ON_ITS_OWN, auditCsv, reasonGroup, redactText,
  summarize, toAuditRow, validRange, type AuditRow,
} from "./aiHandlingAudit";

const boundary = vi.hoisted(() => ({ getDb: vi.fn(), getAgentById: vi.fn() }));
vi.mock("./db", () => ({ getDb: boundary.getDb, getAgentById: boundary.getAgentById, getPool: vi.fn() }));
vi.mock("./_core/env", () => ({ ENV: { cookieSecret: "synthetic-offline-audit-secret" } }));

const RECEIVED = Date.parse("2026-12-03T15:00:00Z");
function task(extra: Record<string, unknown> = {}) {
  return JSON.stringify({ taskId: 1, task: { id: 1, kind: "claude_customer_task", sessionId: 5, customerName: "Robert Cook", customerPhone: "+12025550123",
    sourceMessageId: "msg-1", sourceText: "Please add the gate code 4471 for today", receivedAt: RECEIVED, title: "Add access notes",
    items: [{ id: "i1", title: "Add gate code", evidenceQuote: "gate code" }], status: "unclaimed", reply: { text: "Thanks Robert, adding it now.", status: "sent", providerMessageId: "p" },
    ...extra } });
}
function action(type: string, autopilot: unknown, extra: Record<string, unknown> = {}) {
  return JSON.stringify({ version: 1, taskId: 1, source: "claude", itemId: null, revision: 1, status: "proposed",
    request: { type, visitDate: "2026-12-03", jobId: null, newDate: null, newTime: null, evidenceQuote: null },
    execution: null, verification: null, confirmation: null, autopilot, history: [], ...extra });
}
const auto = (outcome: string, remaining: string[] = []) => ({ outcome, at: RECEIVED, done: [], remaining, completedAt: null });

describe("one task → one audit row", () => {
  it("handled by AI only when the existing card shows Done (autopilot resolved)", () => {
    const row = toAuditRow(1, RECEIVED, task(), action("update_instructions", auto("resolved")), new Set())!;
    expect(row).toMatchObject({ handledByAi: true, reasons: [], actionAttempted: ACTION_LABELS.update_instructions, channel: "Text", date: "2026-12-03" });
  });
  it("records the reason LeadFlow AI saved", () => {
    const row = toAuditRow(1, RECEIVED, task(), action("update_instructions", auto("not_run", ["The cleaners have already started this visit."])), new Set())!;
    expect(row).toMatchObject({ handledByAi: false, reasons: ["The cleaners have already started this visit."], actionStatus: "proposed (AI: not_run)" });
  });
  it("no booking change at all: no automatic action exists", () => {
    expect(toAuditRow(1, RECEIVED, task(), null, new Set())).toMatchObject({ handledByAi: false, reasons: [NO_ACTION_REASON], actionAttempted: null, actionStatus: null });
  });
  it("why AI did not try: email or staff call, a change it may not make alone, or switched off", () => {
    const email = task({ sessionId: null, customerPhone: null, email: { threadId: "t" } });
    expect(toAuditRow(1, RECEIVED, email, action("cancel_visit", null), new Set())!.reasons).toEqual([CHANNEL_NOT_AUTOMATIC]);
    const staffCall = task({ call: { provider: "openphone", providerCallId: "AC1" } });
    expect(toAuditRow(1, RECEIVED, staffCall, action("cancel_visit", null), new Set())).toMatchObject({ channel: "Staff call", reasons: [CHANNEL_NOT_AUTOMATIC] });
    expect(toAuditRow(1, RECEIVED, task(), action("reassign_team", null), new Set())!.reasons).toEqual([NOT_ALLOWED_ON_ITS_OWN]);
    expect(toAuditRow(1, RECEIVED, task(), action("cancel_visit", null), new Set())!.reasons).toEqual([DID_NOT_RUN]);
    expect(toAuditRow(1, RECEIVED, task({ call: { provider: "vapi", providerCallId: "c1" } }), null, new Set())!.channel).toBe("Madison call");
  });
  it("complaint: the existing complaint label for this message (per channel), or the word complain", () => {
    expect(toAuditRow(1, RECEIVED, task(), null, new Set(["sms:msg-1"]))!.complaint).toBe(true);
    expect(toAuditRow(1, RECEIVED, task(), null, new Set(["sms:other"]))!.complaint).toBe(false);
    expect(toAuditRow(1, RECEIVED, task({ email: { threadId: "t" } }), null, new Set(["email:msg:msg-1"]))!.complaint).toBe(true);
    expect(toAuditRow(1, RECEIVED, task({ call: { provider: "vapi", providerCallId: "c1" } }), null, new Set(["call:vapi:msg-1"]))!.complaint).toBe(true);
    expect(toAuditRow(1, RECEIVED, task({ sourceText: "I want to complain about the bathroom" }), null, new Set())!.complaint).toBe(true);
  });
  it("payment: the request, title or checklist mentions payment words", () => {
    expect(toAuditRow(1, RECEIVED, task({ sourceText: "Can you charge my other card?" }), null, new Set())!.payment).toBe(true);
    expect(toAuditRow(1, RECEIVED, task({ title: "Send receipt" }), null, new Set())!.payment).toBe(true);
    expect(toAuditRow(1, RECEIVED, task(), null, new Set())!.payment).toBe(false);
  });
  it("an unreadable task is skipped, an unreadable change record counts as none", () => {
    expect(toAuditRow(1, RECEIVED, "not json", null, new Set())).toBeNull();
    expect(toAuditRow(1, RECEIVED, task(), "{\"broken\":true}", new Set())!.reasons).toEqual([NO_ACTION_REASON]);
  });
});

describe("totals, reasons and missing capabilities", () => {
  const rows: AuditRow[] = [
    toAuditRow(1, RECEIVED, task(), action("update_instructions", auto("resolved")), new Set())!,
    toAuditRow(2, RECEIVED, task(), action("reschedule_visit", auto("open", ["Still to do: Parking", "Ana was not texted: no phone. Contact the team or use Send again on the card."])), new Set())!,
    toAuditRow(3, RECEIVED, task({ items: [{ id: "a", title: "Call back customer.", evidenceQuote: "x" }] }), null, new Set())!,
    toAuditRow(4, RECEIVED, task({ items: [{ id: "a", title: "call back  customer", evidenceQuote: "x" }] }), null, new Set())!,
    toAuditRow(5, RECEIVED, task({ sourceText: "Refund please" }), null, new Set())!,
    toAuditRow(6, RECEIVED, task(), null, new Set(["sms:msg-1"]))!,
  ];
  it("counts everything when nothing is excluded", () => {
    const report = summarize(rows, { excludeComplaints: false, excludePayment: false }, "2026-12-01", "2026-12-05", { truncated: false, complaintLabelsRead: true });
    expect(report).toMatchObject({ total: 6, handledByAi: 1, neededStaff: 5, resolutionRate: 16.7, excludedComplaints: 0, excludedPayment: 0 });
    expect(report.reasons[0]).toEqual({ label: NO_ACTION_REASON, count: 4 });
    expect(report.reasons).toEqual(expect.arrayContaining([{ label: "Other parts of the request were left for staff", count: 1 }, { label: "The team text was not sent, or may not have been", count: 1 }]));
    // Worded alike ("Call back customer." / "call back  customer") counts as one; the change type when AI tried one.
    expect(report.missingCapabilities).toEqual([{ label: "add gate code", count: 2 }, { label: "call back customer", count: 2 }, { label: ACTION_LABELS.reschedule_visit, count: 1 }]);
  });
  it("leaves out complaints and payment issues when chosen", () => {
    const report = summarize(rows, { excludeComplaints: true, excludePayment: true }, "2026-12-01", "2026-12-05", { truncated: false, complaintLabelsRead: true });
    expect(report).toMatchObject({ total: 4, handledByAi: 1, neededStaff: 3, resolutionRate: 25, excludedComplaints: 1, excludedPayment: 1 });
    expect(report.rows.map(row => row.taskId)).toEqual([1, 2, 3, 4]);
  });
  it("no requests: no rate", () => {
    expect(summarize([], { excludeComplaints: true, excludePayment: true }, "2026-12-01", "2026-12-01", { truncated: false, complaintLabelsRead: true }).resolutionRate).toBeNull();
  });
  it("groups the detailed reasons LeadFlow AI saves", () => {
    expect(reasonGroup("Not verified: the date differs. Use Check again on the card before confirming with the customer.")).toBe("The change could not be verified");
    expect(reasonGroup("The change could not be made (timeout). Review it and approve it on the card.")).toBe("The change could not be made (error)");
    expect(reasonGroup("The customer confirmation was not sent: send it from the card.")).toBe("The customer confirmation was not sent, or may not have been");
    expect(reasonGroup("LeadFlow couldn't match exactly one appointment.")).toBe("LeadFlow couldn't match exactly one appointment.");
  });
  it("date range: start on or before end, at most 92 days, real dates", () => {
    expect(validRange("2026-12-01", "2026-12-01")).toBe(true);
    expect(validRange("2026-09-05", "2026-12-05")).toBe(true);
    expect(validRange("2026-09-04", "2026-12-05")).toBe(false);
    expect(validRange("2026-12-05", "2026-12-01")).toBe(false);
    expect(validRange("2026-02-30", "2026-03-01")).toBe(false);
  });
});

describe("CSV export removes sensitive information", () => {
  it("names, phones, emails, addresses, units and codes; keeps times, prices and years", () => {
    const text = "Hi it's Robert Cook. Code is 0404. Lockbox: 12B9. Gate #4471. Call (817) 565-9612 or +1 202-555-0123 or rob.cook@example.com. "
      + "I'm at 4410 Wisconsin Ave NW, Apt 3B, Washington DC 20016. Robert again. Arrive 10:30, $180 ok, Dec 12 2026.";
    const out = redactText(text, ["Robert Cook"]);
    for (const secret of ["Robert", "Cook", "0404", "12B9", "4471", "817", "565-9612", "202-555", "rob.cook", "example.com", "4410", "Wisconsin", "3B", "20016"]) expect(out).not.toContain(secret);
    expect(out).toContain("10:30"); expect(out).toContain("$180"); expect(out).toContain("2026");
    expect(out).toContain("[name]"); expect(out).toContain("[phone]"); expect(out).toContain("[email]"); expect(out).toContain("[address]"); expect(out).toContain("[unit]");
    expect(out).toMatch(/Code \[code\]/); expect(out).toMatch(/Lockbox \[code\]/);
  });
  it("one line per request with the agreed columns; quotes and formulas made safe", () => {
    const row = toAuditRow(7, RECEIVED, task({ sourceText: "=HYPERLINK(\"x\") Robert at 202-555-0123" }), action("update_instructions", auto("not_run", ["The cleaners have already started this visit."])), new Set())!;
    const csv = auditCsv([row]);
    const lines = csv.trim().split("\r\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe('"Task ID","Date (ET)","Channel","Handled by AI","Customer request","AI response","Action attempted","Action status","Reason AI could not complete","Task","Complaint","Payment"');
    expect(lines[1]).toContain('"\'=HYPERLINK(""x"") [name] at [phone]"');
    expect(lines[1]).toContain('"Thanks [name], adding it now."');
    expect(lines[1]).toContain('"The cleaners have already started this visit."');
    expect(csv).not.toContain("Robert"); expect(csv).not.toContain("555-0123");
  });
});

describe("admin staff only, read-only", () => {
  let agent: any;
  const statements: string[] = [];
  beforeEach(() => {
    vi.clearAllMocks(); statements.length = 0;
    agent = { id: 42, name: "Synthetic", email: "admin@example.invalid", isActive: 1, isAdmin: 1, pagePermissions: null };
    boundary.getAgentById.mockImplementation(async () => agent);
    boundary.getDb.mockResolvedValue({ execute: async (query: any) => {
      const text = (query.queryChunks ?? []).map((chunk: any) => Array.isArray(chunk?.value) ? chunk.value.join("") : "").join("");
      statements.push(text);
      if (/FROM ops_chat_messages t/.test(text)) return [[{ id: 1, createdAt: new Date(RECEIVED), taskMeta: task(), actionMeta: action("update_instructions", auto("resolved")) },
        { id: 2, createdAt: new Date(RECEIVED), taskMeta: task({ sourceText: "Robert here, my code is 9911" }), actionMeta: null }], []];
      return [[], []];
    } });
  });
  async function caller(cookie: string | null) {
    const { aiHandlingAuditRouter } = await import("./aiHandlingAuditRouter");
    return aiHandlingAuditRouter.createCaller({ req: { headers: cookie ? { cookie } : {} }, res: {}, user: null } as any);
  }
  async function staffCookie(isAdmin: boolean) {
    const { signAgentSession } = await import("./_core/agentAuth");
    const { AGENT_COOKIE_NAME } = await import("../shared/const");
    return `${AGENT_COOKIE_NAME}=${await signAgentSession({ agentId: 42, agentName: "Synthetic", agentEmail: "admin@example.invalid", isAdmin })}`;
  }
  const input = { from: "2026-12-01", to: "2026-12-05", excludeComplaints: true, excludePayment: true };

  it("refuses without a login and for staff who are not admins", async () => {
    await expect((await caller(null)).report(input)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    agent.isAdmin = 0;
    await expect((await caller(await staffCookie(false))).report(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect((await caller(await staffCookie(false))).csv(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(boundary.getDb).not.toHaveBeenCalled();
  });
  it("admin: the report and the redacted CSV, using SELECT statements only", async () => {
    const api = await caller(await staffCookie(true));
    const report = await api.report(input);
    expect(report).toMatchObject({ total: 2, handledByAi: 1, neededStaff: 1, resolutionRate: 50 });
    const file = await api.csv(input);
    expect(file.filename).toBe("ai-handling-audit-2026-12-01-to-2026-12-05.csv");
    expect(file.csv).toContain("my code [code]"); expect(file.csv).not.toContain("9911"); expect(file.csv).not.toContain("Robert");
    expect(statements.length).toBeGreaterThan(0);
    for (const statement of statements) expect(statement.trim()).toMatch(/^SELECT /);
  });
  it("rejects a bad date range before reading anything", async () => {
    const api = await caller(await staffCookie(true));
    await expect(api.report({ ...input, from: "2026-12-06" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(api.report({ ...input, from: "2026-01-01" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(boundary.getDb).not.toHaveBeenCalled();
  });
});
