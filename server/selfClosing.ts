/**
 * Self-closing cards (owner-approved 2026-12-29, "Approve both releases"). Every minute LeadFlow looks at the open cards of
 * the last 30 days. When the records prove one is handled (./selfClosingRules), it is marked done with a line saying why
 * ("Closed by LeadFlow: team arrived 9:12 AM"). When the proof isn't clear, the card stays open.
 *
 * It only reads records and marks cards done. It never texts, emails, calls, charges or changes a booking, uses no AI, and
 * never deletes a card. Each kind of card is checked on its own, so a problem with one never stops the others.
 *
 * Reading stays small: the open cards' numbers are kept in memory, so a normal minute reads only those and the new ones.
 * Once an hour (and after a restart) everything from the last 30 days is read again.
 */
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import {
  bookings, callbackTasks, cleanerJobs, cleanerPortalJobProgress, cronHeartbeats, customerPortalServiceRequests, fieldMgmtLog, gmailState,
  jobSmsReplies, jobStatusHistory, leadflowJobs, missedCalls, opsChatMessages, voiceCalls,
} from "../drizzle/schema";
import { readBoardCardState } from "../shared/boardCardState";
import { LEADFLOW_AI_ACTOR } from "../shared/claudeBookingActions";
import { closeBoardCardOnProof } from "./boardCardActions";
import { operationalBookingLocalTime } from "./bookingRescheduleService";
import type { getDb } from "./db";
import { alreadyInLeadFlow, LAUNCH27_CHANGE_CARD_ACTION, resolveLaunch27ChangeCard, type Launch27ChangeCardMeta } from "./launch27ChangeWatch";
import { leadPhoneKey, listLeadCalls } from "./leads/leadCallStore";
import { threadMessages } from "./leads/conversationThread";
import { PHONE10_INDEX_HINT, samePhone10 } from "./leads/phone10";
import {
  ARRIVAL_CARDS, arrivalProof, callbackProof, clockOf, closedNote, dayOf, extrasAsAsked, failedReplySteps, isActiveVisit, LEADFLOW_CLOSER, missedCallProof,
  movedAsAsked, readExtras, replyProof, type BookedVisit, type ClosingCall, type StaffText, type TeamProgress,
} from "./selfClosingRules";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export const SELF_CLOSING_DAYS = 30;
const DAY_MS = 86_400_000, HOUR_MS = 3_600_000;
/** On a normal minute, calls that started this long ago are read again (a long call is saved when it ends). */
const RECENT_CALLS_MS = 6 * HOUR_MS;
const TIME_ZONE = "America/New_York";
const TASK = "claude_customer_task";
const MOVE = "customer_portal_reschedule_request", EXTRAS = "customer_portal_add_extras_request";
const GMAIL = ["gmail_reauth_required", "gmail_watch_expiring", "cron_failure"];
/** Every card kind LeadFlow may close by itself. */
export const SELF_CLOSING_KINDS: readonly string[] = [...ARRIVAL_CARDS, TASK, "sms_undelivered", MOVE, EXTRAS, LAUNCH27_CHANGE_CARD_ACTION, ...GMAIL, "sync_mismatch"];

type Card = { id: number; kind: string; cleanerJobId: number | null; metadata: string | null; cardStatus: string | null; at: number };
const COLUMNS = { id: opsChatMessages.id, quickAction: opsChatMessages.quickAction, cleanerJobId: opsChatMessages.cleanerJobId,
  metadata: opsChatMessages.metadata, cardStatus: opsChatMessages.cardStatus, createdAt: opsChatMessages.createdAt };
const toCard = (row: any): Card => ({ id: Number(row.id), kind: String(row.quickAction ?? ""), cleanerJobId: row.cleanerJobId ?? null, metadata: row.metadata ?? null,
  cardStatus: row.cardStatus ?? null, at: new Date(row.createdAt).getTime() });
const objectOf = (value: unknown): Record<string, any> => {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, any> : {};
  } catch { return {}; }
};
const metaOf = (card: Card) => objectOf(card.metadata);
const rowsOf = (result: any): any[] => (Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : result?.rows ?? []);
const ms = (value: Date | string | null | undefined) => { const at = value ? new Date(value).getTime() : NaN; return Number.isFinite(at) ? at : null; };
const unique = <T,>(values: T[]) => Array.from(new Set(values));
const chunks = <T,>(values: T[], size = 300): T[][] => Array.from({ length: Math.ceil(values.length / size) }, (_, index) => values.slice(index * size, (index + 1) * size));
const affected = (result: any) => Number((Array.isArray(result) ? result[0] : result)?.affectedRows ?? 0);

/** Could this card still be closed here? Finished cards, and customer tasks without a "reply didn't send" step, are not kept. */
function stillOpen(card: Card): boolean {
  if (card.cardStatus && card.cardStatus !== "active") return false;
  const meta = metaOf(card);
  if (card.kind === TASK) {
    const task = meta.task;
    return Boolean(task) && task.status !== "done" && !("email" in task) && !("call" in task) && Array.isArray(task.items) && failedReplySteps(task).length > 0;
  }
  if (card.kind === "eta_call_result" && (!meta.resultType || meta.resultType === "success")) return false;
  if (card.kind === "cron_failure" && meta.cronName !== "gmail-watch-renew") return false;
  if (card.kind === LAUNCH27_CHANGE_CARD_ACTION && (meta.resolution || meta.kind === "new_booking")) return false;
  return !readBoardCardState(card.metadata).doneBy;
}

// ── The open cards ──────────────────────────────────────────────────────────────────────────────────────────────────
let memory: { fullAt: number; readAt: number; open: number[] } | null = null;
/** For tests, and after a failed read: the next check reads everything again. */
export const forgetOpenCards = () => { memory = null; };

async function openCards(db: Db, now: number): Promise<{ cards: Card[]; full: boolean }> {
  const before = memory, full = !before || now - before.fullAt >= HOUR_MS;
  const oldest = new Date(now - SELF_CLOSING_DAYS * DAY_MS);
  const since = full ? oldest : new Date(before!.readAt - 5 * 60_000);
  const rows: any[] = await db.select(COLUMNS).from(opsChatMessages)
    .where(and(eq(opsChatMessages.channel, "command"), inArray(opsChatMessages.quickAction, [...SELF_CLOSING_KINDS]), gte(opsChatMessages.createdAt, since)));
  if (!full) for (const ids of chunks(before!.open)) {
    rows.push(...await db.select(COLUMNS).from(opsChatMessages).where(and(inArray(opsChatMessages.id, ids), gte(opsChatMessages.createdAt, oldest))));
  }
  const cards = Array.from(new Map(rows.map(row => [Number(row.id), toCard(row)])).values()).filter(stillOpen);
  memory = { fullAt: full ? now : before!.fullAt, readAt: now, open: cards.map(card => card.id) };
  return { cards, full };
}

const close = (db: Db, card: Card, proof: string, now: number) => closeBoardCardOnProof(db, { messageId: card.id, closer: LEADFLOW_CLOSER, note: closedNote(proof) }, now);

// ── Where is the team? ──────────────────────────────────────────────────────────────────────────────────────────────
const jobIdOf = (card: Card) => card.cleanerJobId ?? (Number(metaOf(card).cleanerJobId) || null);

/** What the team marked on these field jobs, from the team app and from the older cleaner page. */
async function teamProgress(db: Db, jobIds: number[]): Promise<Map<number, TeamProgress>> {
  const out = new Map<number, TeamProgress>();
  for (const ids of chunks(jobIds)) {
    const jobs = await db.select({ id: cleanerJobs.id, bookingId: cleanerJobs.bookingId, jobDate: cleanerJobs.jobDate, jobStatus: cleanerJobs.jobStatus, etaTimestamp: cleanerJobs.etaTimestamp })
      .from(cleanerJobs).where(inArray(cleanerJobs.id, ids));
    if (!jobs.length) continue;
    const history = await db.select({ jobId: jobStatusHistory.cleanerJobId, status: jobStatusHistory.status, at: jobStatusHistory.changedAt }).from(jobStatusHistory)
      .where(and(inArray(jobStatusHistory.cleanerJobId, ids), inArray(jobStatusHistory.status as any, ["on_the_way", "arrived"]), eq(jobStatusHistory.source as any, "cleaner_app")));
    // The team app's own record: a LeadFlow visit's field job carries the visit number as a negative booking number.
    const visitOf = new Map<number, number>();
    for (const job of jobs) if (job.bookingId !== null && job.bookingId < 0) visitOf.set(-job.bookingId, job.id);
    const imported = jobs.filter(job => job.bookingId !== null && job.bookingId > 0);
    if (imported.length) {
      const visits = await db.select({ id: leadflowJobs.id, launch27BookingId: leadflowJobs.launch27BookingId, jobDate: leadflowJobs.jobDate }).from(leadflowJobs)
        .where(inArray(leadflowJobs.launch27BookingId, unique(imported.map(job => job.bookingId!))));
      for (const visit of visits) {
        const job = imported.find(candidate => candidate.bookingId === visit.launch27BookingId && candidate.jobDate === visit.jobDate);
        if (job) visitOf.set(visit.id, job.id);
      }
    }
    const taps = visitOf.size ? await db.select({ visitId: cleanerPortalJobProgress.leadflowJobId, status: cleanerPortalJobProgress.jobStatus, arrivedAt: cleanerPortalJobProgress.arrivedAt,
      startedAt: cleanerPortalJobProgress.startedAt, updatedAt: cleanerPortalJobProgress.updatedAt }).from(cleanerPortalJobProgress)
      .where(inArray(cleanerPortalJobProgress.leadflowJobId, Array.from(visitOf.keys()))) : [];
    for (const job of jobs) {
      // A job moved to another day keeps its old marks: only marks made on the job's own day count.
      const sameDay = (values: Array<number | null>) => values.filter((at): at is number => at !== null && dayOf(at) === job.jobDate);
      const mine = history.filter(row => row.jobId === job.id), tapped = taps.filter(row => visitOf.get(row.visitId) === job.id);
      const arrived = sameDay([...mine.filter(row => row.status === "arrived").map(row => ms(row.at)), ...tapped.flatMap(row => [ms(row.arrivedAt), ms(row.startedAt)])]);
      const onTheWay = sameDay([...mine.filter(row => row.status === "on_the_way").map(row => ms(row.at)), ...tapped.filter(row => row.status === "on_the_way").map(row => ms(row.updatedAt))]);
      out.set(job.id, { jobDate: job.jobDate, jobStatus: job.jobStatus ?? null, etaTimestamp: job.etaTimestamp ?? null,
        arrivedAt: arrived.length ? Math.min(...arrived) : null, onTheWayAt: onTheWay.length ? Math.max(...onTheWay) : null });
    }
  }
  return out;
}

async function closeArrivals(db: Db, cards: Card[], now: number, justTapped = false): Promise<number> {
  const mine = cards.filter(card => (ARRIVAL_CARDS as readonly string[]).includes(card.kind) && jobIdOf(card));
  if (!mine.length) return 0;
  const teams = await teamProgress(db, unique(mine.map(card => jobIdOf(card)!)));
  let closed = 0;
  for (const card of mine) {
    const team = teams.get(jobIdOf(card)!);
    // Closing at the tap itself: the time of the tap may not be saved yet, so it is now.
    if (justTapped && team && team.arrivedAt === null && team.jobStatus === "in_progress") team.arrivedAt = now;
    const proof = team ? arrivalProof(card.kind, card.at, team, now) : null;
    if (proof && await close(db, card, proof, now)) closed++;
  }
  return closed;
}

/** Before cards could close themselves, an AI teammate looked at each new one, also when it was already solved (told the customer
 * about a late team, tried another number, confirmed a change, checked again later). Only a no-show and a late-ETA card were
 * always taken away by the team's own tap. */
const TEAMMATE_FIRST = SELF_CLOSING_KINDS.filter(kind => kind !== "noshow_alert" && kind !== "stale_eta");
/** The cards among these an AI teammate still has to work, or is working now: they close on the first check after that (owner,
 * 2026-12-29: "preserve the full capabilities of the system"). A card no teammate picks up (a person claimed it, too old, a
 * finished task) and every card while the AI teammates are off wait for nobody. */
async function stillWithTeammate(db: Db, cards: Card[], now: number, teammatesOn?: () => Promise<boolean>,
  felixOn?: () => Promise<import("./maya/felixPause").FelixSwitch>): Promise<Set<number>> {
  // Picked up within half an hour, and at most half an hour's work: an older card never waits, and needs no reading here.
  let mine = cards.filter(card => TEAMMATE_FIRST.includes(card.kind) && now - card.at < HOUR_MS);
  if (!mine.length || !await (teammatesOn ?? (await import("./maya/chat")).mayaSwitchOn)()) return new Set();
  const { FOLLOW_THROUGH_MAX_AGE_MS, followKey, followThroughTeammate, needsFollowThrough, readFollowKey } = await import("./maya/followThrough");
  // Felix on his own off (owner, 2026-12-30, ./maya/felixPause): his cards wait for nobody, as before AI teammates worked them.
  const { felixSwitch, mayStartAlone } = await import("./maya/felixPause");
  const felix = await (felixOn ?? felixSwitch)();
  mine = mine.filter(card => mayStartAlone(followThroughTeammate(card.kind)?.name, felix, card.at));
  if (!mine.length) return new Set();
  const replies = await db.select({ key: opsChatMessages.activeDedupKey, metadata: opsChatMessages.metadata, at: opsChatMessages.createdAt }).from(opsChatMessages)
    .where(inArray(opsChatMessages.activeDedupKey, mine.map(card => followKey(card.id))));
  const taken = new Map(replies.map(row => [readFollowKey(row.key), row] as const));
  return new Set(mine.filter(card => {
    const reply = taken.get(card.id);
    // A teammate whose work was cut short (a restart) never finishes: after the same half hour the card no longer waits.
    if (reply) return objectOf(objectOf(reply.metadata).agentFollowThrough).state === "working" && now - (ms(reply.at) ?? 0) < FOLLOW_THROUGH_MAX_AGE_MS;
    return now - card.at < FOLLOW_THROUGH_MAX_AGE_MS
      && needsFollowThrough({ quickAction: card.kind, metadata: card.metadata, cardStatus: card.cardStatus, dmThread: null, threadParentId: null });
  }).map(card => card.id));
}

async function jobCards(db: Db, jobIds: number[], kinds: readonly string[]): Promise<Card[]> {
  if (!jobIds.length) return [];
  return (await db.select(COLUMNS).from(opsChatMessages).where(and(inArray(opsChatMessages.cleanerJobId, jobIds), inArray(opsChatMessages.quickAction, [...kinds]))))
    .map(toCard).filter(stillOpen);
}

/** A late-ETA card LeadFlow closed itself doesn't stop a new one for the same job (server/internalCron.ts). */
export const stillOpenForLeadFlow = sql`COALESCE(JSON_UNQUOTE(JSON_EXTRACT(CASE WHEN JSON_VALID(${opsChatMessages.metadata}) THEN ${opsChatMessages.metadata} ELSE '{}' END, '$.boardCard.doneBy')), '') <> ${LEADFLOW_CLOSER}`;

/** Right when a team taps On the way or Arrived: the cards about it are marked done (they used to be deleted). */
export async function closeArrivalCardsFor(db: Db, jobIds: number[], now = Date.now()): Promise<number> {
  const cards = await jobCards(db, jobIds, ARRIVAL_CARDS), waiting = await stillWithTeammate(db, cards, now);
  return closeArrivals(db, cards.filter(card => !waiting.has(card.id)), now, true);
}
/** Overnight, for jobs still "on the way" from an earlier day: their late-ETA cards are marked done (they used to be deleted). */
export async function closeLateEtaCardsOvernight(db: Db, jobIds: number[], now = Date.now()): Promise<number> {
  let closed = 0;
  for (const card of await jobCards(db, jobIds, ["stale_eta"])) if (await close(db, card, "the day ended and the team never marked arrived", now)) closed++;
  return closed;
}

// ── Missed calls, callbacks and replies that didn't send ────────────────────────────────────────────────────────────
const phoneForms = (key: string) => [`+1${key}`, key, `1${key}`];

/** Calls with these phones, each marked when it was Madison (the AI phone agent) who picked up. */
async function callsWith(db: Db, phones: string[], sinceMs: number, now: number): Promise<Map<string, ClosingCall[]>> {
  const out = new Map<string, ClosingCall[]>();
  const incoming: Array<ClosingCall & { key: string }> = [];
  for (const some of chunks(phones, 200)) {
    for (const call of await listLeadCalls(db as any, { phones: some, sessionIds: [], sinceMs }, now)) {
      const entry = { ...call, key: leadPhoneKey(call.leadPhone) ?? "", answeredByAi: false };
      if (!entry.key) continue;
      if (entry.direction === "incoming") incoming.push(entry);
      out.set(entry.key, [...(out.get(entry.key) ?? []), entry]);
    }
  }
  if (!incoming.length) return out;
  const from = Math.min(...incoming.map(call => call.startedAtMs)) - 15 * 60_000;
  const madison = await db.select({ phone: voiceCalls.callerPhone, at: voiceCalls.createdAt }).from(voiceCalls)
    .where(and(gte(voiceCalls.createdAt, new Date(from)), inArray(voiceCalls.callerPhone, unique(incoming.flatMap(call => phoneForms(call.key))))));
  for (const call of incoming) {
    // Her call is saved when it starts or when it ends, so the call's own length is allowed for.
    call.answeredByAi = madison.some(row => leadPhoneKey(row.phone) === call.key && ms(row.at) !== null
      && ms(row.at)! >= call.startedAtMs - 10 * 60_000 && ms(row.at)! <= call.startedAtMs + (call.durationSec ?? 0) * 1000 + 15 * 60_000);
  }
  return out;
}

/**
 * The newest text a person here sent each phone after the wanted moment. A text typed in LeadFlow is noted just before it is
 * sent, so it only counts once it is in the conversation (a send that failed never gets there). AI and automatic texts are
 * not in this list.
 */
async function staffTexts(db: Db, wanted: Map<string, number>): Promise<Map<string, StaffText>> {
  const out = new Map<string, StaffText>();
  for (const keys of chunks(Array.from(wanted.keys()), 100)) {
    const rows = rowsOf(await db.execute(sql`SELECT phone, pausedAtMs, source, byName FROM instinct_conversation_pauses
      WHERE phone IN (${sql.join(keys.flatMap(phoneForms).map(form => sql`${form}`), sql`, `)}) AND source IN ('leadflow', 'quo')`));
    for (const row of rows) {
      const key = leadPhoneKey(row.phone), at = Number(row.pausedAtMs);
      if (!key || !Number.isFinite(at) || at <= (wanted.get(key) ?? Infinity) || at <= (out.get(key)?.at ?? 0)) continue;
      if (row.source === "leadflow" && !await textWentOut(db, key, at)) continue;
      out.set(key, { at, by: typeof row.byName === "string" && row.byName.trim() ? row.byName.trim() : null });
    }
  }
  return out;
}
async function textWentOut(db: Db, key: string, at: number): Promise<boolean> {
  const forms = phoneForms(key);
  const rows = rowsOf(await db.execute(sql`SELECT ${PHONE10_INDEX_HINT} messageHistory FROM conversation_sessions
    WHERE leadPhone IN (${sql.join(forms.map(form => sql`${form}`), sql`, `)}) AND ${samePhone10(forms)} ORDER BY updatedAt DESC LIMIT 5`));
  return threadMessages(rows.map(row => row.messageHistory)).some(message => message.from === "us" && message.atMs >= at - 5_000 && message.atMs <= at + 5 * 60_000);
}

async function closeCallsAndReplies(db: Db, cards: Card[], now: number, full: boolean): Promise<{ closed: number; missed: number }> {
  const since = new Date(now - SELF_CLOSING_DAYS * DAY_MS);
  const missed = await db.select({ id: missedCalls.id, phone: missedCalls.callerPhone, at: missedCalls.calledAt }).from(missedCalls)
    .where(and(eq(missedCalls.calledBack, 0), gte(missedCalls.calledAt, since)));
  const callbacks = await db.select({ id: callbackTasks.id, phone: callbackTasks.callerPhone, at: callbackTasks.createdAt }).from(callbackTasks)
    .where(and(eq(callbackTasks.completed, 0), gte(callbackTasks.createdAt, since)));
  const replies = cards.filter(card => card.kind === TASK).map(card => { const task = metaOf(card).task; return { card, task, steps: failedReplySteps(task) }; });
  // For each phone, the earliest moment a call (talked) or a text (texted) could matter.
  const talked = new Map<string, number>(), texted = new Map<string, number>();
  const want = (map: Map<string, number>, phone: unknown, at: number | null) => {
    const key = leadPhoneKey(phone);
    if (key && at !== null) map.set(key, Math.min(map.get(key) ?? at, at));
  };
  for (const row of missed) { want(talked, row.phone, ms(row.at)); want(texted, row.phone, ms(row.at)); }
  for (const row of callbacks) want(talked, row.phone, ms(row.at));
  for (const { task, steps } of replies) for (const step of steps) want(texted, task.customerPhone, step.after);

  const oldest = talked.size ? Math.min(...Array.from(talked.values())) : now;
  const calls = await callsWith(db, Array.from(talked.keys()), full ? oldest : Math.max(oldest, now - RECENT_CALLS_MS), now);
  const texts = await staffTexts(db, texted);
  let closedMissed = 0, closed = 0;
  for (const row of missed) {
    const key = leadPhoneKey(row.phone), at = ms(row.at);
    const proof = key && at !== null ? missedCallProof(at, calls.get(key) ?? [], texts.get(key) ?? null, now) : null;
    if (proof && affected(await db.update(missedCalls).set({ calledBack: 1, calledBackAt: new Date(now), calledBackByAgentName: LEADFLOW_CLOSER, notes: closedNote(proof) })
      .where(and(eq(missedCalls.id, row.id), eq(missedCalls.calledBack, 0)))) > 0) closedMissed++;
  }
  for (const row of callbacks) {
    const key = leadPhoneKey(row.phone), at = ms(row.at);
    const proof = key && at !== null ? callbackProof(at, calls.get(key) ?? [], now) : null;
    // The callbacks list has no note of its own: the reason goes beside the name.
    if (proof && affected(await db.update(callbackTasks).set({ completed: 1, completedByAgentName: `${LEADFLOW_CLOSER}: ${proof}`.slice(0, 128), completedAt: new Date(now) })
      .where(and(eq(callbackTasks.id, row.id), eq(callbackTasks.completed, 0)))) > 0) closed++;
  }
  for (const { card, task, steps } of replies) {
    const key = leadPhoneKey(task.customerPhone), text = key ? texts.get(key) ?? null : null;
    if (text && steps.some(step => text.at > step.after) && await tickFailedReply(db, card.id, text, now)) closed++;
  }
  return { closed: closed + closedMissed, missed: closedMissed };
}

/** Ticks the "our reply didn't send" step(s) someone has since answered. The task is done only when nothing else is left on it. */
async function tickFailedReply(db: Db, taskId: number, text: StaffText, now: number): Promise<boolean> {
  const { createClaudeCustomerTaskPersistence } = await import("./instinct/claudeCustomerTasksStore");
  const persistence = createClaudeCustomerTaskPersistence();
  return db.transaction(async tx => {
    const task = persistence.parseTask(await persistence.taskRow(tx as never, taskId));
    if (task.status === "done") return false;
    const actor = { ...LEADFLOW_AI_ACTOR };
    const ready = failedReplySteps(task).filter(step => text.at > step.after);
    if (!ready.length) return false;
    for (const step of ready) {
      const item = task.items.find(candidate => candidate.id === step.id)!;
      item.completedBy = actor; item.completedAt = now;
      task.activity.push({ action: "item_completed", actor, at: now, note: item.id });
    }
    if (task.items.every(item => item.completedBy)) {
      const note = closedNote(replyProof(ready[0].after, text, now)!);
      if (task.owner?.id !== actor.id) {
        const previous = task.owner;
        task.owner = actor; task.claimedAt = now;
        task.activity.push({ action: "claimed", actor, at: now, note: previous ? `Took over from ${previous.name} (${previous.id}).` : null });
      }
      task.status = "done"; task.completedAt = now; task.completedBy = actor; task.completionNote = note;
      task.activity.push({ action: "completed", actor, at: now, note });
    }
    await persistence.saveTask(tx as never, task);
    return true;
  });
}

// ── A text that didn't arrive ───────────────────────────────────────────────────────────────────────────────────────
async function closeUndelivered(db: Db, cards: Card[], now: number): Promise<number> {
  const mine = cards.filter(card => card.kind === "sms_undelivered" && jobIdOf(card) && leadPhoneKey(metaOf(card).phone));
  if (!mine.length) return 0;
  const jobIds = unique(mine.map(card => jobIdOf(card)!));
  const oldest = new Date(Math.min(...mine.map(card => card.at)));
  const automatic = await db.select({ jobId: fieldMgmtLog.cleanerJobId, phone: fieldMgmtLog.recipientPhone, at: fieldMgmtLog.firedAt }).from(fieldMgmtLog)
    .where(and(inArray(fieldMgmtLog.cleanerJobId, jobIds), eq(fieldMgmtLog.deliveryStatus as any, "delivered"), gte(fieldMgmtLog.firedAt, oldest)));
  const typed = await db.select({ jobId: jobSmsReplies.cleanerJobId, phone: jobSmsReplies.senderPhone, at: jobSmsReplies.receivedAt }).from(jobSmsReplies)
    .where(and(inArray(jobSmsReplies.cleanerJobId, jobIds), eq(jobSmsReplies.senderType as any, "system"), eq(jobSmsReplies.deliveryStatus as any, "delivered"), gte(jobSmsReplies.receivedAt, oldest)));
  let closed = 0;
  for (const card of mine) {
    const key = leadPhoneKey(metaOf(card).phone);
    const later = [...automatic, ...typed].filter(row => row.jobId === jobIdOf(card) && leadPhoneKey(row.phone) === key && (ms(row.at) ?? 0) > card.at)
      .map(row => ms(row.at)!).sort((a, b) => a - b)[0];
    if (later && await close(db, card, `a later text reached them ${clockOf(later, now)}`, now)) closed++;
  }
  return closed;
}

// ── My Home requests ────────────────────────────────────────────────────────────────────────────────────────────────
async function closePortalRequests(db: Db, cards: Card[], now: number): Promise<number> {
  const mine = cards.filter(card => (card.kind === MOVE || card.kind === EXTRAS) && metaOf(card).publicRequestNumber);
  if (!mine.length) return 0;
  const requests: Array<typeof customerPortalServiceRequests.$inferSelect> = [];
  for (const numbers of chunks(unique(mine.map(card => String(metaOf(card).publicRequestNumber)))))
    requests.push(...await db.select().from(customerPortalServiceRequests).where(inArray(customerPortalServiceRequests.publicRequestNumber, numbers)));
  let closed = 0;
  for (const card of mine) {
    const request = requests.find(row => row.publicRequestNumber === metaOf(card).publicRequestNumber);
    if (!request) continue;
    const scope = objectOf(request.scopeSelections), bookingId = Number(scope.bookingId), whole = scope.bookingSource === "booking";
    if (!Number.isSafeInteger(bookingId) || bookingId <= 0) continue;
    const requestedAt = request.createdAt.getTime();
    // Visits are stamped to the second, requests to the millisecond.
    const changedAt = (row: { updatedAt: Date }) => row.updatedAt.getTime() + 999;
    const rows = await db.select({ id: leadflowJobs.id, jobDate: leadflowJobs.jobDate, serviceDateTime: leadflowJobs.serviceDateTime, status: leadflowJobs.bookingStatus,
      extras: leadflowJobs.extras, updatedAt: leadflowJobs.updatedAt }).from(leadflowJobs).where(whole ? eq(leadflowJobs.bookingId, bookingId) : eq(leadflowJobs.id, bookingId));
    const originalDate = /^\d{4}-\d{2}-\d{2}/.exec(String(scope.originalSchedule ?? ""))?.[0];
    let proof: string | null = null;
    if (card.kind === MOVE && originalDate) {
      const visits: BookedVisit[] = rows.map(row => ({ id: row.id, date: row.jobDate, time: operationalBookingLocalTime(row.serviceDateTime ?? null, TIME_ZONE),
        active: isActiveVisit(row.status), changedAt: changedAt(row) }));
      proof = movedAsAsked({ originalDate, date: request.requestedLocalDate, time: request.requestedLocalTime, requestedAt }, visits);
    } else if (card.kind === EXTRAS && Array.isArray(scope.extras)) {
      const asked = scope.extras.map((extra: any) => ({ id: String(extra?.id ?? ""), label: String(extra?.label ?? ""), quantity: Number(extra?.quantity) || 1 }));
      // Only a visit or booking changed after they asked can prove it was added for them.
      const visit = rows.find(row => (!whole || row.jobDate === originalDate) && isActiveVisit(row.status) && changedAt(row) > requestedAt);
      proof = visit ? extrasAsAsked(asked, readExtras(visit.extras)) : null;
      if (!proof && whole) {
        const [booking] = await db.select({ extras: bookings.extras, status: bookings.status, updatedAt: bookings.updatedAt }).from(bookings).where(eq(bookings.id, bookingId)).limit(1);
        if (booking && booking.updatedAt.getTime() > requestedAt && !/cancel|expired/i.test(String(booking.status))) proof = extrasAsAsked(asked, readExtras(booking.extras));
      }
    }
    if (proof && await close(db, card, proof, now)) closed++;
  }
  return closed;
}

// ── Changed in Launch27 ─────────────────────────────────────────────────────────────────────────────────────────────
async function closeMatchedLaunch27(db: Db, cards: Card[], now: number): Promise<number> {
  const mine = cards.filter(card => card.kind === LAUNCH27_CHANGE_CARD_ACTION).map(card => ({ card, meta: metaOf(card) as Launch27ChangeCardMeta })).filter(({ meta }) => {
    // A cleaning whose day has passed proves nothing any more: only staff can say what happened.
    const days = [meta.from?.date, meta.to?.date].filter((date): date is string => Boolean(date));
    return Number(meta.bookingId) > 0 && days.length > 0 && days.every(date => date >= dayOf(now));
  });
  if (!mine.length) return 0;
  const rows = await db.select({ id: leadflowJobs.id, bookingId: leadflowJobs.bookingId, jobDate: leadflowJobs.jobDate, serviceDateTime: leadflowJobs.serviceDateTime,
    status: leadflowJobs.bookingStatus, launch27BookingId: leadflowJobs.launch27BookingId }).from(leadflowJobs)
    .where(and(inArray(leadflowJobs.bookingId, unique(mine.map(({ meta }) => meta.bookingId))), gte(leadflowJobs.jobDate, dayOf(now))));
  let closed = 0;
  for (const { card, meta } of mine) {
    const { from, to } = meta;
    const visits = rows.filter(row => row.bookingId === meta.bookingId && isActiveVisit(row.status))
      .map(row => ({ id: row.id, date: row.jobDate, time: operationalBookingLocalTime(row.serviceDateTime ?? null, TIME_ZONE), launch27BookingId: row.launch27BookingId }));
    let matches = false;
    if (meta.kind === "moved" && from && to) {
      matches = alreadyInLeadFlow({ kind: "moved", bookingId: meta.bookingId, launch27Key: meta.launch27Key, from, to }, visits)
        && (from.date !== to.date || visits.some(visit => visit.date === to.date && visit.time === to.time));
    } else if (meta.kind === "added" && to) {
      matches = visits.some(visit => visit.date === to.date);
    } else if (meta.kind === "cancelled" && from) {
      // The visit itself must be cancelled or moved off that day; one that was cleaned after all also leaves the open list.
      const own = rows.find(row => row.id === meta.leadflowJobId);
      matches = Boolean(own) && (own!.jobDate !== from.date || /cancel|skip/i.test(String(own!.status ?? ""))) && !visits.some(visit => visit.date === from.date);
    }
    if (!matches) continue;
    const resolution = JSON.stringify({ outcome: "matched", by: LEADFLOW_CLOSER, at: now });
    const won = affected(await db.execute(sql`UPDATE ops_chat_messages SET metadata = JSON_SET(metadata, '$.resolution', CAST(${resolution} AS JSON)), cardStatus = 'resolved',
      activeDedupKey = NULL, lastActivityAt = ${now} WHERE id = ${card.id} AND cardStatus = 'active' AND JSON_EXTRACT(metadata, '$.resolution') IS NULL`)) > 0;
    if (!won) continue;
    closed++;
    // Cards from before 2026-12-27 also have a task; the card's own finish closes it.
    if (meta.taskId) await resolveLaunch27ChangeCard(db, card.id, "matched", LEADFLOW_CLOSER, now, { ...LEADFLOW_AI_ACTOR });
  }
  return closed;
}

// ── Gmail and the Launch27 sync ─────────────────────────────────────────────────────────────────────────────────────
async function closeWorkingAgain(db: Db, cards: Card[], now: number): Promise<number> {
  let closed = 0;
  const gmail = cards.filter(card => GMAIL.includes(card.kind));
  if (gmail.length) {
    const [check] = await db.select({ result: cronHeartbeats.resultSummary, at: cronHeartbeats.ranAt }).from(cronHeartbeats)
      .where(eq(cronHeartbeats.jobName, "gmail-health-check")).orderBy(desc(cronHeartbeats.ranAt)).limit(1);
    const [state] = await db.select({ until: gmailState.watchExpiration }).from(gmailState).where(eq(gmailState.id, 1)).limit(1);
    const checkedAt = check?.result?.startsWith("ok") ? ms(check.at) : null;
    for (const card of gmail) {
      const proof = card.kind === "gmail_reauth_required"
        ? checkedAt !== null && checkedAt > card.at ? `Gmail sign-in works again, checked ${clockOf(checkedAt, now)}` : null
        // Inbox alerts are renewed for days at a time; the warning itself comes up when less than two days are left.
        : (state?.until ?? 0) > now + 2 * DAY_MS ? "Gmail inbox alerts are renewed" : null;
      if (proof && await close(db, card, proof, now)) closed++;
    }
  }
  const sync = cards.filter(card => card.kind === "sync_mismatch" && metaOf(card).date);
  if (sync.length) {
    const clean = (await db.select(COLUMNS).from(opsChatMessages).where(and(eq(opsChatMessages.channel, "command"), eq(opsChatMessages.quickAction, "sync_ok"),
      gte(opsChatMessages.createdAt, new Date(Math.min(...sync.map(card => card.at))))))).map(toCard);
    for (const card of sync) {
      const later = clean.find(row => row.at > card.at && metaOf(row).date === metaOf(card).date);
      if (later && await close(db, card, `the sync for that day matched ${clockOf(later.at, now)}`, now)) closed++;
    }
  }
  return closed;
}

// ── The check ───────────────────────────────────────────────────────────────────────────────────────────────────────
export type SelfClosingDeps = { broadcast: (event: string, data?: Record<string, unknown>) => void; /** For tests: the AI teammates' switch. */ teammatesOn?: () => Promise<boolean> };

/** One look at the open cards. Returns how many were closed. */
export async function closeHandledCards(db: Db, now: number, deps: SelfClosingDeps): Promise<number> {
  const { cards: open, full } = await openCards(db, now);
  let closed = 0, missed = 0, failed = false;
  const waiting = await stillWithTeammate(db, open, now, deps.teammatesOn).catch(error => {
    // Not known who is working on what: the new cards wait for the next check.
    failed = true;
    console.error("[SelfClosing] teammates' cards not checked this time:", error instanceof Error ? error.message.slice(0, 200) : "unknown");
    return new Set(open.filter(card => TEAMMATE_FIRST.includes(card.kind) && now - card.at < HOUR_MS).map(card => card.id));
  });
  const cards = open.filter(card => !waiting.has(card.id));
  const step = async (name: string, run: () => Promise<number>) => {
    try { closed += await run(); } catch (error) {
      failed = true;
      console.error(`[SelfClosing] ${name} not checked this time:`, error instanceof Error ? error.message.slice(0, 200) : "unknown");
    }
  };
  await step("team arrivals", () => closeArrivals(db, cards, now));
  await step("calls and replies", async () => { const result = await closeCallsAndReplies(db, cards, now, full); missed = result.missed; return result.closed; });
  await step("undelivered texts", () => closeUndelivered(db, cards, now));
  await step("My Home requests", () => closePortalRequests(db, cards, now));
  await step("Launch27 changes", () => closeMatchedLaunch27(db, cards, now));
  await step("Gmail and sync", () => closeWorkingAgain(db, cards, now));
  // A part that failed on the full read is read in full again next minute.
  if (failed && full) forgetOpenCards();
  if (closed) deps.broadcast("task_update", { channel: "command" });
  if (missed) deps.broadcast("missed_call_resolved");
  return closed;
}

let running = false;
/** The every-minute step (server/internalCron.ts). Never throws; a slow check is never started twice. */
export async function closeHandledCardsLive(): Promise<number> {
  if (running) return 0;
  running = true;
  try {
    const [{ getDb }, { broadcastOpsUpdate }] = await Promise.all([import("./db"), import("./sseBroadcast")]);
    const db = await getDb();
    return db ? await closeHandledCards(db, Date.now(), { broadcast: (event, data) => broadcastOpsUpdate(event as any, data as any) }) : 0;
  } catch (error) {
    forgetOpenCards();
    console.error("[SelfClosing] check stopped:", error instanceof Error ? error.message.slice(0, 200) : "unknown");
    return 0;
  } finally { running = false; }
}
