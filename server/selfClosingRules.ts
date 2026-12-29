/**
 * Self-closing cards (owner-approved 2026-12-29): what counts as proof that an open card is handled. Pure rules: no
 * database, nothing is sent. Each rule returns the line shown on the card ("team arrived 9:12 AM") or null. Null means the
 * records don't prove it, and the card stays open.
 */
import { attemptTalked, type LeadCallAttempt } from "./leads/leadFollowUpRules";

export const LEADFLOW_CLOSER = "LeadFlow";
export const CLOSED_BY_LEADFLOW = "Closed by LeadFlow: ";
/** The line on a card LeadFlow closed. */
export const closedNote = (proof: string) => `${CLOSED_BY_LEADFLOW}${proof}`.slice(0, 500);

const TIME_ZONE = "America/New_York";
const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
const CLOCK = new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, hour: "numeric", minute: "2-digit" });
const SHORT_DAY = new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, month: "short", day: "numeric" });
/** The Eastern calendar day of a moment, "2026-12-29". */
export const dayOf = (at: number) => DAY.format(new Date(at));
/** "9:12 AM", or "Dec 28, 9:12 AM" when that was not today. */
export function clockOf(at: number, now: number): string {
  const time = CLOCK.format(new Date(at)).replace(/\u202f/g, " ");
  return dayOf(at) === dayOf(now) ? time : `${SHORT_DAY.format(new Date(at))}, ${time}`;
}
const first = (name: string | null | undefined, fallback: string) => name?.trim().split(/\s+/)[0] || fallback;

// ── The team is on the way or there ─────────────────────────────────────────────────────────────────────────────────
/** Cards that ask "where is the team?". */
export const ARRIVAL_CARDS = ["noshow_alert", "possible_noshow", "post_start_overdue", "stale_eta", "eta_call_result"] as const;

export type TeamProgress = {
  jobDate: string; jobStatus: string | null; etaTimestamp: number | null;
  /** When the team itself marked it (team app or the older cleaner page), when that was saved. */
  arrivedAt: number | null; onTheWayAt: number | null;
};

/**
 * On the way or arrived, marked by the team on the card's own day. A late-ETA card needs arrival; a "couldn't get an ETA"
 * card needs arrival or an actual ETA. "wrapping_up" is set on the NEXT job while the team still finishes the one before,
 * and "completed" is also set overnight on jobs nobody updated, so neither proves anything without the team's own mark.
 */
export function arrivalProof(kind: string, cardAt: number, team: TeamProgress, now: number): string | null {
  if (!(ARRIVAL_CARDS as readonly string[]).includes(kind) || team.jobDate !== dayOf(cardAt)) return null;
  if (team.arrivedAt !== null) return `team arrived ${clockOf(team.arrivedAt, now)}`;
  if (team.jobStatus === "arrived" || team.jobStatus === "in_progress") return "team is there";
  if (kind === "stale_eta" || team.jobStatus !== "on_the_way") return null;
  if (kind === "eta_call_result" && team.etaTimestamp === null) return null;
  return team.onTheWayAt !== null ? `team on the way since ${clockOf(team.onTheWayAt, now)}` : "team is on the way";
}

// ── Calls and texts ─────────────────────────────────────────────────────────────────────────────────────────────────
export type ClosingCall = LeadCallAttempt & {
  /** Their call went to Madison (the AI phone agent), so nobody in the office talked to them. */
  answeredByAi?: boolean;
};
/** The first real conversation after `after`: our answered call, or theirs that a person here picked up. Never a voicemail. */
export function talkedAfter(calls: readonly ClosingCall[], after: number, now: number): ClosingCall | null {
  return calls.filter(call => call.startedAtMs > after && attemptTalked(call, now)
    && (call.direction === "outgoing" || (!call.answeredByAi && Boolean(call.agentName?.trim()))))
    .sort((a, b) => a.startedAtMs - b.startedAtMs)[0] ?? null;
}
const talkedLine = (call: ClosingCall, now: number) => `${first(call.agentName, "we")} talked to them ${clockOf(call.startedAtMs, now)}`;

/** The newest text a person here sent this phone that really went out (the automatic "sorry we missed you" is not one). */
export type StaffText = { at: number; by: string | null };

export function callbackProof(createdAt: number, calls: readonly ClosingCall[], now: number): string | null {
  const call = talkedAfter(calls, createdAt, now);
  return call ? talkedLine(call, now) : null;
}
export function missedCallProof(calledAt: number, calls: readonly ClosingCall[], text: StaffText | null, now: number): string | null {
  const call = talkedAfter(calls, calledAt, now);
  if (call) return talkedLine(call, now);
  return replyProof(calledAt, text, now, "texted them");
}
export function replyProof(after: number, text: StaffText | null, now: number, verb = "replied"): string | null {
  return text && text.at > after ? `${first(text.by, "we")} ${verb} ${clockOf(text.at, now)}` : null;
}

// ── "Our reply didn't send" steps on a customer task ────────────────────────────────────────────────────────────────
const FAILURE_STEPS = new Set(["Review the unanswered customer message and follow up", "Verify whether the SMS was accepted before any manual follow-up"]);
const FAILURE_TASKS = new Set(["Review customer message after reply failure", "Review uncertain customer SMS submission"]);
type Step = { id: string; title: string; completedBy: unknown };
/** The open steps LeadFlow itself added because our reply failed, with the moment a reply has to come after. */
export function failedReplySteps(task: { title: string; receivedAt: number; items: readonly Step[] }): Array<{ id: string; after: number }> {
  return task.items.flatMap(item => {
    if (item.completedBy) return [];
    if (item.id === "reply-failure-review") return [{ id: item.id, after: task.receivedAt }];
    const added = /^review-[0-9a-f]{10}-(\d{1,16})-\d+$/.exec(item.id);
    if (added) return FAILURE_STEPS.has(item.title) ? [{ id: item.id, after: Number(added[1]) }] : [];
    return item.id === "item-1" && FAILURE_TASKS.has(task.title) && FAILURE_STEPS.has(item.title) ? [{ id: item.id, after: task.receivedAt }] : [];
  });
}

// ── My Home requests ────────────────────────────────────────────────────────────────────────────────────────────────
export type BookedVisit = { id: number; date: string; time: string | null; active: boolean; changedAt: number };
const ACTIVE = new Set(["assigned", "unassigned"]);
export const isActiveVisit = (status: string | null | undefined) => ACTIVE.has(String(status ?? "").trim().toLowerCase());

/** "Morning (8:00–11:00 AM)" → 480 to 660 minutes, or null when it can't be read. */
export function windowMinutes(text: string): { from: number; to: number } | null {
  const match = /(\d{1,2}):(\d{2})\s*(AM|PM)?\s*[–-]\s*(\d{1,2}):(\d{2})\s*(AM|PM)/i.exec(text);
  if (!match) return null;
  const minutes = (hour: string, minute: string, half: string) => (Number(hour) % 12 + (half.toUpperCase() === "PM" ? 12 : 0)) * 60 + Number(minute);
  const from = minutes(match[1], match[2], match[3] ?? match[6]), to = minutes(match[4], match[5], match[6]);
  return from < to ? { from, to } : null;
}
const inWindow = (time: string | null, window: { from: number; to: number }) => {
  const match = /^(\d{2}):(\d{2})$/.exec(time ?? "");
  if (!match) return false;
  const at = Number(match[1]) * 60 + Number(match[2]);
  return at >= window.from && at < window.to;
};
const dateLine = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** The cleaning is now on the day and in the window they asked for, and no longer on the old day. */
export function movedAsAsked(request: { originalDate: string; date: string; time: string; requestedAt: number }, visits: readonly BookedVisit[]): string | null {
  const window = windowMinutes(request.time);
  if (!window) return null;
  const there = visits.find(visit => visit.active && visit.date === request.date && inWindow(visit.time, window) && visit.changedAt > request.requestedAt);
  if (!there) return null;
  if (request.date !== request.originalDate && visits.some(visit => visit.active && visit.date === request.originalDate)) return null;
  return `the cleaning is now on ${dateLine(request.date)}, as they asked`;
}

const plain = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** Every extra they asked for is on the booking, with the number they asked for. `quantities` is null where only names are kept. */
export function extrasAsAsked(asked: ReadonlyArray<{ id: string; label: string; quantity: number }>, booked: ReadonlyArray<{ name: string; quantity: number | null }>): string | null {
  if (!asked.length) return null;
  const all = asked.every(want => booked.some(have => (plain(have.name) === plain(want.id) || plain(have.name) === plain(want.label))
    && (want.quantity <= 1 || (have.quantity ?? 0) === want.quantity)));
  return all ? `${asked.map(want => want.label).join(" and ")} ${asked.length > 1 ? "are" : "is"} on the booking` : null;
}

/** Extras as saved on a visit or booking: a JSON list of names, or of { id, label, quantity }. */
export function readExtras(value: unknown): Array<{ name: string; quantity: number | null }> {
  let list = value;
  if (typeof list === "string") { try { list = JSON.parse(list); } catch { return []; } }
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry): Array<{ name: string; quantity: number | null }> => {
    if (typeof entry === "string") return [{ name: entry, quantity: null }];
    if (!entry || typeof entry !== "object") return [];
    const { id, label, quantity } = entry as Record<string, unknown>;
    const count = Number.isFinite(Number(quantity)) && quantity != null ? Number(quantity) : 1;
    return [id, label].filter((name): name is string => typeof name === "string" && Boolean(name)).map(name => ({ name, quantity: count }));
  });
}
