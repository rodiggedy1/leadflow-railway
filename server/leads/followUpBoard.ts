/**
 * "Follow-ups right now" (owner-approved 2026-12-24, step 1 of the follow-ups plan): who is in the automatic follow-ups,
 * what goes out next and when, for the Command chat card Maya shows when asked "who's getting follow-ups?".
 * READS ONLY: nothing is saved, sent, called or changed. Step 2 (Send now / Skip / Pause / Remove) is separate.
 *
 * The people come from what is already built, worked out with the same rules the sending jobs use:
 *   never – Madison's 4 texts to leads who never replied (./leadFollowUpTexts, ./leadFollowUpTextJob)
 *   quiet – the AI follow-ups 1–3 after a conversation went quiet (./conversationFollowUps, ./conversationFollowUpJob)
 *   date  – follow-up dates saved by staff or Instinct (./leadFollowUpStore). These are not texted: staff follow up.
 *   back  – came back: replied in the last 24 hours after a follow-up text was really sent.
 * With a switch off (the default) the card shows who WOULD be texted, and says the switch is off.
 * One line per phone: came back, else a follow-up date, else whichever automatic follow-up goes out first.
 * Not shown: past customers (win-back is not built), people the rules have stopped (booked, opted out, lost, talked to us,
 * or the plan is over).
 */
import { sql } from "drizzle-orm";
import { findUnlistedLeads, leadPhoneKey, listLeadCalls, readLeadSessions, type LeadSessionFacts } from "./leadCallStore";
import { attemptTalked, easternWallTime, nextOfficeTime, type LeadCallAttempt } from "./leadFollowUpRules";
import {
  decideFollowUpText, easternDayAt, FOLLOW_UP_STEPS, followUpTextBody, isTextableLeadPhone, leadFirstName, offerVariant, RECENT_TEXT_GAP_MS,
  serviceWords, stepPlannedAt, stepWindowEndsAt, stopReason, type FollowUpStep, type FollowUpTextMode, type LeadTextFacts,
} from "./leadFollowUpTexts";
import { LOOKBACK_MS, readFollowUpTextSettings, readPhoneFacts as readTextPhoneFacts, readTextRows } from "./leadFollowUpTextJob";
import {
  decideNudge, MAX_SILENCE_AGE_MS, MIN_GAP_AFTER_OUR_TEXT_MS, nextSendTime, NUDGE_STEPS, nudgeStage, REACH_OUT_WAIT_MS, stepTimes,
  type NudgeStage, type NudgeStep,
} from "./conversationFollowUps";
import { BEFORE_LEAD_MS, LEAD_LOOKBACK_MS, readNudgeSettings, readPhoneFacts as readNudgePhoneFacts, readRows as readNudgeRows } from "./conversationFollowUpJob";
import { isThumbtackRelayNotice, threadMessages } from "./conversationThread";
import { listAllOpenLeadFollowUps, listOpenLeadFollowUps } from "./leadFollowUpStore";
import { pipelineSource, type PipelineSource } from "./leadPipelineToday";
import { readBookedSince } from "./bookedSince";

interface Executor { execute(query: any): Promise<any> }

const rowsOf = (result: any): any[] =>
  Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : Array.isArray(result?.rows) ? result.rows : [];
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 86_400_000;
/** "Came back" means a reply this recent. */
export const CAME_BACK_MS = DAY;
/** Sent follow-ups this recent are looked at for replies. */
const SENT_LOOKBACK_MS = 8 * DAY;

export type FollowUpPlan = "never" | "quiet" | "date";
export type FollowUpColumn = "hour" | "today" | "tomorrow" | "later" | "back";
export const FOLLOW_UP_COLUMNS: readonly FollowUpColumn[] = ["hour", "today", "tomorrow", "later", "back"];
export type FollowUpStepState = "done" | "next" | "later" | "skipped";
export type FollowUpBoardStep = { label: string; state: FollowUpStepState; atMs: number | null; note: string | null };
export type FollowUpPerson = {
  key: string; sessionId: number; name: string; phone: string; source: PipelineSource | null; plan: FollowUpPlan; column: FollowUpColumn;
  /** What goes out next ("Text 2 of 4", "Follow-up 1 of 3", "Follow-up date"), or "Replied" / "Booked" for came back. */
  nextLabel: string;
  /** When it goes out; null when Text 1 waits for an unanswered call. For came back: when they replied. */
  nextAtMs: number | null;
  /** Why it isn't at its planned time, in plain words, or null. */
  hold: string | null;
  /** The next text word for word (Madison's 4 texts). Null when the AI writes it when it is due, or staff follow up. */
  nextBody: string | null;
  steps: FollowUpBoardStep[];
  /** What the "why they're here" line is made from. */
  detail: { receivedAtMs: number | null; unansweredCalls?: number; quietSinceMs?: number; quietStage?: NudgeStage; reason?: string | null; setBy?: string | null;
    reply?: string | null; booked?: boolean };
  serviceType: string | null; bedrooms: string | null; bathrooms: string | null; address: string | null;
};
export type FollowUpBoard = {
  generatedAtMs: number;
  /** The two Settings switches (Settings → General): off / preview / on. */
  modes: { texts: FollowUpTextMode; conversations: FollowUpTextMode };
  people: FollowUpPerson[];
  counts: { inFollowUps: number; dueToday: number; cameBack: number };
};

// ─── Pure rules (tested on their own) ─────────────────────────────────────────

const dayKey = (ms: number) => { const w = easternWallTime(ms); return w.year * 10_000 + w.month * 100 + w.day; };

/** Which column a time goes in (New York days). Null (Text 1 waiting on a call) counts as later today. */
export function followUpColumn(atMs: number | null, now: number): Exclude<FollowUpColumn, "back"> {
  if (atMs === null) return "today";
  if (atMs - now <= HOUR) return "hour";
  if (dayKey(atMs) === dayKey(now)) return "today";
  if (dayKey(atMs) === dayKey(easternDayAt(now, 1, 12))) return "tomorrow";
  return "later";
}

const TEXT_LABEL: Record<FollowUpStep, string> = { t1: "Text 1 · just tried calling", t2: "Text 2 · check-in", offer: "Offer text · $20 off", last: "Last text" };
const TEXT_NEXT: Record<FollowUpStep, string> = { t1: "Text 1 of 4", t2: "Text 2 of 4", offer: "Offer text · 3 of 4", last: "Last text · 4 of 4" };
const NUDGE_LABEL: Record<NudgeStep, string> = { c1: "Follow-up 1 of 3", c2: "Follow-up 2 of 3", c3: "Follow-up 3 of 3" };
/** How a step that already has a row is shown. */
export function rowWords(status: string, reason: string | null): { state: FollowUpStepState; note: string } {
  switch (status) {
    case "sent": return { state: "done", note: "Sent" };
    case "sending": return { state: "done", note: "Sending" };
    case "preview": return { state: "done", note: "Preview only · not sent" };
    case "held": return { state: "done", note: "Held · not a test number" };
    case "staff": case "preview_staff": return { state: "done", note: "Handed to staff" };
    case "waiting": case "preview_wait": return { state: "done", note: "They'll reach out · one check-in later" };
    case "stopped": case "preview_stop": return { state: "skipped", note: "Not needed" };
    case "failed": return { state: "skipped", note: "Didn't go out" };
    default: return { state: "skipped", note: reason === "too_late" ? "Skipped · too late" : "Skipped" };
  }
}

type TextLead = LeadSessionFacts & { createdAtMs: number };

/** Madison's 4 texts: the next one for a lead that hasn't replied, or null when the plan is over or stopped. */
export function nextTextFor(input: {
  lead: TextLead; key: string; planStartMs: number; rows: Array<{ step: FollowUpStep; status: string; at: number; reason?: string | null }>;
  attempts: LeadCallAttempt[]; facts: { isBooked: boolean; isLost: boolean; optedOut: boolean; messages: LeadTextFacts["messages"] }; lastAutoTextAtMs: number | null;
}, now: number): Omit<FollowUpPerson, "key" | "sessionId" | "name" | "phone" | "source" | "serviceType" | "bedrooms" | "bathrooms" | "address"> | null {
  const { lead, key, planStartMs } = input;
  const done = new Set(input.rows.map(row => row.step));
  const facts: LeadTextFacts = {
    phoneKey: key, planStartMs, doneSteps: done, attempts: input.attempts, isBooked: input.facts.isBooked || lead.isBooked, isLost: input.facts.isLost,
    optedOut: input.facts.optedOut || lead.optedOut, messages: input.facts.messages, lastAutoTextAtMs: input.lastAutoTextAtMs,
  };
  if (stopReason(facts, now)) return null;
  const variant = offerVariant(key);
  const since = planStartMs - MINUTE;
  const unanswered = input.attempts.filter(a => a.direction === "outgoing" && a.startedAtMs >= since && !attemptTalked(a, now) && a.outcome !== "pending" && a.outcome !== "office_missed");
  const firstUnanswered = unanswered.map(a => a.startedAtMs).sort((a, b) => a - b)[0] ?? null;
  // Steps whose time has run out are skipped by the job; the next one after them is what goes out.
  const willSkip = new Set<FollowUpStep>();
  let next: FollowUpStep | null = null;
  for (const step of FOLLOW_UP_STEPS) {
    if (done.has(step)) continue;
    if (now >= stepWindowEndsAt(step, planStartMs, variant)) { willSkip.add(step); continue; }
    next = step;
    break;
  }
  if (!next) return null;
  const plannedAt = stepPlannedAt(next, planStartMs, variant, firstUnanswered);
  let nextAtMs: number | null = plannedAt, hold: string | null = null;
  if (plannedAt === null) hold = "after an unanswered call";
  else if (plannedAt <= now) {
    const decision = decideFollowUpText({ ...facts, doneSteps: new Set(Array.from(done).concat(Array.from(willSkip))) }, now);
    if (decision.action === "send") nextAtMs = now;
    else if (decision.action === "skip") return null;
    else if (decision.reason === "office_closed") { nextAtMs = nextOfficeTime(now); hold = "office hours"; }
    else if (decision.reason === "after_noon" || decision.reason === "one_per_day") { nextAtMs = nextOfficeTime(easternDayAt(now, 1, 8, 0)); hold = decision.reason === "one_per_day" ? "one text a day" : "goes out in the morning"; }
    else if (decision.reason === "recent_text") {
      const lastOurs = Math.max(...facts.messages.filter(m => m.from === "us").map(m => m.atMs));
      nextAtMs = nextOfficeTime(lastOurs + RECENT_TEXT_GAP_MS); hold = "we just texted them";
    }
  }
  const steps: FollowUpBoardStep[] = FOLLOW_UP_STEPS.map(step => {
    const row = input.rows.find(r => r.step === step);
    if (row) { const words = rowWords(row.status, row.reason ?? null); return { label: TEXT_LABEL[step], state: words.state, atMs: row.at, note: words.note }; }
    if (willSkip.has(step)) return { label: TEXT_LABEL[step], state: "skipped", atMs: null, note: step === "t1" ? "Skipped · no unanswered call" : "Skipped · too late" };
    if (step === next) return { label: TEXT_LABEL[step], state: "next", atMs: nextAtMs, note: hold };
    return { label: TEXT_LABEL[step], state: "later", atMs: stepPlannedAt(step, planStartMs, variant, firstUnanswered), note: step === "t1" ? "after an unanswered call" : null };
  });
  return {
    plan: "never", column: followUpColumn(nextAtMs, now), nextLabel: TEXT_NEXT[next], nextAtMs, hold,
    nextBody: followUpTextBody(next, { firstName: leadFirstName(lead.leadName), service: serviceWords(lead.serviceType) }), steps,
    detail: { receivedAtMs: lead.createdAtMs, unansweredCalls: unanswered.length },
  };
}

/** The AI follow-ups after a conversation went quiet: the next one, or null when there is none. */
export function nextNudgeFor(input: {
  lead: TextLead; messages: Parameters<typeof decideNudge>[0]["messages"]; isBooked: boolean; isLost: boolean; optedOut: boolean; openFollowUp: boolean;
  rows: Parameters<typeof decideNudge>[0]["rows"]; sinceMs: number;
}, now: number): Omit<FollowUpPerson, "key" | "sessionId" | "name" | "phone" | "source" | "serviceType" | "bedrooms" | "bathrooms" | "address"> | null {
  const decision = decideNudge({ ...input, paused: false }, now);
  if (decision.action === "none") return null;
  const anchorMs = decision.anchorMs;
  const stage = nudgeStage(input.messages);
  const silenceRows = input.rows.filter(row => row.planStartMs === anchorMs && (NUDGE_STEPS as readonly string[]).includes(row.step));
  const reachOut = silenceRows.find(row => row.reason === "customer_will_reach_out");
  const plannedOf = (step: NudgeStep) => reachOut ? nextSendTime(Math.max(stepTimes(step, stage, anchorMs).plannedAt, reachOut.at + REACH_OUT_WAIT_MS)) : stepTimes(step, stage, anchorMs).plannedAt;
  let step: NudgeStep = decision.step, nextAtMs: number, hold: string | null = null;
  const skipped = new Set<NudgeStep>();
  if (decision.action === "skip") {
    if (decision.reason === "30_day_limit" || decision.reason === "follow_up_set") return null;
    skipped.add(step);
    const later = NUDGE_STEPS.find(s => s > step && !silenceRows.some(row => row.step === s));
    if (!later) return null;
    step = later;
    nextAtMs = plannedOf(step);
  } else if (decision.action === "write") nextAtMs = now;
  else if (decision.reason === "quiet_hours") { nextAtMs = nextSendTime(now); hold = "texts go out 9 AM–8 PM"; }
  else if (decision.reason === "recent_text") {
    const lastOurs = Math.max(...input.messages.filter(m => m.from === "us").map(m => m.atMs));
    nextAtMs = nextSendTime(lastOurs + MIN_GAP_AFTER_OUR_TEXT_MS); hold = "we just texted them";
  } else if (decision.reason === "one_per_day") { nextAtMs = nextSendTime(easternDayAt(now, 1, 9, 0)); hold = "one text a day"; }
  else nextAtMs = plannedOf(step);
  // Like the job: a step whose send time falls after its window closes is skipped (a silence that starts late in the
  // evening: follow-up 1 would land after its 6-hour window, so the job skips it and follow-up 2 goes out the next day).
  const windowEndOf = (s: NudgeStep) => reachOut ? plannedOf(s) + DAY : stepTimes(s, stage, anchorMs).windowEnd;
  while (decision.action !== "write" && nextAtMs >= windowEndOf(step)) {
    skipped.add(step);
    const later = NUDGE_STEPS.find(s => s > step && !silenceRows.some(row => row.step === s));
    if (!later) return null;
    step = later;
    nextAtMs = Math.max(plannedOf(step), nextAtMs);
    hold = null;
  }
  const steps: FollowUpBoardStep[] = NUDGE_STEPS.map(s => {
    const row = silenceRows.find(r => r.step === s);
    if (row) { const words = rowWords(row.status, row.reason); return { label: NUDGE_LABEL[s].replace(" of 3", ""), state: words.state, atMs: row.at, note: words.note }; }
    if (skipped.has(s)) return { label: NUDGE_LABEL[s].replace(" of 3", ""), state: "skipped", atMs: null, note: "Skipped · too late" };
    if (s === step) return { label: NUDGE_LABEL[s].replace(" of 3", ""), state: "next", atMs: nextAtMs, note: hold };
    if (reachOut || s < step) return { label: NUDGE_LABEL[s].replace(" of 3", ""), state: "skipped", atMs: null, note: "Not used" };
    return { label: NUDGE_LABEL[s].replace(" of 3", ""), state: "later", atMs: plannedOf(s), note: null };
  });
  return {
    plan: "quiet", column: followUpColumn(nextAtMs, now), nextLabel: NUDGE_LABEL[step], nextAtMs, hold, nextBody: null, steps,
    detail: { receivedAtMs: input.lead.createdAtMs, quietSinceMs: anchorMs, quietStage: stage },
  };
}

/** One line per phone: came back first, then a follow-up date, then whichever automatic follow-up goes out first. */
export function mergeFollowUps(people: FollowUpPerson[], now: number): FollowUpPerson[] {
  const rank = (p: FollowUpPerson) => p.column === "back" ? 0 : p.plan === "date" ? 1 : 2;
  const at = (p: FollowUpPerson) => p.nextAtMs ?? now + 30 * MINUTE;
  const byPhone = new Map<string, FollowUpPerson>();
  for (const person of people) {
    const kept = byPhone.get(person.phone);
    if (!kept || rank(person) < rank(kept) || (rank(person) === rank(kept) && at(person) < at(kept))) byPhone.set(person.phone, person);
  }
  return Array.from(byPhone.values()).sort((a, b) =>
    a.column === "back" && b.column === "back" ? (b.nextAtMs ?? 0) - (a.nextAtMs ?? 0) : at(a) - at(b));
}

export function summarizeFollowUps(people: FollowUpPerson[], modes: FollowUpBoard["modes"], now: number): FollowUpBoard {
  const active = people.filter(p => p.column !== "back");
  return {
    generatedAtMs: now, modes, people,
    counts: { inFollowUps: active.length, dueToday: active.filter(p => p.column === "hour" || p.column === "today").length, cameBack: people.length - active.length },
  };
}

// ─── Reading ──────────────────────────────────────────────────────────────────

const personBase = (lead: LeadSessionFacts, key: string) => ({
  key: `${key}:${lead.id}`, sessionId: lead.id, name: lead.leadName?.trim() || "Lead", phone: key, source: pipelineSource({ leadSource: lead.leadSource }),
  serviceType: lead.serviceType, bedrooms: lead.bedrooms, bathrooms: lead.bathrooms, address: lead.address,
});

async function neverReplied(db: Executor, now: number, settings: { mode: FollowUpTextMode; sinceMs: number | null }): Promise<FollowUpPerson[]> {
  const switchedAt = settings.mode !== "off" && settings.sinceMs !== null ? settings.sinceMs : null;
  const sinceMs = Math.max(switchedAt ?? 0, now - LOOKBACK_MS);
  const leads = (await findUnlistedLeads(db, { sinceMs, excludeSessionIds: [], excludePhones: [], limit: 300 }))
    .filter((lead): lead is TextLead => lead.createdAtMs !== null && lead.createdAtMs >= (switchedAt ?? sinceMs))
    .filter(lead => isTextableLeadPhone(lead.leadPhone));
  if (!leads.length) return [];
  const keys = leads.map(lead => leadPhoneKey(lead.leadPhone)!);
  const [rows, calls] = await Promise.all([readTextRows(db, keys), listLeadCalls(db, { phones: keys, sessionIds: [], sinceMs: sinceMs - DAY }, now)]);
  // The same plan start as the job: a second conversation from the phone never starts the texts over. Bookings count
  // from the plan start, exactly as the job reads them (owner, 2026-12-25).
  const planStartOf = (lead: TextLead, key: string) =>
    Math.min(lead.createdAtMs, ...rows.filter(row => row.leadPhone === key && row.planStartMs >= now - LOOKBACK_MS && FOLLOW_UP_STEPS.includes(row.step)).map(row => row.planStartMs));
  const phoneFacts = await readTextPhoneFacts(db, keys, sinceMs - DAY, new Map(leads.map(lead => [leadPhoneKey(lead.leadPhone)!, planStartOf(lead, leadPhoneKey(lead.leadPhone)!)] as [string, number])));
  const people: FollowUpPerson[] = [];
  for (const lead of leads) {
    const key = leadPhoneKey(lead.leadPhone)!;
    const own = rows.filter(row => row.leadPhone === key);
    const planStartMs = planStartOf(lead, key);
    const autoTimes = own.filter(row => ["sent", "sending", "preview", "held"].includes(row.status)).map(row => row.at);
    const next = nextTextFor({
      lead, key, planStartMs, rows: own.filter(row => row.planStartMs === planStartMs), attempts: calls.filter(call => call.leadPhone === key),
      facts: phoneFacts.get(key)!, lastAutoTextAtMs: autoTimes.length ? Math.max(...autoTimes) : null,
    }, now);
    if (next) people.push({ ...personBase(lead, key), ...next });
  }
  return people;
}

async function wentQuiet(db: Executor, now: number, settings: { mode: FollowUpTextMode; sinceMs: number | null }): Promise<FollowUpPerson[]> {
  const sinceMs = settings.mode !== "off" && settings.sinceMs !== null ? settings.sinceMs : now - MAX_SILENCE_AGE_MS;
  const leads = (await findUnlistedLeads(db, { sinceMs: now - LEAD_LOOKBACK_MS, excludeSessionIds: [], excludePhones: [], limit: 300 }))
    .filter((lead): lead is TextLead => lead.createdAtMs !== null)
    .filter(lead => isTextableLeadPhone(lead.leadPhone) && !lead.isBooked && !lead.optedOut);
  if (!leads.length) return [];
  const facts = await readNudgePhoneFacts(db, leads, sinceMs);
  const active = leads.filter(lead => facts.get(leadPhoneKey(lead.leadPhone)!)!.histories.length > 0);
  if (!active.length) return [];
  const keys = active.map(lead => leadPhoneKey(lead.leadPhone)!);
  const [rows, followUps] = await Promise.all([readNudgeRows(db, keys), listOpenLeadFollowUps(db, { phones: keys, sessionIds: active.map(lead => lead.id) }, now)]);
  const people: FollowUpPerson[] = [];
  for (const lead of active) {
    const key = leadPhoneKey(lead.leadPhone)!;
    const phoneFacts = facts.get(key)!;
    const next = nextNudgeFor({
      lead, messages: threadMessages(phoneFacts.histories).filter(m => m.atMs >= lead.createdAtMs - BEFORE_LEAD_MS),
      isBooked: phoneFacts.isBooked, isLost: phoneFacts.isLost || !!lead.lostReason || lead.stage === "LOST" || lead.stage === "NOT_INTERESTED",
      optedOut: phoneFacts.optedOut, openFollowUp: followUps.some(item => item.leadPhone === key || item.sessionId === lead.id),
      rows: rows.filter(row => row.leadPhone === key), sinceMs,
    }, now);
    if (next) people.push({ ...personBase(lead, key), ...next });
  }
  return people;
}

async function followUpDates(db: Executor, now: number): Promise<FollowUpPerson[]> {
  const open = await listAllOpenLeadFollowUps(db, 200, now);
  if (!open.length) return [];
  const sessions = await readLeadSessions(db, {
    sessionIds: open.map(item => item.sessionId).filter((id): id is number => id !== null),
    phones: open.filter(item => item.sessionId === null).map(item => item.leadPhone),
  });
  // Booked anywhere (another conversation, LeadFlow, Launch27, the booking records) since that lead came in takes them
  // off (owner, 2026-12-25).
  const starts = new Map<string, number>();
  for (const item of open) {
    const key = leadPhoneKey(item.leadPhone);
    const lead = (item.sessionId !== null ? sessions.byId.get(item.sessionId) : undefined) ?? (key ? sessions.byPhone.get(key) : undefined);
    if (key && typeof lead?.createdAtMs === "number") starts.set(key, Math.min(starts.get(key) ?? Infinity, lead.createdAtMs));
  }
  const booked = await readBookedSince(db, starts);
  const people: FollowUpPerson[] = [];
  const seen = new Set<string>();
  for (const item of open) { // newest first: an older open one for the same phone is left out
    const key = leadPhoneKey(item.leadPhone);
    const lead = (item.sessionId !== null ? sessions.byId.get(item.sessionId) : undefined) ?? (key ? sessions.byPhone.get(key) : undefined);
    if (!key || !lead || seen.has(key) || lead.isBooked || lead.optedOut || booked.has(key)) continue;
    seen.add(key);
    const due = item.dueAtMs <= now;
    people.push({
      ...personBase(lead, key), plan: "date", column: followUpColumn(Math.max(item.dueAtMs, now), now), nextLabel: due ? "Follow-up due" : "Follow-up date",
      nextAtMs: item.dueAtMs, hold: due ? "on the lead card for staff" : null, nextBody: null,
      steps: [
        { label: item.byName ? `Saved by ${item.byName}` : "Saved", state: "done", atMs: item.setAtMs, note: item.reason },
        { label: "Staff follow up", state: "next", atMs: item.dueAtMs, note: "Shows on the lead card · nothing is texted automatically" },
      ],
      detail: { receivedAtMs: lead.createdAtMs, reason: item.reason, setBy: item.byName },
    });
  }
  return people;
}

async function cameBack(db: Executor, now: number): Promise<FollowUpPerson[]> {
  const sent = rowsOf(await db.execute(sql`SELECT leadPhone, sessionId, step, planStartMs, sentAtMs FROM lead_followup_texts
    WHERE status = 'sent' AND sentAtMs >= ${now - SENT_LOOKBACK_MS} ORDER BY sentAtMs ASC LIMIT 2000`))
    .map(row => ({ leadPhone: String(row.leadPhone), sessionId: row.sessionId == null ? null : Number(row.sessionId), step: String(row.step), sentAtMs: Number(row.sentAtMs), planStartMs: Number(row.planStartMs) }));
  if (!sent.length) return [];
  const keys = Array.from(new Set(sent.map(row => row.leadPhone)));
  // Bookings count from that phone's plan start, as in the texts job (owner, 2026-12-25).
  const planStarts = new Map<string, number>();
  for (const row of sent) if (Number.isFinite(row.planStartMs)) planStarts.set(row.leadPhone, Math.min(planStarts.get(row.leadPhone) ?? Infinity, row.planStartMs));
  const [facts, sessions] = await Promise.all([
    readTextPhoneFacts(db, keys, now - SENT_LOOKBACK_MS - DAY, planStarts),
    readLeadSessions(db, { sessionIds: sent.map(row => row.sessionId).filter((id): id is number => id !== null), phones: keys }),
  ]);
  const people: FollowUpPerson[] = [];
  for (const key of keys) {
    const ours = sent.filter(row => row.leadPhone === key);
    const reply = (facts.get(key)?.messages ?? [])
      .filter(m => m.from === "customer" && m.atMs > ours[0].sentAtMs && m.atMs >= now - CAME_BACK_MS && m.text.trim() && !isThumbtackRelayNotice(m.text))
      .sort((a, b) => b.atMs - a.atMs)[0];
    const sessionId = ours[ours.length - 1].sessionId;
    const lead = (sessionId !== null ? sessions.byId.get(sessionId) : undefined) ?? sessions.byPhone.get(key);
    if (!reply || !lead) continue;
    const booked = Boolean(facts.get(key)?.isBooked || lead.isBooked);
    const label = (step: string) => (FOLLOW_UP_STEPS as readonly string[]).includes(step) ? TEXT_LABEL[step as FollowUpStep] : NUDGE_LABEL[step as NudgeStep]?.replace(" of 3", "") ?? "Follow-up";
    people.push({
      ...personBase(lead, key), plan: (FOLLOW_UP_STEPS as readonly string[]).includes(ours[0].step) ? "never" : "quiet", column: "back",
      nextLabel: booked ? "Booked" : "Replied", nextAtMs: reply.atMs, hold: null, nextBody: null,
      steps: [...ours.map(row => ({ label: label(row.step), state: "done" as const, atMs: row.sentAtMs, note: "Sent" })),
        { label: booked ? "They replied and booked · follow-ups stopped" : "They replied · follow-ups stopped", state: "done", atMs: reply.atMs, note: null }],
      detail: { receivedAtMs: lead.createdAtMs, reply: reply.text.slice(0, 280), booked },
    });
  }
  return people;
}

/** Everything the card shows, read now. Reads only. */
export async function readFollowUpBoard(db: Executor, now = Date.now()): Promise<FollowUpBoard> {
  const [textSettings, nudgeSettings] = await Promise.all([readFollowUpTextSettings(db), readNudgeSettings(db)]);
  const [never, quiet, dates, back] = await Promise.all([neverReplied(db, now, textSettings), wentQuiet(db, now, nudgeSettings), followUpDates(db, now), cameBack(db, now)]);
  return summarizeFollowUps(mergeFollowUps([...back, ...dates, ...quiet, ...never], now), { texts: textSettings.mode, conversations: nudgeSettings.mode }, now);
}

const PLAN_WORDS: Record<FollowUpPlan, string> = { never: "Never replied (Madison's 4 texts)", quiet: "Went quiet (AI follow-ups)", date: "Follow-up date (staff)" };

/** What Maya is told (the card shows the rest). */
export function followUpsForMaya(board: FollowUpBoard) {
  const firstName = (name: string) => name.trim().split(/\s+/)[0] || "(no name)";
  const time = (ms: number | null) => ms === null ? "after an unanswered call"
    : new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", hour: "numeric", minute: "2-digit" }).format(new Date(ms));
  const modeWords = (mode: FollowUpTextMode) => mode === "on" ? "on" : mode === "preview" ? "preview (nothing is sent)" : "off (nothing is sent)";
  return {
    inFollowUps: board.counts.inFollowUps, dueToday: board.counts.dueToday, cameBackLast24h: board.counts.cameBack,
    switches: { "Never replied texts": modeWords(board.modes.texts), "Went-quiet follow-ups": modeWords(board.modes.conversations) },
    // Owner, 2026-12-27: "Remove the caps that hide data" — every row: everyone coming up, not the first 25.
    next: board.people.filter(p => p.column !== "back").map(p => ({ name: firstName(p.name), plan: PLAN_WORDS[p.plan], next: p.nextLabel, at: time(p.nextAtMs) })),
    cameBack: board.people.filter(p => p.column === "back").map(p => ({ name: firstName(p.name), what: p.nextLabel })),
    note: "Read-only. With a switch off, the list is who WOULD be texted. Follow-up dates are for staff and are not texted automatically. Past customers are not included.",
  };
}
