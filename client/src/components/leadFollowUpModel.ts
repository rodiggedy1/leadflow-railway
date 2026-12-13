/**
 * Command chat lead list, Leads Phase A (owner-approved 2026-12-13): shapes and pure helpers (no React, no network).
 */
export type LeadBoardEntry = {
  group: "act_now" | "follow_up" | "done";
  actNowReason: "replied" | "missed_call" | "callback_due" | "follow_up_due" | "new_not_called" | "call_due" | null;
  doneReason: "booked" | "talked" | "lost" | "opted_out" | "max_attempts" | "expired" | null;
  callCount: number;
  talked: boolean;
  callInProgress: boolean;
  nextCall: { number: number; dueAtMs: number } | null;
  callbackAtMs: number | null;
  /** The lead's follow-up (from the conversation or set by staff), when it decides the card. */
  followUp?: LeadFollowUpInfo | null;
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

export type LeadFollowUpInfo = { dueAtMs: number; setAtMs: number; reason: string | null; byName: string | null };

export type LeadAutoText = {
  /** t1…last: B1 texts to leads who never replied; c1…c3: follow-ups in conversations (owner-approved 2026-12-13). */
  step: "t1" | "t2" | "offer" | "last" | "c1" | "c2" | "c3";
  status: "sending" | "sent" | "failed" | "preview" | "held" | "skipped" | "staff" | "stopped" | "waiting" | "preview_staff" | "preview_stop" | "preview_wait";
  atMs: number;
  reason: string | null;
};

export const AUTO_TEXT_LABEL = { t1: "Text 1", t2: "Text 2", offer: "Offer text", last: "Last text", c1: "Follow-up 1", c2: "Follow-up 2", c3: "Follow-up 3" } as const;
const AUTO_TEXT_STATUS = {
  sending: "sent", sent: "sent", failed: "didn't send", preview: "preview only", held: "held (not a test number)", skipped: "skipped",
  staff: "handed to staff", stopped: "not sent (AI: won't help)", waiting: "waiting: they'll reach out (check-in later)",
  preview_staff: "preview: would hand to staff", preview_stop: "preview: would stop", preview_wait: "preview: would wait, check in later",
} as const;
/** Statuses that are an automatic text (sent, or would have been). */
const TEXT_STATUSES = new Set<LeadAutoText["status"]>(["sending", "sent", "failed", "preview", "held"]);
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
  const shown = (entry.texts ?? []).filter(text => TEXT_STATUSES.has(text.status));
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
  /** City from the lead's note (Thumbtack text leads), when there is one. */
  city?: string | null;
};

/** Card id for a lead the list found without a chat card (kept far away from chat message ids and Thumbtack ids). */
export function unlistedLeadId(sessionId: number): number {
  return -(3_000_000_000 + sessionId);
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

/** Small grey label on cards the lead list found in lead conversations (owner-approved 2026-12-13). */
export const FOUND_LEAD_LABEL = "Found lead";
export const FOUND_LEAD_HINT = "Not posted in Command Chat — found in lead conversations from the last 7 days";

/**
 * Follow-ups tab (owner-approved 2026-12-13). "Needs you now": replied or called us (newest first), then callbacks,
 * follow-ups and calls that are due (earliest due first). "Coming up": the next call or callback is later (soonest first).
 * New leads that were never called stay in All leads (newest first) and are not repeated here.
 */
const NOW_REASONS = new Set(["replied", "missed_call", "callback_due", "follow_up_due", "call_due"]);
export function followUpStream<T extends { id: number; ts: number }>(leads: T[], board: Map<string, LeadBoardEntry>) {
  const entryOf = (lead: T) => board.get(String(lead.id));
  const now: T[] = [], upcoming: T[] = [];
  for (const lead of leads) {
    const entry = entryOf(lead);
    if (entry?.group === "act_now" && entry.actNowReason && NOW_REASONS.has(entry.actNowReason)) now.push(lead);
    else if (entry?.group === "follow_up") upcoming.push(lead);
  }
  const isHot = (lead: T) => { const r = entryOf(lead)?.actNowReason; return r === "replied" || r === "missed_call"; };
  const dueAt = (lead: T) => { const e = entryOf(lead); return e?.callbackAtMs ?? e?.nextCall?.dueAtMs ?? e?.waitingSinceMs ?? lead.ts; };
  now.sort((a, b) => {
    const ha = isHot(a), hb = isHot(b);
    if (ha !== hb) return ha ? -1 : 1;
    if (ha) return (entryOf(b)?.waitingSinceMs ?? b.ts) - (entryOf(a)?.waitingSinceMs ?? a.ts) || b.ts - a.ts;
    return dueAt(a) - dueAt(b) || b.ts - a.ts;
  });
  const nextAt = (lead: T) => { const e = entryOf(lead); return e?.callbackAtMs ?? e?.nextCall?.dueAtMs ?? Number.MAX_SAFE_INTEGER; };
  upcoming.sort((a, b) => nextAt(a) - nextAt(b) || b.ts - a.ts);
  return { now, upcoming };
}

/** All leads: newest first, always. */
export function newestFirst<T extends { ts: number }>(leads: T[]): T[] {
  return [...leads].sort((a, b) => b.ts - a.ts);
}

/** Lost leads (marked Lost, or a call logged as not interested) leave the lead list (owner, 2026-12-13). */
export function withoutLostLeads<T extends { id: number }>(leads: T[], board: Map<string, LeadBoardEntry> | null | undefined): T[] {
  return board ? leads.filter(lead => board.get(String(lead.id))?.doneReason !== "lost") : leads;
}

const phone10 = (phone: string | null | undefined) => typeof phone === "string" ? phone.replace(/\D/g, "").slice(-10) : "";
const nameParts = (name: string) => name.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
/** Same person: the same real phone number; when either has no real number, the same name (first name + last initial). */
export function samePerson(a: { name: string; phone: string | null }, b: { name: string; phone: string | null }): boolean {
  const pa = phone10(a.phone), pb = phone10(b.phone);
  if (pa.length === 10 && pb.length === 10 && isRealLeadPhone(a.phone) && isRealLeadPhone(b.phone)) return pa === pb;
  const na = nameParts(a.name), nb = nameParts(b.name);
  if (na.length < 2 || nb.length < 2) return false;
  return na[0] === nb[0] && (na[1] === nb[1] || na[1][0] === nb[1][0]);
}

type PersonCard = { id: number; name: string; phone: string | null; sessionId: number | null; sourceLabel: string; unlisted?: boolean };
/**
 * Thumbtack found leads (owner request 2026-12-13): a found Thumbtack card takes the Thumbtack feed card's lead price,
 * city and details (enrich). When that feed card is not linked to any conversation, it is the same lead shown twice, so
 * only the found card (which carries the conversation, calls and Lost) stays. A found Thumbtack card with no feed match
 * is left as it is (it shows no price: our quote is not the Thumbtack lead price).
 */
export function combineThumbtackCards<T extends PersonCard>(listed: T[], found: T[], enrich: (foundCard: T, feedCard: T) => T): T[] {
  const dropped = new Set<number>();
  const combined = found.map(card => {
    if (card.sourceLabel !== "Thumbtack") return card;
    const feed = listed.find(item => !item.unlisted && item.sourceLabel === "Thumbtack" && samePerson(item, card));
    if (!feed) return card;
    if (feed.sessionId === null) dropped.add(feed.id);
    return enrich(card, feed);
  });
  return [...listed.filter(item => !dropped.has(item.id)), ...combined];
}

/**
 * Card colours (owner-approved 2026-12-13): red = the lead replied or called us, orange = a follow-up, callback or call is due
 * (a follow-up or callback pulses when it arrives), green = a new lead nobody has called yet, blue = a follow-up or callback
 * coming up. Null: no colour (the lead is closed, or only its call plan is waiting).
 */
export type LeadCardTone = "hot" | "due" | "new" | "coming";
export function leadCardTone(entry: LeadBoardEntry | null | undefined): { tone: LeadCardTone; badge: string; pulse: boolean } | null {
  if (!entry) return null;
  switch (entry.actNowReason) {
    case "replied": return { tone: "hot", badge: "Replied", pulse: false };
    case "missed_call": return { tone: "hot", badge: "Called us", pulse: false };
    case "follow_up_due": return { tone: "due", badge: "Follow-up due", pulse: true };
    case "callback_due": return { tone: "due", badge: "Callback due", pulse: true };
    case "call_due": return { tone: "due", badge: "Call due", pulse: false };
    case "new_not_called": return { tone: "new", badge: "New", pulse: false };
  }
  if (entry.group === "follow_up" && entry.followUp) return { tone: "coming", badge: "Follow-up set", pulse: false };
  if (entry.group === "follow_up" && entry.callbackAtMs !== null) return { tone: "coming", badge: "Callback set", pulse: false };
  return null;
}

/** "Fri 10:00 AM" style label for a follow-up time (browser time zone). */
export function followUpWhen(ms: number, now: number): string {
  const date = new Date(ms), today = new Date(now);
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (sameDay(date, today)) return `today ${time}`;
  if (sameDay(date, new Date(now + 86_400_000))) return `tomorrow ${time}`;
  const withinWeek = ms - now < 6 * 86_400_000;
  return `${date.toLocaleDateString(undefined, withinWeek ? { weekday: "short" } : { weekday: "short", month: "short", day: "numeric" })} ${time}`;
}

/** "Follow up…" default: tomorrow 10:00 AM (browser time zone), as a datetime-local value. */
export function defaultFollowUpInput(now: number): string {
  const date = new Date(now + 86_400_000);
  date.setHours(10, 0, 0, 0);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Lead ids that just moved into "Needs you now" (for the Follow-ups tab flash). Empty on the first look (page load). */
export function newlyNeedingYou(previous: ReadonlySet<number> | null, now: ReadonlyArray<{ id: number }>): number[] {
  if (previous === null) return [];
  return now.map(lead => lead.id).filter(id => !previous.has(id));
}
