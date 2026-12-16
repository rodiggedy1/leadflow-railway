// AI Improvement Review (owner-approved 2026-12-15): offline tests with invented data only. No network, no database, no keys.
// Covers: which tasks are included, anonymisation (including nested records and error details), the separate outcome
// signals, gaps, timestamps, related tasks, "resolved later" never inferred from more replies, SELECT-only reads, admin-only
// access, the allowed sizes, and the page box.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => ({ getDb: vi.fn(), getAgentById: vi.fn() }));
vi.mock("./db", () => ({ getDb: boundary.getDb, getAgentById: boundary.getAgentById, getPool: vi.fn() }));
vi.mock("./_core/env", () => ({ ENV: { cookieSecret: "synthetic-offline-audit-secret" } }));

import {
  REVIEW_DEFAULT_LIMIT, REVIEW_LIMITS, actionOutcome, authorOf, buildReview, conversationEntries, conversationWindow, exclusionReason,
  kindOf, outcomeSignals, readReviewSource, redactDeep, redactReviewText, ref, runImprovementReview, sensitiveKey, type ActionRow, type ReviewSource, type TaskRow,
} from "./aiImprovementReview";
import { aiHandlingAuditRouter } from "./aiHandlingAuditRouter";
import { signAgentSession } from "./_core/agentAuth";
import { AGENT_COOKIE_NAME } from "../shared/const";

const AI = { id: "leadflow-ai", name: "LeadFlow AI" };
const STAFF = { id: "agent-7", name: "Dana Staff" };
const T0 = Date.parse("2026-12-10T15:00:00.000Z");
const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
const PHONE = "+12025550143";
const NAME = "Zelda Quorn";
const ADDRESS = "4821 Larkspur Lane";

const baseTask = (id: number, extra: Record<string, unknown> = {}) => ({
  id, version: 1, kind: "claude_customer_task", sessionId: 501, customerName: NAME, customerPhone: PHONE,
  sourceMessageId: `msg-${id}`, sourceText: `Hi this is ${NAME}, can you move my cleaning to Friday? Gate code is 4471.`, receivedAt: T0,
  title: "Reschedule request", items: [{ id: "i1", title: "Move the visit to Friday", evidenceQuote: "move my cleaning to Friday", completedBy: null, completedAt: null }],
  status: "unclaimed", owner: null, claimedAt: null, completedAt: null, completedBy: null, completionNote: null,
  reply: { text: "Thanks! Our team will get back to you shortly.", status: "sent", providerMessageId: `out-${id}` },
  activity: [{ action: "created", at: T0 + 5_000, actor: null, note: `Created from ${NAME}'s text` }], ...extra,
});
const taskRow = (id: number, key: string | null, task: any, createdAtMs = T0 + 5_000): TaskRow => ({ id, createdAtMs, key, cardStatus: null, lastActivityAt: null, task });
const actionRow = (rowId: number, record: any, cardStatus: string | null = null): ActionRow => ({ rowId, key: `claude-booking-action:v1:${record?.taskId}`, cardStatus, createdAtMs: T0, record });

function source(scanned: TaskRow[], extra: Partial<ReviewSource> = {}): ReviewSource {
  return {
    generatedAtMs: T0 + DAY, limit: 100, scanned, scanStoppedAtMax: false, actionsByTask: new Map(), sessions: [], drafts: [],
    emailReceipts: new Map(), callReceipts: new Map(), voiceCalls: new Map(), emailSent: [], bookings: [], bookingActivity: [],
    bookingActivityTruncated: false, readErrors: [], ...extra,
  };
}

describe("which tasks are included", () => {
  it("names the kind from the saved key, or from the content when the key is missing", () => {
    expect(kindOf("cs-task:v1:abc", {})).toBe("sms");
    expect(kindOf("cs-task:v1:abc:change-2", {})).toBe("sms_extra_change");
    expect(kindOf("ce-task:v1:abc", {})).toBe("email");
    expect(kindOf("cc-task:v1:abc", {})).toBe("madison_call");
    expect(kindOf("sc-task:v1:abc", {})).toBe("staff_call");
    expect(kindOf("claude-task-secondary:12", {})).toBe("leftover_split");
    expect(kindOf("cs-eta-wait:abc", {})).toBe("eta_wait");
    expect(kindOf("instinct-handled:v1:msg:abc", {})).toBe("handled_work");
    expect(kindOf(null, { call: { provider: "openphone" } })).toBe("staff_call");
    expect(kindOf(null, { call: { provider: "vapi" } })).toBe("madison_call");
    expect(kindOf(null, { email: { threadId: "t" } })).toBe("email");
    expect(kindOf(null, { title: "Customer is waiting for an ETA" })).toBe("eta_wait");
    expect(kindOf(null, { title: "Appointment confirmed by text — needs staff" })).toBe("handled_work");
    expect(kindOf(null, { sourceMessageId: "launch27-change:99" })).toBe("launch27_change");
  });

  it("leaves out Launch27 alerts, staff phone calls and tasks LeadFlow AI finished by itself; keeps the rest", () => {
    const task = baseTask(1);
    expect(exclusionReason("launch27_change", task, [])).toBe("Launch27 change alert");
    expect(exclusionReason("staff_call", task, [])).toBe("Task from a staff phone call");
    const resolved = actionRow(1, { taskId: 1, autopilot: { outcome: "resolved" } });
    expect(exclusionReason("sms", task, [resolved])).toBe("Finished by LeadFlow AI without staff");
    // A dismissed record does not count as finished by the AI; an open one keeps the task in.
    expect(exclusionReason("sms", task, [resolved, actionRow(2, { taskId: 1, autopilot: { outcome: "open" } })])).toBeNull();
    expect(exclusionReason("sms", task, [actionRow(3, { taskId: 1, autopilot: { outcome: "resolved" } }, "dismissed")])).toBeNull();
    expect(exclusionReason("sms", { ...task, items: [{ id: "a", completedBy: AI }] }, [])).toBe("Finished by LeadFlow AI without staff");
    expect(exclusionReason("sms", { ...task, items: [{ id: "a", completedBy: AI }, { id: "b", completedBy: STAFF }] }, [])).toBeNull();
    expect(exclusionReason("sms", task, [])).toBeNull();
  });
});

describe("anonymisation", () => {
  it("removes payment links, tokens, payment IDs, credentials, emails, phones, addresses and codes from text", () => {
    const text = [
      `Pay here https://checkout.stripe.com/c/pay/cs_live_a1B2c3D4e5F6g7H8i9J0kLmNoPqRsTuV#fidkdWxOYHwnPyd1blpxYHZxWjA0`,
      "card pm_1QabcDEFghiJKLmn and pi_3QabcDEFghiJKL1234",
      "key sk_live_51Habcdefghijklmnop whsec_abcdefgh12345678",
      "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
      "Authorization: Bearer abcdEFGH1234ijkl5678",
      "password: hunter2!x and api_key=AKIAABCDEFGH",
      "hex 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
      `Email me at zelda.q@example.invalid or call 202-555-0143. I live at ${ADDRESS}, apt 4B. Lockbox code 9921.`,
    ].join("\n");
    const out = redactReviewText(text, [NAME, ADDRESS, "zelda.q@example.invalid"]);
    for (const leaked of ["cs_live_a1B2", "fidkdWx", "pm_1Qabc", "pi_3Qabc", "sk_live_", "whsec_", "eyJhbGci", "abcdEFGH1234", "hunter2", "AKIAABCD",
      "9f86d0818", "zelda.q", "555-0143", "4821", "Larkspur", "4B", "9921"]) expect(out, leaked).not.toContain(leaked);
    expect(out).toContain("[link:checkout.stripe.com/c/pay/[token]]");
    expect(out).toContain("[payment-id]");
    expect(out).toContain("[secret]");
    expect(out).toContain("Bearer [token]");
    expect(redactReviewText(`Hi ${NAME} here`, [NAME])).toBe("Hi [name] here");
    // Phone numbers without separators, as providers record them (the audit's rule misses these).
    expect(redactReviewText("to +12025550143, from 12025550143 or 2025550143.")).toBe("to [phone], from [phone] or [phone].");
    expect(JSON.stringify(redactDeep({ failures: [{ to: PHONE, from: "+447700900123" }] }, []))).not.toMatch(/2025550143|7700900123/);
    // Ordinary words, dates and times stay readable.
    expect(redactReviewText("Can you come Friday at 10am instead? Dec 12 2026.")).toBe("Can you come Friday at 10am instead? Dec 12 2026.");
  });

  it("removes sensitive fields inside nested records and error details, and keeps codes and statuses", () => {
    expect(sensitiveKey("clientSecret")).toBe(true);
    expect(sensitiveKey("access_token")).toBe(true);
    expect(sensitiveKey("customerEmail")).toBe(true);
    expect(sensitiveKey("customerName")).toBe(true);
    expect(sensitiveKey("paymentIntentId")).toBe(true);
    expect(sensitiveKey("errorCode")).toBe(false);
    expect(sensitiveKey("status")).toBe(false);
    const nested = {
      errorCode: "BOOKING_NOT_FOUND", status: "failed",
      failures: [{ stage: "stripe", detail: { clientSecret: "pi_123_secret_abc", paymentLink: "https://pay.example/x/abc", note: `Card for ${NAME} declined; see https://dashboard.stripe.com/payments/pi_3QabcDEFghiJKL1234` } }],
      request: { headers: { authorization: "Bearer zzzzzzzzzzzz" }, body: { customerName: NAME, customerPhone: PHONE, address: ADDRESS, gateCode: "1234" } },
      deep: { a: { b: { c: { d: { e: { f: { g: { h: { i: "too deep" } } } } } } } } },
      many: Array.from({ length: 60 }, (_, i) => i),
    };
    const out = redactDeep(nested, [NAME, ADDRESS]) as any;
    const text = JSON.stringify(out);
    for (const leaked of ["pi_123_secret", "pay.example/x", "zzzzzzzz", NAME, "Zelda", "2025550143", "Larkspur", "1234", "pi_3Qabc"]) expect(text, leaked).not.toContain(leaked);
    expect(out.errorCode).toBe("BOOKING_NOT_FOUND");
    expect(out.status).toBe("failed");
    expect(out.failures[0].detail.clientSecret).toBe("[removed]");
    expect(out.failures[0].detail.paymentLink).toBe("[removed]");
    expect(out.failures[0].detail.note).toContain("[link:dashboard.stripe.com/payments/[token]]");
    expect(out.request.headers).toBe("[removed]");
    expect(out.request.body.customerName).toBe("[removed]");
    expect(text).toContain("[nested record not shown]");
    expect(out.many).toHaveLength(51);
    expect(out.many[50]).toBe("[10 more not shown]");
  });
});

describe("conversation", () => {
  it("names authors (Instinct, LeadFlow AI, other AI, staff by name, notes, unknown)", () => {
    expect(authorOf({ role: "user" })).toEqual({ type: "customer", name: null });
    expect(authorOf({ role: "assistant", senderName: "Instinct" }).type).toBe("instinct");
    expect(authorOf({ role: "assistant", senderName: "LeadFlow AI" }).type).toBe("leadflow_ai");
    expect(authorOf({ role: "assistant", senderName: "Madison (AI)" }).type).toBe("other_ai");
    expect(authorOf({ role: "assistant", senderName: "Dana Staff" })).toEqual({ type: "staff", name: "Dana Staff" });
    expect(authorOf({ role: "assistant", senderName: "OpenPhone" })).toEqual({ type: "staff", name: "Quo app (person not recorded)" });
    expect(authorOf({ role: "note", senderName: "Dana Staff" }).type).toBe("internal_note");
    expect(authorOf({ role: "assistant" })).toEqual({ type: "unknown", name: null });
  });

  it("counts each text once across conversations and keeps up to 30 messages each side of the task's message", () => {
    const history = Array.from({ length: 80 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", senderName: i % 2 ? "Instinct" : undefined,
      content: `message ${i}`, ts: T0 + (i - 40) * MIN, opMsgId: `m${i}` }));
    const twin = { ...history[40], ts: T0 + 30_000, opMsgId: undefined }; // the inbox copy of the same text (no id, same words, 30s later)
    const entries = conversationEntries([{ id: 1, messageHistory: JSON.stringify(history) }, { id: 2, messageHistory: [history[10], twin] }]);
    expect(entries).toHaveLength(80);
    const window = conversationWindow(entries, T0, ref("m40"));
    expect(window.anchorFound).toBe(true);
    expect(window.messages).toHaveLength(60);
    expect(window.messages.find(message => message.isTaskMessage)?.text).toBe("message 40");
    expect(window.omittedBefore).toBe(11);
    expect(window.omittedAfter).toBe(9);
  });
});

describe("outcomes", () => {
  const record = (extra: Record<string, unknown>) => ({ taskId: 1, request: { type: "reschedule_visit" }, history: [], ...extra });

  it("reads each booking change's result from its own record", () => {
    expect(actionOutcome(actionRow(1, record({ status: "verified", execution: { by: AI }, verification: { outcome: "verified" } })))).toBe("verified_by_ai");
    expect(actionOutcome(actionRow(1, record({ status: "verified", execution: { by: STAFF }, verification: { outcome: "verified" } })))).toBe("verified_after_staff_change");
    expect(actionOutcome(actionRow(1, record({ status: "verification_failed", execution: { by: AI } })))).toBe("failed");
    expect(actionOutcome(actionRow(1, record({ status: "proposed", history: [{ action: "execution_failed" }] })))).toBe("failed");
    expect(actionOutcome(actionRow(1, record({ status: "executed", execution: { by: STAFF } })))).toBe("changed_not_verified");
    expect(actionOutcome(actionRow(1, record({ status: "proposed" }), "dismissed"))).toBe("not_changed_dismissed");
    expect(actionOutcome(actionRow(1, record({ status: "closed" })))).toBe("not_changed_closed");
    expect(actionOutcome(actionRow(1, record({ status: "proposed" })))).toBe("not_changed_waiting");
    expect(actionOutcome(actionRow(1, null))).toBe("unknown");
  });

  it("keeps Instinct's claim, verified execution, failure, staff completion and unknown outcome apart", () => {
    const claim = baseTask(1, { reply: { text: "Done! I've moved your cleaning to Friday.", status: "sent" } });
    const kinds = (task: any, actions: any[] = [], failures: string[] = []) => outcomeSignals(task, actions, failures).map(signal => signal.kind);
    // A claim alone is not proof: the outcome stays unknown.
    expect(kinds(claim)).toEqual(["instinct_claimed_completed", "still_open"]);
    expect(kinds(baseTask(1))).toEqual(["instinct_promised_follow_up", "still_open", "unknown_outcome"]);
    const verified = { ...actionRow(9, record({ status: "verified", execution: { by: AI } })), outcome: "verified_by_ai" as const };
    expect(kinds(claim, [verified])).toContain("verified_successful_execution");
    const failed = { ...actionRow(9, record({ status: "verification_failed" })), outcome: "failed" as const };
    expect(kinds(claim, [failed], ["Processing receipt: send / QUO_TIMEOUT (status FAILED)."])).toEqual(["instinct_claimed_completed", "failed_execution", "failed_execution", "still_open"]);
    const done = baseTask(1, { status: "done", completedBy: STAFF, items: [{ id: "a", title: "x", completedBy: STAFF }] });
    expect(kinds(done)).toEqual(["instinct_promised_follow_up", "staff_completed"]);
  });
});

describe("the review (built from invented records)", () => {
  const sms = (id: number, at: number, extra: Record<string, unknown> = {}) => taskRow(id, `cs-task:v1:${id}`, baseTask(id, { receivedAt: at, sourceMessageId: `msg-${id}`, ...extra }), at + 5_000);
  const session = {
    id: 501, leadPhone: PHONE, leadName: NAME, address: ADDRESS, createdAtMs: T0 - 30 * DAY, messageHistory: JSON.stringify([
      { role: "user", content: `Hi it's ${NAME} at ${ADDRESS}`, ts: T0 - 2 * MIN, opMsgId: "msg-early" },
      { role: "user", content: "Can you move my cleaning to Friday?", ts: T0, opMsgId: "msg-100" },
      { role: "user", content: "Actually make it Saturday", ts: T0 + 90_000, opMsgId: "msg-101" },
      { role: "assistant", senderName: "Instinct", content: "Thanks! Our team will get back to you shortly.", ts: T0 + 20_000 },
      { role: "assistant", senderName: "Instinct", content: "Still checking on that for you!", ts: T0 + 3 * HOUR },
      { role: "assistant", senderName: "Dana Staff", content: "Moved you to Saturday 10am.", ts: T0 + 4 * HOUR },
      { role: "note", senderName: "Dana Staff", content: "Done in Launch27", ts: T0 + 4 * HOUR + MIN },
    ]),
  };
  const draft = (id: number, inbound: string, createdAtMs: number, extra: Record<string, unknown> = {}) => ({
    id, inboundRef: ref(inbound), inboundId: inbound, sessionId: 501, status: "SENT", capability: "claude_customer_reply_v1", capabilityVersion: 3,
    sendPolicyMode: "auto", sendPolicyEnabled: 1, sendPolicyEvaluatedAtMs: createdAtMs + 1_000, binding: { createdAt: createdAtMs - 2_000 },
    capabilityResult: { phase: "done", taskId: null }, generatedDraft: null, approvedText: null, outboundRef: null, sentAtMs: createdAtMs + 15_000,
    deliveredAtMs: null, errorStage: null, errorCode: null, errorMessage: null, dismissedBy: null, dismissedAtMs: null, createdAtMs, updatedAtMs: createdAtMs + 16_000, ...extra,
  });

  function sample() {
    const rows = [
      sms(103, T0 + 2 * DAY, { title: "Second reschedule", reply: { text: "Moved you to Saturday!", status: "sent" } }),
      taskRow(104, "cs-task:v1:104", { ...baseTask(104), sourceMessageId: "launch27-change:77", receivedAt: T0 + DAY }),
      taskRow(105, "sc-task:v1:105", baseTask(105, { receivedAt: T0 + DAY, call: { provider: "openphone" } })),
      sms(102, T0 + 2 * HOUR, { sourceMessageId: "msg-100" }),  // a second task from the very same message
      sms(101, T0 + 90_000),
      sms(100, T0),
    ];
    return source(rows, {
      sessions: [session],
      drafts: [
        draft(900, "msg-100", T0 + 2_000, { status: "FAILED", errorStage: "send", errorCode: "QUO_TIMEOUT",
          errorMessage: JSON.stringify({ failures: [{ code: "QUO_TIMEOUT", detail: { url: "https://api.example/messages?token=abc", customerPhone: PHONE, note: `${NAME} not reached` } }] }) }),
        draft(901, "msg-101", T0 + 92_000, { capabilityResult: { phase: "done", taskId: 101 } }),
      ],
      actionsByTask: new Map([
        [100, [actionRow(700, { taskId: 100, status: "proposed", request: { type: "reschedule_visit", evidenceQuote: `${NAME} said move` },
          autopilot: { outcome: "open", remaining: ["LeadFlow couldn't match exactly one appointment."] }, history: [{ action: "proposed", at: T0 + 6_000, actor: null }] })]],
        [103, [actionRow(701, { taskId: 103, status: "verified", request: { type: "reschedule_visit" }, execution: { by: AI, at: T0 + 2 * DAY + MIN, bookingId: 55 },
          verification: { outcome: "verified" }, autopilot: { outcome: "open", remaining: ["Confirm the cleaner"] }, history: [] })]],
        [104, [actionRow(702, { taskId: 104, autopilot: { outcome: "resolved" } })]],
      ]),
      bookings: [{ id: 55, phoneKey: "2025550143", customerName: NAME, address: ADDRESS, email: "zelda.q@example.invalid" }],
      bookingActivity: [{ rowId: 1, channel: "booking_activity", quickAction: "booking_rescheduled", authorName: "Dana Staff", createdAtMs: T0 + 4 * HOUR,
        meta: { bookingId: 55, customerName: NAME, from: "Fri", to: "Sat" } }],
    });
  }

  it("keeps the newest included tasks in order, counts the left-out ones and lists the size and dates covered", () => {
    const review = buildReview(sample());
    expect(review.report).toBe("AI Improvement Review");
    expect(review.tasks.map(task => task.taskId)).toEqual([103, 102, 101, 100]);
    expect(review.summary.excluded).toEqual({ "Launch27 change alert": 1, "Task from a staff phone call": 1 });
    expect(review.summary.tasksRead).toBe(6);
    expect(review.requested).toBe(100);
    expect(review.returned).toBe(4);
    expect(review.fewerThanRequested).toBe("There are fewer matching tasks than requested.");
    expect(review.coveredFrom).toBe(new Date(T0 + 5_000).toISOString());
    expect(review.coveredTo).toBe(new Date(T0 + 2 * DAY + 5_000).toISOString());
    expect(review.generatedAt).toBe(new Date(T0 + DAY).toISOString());
    const limited = buildReview({ ...sample(), limit: 2 });
    expect(limited.tasks.map(task => task.taskId)).toEqual([103, 102]);
    expect(limited.fewerThanRequested).toBeNull();
  });

  it("contains no customer name, phone, email, address, code or raw message ID anywhere", () => {
    const text = JSON.stringify(buildReview(sample()));
    for (const leaked of [NAME, "Zelda", "Quorn", "2025550143", "202-555", "zelda.q", "4821", "Larkspur", "4471", "msg-100", "msg-101", "out-100", "token=abc", "api.example/messages?"]) {
      expect(text, leaked).not.toContain(leaked);
    }
    expect(text).toContain("Dana Staff"); // staff names are kept
    const first = buildReview(sample()).tasks[3];
    expect(first.customer).toEqual({ code: "C-01", phoneLast4: "0143" });
    // The same customer keeps the same code on every task.
    expect(new Set(buildReview(sample()).tasks.map(task => task.customer.code))).toEqual(new Set(["C-01"]));
  });

  it("shows the conversation, the processing timeline and the nearby messages, receipts and tasks", () => {
    const task = buildReview(sample()).tasks.find(item => item.taskId === 100)!;
    expect(task.conversation.taskMessageFound).toBe(true);
    expect(task.conversation.messages.find(message => message.isTaskMessage)?.text).toBe("Can you move my cleaning to Friday?");
    expect(task.conversation.messages[0].text).toBe("Hi it's [name] at [address]");
    expect(task.timestamps.nearbyCustomerMessages.map(message => message.secondsFromTaskMessage)).toEqual([-120, 90]);
    expect(task.timestamps.nearbyProcessingReceipts.map(receipt => [receipt.receiptId, receipt.taskId])).toEqual([[901, 101]]);
    expect(task.timestamps.nearbyTasksForCustomer.map(other => other.taskId)).toEqual([101]);
    expect(task.timestamps.secondsFromMessageToTask).toBe(5);
    const events = task.timestamps.processing.map(event => event.event);
    expect(events.slice(0, 4)).toEqual(["message created at provider", "customer message received", "Instinct started processing (receipt created)", "send policy evaluated"]);
    expect(events).toContain("task created");
    expect(events).toContain("booking change #700: proposed");
    expect(task.timestamps.processing.every(event => /\.\d{3}Z$/.test(event.at!))).toBe(true);
  });

  it("reports recorded failures with redacted error detail, the escalation reason and what staff did", () => {
    const task = buildReview(sample()).tasks.find(item => item.taskId === 100)!;
    expect(task.errors.recorded).toEqual(["Processing receipt: send / QUO_TIMEOUT (status FAILED)."]);
    const detail = task.errors.processingReceipt!.errorDetail as any;
    expect(detail.failures[0].code).toBe("QUO_TIMEOUT");
    expect(detail.failures[0].detail.url).toBe("[removed]");
    expect(detail.failures[0].detail.customerPhone).toBe("[removed]");
    expect(detail.failures[0].detail.note).toBe("[name] not reached");
    expect(task.escalation.systemReason).toEqual(["LeadFlow couldn't match exactly one appointment."]);
    expect(task.escalation.createdNote).toBe("Created from [name]'s text");
    expect(task.bookingChanges[0]).toMatchObject({ recordId: 700, outcome: "not_changed_waiting" });
    expect(task.outcome.signals.map(signal => signal.kind)).toEqual(["instinct_promised_follow_up", "failed_execution", "still_open"]);
    expect(task.staff.textsSentByStaffAfterTask).toEqual([{ at: new Date(T0 + 4 * HOUR).toISOString(), by: "Dana Staff", text: "Moved you to Saturday 10am." }]);
    expect(task.staff.internalNotesAfterTask[0].text).toBe("Done in Launch27");
    expect(task.staff.bookingActivityAfterTask[0]).toMatchObject({ kind: "booking_rescheduled", by: "Dana Staff", bookingId: 55 });
    expect((task.staff.bookingActivityAfterTask[0].record as any).customerName).toBe("[removed]");
    expect(task.generation).toMatchObject({ channel: "text", capability: "claude_customer_reply_v1", capabilityVersion: 3, sendPolicyMode: "auto", aiModel: null, appVersion: null });
  });

  it("never treats more Instinct replies as resolving the request; only a later AI-verified change of the same kind is 'possible'", () => {
    const review = buildReview(sample());
    const first = review.tasks.find(item => item.taskId === 100)!;
    expect(first.laterResolution.instinctRepliesAfterTask).toBe(2); // two more Instinct texts, still not proof of resolution
    expect(first.laterResolution.resolvedByInstinctLater).toBe("possible"); // task 103 had the same kind of change verified by LeadFlow AI
    expect(first.laterResolution.laterAiVerifiedChanges).toEqual([{ taskId: 103, requestType: "reschedule_visit", sameKind: true }]);
    const noLaterChange = buildReview({ ...sample(), actionsByTask: new Map([...sample().actionsByTask].filter(([id]) => id !== 103)) });
    const again = noLaterChange.tasks.find(item => item.taskId === 100)!;
    expect(again.laterResolution.instinctRepliesAfterTask).toBe(2);
    expect(again.laterResolution.resolvedByInstinctLater).toBe("not_established");
  });

  it("groups tasks from the same message and possible repeats of the same request", () => {
    const review = buildReview(sample());
    expect(review.groups).toContainEqual({ kind: "same_message", taskIds: [100, 102] });
    expect(review.groups.some(group => group.kind === "possible_same_request" && group.taskIds.includes(103) && group.taskIds.includes(101))).toBe(true);
    expect(review.summary.relatedGroups.sameMessage).toBe(1);
    const task = review.tasks.find(item => item.taskId === 100)!;
    expect(task.related.sameMessage).toEqual([{ taskId: 102, kind: "sms", excluded: null }]);
  });

  it("flags missing records, truncated conversations and details that were never stored", () => {
    const review = buildReview(sample());
    const first = review.tasks.find(item => item.taskId === 100)!;
    expect(first.gaps).toEqual(expect.arrayContaining(["server_log_diagnostics_not_included (some Instinct diagnostics are written only to the server log)",
      "ai_model_not_recorded", "app_version_not_recorded"]));
    const noReceipt = review.tasks.find(item => item.taskId === 103)!;
    expect(noReceipt.gaps).toEqual(expect.arrayContaining(["processing_receipt_missing", "task_message_not_found_in_conversation"]));
    const bare = buildReview(source([sms(200, T0, { customerPhone: "+12025550999", sessionId: 999 })], {
      drafts: [draft(950, "msg-200", T0, { status: "FAILED", errorStage: "generate", errorCode: "MODEL_ERROR", sessionId: 999 })] })).tasks[0];
    expect(bare.gaps).toEqual(expect.arrayContaining(["no_text_conversation_found", "error_details_not_stored (only the error code was saved)",
      "no_leadflow_booking_found_for_customer (changes made in Launch27 are not visible here)"]));
    const long = Array.from({ length: 70 }, (_, i) => ({ role: "user", content: `m${i}`, ts: T0 - (70 - i) * MIN }));
    const truncated = buildReview(source([sms(300, T0)], { sessions: [{ ...session, messageHistory: long }] })).tasks[0];
    expect(truncated.gaps).toContain("conversation_truncated_before (40 earlier messages not included)");
    expect(first.gaps.some(gap => gap.startsWith("database_time_offset_suspected"))).toBe(false);
    // A task row whose database time is 5 hours off the time recorded inside the task is flagged, not silently mixed.
    const shifted = buildReview(source([sms(400, T0)].map(row => ({ ...row, createdAtMs: T0 + 5_000 - 5 * HOUR })))).tasks[0];
    expect(shifted.gaps).toContain("database_time_offset_suspected (task row time differs from the recorded creation time by -5 hours)");
  });
});

// ─── Reading from the database (fake, records every statement) ────────────────────────────────────────────────────
const sqlText = (query: any) => (query.queryChunks ?? []).map((chunk: any) => Array.isArray(chunk?.value) ? chunk.value.join("") : "").join("");
function fakeDb(taskCount: number) {
  const statements: string[] = [];
  const tasks = Array.from({ length: taskCount }, (_, i) => {
    const id = 10_000 - i;
    return { id, createdAt: new Date(T0 - i * HOUR), activeDedupKey: `cs-task:v1:${id}`, cardStatus: null, lastActivityAt: null,
      metadata: JSON.stringify({ taskId: id, task: baseTask(id, { receivedAt: T0 - i * HOUR }) }) };
  });
  return {
    statements,
    execute: vi.fn(async (query: any) => {
      const text = sqlText(query).replace(/\s+/g, " ").trim();
      statements.push(text);
      if (text.includes("quickAction = 'claude_customer_task'")) {
        const params = (query.queryChunks ?? []).filter((chunk: any) => typeof chunk === "number");
        const cursor = text.includes("id <") ? params[0] : null;
        const limit = params[params.length - 1];
        return [tasks.filter(row => cursor === null || row.id < cursor).slice(0, limit)];
      }
      return [[]];
    }),
  };
}

describe("reading (SELECT only)", () => {
  it("reads only with SELECT statements and stops once it has the requested number of tasks", async () => {
    const db = fakeDb(700);
    const review = await runImprovementReview(db, 25, T0 + DAY);
    expect(review.returned).toBe(25);
    expect(db.statements.length).toBeGreaterThan(0);
    for (const statement of db.statements) expect(statement).toMatch(/^SELECT /);
    expect(db.statements.filter(statement => statement.includes("quickAction = 'claude_customer_task'"))).toHaveLength(1);
  });

  it("pages through older tasks when needed and reports failed lookups instead of stopping", async () => {
    const db = fakeDb(700);
    const realExecute = db.execute.getMockImplementation()!;
    db.execute.mockImplementation(async (query: any) => {
      if (sqlText(query).includes("FROM bookings")) throw new Error("table missing");
      return realExecute(query);
    });
    const source = await readReviewSource(db, 200, T0 + DAY);
    expect(source.scanned.length).toBe(200);
    expect(source.readErrors).toEqual(["bookings: table missing"]);
    expect(db.statements.filter(statement => statement.includes("quickAction = 'claude_customer_task'")).length).toBe(1);
    const all = await readReviewSource(fakeDb(700), 200 + 500, T0 + DAY);
    expect(all.scanned.length).toBe(700);
  });
});

// ─── Access and size ──────────────────────────────────────────────────────────────────────────────────────────────
describe("admin-only access and allowed sizes", () => {
  beforeEach(() => { boundary.getDb.mockReset(); boundary.getAgentById.mockReset(); });
  const caller = (cookie?: string) => aiHandlingAuditRouter.createCaller({ req: { headers: cookie ? { cookie } : {} }, res: {}, user: null } as any);
  const cookieFor = async (isAdmin: boolean) => {
    boundary.getAgentById.mockResolvedValue({ id: 42, name: "Synthetic", email: "admin@example.invalid", isActive: 1, isAdmin: isAdmin ? 1 : 0, pagePermissions: null });
    return `${AGENT_COOKIE_NAME}=${await signAgentSession({ agentId: 42, agentName: "Synthetic", agentEmail: "admin@example.invalid", isAdmin })}`;
  };

  it("refuses people who are not signed in or not admins, before reading anything", async () => {
    await expect(caller().improvementReview({ limit: 100 })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(caller(await cookieFor(false)).improvementReview({ limit: 100 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(boundary.getDb).not.toHaveBeenCalled();
  });

  it("accepts only 25, 50, 100 or 200 and returns a named JSON file made with SELECTs only", async () => {
    const db = fakeDb(30);
    boundary.getDb.mockResolvedValue(db);
    const admin = caller(await cookieFor(true));
    for (const bad of [0, 30, 201, 1000]) await expect(admin.improvementReview({ limit: bad as any })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(REVIEW_LIMITS).toEqual([25, 50, 100, 200]);
    expect(REVIEW_DEFAULT_LIMIT).toBe(100);
    const file = await admin.improvementReview({ limit: 25 });
    expect(file.filename).toMatch(/^ai-improvement-review-last-25-\d{4}-\d{2}-\d{2}\.json$/);
    expect(file.review.returned).toBe(25);
    for (const statement of db.statements) expect(statement).toMatch(/^SELECT /);
  });
});

// ─── The page ─────────────────────────────────────────────────────────────────────────────────────────────────────
describe("the page box", () => {
  const box = readFileSync(new URL("../client/src/components/AiImprovementReviewSection.tsx", import.meta.url), "utf8");
  const page = readFileSync(new URL("../client/src/pages/AiHandlingAudit.tsx", import.meta.url), "utf8");

  it("offers the last 25/50/100/200 tasks (100 by default) and a JSON download", () => {
    expect(box).toContain("AI Improvement Review");
    expect(box).toContain("IMPROVEMENT_REVIEW_LIMITS = [25, 50, 100, 200] as const");
    expect(box).toContain("useState<Limit>(100)");
    expect(box).toContain("Download JSON");
    expect(box).toContain("aiActions.aiHandlingAudit.improvementReview.fetch({ limit })");
    expect(box).toContain('type: "application/json;charset=utf-8"');
    expect(box).not.toMatch(/useMutation|\.mutate\(/);
  });

  it("is added at the end of the existing audit page, which is otherwise unchanged", () => {
    expect(page).toContain('import AiImprovementReviewSection from "@/components/AiImprovementReviewSection";');
    expect(page).toMatch(/<AiImprovementReviewSection \/>\s*<\/main>/);
    const original = page.replace('import AiImprovementReviewSection from "@/components/AiImprovementReviewSection";\n', "").replace("      <AiImprovementReviewSection />\n", "");
    const hash = createHash("sha256").update(original).digest("hex");
    expect(hash).toBe(ORIGINAL_PAGE_SHA256);
  });
});
const ORIGINAL_PAGE_SHA256 = "2b7705b13bd84e81685950e52e7821d72240d167bbf082e5f89a7604721c6316"; // client/src/pages/AiHandlingAudit.tsx on main 6609afdc
