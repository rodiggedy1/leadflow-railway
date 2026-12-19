import { z } from "zod";

export const CLAUDE_CUSTOMER_TASK_ACTION = "claude_customer_task" as const;
export const CLAUDE_CUSTOMER_REPLY_CAPABILITY = "claude_customer_reply_v1" as const;
/** Tasks made with a "Changed in Launch27" card (owner, 2026-12-15) start their sourceMessageId with this. They are staff
 * work about a change made in Launch27, not a customer request: Instinct never sees them and the AI audit leaves them out. */
export const LAUNCH27_CHANGE_TASK_SOURCE_PREFIX = "launch27-change:" as const;
export const isLaunch27ChangeTask = (task: { sourceMessageId?: unknown; [key: string]: unknown } | null | undefined) =>
  typeof task?.sourceMessageId === "string" && task.sourceMessageId.startsWith(LAUNCH27_CHANGE_TASK_SOURCE_PREFIX);
/** Tasks made with a "Payment declined" card (owner, 2026-12-16): staff work about a declined pre-authorization, not a
 * customer request. Like the Launch27 change tasks, Instinct never sees them and the AI audit leaves them out. */
export const PAYMENT_RECOVERY_TASK_SOURCE_PREFIX = "payment-recovery:" as const;
export const isPaymentRecoveryTask = (task: { sourceMessageId?: unknown; [key: string]: unknown } | null | undefined) =>
  typeof task?.sourceMessageId === "string" && task.sourceMessageId.startsWith(PAYMENT_RECOVERY_TASK_SOURCE_PREFIX);
/** The most later texts one task keeps (the oldest are dropped first). */
export const TASK_FOLLOW_UPS_MAX = 30;
export const taskActorSchema = z.object({ id: z.string().min(1), name: z.string().min(1) }).strict();
export type TaskActor = z.infer<typeof taskActorSchema>;
export const proposedCustomerTaskSchema = z.object({
  title: z.string().trim().min(1),
  items: z.array(z.object({ title: z.string().trim().min(1), evidenceQuote: z.string().trim().min(1) }).strict()).min(1),
  /** Optional SMS booking-change proposal. Validated separately; an unusable one is dropped, never failing the reply. */
  bookingAction: z.unknown().optional(),
}).strict();
export const customerReplyPlanSchema = z.object({
  replyText: z.string().trim().min(1), task: proposedCustomerTaskSchema.nullable(),
}).strict();
export type CustomerReplyPlan = z.infer<typeof customerReplyPlanSchema>;
export const customerSmsTaskSchema = z.object({
  id: z.number().int().positive(), version: z.literal(1), kind: z.literal(CLAUDE_CUSTOMER_TASK_ACTION),
  sessionId: z.number().int().positive(), customerName: z.string().nullable(), customerPhone: z.string().min(1),
  sourceMessageId: z.string().min(1), sourceText: z.string().min(1), receivedAt: z.number().finite(),
  receivingPhoneNumberId: z.string().min(1), receivingPhoneNumber: z.string().min(1),
  title: z.string().min(1),
  items: z.array(z.object({ id: z.string().min(1), title: z.string().min(1), evidenceQuote: z.string().min(1), completedBy: taskActorSchema.nullable(), completedAt: z.number().finite().nullable() }).strict()).min(1),
  status: z.enum(["unclaimed", "claimed", "done"]), owner: taskActorSchema.nullable(),
  claimedAt: z.number().finite().nullable(), completedAt: z.number().finite().nullable(),
  completedBy: taskActorSchema.nullable(), completionNote: z.string().nullable(),
  reply: z.object({ text: z.string().min(1), status: z.enum(["prepared", "sent", "uncertain", "suppressed"]), providerMessageId: z.string().nullable() }).strict(),
  activity: z.array(z.object({ action: z.enum(["created", "claimed", "item_completed", "completed"]), actor: taskActorSchema.nullable(), at: z.number().finite(), note: z.string().nullable() }).strict()),
  /** One task per person (owner, 2026-12-19: "it was the same issue and it created 3 separate posts from maya and 3
   * separate tasks"): the person's later texts whose work was added to this open task instead of a new card, oldest first. */
  followUps: z.array(z.object({ sourceMessageId: z.string().min(1), text: z.string().min(1), at: z.number().finite() }).strict()).max(TASK_FOLLOW_UPS_MAX).optional(),
}).strict();
export const customerEmailTaskSchema = customerSmsTaskSchema.extend({
  sessionId: z.null(), customerPhone: z.null(), receivingPhoneNumberId: z.null(), receivingPhoneNumber: z.null(),
  email: z.object({
    mailboxEmail: z.string().email(), threadId: z.string().min(1), fromEmail: z.string().email(),
    replyToEmail: z.string().email().nullable(), recipientEmail: z.string().email(),
    subject: z.string(), rfcMessageId: z.string().min(1),
    bodyFormat: z.enum(["html", "text"]).optional(),
  }).strict(),
}).strict();
export const customerCallTaskSchema = customerSmsTaskSchema.extend({
  sessionId: z.number().int().positive().nullable(), customerPhone: z.string().nullable(),
  receivingPhoneNumberId: z.null(), receivingPhoneNumber: z.null(),
  call: z.object({
    provider: z.literal("vapi"), providerCallId: z.string().min(1), voiceCallId: z.number().int().positive(),
    transcript: z.string().min(1), recordingUrl: z.string().url().nullable(),
    callbackTaskIds: z.array(z.number().int().positive()),
  }).strict(),
  reply: z.object({ text: z.literal(""), status: z.literal("not_applicable"), providerMessageId: z.null() }).strict(),
}).strict();
export const customerStaffCallTaskSchema = customerCallTaskSchema.extend({
  call: z.object({
    provider: z.literal("openphone"), providerCallId: z.string().regex(/^AC.+$/), recordingId: z.number().int().positive(),
    transcript: z.string().min(1), recordingUrl: z.string().url().nullable(),
    businessPhoneNumberId: z.string().regex(/^PN.+$/), businessPhoneNumber: z.string().min(1),
    staffUserId: z.string().regex(/^US.+$/).nullable(), direction: z.enum(["incoming", "outgoing"]),
    transcriptSource: z.enum(["quo", "saved"]).optional(), evidenceScope: z.literal("call_transcript").optional(),
  }).strict(),
}).strict();
/** A staff task about a customer with no LeadFlow text conversation (the Payment declined task). Nothing is ever sent from it. */
export const customerNoConversationTaskSchema = customerSmsTaskSchema.extend({ sessionId: z.null() }).strict();
export const customerTaskSchema = z.union([customerSmsTaskSchema, customerEmailTaskSchema, customerCallTaskSchema, customerStaffCallTaskSchema, customerNoConversationTaskSchema]);
export type CustomerTask = z.infer<typeof customerTaskSchema>;
export type ProposedCustomerTask = z.infer<typeof proposedCustomerTaskSchema>;

/** The newest text on a task: its latest follow-up, else the text that started it. */
export function latestTaskText(task: { sourceText: string; followUps?: Array<{ text: string }> }): string {
  return task.followUps?.length ? task.followUps[task.followUps.length - 1].text : task.sourceText;
}
