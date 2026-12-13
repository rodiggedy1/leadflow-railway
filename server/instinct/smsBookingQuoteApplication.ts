import { z } from "zod";
import { customerReplyPlanSchema, type CustomerReplyPlan } from "../../shared/claudeCustomerTasks";
import { reviewJsonSchema } from "../../shared/claudeSmsAlternative";
import { smsBookingQuoteStateSchema, smsBookingQuoteUpdateSchema } from "./smsBookingQuote";
import type { createSmsBookingQuoteStore } from "./smsBookingQuoteStore";
import type { SmsQuoteBooking } from "./smsQuoteBooking";
import type { CustomerSmsClaim } from "./claudeCustomerTasksStore";
import { appendBookingQuoteFollowup } from "./callBookingQuoteTask";
import { quoteNotSentNote, withDroppedNote, withoutQuotePromise } from "./lenientReply";

const preparationSchema = z.object({
  previous: smsBookingQuoteStateSchema.nullable(),
  update: smsBookingQuoteUpdateSchema,
  originalConversation: z.array(reviewJsonSchema),
  quoteTextTemplate: z.string().nullable(),
  missingQuestionLanguage: z.enum(["en", "es"]).optional(),
  // New-customer price additions (owner, 2026-12-13); checked again here, never saved in the quote record.
  priceOptions: z.object({
    alsoPrice: z.array(z.enum(["standard", "deep", "moveout"])).max(2).optional(),
    regularVisitService: z.enum(["standard", "deep", "moveout"]).optional(),
    regularVisitFrequency: z.enum(["weekly", "biweekly", "monthly"]).optional(),
    extrasPriceList: z.boolean().optional(),
    assumedService: z.literal("standard").optional(),
    preliminary: z.boolean().optional(),
  }).strict().optional(),
}).strict();
const preparedReplySchema = customerReplyPlanSchema.extend({ smsBookingQuote: preparationSchema }).strict();
type Store = ReturnType<typeof createSmsBookingQuoteStore>;

/** Used only by automatic SMS, inside the existing fresh task/reply transaction.
 * The model cannot provide this server-owned envelope, recipient or sender. */
export function createSmsBookingQuotePlanPreparer(store: Store, nowMs: () => number = Date.now, onLinkPrepared?: () => void,
  /** Instinct booked the quote (owner-approved 2026-12-03); acted on by the caller after the reply transaction commits. */
  onBooked?: (booking: SmsQuoteBooking) => void) {
  return async (tx: Parameters<Store["prepare"]>[0], claim: CustomerSmsClaim, rawPlan: CustomerReplyPlan): Promise<CustomerReplyPlan | null> => {
    if (!("smsBookingQuote" in rawPlan)) return null;
    const plan = preparedReplySchema.parse(rawPlan);
    const input = {
      binding: claim.binding,
      ...plan.smsBookingQuote,
      replyText: plan.replyText,
      preserveTaskAcknowledgment: plan.task !== null,
      nowMs: nowMs(),
    };
    let prepared: Awaited<ReturnType<Store["prepare"]>>;
    // Inside a savepoint, so a quote that can't be saved leaves nothing behind. Without savepoint support (never the real
    // database) a failure keeps failing exactly as before, so nothing half-saved can ever remain.
    const nested = (tx as unknown as { transaction?: (run: (inner: typeof tx) => Promise<unknown>) => Promise<unknown> }).transaction;
    if (typeof nested !== "function") prepared = await store.prepare(tx, input);
    else try {
      prepared = await nested.call(tx, inner => store.prepare(inner, input)) as Awaited<ReturnType<Store["prepare"]>>;
    } catch (error) {
      // Owner, 2026-12-02: a quote that can't be saved is left out; the reply still goes out and staff see it on a task.
      const code = error instanceof Error ? error.message.slice(0, 60) : "unknown";
      console.warn("[SmsBookingQuote] quote left out while saving; reply kept", { code });
      // Owner, 2026-12-08: a reply that was to carry the quote is not sent without it; the customer gets the holding text.
      // (A reply asking for a missing detail is kept.)
      const promised = (plan.smsBookingQuote.update.action === "quote" || plan.smsBookingQuote.update.action === "link") && !plan.smsBookingQuote.missingQuestionLanguage;
      const kept = { replyText: plan.replyText, task: plan.task };
      return customerReplyPlanSchema.parse(withDroppedNote(promised ? withoutQuotePromise(kept) : kept, [quoteNotSentNote(code)], claim.binding.inboundText));
    }
    if (prepared.linkCreated) onLinkPrepared?.();
    if (prepared.booking) onBooked?.(prepared.booking);
    const task = prepared.linkIncluded
      ? appendBookingQuoteFollowup(plan.task, claim.binding.inboundText)
      : plan.task;
    return customerReplyPlanSchema.parse({ replyText: prepared.planReplyText, task });
  };
}
