/**
 * Replies never fail because of one bad part (owner-approved 2026-12-02). Instinct's answer is read loosely: text around
 * the answer, unknown fields, a booking change placed outside the task, a missing or half-filled task are all repaired.
 * Anything that still can't be used (the task, the quote update) is left out and listed in `dropped`, so the reply still
 * goes to the customer and staff see on a task what was left out. Only an answer with no reply text at all is unusable
 * (then the existing one retry runs, and after it the customer gets the holding text).
 */
import { proposedCustomerTaskSchema, type CustomerReplyPlan, type ProposedCustomerTask } from "../../shared/claudeCustomerTasks";
import { smsBookingQuoteUpdateSchema } from "./smsBookingQuote";

export const NO_USABLE_REPLY = "NO_USABLE_REPLY";
const object = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const text = (value: unknown): string | null => typeof value === "string" && value.trim() ? value.trim() : null;

/** The JSON object in the answer, with or without code fences or words around it. */
function answerObject(raw: string): Record<string, unknown> {
  const unfenced = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  for (const candidate of [unfenced, unfenced.slice(unfenced.indexOf("{"), unfenced.lastIndexOf("}") + 1)]) {
    if (!candidate.startsWith("{")) continue;
    try { const parsed = object(JSON.parse(candidate)); if (parsed) return parsed; } catch { /* try the next form */ }
  }
  throw new Error(NO_USABLE_REPLY);
}

/** A task in any near-correct shape, repaired; null when nothing usable is left. */
function repairTask(raw: unknown, inboundText: string): ProposedCustomerTask | null {
  const task = object(raw);
  if (!task) return null;
  const rawItems = Array.isArray(task.items) ? task.items : [];
  const items = rawItems.map(value => {
    const item = object(value);
    const title = item ? text(item.title) ?? text(item.text) ?? text(item.name) : text(value);
    return title ? { title, evidenceQuote: (item && text(item.evidenceQuote)) ?? inboundText } : null;
  }).filter((item): item is { title: string; evidenceQuote: string } => item !== null);
  const title = text(task.title) ?? items[0]?.title ?? null;
  if (!title) return null;
  const repaired = { title, items: items.length ? items : [{ title, evidenceQuote: inboundText }],
    ...(task.bookingAction !== undefined && task.bookingAction !== null ? { bookingAction: task.bookingAction } : {}) };
  const parsed = proposedCustomerTaskSchema.safeParse(repaired);
  return parsed.success ? parsed.data : null;
}

export function readInstinctAnswer(raw: string, inboundText: string): { value: Record<string, unknown>; dropped: string[] } {
  const answer = answerObject(raw), dropped: string[] = [];
  const replyText = text(answer.replyText) ?? text(answer.reply) ?? text(answer.message) ?? text(answer.text);
  if (!replyText) throw new Error(NO_USABLE_REPLY);
  // A booking change put next to the task (or with no task) belongs inside the task.
  let rawTask: unknown = answer.task ?? null;
  if (answer.bookingAction !== undefined && answer.bookingAction !== null) {
    const base = object(rawTask) ?? { title: "Booking change", items: [{ title: "Booking change", evidenceQuote: inboundText }] };
    rawTask = { ...base, bookingAction: base.bookingAction ?? answer.bookingAction };
  }
  const task = rawTask === null ? null : repairTask(rawTask, inboundText);
  if (rawTask !== null && task === null) dropped.push("the staff task (it couldn't be read)");
  let bookingQuote: unknown = answer.bookingQuote ?? null;
  if (bookingQuote !== null) {
    const parsed = smsBookingQuoteUpdateSchema.safeParse(bookingQuote);
    if (!parsed.success) { bookingQuote = null; dropped.push("the quote update (it couldn't be read)"); } else bookingQuote = parsed.data;
  }
  const template = text(answer.quoteTextTemplate);
  const language = answer.quotePresentationLanguage === "en" || answer.quotePresentationLanguage === "es" ? answer.quotePresentationLanguage : null;
  return { value: { replyText, task, bookingQuote, quoteTextTemplate: bookingQuote === null ? null : template, quotePresentationLanguage: language,
    ...(answer.qualityComplaint !== undefined ? { qualityComplaint: answer.qualityComplaint } : {}) }, dropped };
}

/** Staff see on a task what was left out of Instinct's answer (the reply itself still goes out). */
export function withDroppedNote<T extends Pick<CustomerReplyPlan, "task">>(plan: T, dropped: string[], inboundText: string): T {
  if (!dropped.length) return plan;
  const items = dropped.map(part => ({ title: `Instinct's answer had a problem, so ${part} was left out. Check the conversation and do it by hand if needed.`, evidenceQuote: inboundText }));
  const task = plan.task ? { ...plan.task, items: [...plan.task.items, ...items] } : { title: "Check Instinct's reply (a part was left out)", items };
  return { ...plan, task };
}

/** Holding text (owner-approved wording, 2026-12-02) when nothing usable came back after the retry. */
export const HOLDING_REPLY_TEXT = "Thanks! Got your message, we'll get right back to you.";
export function holdingPlan(inboundText: string, code: string): CustomerReplyPlan {
  return { replyText: HOLDING_REPLY_TEXT, task: { title: "Reply to the customer (Instinct couldn't write a reply)",
    items: [{ title: `Reply to the customer's message (Instinct's reply failed: ${code.slice(0, 80)}). They got the holding text.`, evidenceQuote: inboundText }] } };
}
