/**
 * What an AI teammate wants to send or say from a card waits for one click (owner, 2026-12-30: "either one closes the task
 * with one click … just two buttons, like send it, don't send", "this should also work for email too", "it should not be able
 * to call without permission either").
 *
 * - On a card, the teammate's own tools (text, email, portal answer, card link, call) send nothing: what they were given is
 *   saved on the teammate's message and shown word for word, with Send it / Don't send (or Call / Don't call).
 * - A click runs the same tool with the same input, by code: no AI turn, and what goes out is what was shown.
 * - Taken once: two people clicking, or a click and a "yes" in the thread, never send it twice.
 * - If it can't be sent, the card stays open and says why.
 * Unchanged: team texts, ETA requests, Instinct's own texts and confirmations, and everything else that goes out by itself.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { and, asc, eq, like } from "drizzle-orm";
import { opsChatMessages } from "../../drizzle/schema";
import { cardSendBlocked, cardSendFrom, cardSendKeepsOpen, isCallItem, type CardSend, type CardSendFile, type CardSendItem } from "../../shared/cardSends";
import type { ChatRow, MayaActionRecord, MayaToolResult, MayaTools, Teammate } from "./chat";
import { CLOSED_AFTER_OK } from "./handoffs";
import { changeMetadata } from "./timers";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

/** What waits for a click. (Emergency mode, calling the staff and a texted booking confirmation are not made from a card.) */
export const CARD_SEND_TOOLS: ReadonlySet<string> = new Set(["text_customer", "email_customer", "reply_by_email", "reply_in_portal", "send_payment_link", "call_person"]);
const LINK = "{link}", LINK_SHOWN = "[their secure card link]";
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const digits = (phone: string) => phone.replace(/\D/g, "").slice(-10);
export const contactOf = (value: string | null | undefined): string | null => { const plain = text(value); return plain.includes("@") ? plain.toLowerCase() : digits(plain) || null; };

const ON_CARD = "ON A CARD THIS SENDS NOTHING BY ITSELF: LeadFlow puts it on the card, word for word, with two buttons for a person (Send it / Don't send, or Call / Don't call). So you may write it without anyone's OK; write it complete and ready to go. ";
/** The tools as a card shows them: what waits for a click says so. */
export function cardSendDefinitions(definitions: Anthropic.Tool[]): Anthropic.Tool[] {
  return definitions.map((tool) => {
    if (!CARD_SEND_TOOLS.has(tool.name)) return tool;
    const { wait_for_ok: _off, ...properties } = (tool.input_schema.properties ?? {}) as Record<string, unknown>;
    return { ...tool, description: `${ON_CARD}${tool.description ?? ""}`, input_schema: { ...tool.input_schema, properties } };
  });
}
/** In a card's thread the usual tools can also put new words on the card for a click. */
export function withWaitForOk(tool: Anthropic.Tool): Anthropic.Tool {
  return !CARD_SEND_TOOLS.has(tool.name) ? tool : { ...tool, input_schema: { ...tool.input_schema, properties: { ...(tool.input_schema.properties as Record<string, unknown>),
    wait_for_ok: { type: "boolean", description: "Only in an open card's thread: true sends nothing and puts it on the card, word for word, with Send it / Don't send buttons (when they want to see new words first)." } } } };
}
export const WAIT_ONLY_ON_CARD = "wait_for_ok only works in an open card's thread. Write the exact words in your message and ask; send it when they say yes.";

/** One message or call as it will go out, or why it can't. */
export async function cardSendItem(db: Db, card: Pick<ChatRow, "metadata">, name: string, input: Record<string, unknown>, files: readonly CardSendFile[],
  check?: import("./recipientCheck").RecipientCheck): Promise<CardSendItem | string> {
  const { wait_for_ok: _asked, ...given } = input;
  const body = text(given.text), who = text(given.customerName);
  const phone = async (raw: unknown) => (await import("../utils/phone")).normalizePhone(text(raw));
  const base = { tool: name, input: given };
  switch (name) {
    case "text_customer": {
      let to = await phone(given.phone);
      // Recipient check (owner-approved 2027-01-01): nothing waits on a card for a number that isn't theirs (a record key alone
      // gives the record's number); the click checks again.
      if (check && (to || text(given.record))) { const checked = await check.phone({ phone: to ?? undefined, record: given.record, name: who }); if (!checked.ok) return checked.error; to = checked.value; }
      if (!to) return "That isn't a US phone number.";
      if (!body) return "The text is empty.";
      if (body.length > 1600) return "The text is too long (1600 characters at most).";
      return { ...base, to: who ? `${who}, ${to}` : to, text: body, contact: contactOf(to) };
    }
    case "email_customer": {
      const to = text(given.email).replace(/^.*<([^>]+)>.*$/, "$1").toLowerCase();
      if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(to)) return "That isn't an email address.";
      if (check) { const checked = await check.email({ email: to, record: given.record, name: who }); if (!checked.ok) return checked.error; }
      if (!body) return "The email is empty.";
      if (body.length > 10000) return "The email is too long (10000 characters at most).";
      const thread = await (await import("./emailCustomer")).emailThreadWith(db, to);
      return { ...base, to: who ? `${who}, ${to}` : to, text: body, subject: thread?.subject || text(given.subject) || "Maids in Black", contact: to,
        ...(given.attachPdfs === true && files.length ? { files: files.map(({ url, name }) => ({ url, name })) } : {}) };
    }
    case "reply_by_email": {
      const thread = (await import("./followThroughTools")).emailThreadOf(card);
      if (!thread) return "This card has no email thread.";
      if (!body) return "Write the reply.";
      if (body.length > 5000) return "The email is too long (5000 characters at most).";
      return { ...base, to: thread.to, text: body, subject: thread.subject, contact: thread.to.toLowerCase() };
    }
    case "reply_in_portal": {
      if (!(await import("./followThroughTools")).portalJobOf(card)) return "This card has no portal booking.";
      if (!body) return "Write the reply.";
      if (body.length > 1600) return "The answer is too long (1600 characters at most).";
      return { ...base, to: "the customer, in their portal and by text", text: body, contact: contactOf((await import("./cardAdmin")).cardCustomerPhone(card.metadata)) };
    }
    case "send_payment_link": {
      const bookingId = Number(given.bookingId);
      if (!Number.isSafeInteger(bookingId) || bookingId <= 0) return "Give the LeadFlow booking id.";
      try {
        const link = await (await import("../bookingPaymentLink")).createPaymentLink(db, bookingId);
        const earlier = link.customerPhone ? await (await import("./paymentLinkRepeat")).recentCardLinkText(db, link.customerPhone, Date.now()) : null;
        if (earlier) return `${link.customerName} already got a card link in the last day (from ${earlier.by}). Don't send another.`;
        const template = body ? (body.includes(LINK) ? body : `${body}\n${LINK}`) : link.message.replace(link.url, LINK);
        return { tool: name, input: { bookingId, text: template }, to: [link.customerName, link.customerPhone].filter(Boolean).join(", "), text: template.replace(LINK, LINK_SHOWN), contact: contactOf(link.customerPhone) };
      } catch (error) { return error instanceof Error ? error.message : String(error); }
    }
    case "call_person": {
      let to = text(given.phone);
      const name = text(given.personName), about = text(given.about), words = text(given.instructions);
      if ((!to && !(check && text(given.record))) || !name) return "Give their phone number and name.";
      if (!about || words.length < 10) return "Say what the call is about and what to tell them.";
      if (words.length > 1000) return "What to say is too long (1000 characters at most).";
      if (check) { const checked = await check.phone({ phone: to || undefined, record: given.record, name, international: true }); if (!checked.ok) return checked.error; to = checked.value; }
      return { ...base, to: `${name}, ${to}`, text: words, subject: about, contact: contactOf(to) };
    }
    default: return "This can't wait on a card.";
  }
}

const SAVED = "Nothing went out. It's on the card now, word for word, with buttons for a person; one click sends it or drops it, and finishes the card. Don't write it again in your message and don't say it was sent: say in one line why, and tag who should click. To change it, call the tool again. Then finish_card \"needs_you\", with only_ok_left true when this click is all that's left.";

/** What one turn of a teammate puts on the card. The same kind of message to the same person: the last one counts.
 * With `repeats` (the card, when its own teammate works it): the same message again is not put on it (./cardRepeats). */
export function createCardSends(db: Db, card: Pick<ChatRow, "metadata">, files: () => readonly CardSendFile[], check?: import("./recipientCheck").RecipientCheck,
  repeats?: { id: number; openedAt: number }) {
  const items: CardSendItem[] = [];
  let keptWaiting = false;
  return {
    items: () => items,
    /** A message was not written again because the same one still waits on the card: that one stays. */
    keptWaiting: () => keptWaiting,
    async add(name: string, input: Record<string, unknown>): Promise<MayaToolResult> {
      const item = await cardSendItem(db, card, name, input, files(), check);
      if (typeof item === "string") return { output: { error: item } };
      const repeat = repeats ? await (await import("./cardRepeats")).repeatOf(db, repeats, item).catch(() => null) : null;
      if (repeat) { if (repeat.waiting) keptWaiting = true; return { output: { error: repeat.why } }; }
      const same = items.findIndex((other) => isCallItem(other) === isCallItem(item) && other.contact === item.contact);
      if (same >= 0) items.splice(same, 1, item); else items.push(item);
      return { output: { onTheCard: true, sent: false, next: SAVED } };
    },
  };
}

type SendRow = { id: number; authorName: string; send: CardSend };
export async function sendsOnCard(db: Db, cardId: number): Promise<SendRow[]> {
  const rows = await db.select({ id: opsChatMessages.id, authorName: opsChatMessages.authorName, metadata: opsChatMessages.metadata }).from(opsChatMessages)
    .where(and(eq(opsChatMessages.threadParentId, cardId), like(opsChatMessages.metadata, "%\"cardSend\"%"))).orderBy(asc(opsChatMessages.id)) as Array<{ id: number; authorName: string; metadata: string | null }>;
  return (Array.isArray(rows) ? rows : []).flatMap((row) => { const send = cardSendFrom(row.metadata); return send ? [{ id: row.id, authorName: row.authorName, send }] : []; });
}
export const waitingSends = async (db: Db, cardId: number) => (await sendsOnCard(db, cardId)).filter((row) => row.send.state === "waiting");

const changeSend = (db: Db, messageId: number, change: (send: CardSend) => Partial<CardSend> | null, more: (metadata: Record<string, any>) => Record<string, any> = (metadata) => metadata) =>
  changeMetadata(db, messageId, (metadata) => { const send = cardSendFrom(metadata), next = send && change(send); return send && next ? more({ ...metadata, cardSend: { ...send, ...next } }) : null; });

/** Texts and emails still waiting on the card that were written before `before` stop waiting ("replaced"): the customer was
 * already told something newer by LeadFlow's own confirmation (../instinct/changeParts answerToldLater, owner 2026-12-30).
 * Calls stay as they are. Returns how many stopped. */
export async function withdrawCardSends(db: Db, cardId: number, before: number): Promise<number> {
  let stopped = 0;
  for (const row of await waitingSends(db, cardId)) {
    if (row.send.at >= before || row.send.items.some((item) => isCallItem(item))) continue;
    if (await changeSend(db, row.id, (send) => (send.state === "waiting" ? { state: "replaced", answeredAt: Date.now() } : null))) stopped++;
  }
  return stopped;
}

/** A person here texted the message waiting on the card themselves, word for word: it is recorded as sent, nothing goes out
 * (owner-approved 2027-01-01). Returns the message as it is now, or null when it wasn't waiting anymore. */
export async function markSentByHand(db: Db, messageId: number, index: number, by: string): Promise<CardSend | null> {
  let after: CardSend | null = null;
  const now = Date.now();
  const ok = await changeSend(db, messageId, (send) => {
    if (send.state !== "waiting" || !send.items[index] || send.items[index]!.sentAt) return null;
    const items = send.items.map((item, at) => (at === index ? { ...item, sentAt: now } : item));
    const next = { items, ...(items.every((item) => item.sentAt) ? { state: "sent" as const, by, answeredAt: now } : {}) };
    after = { ...send, ...next };
    return next;
  });
  return ok ? after : null;
}

let sequence = 0;
/** What goes on the teammate's new message: what they wrote this turn, or (with `keep`) what still waits from before. Their
 * older ones stop waiting first, so only one of them can ever be clicked. */
export async function placeCardSend(db: Db, input: { card: Pick<ChatRow, "id" | "quickAction">; author: string; items: CardSendItem[]; only: boolean; keep: boolean; look: boolean; part?: string }): Promise<CardSend | null> {
  if (!input.look && !input.items.length) return null;
  const taken: CardSend[] = [];
  const same = (send: CardSend) => send.items.some((old) => input.items.some((item) => isCallItem(item) === isCallItem(old) && item.contact === old.contact));
  for (const row of await waitingSends(db, input.card.id)) {
    if ((row.authorName === input.author || same(row.send)) && await changeSend(db, row.id, (send) => (send.state === "waiting" ? { state: "replaced", answeredAt: Date.now() } : null))) taken.push(row.send);
  }
  const items = input.items.length ? input.items : input.keep ? taken.at(-1)?.items ?? [] : [];
  return items.length ? { id: `s${Date.now().toString(36)}${sequence++}`, cardId: input.card.id, state: "waiting", items, at: Date.now(), only: input.only, ...(input.part ? { part: input.part } : {}),
    // With more left to do, a task's click waits until its steps are settled; on a card without steps it only sends.
    closes: input.card.quickAction === "claude_customer_task" ? input.only || !input.part : input.only && CLOSED_AFTER_OK.has(input.card.quickAction ?? "") } : null;
}

/** For a teammate who looks at the card again, or answers in its thread: what waits, as it was shown. */
export function waitingSendsNote(rows: readonly SendRow[], inThread: boolean): string | null {
  if (!rows.length) return null;
  const list = rows.flatMap((row) => row.send.items.filter((item) => !item.sentAt).map((item) => `- ${row.authorName}, ${isCallItem(item) ? "a call" : item.subject ? "an email" : "a text"} to ${item.to}${item.subject ? ` (${item.subject})` : ""}: "${item.text}"`));
  return [
    "WAITING ON THIS CARD FOR A PERSON'S CLICK (not sent, shown word for word with buttons):", ...list,
    inThread ? "When someone here says yes to it, send it now with the usual tool, the same words. When they want other words, or want to see it first, call the tool with wait_for_ok true: the new words go on the card with the buttons, in place of the old ones. When they don't want it sent, don't send it."
      : "Your own one stops waiting when you finish this look, unless you say only_ok_left true (it then stays as it is). If what came in changed it, write it again with the tool; if it isn't needed anymore, say so.",
  ].join("\n");
}

const RECENT_MS = 10 * 60_000;
/** A "yes" in the thread: takes the message that waits so its button can't send it too. */
async function takeForThread(db: Db, cardId: number, call: boolean, contact: string | null, by: string): Promise<{ messageId: number; index: number } | "busy" | null> {
  const match = (item: CardSendItem) => isCallItem(item) === call && (!item.contact || !contact || item.contact === contact);
  const rows = (await sendsOnCard(db, cardId)).filter((row) => row.send.items.some(match));
  for (const row of rows.slice().reverse()) {
    const index = row.send.items.findIndex((item) => match(item) && !item.sentAt);
    if (row.send.state !== "waiting" || index < 0) continue;
    const now = Date.now();
    const ok = await changeSend(db, row.id, (send) => {
      if (send.state !== "waiting" || send.items[index]?.sentAt) return null;
      const items = send.items.map((item, at) => (at === index ? { ...item, sentAt: now } : item));
      return { items, ...(items.every((item) => item.sentAt) ? { state: "sent" as const, by, answeredAt: now } : {}) };
    });
    return ok ? { messageId: row.id, index } : "busy";
  }
  return rows.some((row) => ["sending", "sent"].includes(row.send.state) && Date.now() - (row.send.answeredAt ?? 0) < RECENT_MS) ? "busy" : null;
}

/** The teammate's tools in an open card's thread: a yes sends what waits once, and wait_for_ok puts new words on the card. */
export function threadSends(db: Db, message: ChatRow, card: ChatRow, tools: MayaTools) {
  const sends = createCardSends(db, card, () => tools.attached?.() ?? [], tools.recipients);
  return {
    items: sends.items,
    /** What goes on the reply: with new words, the card's own teammate's part is what the click finishes. */
    place: async (author: string): Promise<CardSend | null> => {
      if (!sends.items().length) return null;
      const { partWaiting } = await import("./followThrough");
      const part = await partWaiting(db, card.id);
      return placeCardSend(db, { card, author, items: sends.items(), only: part.only, keep: false, look: false, part: part.name ?? author });
    },
    run: async (name: string, input: Record<string, unknown>): Promise<MayaToolResult> => {
      if (!CARD_SEND_TOOLS.has(name)) return tools.run(name, input);
      if (input.wait_for_ok === true) return sends.add(name, input);
      const contact = contactOf(text(input.phone) || text(input.email) || null);
      const taken = await takeForThread(db, card.id, isCallItem({ tool: name }), contact, message.authorName);
      if (taken === "busy") return { output: { error: "Not sent again: someone just sent this from the card's button. Read the thread; send another one only if they ask for a different message." } };
      const result = await tools.run(name, input);
      if (taken && result.action?.ok !== true) await changeSend(db, taken.messageId, (send) => ({ state: "waiting", by: undefined, answeredAt: undefined,
        items: send.items.map((item, at) => (at === taken.index ? { ...item, sentAt: undefined } : item)) }));
      return result;
    },
  };
}

// ── The click ───────────────────────────────────────────────────────────────────────────────────────────────────────
export class CardSendError extends Error {}
export type CardSendDeps = {
  /** Runs one saved tool call as this teammate (./cardSendsLive). */
  run(input: { item: CardSendItem; card: ChatRow; teammate: Teammate; messageId: number; by: string }): Promise<MayaToolResult>;
  broadcast(event: string, data: Record<string, unknown>): void;
};

/** A person clicked. Returns how it ended; throws CardSendError with plain words when there is nothing to answer. */
export async function answerCardSend(db: Db, input: { messageId: number; send: boolean; by: string; person?: { id: string; name: string } }, deps: CardSendDeps): Promise<{ state: "sent" | "not_sent" | "failed"; closed: boolean; error?: string }> {
  const [{ cardIsOpen, cardSteps }, { afterCardSend, readCardRow }, { handoffTeammate }] = await Promise.all([import("./cardFollowUp"), import("./followThrough"), import("./handoffs")]);
  const { messageId, by } = input;
  const row = await readCardRow(db, messageId);
  const send = cardSendFrom(row?.metadata ?? null), card = row?.threadParentId ? await readCardRow(db, row.threadParentId) : null;
  if (!row || !send || !card) throw new CardSendError("This message isn't waiting anymore.");
  const teammate = handoffTeammate(row.authorName);
  if (!teammate) throw new CardSendError("This message isn't waiting anymore.");
  if (send.state === "waiting" && !cardIsOpen(card)) throw new CardSendError("This card is already closed, so nothing was sent.");
  const blocked = cardSendBlocked(send, cardSteps(card));
  if (send.state === "waiting" && blocked) throw new CardSendError(blocked);
  if (send.state === "waiting" && send.closes && card.quickAction === "claude_customer_task") {
    const task = await (await import("../instinct/claudeCustomerTasksStore")).createClaudeCustomerTasksStore(db as never).get(card.id);
    if (task && await (await import("../instinct/changeParts")).changesNeedStaff(db, task, true)) throw new CardSendError("First finish the booking change on this card: it still needs a person.");
  }
  const now = Date.now();
  if (!await changeSend(db, messageId, (current) => (current.state === "waiting" ? { state: input.send ? "sending" : "not_sent", by, answeredAt: now, error: undefined } : null))) {
    const latest = cardSendFrom((await readCardRow(db, messageId))?.metadata ?? null);
    throw new CardSendError(latest?.state === "replaced" ? "There is a newer message on this card." : `${latest?.by ?? "Someone"} already answered this one.`);
  }
  const refresh = () => { try { deps.broadcast("new_message", { channel: card.channel ?? "command", threadParentId: card.id }); } catch { /* screen refresh only */ } };
  refresh();
  const actions: MayaActionRecord[] = [], items = send.items.slice();
  let error: string | null = null;
  if (input.send) for (let index = 0; index < items.length && !error; index++) {
    if (items[index]!.sentAt) continue;
    let result: MayaToolResult;
    try { result = await deps.run({ item: items[index]!, card, teammate, messageId, by }); }
    catch (thrown) { result = { output: { error: thrown instanceof Error ? thrown.message : String(thrown) } }; }
    if (result.action) actions.push({ ...result.action, at: Date.now() });
    if (result.action?.ok === true) items[index] = { ...items[index]!, sentAt: Date.now() };
    else error = text(result.action?.summary) || text((result.output as { error?: unknown } | null)?.error) || "It couldn't be sent.";
  }
  const saved = await changeSend(db, messageId, () => ({ items, ...(input.send ? (error ? { state: "waiting" as const, error: error.slice(0, 300), by: undefined, answeredAt: undefined } : { state: "sent" as const }) : {}) }),
    (metadata) => ({ ...metadata, ...(actions.length ? { mayaActions: [...(Array.isArray(metadata.mayaActions) ? metadata.mayaActions : []), ...actions] } : {}) }));
  if (!saved) console.error(`[Card send] message ${messageId}: how it went wasn't saved (${error ? "failed" : input.send ? "sent" : "not sent"})`);
  if (error) { refresh(); return { state: "failed", closed: false, error }; }
  // What the message was about is settled with it: "customer not told", on this card and on the change's own card.
  const told = items.filter((item) => !isCallItem(item));
  if (told.length) await (await import("../instinct/changeFlags")).settleUntold(db, { cardId: card.id, phone: (await import("./cardAdmin")).cardCustomerPhone(card.metadata) ?? told.map((item) => item.contact).find((contact) => contact && !contact.includes("@")) ?? null,
    words: told.map((item) => item.text).join("\n"), sent: input.send, person: input.person ?? { id: `clicked:${by}`.slice(0, 64), name: by } });
  const closed = await afterCardSend(db, card, teammate, { messageId, send, by, sent: input.send, items, keepOpen: cardSendKeepsOpen(send, cardSteps(card)) }) === "closed";
  refresh();
  console.info(`[Card send] ${by} ${input.send ? "sent" : "dropped"} ${row.authorName}'s message ${messageId} on card ${card.id}${closed ? ", card closed" : ""}`);
  return { state: input.send ? "sent" : "not_sent", closed };
}
