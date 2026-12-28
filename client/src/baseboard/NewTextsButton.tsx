// New texts in the boards' top bar (owner-approved 2026-12-24, option C): "3 new texts" beside Leads, and a list of the
// texts that opens by itself when a customer or cleaner texts in. The list stays open until the ✕ (or the button) closes
// it; picking a person opens the existing reply drawer and the list stays open, so several people can be answered one
// after another. "New" is the same rule the old layout's SMS tab used: texts nobody has opened on this computer yet.
// Read only: it shows the text list Command Chat already loads. Nothing here sends a text or changes a conversation.
import React, { useEffect, useRef, useState } from "react";
import { MessageSquareText, X } from "lucide-react";
import { textName, textPreview, textTime, timeLabel, type BoardTextConversation } from "./boardTextsModel";
import type { CommandSearchTexts } from "./BoardTexts";
import "./new-texts.css";

/** How many already-opened texts the list shows besides the new ones. */
export const EARLIER_LIMIT = 8;

export type NewTextsInfo = {
  /** Conversations whose newest text nobody has opened on this computer yet. */
  unreadIds: readonly number[];
  /** Goes up by one each time a new text comes in: the list opens by itself. */
  arrivals: number;
};

/** One list, newest at the top (owner, 2026-12-25: "most recent at the top please"): every new text, and the most recent
 * already-opened ones, mixed by time. New ones keep their blue dot. */
export function newTextsList<T extends BoardTextConversation>(conversations: readonly T[], unreadIds: readonly number[], earlierLimit = EARLIER_LIMIT) {
  const unread = new Set(unreadIds);
  const byTime = [...conversations].sort((a, b) => textTime(b) - textTime(a));
  const opened = new Set(byTime.filter((c) => !unread.has(c.id)).slice(0, earlierLimit).map((c) => c.id));
  return { rows: byTime.filter((c) => unread.has(c.id) || opened.has(c.id)), newCount: byTime.filter((c) => unread.has(c.id)).length, unread };
}

export const newTextsLabel = (count: number) => count === 0 ? "Texts" : count === 1 ? "1 new text" : `${count > 99 ? "99+" : count} new texts`;

export function NewTextsButton({ texts }: { texts: CommandSearchTexts }) {
  return texts.newTexts ? <NewTexts texts={texts} info={texts.newTexts} /> : null;
}

function NewTexts({ texts, info }: { texts: CommandSearchTexts; info: NewTextsInfo }) {
  const [open, setOpen] = useState(false);
  const seenArrivals = useRef(info.arrivals);
  useEffect(() => {
    if (info.arrivals > seenArrivals.current) setOpen(true);
    seenArrivals.current = info.arrivals;
  }, [info.arrivals]);
  const count = info.unreadIds.length;
  return (
    <div className="bb-nt">
      <button type="button" className={`bb-nt-button${count ? " has-new" : ""}${open ? " is-open" : ""}`} aria-expanded={open} aria-controls="bb-nt-list"
        aria-label={count ? `${newTextsLabel(count)}. Show texts` : "Show texts"} title={newTextsLabel(count)} onClick={() => setOpen((value) => !value)}>
        <MessageSquareText aria-hidden="true" />{count ? <i className="bb-nt-dot" aria-hidden="true" /> : null}<span>{newTextsLabel(count)}</span>
        {count ? <b>{count > 99 ? "99+" : count}</b> : null}
      </button>
      {open ? <NewTextsList texts={texts} unreadIds={info.unreadIds} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

export function NewTextsList({ texts, unreadIds, onClose, nowMs = Date.now() }: {
  texts: CommandSearchTexts; unreadIds: readonly number[]; onClose: () => void; nowMs?: number;
}) {
  const { rows, newCount, unread } = newTextsList(texts.conversations, unreadIds);
  const row = (conversation: BoardTextConversation, isNew: boolean) => {
    const name = textName(conversation);
    const words = conversation.lastMessageText?.trim() || textPreview(conversation);
    return (
      <button type="button" key={conversation.id} className={`bb-nt-row${isNew ? " is-new" : ""}`} onClick={() => texts.onOpen(conversation)}
        aria-label={`${isNew ? "New text from" : "Texts with"} ${name}: open texts`}>
        <img src={texts.portraitFor(name)} alt="" />
        <span className="bb-nt-words"><b>{name}{conversation.personType === "team" ? " · Team" : ""}</b><small>{words}</small></span>
        <span className="bb-nt-when"><time>{timeLabel(nowMs - textTime(conversation))}</time>{isNew ? <i className="bb-nt-dot" aria-hidden="true" /> : null}</span>
      </button>
    );
  };
  return (
    <section id="bb-nt-list" className="bb-nt-list" aria-label="Texts">
      <header><strong>Texts</strong>{newCount ? <span>{newCount} new</span> : null}
        <button type="button" className="bb-nt-close" aria-label="Close texts list" title="Close" onClick={onClose}><X aria-hidden="true" /></button></header>
      <div className="bb-nt-rows">
        {rows.map((conversation) => row(conversation, unread.has(conversation.id)))}
        {!rows.length ? <p className="bb-nt-empty">No texts yet.</p> : null}
      </div>
    </section>
  );
}
