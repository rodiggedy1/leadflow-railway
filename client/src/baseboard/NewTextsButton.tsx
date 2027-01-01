// Texts in the boards' top bar. Owner-approved 2026-12-31 ("let's do arrival cards"), replacing the list that opened by
// itself (option C, 2026-12-24), and restyled the same day ("Build the card look", see cardLook.tsx):
// - The count is people waiting for a reply: a customer or cleaner texted, nobody has opened it on this computer, and the
//   last message is still theirs (an Instinct or staff reply takes it off). Faces of the newest ones sit in the button;
//   the count turns red once someone has waited over 15 minutes.
// - Every new text slides in as a card at the top right (under any new-lead card), even if Instinct
//   already answered it (the count above still only counts people waiting). The 3 newest stay on screen, one under
//   another, until someone closes one or replies (owner, 2027-01-01: "don't disappear the sms keep at least 3");
//   a 4th new text moves the oldest card back into the button.
//   Text message look (owner, 2027-01-01, "Build this look"): a small green messages line ("Text message" or "Team text")
//   and the time, the person and their words, a blue dot while they wait for a reply. No buttons: a click anywhere on the
//   card opens the existing reply drawer (what Reply did); the X shows on hover. Same slide-in as the other cards.
// - Clicking the button opens the texts box under it again (owner, 2027-01-01: "bring back the sms box", only on a click:
//   the cards already pop up): the 5 most recent texts, newest first, Show more for 10, Thumbtack's automatic notice left
//   out. Picking a person opens the existing reply drawer and the box closes so it does not cover the drawer.
// Read only: it shows the text list Command Chat already loads. Nothing here sends a text or changes a conversation.
import React, { useEffect, useRef, useState } from "react";
import { ChevronRight, MessageSquareText, X } from "lucide-react";
import { LATE_AFTER_MS, textName, textPreview, textTime, timeLabel, type BoardTextConversation } from "./boardTextsModel";
import type { CommandSearchTexts } from "./BoardTexts";
import { InArrivalSlot } from "./arrivalStack";
import "./cards.css";
import "./new-texts.css";

/** How many texts the box shows before "Show more", and after it. */
export const SHOWN_FIRST = 5;
export const SHOWN_MORE = 10;
/** This many arrival cards stay on screen (no timer); a newer text makes the oldest make room. */
export const MAX_CARDS = 3;

export type NewTextsInfo = {
  /** Conversations whose newest customer text nobody has opened on this computer yet. */
  unreadIds: readonly number[];
  /** Goes up by one each time a new text comes in: an arrival card slides in. */
  arrivals: number;
};

/**
 * Thumbtack's automatic notice ("We couldn't connect you yet. To contact this customer, accept the lead on Thumbtack.")
 * comes from the customer's relay number but the customer did not write it, so nobody is waiting for a reply.
 * Same exact-sentence test as server/leads/conversationThread.ts isThumbtackRelayNotice: spacing, apostrophe style and case ignored.
 */
export function isThumbtackNotice(text: unknown): boolean {
  return typeof text === "string" && text.replace(/[\u2018\u2019\u02bc]/g, "'").replace(/\s+/g, " ").trim().toLowerCase()
    === "we couldn't connect you yet. to contact this customer, accept the lead on thumbtack.";
}

/** Waiting for a reply: not opened here yet, and the customer (or cleaner) still has the last word (not Thumbtack's notice). */
export function waitingTexts<T extends BoardTextConversation>(conversations: readonly T[], unreadIds: readonly number[]): T[] {
  const unread = new Set(unreadIds);
  return conversations.filter((c) => unread.has(c.id) && c.hasUnanswered && !isThumbtackNotice(c.lastMessageText))
    .sort((a, b) => textTime(b) - textTime(a));
}

/** The box: the most recent texts, newest first, without Thumbtack's automatic notice (owner, 2027-01-01). */
export function newTextsList<T extends BoardTextConversation>(conversations: readonly T[], unreadIds: readonly number[]) {
  const waitingIds = new Set(waitingTexts(conversations, unreadIds).map((c) => c.id));
  const rows = conversations.filter((c) => !isThumbtackNotice(c.lastMessageText)).sort((a, b) => textTime(b) - textTime(a));
  return { rows, waiting: waitingIds, unread: new Set(unreadIds) };
}

/** Texts that came in since the last look (`seen`: each conversation's newest time then), not opened here yet, newest first.
 *  Every new customer or cleaner text gets a card, even when Instinct already answered it before the list refreshed
 *  (owner, 2026-12-25: "every new text", and 2027-01-01 fix: the card had stopped showing for texts the AI answered fast).
 *  Thumbtack's automatic notice still gets none. */
export function arrivedTexts<T extends BoardTextConversation>(seen: ReadonlyMap<number, number>, conversations: readonly T[], unreadIds: readonly number[]): T[] {
  const unread = new Set(unreadIds);
  return conversations.filter((c) => unread.has(c.id) && !isThumbtackNotice(c.lastMessageText) && textTime(c) > (seen.get(c.id) ?? 0))
    .sort((a, b) => textTime(b) - textTime(a));
}

export const isLate = (conversation: BoardTextConversation, nowMs: number) => nowMs - textTime(conversation) > LATE_AFTER_MS;

export const newTextsLabel = (count: number) => count === 0 ? "Texts" : count === 1 ? "1 text waiting" : `${count > 99 ? "99+" : count} texts waiting`;

const timesOf = (conversations: readonly BoardTextConversation[]) => new Map(conversations.map((c) => [c.id, textTime(c)] as const));

/** `listOpen` / `onToggleList` / `onCloseList`: the shell keeps one list open at a time (texts, leads or tasks). */
export function NewTextsButton({ texts, listOpen, onToggleList, onCloseList }: {
  texts: CommandSearchTexts; listOpen: boolean; onToggleList: () => void; onCloseList: () => void;
}) {
  return texts.newTexts ? <NewTexts texts={texts} info={texts.newTexts} open={listOpen} onToggle={onToggleList} onClose={onCloseList} /> : null;
}

type Card = { key: string; conversation: BoardTextConversation };

function NewTexts({ texts, info, open, onToggle, onClose }: { texts: CommandSearchTexts; info: NewTextsInfo; open: boolean; onToggle: () => void; onClose: () => void }) {
  const [cards, setCards] = useState<Card[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setNowMs(Date.now()), 30_000); return () => clearInterval(timer); }, []);
  const firstArrivals = useRef(info.arrivals);
  const seenArrivals = useRef(info.arrivals);
  // Each conversation's newest time before the latest refresh of the list: the page counts an arrival right after the
  // refresh that brought it, so the texts newer than this are the ones that just came in.
  const track = useRef<{ list: readonly BoardTextConversation[]; before: Map<number, number>; now: Map<number, number> } | null>(null);
  if (!track.current) { const times = timesOf(texts.conversations); track.current = { list: texts.conversations, before: times, now: times }; }
  else if (track.current.list !== texts.conversations) track.current = { list: texts.conversations, before: track.current.now, now: timesOf(texts.conversations) };
  useEffect(() => {
    if (info.arrivals <= seenArrivals.current) return;
    seenArrivals.current = info.arrivals;
    const arrived = arrivedTexts(track.current?.before ?? new Map(), texts.conversations, info.unreadIds);
    setNowMs(Date.now());
    if (!arrived.length) return;
    setCards((current) => {
      const fresh = arrived.slice(0, MAX_CARDS).map((conversation) => ({ key: `${conversation.id}-${textTime(conversation)}`, conversation }));
      const freshIds = new Set(fresh.map((card) => card.conversation.id));
      return [...fresh, ...current.filter((card) => !freshIds.has(card.conversation.id))].slice(0, MAX_CARDS);
    });
  }, [info.arrivals, info.unreadIds, texts.conversations]);
  const remove = (key: string) => setCards((current) => current.filter((card) => card.key !== key));

  const waiting = waitingTexts(texts.conversations, info.unreadIds);
  const count = waiting.length;
  const late = waiting.some((c) => isLate(c, nowMs));
  const bumped = info.arrivals > firstArrivals.current;
  return (
    <div className={`bb-nt${open ? " is-open" : ""}`}>
      <button type="button" className={`bb-nt-button${count ? " has-new" : ""}${late ? " is-late" : ""}${open ? " is-open" : ""}`} aria-expanded={open}
        aria-label={count ? `${newTextsLabel(count)}${late ? ", someone has waited over 15 minutes" : ""}. Show texts` : "Show texts"} title={newTextsLabel(count)} onClick={onToggle}>
        <MessageSquareText aria-hidden="true" />{count ? <i className="bb-nt-dot" aria-hidden="true" /> : null}
        {count ? <i className="bb-nt-faces" aria-hidden="true">{waiting.slice(0, 3).map((c) => <img key={c.id} src={texts.portraitFor(textName(c))} alt="" />)}</i> : null}
        <span>{newTextsLabel(count)}</span>
        {count ? <b key={info.arrivals} className={bumped ? "is-bump" : undefined}>{count > 99 ? "99+" : count}</b> : null}
      </button>
      {open ? <NewTextsList texts={texts} unreadIds={info.unreadIds} onClose={onClose} nowMs={nowMs} /> : null}
      {cards.length ? (
        <InArrivalSlot slot="texts">
          <div className="bb-ntc-stack" aria-live="polite">
            {cards.map((card) => <ArrivalCard key={card.key} texts={texts} conversation={card.conversation} onGone={() => remove(card.key)} />)}
          </div>
        </InArrivalSlot>
      ) : null}
    </div>
  );
}

/** The text part of the card: their words while they wait for a reply; once someone replied, what the conversation is about
 *  (if Command Chat has a summary) and the reply under it. */
export function textCardWords(conversation: BoardTextConversation): { message: string | null; reply: string | null } {
  const last = conversation.lastMessageText?.trim() || null;
  if (conversation.hasUnanswered) return { message: last || textPreview(conversation), reply: null };
  const summary = conversation.aiSummary?.trim() || null;
  return { message: summary, reply: last ?? (summary ? null : textPreview(conversation)) };
}

/** The small green messages icon on the card's top line. */
const SmsIcon = () => (
  <span className="bb-sms-ic" aria-hidden="true">
    <svg viewBox="0 0 24 24"><path d="M12 3.2C6.6 3.2 2.3 6.8 2.3 11.2c0 2.5 1.4 4.7 3.6 6.2-.2 1.2-.8 2.4-1.7 3.3 1.9-.1 3.6-.8 4.8-1.8 1 .3 2 .4 3 .4 5.4 0 9.7-3.6 9.7-8.1S17.4 3.2 12 3.2z" /></svg>
  </span>
);

/** One text as a card that looks like a text message. A click anywhere on it opens the existing reply drawer. */
export function TextCard({ texts, conversation, nowMs, late = false, index = 0, leaving = false, onOpened, onClose }: {
  texts: CommandSearchTexts; conversation: BoardTextConversation; nowMs: number; late?: boolean; index?: number; leaving?: boolean;
  onOpened?: () => void; onClose?: () => void;
}) {
  const name = textName(conversation);
  const { message, reply } = textCardWords(conversation);
  const waiting = conversation.hasUnanswered;
  const open = () => { texts.onOpen(conversation); onOpened?.(); };
  return (
    <article className={`bb-acard is-text bb-sms${leaving ? " is-leaving" : ""}`} style={{ "--bb-i": index } as React.CSSProperties}
      aria-label={`Text from ${name}`}
      onClick={(event) => { if (!(event.target as Element).closest("button, a")) open(); }}>
      <button type="button" className="bb-sms-main" onClick={open} aria-label={`Open the texts with ${name}${waiting ? ", waiting for a reply" : ""}`}>
        <span className="bb-sms-app"><SmsIcon /><span className="bb-sms-kind">{conversation.personType === "team" ? "Team text" : "Text message"}</span>
          <time className={late ? "is-late" : undefined}>{timeLabel(nowMs - textTime(conversation))}</time></span>
        <span className="bb-sms-body">
          <img className="bb-sms-face" src={texts.portraitFor(name)} alt="" />
          <span className="bb-sms-words">
            <span className="bb-sms-who"><b>{name}</b>{waiting ? <i className="bb-sms-dot" title="Waiting for a reply" /> : null}</span>
            {message ? <span className="bb-sms-msg">{message}</span> : null}
            {reply ? <span className="bb-sms-rep"><em>Replied</em> · {reply}</span> : null}
          </span>
        </span>
        <span className="bb-sms-go" aria-hidden="true"><ChevronRight /></span>
      </button>
      {onClose ? <button type="button" className="bb-sms-x" aria-label={`Close the card for ${name}`} title="Close" onClick={onClose}><X aria-hidden="true" /></button> : null}
    </article>
  );
}

/** One new text arriving: the text card. It stays until someone closes it or opens it (no timer). */
export function ArrivalCard({ texts, conversation, onGone, nowMs = Date.now() }: {
  texts: CommandSearchTexts; conversation: BoardTextConversation; onGone: () => void; nowMs?: number;
}) {
  const [leaving, setLeaving] = useState(false);
  const leave = () => setLeaving(true);
  const gone = useRef(onGone);
  gone.current = onGone;
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => gone.current(), 360);
    return () => clearTimeout(timer);
  }, [leaving]);
  return <TextCard texts={texts} conversation={conversation} nowMs={nowMs} leaving={leaving} onOpened={onGone} onClose={leave} />;
}

/** The box the Texts button opens: the most recent texts, newest first. Picking one opens the existing reply drawer. */
export function NewTextsList({ texts, unreadIds, onClose, nowMs = Date.now() }: {
  texts: CommandSearchTexts; unreadIds: readonly number[]; onClose: () => void; nowMs?: number;
}) {
  const [all, setAll] = useState(false);
  const { rows, waiting } = newTextsList(texts.conversations, unreadIds);
  const shown = rows.slice(0, all ? SHOWN_MORE : SHOWN_FIRST);
  const row = (conversation: BoardTextConversation) => {
    const name = textName(conversation);
    const words = conversation.lastMessageText?.trim() || textPreview(conversation);
    return (
      <button key={conversation.id} type="button" className="bb-nt-row" onClick={() => { texts.onOpen(conversation); onClose(); }}
        aria-label={`Texts with ${name}: open texts`}>
        <img src={texts.portraitFor(name)} alt="" />
        <span className="bb-nt-words"><b>{name}{conversation.personType === "team" ? " · Team" : ""}</b><small>{words}</small></span>
        <time className={waiting.has(conversation.id) && isLate(conversation, nowMs) ? "is-late" : undefined}>{timeLabel(nowMs - textTime(conversation))}</time>
      </button>
    );
  };
  return (
    <section id="bb-nt-list" className="bb-nt-list" aria-label="Texts">
      <header><strong>Texts</strong>
        <button type="button" className="bb-nt-close" aria-label="Close texts list" title="Close" onClick={onClose}><X aria-hidden="true" /></button></header>
      <div className="bb-nt-rows">
        {shown.map(row)}
        {!rows.length ? <p className="bb-nt-empty">No texts yet.</p> : null}
      </div>
      {rows.length > SHOWN_FIRST ? (
        <footer className="bb-nt-foot">
          <button type="button" className="bb-nt-all" aria-expanded={all} onClick={() => setAll((value) => !value)}>
            {all ? "Show fewer" : "Show more"}
          </button>
        </footer>
      ) : null}
    </section>
  );
}
