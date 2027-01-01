// Texts in the boards' top bar. Owner-approved 2026-12-31 ("let's do arrival cards"), replacing the list that opened by
// itself (option C, 2026-12-24), and restyled the same day ("Build the card look", see cardLook.tsx):
// - The count is people waiting for a reply: a customer or cleaner texted, nobody has opened it on this computer, and the
//   last message is still theirs (an Instinct or staff reply takes it off). Faces of the newest ones sit in the button;
//   the count turns red once someone has waited over 15 minutes.
// - Every new text slides in as a card at the top right (under any new-lead card) with Reply and Open, even if Instinct
//   already answered it (the count above still only counts people waiting). The 3 newest stay on screen, one under
//   another, until someone closes one or replies (owner, 2027-01-01: "don't disappear the sms keep at least 3");
//   a 4th new text moves the oldest card back into the button.
// - Clicking the button opens the texts box under it again (owner, 2027-01-01: "bring back the sms box", only on a click:
//   the cards already pop up): the 5 most recent texts, newest first, Show more for 10, Thumbtack's automatic notice left
//   out. Picking a person opens the existing reply drawer and the box closes so it does not cover the drawer.
// Read only: it shows the text list Command Chat already loads. Nothing here sends a text or changes a conversation.
import React, { useEffect, useRef, useState } from "react";
import { MessageSquareText, X } from "lucide-react";
import { LATE_AFTER_MS, textName, textPreview, textTime, timeLabel, type BoardTextConversation } from "./boardTextsModel";
import type { CommandSearchTexts } from "./BoardTexts";
import { InArrivalSlot } from "./arrivalStack";
import { BbCard } from "./cardLook";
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

/** One text as a card: who, when, what they said; Reply opens the existing reply drawer, Open (or a click on the card) shows
 *  the whole message right there. */
export function TextCard({ texts, conversation, nowMs, late = false, index = 0, leaving = false, onReplied, onClose, onHold, open, onToggle }: {
  texts: CommandSearchTexts; conversation: BoardTextConversation; nowMs: number; late?: boolean; index?: number; leaving?: boolean;
  onReplied?: () => void; onClose?: () => void; onHold?: (held: boolean) => void; open: boolean; onToggle: () => void;
}) {
  const name = textName(conversation);
  const words = conversation.lastMessageText?.trim() || textPreview(conversation);
  const theirs = conversation.hasUnanswered;
  const when = timeLabel(nowMs - textTime(conversation));
  return (
    <BbCard tone="text" index={index} open={open} onToggle={onToggle} leaving={leaving} onHold={onHold} label={`Text from ${name}`}
      face={<img src={texts.portraitFor(name)} alt="" />} name={name}
      tag={conversation.personType === "team" ? <span className="bb-acard-tag is-team">Team</span> : null}
      when={<time className={late ? "is-late" : undefined}>{when}</time>} line={words}
      more={<div className="bb-acard-thread">
        <div className={`bb-acard-b ${theirs ? "is-them" : "is-us"}`}>{words}<small>{theirs ? name.split(/\s+/)[0] : "Us"} · {when}</small></div>
        {conversation.aiSummary?.trim() ? <p className="bb-acard-note">{conversation.aiSummary.trim()}</p> : null}
      </div>}
      buttons={<>
        <button type="button" className="is-primary" onClick={() => { texts.onOpen(conversation); onReplied?.(); }}>Reply</button>
        <button type="button" aria-expanded={open} onClick={onToggle}>{open ? "Less" : "Open"}</button>
      </>}
      onClose={onClose} closeLabel={`Close the card for ${name}`} />
  );
}

/** One new text arriving: the text card. It stays until someone closes it or replies (no timer). */
export function ArrivalCard({ texts, conversation, onGone, nowMs = Date.now() }: {
  texts: CommandSearchTexts; conversation: BoardTextConversation; onGone: () => void; nowMs?: number;
}) {
  const [leaving, setLeaving] = useState(false);
  const [open, setOpen] = useState(false);
  const leave = () => setLeaving(true);
  const gone = useRef(onGone);
  gone.current = onGone;
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => gone.current(), 360);
    return () => clearTimeout(timer);
  }, [leaving]);
  return <TextCard texts={texts} conversation={conversation} nowMs={nowMs} leaving={leaving} open={open} onToggle={() => setOpen((value) => !value)}
    onReplied={onGone} onClose={leave} />;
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
