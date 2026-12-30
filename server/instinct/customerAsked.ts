// Did the customer themselves ask for this booking change? (owner, 2026-12-30: "keep leadflow's standard confirmation for a
// change the customer asks for", "this should also work for email too".) An AI teammate working a card gives the customer's
// words; here code finds them in what the customer really wrote (a text, the card's email, their portal request). Then:
// - LeadFlow's standard confirmation goes to them by itself, the way they asked: in the same email conversation when they
//   emailed, otherwise by text (./bookingAutopilot). A change made from the customer's own card is confirmed the same way
//   even when their words aren't found (owner, 2026-12-30: "this rule goes for everything"). Only another kind of card, or
//   a person texting them right now (the AI pause), leaves the message waiting on the card for a click (../maya/cardSends);
// - a short gap is only a note when they picked the date themselves.
// Only words are checked, never guessed: a date that isn't in them (or in our offer they said yes to) doesn't count.
import { eq } from "drizzle-orm";
import { opsChatMessages } from "../../drizzle/schema";
import { CLAUDE_CUSTOMER_TASK_ACTION, latestTaskText, taskLaterMessages } from "../../shared/claudeCustomerTasks";
import { customerWords, explicitDate } from "./customerWords";
import type { BookingActionDb } from "./claudeBookingActions";

const DAY_MS = 86_400_000;
/** A request older than this isn't what a change today confirms. */
const ASKED_WITHIN_MS = 14 * DAY_MS;
export type Written = { from: "us" | "customer"; text: string; atMs: number };
export type AskedBy = "text" | "email" | "portal";
export type CustomerAsk = { by: AskedBy; pickedDate: boolean };

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const easternDay = (at: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(at));
/** Do these words, written then, name this day: "January 8", "1/8", "the 8th", "Friday", "tomorrow"? */
export function namesDay(text: string, date: string, writtenAt: number): boolean {
  if (explicitDate(text, date)) return true;
  const away = Math.round((Date.parse(date) - Date.parse(easternDay(writtenAt))) / DAY_MS);
  if (away < 0) return false;
  const weekday = WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()]!;
  if (away <= 13 && new RegExp(`\\b(?:${weekday}|${weekday.slice(0, 3)}${weekday === "tuesday" || weekday === "thursday" ? `|${weekday.slice(0, 4)}` : ""})\\b`, "i").test(text)) return true;
  if (away === 1 && /\btomorrow\b/i.test(text) && !/\bday after tomorrow\b/i.test(text)) return true;
  if (away === 0 && /\b(?:today|tonight)\b/i.test(text)) return true;
  return away <= 31 && new RegExp(`\\b0?${Number(date.slice(8))}(?:st|nd|rd|th)\\b`, "i").test(text);
}
const NO = /\b(?:no|not|nope|never|can['’]?t|cannot|won['’]?t|don['’]?t|doesn['’]?t|isn['’]?t)\b/i;
const YES = /\b(?:yes|yeah|yep|yup|sure|ok|okay|perfect|great|good|works?|fine|please do|go ahead|confirm(?:ed)?|let['’]?s do)\b/i;
const saysYes = (text: string) => YES.test(text) && !NO.test(text);
const NOT_THIS_ONE = /\b(?:cancel\w*|skip\w*|pause\w*|hold off|call off|(?:won['’]?t|don['’]?t|do not|no longer|not) (?:be )?(?:need\w*|want\w*|com(?:e|ing)|home|available)|can['’]?t (?:make|do)|out of town|away|no cleaning)\b/i;

export type AskedChange = { type?: unknown; newDate?: unknown };
/** The customer's words for this change, found in what they wrote; null when they aren't there or don't say it. */
export function findAsk(said: string, change: AskedChange, sources: ReadonlyArray<{ by: AskedBy; messages: readonly Written[] }>, now: number): CustomerAsk | null {
  const quote = customerWords(said), newDate = typeof change.newDate === "string" ? change.newDate : null;
  if (quote.length < 2) return null;
  for (const { by, messages } of sources) for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.from !== "customer" || now - message.atMs > ASKED_WITHIN_MS || !` ${customerWords(message.text)} `.includes(` ${quote} `)) continue;
    // What we had offered right before, when their words are a yes to it.
    const offers: Written[] = [];
    if (saysYes(quote)) for (let before = index - 1; before >= 0 && messages[before]!.from === "us"; before--) offers.push(messages[before]!);
    const pickedDate = Boolean(newDate && (namesDay(quote, newDate, message.atMs) || offers.some((offer) => namesDay(offer.text, newDate, offer.atMs))));
    const asked = change.type === "reschedule_visit" ? pickedDate
      : change.type === "skip_visit" || change.type === "cancel_visit" ? NOT_THIS_ONE.test(quote) || offers.some((offer) => NOT_THIS_ONE.test(offer.text))
      : change.type === "update_instructions" ? quote.split(" ").length >= 3 || offers.length > 0 : false;
    if (asked) return { by, pickedDate };
  }
  return null;
}

/** What this customer wrote to us: on the card itself (its email, portal request or text) and in their text conversation. */
export async function writtenByCustomer(db: BookingActionDb, input: { cardId: number | null; phone: string | null }): Promise<Array<{ by: AskedBy; messages: Written[] }>> {
  const sources: Array<{ by: AskedBy; messages: Written[] }> = [];
  const [card] = input.cardId ? await db.select({ body: opsChatMessages.body, quickAction: opsChatMessages.quickAction, metadata: opsChatMessages.metadata, createdAt: opsChatMessages.createdAt })
    .from(opsChatMessages).where(eq(opsChatMessages.id, input.cardId)).limit(1) : [];
  if (card) {
    let task: { sourceText?: unknown; receivedAt?: unknown; email?: { threadId?: unknown; recipientEmail?: unknown }; items?: unknown } | undefined;
    try { task = JSON.parse(card.metadata ?? "{}").task; } catch { /* no task on it */ }
    if (task?.email && typeof task.sourceText === "string" && Array.isArray(task.items)) {
      const words = task as Parameters<typeof taskLaterMessages>[0], first = Number(task.receivedAt) || new Date(card.createdAt).getTime();
      const messages: Written[] = [{ from: "customer", text: words.sourceText, atMs: first }, ...taskLaterMessages(words).map((later) => ({ from: "customer" as const, text: later.text, atMs: later.at }))];
      // A newer email in the same conversation: its beginning is kept with the thread.
      const { gmailThreadMeta } = await import("../../drizzle/schema");
      const [thread] = await db.select({ from: gmailThreadMeta.senderEmail, at: gmailThreadMeta.lastMessageAt, snippet: gmailThreadMeta.snippet }).from(gmailThreadMeta).where(eq(gmailThreadMeta.threadId, String(task.email.threadId))).limit(1);
      if (thread?.snippet && Number(thread.at) > first && String(thread.from ?? "").toLowerCase() === String(task.email.recipientEmail).toLowerCase() && !customerWords(latestTaskText(words)).includes(customerWords(thread.snippet).slice(0, 80)))
        messages.push({ from: "customer", text: thread.snippet, atMs: Number(thread.at) });
      sources.push({ by: "email", messages });
    } else if (card.quickAction?.startsWith("customer_portal_")) {
      sources.push({ by: "portal", messages: [{ from: "customer", text: card.body, atMs: new Date(card.createdAt).getTime() }] });
    }
  }
  const texts = await (await import("../maya/cardFollowUp")).textsWith(db as never, input.phone);
  if (texts) sources.push({ by: "text", messages: texts.map(({ from, text, atMs }) => ({ from: from === "customer" ? "customer" : "us", text, atMs })) });
  return sources;
}

/** For a change an AI teammate makes from a card. While a person is handling this customer's texts (the AI pause), nothing
 * goes out by itself. */
export async function askedFromCard(db: BookingActionDb, input: { cardId: number | null; phone: string; said: string; change: AskedChange }): Promise<(CustomerAsk & { paused: boolean }) | null> {
  // Their words found: the date they picked counts for a short gap. Not found, on the customer's own card: the change is still
  // what they asked for there, so they are told the same way (owner, 2026-12-30: "finish the fucking task and send the
  // confirmation text message", "this rule goes for everything"). Before, a time-only move ("push it to 4:30") never named a
  // date, so it was never confirmed and the card stayed open.
  const ask = (input.said ? findAsk(input.said, input.change, await writtenByCustomer(db, input), Date.now()) : null)
    ?? await customerCardAsk(db, input.cardId);
  return ask && { ...ask, paused: ask.by !== "email" && await (await import("./conversationPause")).isInstinctPausedSafely(db as never, input.phone) };
}

/** The customer's own card (their text, call, email or portal request): how they reached us. null for any other card (a staff
 * task with no conversation, an alert, a card a teammate made for the office). */
export async function customerCardAsk(db: BookingActionDb, cardId: number | null): Promise<CustomerAsk | null> {
  if (!cardId) return null;
  const [card] = await db.select({ quickAction: opsChatMessages.quickAction, metadata: opsChatMessages.metadata }).from(opsChatMessages).where(eq(opsChatMessages.id, cardId)).limit(1);
  if (!card) return null;
  if (card.quickAction?.startsWith("customer_portal_")) return { by: "portal", pickedDate: false };
  if (card.quickAction !== CLAUDE_CUSTOMER_TASK_ACTION) return null;
  let task: { email?: unknown; call?: unknown; sessionId?: unknown } | undefined;
  try { task = JSON.parse(card.metadata ?? "{}").task; } catch { return null; }
  if (!task) return null;
  if (task.email) return { by: "email", pickedDate: false };
  return task.call || typeof task.sessionId === "number" ? { by: "text", pickedDate: false } : null;
}

/** Instinct's own change from a customer's text or call: did their words pick the new date? (The quote was already checked
 * against the message when the change was saved.) */
export async function pickedTheDate(db: BookingActionDb, task: { customerPhone: string | null; sourceText: string; receivedAt: number }, request: { type: string; newDate?: string | null; evidenceQuote?: string | null }): Promise<boolean> {
  if (!request.newDate || !request.evidenceQuote) return false;
  if (namesDay(request.evidenceQuote, request.newDate, task.receivedAt)) return true;
  return findAsk(request.evidenceQuote, { type: "reschedule_visit", newDate: request.newDate }, await writtenByCustomer(db, { cardId: null, phone: task.customerPhone }), Date.now())?.pickedDate ?? false;
}
