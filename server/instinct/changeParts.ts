// One request, one card, one agent (owner-approved 2026-12-29, "Build both fixes": "All changes from one text or call go on
// one card with one owner. It stays open until every part is done. A repeat of the same request joins the open card.").
//
// The booking-change steps (check, make, verify, texts) work on one task row and its one change record, and stay exactly as
// they are. A card's first change is on the card itself. Each other change is made by a hidden row (a "part": channel
// CHANGE_PART_CHANNEL, replyToId = the card), which no board, list, count or AI teammate ever shows or picks up. The card
// has a step for every part (its id names the part), ticked when the part is done. No table changes, no new stored fields.
//
// Lock order: the conversation, then the card, then its parts. The change steps lock a change record and its own row only.
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { LEADFLOW_AI_ACTOR, bookingActionKey, bookingActionRecordSchema, dismissedBookingActionKey, type BookingActionRecord } from "../../shared/claudeBookingActions";
import { ADDED_STEP_ID, CHANGE_PART_CHANNEL, CLAUDE_CUSTOMER_TASK_ACTION, addedStepId, changeFlagOf, changeFlagStepId, changePartIdOf, changePartIds, changePartStepId, isDecisionStep,
  type ChangeFlagKind, type CustomerReplyPlan, type CustomerTask, type TaskActor } from "../../shared/claudeCustomerTasks";
import { attachProposedBookingAction } from "./claudeBookingActions";
import { addToOpenTask, createClaudeCustomerTaskPersistence } from "./claudeCustomerTasksStore";

type Tx = Parameters<typeof attachProposedBookingAction>[0];
type Q = { execute(query: ReturnType<typeof sql>): Promise<unknown> };
type Identity = Parameters<ReturnType<typeof createClaudeCustomerTaskPersistence>["createTask"]>[1];
type AttachOptions = Parameters<typeof attachProposedBookingAction>[4];

const rowsOf = (result: unknown): Record<string, any>[] => (Array.isArray(result) && Array.isArray(result[0]) ? result[0] : (result as Record<string, any>[]) ?? []);
const decode = (value: unknown): any => { if (typeof value !== "string") return value; try { return JSON.parse(value); } catch { return null; } };
const hash10 = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 10);
const persistence = createClaudeCustomerTaskPersistence();

/** The change records of these task rows, by task id (dismissed ones are not included). */
export async function recordsOf(q: Q, taskIds: number[]): Promise<Map<number, { rowId: number; record: BookingActionRecord }>> {
  const found = new Map<number, { rowId: number; record: BookingActionRecord }>();
  if (!taskIds.length) return found;
  for (const row of rowsOf(await q.execute(sql`SELECT id, metadata FROM ops_chat_messages
    WHERE activeDedupKey IN (${sql.join(taskIds.map(id => sql`${bookingActionKey(id)}`), sql`, `)})`))) {
    const parsed = bookingActionRecordSchema.safeParse(decode(row.metadata));
    if (parsed.success) found.set(parsed.data.taskId, { rowId: Number(row.id), record: parsed.data });
  }
  return found;
}
export const changeTaskIds = (card: Pick<CustomerTask, "id" | "items">) => [card.id, ...changePartIds(card)];

// ───────────────────────── the same change asked again ─────────────────────────
const words = (value: string | null | undefined) => (value ?? "").toLowerCase().replace(/[\s.,!?;:'"“”‘’()-]+/g, " ").trim();
/** The new request asks for what this record already is. A repeat without a time matches the time asked before. */
export function sameChange(before: BookingActionRecord["request"], again: BookingActionRecord["request"]): boolean {
  return before.type === again.type && before.visitDate === again.visitDate && (before.newDate ?? null) === (again.newDate ?? null)
    && (!again.newTime || again.newTime === before.newTime) && (before.scope ?? "visit") === (again.scope ?? "visit")
    && words(before.instructions) === words(again.instructions) && words(before.teamName) === words(again.teamName)
    && JSON.stringify((before.extras ?? []).map(extra => [extra.id, extra.action, extra.quantity])) === JSON.stringify((again.extras ?? []).map(extra => [extra.id, extra.action, extra.quantity]));
}
const OFF = new Set(["cancel_visit", "skip_visit"]); // cancelling one recurring cleaning is a skip
/** The open card that already has this very change (any day, and a phone call's card too), or null. Only a first look at the
 * proposal as Instinct wrote it; addChangePart then compares the change itself. */
export async function openCardWithChange(tx: Tx, cards: CustomerTask[], change: unknown): Promise<CustomerTask | null> {
  const asked = (Array.isArray(change) ? change.map(entry => (entry as { action?: unknown })?.action) : [change])
    .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object");
  if (!asked.length || !cards.length) return null;
  const records = await recordsOf(tx, cards.flatMap(changeTaskIds));
  return cards.find(card => changeTaskIds(card).some(id => {
    const request = records.get(id)?.record.request;
    return request && asked.some(want => (want.type === request.type || (OFF.has(String(want.type)) && OFF.has(request.type)))
      && want.visitDate === request.visitDate && (request.type !== "reschedule_visit" || want.newDate === request.newDate)
      // Notes and team changes on the same cleaning are often different requests: those only join today's card.
      && (OFF.has(request.type) || request.type === "reschedule_visit" || request.type === "book_again"));
  })) ?? null;
}

// ───────────────────────── adding a change to a card ─────────────────────────
export type AddedChange = {
  /** added: a new change on the card, `partId` makes it. already: the card has this very change. unusable: the card says why. */
  outcome: "added" | "already" | "unusable"; partId: number | null;
  /** With unusableElsewhere: the steps to put on a card of their own. */
  unusable?: Array<{ title: string; evidenceQuote: string }>;
};
/** Adds one booking change to a card, inside the caller's transaction. `stepId`: the card's own step for it (its first
 * message); without it, a step is added that quotes the later text. */
export async function addChangePart(tx: Tx, cardId: number, input: { identity: Identity; replyText: string; item: { title: string; evidenceQuote: string };
  change: unknown; sourceText: string; key: string; stepId?: string; options?: AttachOptions;
  /** An AI teammate makes the change now: a change still waiting on the card is made by them, not left as it is. */
  runAgain?: boolean;
  /** A change that can't be used is handed back instead of becoming a step of this card. */
  unusableElsewhere?: boolean }, now = Date.now()): Promise<AddedChange> {
  const partId = await persistence.createTask(tx, input.identity, { replyText: input.replyText, task: { title: input.item.title, items: [input.item] } }, input.key, cardId);
  if (partId === null) throw new Error("BOOKING_CHANGE_PART_NOT_CREATED");
  const attached = await attachProposedBookingAction(tx, { id: partId, items: [{ id: "item-1", evidenceQuote: input.item.evidenceQuote }] }, input.change, input.sourceText, input.options);
  const card = persistence.parseTask(await persistence.taskRow(tx, cardId));
  const later = input.stepId ? undefined : { keyHash: hash10(input.key), at: now };
  const step = input.stepId ? card.items.find(item => item.id === input.stepId) : undefined;
  const push = (id: string, title: string, done: boolean) => {
    card.items.push({ id, title, evidenceQuote: input.item.evidenceQuote || input.sourceText, completedBy: done ? { ...LEADFLOW_AI_ACTOR } : null, completedAt: done ? now : null });
    if (done) card.activity.push({ action: "item_completed", actor: { ...LEADFLOW_AI_ACTOR }, at: now, note: id });
  };
  const drop = () => tx.execute(sql`DELETE FROM ops_chat_messages WHERE id = ${partId} AND channel = ${CHANGE_PART_CHANNEL}`);
  const save = async () => {
    await persistence.saveTask(tx, card);
    // A later text brings the card back to the bottom of the board, like any other work added to it.
    if (later) await tx.execute(sql`UPDATE ops_chat_messages SET createdAt = ${new Date(now)} WHERE id = ${card.id}`);
    // And a new message on the board about it, so it isn't buried in the card (owner, 2026-12-30). One per later text.
    if (later) await (await import("./cardUpdates")).announceCardNews(tx, card, { key: input.key, text: input.sourceText }, now);
  };
  if (!attached) {
    // Not usable: staff do it by hand from the card's own step, with the reason beside it.
    const part = persistence.parseTask(await persistence.taskRow(tx, partId));
    await drop();
    if (input.unusableElsewhere) return { outcome: "unusable", partId: null, unusable: part.items.map(item => ({ title: item.title, evidenceQuote: item.evidenceQuote })) };
    if (!step && later) push(addedStepId("added", later.keyHash, now, 1), input.item.title, false);
    for (const note of part.items.slice(1)) {
      const same = card.items.some(item => item.title === note.title);
      if (!same) card.items.push({ ...note, id: card.items.some(item => item.id === note.id) ? `${note.id}-${partId}` : note.id });
    }
    await save();
    return { outcome: "unusable", partId: null };
  }
  const records = await recordsOf(tx, [...changeTaskIds(card), partId]);
  const mine = records.get(partId)!;
  const before = Array.from(records.values()).find(entry => entry.record.taskId !== partId && sameChange(entry.record.request, mine.record.request));
  if (before) {
    const old = before.record;
    const oldStep = card.items.find(item => old.taskId === card.id ? item.id === old.itemId : changePartIdOf(item.id) === old.taskId);
    // Asked again after LeadFlow tried and couldn't: it is tried again, on the same step. Never once it was made, staff
    // changed or ticked it, or while it runs or waits for an OK (an AI teammate asked to make it does make it then).
    const again = old.status === "proposed" && old.source === "claude" && old.revision === 1 && !oldStep?.completedBy
      && (Boolean(old.autopilot) || input.runAgain === true);
    if (!again || !await dismissForRetry(tx, before.rowId, old, now)) {
      await tx.execute(sql`DELETE FROM ops_chat_messages WHERE id = ${mine.rowId} AND activeDedupKey = ${bookingActionKey(partId)}`);
      await drop();
      if (step && step !== oldStep) { step.completedBy = { ...LEADFLOW_AI_ACTOR }; step.completedAt = now; card.activity.push({ action: "item_completed", actor: { ...LEADFLOW_AI_ACTOR }, at: now, note: step.id }); }
      else if (later) push(addedStepId("again", later.keyHash, now, 1), `Asked again: ${input.item.title}`, true);
      await save();
      return { outcome: "already", partId: null };
    }
    if (oldStep) {
      oldStep.id = changePartStepId(partId, later);
      if (later) oldStep.evidenceQuote = input.item.evidenceQuote || input.sourceText;
      if (step && step !== oldStep) card.items = card.items.filter(item => item !== step);
      await save();
      return { outcome: "added", partId };
    }
  }
  if (step) step.id = changePartStepId(partId);
  else push(changePartStepId(partId, later), input.item.title, false);
  await save();
  return { outcome: "added", partId };
}
/** The earlier try is kept as dismissed (its history stays), only while nothing was made: checked with the record locked. */
async function dismissForRetry(tx: Tx, rowId: number, record: BookingActionRecord, now: number): Promise<boolean> {
  const [row] = rowsOf(await tx.execute(sql`SELECT metadata FROM ops_chat_messages WHERE id = ${rowId} AND activeDedupKey = ${bookingActionKey(record.taskId)} FOR UPDATE`));
  const fresh = bookingActionRecordSchema.safeParse(decode(row?.metadata));
  if (!fresh.success || fresh.data.status !== "proposed" || fresh.data.revision !== record.revision) return false;
  const next = bookingActionRecordSchema.parse({ ...fresh.data, history: [...fresh.data.history,
    { action: "dismissed", actor: { ...LEADFLOW_AI_ACTOR }, at: now, note: "Asked again: tried again on the same card" }] });
  await tx.execute(sql`UPDATE ops_chat_messages SET metadata = ${JSON.stringify(next)}, activeDedupKey = ${dismissedBookingActionKey(record.taskId, now)},
    cardStatus = 'dismissed', lastActivityAt = ${now} WHERE id = ${rowId}`);
  return true;
}
/** A later text with booking changes, onto the person's open card: every change as a change of that card, the rest as steps.
 * When a teammate or a person already took the card, nobody would start on new work there (see roomOnCard): what LeadFlow
 * doesn't do itself then gets its own card. Returns that card's id, or null when there is none. */
export async function addRequestToOpenCard(tx: Tx, card: CustomerTask, input: { identity: Identity; plan: CustomerReplyPlan; key: string }, now = Date.now()): Promise<number | null> {
  const task = input.plan.task!, sourceText = input.identity.sourceText;
  if (card.items.some(item => ADDED_STEP_ID.exec(item.id)?.[2] === hash10(input.key))) return null;
  const room = await roomOnCard(tx, card);
  const single = task.bookingAction as { evidenceQuote?: unknown };
  const changes = Array.isArray(task.bookingAction) ? task.bookingAction as Array<{ itemIndex: number; action: unknown }>
    : [{ itemIndex: task.items.length === 1 ? 0 : task.items.findIndex(item => item.evidenceQuote === single.evidenceQuote), action: task.bookingAction }];
  const withChange = new Set(changes.map(entry => entry.itemIndex));
  const rest = task.items.filter((_, index) => !withChange.has(index)), own: Array<{ title: string; evidenceQuote: string }> = [];
  if (rest.length && room.hasChange && !room.free) own.push(...rest);
  else if (rest.length) await addToOpenTask(tx, card, { key: input.key, sourceMessageId: input.identity.sourceMessageId, text: sourceText, items: rest.map(item => ({ title: item.title })) }, now);
  for (let n = 0; n < changes.length; n++) {
    const item = task.items[changes[n].itemIndex] ?? { title: task.title, evidenceQuote: sourceText };
    // The step quotes the whole later text: that is how the card keeps it (see taskLaterMessages). Its change keeps its own quote.
    const added = await addChangePart(tx, card.id, { identity: input.identity, replyText: input.plan.replyText, item: { title: item.title, evidenceQuote: sourceText },
      change: changes[n].action, sourceText, key: `${input.key}:change-${n + 1}`, unusableElsewhere: !room.free }, now);
    if (added.unusable) own.push(...added.unusable);
  }
  if (!own.length) return null;
  const title = own.length === 1 ? own[0].title : `${own[0].title} (+${own.length - 1} more)`;
  return persistence.createTask(tx, input.identity, { replyText: input.plan.replyText,
    task: { title, items: own.map(item => ({ title: item.title, evidenceQuote: item.evidenceQuote || sourceText })) } }, input.key);
}

// ───────────────────────── the card follows its changes ─────────────────────────
/** Lines that keep a finished change's card open for staff (possible fee, schedule conflict, money on a cancelled booking); a
 * short gap and an untold customer are read in flagLines. */
export const isStaffWarning = (line: string): boolean => /^(Fee check:|Possible schedule conflict:|Money on this booking)/.test(line);
const made = (record: BookingActionRecord) => record.autopilot?.outcome === "resolved";
/** The change was made without telling the customer, and nobody chose that (./bookingAutopilot says it differently then).
 * Instructions and team changes need no message to them. */
export const UNTOLD_LINE = "The customer was not texted (not asked to).";
/** The customer asked for it, and LeadFlow's confirmation to them couldn't be sent. */
export const UNTOLD_FAILED_LINE = "The confirmation to the customer couldn't be sent.";
const TELLS_CUSTOMER = new Set(["reschedule_visit", "skip_visit", "cancel_visit"]);
const needsTelling = (record: BookingActionRecord) => TELLS_CUSTOMER.has(record.request.type) || Boolean(record.execution?.change?.extras);
/** A finished change's lines for staff, by kind. Each kind is one step of the card. */
export function flagLines(record: BookingActionRecord): Map<ChangeFlagKind, string[]> {
  const lines = new Map<ChangeFlagKind, string[]>();
  for (const line of made(record) ? record.autopilot!.done.filter(isStaffWarning) : []) {
    // Late fees are no longer asked about (owner, 2026-12-30): an older change's fee line makes no step.
    if (line.startsWith("Fee check:")) continue;
    const kind: ChangeFlagKind = line.startsWith("Fee check:") ? "fee" : line.startsWith("Money") ? "money" : "conflict";
    lines.set(kind, [...(lines.get(kind) ?? []), line]);
  }
  // Hidden notes until 2026-12-30 (owner-approved: "show \"customer not told\" and \"short gap\" as steps").
  for (const line of made(record) ? record.autopilot!.done : []) {
    if (line.startsWith("Note: Short gap:")) lines.set("gap", [line.slice("Note: ".length)]);
    else if ((line.startsWith(UNTOLD_LINE) || line.startsWith(UNTOLD_FAILED_LINE)) && needsTelling(record)) lines.set("untold", [record.autopilot!.done[0]!]);
  }
  return lines;
}
/** Made, and every flag on it answered: its step on the card is ticked. A flag without a step yet is not answered. */
const clear = (record: BookingActionRecord, items: CustomerTask["items"], all: readonly BookingActionRecord[] = []) => (made(record) || toldByLater(record, all) > 0)
  && Array.from(flagLines(record).keys()).every(kind => items.some(item => item.id === changeFlagStepId(kind, record.taskId) && item.completedBy));
/** When a later change on the same cleaning texted the customer its confirmation (0: none did). That text gives them the final
 * date and time, so an earlier change's own text no longer matters (owner, 2026-12-30: a card left open by "not texted" after
 * the customer was texted the newer time). */
function laterToldAt(record: BookingActionRecord, all: readonly BookingActionRecord[]): number {
  const jobId = record.execution?.jobId, madeAt = record.execution?.at ?? 0;
  if (!jobId) return 0;
  return Math.max(0, ...all.filter(other => other !== record && other.taskId !== record.taskId && other.execution?.jobId === jobId
    && other.confirmation?.status === "sent" && (other.confirmation.at ?? 0) > madeAt).map(other => other.confirmation!.at ?? 0));
}
const UNSENT_ONLY = /^The customer confirmation (was not sent|may have been sent)/;
/** A change that was made and checked, where only its own text to the customer was left, answered by a later change's text. */
function toldByLater(record: BookingActionRecord, all: readonly BookingActionRecord[]): number {
  const auto = record.autopilot;
  if (record.status !== "verified" || auto?.outcome !== "open" || !auto.remaining.length || !auto.remaining.every(line => UNSENT_ONLY.test(line))) return 0;
  return laterToldAt(record, all);
}
export const conflictTitle = (found: string[]) => `Fix the schedule conflict: ${found.join(" ")}`;
function flagTitle(kind: ChangeFlagKind, record: BookingActionRecord, lines: string[]): string {
  if (kind === "gap") return lines[0]!.replace(/ Ask the customer whether to keep it or adjust the schedule\.$/, " Keep both, or adjust the schedule?");
  if (kind === "untold") return `Tell the customer about this change (LeadFlow didn't text them): ${lines[0]}`;
  if (kind === "conflict") return conflictTitle(lines.map(line => line.replace(/^Possible schedule conflict:\s*/, "")));
  if (kind === "money") return `Check the money on this booking: ${lines.map(line => line.replace(/^Money on this booking:\s*/, "").split(/[.;] Nothing is refunded/)[0]).join("; ")}`;
  return `Late fee? This was ${record.request.type === "reschedule_visit" ? "moved" : "cancelled"} less than 24 hours before the visit. Nothing was charged.`;
}
/** Puts each flag of the card's finished changes on the card as a step (once). A late fee is already answered when the change
 * came from us (./changeFlags ourDoing). True when something was added. */
export async function addFlagSteps(tx: Tx, card: CustomerTask, records: Iterable<{ record: BookingActionRecord }>, now: number): Promise<boolean> {
  let added = false;
  for (const { record } of Array.from(records)) for (const [kind, lines] of Array.from(flagLines(record))) {
    const id = changeFlagStepId(kind, record.taskId);
    if (card.items.some(item => item.id === id)) continue;
    const ours = kind === "fee" ? await (await import("./changeFlags")).ourDoing(tx as never, record) : null;
    card.items.push({ id, title: ours ? `No late fee: ${ours}` : flagTitle(kind, record, lines), evidenceQuote: lines.join(" "),
      completedBy: ours ? { ...LEADFLOW_AI_ACTOR } : null, completedAt: ours ? now : null });
    if (ours) card.activity.push({ action: "item_completed", actor: { ...LEADFLOW_AI_ACTOR }, at: now, note: id });
    added = true;
  }
  return added;
}
/** Every step ticked, every change made, every flag answered. */
export async function nothingLeftOnCard(tx: Tx, card: CustomerTask): Promise<boolean> {
  const all = Array.from((await recordsOf(tx, changeTaskIds(card))).values(), entry => entry.record);
  return card.items.every(item => item.completedBy) && all.every(record => clear(record, card.items, all));
}
export function markCardDone(card: CustomerTask, closer: TaskActor, now: number): void {
  const actor = { id: closer.id, name: closer.name };
  if (card.owner?.id !== actor.id) { card.owner = actor; card.claimedAt = now; card.activity.push({ action: "claimed", actor, at: now, note: null }); }
  card.status = "done"; card.completedAt = now; card.completedBy = actor; card.completionNote = null;
  card.activity.push({ action: "completed", actor, at: now, note: null });
}

/** An earlier change on the card whose customer wasn't told, and a later change on the same cleaning whose confirmation did
 * go out: that text gave them the final date and time, so the earlier "tell the customer" step is answered (owner,
 * 2026-12-30, on a card left open with "riz hasn't been texted" after Riz was texted the newer time). Returns when that
 * confirmation went out (0 when nothing was answered). */
export function answerToldLater(card: CustomerTask, records: Iterable<{ record: BookingActionRecord }>, actor: TaskActor, now: number): number {
  const all = Array.from(records, (entry) => entry.record);
  let toldAt = 0;
  for (const earlier of all) {
    const step = card.items.find(item => item.id === changeFlagStepId("untold", earlier.taskId) && !item.completedBy);
    const at = step ? laterToldAt(earlier, all) : toldByLater(earlier, all);
    if (!at) continue;
    if (step) {
      step.completedBy = { id: actor.id, name: actor.name }; step.completedAt = now; step.title = "The customer knows about this change";
      card.activity.push({ action: "item_completed", actor: { id: actor.id, name: actor.name }, at: now, note: step.id });
    }
    toldAt = Math.max(toldAt, at);
  }
  return toldAt;
}
const AI_OWNER = /-ai$/;

/** Ticks the card's step of each finished change, and gives an unclaimed card to the person who approved one of them. With
 * `closer` (the automatic run): closes the card, in that name, once every step is ticked and no change needs staff; someone
 * who claimed it meanwhile keeps it. Never throws: the change itself is already saved. */
export async function settleChangeCard(db: { transaction: any }, taskId: number, closer: TaskActor | null = null): Promise<void> {
  let withdraw: { cardId: number; before: number } | null = null;
  try {
    await db.transaction(async (tx: Tx) => {
      const [row] = rowsOf(await tx.execute(sql`SELECT id, channel, replyToId FROM ops_chat_messages WHERE id = ${taskId} AND quickAction = ${CLAUDE_CUSTOMER_TASK_ACTION}`));
      const card = persistence.parseTask(await persistence.taskRow(tx, row?.channel === CHANGE_PART_CHANNEL ? Number(row.replyToId) : taskId));
      if (card.status === "done") return;
      const partIds = changePartIds(card);
      if (!partIds.length && !closer) return;
      const now = Date.now();
      let changed = false;
      const parts = partIds.length ? rowsOf(await tx.execute(sql`SELECT * FROM ops_chat_messages WHERE channel = ${CHANGE_PART_CHANNEL}
        AND id IN (${sql.join(partIds.map(id => sql`${id}`), sql`, `)})`)).map(part => persistence.parseTask(part)) : [];
      for (const part of parts) {
        const step = card.items.find(item => changePartIdOf(item.id) === part.id), own = part.items[0];
        if (step && !step.completedBy && own.completedBy && own.completedAt !== null) {
          step.completedBy = own.completedBy; step.completedAt = own.completedAt; changed = true;
          card.activity.push({ action: "item_completed", actor: own.completedBy, at: own.completedAt, note: step.id });
        }
        if (card.status === "unclaimed" && part.owner && !part.owner.id.endsWith("-ai")) {
          card.owner = part.owner; card.status = "claimed"; card.claimedAt = now; changed = true;
          card.activity.push({ action: "claimed", actor: part.owner, at: now, note: "Claimed to execute the booking change." });
        }
      }
      if (closer) {
        const records = await recordsOf(tx, changeTaskIds(card));
        if (await addFlagSteps(tx, card, records.values(), now)) changed = true;
        // The card's own AI teammate (Maya, who has it) closes it in her name; a person who claimed it keeps it.
        const aiOwner = card.owner && AI_OWNER.test(card.owner.id) ? card.owner : null;
        const toldAt = answerToldLater(card, records.values(), aiOwner ?? closer, now);
        if (toldAt) { changed = true; withdraw = { cardId: card.id, before: toldAt }; }
        if ((!card.owner || card.owner.id === closer.id || aiOwner) && await nothingLeftOnCard(tx, card)) { markCardDone(card, aiOwner ?? closer, now); changed = true; }
      }
      if (!changed) return;
      await persistence.saveTask(tx, card);
      if ((card as CustomerTask).status === "done") await finishParts(tx, card, card.completedBy!);
    });
    // A text still waiting on the card from before would tell them an older time: it no longer goes out.
    const stale = withdraw as { cardId: number; before: number } | null;
    if (stale) await (await import("../maya/cardSends")).withdrawCardSends(db as never, stale.cardId, stale.before);
  } catch (error) {
    console.error(`[OneCard] card of change ${taskId} not brought up to date:`, error instanceof Error ? error.message.slice(0, 300) : "unknown");
  }
}
/** The card was marked done: its hidden rows are finished with it (nothing is changed on any booking). */
export async function finishParts(tx: Tx, card: CustomerTask, actor: TaskActor): Promise<void> {
  for (const id of changePartIds(card)) {
    const [row] = rowsOf(await tx.execute(sql`SELECT * FROM ops_chat_messages WHERE id = ${id} AND channel = ${CHANGE_PART_CHANNEL} FOR UPDATE`));
    if (!row) continue;
    const part = persistence.parseTask(row);
    if (part.status === "done") continue;
    const now = Date.now();
    for (const item of part.items) if (!item.completedBy) { item.completedBy = actor; item.completedAt = now; }
    part.owner = actor; part.claimedAt = now; part.status = "done"; part.completedAt = now; part.completedBy = actor;
    part.activity.push({ action: "completed", actor, at: now, note: `With task #${card.id}` });
    await persistence.saveTask(tx, part);
  }
}

/** Some change on this card still needs a person: not made, not checked, or made with a warning. `telling`: a message to the
 * customer waits on the card for a click (../maya/cardSends), so "customer not told" is settled by that click. */
export async function changesNeedStaff(db: Q, current: CustomerTask, telling = false): Promise<boolean> {
  const card = telling ? { ...current, items: current.items.map(item => (!item.completedBy && changeFlagOf(item.id)?.kind === "untold" ? { ...item, completedBy: { ...LEADFLOW_AI_ACTOR } } : item)) } : current;
  // A change a person approved themselves (made and checked, no automatic run that got stuck) is theirs: nothing more here.
  const all = Array.from((await recordsOf(db, changeTaskIds(card))).values(), entry => entry.record);
  return all.some((record) => !clear(record, card.items, all)
    && (made(record) || !["verified", "closed"].includes(record.status) || record.autopilot?.outcome === "open"));
}
/** Which of these task cards an AI teammate may pick up: no booking change on it; or LeadFlow is finished with every change
 * (made it, or left it to staff) and another step is still open (a fee or money on the booking is a person's to answer). A change that couldn't be used has no record: its step is
 * work for the teammate too, as it was on a card of its own. */
export async function leftoversReady(db: Q, cards: Array<{ id: number; metadata?: unknown }>): Promise<Set<number>> {
  const tasks = cards.map(card => {
    const items = decode(card.metadata)?.task?.items;
    return { id: card.id, items: (Array.isArray(items) ? items : []) as Array<{ id: string; completedBy?: unknown }> };
  });
  const ids = tasks.flatMap(task => changeTaskIds(task as never));
  if (!ids.length) return new Set();
  const records = await recordsOf(db, ids);
  // A change whose record can't be read still keeps its card with staff, as before.
  const keys = new Set(rowsOf(await db.execute(sql`SELECT activeDedupKey FROM ops_chat_messages
    WHERE activeDedupKey IN (${sql.join(ids.map(id => sql`${bookingActionKey(id)}`), sql`, `)})`)).map(row => String(row.activeDedupKey)));
  return new Set(tasks.filter(task => {
    const own = changeTaskIds(task as never).filter(id => keys.has(bookingActionKey(id)));
    if (!own.length) return true;
    if (!own.every(id => records.get(id)?.record.autopilot)) return false; // still running, or waiting for staff's Approve
    return task.items.some(item => !item.completedBy && !isDecisionStep(item.id) && !isChangeStep(item.id, task.id, records) && !wakesNobody(item.id, records));
  }).map(task => task.id));
}
/** Cards with a booking change LeadFlow is making right now: a teammate coming back to the card waits for it
 * (../maya/cardFollowUp). A change that has waited longer than that is waiting for a person, and is left to them. */
export async function changesRunning(db: Q, cards: Array<{ id: number; metadata?: unknown }>): Promise<Set<number>> {
  const tasks = cards.map(card => ({ id: card.id, changes: changeTaskIds({ id: card.id, items: decode(card.metadata)?.task?.items ?? [] } as never) }));
  const ids = tasks.flatMap(task => task.changes);
  if (!ids.length) return new Set();
  const fresh = new Set(rowsOf(await db.execute(sql`SELECT activeDedupKey FROM ops_chat_messages
    WHERE activeDedupKey IN (${sql.join(ids.map(id => sql`${bookingActionKey(id)}`), sql`, `)}) AND createdAt > NOW() - INTERVAL 15 MINUTE`)).map(row => String(row.activeDedupKey)));
  if (!fresh.size) return new Set();
  const records = await recordsOf(db, ids);
  return new Set(tasks.filter(task => task.changes.some(id => fresh.has(bookingActionKey(id)) && !records.get(id)?.record.autopilot)).map(task => task.id));
}
/** Whoever made the change is usually about to tell the customer: nobody else starts on that for the first hour. */
const TELL_FIRST_MS = 60 * 60_000;
/** Nobody is woken for this step: one AI already made the change (owner, 2026-12-30: "stop waking up two ais for the same
 * fucking problem"). A conflict or a short gap is one tap for a person; it goes with the rest of the card when a teammate works it. */
const wakesNobody = (stepId: string, records: Awaited<ReturnType<typeof recordsOf>>) => {
  const flag = changeFlagOf(stepId);
  return flag?.kind === "conflict" || flag?.kind === "gap"
    || (flag?.kind === "untold" && Date.now() - (records.get(flag.changeId)?.record.execution?.at ?? 0) < TELL_FIRST_MS);
};
/** This step is one of the card's booking changes (not another request, nor a change that couldn't be used). */
const isChangeStep = (stepId: string, cardId: number, records: Awaited<ReturnType<typeof recordsOf>>) => {
  const partId = changePartIdOf(stepId);
  return partId !== null ? records.has(partId) : records.get(cardId)?.record.itemId === stepId;
};
/** What the teammate working this card is told about booking changes on it that stay with staff; null when there are none. */
export async function changesForStaffNote(db: Q, card: { id: number; metadata?: unknown }): Promise<string | null> {
  const items = decode(card.metadata)?.task?.items as Array<{ id: string; title: string; completedBy?: unknown }> | undefined;
  if (!Array.isArray(items)) return null;
  const records = await recordsOf(db, changeTaskIds({ id: card.id, items } as never));
  const waiting = items.filter(item => !item.completedBy && isChangeStep(item.id, card.id, records));
  const asked = items.filter(item => !item.completedBy && isDecisionStep(item.id));
  const decide = asked.length ? `A PERSON ANSWERS ${asked.map(item => `${item.id} ("${item.title.slice(0, 120)}")`).join(", ")} with one tap on the card. Leave ${asked.length > 1 ? "them" : "it"} out of done_items, `
    + "decide nothing about a fee or money yourself, and never bring it up with the customer. It doesn't stop you from finishing the rest as handled." : null;
  const staff = waiting.length ? `BOOKING CHANGES THAT STAY WITH STAFF: LeadFlow couldn't finish ${waiting.map(item => `${item.id} ("${item.title.slice(0, 120)}")`).join(", ")}. A person finishes ${waiting.length > 1 ? "these" : "this one"} from this same card. `
    + "Don't make, tick or redo it, and never tell the customer it's done. Do the card's other steps now, then finish with needs_you." : null;
  return [staff, decide].filter(Boolean).join("\n\n") || null;
}

/** Can work without a booking change of its own be added to this card and still get an AI teammate? A card with booking changes
 * is worked by one teammate, once: so only while LeadFlow is finished with its changes and nobody has started on the rest.
 * Otherwise that work gets a card of its own, which a teammate picks up. */
export async function roomOnCard(tx: Tx, card: CustomerTask): Promise<{ hasChange: boolean; free: boolean }> {
  let hasChange = false, finished = true;
  for (const id of changeTaskIds(card)) {
    const [row] = rowsOf(await tx.execute(sql`SELECT * FROM ops_chat_messages WHERE activeDedupKey = ${bookingActionKey(id)} LIMIT 1`));
    if (!row) continue;
    hasChange = true;
    if (!bookingActionRecordSchema.safeParse(decode(row.metadata)).data?.autopilot) finished = false;
  }
  if (!finished || card.status !== "unclaimed") return { hasChange, free: false };
  const { followKey } = await import("../maya/followThrough");
  return { hasChange, free: !rowsOf(await tx.execute(sql`SELECT * FROM ops_chat_messages WHERE activeDedupKey = ${followKey(card.id)} LIMIT 1`)).length };
}
