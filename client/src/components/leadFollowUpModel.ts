/**
 * Command chat lead list, Leads Phase A (owner-approved 2026-12-13): shapes and pure helpers (no React, no network).
 */
export type LeadBoardEntry = {
  group: "act_now" | "follow_up" | "done";
  actNowReason: "replied" | "missed_call" | "callback_due" | "new_not_called" | "call_due" | null;
  doneReason: "booked" | "talked" | "lost" | "opted_out" | "max_attempts" | "expired" | null;
  callCount: number;
  talked: boolean;
  callInProgress: boolean;
  nextCall: { number: number; dueAtMs: number } | null;
  callbackAtMs: number | null;
  waitingSinceMs: number | null;
  label: string;
  sessionId?: number | null;
  calls: Array<{
    callKey: string; source: "quo" | "bridge" | "manual"; direction: "outgoing" | "incoming"; startedAtMs: number; durationSec: number | null;
    outcome: string; result: "voicemail" | "talked" | "callback" | "not_interested" | null; callbackAtMs: number | null;
    agentName: string | null; resultNote: string | null; resultByName: string | null;
  }>;
  /** Automatic follow-up texts (Phase B1). */
  texts?: LeadAutoText[];
  /** The $20/$30 offer text went out: the office takes it off after booking. */
  offerSent?: boolean;
};

export type LeadAutoText = {
  step: "t1" | "t2" | "offer" | "last";
  status: "sending" | "sent" | "failed" | "preview" | "held" | "skipped";
  atMs: number;
  reason: string | null;
};

export const AUTO_TEXT_LABEL = { t1: "Text 1", t2: "Text 2", offer: "Offer text", last: "Last text" } as const;
const AUTO_TEXT_STATUS = { sending: "sent", sent: "sent", failed: "didn't send", preview: "preview only", held: "held (not a test number)", skipped: "skipped" } as const;
const SKIP_REASON: Record<string, string> = {
  booked: "booked", opted_out: "opted out", not_interested: "not interested", talked: "already talked", callback_set: "callback set",
  replied: "lead replied", called_us: "lead called us", too_late: "too late", no_unanswered_call: "no unanswered call",
};

export function autoTextSummary(text: LeadAutoText): string {
  const status = AUTO_TEXT_STATUS[text.status];
  const reason = text.status === "skipped" && text.reason ? ` (${SKIP_REASON[text.reason] ?? text.reason.replace(/_/g, " ")})` : "";
  return `${AUTO_TEXT_LABEL[text.step]} ${status}${reason}`;
}

/** The latest automatic text that went out (or would have, in preview), for the lead card. */
export function latestAutoText(entry: Pick<LeadBoardEntry, "texts">): LeadAutoText | null {
  const shown = (entry.texts ?? []).filter(text => text.status !== "skipped");
  return shown.length ? shown.reduce((latest, text) => text.atMs > latest.atMs ? text : latest) : null;
}

export const LEAD_PLAN_CALLS = 5;
export const RESULT_LABEL = { voicemail: "Voicemail", talked: "Talked", callback: "Callback", not_interested: "Not interested" } as const;
const OUTCOME_LABEL: Record<string, string> = {
  pending: "ringing…", answered: "answered", short: "short call", no_answer: "no answer", busy: "busy", failed: "didn't go through",
  voicemail: "voicemail", office_missed: "office didn't pick up",
};

export function waitingLabel(sinceMs: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - sinceMs) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ${minutes % 60}m` : `${Math.floor(hours / 24)}d`;
}

export function callSummary(call: LeadBoardEntry["calls"][number]): string {
  if (call.result) return RESULT_LABEL[call.result];
  if (call.outcome === "answered" && call.durationSec) return `Talked ${Math.max(1, Math.round(call.durationSec / 60))} min`;
  return OUTCOME_LABEL[call.outcome] ?? call.outcome;
}


export type UnlistedLeadEntry = LeadBoardEntry & {
  sessionId: number; name: string; phone: string | null; source: string | null; receivedAtMs: number;
  serviceType: string | null; bedrooms: string | null; bathrooms: string | null; price: string | null; address: string | null;
};

/** Card id for a lead the list found without a chat card (kept far away from chat message ids and Thumbtack ids). */
export function unlistedLeadId(sessionId: number): number {
  return -(3_000_000_000 + sessionId);
}

const ACT_NOW_ORDER = { replied: 0, missed_call: 1, callback_due: 2, new_not_called: 3, call_due: 4 } as const;

/** Act now (who waits longest first, replies and missed calls on top), in follow-up (next call soonest), done (newest). */
export function groupLeadsForBoard<T extends { id: number; ts: number }>(leads: T[], board: Map<string, LeadBoardEntry>) {
  const groups = { act_now: [] as T[], follow_up: [] as T[], done: [] as T[] };
  const entryOf = (lead: T) => board.get(String(lead.id));
  for (const lead of leads) {
    const entry = entryOf(lead);
    groups[entry ? entry.group : "act_now"].push(lead); // a lead the list has not checked yet is shown on top
  }
  groups.act_now.sort((a, b) => {
    const ea = entryOf(a), eb = entryOf(b);
    const ra = ea?.actNowReason ? ACT_NOW_ORDER[ea.actNowReason] : -1, rb = eb?.actNowReason ? ACT_NOW_ORDER[eb.actNowReason] : -1;
    return ra - rb || (ea?.waitingSinceMs ?? a.ts) - (eb?.waitingSinceMs ?? b.ts);
  });
  const nextAt = (lead: T) => { const e = entryOf(lead); return e?.callbackAtMs ?? e?.nextCall?.dueAtMs ?? Number.MAX_SAFE_INTEGER; };
  groups.follow_up.sort((a, b) => nextAt(a) - nextAt(b) || b.ts - a.ts);
  groups.done.sort((a, b) => b.ts - a.ts);
  return groups;
}

/** "Lost" button on a lead card (owner-approved 2026-12-13): the reasons staff can pick (same values as leads.markAsLost). */
export const LOST_REASON_OPTIONS = [
  { value: "price", label: "Price" },
  { value: "timing", label: "Timing" },
  { value: "no_response", label: "No response" },
  { value: "competitor", label: "Went with someone else" },
  { value: "other", label: "Other" },
] as const;
export type LostReasonValue = typeof LOST_REASON_OPTIONS[number]["value"];

/** What a lead looked like before "Lost" (from leadBoard.markLost), kept for a few seconds so staff can Undo. */
export type LeadLostUndo = {
  sessionId: number; name: string;
  previous: { stage: string; aiMode: 0 | 1; isBooked: 0 | 1; lostReason: string | null };
};
export const LOST_UNDO_MS = 10_000;

/** True only for a real US phone number (10 digits, or 11 starting with 1, with ordinary separators). */
export function isRealLeadPhone(phone: string | null | undefined): boolean {
  if (typeof phone !== "string" || !/^[\d\s+().-]+$/.test(phone.trim())) return false;
  const digits = phone.replace(/\D/g, "");
  return digits.length === 10 || (digits.length === 11 && digits.startsWith("1"));
}

/**
 * TEMPORARY (owner request 2026-12-13): Bark leads without a real phone number (their "phone" is a Bark ID such as
 * "bark-sms-1796648284946") are hidden from the Command chat lead list and left out of every count. Set to false to
 * show them again. Bark leads with a real phone number are not affected.
 */
export const HIDE_BARK_LEADS_WITHOUT_PHONE = true;
export function isHiddenBarkLead(lead: { phone: string | null; sourceLabel?: string | null; name?: string | null }): boolean {
  if (!HIDE_BARK_LEADS_WITHOUT_PHONE || isRealLeadPhone(lead.phone)) return false;
  return [lead.phone, lead.sourceLabel, lead.name].some(value => typeof value === "string" && /\bbark\b/i.test(value.replace(/[-_]+/g, " ")));
}
