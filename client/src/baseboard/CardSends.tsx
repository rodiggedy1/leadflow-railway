/**
 * Send it / Don't send (owner, 2026-12-30: "just two buttons, like send it, don't send. either one closes the task with one
 * click", and the same for email and calls): what an AI teammate wants to send or say from a card, word for word, on the card
 * and in its thread. Saved in the teammate's message (shared/cardSends.ts); a click goes to server/maya/cardSends.ts.
 */
import { createContext, useContext, useState } from "react";
import { Mail, MessageSquare, Paperclip, Phone } from "lucide-react";
import { cardSendBlocked, cardSendFrom, cardSendLabels, isCallItem, type CardSend, type CardSendItem } from "@shared/cardSends";
import { trpc } from "@/lib/trpc";
import { useOptionalCustomerTasks } from "@/components/ClaudeCustomerTasks";
import { timerClock } from "./AgentTimers";
import "./card-sends.css";

type Row = { messageId: number; send: CardSend };
export type CardSendsView = { byCard: ReadonlyMap<number, Row[]>; closed: ReadonlySet<number> };
type FeedMessage = { id: number; threadParentId: number | null; role: string; metadata: string | null };

/** What waits on each card, and which board cards are done (a task's own status comes from the task list). */
export function cardSendsByCard(messages: ReadonlyArray<FeedMessage>): CardSendsView {
  const byCard = new Map<number, Row[]>(), closed = new Set<number>();
  for (const message of messages) {
    if (message.metadata?.includes("\"boardCard\"")) {
      try { if ((JSON.parse(message.metadata) as { boardCard?: { doneBy?: unknown } }).boardCard?.doneBy) closed.add(message.id); } catch { /* not a card */ }
    }
    if (!message.threadParentId || message.role !== "agent") continue;
    const send = cardSendFrom(message.metadata);
    if (send) byCard.set(message.threadParentId, [...(byCard.get(message.threadParentId) ?? []), { messageId: message.id, send }]);
  }
  return { byCard, closed };
}
export const CardSendCards = createContext<CardSendsView | null>(null);

/** Still "sending" after this long: the app restarted in the middle, so nobody can say whether it went out. */
const SENDING_STALE_MS = 5 * 60_000;

/** The line for one that was answered, or isn't waiting anymore. */
export function cardSendStatus(send: CardSend, open: boolean, nowMs: number = Date.now()): { text: string; tone: "ok" | "off" | "busy" | "bad" } | null {
  const calls = send.items.every(isCallItem), by = send.by ?? "Someone", at = send.answeredAt ? ` · ${timerClock(send.answeredAt, nowMs)}` : "";
  switch (send.state) {
    case "sent": return { text: `${by} ${calls ? "said yes to the call" : "sent it"}${at}`, tone: "ok" };
    case "not_sent": return { text: `${by} chose not to ${calls ? "call" : "send it"}${at}`, tone: "off" };
    case "replaced": return { text: calls ? "Not called: there is a newer one" : "Not sent: there is a newer one", tone: "off" };
    case "sending": return nowMs - (send.answeredAt ?? 0) > SENDING_STALE_MS
      ? { text: `LeadFlow stopped while ${calls ? "calling" : "sending"}. Check the customer's conversation to see whether it went out.`, tone: "bad" }
      : { text: calls ? "Calling…" : "Sending…", tone: "busy" };
    default: return open ? null : { text: calls ? "Not called: the card was closed" : "Not sent: the card was closed", tone: "off" };
  }
}

const kindOf = (item: CardSendItem) => isCallItem(item) ? { Icon: Phone, label: "Call" } : item.tool.includes("email") ? { Icon: Mail, label: "Email" } : { Icon: MessageSquare, label: "Text" };

export function CardSendView({ send, open, steps, busy, error, onAnswer }: { send: CardSend; open: boolean; steps: ReadonlyArray<{ id?: string; title: string; done: boolean }>; busy: boolean; error: string | null; onAnswer: (send: boolean) => void }) {
  const status = cardSendStatus(send, open), blocked = status ? null : cardSendBlocked(send, steps), labels = cardSendLabels(send.items);
  const problem = error ?? (status ? null : send.error ?? null);
  return <section className="bb-card-send" data-state={status ? status.tone : "wait"} aria-label={status ? "Message from the card" : "Waiting for your answer"}>
    {send.items.map((item, index) => {
      const { Icon, label } = kindOf(item);
      return <div key={index} className="bb-card-send-item">
        <p className="bb-card-send-to"><Icon aria-hidden="true" /><b>{label}</b> to {item.to}{item.sentAt && !status ? <em>Sent</em> : null}</p>
        {item.subject ? <p className="bb-card-send-subject">{isCallItem(item) ? "About" : "Subject"}: {item.subject}</p> : null}
        <blockquote>{item.text}</blockquote>
        {item.files?.length ? <p className="bb-card-send-files">{item.files.map((file) => <a key={file.url} href={file.url} target="_blank" rel="noreferrer"><Paperclip aria-hidden="true" />{file.name}</a>)}</p> : null}
      </div>;
    })}
    {problem ? <p className="bb-card-send-error" role="alert">{problem}</p> : null}
    {status ? <p className="bb-card-send-status" role="status">{status.text}</p>
      : blocked ? <p className="bb-card-send-status">{blocked}</p>
      : <div className="bb-card-send-buttons">
        <button type="button" className="is-yes" disabled={busy} onClick={() => onAnswer(true)}>{busy ? "One moment…" : labels.yes}</button>
        <button type="button" disabled={busy} onClick={() => onAnswer(false)}>{labels.no}</button>
      </div>}
  </section>;
}

/** One waiting (or answered) message, by the teammate's message that holds it. */
export function CardSendBox({ messageId, metadata, waitingOnly = false }: { messageId: number; metadata: string | null | CardSend; waitingOnly?: boolean }) {
  const send = metadata && typeof metadata === "object" ? metadata : cardSendFrom(metadata);
  return send ? <LiveCardSend messageId={messageId} send={send} waitingOnly={waitingOnly} /> : null;
}

function LiveCardSend({ messageId, send, waitingOnly }: { messageId: number; send: CardSend; waitingOnly: boolean }) {
  const cards = useContext(CardSendCards), tasks = useOptionalCustomerTasks();
  const answer = trpc.cardSend.answer.useMutation();
  const [done, setDone] = useState<{ id: string; state: "sent" | "not_sent" } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const task = tasks?.tasks.find((row) => row.id === send.cardId);
  const open = !(task ? task.status === "done" : cards?.closed.has(send.cardId));
  const shown: CardSend = done?.id === send.id && send.state === "waiting" ? { ...send, state: done.state, by: "You" } : send;
  if (waitingOnly && (shown.state === "sending" ? false : shown.state !== "waiting" || !open)) return null;
  const onAnswer = (yes: boolean) => {
    if (answer.isPending) return;
    setError(null);
    answer.mutate({ messageId, send: yes }, {
      onSuccess: (result) => { if (result.state === "failed") setError(result.error ?? "It couldn't be sent."); else setDone({ id: send.id, state: result.state }); tasks?.refresh(); },
      onError: (problem) => setError(problem.message || "That didn't work. Please try again."),
    });
  };
  return <CardSendView send={shown} open={open} steps={(task?.items ?? []).map((item) => ({ id: item.id, title: item.title, done: Boolean(item.completedBy) }))} busy={answer.isPending} error={error} onAnswer={onAnswer} />;
}

/** What waits on this card, under the card itself. */
export function CardSendsOnCard({ cardId }: { cardId: number }) {
  const rows = useContext(CardSendCards)?.byCard.get(cardId)?.filter((row) => row.send.state === "waiting" || row.send.state === "sending");
  return rows?.length ? <>{rows.map((row) => <CardSendBox key={row.messageId} messageId={row.messageId} metadata={row.send} waitingOnly />)}</> : null;
}
