/**
 * Cards with a clear rule (AI cost change 6, owner-approved 2026-12-29: "Build steps 6 and 7"). Some cards have one right answer
 * that is already in the records: a Gmail sign-in that expired, a Launch27 change LeadFlow doesn't show yet, a team that has
 * arrived. For those, LeadFlow writes the answer itself, in the AI teammate's thread message, instead of paying for an AI turn.
 *
 * - The switch (Settings) is off at first. While it is off, the AI works every card exactly as before, and what LeadFlow would
 *   have said is saved beside the AI's own result (on the teammate's message), so the two can be compared on real cards.
 * - Anything that isn't clear returns null and goes to the AI, switch on or off: a missing record, a change for today, a late
 *   ETA, a new Launch27 booking, a team that hasn't answered.
 * - It only reads. It never texts, calls, emails, charges, closes a card or changes a booking.
 */
import { and, asc, desc, eq, gte, inArray, like, lt, sql } from "drizzle-orm";
import { appSettings, leadflowJobs, opsChatMessages } from "../../drizzle/schema";
import { readBoardCardState } from "../../shared/boardCardState";
import { ARRIVAL_CARDS, arrivalProof, clockOf, dayOf, isActiveVisit } from "../selfClosingRules";
import type { ChatRow } from "./chat";
import { timersFromMetadata } from "./timers";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export const CARD_RULES_SETTING = "cardRulesWithoutAi";
/** On only when someone turned it on; unreadable or missing means off (the AI works the card). */
export async function cardRulesOn(db: Db): Promise<boolean> {
  try {
    const rows = await db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, CARD_RULES_SETTING)).limit(1);
    return Array.isArray(rows) && rows[0]?.value === "true";
  } catch { return false; }
}
export async function setCardRules(db: Db, enabled: boolean): Promise<void> {
  const value = enabled ? "true" : "false";
  await db.insert(appSettings).values({ key: CARD_RULES_SETTING, value, label: "Cards with a clear rule answered without AI",
    description: "On: LeadFlow answers cards that have one clear answer itself. Off: the AI teammates answer every card.", fieldType: "toggle" })
    .onDuplicateKeyUpdate({ set: { value } });
}

export type RuleState = "handled" | "checked" | "needs_you";
/** What LeadFlow would say: which rule, how the card ends, the message, and the short line on the card. */
export type RuleAnswer = { rule: string; state: RuleState; text: string; summary: string };
type RuleCard = Pick<ChatRow, "id" | "quickAction" | "metadata" | "createdAt" | "cleanerJobId" | "threadParentId">;

const answer = (rule: string, state: RuleState, text: string, summary = text): RuleAnswer => ({ rule, state, text, summary: summary.slice(0, 300) });
function parse(metadata: string | null | undefined): Record<string, any> {
  try { const value = JSON.parse(metadata ?? "{}"); return value && typeof value === "object" && !Array.isArray(value) ? value : {}; } catch { return {}; }
}
const words = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const at = (value: Date | string | number) => new Date(value).getTime();

// ── System cards: one plain line on what broke and what a person needs to do ────────────────────────────────────────
export function systemAnswer(kind: string, meta: Record<string, any>): RuleAnswer | null {
  if (kind === "gmail_reauth_required") return answer("gmail_signin", "needs_you",
    "Gmail is signed out, so new emails aren't coming into LeadFlow. Someone with the Gmail login needs to open the two links on this card, in order: sign in again, then turn the inbox alerts back on.",
    "Sign in to Gmail again with the two links on this card.");
  if (kind === "cron_failure" && meta.cronName === "gmail-watch-renew") return answer("gmail_alerts", "needs_you",
    "LeadFlow couldn't renew the Gmail inbox alerts, so new emails may stop showing up. Someone needs to open the link on this card to renew them.",
    "Renew the Gmail inbox alerts with the link on this card.");
  if (kind === "gmail_watch_expiring") {
    const hours = Number(meta.hoursRemaining);
    if (meta.hoursRemaining == null || !Number.isFinite(hours) || hours <= 0) return answer("gmail_alerts", "needs_you",
      "The Gmail inbox alerts are off, so new emails may not show up. Someone needs to open the link on this card to turn them back on.",
      "Turn the Gmail inbox alerts back on with the link on this card.");
    // Renewed twice a day: with less than that left, a person should not wait for it.
    if (hours < 13) return null;
    return answer("gmail_alerts", "checked", `The Gmail inbox alerts end in about ${Math.round(hours)} hours. LeadFlow renews them by itself at 6 AM and 6 PM, so there's nothing to do now. If emails stop coming in before that, open the link on this card.`,
      "LeadFlow renews the Gmail inbox alerts by itself at 6 AM and 6 PM.");
  }
  if (kind === "sync_mismatch") {
    const missing = Array.isArray(meta.missingJobs) ? meta.missingJobs as Array<{ id?: unknown; name?: unknown }> : [];
    if (!missing.length || !/^\d{4}-\d{2}-\d{2}$/.test(words(meta.date))) return null;
    const day = new Date(`${meta.date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
    const names = missing.map((job) => words(job?.name) || `booking #${String(job?.id ?? "?")}`);
    const one = missing.length === 1;
    return answer("sync", "needs_you",
      `${missing.length} cleaning${one ? "" : "s"} on ${day} ${one ? "is" : "are"} in Launch27 but not in LeadFlow: ${names.join(", ")}. Someone needs to run that day's sync again, and add ${one ? "it" : "them"} by hand if ${one ? "it's" : "they're"} still missing.`,
      `${missing.length} cleaning${one ? "" : "s"} missing in LeadFlow on ${day}: run the sync again.`);
  }
  return null;
}

// ── A change made in Launch27: does LeadFlow show it, and if not, exactly what is different ─────────────────────────
type Visit = { id: number; date: string; time: string | null; launch27BookingId: number | null };
export async function launch27Answer(db: Db, meta: Record<string, any>, nowMs: number): Promise<RuleAnswer | null> {
  const { from, to } = meta as { from: { date: string; time: string | null } | null; to: { date: string; time: string | null } | null };
  const days = [from?.date, to?.date].filter((date): date is string => Boolean(date));
  // A new booking by someone not in LeadFlow, or a change that touches today, needs someone to think about it.
  if (meta.resolution || !(Number(meta.bookingId) > 0) || !days.length || days.some((date) => date <= dayOf(nowMs))) return null;
  const { changeCardText, dayLabel, leadflowVisitFor, timeLabel } = await import("../launch27ChangeWatch");
  const { operationalBookingLocalTime } = await import("../bookingRescheduleService");
  const rows = await db.select({ id: leadflowJobs.id, date: leadflowJobs.jobDate, serviceDateTime: leadflowJobs.serviceDateTime, status: leadflowJobs.bookingStatus,
    launch27BookingId: leadflowJobs.launch27BookingId }).from(leadflowJobs).where(and(eq(leadflowJobs.bookingId, Number(meta.bookingId)), gte(leadflowJobs.jobDate, dayOf(nowMs))));
  const all = (Array.isArray(rows) ? rows : []) as Array<{ id: number; date: string; serviceDateTime: string | null; status: string | null; launch27BookingId: number | null }>;
  const visits: Visit[] = all.filter((row) => isActiveVisit(row.status)).map((row) => ({ id: row.id, date: row.date, launch27BookingId: row.launch27BookingId,
    time: operationalBookingLocalTime(row.serviceDateTime ?? null, "America/New_York") }));
  const name = words(meta.customerName) || "This customer";
  const when = (visit: { date: string; time: string | null }) => `${dayLabel(visit.date)}${visit.time ? ` at ${timeLabel(visit.time)}` : ""}`;
  const matches = (visit: { date: string; time: string | null }) => answer("launch27_change", "handled", `LeadFlow already shows this: ${name}'s cleaning is on ${when(visit)} in both.`, "LeadFlow and Launch27 already match.");
  const differs = (text: string, next: string) => answer("launch27_change", "needs_you", `${text} ${next}`, text);
  const buttons = "Use the buttons on this card to update LeadFlow, or tap Got it if it's right as it is.";

  if (meta.kind === "moved" && from && to) {
    const there = visits.filter((visit) => visit.date === to.date);
    const old = from.date !== to.date && visits.some((visit) => visit.date === from.date);
    if (there.length && old) return differs(`${name} moved a cleaning in Launch27 from ${when(from)} to ${when(to)}. LeadFlow has a cleaning on both days.`, buttons);
    const same = there.find((visit) => visit.time === to.time);
    if (same) return matches(same);
    if (there.length) return there[0].time && to.time ? differs(`${name}'s cleaning on ${dayLabel(to.date)} is at ${timeLabel(to.time)} in Launch27 and at ${timeLabel(there[0].time)} in LeadFlow.`, buttons) : null;
    return differs(changeCardText({ kind: "moved", bookingId: Number(meta.bookingId), launch27Key: String(meta.launch27Key), from, to }, name,
      leadflowVisitFor({ kind: "moved", bookingId: Number(meta.bookingId), launch27Key: String(meta.launch27Key), from, to }, visits)), buttons);
  }
  if (meta.kind === "added" && to) {
    const there = visits.find((visit) => visit.date === to.date);
    return there ? matches(there)
      : differs(changeCardText({ kind: "added", bookingId: Number(meta.bookingId), launch27Key: String(meta.launch27Key), at: to }, name, null), "Someone needs to add it to LeadFlow if it should be there, or tap Got it.");
  }
  if (meta.kind === "cancelled" && from) {
    if (visits.some((visit) => visit.date === from.date)) return differs(`${name}'s cleaning on ${when(from)} was cancelled or removed in Launch27. LeadFlow still has it.`, buttons);
    // The visit itself must be cancelled or moved off that day; anything else is for the AI to look into.
    const own = all.find((row) => row.id === meta.leadflowJobId);
    return own && (own.date !== from.date || /cancel|skip/i.test(String(own.status ?? "")))
      ? answer("launch27_change", "handled", `LeadFlow already shows this: ${name}'s cleaning on ${when(from)} is off in both.`, "LeadFlow and Launch27 already match.") : null;
  }
  return null;
}

// ── Same-day cards ──────────────────────────────────────────────────────────────────────────────────────────────────
/** The team's ETA is on time and the customer has been told: nothing is left. A late one is for the AI. */
export function etaAnswer(meta: Record<string, any>): RuleAnswer | null {
  if (meta.resultType !== "success" || meta.clientNotified !== true || !words(meta.etaTimeStr) || !["on_time", "early"].includes(meta.etaStatus)) return null;
  const text = `${words(meta.cleanerName) || "The team"} will be there at ${words(meta.etaTimeStr)}${words(meta.customerName) ? ` for ${words(meta.customerName)}` : ""}, and the customer has been told. Nothing else to do.`;
  return answer("eta_told", "handled", text, `ETA ${words(meta.etaTimeStr)}, customer told.`);
}

/** Another card about the same cleaning, answered in the last half hour and still waiting. */
export const SAME_CLEANING_MS = 30 * 60_000;
async function sameCleaningAnswer(db: Db, card: RuleCard, jobId: number, nowMs: number): Promise<RuleAnswer | null> {
  const earlier = await db.select({ id: opsChatMessages.id, metadata: opsChatMessages.metadata, cardStatus: opsChatMessages.cardStatus }).from(opsChatMessages)
    .where(and(eq(opsChatMessages.cleanerJobId, jobId), inArray(opsChatMessages.quickAction, [...ARRIVAL_CARDS]), lt(opsChatMessages.id, card.id),
      gte(opsChatMessages.createdAt, new Date(nowMs - 3 * 60 * 60_000)))).orderBy(desc(opsChatMessages.id)).limit(1);
  const first = Array.isArray(earlier) ? earlier[0] : null;
  if (!first || (first.cardStatus && first.cardStatus !== "active") || readBoardCardState(first.metadata).doneBy) return null;
  const thread = await db.select({ id: opsChatMessages.id, authorName: opsChatMessages.authorName, metadata: opsChatMessages.metadata }).from(opsChatMessages)
    .where(eq(opsChatMessages.threadParentId, first.id)).orderBy(asc(opsChatMessages.id)) as Array<{ id: number; authorName: string; metadata: string | null }>;
  // Only when the teammate's answer is the last word there: after anything newer (a person, a check that ran), the AI looks again.
  const last = Array.isArray(thread) ? thread[thread.length - 1] : undefined;
  const work = last ? parse(last.metadata).agentFollowThrough as { state?: string; summary?: string; at?: number } | undefined : undefined;
  if (!work || !words(work.summary) || typeof work.at !== "number" || nowMs - work.at > SAME_CLEANING_MS) return null;
  const waiting = timersFromMetadata(last!.metadata).filter((timer) => timer.status === "waiting" && timer.dueAt > nowMs).sort((a, b) => a.dueAt - b.dueAt)[0];
  if (work.state !== "needs_you" && !waiting) return null;
  const summary = words(work.summary), sentence = /[.!?]$/.test(summary) ? summary : `${summary}.`;
  return answer("same_cleaning", work.state === "needs_you" ? "needs_you" : "checked",
    `Same cleaning as the earlier card, and nothing has changed since: ${sentence}${waiting ? ` I'm checking again at ${clockOf(waiting.dueAt, nowMs)}.` : ""}`, `Same as the earlier card: ${sentence}`);
}

export async function sameDayAnswer(db: Db, card: RuleCard, meta: Record<string, any>, nowMs: number): Promise<RuleAnswer | null> {
  const told = card.quickAction === "eta_call_result" ? etaAnswer(meta) : null;
  if (told) return told;
  const jobId = card.cleanerJobId ?? (Number(meta.cleanerJobId) || null);
  if (!jobId) return null;
  const { teamProgress } = await import("../selfClosing");
  const team = (await teamProgress(db, [jobId])).get(jobId);
  const proof = team ? arrivalProof(card.quickAction!, at(card.createdAt), team, nowMs) : null;
  if (proof) return answer("team_there", "handled", `Nothing to do here: ${proof}.`, `${proof[0].toUpperCase()}${proof.slice(1)}.`);
  // The result of a call to the team is news in itself (a late time, no answer), so it never counts as "nothing has changed".
  return card.quickAction === "eta_call_result" ? null : sameCleaningAnswer(db, card, jobId, nowMs);
}

/** LeadFlow's own answer for this card, or null when it needs the AI. Never throws. */
export async function ruleAnswer(db: Db, card: RuleCard, nowMs: number): Promise<RuleAnswer | null> {
  try {
    if (!card.quickAction || card.threadParentId) return null;
    const meta = parse(card.metadata);
    if (card.quickAction === "launch27_change") return await launch27Answer(db, meta, nowMs);
    if ((ARRIVAL_CARDS as readonly string[]).includes(card.quickAction)) return await sameDayAnswer(db, card, meta, nowMs);
    return systemAnswer(card.quickAction, meta);
  } catch (error) {
    console.warn(`[Card rules] card ${card.id} left to the AI:`, error instanceof Error ? error.message : error);
    return null;
  }
}

// ── Side by side (Settings) ─────────────────────────────────────────────────────────────────────────────────────────
export type RuleComparison = { cardId: number; at: number; kind: string; card: string; rule: { state: RuleState; text: string };
  ai: { name: string; state: string; text: string; did: string[] }; same: boolean; dollars: number | null };
/** Not work: how the card ended, and the task paperwork. */
const NOT_WORK = new Set(["finish_card", "claim_task", "complete_task_item", "tick_step", "plan_steps"]);
const RULE_COMPARISON_DAYS = 14;
const rowsOf = (result: any): any[] => (Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : []);

/** Same outcome: both leave it to a person or neither does, and the AI did nothing LeadFlow wouldn't have done. */
export function sameOutcome(rule: RuleState, ai: string, did: readonly string[]): boolean {
  if (did.length || !["handled", "checked", "needs_you"].includes(ai)) return false;
  return (rule === "needs_you") === (ai === "needs_you");
}

export async function ruleComparisons(db: Db, nowMs: number, limit = 40): Promise<{ list: RuleComparison[]; answered: number }> {
  const since = nowMs - RULE_COMPARISON_DAYS * 86_400_000;
  const rows = await db.select({ id: opsChatMessages.id, cardId: opsChatMessages.threadParentId, name: opsChatMessages.authorName, body: opsChatMessages.body, metadata: opsChatMessages.metadata, createdAt: opsChatMessages.createdAt })
    .from(opsChatMessages).where(and(like(opsChatMessages.activeDedupKey, "follow:%"), gte(opsChatMessages.createdAt, new Date(since)), like(opsChatMessages.metadata, "%\"cardRule\"%")))
    .orderBy(desc(opsChatMessages.id)).limit(500) as Array<{ id: number; cardId: number | null; name: string; body: string; metadata: string | null; createdAt: Date }>;
  const read = rows.map((row) => ({ row, meta: parse(row.metadata), work: parse(row.metadata).agentFollowThrough ?? {} }));
  const answered = read.filter(({ work }) => work.cardRule?.answered === true).length;
  const compared = read.filter(({ row, work }) => row.cardId && work.cardRule && work.cardRule.answered !== true).slice(0, limit);
  if (!compared.length) return { list: [], answered };
  const ids = compared.map(({ row }) => Number(row.cardId));
  const cards = new Map((await db.select({ id: opsChatMessages.id, kind: opsChatMessages.quickAction, body: opsChatMessages.body }).from(opsChatMessages)
    .where(inArray(opsChatMessages.id, ids)) as Array<{ id: number; kind: string | null; body: string }>).map((card) => [Number(card.id), card]));
  const spent = new Map<number, number>();
  try {
    // Sonnet 5.6 prices of 2026-12-29 per million: $2 new, $0.10 reused, $2.50 saved for reuse, $10 written.
    for (const row of rowsOf(await db.execute(sql`SELECT refId, SUM(inputFresh * 2 + inputReused * 0.1 + inputCached * 2.5 + outputWritten * 10) / 1000000 AS usd FROM ai_usage
      WHERE createdAtMs >= ${since} AND source = 'card' AND refId IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)}) GROUP BY refId`))) spent.set(Number(row.refId), Number(row.usd));
  } catch { /* the cost is only shown when it can be read */ }
  return { answered, list: compared.map(({ row, meta, work }) => {
    const did = (Array.isArray(meta.mayaActions) ? meta.mayaActions as Array<{ tool?: string; summary?: string }> : [])
      .filter((action) => action?.tool && !NOT_WORK.has(action.tool)).map((action) => words(action.summary) || String(action.tool));
    const card = cards.get(Number(row.cardId));
    return { cardId: Number(row.cardId), at: at(row.createdAt), kind: card?.kind ?? "", card: (card?.body ?? "").slice(0, 400), rule: { state: work.cardRule.state, text: words(work.cardRule.text) },
      ai: { name: row.name, state: String(work.state ?? ""), text: row.body.slice(0, 1000), did }, same: sameOutcome(work.cardRule.state, String(work.state ?? ""), did), dollars: spent.get(Number(row.cardId)) ?? null };
  }) };
}
