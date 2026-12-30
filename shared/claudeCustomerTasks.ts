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

/** One task per person (owner, 2026-12-19: "it was the same issue and it created 3 separate posts from maya and 3 separate
 * tasks"). Steps added to a person's open task from a later text get the id `<kind>-<10 hex>-<time ms>-<n>` and quote that
 * text. The later texts live inside the ordinary checklist, so the stored task keeps exactly the shape above and older code
 * reads it unchanged (rolling back needs no database step). */
export const ADDED_STEP_ID = /^([a-z]+)-([0-9a-f]{10})-(\d{1,16})-\d+$/;
/** When this step was added to its card (null: it came with the card). */
export const addedStepAt = (stepId: string | undefined): number | null => { const match = ADDED_STEP_ID.exec(stepId ?? ""); return match ? Number(match[3]) : null; };
export const addedStepId = (kind: string, keyHash: string, at: number, n: number) => `${kind}-${keyHash.slice(0, 10)}-${Math.max(0, Math.round(at))}-${n}`;
/** One request, one card (owner-approved 2026-12-29, "Build both fixes"): a card can hold several booking changes. The first
 * keeps its record on the card itself; each other one is made by its own hidden row (a "part": this channel, replyToId = the
 * card), and the card's step for it names that row in its id. The stored card keeps exactly the shape above. */
export const CHANGE_PART_CHANNEL = "instinct_change_part" as const;
const CHANGE_PART_STEP_ID = /^change-(?:[0-9a-f]{10}-\d{1,16}-)?(\d{1,15})$/;
/** The step id for a part: plain when it came with the card's own message, an added step's id when a later text asked for it. */
export const changePartStepId = (partId: number, later?: { keyHash: string; at: number }) => later ? addedStepId("change", later.keyHash, later.at, partId) : `change-${partId}`;
export function changePartIdOf(stepId: string): number | null {
  const id = Number(CHANGE_PART_STEP_ID.exec(stepId)?.[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}
export const changePartIds = (task: { items: ReadonlyArray<{ id: string }> }): number[] =>
  task.items.map(item => changePartIdOf(item.id)).filter((id): id is number => id !== null);
/** A finished booking change can leave something to look at (owner-approved 2026-12-30: "turn hidden warnings into visible
 * steps"): a schedule conflict, a possible late fee, money on the booking. Each is a step of the card; its id names the change
 * (its task row). Deliberately not an added step's id: it quotes LeadFlow, not the customer. */
export type ChangeFlagKind = "conflict" | "fee" | "money" | "gap" | "untold";
const CHANGE_FLAG_STEP_ID = /^flag-(conflict|fee|money|gap|untold)-(\d{1,15})$/;
export const changeFlagStepId = (kind: ChangeFlagKind, changeTaskId: number) => `flag-${kind}-${changeTaskId}`;
export function changeFlagOf(stepId: unknown): { kind: ChangeFlagKind; changeId: number } | null {
  const match = CHANGE_FLAG_STEP_ID.exec(String(stepId));
  return match ? { kind: match[1] as ChangeFlagKind, changeId: Number(match[2]) } : null;
}
/** A fee or money on the booking: a person decides, with one tap on the card. */
export const isDecisionStep = (stepId: unknown): boolean => { const flag = changeFlagOf(stepId); return flag?.kind === "fee" || flag?.kind === "money"; };
export const CHANGE_FLAG_DECISIONS = ["no_fee", "charged", "settled", "fine", "told"] as const;
export type ChangeFlagDecision = (typeof CHANGE_FLAG_DECISIONS)[number];
/** The answers a person can tap for each, and how the step reads once answered. */
export const CHANGE_FLAG_ANSWERS: Record<ChangeFlagKind, Array<{ decision: ChangeFlagDecision; label: string; title: string }>> = {
  fee: [{ decision: "no_fee", label: "No fee", title: "Late fee: not charged" }, { decision: "charged", label: "Fee charged", title: "Late fee: charged by hand" }],
  money: [{ decision: "settled", label: "Taken care of", title: "Money on this booking: taken care of" }],
  conflict: [{ decision: "fine", label: "It's fine", title: "Schedule conflict: fine as it is" }],
  gap: [{ decision: "fine", label: "Keep both", title: "Short gap: both cleanings stay" }, { decision: "settled", label: "Schedule adjusted", title: "Short gap: the schedule was adjusted" }],
  untold: [{ decision: "told", label: "Customer knows", title: "The customer knows about this change" }, { decision: "fine", label: "No need to tell", title: "The customer wasn't told: no need" }],
};
/** The person's later texts on a task (from its added steps), oldest first; the text that started the task is not repeated. */
export function taskLaterMessages(task: { sourceText: string; items: Array<{ id: string; evidenceQuote: string }> }): Array<{ text: string; at: number }> {
  const byText = new Map<string, number>();
  for (const item of task.items) {
    const match = ADDED_STEP_ID.exec(item.id), text = item.evidenceQuote.trim();
    if (!match || !text || text === task.sourceText.trim()) continue;
    const at = Number(match[3]);
    if (!byText.has(text) || at < byText.get(text)!) byText.set(text, at);
  }
  return Array.from(byText, ([text, at]) => ({ text, at })).sort((a, b) => a.at - b.at);
}
/** The newest text on a task: its latest later text, else the text that started it. */
export function latestTaskText(task: { sourceText: string; items: Array<{ id: string; evidenceQuote: string }> }): string {
  const later = taskLaterMessages(task);
  return later.length ? later[later.length - 1].text : task.sourceText;
}
