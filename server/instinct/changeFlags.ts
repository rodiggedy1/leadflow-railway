// What a finished booking change leaves to look at (owner-approved 2026-12-30, "Turn hidden warnings into visible steps"):
// a schedule conflict, a possible late fee, money on the booking. ./changeParts puts each on the card as a step. Here:
// - ourDoing: no fee question when the change came from us;
// - recheckChangeFlags: cards that had such a warning hidden get their step, and a conflict that is really gone (the team
//   changed, the visit moved or was cancelled) is ticked by Grant, with no AI call. Never because time passed;
// - answerFlag: a person's one tap ("No fee", "Fee charged", "Taken care of", "It's fine"). Nothing is ever charged here;
// - flagsNotSettled: an AI teammate can't tick a fee, money, or a conflict that is still there.
import { and, eq, sql } from "drizzle-orm";
import { leadflowJobs, teamDayUnavailability } from "../../drizzle/schema";
import { formatBookingDate, type BookingActionRecord } from "../../shared/claudeBookingActions";
import { CHANGE_FLAG_ANSWERS, CLAUDE_CUSTOMER_TASK_ACTION, changeFlagOf, changeFlagStepId, type ChangeFlagDecision, type CustomerTask, type TaskActor } from "../../shared/claudeCustomerTasks";
import type { BookingActionDb } from "./claudeBookingActions";
import { addFlagSteps, changeTaskIds, conflictTitle, finishParts, flagLines, markCardDone, nothingLeftOnCard, recordsOf } from "./changeParts";
import { createClaudeCustomerTaskPersistence } from "./claudeCustomerTasksStore";

const DAY_MS = 86_400_000;
export const GRANT: TaskActor = { id: "grant-ai", name: "Grant" };
const isAi = (actor: { id: string }) => /^[a-z]+-ai$/.test(actor.id);
const persistence = createClaudeCustomerTaskPersistence();
const rowsOf = (result: unknown): Record<string, any>[] => (Array.isArray(result) && Array.isArray(result[0]) ? result[0] : (result as Record<string, any>[]) ?? []);
const decode = (value: unknown): any => { if (typeof value !== "string") return value; try { return JSON.parse(value); } catch { return null; } };
const day = (at: number) => formatBookingDate(new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(at)));

// ───────────── our own doing ─────────────
/** Did this late change come from us? The team was marked off that day, the team had an emergency on this job, or the office
 * itself moved the visit onto that date in the three days before. Says which, or null. Each source is optional. */
export async function ourDoing(db: Pick<BookingActionDb, "select" | "execute">, record: Pick<BookingActionRecord, "execution">): Promise<string | null> {
  const execution = record.execution;
  if (!execution) return null;
  const { jobId, bookingId, previous, at } = execution, since = at - 3 * DAY_MS;
  try {
    const [job] = await db.select({ teamId: leadflowJobs.teamId, teamName: leadflowJobs.teamName }).from(leadflowJobs).where(eq(leadflowJobs.id, jobId)).limit(1);
    const teamId = execution.change?.original.teamId ?? job?.teamId;
    if (teamId) {
      const [off] = await db.select({ at: teamDayUnavailability.createdAt }).from(teamDayUnavailability)
        .where(and(eq(teamDayUnavailability.teamId, teamId), eq(teamDayUnavailability.date, previous.date))).limit(1);
      if (off && new Date(off.at).getTime() <= at) return `${execution.change?.original.teamName ?? job?.teamName ?? "the team"} was marked off on ${formatBookingDate(previous.date)}.`;
    }
  } catch { /* not available */ }
  try {
    const [offer] = rowsOf(await db.execute(sql`SELECT id FROM emergency_job_offers WHERE leadflowJobId = ${jobId} AND offeredAtMs BETWEEN ${since} AND ${at} LIMIT 1`));
    if (offer) return "the team had an emergency and couldn't make this visit.";
  } catch { /* not available */ }
  try {
    const { bookingChangeRecordSchema } = await import("../bookingActivityService");
    const rows = rowsOf(await db.execute(sql`SELECT metadata FROM ops_chat_messages WHERE channel = 'booking_activity' AND createdAt >= ${new Date(since)}
      AND metadata LIKE ${`%"bookingId":${bookingId},%`} ORDER BY id DESC`));
    for (const row of rows) {
      const change = bookingChangeRecordSchema.safeParse(decode(row.metadata)).data;
      if (!change || change.bookingId !== bookingId || change.actor.type !== "staff" || change.at < since || change.at >= at) continue;
      if (change.visits.moved.some(move => move.jobId === jobId && move.to.date === previous.date && move.from.date !== move.to.date)) return `our office moved this visit to that day on ${day(change.at)}.`;
    }
  } catch { /* not available */ }
  return null;
}

// ───────────── conflicts, checked again ─────────────
const OVER = new Set(["completed", "cancelled", "canceled", "rescheduled", "missing_from_launch27"]);
/** The schedule conflicts this change still has now, from the existing schedule (the same check that found them). */
export async function conflictsLeft(db: BookingActionDb, record: Pick<BookingActionRecord, "execution">): Promise<string[]> {
  const execution = record.execution;
  if (!execution) return [];
  const { knownScheduleConflicts } = await import("./bookingAutopilot");
  const found: string[] = [];
  for (const id of execution.series?.moved.map(move => move.jobId) ?? [execution.jobId]) {
    const [job] = await db.select({ status: leadflowJobs.bookingStatus }).from(leadflowJobs).where(eq(leadflowJobs.id, id)).limit(1);
    if (!job || OVER.has(job.status.trim().toLowerCase())) continue;
    for (const conflict of await knownScheduleConflicts(db, id)) if (!found.includes(conflict)) found.push(conflict);
  }
  return found;
}

type Tx = Parameters<typeof addFlagSteps>[0];
/** Closes the card when that was the last thing on it: every step ticked, and no teammate waiting for something else there.
 * A card a person has is closed by that person only. */
async function closeIfFinished(tx: Tx, card: CustomerTask, by: TaskActor, now: number): Promise<boolean> {
  if (card.owner && card.owner.id !== by.id && !isAi(card.owner)) return false;
  if (!await nothingLeftOnCard(tx, card)) return false;
  const [{ nothingElseLeft }, { waitingReminders }] = await Promise.all([import("../maya/followThrough"), import("../maya/cardFollowUp")]);
  if (!await nothingElseLeft(tx as never, card.id) || (await waitingReminders(tx as never, card.id)).length) return false;
  markCardDone(card, isAi(by) && card.owner ? card.owner : by, now);
  return true;
}
async function changeCard(db: { transaction: any }, cardId: number, change: (tx: Tx, card: CustomerTask, now: number) => Promise<boolean>): Promise<CustomerTask> {
  return db.transaction(async (tx: Tx) => {
    const card = persistence.parseTask(await persistence.taskRow(tx, cardId));
    if (card.status === "done" || !await change(tx, card, Date.now())) return card;
    await persistence.saveTask(tx, card);
    if ((card as CustomerTask).status === "done") await finishParts(tx, card, card.completedBy!);
    return card;
  });
}
function tick(card: CustomerTask, step: CustomerTask["items"][number], title: string, by: TaskActor, now: number): void {
  step.title = title; step.completedBy = { id: by.id, name: by.name }; step.completedAt = now;
  card.activity.push({ action: "item_completed", actor: { id: by.id, name: by.name }, at: now, note: step.id });
}

export const RECHECK_FLAGS_MS = 15 * 60_000;
let checkedAt = 0;
/** For tests: the next check runs right away. */
export const forgetFlagCheck = () => { checkedAt = 0; };
/** Every 15 minutes, in the existing minute check. Returns how many cards changed. Never throws. */
export async function recheckChangeFlags(db: BookingActionDb & { transaction: any }, nowMs: number, broadcast?: (type: string, payload: { channel: string }) => void): Promise<number> {
  if (nowMs - checkedAt < RECHECK_FLAGS_MS) return 0;
  checkedAt = nowMs;
  let changedCards = 0;
  try {
    const open = rowsOf(await db.execute(sql`SELECT id, metadata FROM ops_chat_messages WHERE quickAction = ${CLAUDE_CUSTOMER_TASK_ACTION} AND channel = 'command'
      AND metadata NOT LIKE ${'%"status":"done"%'} ORDER BY id`))
      .map(row => ({ id: Number(row.id), items: (decode(row.metadata)?.task?.items ?? []) as CustomerTask["items"] })).filter(card => Array.isArray(card.items));
    const records = await recordsOf(db, open.flatMap(card => changeTaskIds(card)));
    const conflictStep = (items: CustomerTask["items"], record: BookingActionRecord) => items.find(item => item.id === changeFlagStepId("conflict", record.taskId));
    for (const card of open) {
      const mine = changeTaskIds(card).flatMap(id => records.get(id) ?? []).filter(entry => flagLines(entry.record).size);
      const missing = mine.some(({ record }) => Array.from(flagLines(record).keys()).some(kind => !card.items.some(item => item.id === changeFlagStepId(kind, record.taskId))));
      const conflicts = new Map<number, string[]>();
      try {
        for (const { record } of mine) if (flagLines(record).has("conflict") && !conflictStep(card.items, record)?.completedBy) conflicts.set(record.taskId, await conflictsLeft(db, record));
        if (!missing && !conflicts.size) continue;
        let changed = false;
        await changeCard(db, card.id, async (tx, task, now) => {
          if (await addFlagSteps(tx, task, mine, now)) changed = true;
          for (const { record } of mine) {
            const left = conflicts.get(record.taskId), step = conflictStep(task.items, record);
            if (!left || !step || step.completedBy) continue;
            if (!left.length) { tick(task, step, "Schedule conflict: checked again, it's gone", GRANT, now); changed = true; }
            else if (step.title !== conflictTitle(left)) { step.title = conflictTitle(left); changed = true; }
          }
          if (changed) await closeIfFinished(tx, task, GRANT, now);
          return changed;
        });
        if (changed) changedCards += 1;
      } catch (error) { console.error(`[ChangeFlags] card ${card.id} not checked:`, error instanceof Error ? error.message.slice(0, 300) : "unknown"); }
    }
    if (changedCards) { try { broadcast?.("task_update", { channel: "command" }); } catch { /* screen refresh only */ } }
  } catch (error) { console.error("[ChangeFlags] check stopped:", error instanceof Error ? error.message.slice(0, 300) : "unknown"); }
  return changedCards;
}

/** A person's one-tap answer. Any signed-in person can answer; it closes the card when that was the last thing on it and
 * nobody else has the card. */
export async function answerFlag(db: { transaction: any }, cardId: number, stepId: string, decision: ChangeFlagDecision, person: TaskActor): Promise<CustomerTask> {
  const flag = changeFlagOf(stepId), answer = flag && CHANGE_FLAG_ANSWERS[flag.kind].find(option => option.decision === decision);
  if (!answer) throw new Error("This answer doesn't fit this step.");
  return changeCard(db, cardId, async (tx, card, now) => {
    const step = card.items.find(item => item.id === stepId);
    if (!step || step.completedBy) return false;
    tick(card, step, answer.title, person, now);
    await closeIfFinished(tx, card, person, now);
    return true;
  });
}

/** Of these steps, the ones an AI teammate can't call done, with why. Once a person wrote in the card's thread, the teammate
 * may record what they decided. `ids` null: every open one. */
export async function flagsNotSettled(db: BookingActionDb, cardId: number, ids: readonly string[] | null): Promise<Map<string, string>> {
  const no = new Map<string, string>();
  if (ids && !ids.some(id => changeFlagOf(id))) return no;
  const [row] = rowsOf(await db.execute(sql`SELECT metadata FROM ops_chat_messages WHERE id = ${cardId}`));
  const items = (decode(row?.metadata)?.task?.items ?? []) as CustomerTask["items"];
  const open = (Array.isArray(items) ? items : []).filter(item => !item.completedBy && changeFlagOf(item.id) && (!ids || ids.includes(item.id)));
  if (!open.length) return no;
  const { handoffTeammate } = await import("../maya/handoffs");
  const wrote = rowsOf(await db.execute(sql`SELECT authorName, authorRole FROM ops_chat_messages WHERE threadParentId = ${cardId}`));
  if (wrote.some(message => message.authorRole !== "system" && !handoffTeammate(message.authorName))) return no;
  const records = await recordsOf(db, open.map(item => changeFlagOf(item.id)!.changeId));
  for (const item of open) {
    const flag = changeFlagOf(item.id)!, record = records.get(flag.changeId)?.record;
    if (flag.kind !== "conflict") { no.set(item.id, "a person answers this one, with one tap on the card. Leave it out"); continue; }
    const left = record ? await conflictsLeft(db, record) : [];
    if (left.length) no.set(item.id, `still there: ${left.join(" ")}`);
  }
  return no;
}
