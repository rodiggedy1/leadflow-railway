/**
 * Send it / Don't send (owner, 2026-12-30: "just two buttons, like send it, don't send. either one closes the task with one
 * click", and the same for email and calls): what an AI teammate wants to send or say from a card, word for word, on the card
 * and in its thread, made of the board card's own pieces (./BoardCard). Saved in the teammate's message (shared/cardSends.ts); a click goes to server/maya/cardSends.ts.
 */
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { Loader2, Phone } from "lucide-react";
import { cardSendBlocked, cardSendFrom, cardSendLabels, isCallItem, type CardSend, type CardSendItem } from "@shared/cardSends";
import { trpc } from "@/lib/trpc";
import { useOptionalCustomerTasks } from "@/components/ClaudeCustomerTasks";
import { timerClock } from "./AgentTimers";
import { BoardCard, BoardPeople, CardButton, CardLink, CardPanel, CardRows, DoneLine, GmailIcon, TextBubbleIcon } from "./BoardCard";
import { CardSendSlot, type CardSendParts } from "./cardSendSlot";

type Row = { messageId: number; send: CardSend };
type Step = { id?: string; title: string; done: boolean };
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
const CardSendCards = createContext<(CardSendsView & { answers: Answers }) | null>(null);
/** The board's waiting messages, and one place that answers them. */
export function CardSendBoard({ view, children }: { view: CardSendsView; children: ReactNode }) {
  const answers = useAnswers();
  const value = useMemo(() => ({ ...view, answers }), [view, answers]);
  return <CardSendCards.Provider value={value}>{children}</CardSendCards.Provider>;
}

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

type Answers = { busy: ReadonlySet<number>; errors: ReadonlyMap<number, string>; done: ReadonlyMap<string, "sent" | "not_sent">; answer: (row: Row, yes: boolean) => void };
function useAnswers(): Answers {
  const { mutateAsync } = trpc.cardSend.answer.useMutation(), tasks = useOptionalCustomerTasks();
  const refresh = useRef<(() => void) | undefined>(undefined);
  refresh.current = tasks?.refresh;
  const [state, setState] = useState<Omit<Answers, "answer">>({ busy: new Set(), errors: new Map(), done: new Map() });
  const answer = useCallback(({ messageId, send }: Row, yes: boolean) => {
    const save = (busy: boolean, error: string | null, done?: "sent" | "not_sent") => setState((now) => {
      const next = { busy: new Set(now.busy), errors: new Map(now.errors), done: new Map(now.done) };
      if (busy) next.busy.add(messageId); else next.busy.delete(messageId);
      if (error) next.errors.set(messageId, error); else next.errors.delete(messageId);
      if (done) next.done.set(send.id, done);
      return next;
    });
    save(true, null);
    mutateAsync({ messageId, send: yes }).then(
      (result) => { save(false, result.state === "failed" ? result.error ?? "It couldn't be sent." : null, result.state === "failed" ? undefined : result.state); refresh.current?.(); },
      (problem: unknown) => save(false, (problem instanceof Error && problem.message) || "That didn't work. Please try again."));
  }, [mutateAsync]);
  return useMemo(() => ({ ...state, answer }), [state, answer]);
}

const kindOf = (item: CardSendItem) => isCallItem(item) ? "Call" : item.tool.includes("email") ? "Email" : "Text";
const iconOf = (item: CardSendItem) => { const kind = kindOf(item); return kind === "Call" ? <Phone aria-hidden="true" /> : kind === "Email" ? <GmailIcon /> : <TextBubbleIcon />; };
/** "Dana Reyes, (302) 555-0148", as on the rest of the card. */
const whoOf = (item: CardSendItem) => item.to.replace(/\+1(\d{3})(\d{3})(\d{4})\b/, "($1) $2-$3");
const aboutOf = (item: CardSendItem) => isCallItem(item) ? "About" : "Subject";

type Look = { send: CardSend; open: boolean; steps: ReadonlyArray<Step>; busy: boolean; error: string | null; onAnswer: (send: boolean) => void };
/** The words of one item in the card's grey panel, with who gets them. */
function Words({ item, label = true, waiting }: { item: CardSendItem; label?: boolean; waiting: boolean }) {
  return <CardPanel label={label ? <>{kindOf(item)} to {whoOf(item)}{item.sentAt && waiting ? " · Sent" : ""}{item.subject ? <><br />{aboutOf(item)}: {item.subject}</> : null}</> : undefined}>
    <p>{item.text}</p>
    {item.files?.length ? <div className="bcd-links">{item.files.map((file) => <CardLink key={file.url} href={file.url}>{file.name}</CardLink>)}</div> : null}
  </CardPanel>;
}
/** Why there is nothing to click yet, or what went wrong. */
function Notes({ send, open, steps, error }: Pick<Look, "send" | "open" | "steps" | "error">) {
  const status = cardSendStatus(send, open), blocked = status ? null : cardSendBlocked(send, steps), problem = error ?? (status ? null : send.error ?? null);
  return <>{blocked ? <p className="bcd-fine">{blocked}</p> : null}{problem ? <p className="bcd-error" role="alert">{problem}</p> : null}</>;
}
/** The bottom row: Don't send, then Send it on the right; once answered, the card's usual done line. */
function Foot({ send, open, steps, busy, onAnswer, lead = null, usual = null }: Look & { lead?: ReactNode; usual?: ReactNode }) {
  const status = cardSendStatus(send, open), labels = cardSendLabels(send.items), calls = send.items.every(isCallItem);
  if (send.state === "sent" || send.state === "not_sent") return <DoneLine label={send.state === "sent" ? (calls ? "Called" : "Sent") : calls ? "Not called" : "Not sent"} tone={send.state === "sent" ? "ok" : "denied"} name={send.by ?? null} at={send.answeredAt ?? null} />;
  if (status) return <p className={status.tone === "bad" ? "bcd-error" : "bcd-fine"} role="status">{status.text}</p>;
  if (cardSendBlocked(send, steps)) return <>{usual}</>;
  return <div className="bcd-foot is-answer">{lead}
    <CardButton disabled={busy} onClick={() => onAnswer(false)}>{labels.no}</CardButton>
    <CardButton primary disabled={busy} onClick={() => onAnswer(true)}>{busy ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}{labels.yes}</CardButton>
  </div>;
}

/** On its own (in the thread): the same board card, with the message on it. */
export function CardSendView(look: Look) {
  const { send } = look, one = send.items.length === 1 ? send.items[0]! : null, waiting = send.state === "waiting";
  const [who, ...address] = one ? whoOf(one).split(", ") : [""];
  return <BoardCard className={send.state === "sent" ? "is-done" : undefined} icon={iconOf(one ?? send.items[0]!)} title={one ? `${kindOf(one)} to ${who}` : `${send.items.length} messages`} label={waiting ? "Waiting for your answer" : "Message from the card"}>
    {one ? <CardRows rows={[address.length ? ["To", address.join(", ")] : null, one.subject ? [aboutOf(one), one.subject] : null]} /> : null}
    {send.items.map((item, index) => <Words key={index} item={item} label={!one} waiting={waiting} />)}
    <Notes {...look} />
    <Foot {...look} />
  </BoardCard>;
}

/** What the screen shows for one message right now: the saved state, or the click that was just made. */
function useLook(): (row: Row, steps: ReadonlyArray<Step>, open: boolean, answers: Answers) => Look {
  const { me } = useContext(BoardPeople);
  return ({ messageId, send }, steps, open, answers) => {
    const done = send.state === "waiting" ? answers.done.get(send.id) : undefined;
    return { send: done ? { ...send, state: done, by: me || "You", answeredAt: Date.now() } : send, open, steps, busy: answers.busy.has(messageId), error: answers.errors.get(messageId) ?? null,
      onAnswer: (yes) => { if (!answers.busy.has(messageId)) answers.answer({ messageId, send }, yes); } };
  };
}

/** One waiting (or answered) message in the thread, by the teammate's message that holds it. */
export function CardSendBox({ messageId, metadata }: { messageId: number; metadata: string | null }) {
  const send = cardSendFrom(metadata);
  return send ? <ThreadCardSend messageId={messageId} send={send} /> : null;
}
function ThreadCardSend({ messageId, send }: Row) {
  const cards = useContext(CardSendCards), tasks = useOptionalCustomerTasks(), answers = useAnswers(), look = useLook();
  const task = tasks?.tasks.find((row) => row.id === send.cardId);
  const steps = (task?.items ?? []).map((item) => ({ id: item.id, title: item.title, done: Boolean(item.completedBy) }));
  return <CardSendView {...look({ messageId, send }, steps, !(task ? task.status === "done" : cards?.closed.has(send.cardId)), answers)} />;
}

/** What waits on this card: the pieces for the card itself, and for its popup. Null when nothing waits. */
export function useCardSends(cardId: number, steps: ReadonlyArray<Step>, closed = false): (CardSendParts & { looks: Look[]; ready: boolean }) | null {
  const cards = useContext(CardSendCards), look = useLook();
  const rows = closed || !cards || cards.closed.has(cardId) ? [] : (cards.byCard.get(cardId) ?? []).filter((row) => row.send.state === "waiting" || row.send.state === "sending");
  if (!cards || !rows.length) return null;
  const looks = rows.map((row) => look(row, steps, true, cards.answers)), last = looks.length - 1;
  return { looks, ready: looks.some((one) => !cardSendStatus(one.send, true) && !cardSendBlocked(one.send, steps)),
    panels: looks.map((one, index) => <div key={index} style={{ display: "contents" }}>
      {one.send.items.map((item, at) => <Words key={at} item={item} waiting={one.send.state === "waiting"} />)}<Notes {...one} />{index < last ? <Foot {...one} /> : null}</div>),
    foot: (lead, usual) => <Foot {...looks[last]!} lead={lead} usual={usual} /> };
}

/** Around a board card that isn't a customer task: its own bottom row shows what waits (./cardSendSlot). */
export function CardSendHost({ cardId, children }: { cardId: number; children: ReactNode }) {
  const parts = useCardSends(cardId, []);
  const [places, setPlaces] = useState<ReadonlyArray<{ id: string; level: number }>>([]);
  const join = useCallback((id: string, level: number) => {
    setPlaces((now) => [...now.filter((place) => place.id !== id), { id, level }]);
    return () => setPlaces((now) => now.filter((place) => place.id !== id));
  }, []);
  const place = (places.find((entry) => entry.level === 2) ?? places[0])?.id ?? null;
  return <><CardSendSlot.Provider value={parts ? { parts, place, join } : null}>{children}</CardSendSlot.Provider>
    {parts && !place ? parts.looks.map((look, index) => <CardSendView key={index} {...look} />) : null}</>;
}

/** In the task's popup: the popup's own message boxes, and its own footer buttons. */
export function PopupSendButtons({ look }: { look: Look }) {
  if (cardSendStatus(look.send, look.open) || cardSendBlocked(look.send, look.steps)) return null;
  const labels = cardSendLabels(look.send.items);
  return <><button type="button" disabled={look.busy} onClick={() => look.onAnswer(false)}>{labels.no}</button>
    <button type="button" className="cct-primary" disabled={look.busy} onClick={() => look.onAnswer(true)}>{look.busy ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}{labels.yes}</button></>;
}
export const popupSendLabel = (item: CardSendItem) => `${kindOf(item)} to ${whoOf(item)}${item.subject ? ` · ${aboutOf(item)}: ${item.subject}` : ""}`;
export const popupSendNote = (look: Look): string | null => { const status = cardSendStatus(look.send, look.open); return status?.text ?? look.error ?? look.send.error ?? cardSendBlocked(look.send, look.steps); };
