/**
 * Phase 2, Batch B page readers for the AI teammates (owner-approved 2026-12-21: "Proceed with Batch B: Inbox, Calls,
 * Emails, Invoices and detailed Payroll ... Reuse the existing page logic and data sources wherever possible so agents
 * see the same information staff see ... Support date ranges, filtering, summaries and individual record details").
 *
 *  - inbox_list: the Inbox list (leads.listCsInbox): the same conversations (a customer texted in, a call came in, or
 *    staff texted from the CS line), one per phone, with the Inbox page's own open/resolved rule, search and order
 *    (../csInboxPage). The whole conversation of one customer stays with read_customer.
 *  - calls_list: the Calls page (voice.listCalls: the AI phone agent's calls) and the Quo call recordings (the Quo
 *    webhook's openphone_call_recordings), with one call's transcript, summary, score and debrief on request.
 *  - emails_list: the Emails page (opsChat.listEmailInboxThreads, the same rows and the same one-per-sender rule) and one
 *    email thread's messages (gmailService.getThreadDetail, the same read the email panel does, without the panel's
 *    "start an AI draft" step).
 *  - invoices_list: the Invoices page's saved-invoice search and one invoice (PayableInvoiceService.searchExisting and
 *    existingInvoice). The invoice's payment link is left out.
 *  - payroll_report: the Payroll page (leadflowPayrollProjection, the same numbers as getPayrollSummary and
 *    getPayrollTeamDetail): pay per team for a pay week, and one team's cleanings.
 *
 * Everything here only reads. Nothing is sent, saved, charged, scored or changed. These readers are for the staff AI
 * teammates only: Instinct (the AI that texts customers) does not get them.
 */
import { and, desc, eq, gte, isNull, lt, or, sql } from "drizzle-orm";
import { easternTime } from "./timers";
import { easternToMs } from "../leads/leadFollowUpRules";

type Db = any;
const DAY_MS = 86_400_000;
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`));
const addDays = (day: string, count: number) => new Date(Date.parse(`${day}T12:00:00Z`) + count * DAY_MS).toISOString().slice(0, 10);
const phone10 = (value: unknown) => String(value ?? "").replace(/[^\d]/g, "").slice(-10);
const clip = (value: unknown, max: number) => { const s = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : ""; return s.length > max ? `${s.slice(0, max - 1)}…` : s; };
const clipBlock = (value: unknown, max: number) => { const s = typeof value === "string" ? value.trim() : ""; return s.length > max ? `${s.slice(0, max - 1)}…` : s; };
const ms = (value: unknown): number | null => {
  if (value == null || value === "") return null;
  const n = value instanceof Date ? value.getTime() : typeof value === "number" ? value : Date.parse(String(value));
  return Number.isFinite(n) ? n : null;
};
const when = (value: unknown) => { const n = ms(value); return n == null ? null : easternTime(n); };
const limitOf = (value: unknown, fallback: number, max: number) => { const n = Math.floor(Number(value)); return n >= 1 ? Math.min(n, max) : fallback; };
/** Owner, 2026-12-27: "Remove the caps that hide data" — every row. The lists give every match; this is only a safety bound
 * (far above a normal list), and an answer that reaches it says so in `more`. */
export const LIST_SAFETY_ROWS = 5000;
const moreNote = (shown: number, total: number) => total > shown ? { more: `Showing ${shown} of ${total}; ask with a narrower date range or filter for the rest.` } : {};
/** Midnight in New York at the start of a YYYY-MM-DD day. */
export const nyDayStart = (day: string) => { const [y, m, d] = day.split("-").map(Number); return easternToMs(y!, m!, d!); };
/** How long ago, in words ("3h 20m", "2 days"). */
export const ago = (fromMs: number, nowMs: number) => {
  const minutes = Math.max(0, Math.round((nowMs - fromMs) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  return `${Math.floor(minutes / 1440)} days`;
};
/** A from/to pair of New York dates; errors in words. `maxDays` caps the range. */
export function dateRange(input: { from?: unknown; to?: unknown }, today: string, defaults: { from: string | null; to: string | null }, maxDays: number): { from: string | null; to: string | null } | { error: string } {
  const from = text(input.from) || defaults.from, to = text(input.to) || defaults.to;
  if (from && !isDay(from)) return { error: "from must be a date like 2026-12-01." };
  if (to && !isDay(to)) return { error: "to must be a date like 2026-12-01." };
  if (from && to && from > to) return { error: "from is after to." };
  if (from && to && (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS + 1 > maxDays) return { error: `At most ${maxDays} days at a time.` };
  void today;
  return { from, to };
}
const inRange = (atMs: number | null, range: { from: string | null; to: string | null }) =>
  atMs != null && (!range.from || atMs >= nyDayStart(range.from)) && (!range.to || atMs < nyDayStart(addDays(range.to, 1)));

// ───────────── inbox_list ─────────────

export const INBOX_MAX = LIST_SAFETY_ROWS;

export const INBOX_LIST_TOOL = {
  name: "inbox_list",
  description: "The Inbox (texts on the customer service line), the same conversations the Inbox page lists: everyone who texted in, called in, or whom staff texted from the CS line, one per phone number, newest activity first. Each: name, phone, customer or team member (cleaner), the last message and who sent it, when, how long the customer has been waiting when they texted last, open or resolved, the status tag and priority, who it's assigned to, and the latest AI phone call. Also counts. Filters: view (open, the default, as the page shows; resolved; all), waiting (only where the customer texted last and nobody answered yet), who (customers or team), search (name, phone or words in the last message, like the page's search box), from/to (last activity, New York dates). For one person's whole conversation use read_customer with their phone. Read-only.",
  input_schema: { type: "object", properties: {
    view: { type: "string", enum: ["open", "resolved", "all"], description: "Left out: open (the Inbox page's default)." },
    waiting: { type: "boolean", description: "Only conversations where the customer texted last and nobody answered yet." },
    who: { type: "string", enum: ["customers", "team", "all"], description: "Left out: all." },
    search: { type: "string", description: "A name, phone number or words from the last message." },
    from: { type: "string", description: "Last activity on or after this New York date (YYYY-MM-DD)." },
    to: { type: "string", description: "Last activity on or before this New York date (YYYY-MM-DD)." },
    limit: { type: "number", description: "Optional: list only this many. Left out: every one. The counts include all." },
  } },
} as const;

export async function inboxList(db: Db, input: Record<string, unknown>, today: string, nowMs: number) {
  const range = dateRange(input, today, { from: null, to: null }, 366);
  if ("error" in range) return range;
  const view = input.view === "resolved" || input.view === "all" ? input.view : "open";
  const who = input.who === "customers" || input.who === "team" ? input.who : "all";
  const { conversationSessions } = await import("../../drizzle/schema");
  const { selectCsInboxPage, matchesPageSearch } = await import("../csInboxPage");
  // The Inbox's own eligibility (leads.listCsInbox, with resolved conversations included; the view is applied below
  // with the page's own rule): a customer message in the conversation, staff texted from the CS line, or a call came in.
  const inboundMessage = sql`(
    JSON_SEARCH(${conversationSessions.messageHistory}, 'one', 'user', NULL, '$[*].role') IS NOT NULL
    OR JSON_SEARCH(${conversationSessions.messageHistory}, 'one', 'customer', NULL, '$[*].role') IS NOT NULL
  )`;
  const inboundCall = sql`EXISTS (SELECT 1 FROM voice_calls vc WHERE vc.sessionId = ${conversationSessions.id})`;
  const sessions: any[] = await db.select({
    id: conversationSessions.id, leadPhone: conversationSessions.leadPhone, leadName: conversationSessions.leadName,
    lastMessageText: conversationSessions.lastMessageText, lastMessageTs: conversationSessions.lastMessageTs,
    lastMessageRole: conversationSessions.lastMessageRole, csResolvedAt: conversationSessions.csResolvedAt,
    csQueue: conversationSessions.csQueue, csStatusTier: conversationSessions.csStatusTier, csPriorityTag: conversationSessions.csPriorityTag,
    assignedAgentName: conversationSessions.assignedAgentName, leadSource: conversationSessions.leadSource, updatedAt: conversationSessions.updatedAt,
  }).from(conversationSessions)
    .where(or(or(inboundMessage, eq(conversationSessions.csQueue as any, "CS")), inboundCall))
    .orderBy(desc(conversationSessions.updatedAt));
  const rows = sessions.map((s) => ({ ...s, lastMsgTs: Number(s.lastMessageTs) > 0 ? Number(s.lastMessageTs) : (ms(s.updatedAt) ?? 0) }));
  // Latest AI phone call per conversation (the same lookup the Inbox ranks by).
  const callTs = new Map<number, number>();
  const ids = rows.map((r) => Number(r.id)).filter((id) => Number.isSafeInteger(id) && id > 0);
  if (ids.length) {
    try {
      const [callRows] = await db.execute(sql`SELECT sessionId, MAX(UNIX_TIMESTAMP(createdAt)*1000) AS latestCallTs FROM voice_calls WHERE sessionId IN (${sql.raw(ids.join(","))}) GROUP BY sessionId`);
      for (const row of callRows as any[]) if (row.sessionId) callTs.set(Number(row.sessionId), Number(row.latestCallTs));
    } catch { /* the list still shows without call times */ }
  }
  // One conversation per phone: the one with the newest message or call (the Inbox's canonical session).
  const byPhone = new Map<string, any>();
  for (const row of rows) {
    const key = text(row.leadPhone) || `__no_phone__`;
    const best = byPhone.get(key);
    const score = (r: any) => Math.max(Number(r.lastMessageTs) || 0, callTs.get(r.id) ?? 0);
    if (!best || score(row) > score(best)) byPhone.set(key, row);
  }
  const deduped = Array.from(byPhone.values());
  // Team members (cleaners) the same way the Inbox marks them: the Teams queue, or an active cleaner's phone.
  const teamPhones = new Set<string>();
  const phones = Array.from(new Set(deduped.map((r) => phone10(r.leadPhone)).filter((p) => p.length === 10)));
  if (phones.length) {
    try {
      const [cleaners] = await db.execute(sql`SELECT RIGHT(REGEXP_REPLACE(phone, '[^0-9]', ''), 10) AS phone10 FROM cleaner_profiles WHERE isActive = 1 AND RIGHT(REGEXP_REPLACE(phone, '[^0-9]', ''), 10) IN (${sql.join(phones.map((p) => sql`${p}`), sql`, `)})`);
      for (const row of cleaners as any[]) if (row.phone10) teamPhones.add(String(row.phone10));
    } catch { /* falls back to the Teams queue only, like the Inbox */ }
  }
  const isTeam = (r: any) => r.csQueue === "Teams" || teamPhones.has(phone10(r.leadPhone));
  const search = text(input.search).slice(0, 100);
  const pageView = view === "all" ? undefined : view === "open" ? "active" as const : "resolved" as const;
  // The page's own view rule, search and order; the limit comes after the filters below.
  let list = selectCsInboxPage(deduped, callTs, { limit: 100_000, view: pageView }, new Set<string>());
  if (search) {
    const named = new Set<string>();
    if (search.length >= 2) {
      const pattern = `%${search.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      try {
        const [profiles] = await db.execute(sql`SELECT phone FROM cleaner_profiles WHERE LOWER(name) LIKE ${pattern} LIMIT ${LIST_SAFETY_ROWS}`);
        for (const row of profiles as any[]) { const p = phone10(row.phone); if (p) named.add(p); }
        const [jobs] = await db.execute(sql`SELECT DISTINCT customerPhone FROM leadflow_jobs WHERE LOWER(customerName) LIKE ${pattern} LIMIT ${LIST_SAFETY_ROWS}`);
        for (const row of jobs as any[]) { const p = phone10(row.customerPhone); if (p) named.add(p); }
      } catch { /* searches the conversation fields only */ }
    }
    list = list.filter((row) => matchesPageSearch(row, search, named));
  }
  const lastAt = (r: any) => Math.max(r.lastMsgTs || 0, callTs.get(r.id) ?? 0);
  const waitingOnUs = (r: any) => r.lastMessageRole === "user";
  list = list.filter((r) => (who === "all" || (who === "team") === isTeam(r))
    && (input.waiting !== true || waitingOnUs(r))
    && (!range.from && !range.to || inRange(lastAt(r), range)));
  const limit = limitOf(input.limit, INBOX_MAX, INBOX_MAX);
  const latestCalls = new Map<number, any>();
  const shown = list.slice(0, limit);
  const shownIds = shown.map((r) => Number(r.id)).filter((id) => callTs.has(id));
  if (shownIds.length) {
    try {
      const [callRows] = await db.execute(sql`SELECT vc.sessionId, vc.outcome, vc.summary, vc.durationSeconds, vc.createdAt FROM voice_calls vc
        INNER JOIN (SELECT sessionId, MAX(id) AS maxId FROM voice_calls WHERE sessionId IN (${sql.raw(shownIds.join(","))}) GROUP BY sessionId) latest ON vc.id = latest.maxId`);
      for (const row of callRows as any[]) latestCalls.set(Number(row.sessionId), row);
    } catch { /* shown without the call */ }
  }
  return {
    view, counts: {
      conversations: list.length,
      waitingOnUs: list.filter(waitingOnUs).length,
      customers: list.filter((r) => !isTeam(r)).length,
      teamMembers: list.filter(isTeam).length,
    },
    shown: shown.length, ...moreNote(shown.length, list.length),
    conversations: shown.map((r) => {
      const call = latestCalls.get(Number(r.id));
      return {
        sessionId: r.id, name: text(r.leadName) || null, phone: r.leadPhone ?? null, who: isTeam(r) ? "team member" : "customer",
        lastMessage: clip(r.lastMessageText, 200) || null,
        lastFrom: r.lastMessageRole === "user" ? "customer" : r.lastMessageRole === "assistant" ? "us" : null,
        lastAt: when(lastAt(r)),
        ...(waitingOnUs(r) && r.lastMsgTs ? { waiting: ago(r.lastMsgTs, nowMs) } : {}),
        status: r.csResolvedAt ? `resolved ${when(r.csResolvedAt) ?? ""}`.trim() : "open",
        ...(text(r.csStatusTier) ? { tag: r.csStatusTier } : {}),
        ...(text(r.csPriorityTag) ? { priority: r.csPriorityTag } : {}),
        ...(text(r.assignedAgentName) ? { assignedTo: r.assignedAgentName } : {}),
        ...(call ? { latestCall: { at: when(call.createdAt), outcome: call.outcome ?? null, minutes: Math.round((Number(call.durationSeconds) || 0) / 6) / 10, summary: clip(call.summary, 200) || null } } : {}),
      };
    }),
  };
}

// ───────────── calls_list ─────────────

export const CALLS_MAX = LIST_SAFETY_ROWS;
export const CALLS_MAX_DAYS = 92;
export const CALL_TRANSCRIPT_MAX = 8000;

export const CALLS_LIST_TOOL = {
  name: "calls_list",
  description: `Phone calls: the Calls page (calls answered by our AI phone agent) and the Quo call recordings (calls on our Quo lines, incoming and outgoing, with recording, transcript, score and coaching debrief), newest first, for the dates you choose (default the last 7 days, New York time, up to ${CALLS_MAX_DAYS} days). Each call: source (ai or quo), id, when, phone, name, minutes, and the outcome and summary (AI calls) or direction and score (Quo calls). Also a summary: calls per source, by outcome and direction, total and average minutes. Filters: source, phone, outcome (AI calls, e.g. booked, callback_requested), direction (Quo calls). Give source and callId for one call's details: its transcript (Quo calls: Staff and Customer lines), summary (Quo calls: Quo's AI summary and next steps), recording link, score and debrief. Read-only.`,
  input_schema: { type: "object", properties: {
    source: { type: "string", enum: ["all", "ai", "quo"], description: "Left out: all. With callId: which kind of call it is." },
    callId: { type: "number", description: "One call's id (from the list), with source, for its details." },
    from: { type: "string", description: "First day, YYYY-MM-DD New York time. Left out: 6 days ago." },
    to: { type: "string", description: "Last day, YYYY-MM-DD New York time. Left out: today." },
    phone: { type: "string", description: "Only calls with this phone number." },
    outcome: { type: "string", description: "AI calls only: this outcome." },
    direction: { type: "string", enum: ["incoming", "outgoing"], description: "Quo calls only: this direction." },
    limit: { type: "number", description: "Optional: list only this many calls. Left out: every one. The summary counts all." },
  } },
} as const;

const quoTranscript = (value: unknown) => {
  let turns: any = value;
  if (typeof value === "string") { try { turns = JSON.parse(value); } catch { return clipBlock(value, CALL_TRANSCRIPT_MAX); } }
  if (!Array.isArray(turns)) return null;
  // Quo marks our staff's lines with their userId and the other side's with userId null (owner, 2026-12-27).
  const who = (t: any) => typeof t?.userId === "string" && t.userId ? "Staff"
    : t && typeof t === "object" && "userId" in t && t.userId == null ? "Customer"
    : text(t?.identifier) || text(t?.speaker) || "Speaker";
  return clipBlock(turns.map((t: any) => `${who(t)}: ${text(t?.content)}`).filter(Boolean).join("\n"), CALL_TRANSCRIPT_MAX) || null;
};
const jsonOf = (value: unknown) => { if (typeof value !== "string") return value ?? null; try { return JSON.parse(value); } catch { return null; } };

/** Quo's AI summary of one call, read from Quo when the call is opened (never saved). Null when Quo has none. */
export type QuoSummaryReader = (openphoneCallId: string) => Promise<{ summary: string[]; nextSteps: string[] } | null>;
const readQuoSummaryLive: QuoSummaryReader = async (openphoneCallId) => {
  const { fetchQuoCallText, readQuoSummary } = await import("../quoCallTranscripts");
  const body = await fetchQuoCallText("summary", openphoneCallId);
  return body ? readQuoSummary(body, openphoneCallId) : null;
};

export async function callsList(db: Db, input: Record<string, unknown>, today: string, quoSummary: QuoSummaryReader = readQuoSummaryLive) {
  const { voiceCalls, openphoneCallRecordings, conversationSessions } = await import("../../drizzle/schema");
  const source = input.source === "ai" || input.source === "quo" ? input.source : "all";
  const callId = Math.floor(Number(input.callId));
  if (callId > 0) {
    if (source === "all") return { error: "Give source (ai or quo) with callId." };
    if (source === "ai") {
      const [call] = await db.select({ id: voiceCalls.id, callerPhone: voiceCalls.callerPhone, durationSeconds: voiceCalls.durationSeconds, transcript: voiceCalls.transcript, summary: voiceCalls.summary,
        recordingUrl: voiceCalls.recordingUrl, outcome: voiceCalls.outcome, structuredData: voiceCalls.structuredData, endedReason: voiceCalls.endedReason, successEvaluation: voiceCalls.successEvaluation,
        createdAt: voiceCalls.createdAt, callerName: conversationSessions.leadName })
        .from(voiceCalls).leftJoin(conversationSessions, eq(voiceCalls.sessionId, conversationSessions.id)).where(eq(voiceCalls.id, callId)).limit(1);
      if (!call) return { error: `No AI call ${callId}.` };
      return { call: { source: "ai", id: call.id, at: when(call.createdAt), phone: call.callerPhone ?? null, name: text(call.callerName) || null, minutes: Math.round((Number(call.durationSeconds) || 0) / 6) / 10,
        outcome: call.outcome ?? null, endedReason: call.endedReason ?? null, successEvaluation: call.successEvaluation ?? null, summary: clipBlock(call.summary, 2000) || null,
        details: jsonOf(call.structuredData), recording: call.recordingUrl ?? null, transcript: clipBlock(call.transcript, CALL_TRANSCRIPT_MAX) || null } };
    }
    const [call] = await db.select({ id: openphoneCallRecordings.id, callerPhone: openphoneCallRecordings.callerPhone, direction: openphoneCallRecordings.direction, durationSeconds: openphoneCallRecordings.durationSeconds,
      recordingUrl: openphoneCallRecordings.recordingUrl, status: openphoneCallRecordings.status, callStartedAt: openphoneCallRecordings.callStartedAt, transcript: openphoneCallRecordings.transcript,
      callScore: openphoneCallRecordings.callScore, scoreData: openphoneCallRecordings.scoreData, callDebrief: openphoneCallRecordings.callDebrief, callerName: conversationSessions.leadName,
      openphoneCallId: openphoneCallRecordings.openphoneCallId })
      .from(openphoneCallRecordings).leftJoin(conversationSessions, eq(openphoneCallRecordings.sessionId, conversationSessions.id)).where(eq(openphoneCallRecordings.id, callId)).limit(1);
    if (!call) return { error: `No Quo call ${callId}.` };
    const debrief = jsonOf(call.callDebrief) as any;
    const quo = typeof call.openphoneCallId === "string" ? await quoSummary(call.openphoneCallId).catch(() => null) : null;
    return { call: { source: "quo", id: call.id, at: when(call.callStartedAt), phone: call.callerPhone ?? null, name: text(call.callerName) || null, direction: call.direction,
      minutes: Math.round((Number(call.durationSeconds) || 0) / 6) / 10, status: call.status ?? null, score: call.callScore ?? null, scoreDetails: jsonOf(call.scoreData),
      debrief: debrief && typeof debrief === "object" ? { grade: debrief.grade ?? null, wentWell: debrief.wentWell ?? null, improve: debrief.improve ?? null, nextLine: debrief.nextLine ?? null } : null,
      recording: call.recordingUrl ?? null, transcript: quoTranscript(call.transcript),
      quoSummary: quo?.summary.length ? quo.summary : null, nextSteps: quo?.nextSteps.length ? quo.nextSteps : null } };
  }
  const range = dateRange(input, today, { from: addDays(today, -6), to: today }, CALLS_MAX_DAYS);
  if ("error" in range) return range;
  const start = new Date(nyDayStart(range.from!)), end = new Date(nyDayStart(addDays(range.to!, 1)));
  const phone = phone10(input.phone);
  if (text(input.phone) && phone.length !== 10) return { error: "That isn't a US phone number." };
  const outcome = text(input.outcome), direction = input.direction === "incoming" || input.direction === "outgoing" ? input.direction : null;
  type Row = { source: "ai" | "quo"; id: number; atMs: number; phone: string | null; name: string | null; seconds: number; outcome?: string | null; summary?: string | null; direction?: string; score?: number | null; hasTranscript: boolean };
  const calls: Row[] = [];
  if (source !== "quo" && !direction) {
    const conditions = [gte(voiceCalls.createdAt, start), lt(voiceCalls.createdAt, end)];
    if (outcome) conditions.push(eq(voiceCalls.outcome, outcome));
    if (phone) conditions.push(sql`RIGHT(REGEXP_REPLACE(${voiceCalls.callerPhone}, '[^0-9]', ''), 10) = ${phone}` as any);
    const rows: any[] = await db.select({ id: voiceCalls.id, callerPhone: voiceCalls.callerPhone, durationSeconds: voiceCalls.durationSeconds, summary: voiceCalls.summary, outcome: voiceCalls.outcome,
      hasTranscript: sql<number>`(${voiceCalls.transcript} IS NOT NULL AND TRIM(${voiceCalls.transcript}) <> '')`, createdAt: voiceCalls.createdAt, callerName: conversationSessions.leadName })
      .from(voiceCalls).leftJoin(conversationSessions, eq(voiceCalls.sessionId, conversationSessions.id)).where(and(...conditions)).orderBy(desc(voiceCalls.createdAt)).limit(LIST_SAFETY_ROWS);
    for (const r of rows) calls.push({ source: "ai", id: r.id, atMs: ms(r.createdAt) ?? 0, phone: r.callerPhone ?? null, name: text(r.callerName) || null, seconds: Number(r.durationSeconds) || 0,
      outcome: r.outcome ?? null, summary: clip(r.summary, 240) || null, hasTranscript: Number(r.hasTranscript) === 1 });
  }
  if (source !== "ai" && !outcome) {
    const conditions = [gte(openphoneCallRecordings.callStartedAt, start), lt(openphoneCallRecordings.callStartedAt, end)];
    if (direction) conditions.push(eq(openphoneCallRecordings.direction, direction));
    if (phone) conditions.push(sql`RIGHT(REGEXP_REPLACE(${openphoneCallRecordings.callerPhone}, '[^0-9]', ''), 10) = ${phone}` as any);
    const rows: any[] = await db.select({ id: openphoneCallRecordings.id, callerPhone: openphoneCallRecordings.callerPhone, direction: openphoneCallRecordings.direction, durationSeconds: openphoneCallRecordings.durationSeconds,
      callScore: openphoneCallRecordings.callScore, hasTranscript: sql<number>`(${openphoneCallRecordings.transcript} IS NOT NULL)`, callStartedAt: openphoneCallRecordings.callStartedAt, callerName: conversationSessions.leadName })
      .from(openphoneCallRecordings).leftJoin(conversationSessions, eq(openphoneCallRecordings.sessionId, conversationSessions.id)).where(and(...conditions)).orderBy(desc(openphoneCallRecordings.callStartedAt)).limit(LIST_SAFETY_ROWS);
    for (const r of rows) calls.push({ source: "quo", id: r.id, atMs: ms(r.callStartedAt) ?? 0, phone: r.callerPhone ?? null, name: text(r.callerName) || null, seconds: Number(r.durationSeconds) || 0,
      direction: r.direction, score: r.callScore ?? null, hasTranscript: Number(r.hasTranscript) === 1 });
  }
  calls.sort((a, b) => b.atMs - a.atMs);
  const minutes = (rows: Row[]) => Math.round(rows.reduce((sum, r) => sum + r.seconds, 0) / 6) / 10;
  const countBy = (rows: Row[], key: (r: Row) => string | null | undefined) => rows.reduce<Record<string, number>>((acc, r) => { const k = key(r) || "none"; acc[k] = (acc[k] ?? 0) + 1; return acc; }, {});
  const ai = calls.filter((c) => c.source === "ai"), quo = calls.filter((c) => c.source === "quo");
  const limit = limitOf(input.limit, CALLS_MAX, CALLS_MAX);
  return {
    from: range.from, to: range.to,
    summary: {
      calls: calls.length, totalMinutes: minutes(calls), averageMinutes: calls.length ? Math.round(minutes(calls) / calls.length * 10) / 10 : 0,
      aiCalls: { count: ai.length, minutes: minutes(ai), byOutcome: countBy(ai, (r) => r.outcome) },
      quoCalls: { count: quo.length, minutes: minutes(quo), byDirection: countBy(quo, (r) => r.direction), scored: quo.filter((r) => r.score != null).length,
        averageScore: quo.some((r) => r.score != null) ? Math.round(quo.filter((r) => r.score != null).reduce((s, r) => s + Number(r.score), 0) / quo.filter((r) => r.score != null).length) : null },
      ...(ai.length >= LIST_SAFETY_ROWS || quo.length >= LIST_SAFETY_ROWS ? { note: `Very many calls: only the newest ${LIST_SAFETY_ROWS} of a kind were read, so the counts may be incomplete. Choose fewer days.` } : {}),
    },
    shown: Math.min(limit, calls.length), ...moreNote(Math.min(limit, calls.length), calls.length),
    calls: calls.slice(0, limit).map(({ atMs, seconds, ...r }) => ({ ...r, at: when(atMs), minutes: Math.round(seconds / 6) / 10 })),
  };
}

// ───────────── emails_list ─────────────

export const EMAILS_MAX = LIST_SAFETY_ROWS;
export const EMAIL_BODY_MAX = 2000;

export const EMAILS_LIST_TOOL = {
  name: "emails_list",
  description: "The Emails page: the customer email threads it lists (threads our AI email assistant drafted for and nobody resolved, newest first, the latest thread per sender), with sender, subject, preview, when, how many messages, unread, and whether it needs our reply or we answered last (waiting on the customer). Also counts. Filters like the page's: show (needs_reply, sent, unread or all), search (sender, email, subject or preview), from/to (last message, New York dates). Give threadId for one thread's messages (every one: from, to, when, text, attachment names, which staff member sent it) and the AI's draft reply if one is waiting. Read-only: it never sends, drafts or resolves.",
  input_schema: { type: "object", properties: {
    show: { type: "string", enum: ["needs_reply", "sent", "unread", "all"], description: "Left out: all (the page's default)." },
    threadId: { type: "string", description: "One thread's id (from the list), for its messages." },
    search: { type: "string", description: "Sender name, email address, subject or words from the preview." },
    from: { type: "string", description: "Last message on or after this New York date (YYYY-MM-DD)." },
    to: { type: "string", description: "Last message on or before this New York date (YYYY-MM-DD)." },
    limit: { type: "number", description: "Optional: list only this many threads. Left out: every one. The counts include all." },
  } },
} as const;

/** The Emails page's own rule (client/src/baseboard/emailList.ts emailWaitingOnCustomer): we sent the latest message. */
export const emailWaitingOnCustomer = (thread: { senderEmail: string | null }, inboxEmail: string) =>
  Boolean(inboxEmail) && thread.senderEmail?.toLowerCase() === inboxEmail.toLowerCase();

type EmailDeps = { getThreadDetail?: (threadId: string, parent?: string) => Promise<any>; getInboxEmailAddress?: () => Promise<string | null> };

export async function emailsList(db: Db, input: Record<string, unknown>, today: string, deps: EmailDeps = {}) {
  const gmail = deps.getThreadDetail && deps.getInboxEmailAddress ? null : await import("../gmailService");
  const threadDetail = deps.getThreadDetail ?? gmail!.getThreadDetail;
  const inboxAddress = deps.getInboxEmailAddress ?? gmail!.getInboxEmailAddress;
  const { gmailThreadMeta, gmailSentLog, gmailState, madisonEmailDrafts } = await import("../../drizzle/schema");
  const threadId = text(input.threadId);
  if (threadId) {
    if (!/^[A-Za-z0-9_-]{6,128}$/.test(threadId)) return { error: "That isn't an email thread id from the list." };
    // The email panel's check: Gmail must be connected.
    const [state] = await db.select({ refreshToken: gmailState.refreshToken }).from(gmailState).where(eq(gmailState.id, 1)).limit(1);
    if (!state?.refreshToken) return { error: "Gmail isn't connected, so the email can't be read right now." };
    let thread: any;
    try { thread = await threadDetail(threadId, "agentEmailsList"); } catch { return { error: "That email thread couldn't be read from Gmail." }; }
    const sentLogs: any[] = await db.select({ messageId: gmailSentLog.messageId, agentName: gmailSentLog.agentName }).from(gmailSentLog).where(eq(gmailSentLog.threadId, threadId));
    const sentBy = new Map(sentLogs.map((log) => [log.messageId, log.agentName]));
    const [draft] = await db.select({ intentSummary: madisonEmailDrafts.intentSummary, generatedDraft: madisonEmailDrafts.generatedDraft })
      .from(madisonEmailDrafts).where(and(eq(madisonEmailDrafts.threadId, threadId), eq(madisonEmailDrafts.status, "DRAFT_READY"))).limit(1);
    const messages: any[] = Array.isArray(thread?.messages) ? thread.messages : [];
    return { thread: {
      threadId, subject: thread?.subject ?? null, contact: thread?.from ?? null, contactEmail: thread?.fromEmail ?? null, messageCount: messages.length,
      messages: messages.map((m) => ({
        from: m.from ?? null, fromEmail: m.fromEmail ?? null, to: m.to ?? null, at: when(m.date),
        ...(sentBy.get(m.id) ? { sentByStaff: sentBy.get(m.id) } : {}),
        text: clipBlock(m.bodyText || m.snippet, EMAIL_BODY_MAX) || null,
        ...(Array.isArray(m.attachments) && m.attachments.length ? { attachments: m.attachments.map((a: any) => a.filename).filter(Boolean) } : {}),
      })),
      ...(draft ? { aiDraftWaiting: { about: clip(draft.intentSummary, 300) || null, draft: clipBlock(draft.generatedDraft, EMAIL_BODY_MAX) || null } } : {}),
    } };
  }
  const range = dateRange(input, today, { from: null, to: null }, 366);
  if ("error" in range) return range;
  const { keepLatestEmailThreadPerSender } = await import("../utils/emailInbox");
  const inboxEmail = (await inboxAddress().catch(() => null)) ?? "";
  // The Emails page's own rows (opsChat.listEmailInboxThreads).
  const rows: any[] = await db.select({
    threadId: gmailThreadMeta.threadId, senderName: gmailThreadMeta.senderName, senderEmail: gmailThreadMeta.senderEmail, subject: gmailThreadMeta.subject,
    snippet: gmailThreadMeta.snippet, lastMessageAt: gmailThreadMeta.lastMessageAt, messageCount: gmailThreadMeta.messageCount, isUnread: gmailThreadMeta.isUnread,
  }).from(gmailThreadMeta)
    .where(and(isNull(gmailThreadMeta.aiResolvedAt), sql`EXISTS (SELECT 1 FROM madison_email_drafts med WHERE med.threadId = ${gmailThreadMeta.threadId})`))
    .orderBy(desc(gmailThreadMeta.lastMessageAt));
  const threads = keepLatestEmailThreadPerSender(rows).map((r) => ({ ...r, isUnread: r.isUnread === 1 || r.isUnread === true }));
  const show = input.show === "needs_reply" || input.show === "sent" || input.show === "unread" ? input.show : "all";
  const search = text(input.search).toLowerCase().slice(0, 100);
  const list = threads.filter((t) => {
    if (show === "needs_reply" && emailWaitingOnCustomer(t, inboxEmail)) return false;
    if (show === "sent" && !emailWaitingOnCustomer(t, inboxEmail)) return false;
    if (show === "unread" && !t.isUnread) return false;
    if (search && !`${t.senderName ?? ""} ${t.senderEmail ?? ""} ${t.subject ?? ""} ${t.snippet ?? ""}`.toLowerCase().includes(search)) return false;
    return !range.from && !range.to || inRange(ms(t.lastMessageAt), range);
  });
  const limit = limitOf(input.limit, EMAILS_MAX, EMAILS_MAX);
  return {
    show, counts: { threads: list.length, needsReply: list.filter((t) => !emailWaitingOnCustomer(t, inboxEmail)).length, unread: list.filter((t) => t.isUnread).length },
    shown: Math.min(limit, list.length), ...moreNote(Math.min(limit, list.length), list.length),
    threads: list.slice(0, limit).map((t) => ({
      threadId: t.threadId, from: text(t.senderName) || null, email: t.senderEmail ?? null, subject: text(t.subject) || "(no subject)", preview: clip(t.snippet, 200) || null,
      lastAt: when(t.lastMessageAt), messages: Number(t.messageCount) || 0, unread: t.isUnread, waitingOn: emailWaitingOnCustomer(t, inboxEmail) ? "customer" : "us",
    })),
  };
}

// ───────────── invoices_list ─────────────

export const INVOICES_MAX = LIST_SAFETY_ROWS;
/** Pages of 50 read from the Invoices page's search (100 pages: the newest 5000 matches; said in the totals when there are more). */
export const INVOICE_PAGES_MAX = 100;
const INVOICE_STATUSES = ["open", "partially_paid", "paid", "void", "payment_review"] as const;

export const INVOICES_LIST_TOOL = {
  name: "invoices_list",
  description: `The Invoices page's saved invoices (newest first): number, client, service period, due date, status (open, partially paid, paid, void, payment review), amount, paid and balance. Also totals: how many by status, billed, paid and outstanding (over the newest ${INVOICE_PAGES_MAX * 50} invoices that match). Filters: search (client name, invoice number, email or phone, like the page's search box), status (or unpaid for open and partially paid), from/to (due date, New York dates). Give invoiceId for one invoice: each line (date, service, address, amount, paid), the payments received and the client's contact. Read-only: it never issues, sends, marks paid or charges.`,
  input_schema: { type: "object", properties: {
    invoiceId: { type: "number", description: "One invoice's id (from the list), for its lines and payments." },
    search: { type: "string", description: "Client name, invoice number, email or phone." },
    status: { type: "string", enum: [...INVOICE_STATUSES, "unpaid"], description: "Only invoices with this status. unpaid: open or partially paid." },
    from: { type: "string", description: "Due on or after this date (YYYY-MM-DD)." },
    to: { type: "string", description: "Due on or before this date (YYYY-MM-DD)." },
    limit: { type: "number", description: "Optional: list only this many invoices. Left out: every one. The totals include all." },
  } },
} as const;

type InvoiceReader = { searchExisting: (input: { search: string; beforeId?: number }) => Promise<{ invoices: any[]; nextBeforeId: number | null }>; existingInvoice: (id: number) => Promise<{ invoice: any; client: any }> };
const dollars = (cents: unknown) => Math.round(Number(cents) || 0) / 100;

export async function invoicesList(input: Record<string, unknown>, today: string, reader?: InvoiceReader) {
  const service: InvoiceReader = reader ?? (await import("../payableInvoiceRoutes")).runtimeInvoiceService();
  const invoiceId = Math.floor(Number(input.invoiceId));
  try {
    if (invoiceId > 0) {
      // The page's saved-invoice view, without its payment link and review code.
      const { invoice, client } = await service.existingInvoice(invoiceId);
      const lines: any[] = Array.isArray(invoice?.lines) ? invoice.lines : [];
      const billed = lines.reduce((s, l) => s + (Number(l.amountCents) || 0), 0), paid = lines.reduce((s, l) => s + (Number(l.paidCents) || 0), 0);
      return { invoice: {
        id: invoice.id, number: invoice.number, status: invoice.status, period: `${invoice.from} to ${invoice.to}`, dueDate: invoice.dueDate,
        client: { name: client?.name ?? invoice.clientName ?? null, phone: client?.phone ?? null, email: client?.email ?? null },
        amount: dollars(billed), paid: dollars(paid), balance: dollars(billed - paid),
        lines: lines.map((l) => ({ date: l.date, service: l.description, address: l.address, amount: dollars(l.amountCents), paid: dollars(l.paidCents) })),
        payments: (Array.isArray(invoice.receipts) ? invoice.receipts : []).map((r: any) => ({ amount: dollars(r.amountCents), at: when(r.paidAt), ...(r.refundedCents ? { refunded: dollars(r.refundedCents) } : {}) })),
      } };
    }
    const range = dateRange(input, today, { from: null, to: null }, 3660);
    if ("error" in range) return range;
    const status = typeof input.status === "string" && [...INVOICE_STATUSES, "unpaid"].includes(input.status) ? input.status : null;
    const search = text(input.search).slice(0, 320);
    const all: any[] = [];
    let beforeId: number | undefined, more = false;
    for (let page = 0; page < INVOICE_PAGES_MAX; page += 1) {
      const result = await service.searchExisting({ search, ...(beforeId ? { beforeId } : {}) });
      all.push(...result.invoices);
      if (!result.nextBeforeId) { more = false; break; }
      beforeId = result.nextBeforeId; more = true;
    }
    const list = all.filter((i) => (!status || (status === "unpaid" ? i.status === "open" || i.status === "partially_paid" : i.status === status))
      && (!range.from || i.dueDate >= range.from) && (!range.to || i.dueDate <= range.to));
    const sum = (key: string) => dollars(list.reduce((s, i) => s + (Number(i[key]) || 0), 0));
    const limit = limitOf(input.limit, INVOICES_MAX, INVOICES_MAX);
    return {
      totals: { invoices: list.length, byStatus: list.reduce<Record<string, number>>((acc, i) => { acc[i.status] = (acc[i.status] ?? 0) + 1; return acc; }, {}),
        billed: sum("amountCents"), paid: sum("paidCents"), outstanding: sum("balanceCents"),
        ...(more ? { note: `Only the newest ${all.length} invoices were counted; there are more. Search or filter to narrow it.` } : {}) },
      shown: Math.min(limit, list.length), ...moreNote(Math.min(limit, list.length), list.length),
      invoices: list.slice(0, limit).map((i) => ({ id: i.id, number: i.number, client: i.clientName, period: `${i.from} to ${i.to}`, dueDate: i.dueDate, status: i.status,
        amount: dollars(i.amountCents), paid: dollars(i.paidCents), balance: dollars(i.balanceCents) })),
    };
  } catch (error: any) {
    // The page's own messages (e.g. "Invoice unavailable."), never internal details.
    return { error: typeof error?.code === "string" && typeof error?.message === "string" ? error.message : "Invoices couldn't be read right now." };
  }
}

// ───────────── payroll_report ─────────────

export const PAYROLL_REPORT_TOOL = {
  name: "payroll_report",
  description: "The Payroll page for one pay week (Sunday to Saturday; give any day in the week, default this week), the same numbers: per team, how many cleanings, the payroll mode, job revenue, operational cost, net, base pay, manual adjustments, pay % and final pay, plus the totals. Give team (a team name, \"Alba\" works for \"Team Alba\") for that team's cleanings: date, time, customer, address, service, status and each amount. Read-only: it never changes pay or pays anyone.",
  input_schema: { type: "object", properties: {
    week: { type: "string", description: "Any day in the pay week, YYYY-MM-DD New York time. Left out: this week." },
    team: { type: "string", description: "A team's name, for its cleanings." },
  } },
} as const;

const round2 = (n: number) => Math.round(n * 100) / 100;
const sundayOf = (day: string) => addDays(day, -new Date(`${day}T12:00:00Z`).getUTCDay());

/** Per-team rows exactly as leadflowJobs.getPayrollSummary builds them from the projection. */
export function payrollRows(jobs: any[]) {
  const grouped = new Map<number, any[]>();
  for (const job of jobs) grouped.set(job.teamId, [...(grouped.get(job.teamId) ?? []), job]);
  return Array.from(grouped.values()).map((teamJobs) => {
    const first = teamJobs[0]!;
    const total = (key: string) => round2(teamJobs.reduce((sum, job) => sum + job[key], 0));
    return { teamId: first.teamId, teamName: first.teamName, jobs: teamJobs.length, payrollMode: first.payrollMode, jobRevenue: total("jobRevenue"), operationalCost: total("operationalCost"),
      netJobAmount: total("netJobAmount"), basePay: total("basePay"), manualAdj: total("manualAdj"), payoutPct: first.payoutPct, finalPay: total("finalPay") };
  }).sort((left, right) => left.teamName.localeCompare(right.teamName));
}

const teamKey = (name: unknown) => text(name).toLowerCase().replace(/^team\s+/, "");

export async function payrollReport(db: Db, input: Record<string, unknown>, today: string, projection?: (db: Db, weekStart: string) => Promise<{ jobs: any[]; weekStart: string; weekEnd: string }>) {
  const day = text(input.week) || today;
  if (!isDay(day)) return { error: "week must be a date like 2026-12-01." };
  const weekStart = sundayOf(day);
  const project = projection ?? (await import("../leadflowJobsRouter")).leadflowPayrollProjection;
  const result = await project(db, weekStart);
  const rows = payrollRows(result.jobs);
  const team = text(input.team);
  const base = { weekStart: result.weekStart, weekEnd: result.weekEnd };
  if (team) {
    const wanted = teamKey(team);
    const matches = rows.filter((r) => teamKey(r.teamName) === wanted);
    const found = matches.length ? matches : rows.filter((r) => teamKey(r.teamName).includes(wanted));
    if (found.length === 0) return { ...base, error: `No team called "${team}" has payable cleanings that week. Teams paid that week: ${rows.map((r) => r.teamName).join(", ") || "none"}.` };
    if (found.length > 1) return { ...base, error: `"${team}" could be ${found.map((r) => r.teamName).join(" or ")}. Which one?` };
    const row = found[0]!;
    const jobs = result.jobs.filter((job) => job.teamId === row.teamId);
    // Owner, 2026-12-27: "Remove the caps that hide data" — every row: every cleaning of the team's pay week.
    return { ...base, team: row,
      cleanings: jobs.map((job) => ({ date: job.jobDate, time: job.time ?? null, customer: job.customer, address: job.address, service: job.service, status: job.status,
        payrollMode: job.payrollMode, jobRevenue: job.jobRevenue, operationalCost: job.operationalCost, netJobAmount: job.netJobAmount, payoutPct: job.payoutPct, basePay: job.basePay, manualAdj: job.manualAdj, finalPay: job.finalPay })),
      totalFinalPay: round2(jobs.reduce((sum, job) => sum + job.finalPay, 0)) };
  }
  const total = (key: string) => round2(rows.reduce((sum, r: any) => sum + r[key], 0));
  return { ...base, teams: rows, totals: { teams: rows.length, cleanings: rows.reduce((s, r) => s + r.jobs, 0), jobRevenue: total("jobRevenue"), basePay: total("basePay"), manualAdj: total("manualAdj"), finalPay: total("finalPay") } };
}
