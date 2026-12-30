// Booking changes cut off partway (owner-approved 2026-12-30, "Build all five fixes", fix 4). Instinct makes a change in steps:
// make it, check it, text the team, confirm with the customer, finish the card. When the app restarted in between, the change
// was made but the card never said so, nobody was told, and it stayed open. Here the rest is finished, with no AI call:
// - only changes LeadFlow AI made itself, cut off for more than 15 minutes. A change it never made is still staff's to approve;
// - a text that never started goes out only within two hours, and only when nobody has texted the customer since;
// - a text that was being sent when it was cut off is NEVER sent again: it counts as sent when it is in the conversation, and is
//   otherwise left for a person to check. Each send is reserved first (the existing steps), so no two servers send it.
import { eq, sql } from "drizzle-orm";
import { bookingCashAppPayments, bookingPaymentProfiles, bookings, paymentAuthorizations } from "../../drizzle/schema";
import { AUTOPILOT_MASTER_SETTING, LEADFLOW_AI_ACTOR, bookingActionRecordSchema, type BookingActionRecord } from "../../shared/claudeBookingActions";
import type { CustomerTask } from "../../shared/claudeCustomerTasks";
import { threadMessages } from "../leads/conversationThread";
import type { AutopilotDeps } from "./bookingAutopilot";
import type { BookingActionDb } from "./claudeBookingActions";
import { settleChangeCard, UNTOLD_FAILED_LINE } from "./changeParts";

const AI = LEADFLOW_AI_ACTOR;
export const CUT_OFF_MS = 15 * 60_000;
/** After this a confirmation or a team text would only confuse: a person decides. */
export const STILL_TIMELY_MS = 2 * 60 * 60_000;
const EVERY_MS = 5 * 60_000, LOOK_BACK_DAYS = 7;
const rowsOf = (result: unknown): Record<string, any>[] => (Array.isArray(result) && Array.isArray(result[0]) ? result[0] : (result as Record<string, any>[]) ?? []);
const decode = (value: unknown): any => { if (typeof value !== "string") return value; try { return JSON.parse(value); } catch { return null; } };
const messageOf = (error: unknown) => (error instanceof Error ? error.message : "unknown error").slice(0, 200);
const same = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();
let checkedAt = 0;
/** For tests: the next check runs right away. */
export const forgetInterruptedChanges = () => { checkedAt = 0; };

/** Money left on a cancelled or skipped cleaning (the same lines as when the change is made, ./claudeBookingActions). */
async function moneyLines(db: BookingActionDb, record: BookingActionRecord): Promise<string[]> {
  const kind = record.request.type, { bookingId } = record.execution!;
  if (kind !== "cancel_visit" && kind !== "skip_visit") return [];
  const { ACTIVE_HOLD, INACTIVE_CASH_APP, PAYMENT_SAFE_FOR_CANCEL, PENDING_CASH_APP } = await import("./claudeBookingActions");
  const lines: string[] = [], after = "Nothing is refunded, released or charged: staff decide what to do with it.";
  const [booking] = await db.select({ status: bookings.paymentStatus }).from(bookings).where(eq(bookings.id, bookingId)).limit(1);
  if (booking && (kind === "cancel_visit" ? !PAYMENT_SAFE_FOR_CANCEL.has(booking.status) : ACTIVE_HOLD.includes(booking.status))) lines.push(`Money on this booking: payment status is "${booking.status}". ${after}`);
  const holds = await db.select({ status: paymentAuthorizations.status }).from(paymentAuthorizations)
    .innerJoin(bookingPaymentProfiles, eq(paymentAuthorizations.bookingPaymentProfileId, bookingPaymentProfiles.id)).where(eq(bookingPaymentProfiles.bookingId, bookingId));
  if (holds.some(hold => ACTIVE_HOLD.includes(hold.status))) lines.push(`Money on this booking: the card is pre-authorized (a card hold exists). ${after}`);
  const cashApp = await db.select({ status: bookingCashAppPayments.status }).from(bookingCashAppPayments).where(eq(bookingCashAppPayments.bookingId, bookingId));
  if (cashApp.some(row => (kind === "cancel_visit" ? !INACTIVE_CASH_APP.has(row.status.toLowerCase()) : PENDING_CASH_APP.has(row.status.toLowerCase())))) lines.push(`Money on this booking: a Cash App payment ${kind === "cancel_visit" ? "exists" : "is in progress"}. ${after}`);
  return lines;
}

/** Everything we sent this customer since then. */
async function sentSince(db: BookingActionDb, task: CustomerTask, since: number): Promise<string[]> {
  const session = await (await import("./claudeBookingActions")).conversationSessionFor(db, task);
  if (!session) return [];
  const rows = rowsOf(await db.execute(sql`SELECT messageHistory FROM conversation_sessions WHERE id = ${session}`));
  return threadMessages(rows.map(row => row.messageHistory)).filter(message => message.from !== "customer" && message.atMs >= since).map(message => message.text);
}

/** Finishes one cut-off change. False: something is still being sent for it right now. */
async function finishChange(db: BookingActionDb, before: BookingActionRecord, now: number, deps: AutopilotDeps): Promise<boolean> {
  const actions = await import("./claudeBookingActions"), run = await import("./bookingAutopilot");
  const { taskId } = before, execution = before.execution!;
  const beingSent = [before.confirmation?.status === "sending" ? before.confirmation.at : null, before.teamNotice?.status === "sending" ? before.teamNotice.at : null];
  if (beingSent.some(at => at !== null && at !== undefined && now - at < CUT_OFF_MS)) return false;
  const task = await actions.readBookingTask(db, taskId);
  const done = [run.changeLine(before)], remaining: string[] = [];
  let current = before;
  const finish = async () => {
    await actions.saveAutopilot(db, taskId, { outcome: remaining.length ? "open" : "resolved", at: Date.now(), done, remaining, completedAt: remaining.length ? null : Date.now() }, AI);
    if (!remaining.length) await settleChangeCard(db as never, taskId, AI);
    return true;
  };
  if (current.status !== "verified" && current.status !== "closed") { try { current = await actions.verifyBookingAction(db, taskId, AI); } catch { /* shown as not verified */ } }
  if ((current.status !== "verified" && current.status !== "closed") || (current.verification && current.verification.outcome !== "verified")) {
    remaining.push(`Not verified${current.verification ? `: ${current.verification.explanation}` : ""}. Use Check again on the card before confirming with the customer.`);
    return finish();
  }
  if (current.verification) done.push(`Verified: ${current.verification.explanation}`);
  const bookAgain = current.request.type === "book_again";
  if (execution.lateRescheduleWarning) {
    const ours = await (await import("./changeFlags")).ourDoing(db, current);
    done.push(ours ? `Note: No late fee: ${ours}` : `Fee check: Within 24 hours of the visit: ${current.request.type === "reschedule_visit" ? "the $70 late-reschedule fee may apply. Staff decide; nothing is charged." : "any late-cancellation fee is a staff decision. Nothing is charged."}`);
  }
  done.push(...await moneyLines(db, current));
  if (current.request.type === "reschedule_visit") done.push(...await run.conflictLines(db, current));
  if (await (await import("./changeFlags")).gapLeft(db, current)) done.push("Note: Short gap: the new date is close to another cleaning of this booking. Ask the customer whether to keep it or adjust the schedule.");

  const timely = now - execution.at < STILL_TIMELY_MS && task.status !== "done";
  try { current = await actions.refreshTextsToFinalState(db, taskId) ?? current; } catch (error) { console.error("[InterruptedChanges] texts not brought up to date:", messageOf(error)); }
  if (current.teamNotice?.status === "pending" && timely) {
    try { current = await (await import("./bookingTeamNotice")).sendTeamNotice(db, taskId, "auto", AI, deps); } catch { current = (await actions.getBookingActionView(db, taskId))?.record ?? current; }
  }
  run.noticeLines(current, done, remaining);

  const confirmation = current.confirmation;
  if (bookAgain) done.push("The customer gets the usual booking confirmation text.");
  else if (confirmation?.status === "sent") done.push(`Confirmation sent to the customer: “${confirmation.text}”`);
  else if (confirmation?.status === "skipped") done.push("The customer was not texted.");
  else if (confirmation?.status === "sending") {
    const sent = (await sentSince(db, task, (confirmation.at ?? execution.at) - 60_000)).some(text => same(text, confirmation.text));
    if (sent) { try { await actions.finishBookingConfirmation(db, taskId, "mark_sent", AI); } catch { /* recorded by someone else */ } done.push(`Confirmation sent to the customer: “${confirmation.text}”`); }
    else remaining.push("The customer confirmation may have been sent: check the conversation, then record it on the card.");
  } else {
    // A change an AI teammate made for someone here may not have been meant to text the customer.
    const forStaff = /^(maya-chat:|board-ai:)/.test(task.sourceMessageId ?? "");
    const sent = timely && !forStaff && !(await sentSince(db, task, execution.at)).length
      ? await run.confirmCustomer(db, taskId, current, task as CustomerTask & { customerPhone: string }, deps) : null;
    if (sent?.state === "sent") done.push(`Confirmation sent to the customer: “${sent.text}”`);
    else if (sent?.state === "uncertain") remaining.push("The customer confirmation may have been sent: check the conversation, then record it on the card.");
    // Then telling the customer is one step on the card, as for every change a teammate makes (./changeParts).
    else if (forStaff) done.push(`${UNTOLD_FAILED_LINE} The change itself is made.`);
    else remaining.push("The customer confirmation was not sent: send it from the card.");
  }
  return finish();
}

/** Every 5 minutes, in the existing minute check. Returns the cards it finished a change on. Never throws. */
export async function finishInterruptedChanges(db: BookingActionDb, now: number, deps: AutopilotDeps = {}): Promise<number[]> {
  if (now - checkedAt < EVERY_MS) return [];
  checkedAt = now;
  const cards: number[] = [];
  try {
    const rows = rowsOf(await db.execute(sql`SELECT metadata FROM ops_chat_messages WHERE activeDedupKey LIKE 'claude-booking-action:v1:%'
      AND createdAt >= ${new Date(now - LOOK_BACK_DAYS * 86_400_000)} AND JSON_EXTRACT(metadata, '$.autopilot') IS NULL
      AND JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.execution.by.id')) = ${AI.id} ORDER BY id LIMIT 20`));
    const cutOff = rows.flatMap(row => bookingActionRecordSchema.safeParse(decode(row.metadata)).data ?? [])
      .filter(record => record.source === "claude" && !record.autopilot && record.execution && now - record.execution.at >= CUT_OFF_MS);
    if (!cutOff.length) return [];
    const read = deps.readSetting ?? (async (key: string) => (await import("../settingsRouter")).getSetting(key, "false"));
    if ((await read(AUTOPILOT_MASTER_SETTING)).trim() !== "true") return [];
    for (const record of cutOff) {
      try {
        if (!await finishChange(db, record, now, deps)) continue;
        const [row] = rowsOf(await db.execute(sql`SELECT id, channel, replyToId FROM ops_chat_messages WHERE id = ${record.taskId}`));
        cards.push(row?.channel === "command" ? record.taskId : Number(row?.replyToId));
        console.info(`[InterruptedChanges] finished the change of task ${record.taskId}`);
      } catch (error) { console.error(`[InterruptedChanges] task ${record.taskId} left as it is:`, messageOf(error)); }
    }
    if (cards.length) await (await import("./bookingAutopilot")).announce();
  } catch (error) { console.error("[InterruptedChanges] check stopped:", messageOf(error)); }
  return cards.filter(id => Number.isSafeInteger(id) && id > 0);
}
