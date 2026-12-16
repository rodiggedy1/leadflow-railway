/**
 * Declined pre-authorization follow-up (owner-approved 2026-12-16).
 *
 * When a pre-authorization is declined — an appointment's Pre-authorize in the Booking CRM, or Place hold on the Payments
 * page — a "Payment declined" card appears in Command Chat, with a staff task (the same pattern as the Changed in Launch27
 * card). When the customer saves a different card, the same card turns "Ready to retry" and comes back to the newest spot.
 * Retry is a NEW pre-authorization through the existing action (its own checks and confirm step); nothing here talks to
 * Stripe, charges anyone or sends anything. One card per appointment (or per Payments-page hold); another decline or
 * another new card updates that card. It closes itself when a pre-authorization for the same thing succeeds anywhere,
 * or when the appointment is cancelled/skipped or its price is set to $0.
 */
import { and, desc, eq, gt, inArray, like, sql } from "drizzle-orm";
import { bookingPaymentProfiles, bookings, cleanerJobs, leadflowJobs, opsChatMessages, paymentAuthorizations, stripeCustomers } from "../drizzle/schema";
import type { getDb } from "./db";
import { parseVisitNotes, visitNotesPrefix, withoutStripeIds } from "./visitPaymentNotes";
import { isInactiveVisitStatus } from "./visitPaymentService";
import { normalizePhone } from "./utils/phone";
import { PAYMENT_RECOVERY_TASK_SOURCE_PREFIX } from "../shared/claudeCustomerTasks";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type PaymentRow = typeof paymentAuthorizations.$inferSelect;
export type RecoveryActor = { id: string; name: string };

export const PAYMENT_RECOVERY_CARD_ACTION = "payment_recovery";
/** Who closes the card's task when LeadFlow sees it was settled elsewhere (not a staff member). */
export const PAYMENT_RECOVERY_SYSTEM_ACTOR: RecoveryActor = { id: "leadflow", name: "LeadFlow" };
const SUCCESS = ["authorized", "captured"];
/** Booking card states the appointment Pre-authorize uses (visitPaymentService CARD_STATUSES). */
const BOOKING_CARD_READY = ["card_on_file", "authorized", "captured"];

export type RecoveryCard = { paymentMethodId: string; brand: string | null; last4: string | null };
export type RecoveryTarget =
  | { kind: "visit"; bookingId: number; jobId: number }
  | { kind: "payments_page"; customerPhone: string; jobLabel: string | null; cleanerJobId: number | null };
export type PaymentRecoveryMeta = {
  version: 1;
  target: RecoveryTarget;
  customerName: string;
  customerPhone: string;
  publicBookingNumber: string | null;
  visitDate: string | null;
  amountCents: number;
  /** The Payments page hold's own note, sent again with Retry. */
  notes: string | null;
  declinedPaymentId: number;
  declinedCard: RecoveryCard;
  failure: string;
  failedAt: number;
  declines: number;
  newCard: (RecoveryCard & { seenAt: number }) | null;
  taskId?: number | null;
  resolution?: { outcome: "authorized" | "cancelled" | "waived"; by: string; at: number };
};

export function targetOf(row: Pick<PaymentRow, "notes" | "customerPhone" | "jobLabel" | "cleanerJobId">): RecoveryTarget {
  const visit = parseVisitNotes(row.notes);
  if (visit) return { kind: "visit", bookingId: visit.bookingId, jobId: visit.jobId };
  return { kind: "payments_page", customerPhone: row.customerPhone, jobLabel: row.jobLabel?.trim() || null, cleanerJobId: row.cleanerJobId ?? null };
}
/** One open card per appointment, or per Payments-page hold (same customer and label). */
export function dedupKeyOf(target: RecoveryTarget): string {
  if (target.kind === "visit") return `payrec:visit:${target.jobId}`;
  if (target.cleanerJobId) return `payrec:job:${target.cleanerJobId}`;
  return `payrec:pay:${target.customerPhone}:${target.jobLabel ?? ""}`.slice(0, 128);
}

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const dayLabel = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const cardText = (card: RecoveryCard) => card.last4 ? `${card.brand ? card.brand[0].toUpperCase() + card.brand.slice(1) : "Card"} ••${card.last4}` : "the saved card";

export function recoveryCardText(meta: Pick<PaymentRecoveryMeta, "customerName" | "amountCents" | "visitDate" | "target" | "declinedCard" | "failure">): string {
  const name = meta.customerName.trim() || "A customer";
  const what = meta.target.kind === "visit" ? `${meta.visitDate ? `the cleaning on ${dayLabel(meta.visitDate)}` : "a cleaning"}`
    : meta.target.jobLabel ? `"${meta.target.jobLabel}"` : "a Payments page hold";
  return `${name}'s pre-authorization of ${money(meta.amountCents)} for ${what} was declined (${cardText(meta.declinedCard)}: ${meta.failure}).`;
}

async function cardOfPhone(db: Db, phone: string): Promise<RecoveryCard | null> {
  const [row] = await db.select({ pm: stripeCustomers.stripePaymentMethodId, brand: stripeCustomers.cardBrand, last4: stripeCustomers.cardLast4 })
    .from(stripeCustomers).where(eq(stripeCustomers.phone, phone)).limit(1);
  return row?.pm ? { paymentMethodId: row.pm, brand: row.brand ?? null, last4: row.last4 ?? null } : null;
}
/** The booking's saved card; with `usable`, only when the appointment Pre-authorize can use it (its card states). */
async function cardOfBooking(db: Db, bookingId: number, usable: boolean): Promise<RecoveryCard | null> {
  const [row] = await db.select({ pm: bookingPaymentProfiles.stripePaymentMethodId, brand: bookingPaymentProfiles.cardBrand, last4: bookingPaymentProfiles.cardLast4,
    status: bookingPaymentProfiles.paymentStatus }).from(bookingPaymentProfiles).where(eq(bookingPaymentProfiles.bookingId, bookingId)).limit(1);
  if (!row?.pm || (usable && !BOOKING_CARD_READY.includes(row.status))) return null;
  return { paymentMethodId: row.pm, brand: row.brand ?? null, last4: row.last4 ?? null };
}
/** The card the next Retry would use: the booking's saved card (appointments) or the Payments page card (by phone). */
async function currentCardFor(db: Db, target: RecoveryTarget, customerPhone: string): Promise<RecoveryCard | null> {
  return target.kind === "visit" ? cardOfBooking(db, target.bookingId, true) : cardOfPhone(db, customerPhone);
}
/** The declined card's brand and last 4, from where the hold took it. */
async function declinedCardOf(db: Db, row: PaymentRow, target: RecoveryTarget): Promise<RecoveryCard> {
  const saved = target.kind === "visit" ? await cardOfBooking(db, target.bookingId, false) : await cardOfPhone(db, row.customerPhone);
  return saved && saved.paymentMethodId === row.stripePaymentMethodId
    ? { paymentMethodId: row.stripePaymentMethodId, brand: saved.brand, last4: saved.last4 }
    : { paymentMethodId: row.stripePaymentMethodId, brand: null, last4: null };
}

async function activeCardFor(db: Db, dedupKey: string) {
  const [row] = await db.select({ id: opsChatMessages.id, metadata: opsChatMessages.metadata }).from(opsChatMessages)
    .where(and(eq(opsChatMessages.activeDedupKey, dedupKey), eq(opsChatMessages.quickAction, PAYMENT_RECOVERY_CARD_ACTION))).limit(1);
  return row ?? null;
}
const parseMeta = (metadata: string | null | undefined): PaymentRecoveryMeta | null => {
  try { const meta = JSON.parse(metadata ?? "") as PaymentRecoveryMeta; return meta?.version === 1 && meta.target ? meta : null; } catch { return null; }
};
function refreshChat() {
  void import("./sseBroadcast").then(m => m.broadcastOpsUpdate("new_message", { channel: "command" })).catch(() => { /* refresh only */ });
}

/**
 * Called right after a pre-authorization attempt was recorded (both screens). A decline opens the card (or updates the
 * open one with the new failure); a success closes the open card for the same appointment or hold. Never throws: the
 * pre-authorization itself is already recorded and its answer goes back to staff unchanged.
 */
export async function notePreauthOutcome(db: Db, paymentId: number, actor: RecoveryActor | null, now = Date.now()): Promise<void> {
  try {
    const [row] = await db.select().from(paymentAuthorizations).where(eq(paymentAuthorizations.id, paymentId)).limit(1);
    if (!row) return;
    const target = targetOf(row);
    const dedupKey = dedupKeyOf(target);
    if (SUCCESS.includes(row.status)) {
      const open = await activeCardFor(db, dedupKey);
      if (open) await resolveCard(db, open.id, "authorized", actor ?? PAYMENT_RECOVERY_SYSTEM_ACTOR, now);
      return;
    }
    if (row.status !== "failed") return;
    await openOrUpdateCard(db, row, target, dedupKey, now);
  } catch (error) {
    console.warn(`[PaymentRecovery] payment #${paymentId}: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
  }
}

async function openOrUpdateCard(db: Db, row: PaymentRow, target: RecoveryTarget, dedupKey: string, now: number): Promise<void> {
  const declinedCard = await declinedCardOf(db, row, target);
  const failure = withoutStripeIds(row.errorMessage?.trim() || "The card was declined.");
  const open = await activeCardFor(db, dedupKey);
  const previous = parseMeta(open?.metadata);
  if (open && previous) {
    if (previous.declinedPaymentId >= row.id) return;
    // Declined again: the card stays open and shows the new failure, waiting for a new card again.
    const meta: PaymentRecoveryMeta = { ...previous, amountCents: row.amountCents, declinedPaymentId: row.id, declinedCard, failure, failedAt: now,
      declines: previous.declines + 1, newCard: null, notes: target.kind === "payments_page" ? row.notes ?? null : previous.notes };
    await db.update(opsChatMessages).set({ body: recoveryCardText(meta), metadata: JSON.stringify(meta), lastActivityAt: now, createdAt: new Date(now) })
      .where(eq(opsChatMessages.id, open.id));
    refreshChat();
    return;
  }
  let publicBookingNumber: string | null = null; let visitDate: string | null = null; let customerName = row.customerName?.trim() ?? "";
  if (target.kind === "visit") {
    const [booking] = await db.select({ number: bookings.publicBookingNumber, name: bookings.customerName }).from(bookings).where(eq(bookings.id, target.bookingId)).limit(1);
    const [job] = await db.select({ date: leadflowJobs.jobDate }).from(leadflowJobs).where(eq(leadflowJobs.id, target.jobId)).limit(1);
    publicBookingNumber = booking?.number ?? null; visitDate = job?.date ?? parseVisitNotes(row.notes)?.visitDate ?? null;
    customerName = customerName || booking?.name?.trim() || "";
  }
  const meta: PaymentRecoveryMeta = {
    version: 1, target, customerName, customerPhone: row.customerPhone, publicBookingNumber, visitDate, amountCents: row.amountCents,
    notes: target.kind === "payments_page" ? row.notes ?? null : null, declinedPaymentId: row.id, declinedCard, failure, failedAt: now, declines: 1, newCard: null,
  };
  const text = recoveryCardText(meta);
  let cardId: number;
  try {
    const inserted = await db.insert(opsChatMessages).values({
      channel: "command", authorName: "LeadFlow", authorRole: "system", quickAction: PAYMENT_RECOVERY_CARD_ACTION,
      body: text, metadata: JSON.stringify(meta), cardStatus: "active", activeDedupKey: dedupKey, lastActivityAt: now,
    });
    cardId = Number((inserted as any)?.[0]?.insertId ?? (inserted as any)?.insertId);
  } catch (error) {
    if (/duplicate/i.test(String((error as Error)?.message ?? ""))) return;
    throw error;
  }
  refreshChat();
  if (!Number.isSafeInteger(cardId) || cardId <= 0) return;
  try {
    const taskId = await createRecoveryTask(db, cardId, `payrec-task:${row.id}`, customerName, row.customerPhone, text, now);
    if (taskId) await db.update(opsChatMessages).set({ metadata: JSON.stringify({ ...meta, taskId }) }).where(eq(opsChatMessages.id, cardId));
  } catch (error) {
    console.warn(`[PaymentRecovery] card #${cardId}: the task could not be made: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
  }
}

// ── The staff task (same kind as the Changed in Launch27 card's task) ────────────────────────────────────────────────
export const PAYMENT_RECOVERY_TASK_REPLY = "Nothing was sent to the customer: this is a declined pre-authorization.";
export const paymentRecoveryTaskTitle = (customerName: string) => `Payment declined: ${customerName.trim() || "a customer"}`;
export const paymentRecoveryTaskItem = (cardText: string) => `${cardText} Use the Payment declined card in Command Chat to send a card link and retry.`;
const rowsOf = (result: unknown): Record<string, any>[] => ((result as any)?.[0] ?? []) as Record<string, any>[];

/** Always made (owner, 2026-12-16: a task must not depend on a conversation). Linked to the customer's LeadFlow text
 * conversation when there is one, so it also shows under that conversation's Related tasks. Nothing is sent. */
async function createRecoveryTask(db: Db, cardId: number, dedupKey: string, customerName: string, customerPhone: string | null, text: string, now: number): Promise<number | null> {
  const phone = normalizePhone(customerPhone) || (customerPhone ?? "").trim() || "no phone on file";
  const [session] = normalizePhone(customerPhone)
    ? rowsOf(await db.execute(sql`SELECT id, leadName FROM conversation_sessions WHERE leadPhone = ${phone} ORDER BY createdAt DESC, id DESC LIMIT 1`))
    : [];
  const foundSession = Number(session?.id);
  const sessionId = Number.isSafeInteger(foundSession) && foundSession > 0 ? foundSession : null;
  const { createClaudeCustomerTaskPersistence } = await import("./instinct/claudeCustomerTasksStore");
  const { CS_LINE_NUMBER } = await import("./instinct/etaRequest");
  const { ENV } = await import("./_core/env");
  const persistence = createClaudeCustomerTaskPersistence();
  const name = customerName.trim() || (typeof session?.leadName === "string" && session.leadName.trim()) || null;
  try {
    const id = await db.transaction(async tx => {
      if (rowsOf(await tx.execute(sql`SELECT id FROM ops_chat_messages WHERE activeDedupKey = ${dedupKey} FOR UPDATE`)).length) return null;
      const taskId = await persistence.createTask(tx as never, {
        sessionId, customerName: name, customerPhone: phone, sourceMessageId: `${PAYMENT_RECOVERY_TASK_SOURCE_PREFIX}${cardId}`, sourceText: text,
        receivedAt: now, receivingPhoneNumberId: ENV.openPhoneCsNumberId || "payment-recovery", receivingPhoneNumber: CS_LINE_NUMBER,
      }, { replyText: PAYMENT_RECOVERY_TASK_REPLY, task: { title: paymentRecoveryTaskTitle(name ?? ""), items: [{ title: paymentRecoveryTaskItem(text), evidenceQuote: text }] } }, dedupKey);
      if (taskId === null) throw new Error("PAYMENT_RECOVERY_TASK_NOT_CREATED");
      const task = persistence.parseTask(await persistence.taskRow(tx as never, taskId));
      await persistence.saveTask(tx as never, { ...task, reply: { text: PAYMENT_RECOVERY_TASK_REPLY, status: "suppressed", providerMessageId: null } } as never);
      return taskId;
    });
    if (id !== null) { try { (await import("./sseBroadcast")).broadcastOpsUpdate("task_update", { channel: "command" }); } catch { /* refresh only */ } }
    return id;
  } catch (error) {
    const value = error as { code?: string; cause?: { code?: string } };
    if ((value?.code ?? value?.cause?.code) === "ER_DUP_ENTRY") return null;
    throw error;
  }
}

async function completeRecoveryTask(db: Db, taskId: number, actor: RecoveryActor, note: string, now: number): Promise<boolean> {
  const { createClaudeCustomerTaskPersistence } = await import("./instinct/claudeCustomerTasksStore");
  const persistence = createClaudeCustomerTaskPersistence();
  const done = await db.transaction(async tx => {
    const task = persistence.parseTask(await persistence.taskRow(tx as never, taskId));
    if (task.status === "done" || !task.sourceMessageId.startsWith(PAYMENT_RECOVERY_TASK_SOURCE_PREFIX)) return false;
    if (!task.owner || task.owner.id !== actor.id) {
      const previous = task.owner;
      task.owner = actor; task.status = "claimed"; task.claimedAt = now;
      task.activity.push({ action: "claimed", actor, at: now, note: previous ? `Took over from ${previous.name} (${previous.id}).` : null });
    }
    for (const item of task.items) {
      if (item.completedBy) continue;
      item.completedBy = actor; item.completedAt = now;
      task.activity.push({ action: "item_completed", actor, at: now, note: item.id });
    }
    task.status = "done"; task.completedAt = now; task.completedBy = actor; task.completionNote = note;
    task.activity.push({ action: "completed", actor, at: now, note });
    await persistence.saveTask(tx as never, task);
    return true;
  });
  if (done) { try { (await import("./sseBroadcast")).broadcastOpsUpdate("task_update", { channel: "command" }); } catch { /* refresh only */ } }
  return done;
}

const RESOLUTION_NOTE = { authorized: "Pre-authorization went through", cancelled: "Cleaning cancelled or skipped", waived: "Price set to $0" } as const;

async function resolveCard(db: Db, messageId: number, outcome: NonNullable<PaymentRecoveryMeta["resolution"]>["outcome"], actor: RecoveryActor, now: number): Promise<PaymentRecoveryMeta | null> {
  const [row] = await db.select({ metadata: opsChatMessages.metadata, cardStatus: opsChatMessages.cardStatus }).from(opsChatMessages).where(eq(opsChatMessages.id, messageId)).limit(1);
  const meta = parseMeta(row?.metadata);
  if (!meta || row?.cardStatus !== "active") return meta;
  const resolved: PaymentRecoveryMeta = { ...meta, resolution: { outcome, by: actor.name, at: now } };
  await db.update(opsChatMessages).set({ metadata: JSON.stringify(resolved), cardStatus: "resolved", activeDedupKey: null, lastActivityAt: now })
    .where(and(eq(opsChatMessages.id, messageId), eq(opsChatMessages.cardStatus, "active")));
  refreshChat();
  if (meta.taskId) {
    try { await completeRecoveryTask(db, meta.taskId, actor, `${RESOLUTION_NOTE[outcome]} (Payment declined card).`, now); }
    catch (error) { console.warn(`[PaymentRecovery] card #${messageId}: task #${meta.taskId} could not be closed: ${String((error as Error)?.message ?? error).slice(0, 200)}`); }
  }
  return resolved;
}

/** Whether a pre-authorization for the same appointment / hold went through after the decline (on either screen). */
async function settledAfterDecline(db: Db, meta: PaymentRecoveryMeta): Promise<boolean> {
  const after = meta.declinedPaymentId;
  const target = meta.target;
  if (target.kind === "visit") {
    const rows = await db.select({ notes: paymentAuthorizations.notes }).from(paymentAuthorizations)
      .where(and(like(paymentAuthorizations.notes, `${visitNotesPrefix(target.bookingId)}%`), inArray(paymentAuthorizations.status, SUCCESS), gt(paymentAuthorizations.id, after)));
    if (rows.some(row => parseVisitNotes(row.notes)?.jobId === target.jobId)) return true;
    // The appointment's Day Board copy on the Payments page counts too.
    const [mirror] = await db.select({ id: cleanerJobs.id }).from(cleanerJobs).where(eq(cleanerJobs.bookingId, -target.jobId)).limit(1);
    if (!mirror) return false;
    const [paid] = await db.select({ id: paymentAuthorizations.id }).from(paymentAuthorizations)
      .where(and(eq(paymentAuthorizations.cleanerJobId, mirror.id), inArray(paymentAuthorizations.status, SUCCESS), gt(paymentAuthorizations.id, after))).limit(1);
    return !!paid;
  }
  const rows = await db.select().from(paymentAuthorizations)
    .where(and(eq(paymentAuthorizations.customerPhone, target.customerPhone), inArray(paymentAuthorizations.status, SUCCESS), gt(paymentAuthorizations.id, after)))
    .orderBy(desc(paymentAuthorizations.id)).limit(50);
  return rows.some(row => !parseVisitNotes(row.notes) && dedupKeyOf(targetOf(row)) === dedupKeyOf(target));
}

export type PaymentRecoveryCheck = { meta: PaymentRecoveryMeta; status: "active" | "resolved"; currentAmountCents: number | null; visitStatus: string | null };

/**
 * Brings one card up to date (run by the card itself while Command Chat is open): closes it when settled, cancelled,
 * skipped or set to $0; marks it "Ready to retry" when the customer saved a different card (moving it to the newest spot).
 */
export async function checkPaymentRecoveryCard(db: Db, messageId: number, now = Date.now()): Promise<PaymentRecoveryCheck | null> {
  const [row] = await db.select({ quickAction: opsChatMessages.quickAction, metadata: opsChatMessages.metadata, cardStatus: opsChatMessages.cardStatus })
    .from(opsChatMessages).where(eq(opsChatMessages.id, messageId)).limit(1);
  if (!row || row.quickAction !== PAYMENT_RECOVERY_CARD_ACTION) return null;
  let meta = parseMeta(row.metadata);
  if (!meta) return null;
  let currentAmountCents: number | null = meta.target.kind === "payments_page" ? meta.amountCents : null;
  let visitStatus: string | null = null;
  if (meta.target.kind === "visit") {
    const [job] = await db.select({ status: leadflowJobs.bookingStatus, cents: leadflowJobs.jobTotalCents, bookingId: leadflowJobs.bookingId }).from(leadflowJobs)
      .where(eq(leadflowJobs.id, meta.target.jobId)).limit(1);
    currentAmountCents = job?.cents ?? null; visitStatus = job?.status ?? null;
    if (row.cardStatus === "active") {
      if (!job || job.bookingId !== meta.target.bookingId || isInactiveVisitStatus(job.status)) meta = (await resolveCard(db, messageId, "cancelled", PAYMENT_RECOVERY_SYSTEM_ACTOR, now)) ?? meta;
      else if (job.cents === 0) meta = (await resolveCard(db, messageId, "waived", PAYMENT_RECOVERY_SYSTEM_ACTOR, now)) ?? meta;
    }
  }
  if (!meta.resolution && row.cardStatus === "active" && await settledAfterDecline(db, meta)) meta = (await resolveCard(db, messageId, "authorized", PAYMENT_RECOVERY_SYSTEM_ACTOR, now)) ?? meta;
  if (!meta.resolution && row.cardStatus === "active") {
    const card = await currentCardFor(db, meta.target, meta.customerPhone);
    const changed = card && card.paymentMethodId !== meta.declinedCard.paymentMethodId && card.paymentMethodId !== meta.newCard?.paymentMethodId;
    if (changed) {
      const updated: PaymentRecoveryMeta = { ...meta, newCard: { paymentMethodId: card.paymentMethodId, brand: card.brand, last4: card.last4, seenAt: now } };
      // Back to the newest spot in Command Chat (the feed is in time order).
      const result = await db.update(opsChatMessages).set({ metadata: JSON.stringify(updated), lastActivityAt: now, createdAt: new Date(now) })
        .where(and(eq(opsChatMessages.id, messageId), eq(opsChatMessages.metadata, row.metadata ?? "")));
      if (Number((result as any)?.[0]?.affectedRows ?? (result as any)?.affectedRows ?? 0) > 0) { meta = updated; refreshChat(); }
    } else if (!card && meta.newCard) {
      meta = { ...meta, newCard: null };
      await db.update(opsChatMessages).set({ metadata: JSON.stringify(meta) }).where(eq(opsChatMessages.id, messageId));
    }
  }
  return { meta, status: meta.resolution ? "resolved" : row.cardStatus === "active" ? "active" : "resolved", currentAmountCents, visitStatus };
}

/**
 * Called right after a customer's card is saved (booking card link, /pay card link, customer portal). Re-checks the open
 * Payment declined cards for that booking or phone at once, so the card turns "Ready to retry" and moves to the newest
 * spot without waiting for someone to look at it. Only Command Chat cards change; never throws (the card is already saved).
 */
export async function notePaymentRecoveryCardSaved(db: Db, saved: { bookingId?: number | null; customerPhone?: string | null }, now = Date.now()): Promise<void> {
  try {
    const phone = normalizePhone(saved.customerPhone ?? null);
    if (!phone && !saved.bookingId) return;
    const open = await db.select({ id: opsChatMessages.id, metadata: opsChatMessages.metadata }).from(opsChatMessages)
      .where(and(eq(opsChatMessages.quickAction, PAYMENT_RECOVERY_CARD_ACTION), eq(opsChatMessages.cardStatus, "active")));
    for (const row of open) {
      const meta = parseMeta(row.metadata);
      if (!meta || meta.resolution) continue;
      const sameBooking = !!saved.bookingId && meta.target.kind === "visit" && meta.target.bookingId === saved.bookingId;
      const samePhone = !!phone && normalizePhone(meta.customerPhone) === phone;
      if (sameBooking || samePhone) await checkPaymentRecoveryCard(db, row.id, now);
    }
  } catch (error) {
    console.warn(`[PaymentRecovery] new-card check skipped: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
  }
}

export const _testing = { cardOfBooking, currentCardFor, settledAfterDecline };
