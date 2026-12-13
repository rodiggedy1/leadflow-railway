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
};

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
