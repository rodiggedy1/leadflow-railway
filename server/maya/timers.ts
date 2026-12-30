/**
 * Timers the AI teammates set for themselves (owner-approved 2026-12-20): "need for agents to be able to set a timer for
 * themselves so i can say 'if you don't hear a response in 5 minutes call the person'".
 *
 * - The timer lives on the teammate's own reply (its metadata, agentTimers), like a plan (./plans). No new table.
 * - Under the reply it shows when they will check, with a Cancel button.
 * - When it is due the teammate is woken with what they were asked to check and do (./chat continueAfterCall, the same
 *   wake-up as after a call). They look for themselves and decide (their own judgment, no fixed rule), then post what they
 *   did, or why nothing more is needed.
 * - Two ways it fires, whichever comes first: an in-app timer on the server that set it, and a check every minute in the
 *   scheduled jobs (production only; it covers a restart). Claiming the timer first means it never runs twice.
 */
import { and, desc, eq, gte, like } from "drizzle-orm";
import { FELIX_PAUSED_NOTE } from "./felixPause";
import { opsChatMessages } from "../../drizzle/schema";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

/** waiting: set, not due yet. checking: the teammate is checking now. done: checked. cancelled: someone pressed Cancel
 * (or asked the teammate to cancel it). failed: the check could not run (the teammate's AI call failed or was off). */
export type AgentTimerStatus = "waiting" | "checking" | "done" | "cancelled" | "failed";
/** requestId: the message that asked for it (the teammate reads that conversation when woken). */
export type AgentTimer = { id: string; dueAt: number; check: string; requester: string; requestId: number; setAt: number; status: AgentTimerStatus;
  note?: string | null; by?: string | null; firedAt?: number | null;
  /** LeadFlow's own check on a card that waits for the customer (./cardDuty): it goes when the card moves on. */
  waitFor?: "customer" | "call";
  /** The card was closed at this time, and opens again when the customer never answered (./followThrough reopenUnanswered). */
  closedAt?: number };

/** How far back the minute check looks for timers still waiting (a timer can be set up to this far ahead). */
export const AGENT_TIMER_MAX_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const STATUSES: AgentTimerStatus[] = ["waiting", "checking", "done", "cancelled", "failed"];
/** setTimeout's own limit (about 24.8 days): later timers are left to the minute check. */
const MAX_IN_APP_DELAY_MS = 2_147_483_647;

export function newTimer(input: { dueAt: number; check: string; requester: string; requestId: number; setAt: number; sequence: number }): AgentTimer {
  return { id: `t${input.setAt.toString(36)}${input.sequence}`, dueAt: input.dueAt, check: input.check.trim().slice(0, 600), requester: input.requester.trim(),
    requestId: input.requestId, setAt: input.setAt, status: "waiting" };
}

/** The timers on a message (none when its metadata has none or can't be read). */
export function timersFromMetadata(metadata: string | null | undefined): AgentTimer[] {
  if (!metadata) return [];
  try {
    const raw = (JSON.parse(metadata) as { agentTimers?: unknown }).agentTimers;
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((item): AgentTimer[] => {
      const timer = item as Partial<AgentTimer>;
      if (!timer || typeof timer.id !== "string" || typeof timer.dueAt !== "number" || typeof timer.check !== "string") return [];
      return [{ ...timer, status: STATUSES.includes(timer.status as AgentTimerStatus) ? timer.status : "waiting" } as AgentTimer];
    });
  } catch { return []; }
}

/** The message's metadata with one timer changed (its other metadata kept), or null when that timer isn't there. */
export function withTimerChange(metadata: string | null | undefined, timerId: string, change: Partial<AgentTimer>): string | null {
  let parsed: Record<string, unknown>;
  try { parsed = metadata ? JSON.parse(metadata) as Record<string, unknown> : {}; } catch { return null; }
  const timers = timersFromMetadata(metadata);
  if (!timers.some((timer) => timer.id === timerId)) return null;
  return JSON.stringify({ ...parsed, agentTimers: timers.map((timer) => timer.id === timerId ? { ...timer, ...change } : timer) });
}

export function easternTime(ms: number): string {
  return new Date(ms).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** What the teammate is told when their timer is up. `tell` is given for one set on a card, where the asker may be the card
 * itself: the person to report to, or null when there is nobody. */
export function timerWakeNote(timer: AgentTimer, reply: string | null, tell?: string | null): string {
  if (tell !== undefined && tell !== timer.requester) return [
    `[⏱ Your reminder is up. At ${easternTime(timer.setAt)}, working on this card, you set yourself to check at ${easternTime(timer.dueAt)}: "${timer.check}"]`,
    ...(reply?.trim() ? [`[What you wrote then]\n${reply.trim().slice(0, 1500)}`] : []),
    `Check now for yourself with your lookups (for a customer, their texts and calls with read_customer; this thread) and decide. If it's no longer needed (they answered, it's already done), don't do it. Then say briefly what you found and what you did.${tell ? ` If a person has to do something, tag @${tell}.` : ""}`,
  ].join("\n\n");
  return [
    `[⏱ Your timer is up. At ${easternTime(timer.setAt)} ${timer.requester} asked you to check at ${easternTime(timer.dueAt)}: "${timer.check}"]`,
    ...(reply?.trim() ? [`[What you told them then]\n${reply.trim().slice(0, 1500)}`] : []),
    `Check now for yourself with your lookups (for a customer, their texts and calls with read_customer; this chat) and decide. If it still needs doing, do what ${timer.requester} asked: they asked for it, so you may call or text as they said. If it's no longer needed (they answered, it's already done), don't do it. Then tell @${timer.requester} briefly what you found and what you did.`,
  ].join("\n\n");
}

export type TimerRow = { id: number; channel: string | null; threadParentId: number | null; authorName: string; body: string; metadata: string | null };
const ROW = { id: opsChatMessages.id, channel: opsChatMessages.channel, threadParentId: opsChatMessages.threadParentId,
  authorName: opsChatMessages.authorName, body: opsChatMessages.body, metadata: opsChatMessages.metadata };

async function readTimerRow(db: Db, messageId: number): Promise<TimerRow | null> {
  const rows = await db.select(ROW).from(opsChatMessages).where(and(eq(opsChatMessages.id, messageId), eq(opsChatMessages.authorRole, "agent"))).limit(1);
  return (Array.isArray(rows) ? rows[0] : undefined) as TimerRow | undefined ?? null;
}

function changedRows(result: unknown): number {
  const first = Array.isArray(result) ? result[0] : result;
  return Number((first as { affectedRows?: number })?.affectedRows ?? (result as { rowsAffected?: number })?.rowsAffected ?? 0);
}

/** Changes a message's metadata only if it hasn't changed since it was read; tries again a few times. Saved the way every
 * message here is saved: the searches on it (waiting timers above all) go by that text, so never JSON_SET. False: nothing changed. */
export async function changeMetadata(db: Db, messageId: number, change: (metadata: Record<string, any>) => Record<string, any> | null): Promise<boolean> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const row = await readTimerRow(db, messageId);
    if (!row || row.metadata === null) return false;
    const next = change(JSON.parse(row.metadata));
    if (!next) return false;
    const result = await db.update(opsChatMessages).set({ metadata: JSON.stringify(next) }).where(and(eq(opsChatMessages.id, messageId), eq(opsChatMessages.metadata, row.metadata)));
    if (changedRows(result) > 0) return true;
  }
  return false;
}

/** Changes one timer only if the message hasn't changed since it was read (so two servers, or a plan update, never
 * overwrite each other); tries again a few times. `decide` returns the change, or null to leave it. */
async function updateTimer(db: Db, messageId: number, timerId: string, decide: (timer: AgentTimer, row: TimerRow) => Partial<AgentTimer> | null): Promise<{ row: TimerRow; timer: AgentTimer } | null> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const row = await readTimerRow(db, messageId);
    const timer = row ? timersFromMetadata(row.metadata).find((item) => item.id === timerId) : undefined;
    if (!row || !timer || row.metadata === null) return null;
    const change = decide(timer, row);
    if (!change) return null;
    const next = withTimerChange(row.metadata, timerId, change);
    if (!next) return null;
    const result = await db.update(opsChatMessages).set({ metadata: next })
      .where(and(eq(opsChatMessages.id, messageId), eq(opsChatMessages.metadata, row.metadata)));
    if (changedRows(result) > 0) return { row: { ...row, metadata: next }, timer: { ...timer, ...change } };
  }
  return null;
}

/** Takes a due timer for checking (only one server ever gets it). */
export async function claimDueTimer(db: Db, messageId: number, timerId: string, nowMs: number) {
  return updateTimer(db, messageId, timerId, (timer) => timer.status === "waiting" && timer.dueAt <= nowMs ? { status: "checking", firedAt: nowMs } : null);
}

export async function finishTimer(db: Db, messageId: number, timerId: string, status: "done" | "failed", note?: string | null) {
  return updateTimer(db, messageId, timerId, (timer) => timer.status === "checking" ? { status, ...(note ? { note: note.slice(0, 200) } : {}) } : null);
}

/** Cancels a timer still waiting (from its Cancel button or when someone asks the teammate). */
export async function cancelTimer(db: Db, messageId: number, timerId: string, by: string) {
  return updateTimer(db, messageId, timerId, (timer) => timer.status === "waiting" ? { status: "cancelled", by: by.slice(0, 128) } : null);
}

/** Teammate messages with a timer still waiting, newest first. */
export async function messagesWithWaitingTimers(db: Db, nowMs: number, teammateName?: string): Promise<TimerRow[]> {
  const rows = await db.select(ROW).from(opsChatMessages)
    .where(and(eq(opsChatMessages.authorRole, "agent"), gte(opsChatMessages.createdAt, new Date(nowMs - (AGENT_TIMER_MAX_DAYS + 1) * DAY_MS)),
      like(opsChatMessages.metadata, "%\"agentTimers\"%"), like(opsChatMessages.metadata, "%\"status\":\"waiting\"%"),
      ...(teammateName ? [eq(opsChatMessages.authorName, teammateName)] : [])))
    .orderBy(desc(opsChatMessages.id)).limit(100);
  return (Array.isArray(rows) ? rows : []) as TimerRow[];
}

/** "paused": the teammate's own follow-ups are paused in Settings (./felixPause); the timer ends without an AI call. */
export type TimerWake = (row: TimerRow, timer: AgentTimer) => Promise<"answered" | "failed" | "skipped" | "paused">;

/** Checks one timer if it is due: claims it, wakes the teammate, and records how it went. Never throws. */
export async function fireTimer(db: Db, messageId: number, timerId: string, nowMs: number, wake: TimerWake,
  changed: (row: TimerRow) => void = () => undefined): Promise<"fired" | "not_due" | "failed"> {
  const refresh = (row: TimerRow) => { try { changed(row); } catch { /* a screen refresh only */ } };
  try {
    const claimed = await claimDueTimer(db, messageId, timerId, nowMs);
    if (!claimed) return "not_due";
    refresh(claimed.row);
    let outcome: "answered" | "failed" | "skipped" | "paused" = "failed";
    try { outcome = await wake(claimed.row, claimed.timer); } catch (error) {
      console.error(`[Agent timer] ${claimed.row.authorName}'s timer ${timerId} stopped:`, error instanceof Error ? error.message : error);
    }
    const finished = await finishTimer(db, messageId, timerId, outcome === "answered" ? "done" : "failed",
      outcome === "skipped" ? "The AI teammates are switched off" : outcome === "paused" ? FELIX_PAUSED_NOTE : outcome === "failed" ? "The check could not run" : null);
    if (finished) refresh(finished.row);
    return outcome === "answered" ? "fired" : "failed";
  } catch (error) {
    console.error(`[Agent timer] timer ${timerId} on message ${messageId} could not be checked:`, error instanceof Error ? error.message : error);
    return "failed";
  }
}

/** The minute check: every waiting timer that is due. */
export async function fireDueTimers(db: Db, nowMs: number, wake: TimerWake, changed?: (row: TimerRow) => void): Promise<number> {
  let fired = 0;
  for (const row of await messagesWithWaitingTimers(db, nowMs)) {
    for (const timer of timersFromMetadata(row.metadata)) {
      if (timer.status !== "waiting" || timer.dueAt > nowMs) continue;
      if (await fireTimer(db, row.id, timer.id, nowMs, wake, changed) === "fired") fired++;
    }
  }
  return fired;
}

/** The in-app timer on the server that set it (the minute check covers a restart). */
export function armTimer(dueAt: number, nowMs: number, fire: () => void): boolean {
  const delay = Math.max(0, dueAt - nowMs) + 1_000;
  if (delay > MAX_IN_APP_DELAY_MS) return false;
  const handle = setTimeout(fire, delay);
  (handle as { unref?: () => void }).unref?.();
  return true;
}
