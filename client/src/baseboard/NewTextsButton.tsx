// Texts in the boards' top bar. Owner-approved 2026-12-31 ("let's do arrival cards"), replacing the list that opened by
// itself (option C, 2026-12-24):
// - The count is people waiting for a reply: a customer or cleaner texted, nobody has opened it on this computer, and the
//   last message is still theirs (an Instinct or staff reply takes it off). Faces of the newest ones sit in the button;
//   the count turns red once someone has waited over 15 minutes.
// - A new text slides in as a small card at the top right (under any new-lead card) with Reply and Later. Up to 3 stack;
//   each one tucks itself back into the button after 8 seconds unless the mouse is on it.
// - Clicking the button shows the 5 most recent texts (people waiting first, under "Waiting for a reply"); "Show more" opens
//   the 10 most recent right there instead of going to the inbox. Thumbtack's automatic notice is not a wait.
//   Picking a person opens the existing reply drawer and the list stays open.
// Read only: it shows the text list Command Chat already loads. Nothing here sends a text or changes a conversation.
import React, { useEffect, useRef, useState } from "react";
import { MessageSquareText, X } from "lucide-react";
import { LATE_AFTER_MS, textName, textPreview, textTime, timeLabel, type BoardTextConversation } from "./boardTextsModel";
import type { CommandSearchTexts } from "./BoardTexts";
import { InArrivalSlot } from "./arrivalStack";
import "./new-texts.css";

/** How many texts the list shows before "Show more". */
export const SHOWN_FIRST = 5;
/** How long an arrival card stays before it tucks back into the button. */
export const CARD_STAYS_MS = 8_000;
/** At most this many arrival cards at once; the oldest makes room. */
export const MAX_CARDS = 3;

export type NewTextsInfo = {
  /** Conversations whose newest customer text nobody has opened on this computer yet. */
  unreadIds: readonly number[];
  /** Goes up by one each time a new text comes in: an arrival card slides in. */
  arrivals: number;
};

/** "Show more" opens the list to this many, right there (owner, 2026-12-31: "maybe show last 10"). */
export const SHOWN_MORE = 10;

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

/** The list: people waiting first, then everyone else, each newest first. */
export function newTextsList<T extends BoardTextConversation>(conversations: readonly T[], unreadIds: readonly number[]) {
  const waiting = waitingTexts(conversations, unreadIds);
  const waitingIds = new Set(waiting.map((c) => c.id));
  const rest = conversations.filter((c) => !waitingIds.has(c.id)).sort((a, b) => textTime(b) - textTime(a));
  return { rows: [...waiting, ...rest], waiting: waitingIds, unread: new Set(unreadIds) };
}

/** Texts that came in since the last look (`seen`: each conversation's newest time then), still waiting, newest first. */
export function arrivedTexts<T extends BoardTextConversation>(seen: ReadonlyMap<number, number>, conversations: readonly T[], unreadIds: readonly number[]): T[] {
  return waitingTexts(conversations, unreadIds).filter((c) => textTime(c) > (seen.get(c.id) ?? 0));
}

export const isLate = (conversation: BoardTextConversation, nowMs: number) => nowMs - textTime(conversation) > LATE_AFTER_MS;

export const newTextsLabel = (count: number) => count === 0 ? "Texts" : count === 1 ? "1 text waiting" : `${count > 99 ? "99+" : count} texts waiting`;

const timesOf = (conversations: readonly BoardTextConversation[]) => new Map(conversations.map((c) => [c.id, textTime(c)] as const));

export function NewTextsButton({ texts }: { texts: CommandSearchTexts }) {
  return texts.newTexts ? <NewTexts texts={texts} info={texts.newTexts} /> : null;
}

type Card = { key: string; conversation: BoardTextConversation };

function NewTexts({ texts, info }: { texts: CommandSearchTexts; info: NewTextsInfo }) {
  const [open, setOpen] = useState(false);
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
      <button type="button" className={`bb-nt-button${count ? " has-new" : ""}${late ? " is-late" : ""}${open ? " is-open" : ""}`} aria-expanded={open} aria-controls="bb-nt-list"
        aria-label={count ? `${newTextsLabel(count)}${late ? ", someone has waited over 15 minutes" : ""}. Show texts` : "Show texts"} title={newTextsLabel(count)} onClick={() => setOpen((value) => !value)}>
        <MessageSquareText aria-hidden="true" />{count ? <i className="bb-nt-dot" aria-hidden="true" /> : null}
        {count ? <i className="bb-nt-faces" aria-hidden="true">{waiting.slice(0, 3).map((c) => <img key={c.id} src={texts.portraitFor(textName(c))} alt="" />)}</i> : null}
        <span>{newTextsLabel(count)}</span>
        {count ? <b key={info.arrivals} className={bumped ? "is-bump" : undefined}>{count > 99 ? "99+" : count}</b> : null}
      </button>
      {open ? <NewTextsList texts={texts} unreadIds={info.unreadIds} onClose={() => setOpen(false)} nowMs={nowMs} /> : null}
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

/** One new text: who, what they said, Reply (opens the reply drawer) and Later. Tucks itself away after 8 seconds. */
export function ArrivalCard({ texts, conversation, onGone, nowMs = Date.now() }: {
  texts: CommandSearchTexts; conversation: BoardTextConversation; onGone: () => void; nowMs?: number;
}) {
  const [leaving, setLeaving] = useState(false);
  const [held, setHeld] = useState(false);
  const leave = () => setLeaving(true);
  const gone = useRef(onGone);
  gone.current = onGone;
  useEffect(() => {
    if (held || leaving) return;
    const timer = setTimeout(leave, CARD_STAYS_MS);
    return () => clearTimeout(timer);
  }, [held, leaving]);
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => gone.current(), 360);
    return () => clearTimeout(timer);
  }, [leaving]);
  const name = textName(conversation);
  const words = conversation.lastMessageText?.trim() || textPreview(conversation);
  return (
    <article className={`bb-ntc${leaving ? " is-leaving" : ""}`} aria-label={`New text from ${name}`}
      onMouseEnter={() => setHeld(true)} onMouseLeave={() => setHeld(false)} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
      <img src={texts.portraitFor(name)} alt="" />
      <div className="bb-ntc-words">
        <div className="bb-ntc-top"><b>{name}{conversation.personType === "team" ? " · Team" : ""}</b><time>{timeLabel(nowMs - textTime(conversation))}</time></div>
        <p>{words}</p>
        <div className="bb-ntc-acts">
          <button type="button" className="is-primary" onClick={() => { texts.onOpen(conversation); onGone(); }}>Reply</button>
          <button type="button" onClick={leave}>Later</button>
        </div>
      </div>
      <button type="button" className="bb-ntc-x" aria-label={`Close the card for ${name}`} title="Close" onClick={leave}><X aria-hidden="true" /></button>
    </article>
  );
}

export function NewTextsList({ texts, unreadIds, onClose, nowMs = Date.now() }: {
  texts: CommandSearchTexts; unreadIds: readonly number[]; onClose: () => void; nowMs?: number;
}) {
  const [all, setAll] = useState(false);
  const { rows, waiting } = newTextsList(texts.conversations, unreadIds);
  const shown = rows.slice(0, all ? SHOWN_MORE : SHOWN_FIRST);
  const firstRecent = shown.findIndex((c) => !waiting.has(c.id));
  const moreWaiting = Math.max(0, waiting.size - shown.filter((c) => waiting.has(c.id)).length);
  const row = (conversation: BoardTextConversation, index: number) => {
    const name = textName(conversation);
    const words = conversation.lastMessageText?.trim() || textPreview(conversation);
    const isWaiting = waiting.has(conversation.id);
    return (
      <React.Fragment key={conversation.id}>
        {index === 0 && isWaiting ? <h4 className="bb-nt-label">Waiting for a reply</h4> : null}
        {index === firstRecent ? <h4 className="bb-nt-label">Recent</h4> : null}
        <button type="button" className={`bb-nt-row${isWaiting ? " is-waiting" : ""}`} onClick={() => texts.onOpen(conversation)}
          aria-label={`${isWaiting ? "Waiting for a reply:" : "Texts with"} ${name}: open texts`}>
          <img src={texts.portraitFor(name)} alt="" />
          <span className="bb-nt-words"><b>{name}{conversation.personType === "team" ? " · Team" : ""}</b><small>{words}</small></span>
          <time className={isWaiting && isLate(conversation, nowMs) ? "is-late" : undefined}>{timeLabel(nowMs - textTime(conversation))}</time>
        </button>
      </React.Fragment>
    );
  };
  return (
    <section id="bb-nt-list" className={`bb-nt-list${all ? " is-all" : ""}`} aria-label="Texts">
      <header><strong>Texts</strong>{waiting.size ? <span>{waiting.size} waiting</span> : null}
        <button type="button" className="bb-nt-close" aria-label="Close texts list" title="Close" onClick={onClose}><X aria-hidden="true" /></button></header>
      <div className="bb-nt-rows">
        {shown.map(row)}
        {!rows.length ? <p className="bb-nt-empty">No texts yet.</p> : null}
      </div>
      {rows.length > SHOWN_FIRST ? (
        <footer className="bb-nt-foot">
          <span>{moreWaiting ? `+${moreWaiting} more waiting` : null}</span>
          <button type="button" className="bb-nt-all" aria-expanded={all} onClick={() => setAll((value) => !value)}>
            {all ? "Show fewer" : "Show more"}
          </button>
        </footer>
      ) : null}
    </section>
  );
}
