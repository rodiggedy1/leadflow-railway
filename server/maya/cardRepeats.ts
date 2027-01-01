/**
 * The same message twice (owner-approved 2027-01-01: "Prevent duplicate drafts for the same outstanding question" and
 * "Duplicate-draft prevention should also account for messages already successfully sent, not just pending drafts. Preserve
 * intentional follow-ups and reminders, but never accidentally repeat the same communication for the same outstanding step.").
 *
 * - A teammate's new text or email from a card, to the same person, with the same words (or nearly: the same words in another
 *   order, a word or two different) as one already waiting on that card, sent from it, or texted to them since the card
 *   opened, is not put on the card: the earlier one stays as it is. A follow-up that says something new goes on as before.
 * - The message waiting on a card, texted by a person here with the same words: LeadFlow records it as sent, by code.
 * Calls are not compared.
 */
import { isCallItem, type CardSendItem } from "../../shared/cardSends";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

const last10 = (value: unknown) => String(value ?? "").replace(/\D/g, "").slice(-10);
const NOT_WORD = new RegExp("[^\\p{L}\\p{N}]+", "gu");
/** The words only: case, punctuation and spacing don't count. */
export const wordsOf = (text: string) => text.toLowerCase().replace(/\[their secure card link\]|\{link\}|https?:\/\/\S+/g, " link ").replace(NOT_WORD, " ").trim();
/** Exactly the same words (what a person copied from the card). */
export const sameWording = (a: string, b: string) => { const one = wordsOf(a); return one.length > 0 && one === wordsOf(b); };
/** The same words, or nearly (at least 85% of the words of the two together are in both). */
export function nearlySame(a: string, b: string): boolean {
  if (sameWording(a, b)) return true;
  const one = new Set(wordsOf(a).split(" ").filter(Boolean)), two = new Set(wordsOf(b).split(" ").filter(Boolean));
  if (one.size < 4 || two.size < 4) return false;
  const both = Array.from(one).filter((word) => two.has(word)).length;
  return both / (one.size + two.size - both) >= 0.85;
}
const sameContact = (item: Pick<CardSendItem, "contact">, contact: string | null | undefined) => {
  if (!item.contact || !contact) return false;
  return item.contact.includes("@") || contact.includes("@") ? item.contact.toLowerCase() === contact.toLowerCase() : last10(item.contact) === last10(contact);
};

/** Why this new message would repeat one (null: it doesn't). `waiting`: the earlier one is still waiting on the card. */
export async function repeatOf(db: Db, card: { id: number; openedAt: number }, item: CardSendItem): Promise<{ why: string; waiting: boolean } | null> {
  if (isCallItem(item) || !item.text) return null;
  const { sendsOnCard } = await import("./cardSends");
  for (const row of await sendsOnCard(db, card.id)) {
    for (const old of row.send.items) {
      if (isCallItem(old) || !sameContact(old, item.contact) || !nearlySame(old.text, item.text)) continue;
      if (row.send.state === "waiting" && !old.sentAt) return { waiting: true, why: `Not put on the card again: the same message to ${item.to} is already waiting on this card for a click, and it stays there as it is. A follow-up must say something new.` };
      if (old.sentAt || row.send.state === "sent") return { waiting: false, why: `Not put on the card: ${item.to} already got this message from this card. Don't send it again; a follow-up must say something new.` };
    }
  }
  // Texts: the same words already texted to them since this card opened (by anyone here, or by an AI).
  if (item.contact && !item.contact.includes("@")) {
    const { textsWith } = await import("./cardFollowUp");
    const ours = ((await textsWith(db, item.contact).catch(() => null)) ?? []).filter((message) => message.from === "us" && message.atMs >= card.openedAt);
    if (ours.some((message) => nearlySame(message.text, item.text))) return { waiting: false, why: `Not put on the card: ${item.to} was already texted this since this card opened. Don't send it again; a follow-up must say something new.` };
  }
  return null;
}

/** What a person here texted the customer at about `at` (their pause row's time): our text closest to it, within five minutes, after `since`. */
export function staffWording(messages: ReadonlyArray<{ from: string; text: string; atMs: number }>, at: number, since: number): string | null {
  const near = messages.filter((message) => message.from === "us" && message.atMs > since && Math.abs(message.atMs - at) <= 5 * 60_000 && message.text.trim());
  return near.sort((a, b) => Math.abs(a.atMs - at) - Math.abs(b.atMs - at))[0]?.text.trim() ?? null;
}

/** The message on the card this text is: waiting (texted by hand, so it is recorded as sent) or already sent from the card. */
export function matchOnCard(rows: ReadonlyArray<{ id: number; authorName: string; send: { state: string; items: CardSendItem[] } }>, phone: string, words: string): { messageId: number; index: number; authorName: string; waiting: boolean } | null {
  for (const row of rows.slice().reverse()) {
    const index = row.send.items.findIndex((item) => !isCallItem(item) && sameContact(item, phone) && sameWording(item.text, words));
    if (index < 0) continue;
    const item = row.send.items[index]!;
    return { messageId: row.id, index, authorName: row.authorName, waiting: row.send.state === "waiting" && !item.sentAt };
  }
  return null;
}
