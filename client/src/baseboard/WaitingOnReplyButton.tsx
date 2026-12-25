// Waiting on reply (owner-approved 2026-12-25, "Build it like this"): an amber "⏳ Waiting on reply N" button on every
// board's top bar and its list: customers we asked something by text who haven't answered for 4 hours (9 AM–8 PM),
// most recent first. Open shows the conversation; Done / Not needed takes the row off (it comes back if we ask again). A row
// also goes away by itself when the customer replies. Nothing here sends a text.
import React, { useState } from "react";
import { X } from "lucide-react";
import { navigate } from "wouter/use-browser-location";
import { trpc } from "@/lib/trpc";
import { openTextHref } from "./boardTextsModel";
import type { CommandSearchTexts } from "./BoardTexts";
import { waitLabel, waitingConversation, waitingInitials, waitingName, type WaitingRow } from "./waitingOnReplyModel";
import "./waiting-on-reply.css";

const QUIET = { retry: false, throwOnError: false, refetchOnWindowFocus: false } as const;

export function WaitingOnReplyButton({ texts }: { texts?: CommandSearchTexts }) {
  const [open, setOpen] = useState(false);
  const list = trpc.leadBoard.waitingOnReply.useQuery(undefined, { ...QUIET, refetchInterval: 120_000, staleTime: 60_000 });
  const rows = ((list.data as { rows?: WaitingRow[] } | undefined)?.rows ?? []) as WaitingRow[];
  const count = rows.length;
  return (
    <div className="bb-wr">
      <button type="button" className={`bb-wr-button${count ? " has-waiting" : ""}${open ? " is-open" : ""}`} aria-expanded={open} aria-controls="bb-wr-list"
        aria-label={count ? `${count} waiting on reply. Show list` : "Waiting on reply. Show list"} title="Customers who haven't answered us" onClick={() => setOpen((value) => !value)}>
        <span aria-hidden="true">⏳</span><span className="bb-wr-label">Waiting on reply</span>{count ? <b>{count}</b> : null}
      </button>
      {open ? <WaitingOnReplyList rows={rows} texts={texts} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

export function WaitingOnReplyList({ rows, texts, onClose }: { rows: readonly WaitingRow[]; texts?: CommandSearchTexts; onClose: () => void }) {
  const utils = trpc.useUtils();
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const dismiss = trpc.leadBoard.dismissWaitingOnReply.useMutation({
    onSettled: () => { void utils.leadBoard.waitingOnReply.invalidate(); },
  });
  const shown = rows.filter((row) => !hidden.has(row.phoneKey));
  const openRow = (row: WaitingRow) => {
    const conversation = waitingConversation(row);
    if (texts) texts.onOpen(conversation);
    else navigate(openTextHref(conversation));
  };
  const markDone = (row: WaitingRow) => {
    setHidden((old) => new Set(old).add(row.phoneKey));
    dismiss.mutate({ phone: row.leadPhone, askedAtMs: row.askedAtMs }, {
      onError: () => setHidden((old) => { const next = new Set(old); next.delete(row.phoneKey); return next; }),
    });
  };
  return (
    <section id="bb-wr-list" className="bb-wr-list" aria-label="Waiting on reply">
      <header>
        <strong>Waiting on reply</strong>{shown.length ? <span>{shown.length}</span> : null}
        <button type="button" className="bb-wr-close" aria-label="Close waiting on reply list" title="Close" onClick={onClose}><X aria-hidden="true" /></button>
      </header>
      <p className="bb-wr-note">We asked, they haven't answered for 1+ hour (counting 9 AM–8 PM, last 7 days). Most recent first.</p>
      <div className="bb-wr-rows">
        {shown.map((row) => {
          const wait = waitLabel(row.waitedMs);
          const name = waitingName(row);
          return (
            <article key={row.phoneKey} className="bb-wr-row">
              <span className="bb-wr-avatar" aria-hidden="true">{waitingInitials(name)}</span>
              <div className="bb-wr-body">
                <div className="bb-wr-top"><b>{name}</b><span className="bb-wr-line">{row.line}</span></div>
                <q className="bb-wr-question">{row.question}</q>
                <small className="bb-wr-who">Asked by {row.askedBy}</small>
                <div className="bb-wr-actions">
                  <button type="button" className="bb-wr-open" onClick={() => openRow(row)} aria-label={`Open texts with ${name}`}>Open</button>
                  <button type="button" onClick={() => markDone(row)} aria-label={`Done: ${name}`}>Done</button>
                  <button type="button" onClick={() => markDone(row)} aria-label={`Not needed: ${name}`}>Not needed</button>
                </div>
              </div>
              <time className={`bb-wr-wait${wait.late ? " is-late" : ""}`}>{wait.text}</time>
            </article>
          );
        })}
        {!shown.length ? <p className="bb-wr-empty">Nobody is waiting. Every question we asked has an answer.</p> : null}
      </div>
    </section>
  );
}
