/**
 * Send it / Don't send on a card (owner, 2026-12-30: "just two buttons, like send it, don't send. either one closes the task
 * with one click", and "this should also work for email too"). A text, email or call an AI teammate wants to make from a card
 * waits on the teammate's message, word for word, until a person clicks. Saved in that message's metadata (`cardSend`).
 * Shared by the server (server/maya/cardSends) and the board. Pure functions only.
 */
import { isMoneyStep, saysMoneyDecision } from "./cardMoney";
import { addedStepAt, changeFlagOf } from "./claudeCustomerTasks";

export type CardSendFile = { url: string; name: string };
export type CardSendItem = {
  /** The teammate's tool and exactly what it was given: a click runs that, nothing else. */
  tool: string; input: Record<string, unknown>;
  /** Shown on the card. */
  to: string; text: string; subject?: string; files?: CardSendFile[];
  /** The phone (10 digits) or email it goes to; null when only the card knows. */
  contact: string | null;
  sentAt?: number;
};
export type CardSendState = "waiting" | "sending" | "sent" | "not_sent" | "replaced";
export type CardSend = { id: string; cardId: number; state: CardSendState; items: CardSendItem[]; at: number;
  /** Nothing else on the card is left for a person, as the teammate says. */
  only: boolean;
  /** This kind of card is closed by the click (others close by their own proof, a check-in or a payment). */
  closes: boolean;
  /** Whose part of the card this finishes, when another teammate wrote it in the thread. */
  part?: string;
  by?: string; answeredAt?: number; error?: string };

export const CARD_CALL_TOOL = "call_person";
export const isCallItem = (item: Pick<CardSendItem, "tool">) => item.tool === CARD_CALL_TOOL;
const STATES: readonly CardSendState[] = ["waiting", "sending", "sent", "not_sent", "replaced"];

export function cardSendFrom(metadata: unknown): CardSend | null {
  let parsed: unknown = metadata;
  if (typeof metadata === "string") {
    if (!metadata.includes("\"cardSend\"")) return null;
    try { parsed = JSON.parse(metadata); } catch { return null; }
  }
  const send = (parsed as { cardSend?: Partial<CardSend> } | null)?.cardSend;
  if (!send || typeof send !== "object" || !STATES.includes(send.state as CardSendState) || !Array.isArray(send.items)) return null;
  const items = send.items.filter((item) => item && typeof item.tool === "string" && typeof item.text === "string" && typeof item.to === "string" && item.input && typeof item.input === "object");
  return items.length ? { ...send, items } as CardSend : null;
}

/** What has to be settled before one click can finish the card (null: the buttons show). A warning of a booking change has its
 * own answers on the card; "customer not told" is what the click itself settles. */
export function cardSendBlocked(send: Pick<CardSend, "only" | "closes" | "items"> & { at?: number }, steps: ReadonlyArray<{ id?: string; title: string; done: boolean }>): string | null {
  if (!send.closes) return null;
  const open = steps.filter((step) => !step.done && changeFlagOf(step.id)?.kind !== "untold");
  const money = open.find((step) => isMoneyStep(step.title));
  if (money && !send.items.some((item) => saysMoneyDecision(item.text))) return `First decide: ${money.title}`;
  const warning = open.find((step) => { const kind = changeFlagOf(step.id)?.kind; return kind && !(money && step === money); });
  if (warning) return `First answer: ${warning.title}`;
  // Asked for after this was written: its teammate looks at it first, so the click never buries it.
  const later = open.find((step) => (addedStepAt(step.id) ?? 0) > (send.at ?? Infinity));
  if (later) return `Something new came in: ${later.title}`;
  return null;
}

/** The buttons always show (owner, 2026-12-30: "there is nothing to click to send the text on the card"). When something else
 * on the card is still open, the click sends and leaves the card open, so nothing on it is buried. */
export function cardSendKeepsOpen(send: Pick<CardSend, "only" | "closes">, steps: ReadonlyArray<{ id?: string; done: boolean }>): boolean {
  return send.closes && !send.only && steps.some((step) => !step.done && changeFlagOf(step.id)?.kind !== "untold");
}
export const KEEPS_OPEN_NOTE = "The card stays open: something else on it is still waiting.";

/** The two buttons, by what waits. */
export function cardSendLabels(items: readonly CardSendItem[]): { yes: string; no: string } {
  const left = items.filter((item) => !item.sentAt), calls = left.filter(isCallItem).length;
  if (calls && calls === left.length) return { yes: calls > 1 ? "Call them" : "Call", no: "Don't call" };
  if (calls) return { yes: "Send and call", no: "Don't" };
  return { yes: left.length > 1 ? "Send them" : "Send it", no: "Don't send" };
}

const COURTESY = /\b(?:any|other|more|further) (?:other )?questions\b|\banything else\b|\bneed anything\b|\bhow are you\b/i;
/** Does this message ask the customer something they should answer? */
export function asksCustomer(text: string): boolean {
  return text.replace(/https?:\/\/\S+/g, " ").split(/(?<=[.!?])\s+|\n+/).some((part) => /\?["')\]]*$/.test(part.trim()) && !COURTESY.test(part));
}
