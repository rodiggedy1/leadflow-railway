/**
 * The few new tools a teammate needs when they pick up a card on their own (owner-approved list, 2026-12-22, ./followThrough):
 * - reply_in_portal (item 28): an office reply on the card's booking, the same way the Day Board's reply works (saved in the
 *   booking's portal messages and texted to the customer). Only for the booking on this card.
 * - reply_by_email (items 25, 35): an answer in the customer's own email thread, sent the way Instinct's email replies are.
 *   Only for an email task card, to the address that card was answering.
 * - update_customer_details (items 7, 8): name, email or address on a booking, through the same save the Booking CRM uses
 *   (upcoming visits updated, the change recorded in the booking's activity with the teammate's name).
 */
import type Anthropic from "@anthropic-ai/sdk";
import type { ChatRow, MayaToolResult, MayaToolRunner, Teammate } from "./chat";
import { sentText } from "./sentText";
import { teammateIdentity } from "./tools";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export type CardToolDeps = {
  /** Tests only: the recipient check's record readers (./recipientCheck liveRecipientDeps otherwise). */
  recipients?: Partial<import("./recipientCheck").RecipientDeps>;
  /** Texts the customer (the portal reply's text). */
  sendSms?(input: { to: string; content: string }): Promise<{ success: boolean; messageId?: string | null; error?: string | null }>;
  /** Sends the email reply in its thread. */
  sendEmail?(input: { threadId: string; to: string; subject: string; text: string; inReplyToMessageId?: string }): Promise<{ messageId: string }>;
  /** Refreshes the field jobs after a booking's details changed (as the Booking CRM does). */
  refreshBooking?(bookingId: number): Promise<void> | void;
  today?(): string;
};

const fail = (tool: string, error: string): MayaToolResult => ({ output: { error }, action: { tool, ok: false, summary: error } });
const done = (tool: string, output: unknown, summary: string, sent?: string): MayaToolResult => ({ output, action: { tool, ok: true, summary, ...(sent ? { sent: sentText(sent) } : {}) } });
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const positive = (value: unknown) => { const n = Number(value); return Number.isSafeInteger(n) && n > 0 ? n : null; };

function meta(card: Pick<ChatRow, "metadata">): Record<string, unknown> {
  try { const value = card.metadata ? JSON.parse(card.metadata) : {}; return value && typeof value === "object" ? value : {}; } catch { return {}; }
}

/** The booking a portal card is about (null when the card has none). */
export function portalJobOf(card: Pick<ChatRow, "metadata">): number | null {
  return positive(meta(card).leadflowJobId);
}

/** The email thread an email task card answers (null for any other card). */
export function emailThreadOf(card: Pick<ChatRow, "metadata">): { threadId: string; to: string; subject: string; rfcMessageId: string | null } | null {
  // A task card's metadata is { taskId, task }: the email is on the task.
  const value = meta(card);
  const task = value.task && typeof value.task === "object" ? value.task as Record<string, unknown> : null;
  const email = (task?.email ?? value.email) as Record<string, unknown> | undefined;
  if (!email || typeof email !== "object") return null;
  const threadId = text(email.threadId);
  const to = text(email.recipientEmail) || text(email.replyToEmail) || text(email.fromEmail);
  if (!threadId || !to) return null;
  return { threadId, to, subject: text(email.subject) || "Your message", rfcMessageId: text(email.rfcMessageId) || null };
}

export async function createCardTools(db: Db, card: ChatRow, teammate: Teammate, deps: CardToolDeps = {}): Promise<{ definitions: Anthropic.Tool[]; run: MayaToolRunner }> {
  const { actor } = teammateIdentity(teammate);
  const jobId = portalJobOf(card);
  const thread = emailThreadOf(card);
  const definitions: Anthropic.Tool[] = [
    { name: "update_customer_details", description: "Update a LeadFlow booking's customer name, email or address (what the Booking CRM's Edit details saves; upcoming visits get it too). Give only what changes. A new phone number stays with a person.",
      input_schema: { type: "object", properties: {
        bookingId: { type: "integer", description: "The LeadFlow booking id." },
        customerName: { type: "string", description: "The new name, if it changes." },
        customerEmail: { type: "string", description: "The new email, if it changes." },
        address: { type: "string", description: "The new address, if it changes." },
      }, required: ["bookingId"] } },
  ];
  if (jobId) definitions.push({ name: "reply_in_portal", description: "Answer the customer in their portal for this card's booking (it is saved with the booking's portal messages and texted to them, like the Day Board's reply).",
    input_schema: { type: "object", properties: { text: { type: "string", description: "Your reply, written the way Instinct texts customers." } }, required: ["text"] } });
  if (thread) definitions.push({ name: "reply_by_email", description: `Answer the customer by email in the thread this card came from (to ${thread.to}).`,
    input_schema: { type: "object", properties: { text: { type: "string", description: "Your reply, plain text, warm and short, signed as Maids in Black." } }, required: ["text"] } });

  const run: MayaToolRunner = async (name, input) => {
    try {
      switch (name) {
        case "update_customer_details": {
          const bookingId = positive(input.bookingId);
          if (!bookingId) return fail(name, "Give the booking id.");
          const [{ bookings }, { eq }, service, activity] = await Promise.all([
            import("../../drizzle/schema"), import("drizzle-orm"), import("../bookingCustomerDetailsService"), import("../bookingActivityService")]);
          const [row] = await db.select({ customerName: bookings.customerName, customerEmail: bookings.customerEmail, customerPhone: bookings.customerPhone, address: bookings.address }).from(bookings).where(eq(bookings.id, bookingId)).limit(1);
          if (!row) return fail(name, `Booking ${bookingId} wasn't found.`);
          // Recipient check (owner-approved 2027-01-01): the booking is this card's customer's, and a new email comes from the
          // customer or the team (never a guess). Nothing is saved otherwise.
          const check = await import("./recipientCheck");
          const cardPhone = check.usPhone((await import("./cardAdmin")).cardCustomerPhone(card.metadata));
          const cardEmail = thread ? check.emailOf(thread.to) : "";
          const bookingPhone = check.usPhone(row.customerPhone), bookingEmail = check.emailOf(row.customerEmail);
          if ((cardPhone || cardEmail) && !((cardPhone && cardPhone === bookingPhone) || (cardEmail && cardEmail === bookingEmail)))
            return fail(name, `Nothing was saved: booking ${bookingId} (${row.customerName ?? "no name"}) isn't this card's customer's booking. Check the booking id (find_customer).`);
          const newEmail = input.customerEmail === undefined ? "" : check.emailOf(input.customerEmail);
          if (newEmail && newEmail !== bookingEmail) {
            const legit = await check.createRecipientCheck({ db, messageId: card.id, rootId: card.id, ...(deps.recipients ? { deps: deps.recipients } : {}) })
              .newContact({ value: newEmail, customerPhone: cardPhone ?? bookingPhone });
            if (!legit.ok) return fail(name, legit.error);
          }
          const parsed = service.updateBookingCustomerDetailsInputSchema.safeParse({
            bookingId,
            customerName: text(input.customerName) || row.customerName,
            customerEmail: input.customerEmail === undefined ? (row.customerEmail ?? "") : text(input.customerEmail),
            address: text(input.address) || row.address,
          });
          if (!parsed.success) return fail(name, parsed.error.issues[0]?.message ?? "Those details aren't valid.");
          const today = deps.today?.() ?? (await import("../leadflowJobsService")).getEasternBusinessDate();
          const saved = await db.transaction(async (tx: Db) => {
            const before = await activity.snapshotBooking(tx, bookingId);
            const result = await service.updateBookingCustomerDetails(tx, parsed.data, today);
            if (result.changed) await activity.recordBookingChangeSafely(tx, { bookingId, source: "booking_crm", actor: { type: "staff", id: actor.id, name: actor.name },
              scope: "booking", jobId: null, before, after: await activity.snapshotBooking(tx, bookingId) });
            return result;
          });
          if (saved.changed) { try { await deps.refreshBooking?.(bookingId); } catch { /* the field jobs refresh on their own later */ } }
          return done(name, saved, saved.changed ? `Updated booking ${bookingId}'s details (${saved.updatedVisits} upcoming visits)` : `Booking ${bookingId} already had those details`);
        }
        case "reply_in_portal": {
          const body = text(input.text).slice(0, 1600);
          if (!jobId) return fail(name, "This card has no portal booking.");
          if (!body) return fail(name, "Write the reply.");
          const [{ leadflowBookingMessages, leadflowJobs }, { and, eq, ne }] = await Promise.all([import("../../drizzle/schema"), import("drizzle-orm")]);
          const [job] = await db.select({ id: leadflowJobs.id, customerPhone: leadflowJobs.customerPhone }).from(leadflowJobs).where(and(
            eq(leadflowJobs.id, jobId), ne(leadflowJobs.bookingStatus, "cancelled"), ne(leadflowJobs.bookingStatus, "rescheduled"), ne(leadflowJobs.bookingStatus, "missing_from_launch27"))).limit(1);
          if (!job) return fail(name, "That booking isn't open any more.");
          if (!job.customerPhone) return fail(name, "That booking has no customer phone number.");
          const inserted = await db.insert(leadflowBookingMessages).values({ leadflowJobId: job.id, senderRole: "office", body, notificationStatus: "pending", createdAt: new Date() });
          const messageId = Number((Array.isArray(inserted) ? inserted[0] : inserted)?.insertId ?? 0);
          const send = deps.sendSms ?? (async (sms: { to: string; content: string }) => (await import("../openphone")).sendSms(sms));
          const result = await send({ to: job.customerPhone, content: body });
          if (messageId) await db.update(leadflowBookingMessages).set(result.success
            ? { notificationStatus: "sent", notificationMessageId: result.messageId ?? null, notificationError: null, notificationSentAt: new Date() }
            : { notificationStatus: "failed", notificationError: result.error ?? "SMS send failed" }).where(eq(leadflowBookingMessages.id, messageId));
          if (!result.success) return fail(name, `Saved in the portal, but the text didn't send: ${result.error ?? "unknown error"}`);
          return done(name, { sent: true }, `Answered in the portal: "${body.slice(0, 120)}"`, body);
        }
        case "reply_by_email": {
          const body = text(input.text).slice(0, 5000);
          if (!thread) return fail(name, "This card has no email thread.");
          if (!body) return fail(name, "Write the reply.");
          const send = deps.sendEmail ?? (async (email: { threadId: string; to: string; subject: string; text: string; inReplyToMessageId?: string }) => {
            const [{ sendGmailReply }, { customerEmailReplyHtml }] = await Promise.all([import("../gmailService"), import("../instinct/claudeCustomerEmailApplication")]);
            return sendGmailReply({ threadId: email.threadId, to: email.to, subject: email.subject, bodyHtml: customerEmailReplyHtml(email.text), inReplyToMessageId: email.inReplyToMessageId, automaticReply: true });
          });
          await send({ threadId: thread.threadId, to: thread.to, subject: thread.subject, text: body, ...(thread.rfcMessageId ? { inReplyToMessageId: thread.rfcMessageId } : {}) });
          return done(name, { sent: true }, `Emailed ${thread.to}: "${body.slice(0, 120)}"`, body);
        }
        default:
          return { output: { error: `Unknown tool ${name}.` } };
      }
    } catch (error) {
      return fail(name, error instanceof Error ? error.message : String(error));
    }
  };
  return { definitions, run };
}
