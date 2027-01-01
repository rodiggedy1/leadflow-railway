// What a finished booking change leaves to look at (owner-approved 2026-12-30, "Turn hidden warnings into visible steps"):
// a schedule conflict, a possible late fee, money on the booking. ./changeParts puts each on the card as a step. Here:
// - ourDoing: no fee question when the change came from us;
// - recheckChangeFlags: cards that had such a warning hidden get their step, and a conflict that is really gone (the team
//   changed, the visit moved or was cancelled) is ticked, with no AI call, in the name of the card's own teammate (Maya)
//   (owner, 2026-12-30: "maya handled it and then grant completed. two ais for the same problem"). Never because time passed;
// - answerFlag: a person's one tap ("No fee", "Fee charged", "Taken care of", "It's fine"). Nothing is ever charged here;
// - flagsNotSettled: an AI teammate can't tick a fee, money, or a warning that is still true.
// The same day the owner approved two more ("show \"customer not told\" and \"short gap\" as steps"): a short gap goes once the
// schedule changed, "customer not told" once the confirmation went out or we texted them about that date.
import { and, eq, sql } from "drizzle-orm";
import { bookings, leadflowJobs, teamDayUnavailability } from "../../drizzle/schema";
import { SHORT_GAP_DAYS, formatBookingDate, type BookingActionRecord } from "../../shared/claudeBookingActions";
import { CHANGE_FLAG_ANSWERS, CLAUDE_CUSTOMER_TASK_ACTION, changeFlagOf, changeFlagStepId, type ChangeFlagDecision, type ChangeFlagKind, type CustomerTask, type TaskActor } from "../../shared/claudeCustomerTasks";
import type { BookingActionDb } from "./claudeBookingActions";
import { explicitDate } from "./customerWords";
import { alreadyMade, tickAlreadyMade } from "./alreadyMade";
import { addFlagSteps, changeTaskIds, conflictTitle, finishParts, flagLines, markCardDone, nothingLeftOnCard, recordsOf } from "./changeParts";
import { createClaudeCustomerTaskPersistence } from "./claudeCustomerTasksStore";

const DAY_MS = 86_400_000;
/** Who ticks and closes a booking-change card here: the teammate who works that card (../maya/followThrough), so one card
 * never shows two AI teammates (owner, 2026-12-30). Maya when no teammate can be found. */
async function cardTeammate(): Promise<TaskActor> {
  const [{ followThroughTeammate }, { teammateIdentity }] = await Promise.all([import("../maya/followThrough"), import("../maya/tools")]);
  return teammateIdentity(followThroughTeammate(CLAUDE_CUSTOMER_TASK_ACTION)).actor;
}
/** The teammate working this card (its pickup message's author), as the one who ticks and closes it; the fallback when
 * nobody has picked it up or they can't be found. */
async function cardActor(db: any, cardId: number, fallback: TaskActor): Promise<TaskActor> {
  try {
    const [{ cardTeammateName }, { handoffTeammate }, { teammateIdentity }] = await Promise.all([import("../maya/taskRouting"), import("../maya/handoffs"), import("../maya/tools")]);
    const name = await cardTeammateName(db, cardId);
    const teammate = name ? handoffTeammate(name) : null;
    return teammate ? teammateIdentity(teammate).actor : fallback;
  } catch {
    return fallback;
  }
}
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
/** The schedule conflicts this change still has now for the customer's preferred team, from the existing schedule (the same check
 * that found them). Another team off, overlapping or full is only a note, never a reason to keep a card open (owner, 2026-12-30). */
export async function conflictsLeft(db: BookingActionDb, record: Pick<BookingActionRecord, "execution">): Promise<string[]> {
  const execution = record.execution;
  if (!execution) return [];
  const { knownScheduleConflicts, onPreferredTeam } = await import("./bookingAutopilot");
  const found: string[] = [];
  for (const id of execution.series?.moved.map(move => move.jobId) ?? [execution.jobId]) {
    const [job] = await db.select({ status: leadflowJobs.bookingStatus }).from(leadflowJobs).where(eq(leadflowJobs.id, id)).limit(1);
    if (!job || OVER.has(job.status.trim().toLowerCase()) || !await onPreferredTeam(db, id)) continue;
    for (const conflict of await knownScheduleConflicts(db, id)) if (!found.includes(conflict)) found.push(conflict);
  }
  return found;
}

/** Is the moved cleaning still unusually close to another one of the same booking (the same rule that warned about it)? */
export async function gapLeft(db: BookingActionDb, record: Pick<BookingActionRecord, "execution">): Promise<boolean> {
  const execution = record.execution;
  if (!execution) return false;
  const [booking] = await db.select({ recurrence: bookings.recurrence }).from(bookings).where(eq(bookings.id, execution.bookingId)).limit(1);
  const limit = booking ? SHORT_GAP_DAYS[booking.recurrence] : undefined;
  if (!limit) return false;
  const visits = (await db.select({ id: leadflowJobs.id, date: leadflowJobs.jobDate, status: leadflowJobs.bookingStatus }).from(leadflowJobs).where(eq(leadflowJobs.bookingId, execution.bookingId)))
    .filter(visit => !["cancelled", "canceled", "rescheduled", "missing_from_launch27"].includes(visit.status.trim().toLowerCase()));
  const moved = visits.find(visit => visit.id === execution.jobId), together = new Set(execution.series?.moved.map(move => move.jobId) ?? [execution.jobId]);
  if (!moved || OVER.has(moved.status.trim().toLowerCase())) return false;
  return visits.some(visit => !together.has(visit.id) && Math.abs(Date.parse(visit.date) - Date.parse(moved.date)) / DAY_MS < limit);
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
/** Does this text name the date ("January 5", "Jan 5th", "5 January", "1/5"), or its weekday in a sentence about the change? */
export function namesDate(text: string, date: string): boolean {
  if (explicitDate(text, date)) return true;
  return new RegExp(`\\b${WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()]}\\b`, "i").test(text) && /\b(?:moved|reschedul\w+|changed|switched|skipp\w+|cancel\w+|updated|see you|all set|confirm\w+)\b/i.test(text);
}
type Texts = Array<{ from: string; text: string; atMs: number }>;
const textsOf = async (db: BookingActionDb, phone: string | null): Promise<Texts> => await (await import("../maya/cardFollowUp")).textsWith(db as never, phone) ?? [];
/** The customer was told: the confirmation went out (from the card too), or we texted them about that date since. */
export function customerTold(record: Pick<BookingActionRecord, "execution" | "confirmation">, texts: Texts): boolean {
  const execution = record.execution;
  if (record.confirmation?.status === "sent") return true;
  if (!execution) return false;
  const dates = [execution.expected.date, execution.previous.date, execution.change?.continuation?.date].filter((date): date is string => Boolean(date));
  return texts.some(message => message.from === "us" && message.atMs >= execution.at && dates.some(date => namesDate(message.text, date)));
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

/** What an open late-fee step says once LeadFlow answers it (owner, 2026-12-30: late fees are no longer asked about). */
export const NO_FEE_QUESTION = "Late fee: not asked about any more. Nothing was charged.";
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
    const DEFAULT_TEAMMATE = await cardTeammate();
    const open = rowsOf(await db.execute(sql`SELECT id, metadata FROM ops_chat_messages WHERE quickAction = ${CLAUDE_CUSTOMER_TASK_ACTION} AND channel = 'command'
      AND metadata NOT LIKE ${'%"status":"done"%'} ORDER BY id`))
      .map(row => { const task = decode(row.metadata)?.task; return { id: Number(row.id), phone: (task?.customerPhone ?? null) as string | null, items: (task?.items ?? []) as CustomerTask["items"] }; }).filter(card => Array.isArray(card.items));
    const records = await recordsOf(db, open.flatMap(card => changeTaskIds(card)));
    const stepFor = (items: CustomerTask["items"], record: BookingActionRecord, kind: ChangeFlagKind) => items.find(item => item.id === changeFlagStepId(kind, record.taskId));
    for (const card of open) {
      const all = changeTaskIds(card).flatMap(id => records.get(id) ?? []), mine = all.filter(entry => flagLines(entry.record).size);
      const missing = mine.some(({ record }) => Array.from(flagLines(record).keys()).some(kind => !card.items.some(item => item.id === changeFlagStepId(kind, record.taskId))));
      const conflicts = new Map<number, string[]>(), settled = new Map<string, string>();
      const already: Array<{ record: BookingActionRecord; found: string; told: boolean }> = [];
      try {
        const waits = (record: BookingActionRecord, kind: ChangeFlagKind) => flagLines(record).has(kind) && !stepFor(card.items, record, kind)?.completedBy;
        let texts: Texts | null = null;
        for (const { record } of mine) {
          if (waits(record, "conflict")) conflicts.set(record.taskId, await conflictsLeft(db, record));
          if (waits(record, "gap") && !await gapLeft(db, record)) settled.set(changeFlagStepId("gap", record.taskId), "Short gap: checked again, it's gone");
          if (waits(record, "untold") && customerTold(record, texts ??= await textsOf(db, card.phone))) settled.set(changeFlagStepId("untold", record.taskId), "The customer was told about this change");
        }
        // A late-fee question still open from before (owner, 2026-12-30: no late-fee questions): it is answered, nothing charged.
        for (const step of card.items) if (!step.completedBy && changeFlagOf(step.id)?.kind === "fee") settled.set(step.id, NO_FEE_QUESTION);
        // A change left to staff that was made another way since (./alreadyMade).
        for (const { record } of all) {
          const found = await alreadyMade(db, card.phone, record, nowMs);
          if (!found) continue;
          const dates = [record.request.visitDate, record.request.newDate].filter((date): date is string => Boolean(date)), since = record.history[0]!.at;
          already.push({ record, found, told: (texts ??= await textsOf(db, card.phone)).some(message => message.from === "us" && message.atMs >= since && dates.some(date => namesDate(message.text, date))) });
        }
        // Everything on it is ticked, yet it's open: a late fee was the last thing it waited for (owner, 2026-12-30).
        const allTicked = all.length > 0 && card.items.length > 0 && card.items.every(item => item.completedBy);
        if (!missing && !conflicts.size && !settled.size && !already.length && !allTicked) continue;
        let changed = false;
        // The teammate working this card ticks and closes it (owner-approved 2027-01-01: Instinct's tasks go to the
        // teammate whose work they are, ../maya/taskRouting); else as before.
        const TEAMMATE = await cardActor(db, card.id, DEFAULT_TEAMMATE);
        await changeCard(db, card.id, async (tx, task, now) => {
          if (await addFlagSteps(tx, task, mine, now)) changed = true;
          for (const { record } of mine) {
            const left = conflicts.get(record.taskId), step = stepFor(task.items, record, "conflict");
            if (!left || !step || step.completedBy) continue;
            if (!left.length) { tick(task, step, "Schedule conflict: checked again, nothing to do", TEAMMATE, now); changed = true; }
            else if (step.title !== conflictTitle(left)) { step.title = conflictTitle(left); changed = true; }
          }
          for (const step of task.items) if (!step.completedBy && settled.has(step.id)) { tick(task, step, settled.get(step.id)!, TEAMMATE, now); changed = true; }
          for (const { record, found, told } of already) if (await tickAlreadyMade(tx as never, task, record, found, told, TEAMMATE, now)) changed = true;
          if (changed) await closeIfFinished(tx, task, TEAMMATE, now);
          else if (allTicked && task.items.every(item => item.completedBy)) changed = await closeIfFinished(tx, task, TEAMMATE, now);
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

/** A person answered the message that waited on a card (../maya/cardSends): what it was about is settled with it. On that
 * card, "customer not told" is answered either way; a card of the same customer that only has the change itself is settled
 * when the message names its date. Never throws: the message is already answered. */
export async function settleUntold(db: BookingActionDb & { transaction: any }, input: { cardId: number; phone: string | null; words: string; sent: boolean; person: TaskActor }): Promise<void> {
  try {
    const key = (input.phone ?? "").replace(/\D/g, "").slice(-10);
    const rows = rowsOf(await db.execute(sql`SELECT id, metadata FROM ops_chat_messages WHERE quickAction = ${CLAUDE_CUSTOMER_TASK_ACTION} AND channel = 'command'
      AND metadata LIKE ${'%"flag-untold-%'} AND metadata NOT LIKE ${'%"status":"done"%'}`));
    const title = CHANGE_FLAG_ANSWERS.untold[input.sent ? 0 : 1]!.title;
    for (const row of rows) {
      const task = decode(row.metadata)?.task, own = Number(row.id) === input.cardId;
      if (!own && (!key || String(task?.customerPhone ?? "").replace(/\D/g, "").slice(-10) !== key)) continue;
      const open = ((task?.items ?? []) as CustomerTask["items"]).filter(item => !item.completedBy && changeFlagOf(item.id)?.kind === "untold");
      const records = own || !open.length ? null : await recordsOf(db, open.map(item => changeFlagOf(item.id)!.changeId));
      const mine = new Set(open.filter(item => own || customerTold({ execution: records!.get(changeFlagOf(item.id)!.changeId)?.record.execution ?? null, confirmation: null } as never,
        [{ from: "us", text: input.words, atMs: Number.MAX_SAFE_INTEGER }])).map(item => item.id));
      if (mine.size) await changeCard(db, Number(row.id), async (tx, card, now) => {
        let changed = false;
        for (const step of card.items) if (!step.completedBy && mine.has(step.id)) { tick(card, step, title, input.person, now); changed = true; }
        if (changed && !own) await closeIfFinished(tx, card, input.person, now);
        return changed;
      });
    }
  } catch (error) { console.error("[ChangeFlags] \"customer not told\" not settled after the click:", error instanceof Error ? error.message.slice(0, 300) : "unknown"); }
}

/** A person said the clash or the gap can stay ("it's fine", "leave it", "keep both"). */
const LEAVE_IT = /\b(?:fine|ok|okay|leave it|keep|no problem|not a problem|on purpose|works|approved|ignore|all good)\b/i;
/** Of these steps, the ones an AI teammate can't call done, with why (`ids` null: every open one). Judged by what is true now
 * and by what a person wrote in the card's thread: money needs their decision in words, never a general "I handled it". */
export async function flagsNotSettled(db: BookingActionDb, cardId: number, ids: readonly string[] | null): Promise<Map<string, string>> {
  const no = new Map<string, string>();
  if (ids && !ids.some(id => changeFlagOf(id))) return no;
  const [row] = rowsOf(await db.execute(sql`SELECT metadata FROM ops_chat_messages WHERE id = ${cardId}`));
  const task = decode(row?.metadata)?.task, items = (task?.items ?? []) as CustomerTask["items"];
  const open = (Array.isArray(items) ? items : []).filter(item => !item.completedBy && changeFlagOf(item.id) && (!ids || ids.includes(item.id)));
  if (!open.length) return no;
  const [{ handoffTeammate }, { saysMoneyDecision }] = await Promise.all([import("../maya/handoffs"), import("../maya/cardDuty")]);
  const thread = rowsOf(await db.execute(sql`SELECT authorName, authorRole, body, metadata, createdAt FROM ops_chat_messages WHERE threadParentId = ${cardId}`));
  /** Someone they called from this card picked up (./../maya/calls posts how it went). */
  const spokenSince = (at: number) => thread.some(message => new Date(message.createdAt).getTime() >= at && decode(message.metadata)?.agentCall?.status === "completed");
  const wrote = thread.filter(message => message.authorRole !== "system" && !handoffTeammate(message.authorName)).map(message => String(message.body ?? ""));
  const decided = wrote.some(saysMoneyDecision), accepted = wrote.some(text => !text.includes("?") && LEAVE_IT.test(text));
  const records = await recordsOf(db, open.map(item => changeFlagOf(item.id)!.changeId));
  for (const item of open) {
    const flag = changeFlagOf(item.id)!, record = records.get(flag.changeId)?.record;
    if (flag.kind === "fee" || flag.kind === "money") { if (!decided) no.set(item.id, "a person answers this one, with one tap on the card. Leave it out"); continue; }
    if (!record) continue;
    if (flag.kind === "conflict") {
      const left = accepted ? [] : await conflictsLeft(db, record);
      if (left.length) no.set(item.id, `still there: ${left.join(" ")}`);
      continue;
    }
    const texts = await textsOf(db, task?.customerPhone ?? null), since = texts.filter(message => message.atMs >= record.execution!.at);
    if (flag.kind === "untold") { if (!wrote.length && !since.length && !spokenSince(record.execution!.at)) no.set(item.id, "nobody has told the customer yet. Write the message with the tool: it goes on the card for a person's click"); }
    else if (!accepted && !since.some(message => message.from === "customer") && await gapLeft(db, record)) no.set(item.id, "the two cleanings are still that close, and neither the customer nor a person said to keep both");
  }
  return no;
}
