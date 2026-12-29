import { createHash } from "node:crypto";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { describe, expect, it, vi } from "vitest";
import { CLAUDE_CUSTOMER_REPLY_CAPABILITY as capability, CLAUDE_CUSTOMER_TASK_ACTION as action, taskLaterMessages } from "../../shared/claudeCustomerTasks";
import { createClaudeCustomerTasksStore, type CustomerSmsBinding } from "./claudeCustomerTasksStore";
import { createClaudeCustomerSmsService } from "./claudeCustomerSms";
import { createClaudeCustomerSmsGenerator } from "./claudeCustomerSmsGeneration";
import { createClaudeCustomerTasksRouter } from "../claudeCustomerTasksRouter";
import { describeCustomerSmsFailure } from "./claudeCustomerSmsFailure";
vi.mock("../db", () => ({ getDb: vi.fn(async () => null) }));
vi.mock("../_core/agentAuth", () => ({ getAgentFromRequest: vi.fn(async () => null) }));

const owner = { id: "17", name: "Sam" }, other = { id: "18", name: "Sam" };
const plan = { replyText: "We'll take care of this and confirm once changed.", task: { title: "Move the visit and update access notes", items: [
  { title: "Move the visit to Friday", evidenceQuote: "move my visit to Friday" },
  { title: "Update the access instructions", evidenceQuote: "use gate 1234" },
] } };
function port(options: Parameters<typeof createClaudeCustomerTasksStore>[1] = {}) {
  const history = JSON.stringify([{ role: "user", content: "Please move my visit to Friday and use gate 1234", ts: 100, opMsgId: "inbound-1" }]);
  const binding: CustomerSmsBinding = { account: "account-1", sessionId: 7, providerMessageId: "inbound-1", fromPhone: "+17035551234",
    receivingPhoneNumberId: "PN-cs", receivingPhoneNumber: "+12028885362", inboundText: "Please move my visit to Friday and use gate 1234",
    createdAt: 100, receivedAt: 110, customerName: "Jane", historyHash: createHash("sha256").update(history).digest("hex") };
  let state: any = { sessions: [{ id: 7, leadPhone: binding.fromPhone, lastInboundPhoneNumberId: "PN-cs", smsOptOut: 0, messageCount: 1,
    leadSource: "cs-inbound", csQueue: "Clients", stage: "CS_INBOUND",
    messageHistory: history }], drafts: [], cards: [], next: 100, optouts: [] };
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  let tail = Promise.resolve(), failure = "";
  const db: any = {
    async transaction(fn: any) {
      let release!: () => void;
      const previous = tail; tail = new Promise<void>(resolve => { release = resolve; }); await previous;
      const before = structuredClone(state);
      try { return await fn(db); } catch (error) { state = before; throw error; } finally { release(); }
    },
    insert(table: any) { return { async values(values: any) {
      const name = getTableName(table);
      if (failure === name) throw new Error("offline insert failure");
      const target = name === "madison_sms_drafts" ? state.drafts : name === "ops_chat_messages" ? state.cards : null;
      if (!target) throw new Error(`Unexpected table ${name}`);
      if (target.some((row: any) => name === "madison_sms_drafts" ? row.inboundOpenPhoneId === values.inboundOpenPhoneId
        : values.activeDedupKey && row.activeDedupKey === values.activeDedupKey)) throw Object.assign(new Error("duplicate"), { code: "ER_DUP_ENTRY" });
      const id = ++state.next; target.push({ id, ...structuredClone(values) }); return [{ insertId: id, affectedRows: 1 }];
    } }; },
    async execute(query: any) {
      const q = new MySqlDialect().sqlToQuery(query); queries.push(q);
      const s = q.sql.replace(/\s+/g, " "), p = q.params;
      if (failure && s.includes(failure)) throw new Error("offline SQL failure");
      if (s.startsWith("SELECT")) {
        if (s.includes("FROM madison_sms_drafts WHERE inboundOpenPhoneId")) return [state.drafts.filter((row: any) => row.inboundOpenPhoneId === p[0])];
        if (s.includes("FROM madison_sms_drafts WHERE id")) return [state.drafts.filter((row: any) => row.id === p[0])];
        if (s.includes("FROM conversation_sessions WHERE id")) return [state.sessions.filter((row: any) => row.id === p[0])];
        if (s.includes("FROM sms_opt_outs")) return [state.optouts];
        if (s.includes("FROM cleaner_profiles")) return [[]]; // no cleaner phones in these tests
        if (s.includes("FROM ops_chat_messages WHERE id")) return [state.cards.filter((row: any) => row.id === p[0] && row.quickAction === p[1])];
        if (s.includes("FROM ops_chat_messages WHERE channel = 'command' AND quickAction = ? AND sessionId = ?")) return [state.cards
          .filter((row: any) => row.channel === "command" && row.quickAction === p[0] && row.sessionId === p[1]).sort((a: any, b: any) => b.id - a.id)];
        if (s.includes("FROM ops_chat_messages WHERE activeDedupKey = ?")) return [state.cards.filter((row: any) => row.activeDedupKey === p[0])];
        if (s.includes("FROM ops_chat_messages WHERE quickAction")) return [state.cards.filter((row: any) => row.quickAction === p[0] && row.channel === "command").sort((a: any, b: any) => b.id - a.id)];
      }
      if (s.startsWith("UPDATE ops_chat_messages SET createdAt")) {
        const row = state.cards.find((row: any) => row.id === p[1] && row.quickAction === p[2]);
        if (!row) return [{ affectedRows: 0 }]; row.createdAt = p[0]; return [{ affectedRows: 1 }];
      }
      if (s.startsWith("UPDATE ops_chat_messages")) {
        const row = state.cards.find((row: any) => row.id === p[2] && row.quickAction === p[3]);
        if (!row) return [{ affectedRows: 0 }]; row.metadata = p[0]; row.lastActivityAt = p[1]; return [{ affectedRows: 1 }];
      }
      if (s.startsWith("UPDATE conversation_sessions")) {
        const row = state.sessions.find((row: any) => row.id === p[3] && row.leadPhone === p[4]);
        if (!row) return [{ affectedRows: 0 }]; row.messageHistory = JSON.stringify([...JSON.parse(row.messageHistory), JSON.parse(p[0] as string)]);
        Object.assign(row, { lastMessageText: p[1], lastMessageTs: p[2], lastMessageRole: "assistant", messageCount: row.messageCount + 1 });
        return [{ affectedRows: 1 }];
      }
      if (s.startsWith("UPDATE madison_sms_drafts")) {
        if (s.includes("SET capabilityResult =")) {
          const row = state.drafts.find((row: any) => row.id === p[1] && row.capability === p[2]);
          if (!row) return [{ affectedRows: 0 }]; row.capabilityResult = JSON.parse(p[0] as string);
        } else if (s.includes("SET errorMessage =")) {
          const row = state.drafts.find((row: any) => row.id === p[1] && row.capability === p[2]
            && ["TOOLS_RUNNING", "SENDING"].includes(row.status) && !row.outboundOpenPhoneId && !row.sentAt && row.errorCode !== "SUBMISSION_UNCERTAIN");
          if (!row) return [{ affectedRows: 0 }]; row.errorMessage = p[0];
        } else if (s.includes("SET status = 'SENDING'")) {
          const row = state.drafts.find((row: any) => row.id === p[3] && row.capability === p[4] && row.status === "TOOLS_RUNNING");
          if (!row) return [{ affectedRows: 0 }]; Object.assign(row, { status: "SENDING", generatedDraft: p[0], approvedText: p[1], capabilityResult: JSON.parse(p[2] as string) });
        } else if (s.includes("SET status = 'SENT'")) {
          const row = state.drafts.find((row: any) => row.id === p[1] && row.capability === p[2] && row.status === "SENDING");
          if (!row) return [{ affectedRows: 0 }]; Object.assign(row, { status: "SENT", outboundOpenPhoneId: p[0], sentAt: new Date(), errorCode: null });
        } else if (s.includes("SET status = 'DISMISSED'")) {
          const beforeSubmission = s.includes("status IN ('TOOLS_RUNNING', 'SENDING')");
          const row = state.drafts.find((row: any) => row.id === p[1] && row.capability === p[2]
            && (beforeSubmission ? ["TOOLS_RUNNING", "SENDING"].includes(row.status) && !row.outboundOpenPhoneId && !row.sentAt
              && row.errorCode !== "SUBMISSION_UNCERTAIN" : row.status === "TOOLS_RUNNING"));
          if (!row) return [{ affectedRows: 0 }]; Object.assign(row, { status: "DISMISSED", errorCode: p[0] });
        } else if (s.includes("SET errorStage = 'SEND'")) {
          const row = state.drafts.find((row: any) => row.id === p[0] && row.capability === p[1] && row.status === "SENDING");
          if (!row) return [{ affectedRows: 0 }]; row.errorCode = "SUBMISSION_UNCERTAIN";
        } else throw new Error(`Unmocked update ${s}`);
        return [{ affectedRows: 1 }];
      }
      throw new Error(`Unmocked SQL: ${s}`);
    },
  };
  const store = createClaudeCustomerTasksStore(db, options);
  const task = () => JSON.parse(state.cards[0].metadata).task;
  async function prepared() { const claim = (await store.claim(binding))!; expect(await store.prepare(claim, plan)).toBe(true); return claim; }
  return { db, store, binding, queries, state: () => state, task, prepared, fail: (value: string) => { failure = value; } };
}

describe("customer task store — offline transactional SQL port", () => {
  it("claims the original provider ID exactly once under concurrent intake; no sibling or session creation", async () => {
    const h = port(); const claims = await Promise.all([h.store.claim(h.binding), h.store.claim(h.binding)]);
    expect(claims.filter(Boolean)).toHaveLength(1); expect(h.state().drafts).toHaveLength(1);
    expect(h.state().drafts[0]).toMatchObject({ inboundOpenPhoneId: "inbound-1", capability, status: "TOOLS_RUNNING" });
    expect(h.state().sessions).toHaveLength(1); expect(h.state().cards).toHaveLength(0);
    expect(h.queries.filter(q => q.sql.includes("conversation_sessions")).every(q => q.sql.includes("WHERE id ="))).toBe(true);
  });
  it.each(["DRAFT_READY", "FAILED", "SENT", "DISMISSED", "SENDING"])("an existing original-provider receipt in %s skips regardless of capability", async status => {
    const h = port(); h.state().drafts.push({ id: 900, inboundOpenPhoneId: "inbound-1", capability: "legacy_other", status });
    expect(await h.store.claim(h.binding)).toBeNull(); expect(h.queries).toHaveLength(1);
    expect(h.state().drafts).toHaveLength(1); expect(h.state().cards).toHaveLength(0);
  });
  it("errors surface instead of being mislabeled as duplicate intake", async () => {
    const h = port(); h.fail("madison_sms_drafts"); await expect(h.store.claim(h.binding)).rejects.toThrow("offline");
    expect(h.state().drafts).toHaveLength(0);
  });
  it("prepares exact text and concrete task atomically before any sender could run; source snapshot lives in same queue/stream record", async () => {
    const h = port(); const c = await h.prepared();
    expect(h.state().drafts[0]).toMatchObject({ status: "SENDING", generatedDraft: plan.replyText, approvedText: plan.replyText });
    expect(h.state().cards).toHaveLength(1); const task = h.task();
    expect(task).toMatchObject({ sourceMessageId: "inbound-1", sourceText: h.binding.inboundText, receivingPhoneNumberId: "PN-cs", status: "unclaimed", reply: { status: "prepared" } });
    expect(JSON.parse(h.state().cards[0].metadata)).toEqual({ taskId: task.id, task });
    expect(await h.store.get(task.id)).toEqual(task); expect(await h.store.list()).toEqual([task]);
    expect(await h.store.prepare(c, plan)).toBe(false); expect(h.state().cards).toHaveLength(1);
  });
  it.each(["ops_chat_messages", "UPDATE madison_sms_drafts SET status = 'SENDING'"])("prepare failure at %s rolls back task and leaves receipt pre-send", async failed => {
    const h = port(), c = (await h.store.claim(h.binding))!; h.fail(failed);
    await expect(h.store.prepare(c, plan)).rejects.toThrow(); expect(h.state().cards).toHaveLength(0);
    expect(h.state().drafts[0].status).toBe("TOOLS_RUNNING");
  });
  // Owner, 2026-12-01 (#14): a checklist item's quote no longer has to be word for word from the customer's text.
  it("a checklist item quote that isn't word for word no longer blocks saving the task", async () => {
    const h = port(), c = (await h.store.claim(h.binding))!;
    await expect(h.store.prepare(c, { ...plan, task: { ...plan.task, items: [{ title: "Invented", evidenceQuote: "Tuesday" }] } })).resolves.toBe(true);
    expect(h.state().cards).toHaveLength(1);
  });
  it.each(["phone", "line", "session_optout", "global_optout", "source_content", "source_id", "new_inbound", "human_reply"])("fresh prepare rejects %s change", async change => {
    const h = port(), c = (await h.store.claim(h.binding))!, s = h.state().sessions[0];
    if (change === "phone") s.leadPhone = "+12025559876";
    if (change === "line") s.lastInboundPhoneNumberId = "PN-other";
    if (change === "session_optout") s.smsOptOut = 1;
    if (change === "global_optout") h.state().optouts = [{ id: 1 }];
    if (change === "source_content") s.messageHistory = s.messageHistory.replace("Friday", "Saturday");
    if (change === "source_id") s.messageHistory = s.messageHistory.replace("inbound-1", "inbound-2");
    if (change === "new_inbound" || change === "human_reply") s.messageHistory = JSON.stringify([...JSON.parse(s.messageHistory), { role: change === "new_inbound" ? "user" : "assistant", content: "New text", ts: 120, opMsgId: "new-1" }]);

    expect(await h.store.prepare(c, plan)).toBe(false); expect(h.state().cards).toHaveLength(0);
    expect(h.state().drafts[0]).toMatchObject({ status: "DISMISSED", errorCode: "STALE_CUSTOMER_MESSAGE" });
  });
  it.each(["Yes please", "That's fine"])("keeps the same %s inbound link plan through formatting, metadata enrichment and reorder", async text => {
    const received: any[] = [{ role: "assistant", content: "Would you like the link?", ts: 90 },
      { role: "user", content: text, ts: 100, opMsgId: "inbound-1" }];
    const preparePlan = vi.fn(async (_tx, _claim, incoming) => ({ replyText: incoming.replyText, task: incoming.task }));
    const h = port({ preparePlan }); h.binding.inboundText = text;
    h.state().sessions[0].messageHistory = JSON.stringify(received);
    h.binding.historyHash = createHash("sha256").update(h.state().sessions[0].messageHistory).digest("hex");
    const claim = (await h.store.claim(h.binding))!;
    h.state().sessions[0].messageHistory = JSON.stringify([{ ...received[1], senderName: "Michael", metadata: { delivery: "received" } },
      { ...received[0], opMsgId: "older-enriched" }], null, 2);
    const linkPlan = { replyText: "Your existing verified link", task: null, smsBookingQuote: { preserved: true } };
    expect(await h.store.prepare(claim, linkPlan)).toEqual({ replyText: linkPlan.replyText, task: null });
    expect(preparePlan).toHaveBeenCalledWith(expect.anything(), claim, linkPlan);
    expect(h.state().drafts[0].status).toBe("SENDING");
  });
  it("blocks changed meaningful historical text while escalating the still-unanswered current turn", async () => {
    const h = port(); const old = { role: "assistant", content: "Old question", ts: 90 };
    h.state().sessions[0].messageHistory = JSON.stringify([old, ...JSON.parse(h.state().sessions[0].messageHistory)]);
    const c = (await h.store.claim(h.binding))!;
    h.state().sessions[0].messageHistory = h.state().sessions[0].messageHistory.replace("Old question", "Changed question");
    expect(await h.store.prepare(c, plan)).toBe(false);
    const review = await h.store.reportFailure(c, "CUSTOMER_REPLY_PREPARATION_STOPPED");
    expect(review).toMatchObject({ notify: true }); expect(h.task().reply.status).toBe("suppressed");
    expect(await h.store.reportFailure(c, "CUSTOMER_REPLY_PREPARATION_STOPPED")).toEqual({ skipped: "REVIEW_ALREADY_RECORDED" });
    expect(h.state().cards).toHaveLength(1);
  });
  it("durably records a config-stop failure task once without preparation or send", async () => {
    const h = port(), c = (await h.store.claim(h.binding))!;
    await h.store.suppress(c, "CONFIG_CHANGED");
    expect(await h.store.reportFailure(c, "CONFIG_CHANGED")).toMatchObject({ taskId: expect.any(Number), notify: true });
    expect(await h.store.reportFailure(c, "CONFIG_CHANGED")).toEqual({ skipped: "REVIEW_ALREADY_RECORDED" });
    expect(h.state().cards).toHaveLength(1); expect(h.task().reply.status).toBe("suppressed");
    expect(h.state().drafts[0].status).toBe("DISMISSED");
    expect(h.state().drafts[0].generatedDraft).toBeUndefined();
    expect(h.state().drafts[0].capabilityResult.failureReviewText).toBe("No customer reply was submitted.");
  });
  it.each([["optout", "OPTED_OUT"], ["wrong_phone", "SESSION_CHANGED"]])("never escalates a %s stop: skipped with reason %s", async (kind, reason) => {
    const h = port(), c = (await h.store.claim(h.binding))!;
    if (kind === "optout") h.state().sessions[0].smsOptOut = 1;
    if (kind === "wrong_phone") h.state().sessions[0].leadPhone = "+12025559876";
    expect(await h.store.reportFailure(c, "CONFIG_CHANGED")).toEqual({ skipped: reason }); expect(h.state().cards).toHaveLength(0);
  });
  it("the opt-out list also blocks the review task", async () => {
    const h = port(), c = (await h.store.claim(h.binding))!;
    h.state().optouts.push({ id: 1, phone: h.binding.fromPhone });
    expect(await h.store.reportFailure(c, "CONFIG_CHANGED")).toEqual({ skipped: "OPTED_OUT" }); expect(h.state().cards).toHaveLength(0);
  });
  // Staff must know: a newer customer text, a later reply or a changed line no longer hides a failed attempt.
  it.each(["new_inbound", "human_reply", "wrong_line"])("a %s change still creates the failure-review task (nothing is sent)", async kind => {
    const h = port(), c = (await h.store.claim(h.binding))!;
    if (kind === "wrong_line") h.state().sessions[0].lastInboundPhoneNumberId = "PN-other";
    if (kind === "new_inbound" || kind === "human_reply") h.state().sessions[0].messageHistory = JSON.stringify([
      ...JSON.parse(h.state().sessions[0].messageHistory), { role: kind === "new_inbound" ? "user" : "assistant", content: "Later", ts: 120, opMsgId: "later" }]);
    const history = h.state().sessions[0].messageHistory;
    expect(await h.store.reportFailure(c, "CONFIG_CHANGED")).toMatchObject({ taskId: expect.any(Number), notify: true });
    expect(h.state().cards).toHaveLength(1);
    expect(h.task()).toMatchObject({ title: "Review customer message after reply failure", sourceMessageId: h.binding.providerMessageId,
      reply: { text: "No customer reply was submitted.", status: "suppressed", providerMessageId: null } });
    expect(h.state().sessions[0].messageHistory).toBe(history);
    expect(await h.store.reportFailure(c, "CONFIG_CHANGED")).toEqual({ skipped: "REVIEW_ALREADY_RECORDED" }); expect(h.state().cards).toHaveLength(1);
  });
  it("uncertain ordinary replies receive one review task and remain blocked from resubmission", async () => {
    const h = port(), c = (await h.store.claim(h.binding))!;
    await h.store.prepare(c, { replyText: "Ordinary answer", task: null }); await h.store.markUncertain(c);
    expect(await h.store.reportFailure(c, "SUBMISSION_UNCERTAIN", true)).toMatchObject({ notify: true });
    expect(h.task().reply.status).toBe("uncertain"); expect(h.state().drafts[0].status).toBe("SENDING");
    expect(await h.store.claim(h.binding)).toBeNull(); expect(await h.store.reportFailure(c, "SUBMISSION_UNCERTAIN", true)).toEqual({ skipped: "REVIEW_ALREADY_RECORDED" });
  });
  it("even a supplied matching history hash cannot authorize an already replied-to source", async () => {
    const h = port(), s = h.state().sessions[0];
    s.messageHistory = JSON.stringify([...JSON.parse(s.messageHistory), { role: "assistant", content: "Human already replied" }]);
    h.binding.historyHash = createHash("sha256").update(s.messageHistory).digest("hex");
    await expect(h.store.claim(h.binding)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
  });
  it("acceptance appends to current exact-session history once, with exact text and receiving line, never delivery", async () => {
    const h = port(), c = await h.prepared();
    h.state().sessions[0].messageHistory = JSON.stringify([...JSON.parse(h.state().sessions[0].messageHistory), { role: "user", content: "New later message" }]);
    expect(await h.store.recordAcceptance(c, "outbound-1")).toBe(true);
    const history = JSON.parse(h.state().sessions[0].messageHistory);
    expect(history).toHaveLength(3); expect(history[2]).toMatchObject({ role: "assistant", content: plan.replyText, opMsgId: "outbound-1", fromNumberId: "PN-cs" });
    expect(h.task().reply).toEqual({ text: plan.replyText, status: "sent", providerMessageId: "outbound-1" });
    expect(h.state().drafts[0].status).toBe("SENT"); expect(h.state().drafts[0]).not.toHaveProperty("deliveredAt");
    expect(await h.store.recordAcceptance(c, "outbound-1")).toBe(true); expect(JSON.parse(h.state().sessions[0].messageHistory)).toHaveLength(3);
    await expect(h.store.recordAcceptance(c, "different-id")).rejects.toMatchObject({ code: "CONFLICT" });
  });
  it("acceptance save failure rolls back history and preserves prepared task; uncertainty blocks retries", async () => {
    const h = port(), c = await h.prepared(), before = h.state().sessions[0].messageHistory;
    h.fail("outboundOpenPhoneId ="); await expect(h.store.recordAcceptance(c, "outbound-1")).rejects.toThrow();
    expect(h.state().sessions[0].messageHistory).toBe(before); expect(h.state().drafts[0].status).toBe("SENDING"); expect(h.task().reply.status).toBe("prepared");
    h.fail(""); await h.store.markUncertain(c); expect(h.task().reply.status).toBe("uncertain"); expect(h.state().drafts[0].status).toBe("SENDING");
    await h.store.suppress(c, "UNSAFE"); expect(h.state().drafts[0].status).toBe("SENDING");
    expect(await h.store.claim(h.binding)).toBeNull(); expect(await h.store.prepare(c, plan)).toBe(false);
  });
  it("pre-send suppression is terminal and cannot revive a receipt or create a task", async () => {
    const h = port(), c = (await h.store.claim(h.binding))!; await h.store.suppress(c, "STALE");
    expect(h.state().drafts[0]).toMatchObject({ status: "DISMISSED", errorCode: "STALE" });
    expect(await h.store.prepare(c, plan)).toBe(false); expect(await h.store.recordAcceptance(c, "outbound-1")).toBe(false);
    expect(h.state().cards).toHaveLength(0); expect(await h.store.claim(h.binding)).toBeNull();
  });
  it("releases a prepared reply only when no submission occurred, suppressing its task acknowledgment without history or retries", async () => {
    const h = port(), c = await h.prepared(), before = h.state().sessions[0].messageHistory;
    await h.store.suppressBeforeSubmission(c, "CONFIG_CHANGED");
    expect(h.state().drafts[0]).toMatchObject({ status: "DISMISSED", errorCode: "CONFIG_CHANGED" });
    expect(h.task().reply.status).toBe("suppressed"); expect(h.state().sessions[0].messageHistory).toBe(before);
    expect(await h.store.claim(h.binding)).toBeNull(); expect(await h.store.recordAcceptance(c, "later-id")).toBe(false);
  });
  it.each(["uncertain", "accepted_id", "sent_at"])("cannot release an uncertain/submitted prepared receipt: %s", async state => {
    const h = port(), c = await h.prepared();
    if (state === "uncertain") await h.store.markUncertain(c);
    if (state === "accepted_id") h.state().drafts[0].outboundOpenPhoneId = "provider-id";
    if (state === "sent_at") h.state().drafts[0].sentAt = new Date();
    await expect(h.store.suppressBeforeSubmission(c, "CONFIG_CHANGED")).rejects.toMatchObject({ code: "CONFLICT" });
    expect(h.state().drafts[0].status).toBe("SENDING");
  });
  it.each([{ leadSource: "cs-inbound-cleaner", csQueue: "Teams" }, { leadSource: "hiring", stage: "INTERVIEW_READY" },
    { leadSource: "staff" }, { leadSource: "internal" }, { leadSource: "schedule_confirm", stage: "SCHEDULE_CONFIRM_SENT" }, { leadSource: undefined }])("allows saved sender classification %# without rewriting it", async flags => {
    const h = port(); Object.assign(h.state().sessions[0], flags);
    const before = structuredClone(h.state().sessions[0]), c = await h.prepared();
    expect(c.binding.fromPhone).toBe("+17035551234"); expect(h.state().sessions[0]).toEqual(before);
    expect(await h.store.verifyBeforeSubmission(c)).toBe(true);
    expect(h.task().customerPhone).toBe("+17035551234");
  });
  it.each([{ leadSource: "hiring" }, { csQueue: "Teams" }, { stage: "INTERVIEW_READY" }, { stage: "SCHEDULE_CONFIRM_SENT" }, { leadSource: undefined }])("classification changes %# do not suppress an unchanged current message", async flags => {
    const h = port(), c = (await h.store.claim(h.binding))!;
    Object.assign(h.state().sessions[0], flags);
    expect(await h.store.prepare(c, plan)).toBe(true); expect(await h.store.verifyBeforeSubmission(c)).toBe(true);
    expect(await h.store.recordAcceptance(c, "outbound-1")).toBe(true);
    expect(h.state().drafts[0].status).toBe("SENT");
  });
  it.each(["other_phone", "session_optout", "global_optout"])("all-role eligibility cannot bypass %s", async kind => {
    const h = port(); Object.assign(h.state().sessions[0], { leadSource: "cs-inbound-cleaner", csQueue: "Teams" });
    if (kind === "other_phone") h.state().sessions[0].leadPhone = "+13029816191";
    if (kind === "session_optout") h.state().sessions[0].smsOptOut = 1;
    if (kind === "global_optout") h.state().optouts = [{ id: 1 }];
    await expect(h.store.claim(h.binding)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(h.state().drafts).toHaveLength(0); expect(h.state().cards).toHaveLength(0);
  });
  it("ordinary grounded answers need no task", async () => {
    const h = port(), c = (await h.store.claim(h.binding))!;
    expect(await h.store.prepare(c, { replyText: "A grounded answer", task: null })).toBe(true);
    expect(h.state().cards).toHaveLength(0); expect(await h.store.recordAcceptance(c, "outbound-1")).toBe(true);
  });
  it("saves original diagnostics and a suppressed internal review without outgoing history or acceptance", async () => {
    const h = port(), c = (await h.store.claim(h.binding))!, before = h.state().sessions[0].messageHistory;
    const failure = { failures: [describeCustomerSmsFailure(new Error("SMS_QUOTE_MODEL_PRICE"), "generation")] };
    await h.store.suppressBeforeSubmission(c, "GENERATION_OR_PERSISTENCE_FAILED", failure);
    expect(await h.store.reportFailure(c, "GENERATION_OR_PERSISTENCE_FAILED")).toMatchObject({ notify: true });
    expect(JSON.parse(h.state().drafts[0].errorMessage)).toEqual(failure);
    expect(h.task().reply).toEqual({ text: "No customer reply was submitted.", status: "suppressed", providerMessageId: null });
    expect(h.state().drafts[0]).toMatchObject({ status: "DISMISSED", errorCode: "GENERATION_OR_PERSISTENCE_FAILED" });
    expect(h.state().drafts[0].generatedDraft).toBeUndefined(); expect(h.state().drafts[0].outboundOpenPhoneId).toBeUndefined();
    expect(h.state().sessions[0].messageHistory).toBe(before);
    expect(await h.store.recordAcceptance(c, "never-submitted")).toBe(false); expect(await h.store.claim(h.binding)).toBeNull();
    expect(await h.store.reportFailure(c, "GENERATION_OR_PERSISTENCE_FAILED")).toEqual({ skipped: "REVIEW_ALREADY_RECORDED" }); expect(h.state().cards).toHaveLength(1);
  });
  it("rolls back failure details and fallback task when durable preparation fails", async () => {
    const h = port(), c = (await h.store.claim(h.binding))!;
    const failure = { failures: [describeCustomerSmsFailure(new Error("SMS_QUOTE_STATE_CONFLICT"), "preparation")] };
    h.fail("ops_chat_messages"); await expect(h.store.prepare(c, plan, failure)).rejects.toThrow();
    expect(h.state().cards).toHaveLength(0); expect(h.state().drafts[0]).not.toHaveProperty("errorMessage");
    expect(h.state().drafts[0].status).toBe("TOOLS_RUNNING"); h.fail("");
    await h.store.suppressBeforeSubmission(c, "GENERATION_OR_PERSISTENCE_FAILED", failure);
    expect(JSON.parse(h.state().drafts[0].errorMessage)).toEqual(failure);
    expect(h.state().drafts[0].status).toBe("DISMISSED");
  });
  it("does not add failure details or a fallback task to a stale or opted-out receipt", async () => {
    const h = port(), c = (await h.store.claim(h.binding))!;
    h.state().sessions[0].smsOptOut = 1;
    expect(await h.store.prepare(c, plan, { failures: [describeCustomerSmsFailure(new Error("SMS_QUOTE_MODEL_PRICE"), "generation")] })).toBe(false);
    expect(h.state().cards).toHaveLength(0); expect(h.state().drafts[0]).not.toHaveProperty("errorMessage");
    expect(h.state().drafts[0].errorCode).toBe("STALE_CUSTOMER_MESSAGE");
  });
  it("does not overwrite diagnostics or release a submitted or uncertain reply", async () => {
    const h = port(), c = await h.prepared(); await h.store.markUncertain(c);
    const before = structuredClone(h.state());
    await expect(h.store.suppressBeforeSubmission(c, "GENERATION_OR_PERSISTENCE_FAILED", {
      failures: [describeCustomerSmsFailure(new Error("SMS_QUOTE_MODEL_PRICE"), "generation")],
    })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(h.state()).toEqual(before);
  });
  it("concurrent task claims have one owner even with equal display names; no conversation assignment", async () => {
    const h = port(); await h.prepared(); const id = h.task().id;
    const results = await Promise.allSettled([h.store.claimTask(id, owner), h.store.claimTask(id, other)]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(results[1]).toMatchObject({ status: "rejected", reason: { code: "CONFLICT" } });
    expect(h.task().owner).toEqual(owner); expect(h.task().activity.filter((a: any) => a.action === "claimed")).toHaveLength(1);
    await h.store.claimTask(id, owner); expect(h.task().activity.filter((a: any) => a.action === "claimed")).toHaveLength(1);
    expect(h.state().sessions[0]).not.toHaveProperty("assignedAgentName");
    expect(h.queries.filter(q => q.sql.includes("FROM ops_chat_messages WHERE id") && q.sql.includes("FOR UPDATE")).length).toBeGreaterThan(1);
  });
  it.each(["sms", "email", "vapi", "openphone"] as const)("%s takeover preserves the source/reply/checklist audit and lets only the new owner close", async source => {
    const h = port(); await h.prepared(); const row = h.state().cards[0], envelope = JSON.parse(row.metadata), task = envelope.task;
    if (source === "email") {
      Object.assign(task, { sessionId: null, customerPhone: null, receivingPhoneNumberId: null, receivingPhoneNumber: null,
        email: { mailboxEmail: "support@example.com", threadId: "thread-1", fromEmail: "jane@example.com", replyToEmail: null,
          recipientEmail: "support@example.com", subject: "Please update my visit", rfcMessageId: "<inbound-1@example.com>", bodyFormat: "text" } });
      row.sessionId = null;
    } else if (source === "vapi" || source === "openphone") {
      Object.assign(task, { receivingPhoneNumberId: null, receivingPhoneNumber: null,
        reply: { text: "", status: "not_applicable", providerMessageId: null },
        call: source === "vapi"
          ? { provider: "vapi", providerCallId: "vapi-call-1", voiceCallId: 1, transcript: task.sourceText, recordingUrl: null, callbackTaskIds: [201] }
          : { provider: "openphone", providerCallId: "AC-call-1", recordingId: 1, transcript: task.sourceText, recordingUrl: null,
            businessPhoneNumberId: "PN-cs", businessPhoneNumber: h.binding.receivingPhoneNumber, staffUserId: "US-staff-1",
            direction: "incoming", transcriptSource: "saved", evidenceScope: "call_transcript" } });
    }
    row.metadata = JSON.stringify(envelope);
    const id = task.id; await h.store.claimTask(id, owner); await h.store.completeItem(id, "item-1", owner);
    const before = h.task(), stateBefore = structuredClone(h.state()), queriesBefore = h.queries.length, takeoverAt = before.claimedAt + 1000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(takeoverAt);
    let transferred;
    try { transferred = await h.store.claimTask(id, other, owner.id); } finally { clock.mockRestore(); }
    expect(transferred).toEqual({ ...before, owner: other, claimedAt: takeoverAt,
      activity: [...before.activity, { action: "claimed", actor: other, at: takeoverAt, note: "Took over from Sam (17)." }] });
    expect(await h.store.get(id)).toEqual(transferred); expect(await h.store.list()).toEqual([transferred]);
    const done = await h.store.completeTask(id, " Finished the remaining change manually. ", other);
    expect(done).toMatchObject({ status: "done", owner: other, completedBy: other, completionNote: "Finished the remaining change manually." });
    expect(done.items[0]).toEqual(before.items[0]); expect(done.items[1].completedBy).toEqual(other);
    expect(done.activity.slice(0, before.activity.length + 1)).toEqual(transferred!.activity);
    expect(done.activity.slice(before.activity.length + 1)).toEqual([
      { action: "item_completed", actor: other, at: done.completedAt, note: "item-2" },
      { action: "completed", actor: other, at: done.completedAt, note: done.completionNote },
    ]);
    const saved = structuredClone(h.state()), queriesAfterCompletion = h.queries.length;
    expect(await h.store.completeTask(id, "Do not overwrite the original completion audit", other)).toEqual(done);
    expect(h.state()).toEqual(saved); expect(h.queries.slice(queriesAfterCompletion).some(q => /^UPDATE/.test(q.sql))).toBe(false);
    expect(h.state().sessions).toEqual(stateBefore.sessions); expect(h.state().drafts).toEqual(stateBefore.drafts);
    expect(h.state().cards).toHaveLength(1); expect(h.state().cards[0]).toEqual({ ...stateBefore.cards[0],
      metadata: JSON.stringify({ taskId: id, task: done }), lastActivityAt: h.state().cards[0].lastActivityAt });
    expect(h.queries.slice(queriesBefore).every(q => q.sql.includes("ops_chat_messages"))).toBe(true);
    expect(h.queries.slice(queriesBefore).filter(q => /^UPDATE/.test(q.sql))).toHaveLength(2);
  });
  it("id-only claims never steal before or after transfer and remain idempotent for the current owner", async () => {
    const h = port(); await h.prepared(); const id = h.task().id; const claimed = await h.store.claimTask(id, owner);
    const before = structuredClone(h.state()), queriesBefore = h.queries.length;
    expect(await h.store.claimTask(id, owner)).toEqual(claimed);
    await expect(h.store.claimTask(id, other)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(h.state()).toEqual(before); expect(h.queries.slice(queriesBefore).some(q => /^UPDATE/.test(q.sql))).toBe(false);
    const transferred = await h.store.claimTask(id, other, owner.id), after = structuredClone(h.state()), queriesAfter = h.queries.length;
    expect(await h.store.claimTask(id, other)).toEqual(transferred);
    await expect(h.store.claimTask(id, owner)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(h.state()).toEqual(after); expect(h.queries.slice(queriesAfter).some(q => /^UPDATE/.test(q.sql))).toBe(false);
  });
  it("same-actor takeover is unchanged only when its expected owner matches, including after a transfer", async () => {
    const h = port(); await h.prepared(); const id = h.task().id; const claimed = await h.store.claimTask(id, owner);
    const before = structuredClone(h.state()), queriesBefore = h.queries.length;
    expect(await h.store.claimTask(id, owner, owner.id)).toEqual(claimed);
    await expect(h.store.claimTask(id, owner, other.id)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(h.state()).toEqual(before); expect(h.queries.slice(queriesBefore).some(q => /^UPDATE/.test(q.sql))).toBe(false);
    const transferred = await h.store.claimTask(id, other, owner.id), after = structuredClone(h.state()), queriesAfter = h.queries.length;
    expect(await h.store.claimTask(id, other, other.id)).toEqual(transferred);
    await expect(h.store.claimTask(id, other, owner.id)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(h.state()).toEqual(after); expect(h.queries.slice(queriesAfter).some(q => /^UPDATE/.test(q.sql))).toBe(false);
  });
  it.each(["unclaimed", "claimed"] as const)("rejects an explicit stale-owner takeover of a %s task without writes", async status => {
    const h = port(); await h.prepared(); const id = h.task().id;
    if (status === "claimed") await h.store.claimTask(id, owner);
    const before = structuredClone(h.state()), queriesBefore = h.queries.length;
    await expect(h.store.claimTask(id, other, status === "claimed" ? "missing-owner" : owner.id)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(h.state()).toEqual(before); expect(h.queries.slice(queriesBefore)).toHaveLength(1);
    expect(h.queries.at(-1)?.sql).toContain("FROM ops_chat_messages"); expect(h.queries.at(-1)?.sql).toContain("FOR UPDATE");
  });
  it("concurrent takeovers expecting the original owner have exactly one winner and one audit entry", async () => {
    const h = port(); await h.prepared(); const id = h.task().id; await h.store.claimTask(id, owner);
    const before = h.task(), stateBefore = structuredClone(h.state()), queriesBefore = h.queries.length, third = { id: "19", name: "Sam" };
    const results = await Promise.allSettled([h.store.claimTask(id, other, owner.id), h.store.claimTask(id, third, owner.id)]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(r => r.status === "rejected")).toEqual([expect.objectContaining({ reason: expect.objectContaining({ code: "CONFLICT" }) })]);
    const winner = results.find(r => r.status === "fulfilled");
    if (!winner || winner.status !== "fulfilled") throw new Error("Expected one takeover winner");
    expect(h.task()).toEqual(winner.value); expect([other.id, third.id]).toContain(winner.value.owner?.id);
    expect(winner.value.activity).toEqual([...before.activity,
      { action: "claimed", actor: winner.value.owner, at: winner.value.claimedAt, note: "Took over from Sam (17)." }]);
    expect(h.state().sessions).toEqual(stateBefore.sessions); expect(h.state().drafts).toEqual(stateBefore.drafts);
    expect(h.queries.slice(queriesBefore).filter(q => q.sql.includes("FOR UPDATE"))).toHaveLength(2);
    expect(h.queries.slice(queriesBefore).filter(q => /^UPDATE/.test(q.sql))).toHaveLength(1);
    expect(h.queries.slice(queriesBefore).every(q => q.sql.includes("ops_chat_messages"))).toBe(true);
  });
  it("the old owner cannot confirm even previously completed items after transfer and the new owner still needs a note", async () => {
    const h = port(); await h.prepared(); const id = h.task().id; await h.store.claimTask(id, owner);
    await h.store.completeItem(id, "item-1", owner); await h.store.claimTask(id, other, owner.id);
    const before = structuredClone(h.state()), queriesBefore = h.queries.length;
    await expect(h.store.completeItem(id, "item-1", owner)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(h.store.completeItem(id, "item-2", owner)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(h.store.completeTask(id, "Old owner confirmation", owner)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.state()).toEqual(before); expect(h.queries.slice(queriesBefore).some(q => /^UPDATE/.test(q.sql))).toBe(false);
  });
  it.each(["completion-first", "takeover-first"] as const)("completion versus takeover respects the locked %s outcome", async order => {
    const h = port(); await h.prepared(); const id = h.task().id; await h.store.claimTask(id, owner);
    const before = h.task(), stateBefore = structuredClone(h.state()), queriesBefore = h.queries.length;
    const complete = () => h.store.completeTask(id, "Original owner completed both changes.", owner);
    const takeover = () => h.store.claimTask(id, other, owner.id);
    const results = await Promise.allSettled(order === "completion-first" ? [complete(), takeover()] : [takeover(), complete()]);
    expect(results[0]).toMatchObject({ status: "fulfilled" });
    expect(results[1]).toMatchObject({ status: "rejected", reason: { code: order === "completion-first" ? "CONFLICT" : "FORBIDDEN" } });
    const task = h.task(); expect(task.activity.slice(0, before.activity.length)).toEqual(before.activity);
    if (order === "completion-first") {
      expect(task).toMatchObject({ status: "done", owner, completedBy: owner, completionNote: "Original owner completed both changes." });
      expect(task.claimedAt).toBe(before.claimedAt); expect(task.items.every((item: any) => item.completedBy.id === owner.id)).toBe(true);
      expect(task.activity.map((entry: any) => entry.action)).toEqual(["created", "claimed", "item_completed", "item_completed", "completed"]);
    } else {
      expect(task).toMatchObject({ status: "claimed", owner: other, completedBy: null, completedAt: null, completionNote: null });
      expect(task.items).toEqual(before.items); expect(task.activity.map((entry: any) => entry.action)).toEqual(["created", "claimed", "claimed"]);
      expect(task.activity.at(-1)).toMatchObject({ actor: other, note: "Took over from Sam (17)." });
    }
    expect(h.state().sessions).toEqual(stateBefore.sessions); expect(h.state().drafts).toEqual(stateBefore.drafts);
    expect(h.queries.slice(queriesBefore).filter(q => q.sql.includes("FOR UPDATE"))).toHaveLength(2);
    expect(h.queries.slice(queriesBefore).filter(q => /^UPDATE/.test(q.sql))).toHaveLength(1);
    expect(h.queries.slice(queriesBefore).every(q => q.sql.includes("ops_chat_messages"))).toBe(true);
  });
  it("explicit takeover rejects done tasks even for the matching current owner while ordinary claim stays idempotent", async () => {
    const h = port(); await h.prepared(); const id = h.task().id; await h.store.claimTask(id, owner);
    const done = await h.store.completeTask(id, "Completed manually.", owner), before = structuredClone(h.state()), queriesBefore = h.queries.length;
    await expect(h.store.claimTask(id, other, owner.id)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(h.store.claimTask(id, owner, owner.id)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await h.store.claimTask(id, owner)).toEqual(done);
    expect(h.state()).toEqual(before); expect(h.queries.slice(queriesBefore).some(q => /^UPDATE/.test(q.sql))).toBe(false);
  });
  it.each(["missing", "wrong-kind", "unknown-version"] as const)("explicit takeover rejects a %s task without writes", async kind => {
    const h = port(); await h.prepared(); const id = h.task().id;
    if (kind === "wrong-kind") h.state().cards[0].quickAction = "new_lead";
    if (kind === "unknown-version") {
      const envelope = JSON.parse(h.state().cards[0].metadata); envelope.task.version = 2; h.state().cards[0].metadata = JSON.stringify(envelope);
    }
    const before = structuredClone(h.state()), queriesBefore = h.queries.length;
    await expect(h.store.claimTask(kind === "missing" ? id + 1000 : id, other, owner.id))
      .rejects.toMatchObject({ code: kind === "unknown-version" ? "PRECONDITION_FAILED" : "NOT_FOUND" });
    expect(h.state()).toEqual(before); expect(h.queries.slice(queriesBefore)).toHaveLength(1);
    expect(h.queries.at(-1)?.sql).toContain("FOR UPDATE");
  });
  it("takeover UPDATE failure rolls back ownership, timestamps and audit before a single successful retry", async () => {
    const h = port(); await h.prepared(); const id = h.task().id; await h.store.claimTask(id, owner);
    await h.store.completeItem(id, "item-1", owner); const before = structuredClone(h.state()), taskBefore = h.task(), queriesBefore = h.queries.length;
    h.fail("UPDATE ops_chat_messages");
    await expect(h.store.claimTask(id, other, owner.id)).rejects.toThrow("offline SQL failure");
    expect(h.state()).toEqual(before); expect(h.task()).toEqual(taskBefore);
    h.fail(""); const transferred = await h.store.claimTask(id, other, owner.id);
    expect(transferred.owner).toEqual(other); expect(transferred.items).toEqual(taskBefore.items);
    expect(transferred.activity).toEqual([...taskBefore.activity,
      { action: "claimed", actor: other, at: transferred.claimedAt, note: "Took over from Sam (17)." }]);
    expect(h.state().sessions).toEqual(before.sessions); expect(h.state().drafts).toEqual(before.drafts);
    expect(h.queries.slice(queriesBefore).every(q => q.sql.includes("ops_chat_messages"))).toBe(true);
    expect(h.queries.slice(queriesBefore).filter(q => /^UPDATE/.test(q.sql))).toHaveLength(2);
  });
  it("claim and item confirmation keep the same task claimed and listed until explicit whole-task completion", async () => {
    const h = port(); await h.prepared(); const id = h.task().id;
    const claimed = await h.store.claimTask(id, owner);
    expect(claimed).toMatchObject({ id, status: "claimed", completedAt: null, completionNote: null });
    expect(await h.store.list()).toEqual([claimed]);
    await h.store.completeItem(id, "item-1", owner); await h.store.completeItem(id, "item-2", owner);
    const stillOpen = await h.store.get(id);
    expect(stillOpen).toMatchObject({ id, status: "claimed", completedAt: null, completionNote: null });
    expect(await h.store.list()).toEqual([stillOpen]); expect(h.state().cards).toHaveLength(1);
    const done = await h.store.completeTask(id, "Both requested changes were completed manually.", owner);
    expect(done).toMatchObject({ id, status: "done", completionNote: "Both requested changes were completed manually." });
    expect(await h.store.list()).toEqual([done]); expect(h.state().cards).toHaveLength(1);
  });
  // Owner change (2026-11-28): the completion note is optional; a blank one is saved as no note, with the staff
  // member and time still recorded in the completion history.
  it.each([undefined, "", " \t\n "])("an optional completion note: blank is saved as no note, staff and time still recorded: %s", async note => {
    const h = port(); await h.prepared(); const id = h.task().id; await h.store.claimTask(id, owner);
    const done = await h.store.completeTask(id, note, owner);
    expect(done).toMatchObject({ status: "done", completionNote: null, completedBy: owner });
    expect(typeof done.completedAt).toBe("number");
    expect(done.activity.at(-1)).toMatchObject({ action: "completed", actor: owner, note: null });
  });
  it("only authenticated owner confirms items/task; final confirmation marks remaining items and is idempotent, no send or business writes", async () => {
    const h = port(); await h.prepared(); const id = h.task().id;
    await expect(h.store.completeTask(id, "done", owner)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await h.store.claimTask(id, owner);
    await expect(h.store.completeItem(id, "item-1", other)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(h.store.completeTask(id, "done", other)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(h.store.completeItem(id, "missing", owner)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await h.store.completeItem(id, "item-1", owner); const queriesBefore = h.queries.length;
    const done = await h.store.completeTask(id, " Changed manually ", owner);
    expect(done).toMatchObject({ status: "done", completedBy: owner, completionNote: "Changed manually" });
    expect(done.items.every(item => item.completedBy?.id === owner.id && item.completedAt !== null)).toBe(true);
    expect(h.state().drafts[0].status).toBe("SENDING"); expect(done.reply.status).toBe("prepared");
    const same = await h.store.completeTask(id, "new note should not replace audit", owner); expect(same).toEqual(done);
    expect(h.queries.slice(queriesBefore).every(q => q.sql.includes("ops_chat_messages"))).toBe(true);
  });
  it("strict canonical parse rejects unknown versions, mismatched ids, wrong-kind rows and corrupted owner state", async () => {
    const h = port(); await h.prepared(); const id = h.task().id, original = h.state().cards[0].metadata;
    for (const change of [(e: any) => { e.task.version = 2; }, (e: any) => { e.taskId++; }, (e: any) => { e.task.id++; }, (e: any) => { e.task.status = "claimed"; }]) {
      const envelope = JSON.parse(original); change(envelope); h.state().cards[0].metadata = JSON.stringify(envelope);
      await expect(h.store.claimTask(id, owner)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    }
    h.state().cards[0].metadata = original; h.state().cards[0].quickAction = "new_lead";
    expect(await h.store.get(id)).toBeNull(); await expect(h.store.claimTask(id, owner)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it("full canonical list has no cutoff and includes done tasks", async () => {
    const h = port(); await h.prepared(); const original = h.state().cards[0];
    for (let index = 1; index < 153; index++) {
      const id = original.id + index, envelope = JSON.parse(original.metadata); envelope.taskId = id; envelope.task.id = id;
      h.state().cards.push({ ...original, id, metadata: JSON.stringify(envelope), activeDedupKey: `fixture-${id}` });
    }
    expect(await h.store.list()).toHaveLength(153); expect(h.queries.at(-1)?.sql).not.toContain("LIMIT");
  });
  it("another capability can never be prepared, accepted, suppressed or made uncertain by this store", async () => {
    const h = port(), c = (await h.store.claim(h.binding))!; h.state().drafts[0].capability = "protected_other_capability";
    for (const op of [() => h.store.prepare(c, plan), () => h.store.recordAcceptance(c, "outbound-1"), () => h.store.suppress(c, "CODE"), () => h.store.markUncertain(c)]) {
      await expect(op()).rejects.toMatchObject({ code: "CONFLICT" });
    }
    expect(h.state().drafts[0].status).toBe("TOOLS_RUNNING"); expect(h.state().cards).toHaveLength(0);
  });
  it("executes the complete actual coordinator/generator/store/router flow offline and independently verifies human completion", async () => {
    const h = port(), trace: string[] = [];
    h.binding.createdAt = Date.parse("2026-11-16T18:00:00Z"); h.binding.receivedAt = h.binding.createdAt + 10;
    const generate = createClaudeCustomerSmsGenerator({ readKnowledge: async () => "Complete synthetic company facts for offline transport only.",
      runner: async options => { expect(options.systemPrompt).toContain("COMPLETE CURRENT CS WRITING PROMPT");
        expect(options.userPrompt).toContain(h.binding.inboundText); trace.push("existing-agent-generation-mocked");
        return { finalSmsText: JSON.stringify(plan) }; } });
    const send = vi.fn(async input => {
      const saved = await h.store.get(h.task().id);
      expect(saved?.status).toBe("unclaimed"); expect(saved?.reply.text).toBe(input.content);
      expect(saved?.items).toHaveLength(2); expect(h.state().drafts[0].status).toBe("SENDING");
      trace.push("durable-task-before-provider"); return { success: true, messageId: "offline-provider-acceptance" };
    });
    const service = createClaudeCustomerSmsService({ config: () => ({ startAt: h.binding.createdAt - 1, allowedPhone: h.binding.fromPhone, testCustomerOverride: false }),
      readSession: async () => ({ contact: { sessionId: "7", rawPhone: h.binding.fromPhone, phone: h.binding.fromPhone, displayName: "Jane", contactGap: null },
        messageHistory: h.state().sessions[0].messageHistory, lastInboundPhoneNumberId: "PN-cs", leadSource: "cs-inbound", smsOptOut: 0, csQueue: "Clients" }),
      readReceivingLine: async () => h.binding.receivingPhoneNumber, generate, store: h.store, send });
    expect(await service({ sessionId: 7, providerMessageId: "inbound-1", fromPhone: h.binding.fromPhone,
      receivingPhoneNumberId: "PN-cs", inboundText: h.binding.inboundText, createdAt: new Date(h.binding.createdAt).toISOString(),
      receivedAt: h.binding.receivedAt, isCleaner: false, direction: "incoming" })).toEqual({ outcome: "accepted" });
    const router = createClaudeCustomerTasksRouter({ getStore: async () => h.store, broadcast: () => { trace.push("existing-sse-task-update"); } });
    const context = (id: string): any => ({ user: { openId: id, name: "Sam" }, req: { headers: {} }, res: {} });
    const staff = router.createCaller(context("17")), someoneElse = router.createCaller(context("18")), id = h.task().id;
    expect((await staff.claim({ id })).owner?.id).toBe("17");
    await expect(someoneElse.complete({ id, note: "Fake confirmation" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await staff.complete({ id, note: "I made both changes in the existing booking interface." });
    const independent = await someoneElse.get({ id });
    expect(independent).toMatchObject({ status: "done", completedBy: { id: "17", name: "Sam" }, reply: { status: "sent", providerMessageId: "offline-provider-acceptance" } });
    expect(independent?.items.every(item => item.completedBy?.id === "17")).toBe(true);
    expect(independent?.completionNote).toContain("existing booking interface");
    expect(send).toHaveBeenCalledTimes(1); expect(h.state().sessions).toHaveLength(1);
    expect(h.state().sessions[0].stage).toBe("CS_INBOUND");
    expect(trace).toEqual(["existing-agent-generation-mocked", "durable-task-before-provider", "existing-sse-task-update", "existing-sse-task-update"]);
  });
});

it("upgrades a prior generation review to uncertainty on the same task without duplicate tasks", async () => {
  const h = port(), c = (await h.store.claim(h.binding))!;
  await h.store.prepare(c, plan); await h.store.reportFailure(c, "CUSTOMER_REPLY_GENERATION_TIMEOUT");
  await h.store.markUncertain(c); await h.store.reportFailure(c, "SUBMISSION_UNCERTAIN", true);
  expect(h.state().cards).toHaveLength(1); expect(h.task().reply.status).toBe("uncertain");
  expect(h.task().items.find((item: any) => item.id === "reply-failure-review").title).toContain("Verify SMS acceptance");
  expect(await h.store.reportFailure(c, "SUBMISSION_UNCERTAIN", true)).toEqual({ skipped: "REVIEW_ALREADY_RECORDED" });
});

it("escalates a human-won send attempt only if its exact inbound remains actually unanswered", async () => {
  const h = port(), c = (await h.store.claim(h.binding))!;
  Object.assign(h.state().drafts[0], { status: "DISMISSED", errorCode: "HUMAN_REPLY_WON" });
  expect(await h.store.reportFailure(c, "CUSTOMER_REPLY_PREPARATION_STOPPED")).toMatchObject({ notify: true });
  expect(h.task().reply.status).toBe("suppressed"); expect(h.state().drafts[0].generatedDraft).toBeUndefined();
});

// AI Improvement Review fix F2 (owner-approved 2026-12-16): a reply dropped only because the same person's newer text
// arrived makes no review task; that newer text is answered on its own. Every other stop still reaches staff.
describe("stale reply superseded by the same person's newer text", () => {
  const append = (h: ReturnType<typeof port>, turn: Record<string, unknown>) => {
    h.state().sessions[0].messageHistory = JSON.stringify([...JSON.parse(h.state().sessions[0].messageHistory), turn]);
  };
  async function stale(turn: Record<string, unknown> | null) {
    const h = port(), c = (await h.store.claim(h.binding))!;
    if (turn) append(h, turn); else h.state().sessions[0].messageHistory = h.state().sessions[0].messageHistory.replace("Friday", "Saturday");
    expect(await h.store.prepare(c, plan)).toBe(false);
    expect(h.state().drafts[0]).toMatchObject({ status: "DISMISSED", errorCode: "STALE_CUSTOMER_MESSAGE" });
    return { h, c };
  }
  it("skips the review task, records why, and stays skipped on a repeat call", async () => {
    const { h, c } = await stale({ role: "user", content: "Also Saturday works", ts: 120, opMsgId: "new-1" });
    const history = h.state().sessions[0].messageHistory;
    expect(await h.store.reportFailure(c, "CUSTOMER_REPLY_PREPARATION_STOPPED")).toEqual({ skipped: "SUPERSEDED_BY_NEWER_TEXT" });
    expect(h.state().cards).toHaveLength(0);
    expect(h.state().drafts[0].capabilityResult).toMatchObject({ failureReviewSkipped: "SUPERSEDED_BY_NEWER_TEXT", supersededByMessageId: "new-1" });
    expect(h.state().drafts[0].capabilityResult.failureReviewRecorded).toBeUndefined();
    expect(h.state().drafts[0]).toMatchObject({ status: "DISMISSED", errorCode: "STALE_CUSTOMER_MESSAGE" });
    expect(h.state().sessions[0].messageHistory).toBe(history);
    expect(await h.store.reportFailure(c, "CUSTOMER_REPLY_PREPARATION_STOPPED")).toEqual({ skipped: "SUPERSEDED_BY_NEWER_TEXT" });
    expect(h.state().cards).toHaveLength(0);
  });
  it("also finds a newer text identified by provider metadata and ordered by saved position", async () => {
    const { h, c } = await stale({ role: "customer", content: "Hello?", metadata: { openPhoneMessageId: "new-2", direction: "incoming" } });
    expect(await h.store.reportFailure(c, "CUSTOMER_REPLY_PREPARATION_STOPPED")).toEqual({ skipped: "SUPERSEDED_BY_NEWER_TEXT" });
    expect(h.state().drafts[0].capabilityResult.supersededByMessageId).toBe("new-2");
  });
  it.each([
    ["a staff or Instinct reply", { role: "assistant", content: "Staff answered", ts: 120, opMsgId: "out-1" }],
    ["an office note", { role: "office", content: "Office note", ts: 120 }],
    ["a newer text on another line", { role: "user", content: "Hi", ts: 120, opMsgId: "new-1", phoneNumberId: "PN-other" }],
    ["a newer text from another phone", { role: "user", content: "Hi", ts: 120, opMsgId: "new-1", from: "+12025559876" }],
    ["a newer turn without a message id", { role: "user", content: "Hi", ts: 120 }],
    ["an older customer text", { role: "user", content: "Earlier", ts: 50, opMsgId: "old-1" }],
    ["changed history with no newer text", null],
  ])("still creates the review task for %s", async (_label, turn) => {
    const { h, c } = await stale(turn as Record<string, unknown> | null);
    expect(await h.store.reportFailure(c, "CUSTOMER_REPLY_PREPARATION_STOPPED")).toMatchObject({ taskId: expect.any(Number), notify: true });
    expect(h.state().cards).toHaveLength(1);
    expect(h.task()).toMatchObject({ title: "Review customer message after reply failure", reply: { status: "suppressed" } });
  });
  it("other stops with a newer text still reach staff (config change, generation failure)", async () => {
    for (const code of ["CONFIG_CHANGED", "GENERATION_OR_PERSISTENCE_FAILED"]) {
      const h = port(), c = (await h.store.claim(h.binding))!;
      append(h, { role: "user", content: "Later", ts: 120, opMsgId: "new-1" });
      await h.store.suppress(c, code);
      expect(await h.store.reportFailure(c, code)).toMatchObject({ taskId: expect.any(Number), notify: true });
      expect(h.state().cards).toHaveLength(1);
    }
  });
  it("an uncertain send is never skipped", async () => {
    const h = port(), c = await h.prepared();
    append(h, { role: "user", content: "Later", ts: 120, opMsgId: "new-1" });
    await h.store.markUncertain(c);
    expect(await h.store.reportFailure(c, "SUBMISSION_UNCERTAIN", true)).toMatchObject({ notify: true });
    expect(h.task().reply.status).toBe("uncertain");
  });
  it("an opt-out still wins over the new rule", async () => {
    const { h, c } = await stale({ role: "user", content: "Later", ts: 120, opMsgId: "new-1" });
    h.state().sessions[0].smsOptOut = 1;
    expect(await h.store.reportFailure(c, "CUSTOMER_REPLY_PREPARATION_STOPPED")).toEqual({ skipped: "OPTED_OUT" });
  });
  it("stale just before sending: the actionable task stays, no extra review item is added", async () => {
    const h = port(), c = await h.prepared();
    append(h, { role: "user", content: "Later", ts: 120, opMsgId: "new-1" });
    expect(await h.store.verifyBeforeSubmission(c)).toBe(false);
    await h.store.suppressBeforeSubmission(c, "STALE_CUSTOMER_MESSAGE");
    expect(await h.store.reportFailure(c, "CUSTOMER_REPLY_PREPARATION_STOPPED")).toEqual({ skipped: "SUPERSEDED_BY_NEWER_TEXT" });
    expect(h.state().cards).toHaveLength(1);
    expect(h.task().title).toBe(plan.task.title);
    expect(h.task().items.some((item: any) => item.id === "reply-failure-review")).toBe(false);
  });
  it("two quick texts: one reply to the newer text, no review task", async () => {
    const h = port();
    const sent: string[] = [];
    const send = vi.fn(async (message: { content: string }) => { sent.push(message.content); return { success: true, messageId: `out-${sent.length}` }; });
    const generate = vi.fn(async (binding: any) => {
      if (binding.providerMessageId === "inbound-1") append(h, { role: "user", content: "And use gate 1234", ts: 120, opMsgId: "inbound-2" });
      return { replyText: `Reply to ${binding.providerMessageId}`, task: null };
    });
    const service = createClaudeCustomerSmsService({ config: () => ({ startAt: h.binding.createdAt - 1, allowedPhone: h.binding.fromPhone, testCustomerOverride: false }),
      readSession: async () => ({ contact: { sessionId: "7", rawPhone: h.binding.fromPhone, phone: h.binding.fromPhone, displayName: "Jane", contactGap: null },
        messageHistory: h.state().sessions[0].messageHistory, lastInboundPhoneNumberId: "PN-cs", leadSource: "cs-inbound", smsOptOut: 0, csQueue: "Clients" }),
      readReceivingLine: async () => h.binding.receivingPhoneNumber, generate, store: h.store, send } as any);
    const event = (id: string, text: string, at: number) => ({ sessionId: 7, providerMessageId: id, fromPhone: h.binding.fromPhone,
      receivingPhoneNumberId: "PN-cs", inboundText: text, createdAt: new Date(at).toISOString(), receivedAt: at + 10, isCleaner: false, direction: "incoming" });
    expect(await service(event("inbound-1", h.binding.inboundText, h.binding.createdAt) as any)).toEqual({ outcome: "suppressed" });
    expect(await service(event("inbound-2", "And use gate 1234", 120) as any)).toEqual({ outcome: "accepted" });
    expect(send).toHaveBeenCalledTimes(1); expect(sent).toEqual(["Reply to inbound-2"]);
    expect(h.state().cards).toHaveLength(0);
    expect(h.state().drafts.find((row: any) => row.inboundOpenPhoneId === "inbound-1").capabilityResult.failureReviewSkipped).toBe("SUPERSEDED_BY_NEWER_TEXT");
  });
});

// Owner, 2026-12-19: one task per person. While a person's task is open, work from their later texts goes into it.
describe("one task per person — later texts join the open task", () => {
  function laterText(h: ReturnType<typeof port>, id: string, text: string): CustomerSmsBinding {
    const s = h.state().sessions[0];
    s.messageHistory = JSON.stringify([...JSON.parse(s.messageHistory), { role: "user", content: text, ts: 200, opMsgId: id }]);
    return { ...h.binding, providerMessageId: id, inboundText: text, createdAt: 200, receivedAt: 210,
      historyHash: createHash("sha256").update(s.messageHistory).digest("hex") };
  }
  const later = { replyText: "Thanks, noted.", task: { title: "Check the parking pass", items: [{ title: "Leave the parking pass out", evidenceQuote: "parking pass" }] } };
  it("adds the later text's steps and the text itself to the open card, moves it to the bottom, and makes no new card", async () => {
    const h = port(); await h.prepared(); const first = h.task();
    const b2 = laterText(h, "inbound-2", "Also please leave the parking pass out");
    const c2 = (await h.store.claim(b2))!; expect(await h.store.prepare(c2, later)).toBe(true);
    expect(h.state().cards).toHaveLength(1);
    const task = h.task();
    expect(task.id).toBe(first.id); expect(task.title).toBe(first.title); expect(task.sourceText).toBe(first.sourceText);
    expect(task.items).toHaveLength(3);
    expect(task.items[2]).toMatchObject({ title: "Leave the parking pass out", evidenceQuote: b2.inboundText, completedBy: null });
    expect(taskLaterMessages(task)).toEqual([{ text: b2.inboundText, at: expect.any(Number) }]);
    // Same stored shape as before this change: no new fields on the task or its steps, so older code still reads the card.
    expect(Object.keys(task).sort()).toEqual(Object.keys(first).sort());
    for (const item of task.items) expect(Object.keys(item).sort()).toEqual(["completedAt", "completedBy", "evidenceQuote", "id", "title"]);
    expect(h.state().cards[0].createdAt).toBeInstanceOf(Date);
    // The later text's reply has no task of its own, so the open task's reply record is untouched.
    expect(task.reply).toEqual(first.reply);
    expect(h.state().drafts[1]).toMatchObject({ status: "SENDING", capabilityResult: { taskId: null } });
    expect(await h.store.recordAcceptance(c2, "outbound-2")).toBe(true); expect(h.task().reply).toEqual(first.reply);
  });
  it("a done task is never reopened: the next text starts a new card", async () => {
    const h = port(); await h.prepared();
    const card = h.state().cards[0], done = { ...h.task(), status: "done" };
    card.metadata = JSON.stringify({ taskId: done.id, task: done });
    const c2 = (await h.store.claim(laterText(h, "inbound-2", "Also please leave the parking pass out")))!;
    expect(await h.store.prepare(c2, later)).toBe(true);
    expect(h.state().cards).toHaveLength(2); expect(JSON.parse(h.state().cards[0].metadata).task.items).toHaveLength(2);
  });
  it("a task with a booking change receives the person's other work too (one request, one card; owner-approved 2026-12-29)", async () => {
    const h = port(); await h.prepared(); const first = h.task();
    h.state().cards.push({ id: 999, activeDedupKey: `claude-booking-action:v1:${first.id}`, quickAction: "other", channel: "command" });
    const c2 = (await h.store.claim(laterText(h, "inbound-2", "Also please leave the parking pass out")))!;
    expect(await h.store.prepare(c2, later)).toBe(true);
    expect(h.state().cards.filter((row: any) => row.quickAction === action)).toHaveLength(1);
    expect(JSON.parse(h.state().cards[0].metadata).task.items).toHaveLength(3);
  });
  it("another person's open task is never used", async () => {
    const h = port(); await h.prepared(); h.state().cards[0].sessionId = 8;
    const c2 = (await h.store.claim(laterText(h, "inbound-2", "Also please leave the parking pass out")))!;
    expect(await h.store.prepare(c2, later)).toBe(true);
    expect(h.state().cards.filter((row: any) => row.quickAction === action)).toHaveLength(2);
  });
  it("a reply with no staff work leaves the open card alone", async () => {
    const h = port(); await h.prepared(); const before = h.state().cards[0].metadata;
    const c2 = (await h.store.claim(laterText(h, "inbound-2", "Thanks!")))!;
    expect(await h.store.prepare(c2, { replyText: "You're welcome!", task: null })).toBe(true);
    expect(h.state().cards).toHaveLength(1); expect(h.state().cards[0].metadata).toBe(before);
  });
});
