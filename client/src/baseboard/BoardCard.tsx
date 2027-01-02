// Board card (owner-approved card redesign, 2026-12-18): the approved email-card frame every Baseboard board card uses.
// Logo and title, rows, the grey box (what came in, facts, links), and one bottom row: who has it on the left, buttons on
// the right, and the green done line with the person's photo once it's finished. Display pieces only: each card passes in
// its own data and its own existing actions.
import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import { CheckCircle2, ExternalLink, Loader2 } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { nextBoardCardState, readBoardCardState, type BoardCardState } from "@shared/boardCardState";
import { useLiveBoardUpdates } from "@/lib/liveBoardUpdates";
import { useCardSendSlot } from "./cardSendSlot";
import "./board-card.css";

/** Who is signed in, and a team member's photo by name (the board provides both). */
/** The done receipt under this card already says who closed it and why, so the card leaves out its own "Done" line. */
export const ReceiptBelow = createContext(false);
export const BoardPeople = createContext<{ me: string; photoFor: (name: string) => string | null }>({ me: "", photoFor: () => null });

export const firstName = (name: string | null | undefined) => String(name ?? "").trim().split(/\s+/)[0] || "";
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]!.toUpperCase()).join("") || "?";
export const cardClock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export function GmailIcon() {
  return <svg className="bcd-gmail" viewBox="0 0 48 36" aria-hidden="true" focusable="false"><path fill="#4285f4" d="M3 36h8V16.6L0 8.4V33a3 3 0 0 0 3 3z" /><path fill="#34a853" d="M37 36h8a3 3 0 0 0 3-3V8.4l-11 8.2z" /><path fill="#fbbc04" d="M37 2.2v14.4l11-8.2V4c0-3.7-4.2-5.8-7.2-3.6z" /><path fill="#ea4335" d="M11 16.6V2.2l13 9.7 13-9.7v14.4L24 26.3z" /><path fill="#c5221f" d="M0 4v4.4l11 8.2V2.2L7.2.4C4.2-1.8 0 .3 0 4z" /></svg>;
}
export function TextBubbleIcon() {
  return <svg className="bcd-sms" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="#34b45a" d="M12 3C6.5 3 2 6.6 2 11c0 2.4 1.3 4.6 3.4 6.1L4.6 21l4.1-2.3c1 .2 2.1.3 3.3.3 5.5 0 10-3.6 10-8s-4.5-8-10-8z" /></svg>;
}

export function BoardCard({ icon, title, sub, tag, tagTone = "info", label, className = "", top, children }: {
  icon: ReactNode; title: ReactNode; sub?: ReactNode; tag?: ReactNode; tagTone?: "info" | "warn" | "ok"; label?: string; className?: string;
  /** Above the title (the done card's "Done" pill, owner-approved 2026-12-23). */
  top?: ReactNode; children?: ReactNode;
}) {
  const sends = useCardSendSlot(1);
  return <section className={`bcd-card${className ? ` ${className}` : ""}`} aria-label={label}>
    {top}
    <header className="bcd-head">
      <span className="bcd-ico" aria-hidden="true">{icon}</span>
      <div className="bcd-head-text"><h3>{title}</h3>{sub ? <div className="bcd-head-sub">{sub}</div> : null}</div>
      {tag ? <span className={`bcd-tag${tagTone === "warn" ? " is-warn" : tagTone === "ok" ? " is-ok" : ""}`}>{tag}</span> : null}
    </header>
    {children}
    {sends ? <>{sends.panels}{sends.foot(null, null)}</> : null}
  </section>;
}

type Row = [label: ReactNode, value: ReactNode, className?: string] | null | false | undefined;
/** Label / value rows (From, Subject, Customer…). `facts` is the wider version used inside the grey box. */
export function CardRows({ rows, facts = false }: { rows: Row[]; facts?: boolean }) {
  const shown = rows.filter(Boolean) as Array<[ReactNode, ReactNode, string?]>;
  if (!shown.length) return null;
  return <dl className={facts ? "bcd-facts" : "bcd-rows"}>{shown.map(([label, value, className], index) => <div key={index} style={{ display: "contents" }}>
    <dt>{label}</dt><dd className={className}>{value}</dd></div>)}</dl>;
}

export function CardPanel({ label, white = false, children }: { label?: ReactNode; white?: boolean; children: ReactNode }) {
  return <div className={`bcd-body${white ? " is-white" : ""}`}>{label ? <div className="bcd-label">{label}</div> : null}{children}</div>;
}

export function CardLink({ onClick, href, children, disabled = false }: { onClick?: () => void; href?: string; children: ReactNode; disabled?: boolean }) {
  if (href) return <a className="bcd-link" href={href} target={href.startsWith("/") ? undefined : "_blank"} rel="noreferrer"><ExternalLink aria-hidden="true" />{children}</a>;
  return <button type="button" className="bcd-link" onClick={onClick} disabled={disabled}><ExternalLink aria-hidden="true" />{children}</button>;
}

export type Slot = { label: ReactNode; day: ReactNode; time?: ReactNode; team?: ReactNode; flag?: ReactNode; tone?: "plain" | "new" | "gone" };
export function CardSlot({ slot, visit = false }: { slot: Slot; visit?: boolean }) {
  return <div className={`${visit ? "bcd-visit" : "bcd-slot"}${slot.tone === "new" ? " is-new" : slot.tone === "gone" ? " is-gone" : ""}`}>
    <div className="bcd-label">{slot.label}</div>
    <div className="bcd-day">{slot.day}</div>
    {slot.time ? <div className="bcd-time">{slot.time}</div> : null}
    {slot.team ? <div className="bcd-team">{slot.team}</div> : null}
    {slot.flag ? <div className="bcd-flag"><CheckCircle2 aria-hidden="true" />{slot.flag}</div> : null}
  </div>;
}
export function CardCompare({ from, to }: { from: Slot; to: Slot }) {
  return <div className="bcd-compare"><CardSlot slot={from} /><CardSlot slot={to} /></div>;
}

export function Face({ name, agent = false, photo }: { name: string; agent?: boolean; photo?: string | null }) {
  const people = useContext(BoardPeople);
  const src = photo === undefined ? people.photoFor(name) : photo;
  return <span className={`bcd-face${agent ? " is-agent" : ""}`} aria-hidden="true">{src ? <img src={src} alt="" /> : initials(name)}</span>;
}

/** "Jo has it" on the left of the bottom row. */
export function HasIt({ name }: { name: string }) {
  return <span className="bcd-has"><Face name={name} /><span><b>{firstName(name)}</b> has it</span></span>;
}

/** The green line once it's done: "✓ Done · photo Jo · 10:15 AM", and their note under it. */
export function DoneLine({ label = "Done", name, at, note, agent = false, photo, tone = "ok" }: {
  label?: ReactNode; name?: string | null; at?: number | null; note?: string | null; agent?: boolean; photo?: string | null; tone?: "ok" | "denied";
}) {
  return <>
    <div className="bcd-foot"><span className={`bcd-result${tone === "denied" ? " is-denied" : ""}`} role="status">
      <span className="bcd-ok"><CheckCircle2 aria-hidden="true" />{label}</span>
      {name ? <>· <Face name={name} agent={agent} photo={photo} /><span className="bcd-name">{firstName(name) || name}</span></> : null}
      {at ? <small>· {cardClock(at)}</small> : null}
    </span></div>
    {note ? <p className="bcd-done-note">“{note}”</p> : null}
  </>;
}

export function CardButton({ primary = false, children, ...props }: { primary?: boolean; children: ReactNode } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" {...props} className={`bcd-btn ${primary ? "is-primary" : "is-secondary"}${props.className ? ` ${props.className}` : ""}`}>{children}</button>;
}

/** An "are you sure" (or the agent's yes/no question) inside the card, in place of the browser pop-up. */
export function CardConfirm({ text, small, children }: { text: ReactNode; small?: ReactNode; children: ReactNode }) {
  return <div className="bcd-confirm" role="group"><p>{text}{small ? <small>{small}</small> : null}</p><div className="bcd-confirm-actions">{children}</div></div>;
}

/**
 * Claim / Take over / Mark done for cards that keep it in their message (opsChat.boardCardAction). `extra` are the card's
 * own buttons (Call, Retry…), shown while it's open. Mark done asks for an optional note in the card.
 */
export function useBoardCardClaim(messageId: number, metadata: string | null | undefined) {
  const utils = trpc.useUtils();
  const people = useContext(BoardPeople);
  const [error, setError] = useState<string | null>(null);
  const [optimistic, setOptimistic] = useState<BoardCardState | null>(null);
  const saved = readBoardCardState(metadata ?? null);
  const state = optimistic && optimistic.v > saved.v ? optimistic : saved;
  // Instant clicks (live board updates, owner-approved 2027-01-02): Claim / Take over / Mark done show at once, worked out by
  // the same rule the server uses; if the server says otherwise or the save fails, the card goes back and says so.
  const live = useLiveBoardUpdates();
  const beforeClick = useRef<BoardCardState | null>(null);
  const action = trpc.opsChat.boardCardAction.useMutation({
    onSuccess: (result) => {
      if (result.state) setOptimistic(result.state);
      else if (live) setOptimistic(beforeClick.current);
      if (!result.ok) setError(result.reason === "claimed_by_someone_else" ? `${firstName(result.state?.claimedBy) || "Someone"} already has it.`
        : result.reason === "already_done" ? "This was already marked done." : "That didn't save. Try again.");
      void utils.opsChat.listChannelMessages.invalidate();
    },
    onError: (failure) => {
      if (live) setOptimistic(beforeClick.current);
      setError(failure.message || "That didn't save. Try again.");
    },
  });
  const run = (kind: "claim" | "take_over" | "done", note?: string) => {
    setError(null);
    beforeClick.current = optimistic;
    if (live && people.me) {
      const guess = nextBoardCardState(state, kind, people.me, Date.now(), note ?? null);
      if (guess.ok && guess.state.v > state.v) setOptimistic(guess.state);
    }
    action.mutate({ messageId, action: kind, ...(note ? { note } : {}) });
  };
  return { state, mine: Boolean(state.claimedBy && state.claimedBy === people.me), busy: action.isPending, error, run };
}

/**
 * The bottom row of a card that keeps Claim / Mark done in its message. `actions` are the card's own buttons (Card link,
 * Retry…): when given, Claim / Take over / Mark done are the light buttons before them (the card's main action stays the
 * dark one); with none, Claim / Mark done are the dark button. `confirm` replaces the row while the card asks "are you sure".
 */
export function ClaimFoot({ claim, actions, confirm, doneLabel = "Done", canClaim = true, claimPrimary }: {
  claim: ReturnType<typeof useBoardCardClaim>; actions?: ReactNode; confirm?: ReactNode; doneLabel?: ReactNode; canClaim?: boolean;
  /** Claim / Take over / Mark done is the main button unless the card has its own (Retry, Move…). */ claimPrimary?: boolean;
}) {
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState("");
  const { state, mine, busy, error, run } = claim;
  const receiptBelow = useContext(ReceiptBelow), sends = useCardSendSlot(2);
  if (state.doneBy && receiptBelow) return null;
  if (state.doneBy) return <DoneLine label={doneLabel} name={state.doneBy} at={state.doneAt} note={state.note} />;
  const primary = claimPrimary ?? !actions;
  const row = (dark: boolean) => <>
      {state.claimedBy ? <HasIt name={state.claimedBy} /> : null}
      {!state.claimedBy && canClaim && <CardButton primary={dark} disabled={busy} onClick={() => run("claim")}>{busy ? <Loader2 className="animate-spin" /> : null}Claim</CardButton>}
      {state.claimedBy && !mine && <CardButton primary={dark} disabled={busy} title={`Take over from ${state.claimedBy}`} onClick={() => run("take_over")}>Take over</CardButton>}
      {mine && <CardButton primary={dark} disabled={busy} onClick={() => setNoting(true)}>Mark done</CardButton>}
      {actions}
    </>;
  return <>
    {sends?.panels}
    {confirm ?? (noting ? <CardConfirm text="Mark this done?" small="Add a note for the team if it helps (optional).">
      <textarea aria-label="Note (optional)" value={note} maxLength={500} disabled={busy} onChange={(event) => setNote(event.target.value)} placeholder="What did you do?" />
      <CardButton disabled={busy} onClick={() => setNoting(false)}>Cancel</CardButton>
      <CardButton primary disabled={busy} onClick={() => { run("done", note.trim() || undefined); setNoting(false); setNote(""); }}>{busy ? <Loader2 className="animate-spin" /> : null}Mark done</CardButton>
    </CardConfirm> : sends ? sends.foot(row(false), <div className="bcd-foot">{row(primary)}</div>) : <div className="bcd-foot">{row(primary)}</div>)}
    {confirm && sends ? sends.foot(null, null) : null}
    {error && <p className="bcd-error" role="alert">{error}</p>}
  </>;
}

/** The agent's line above a board card, written by the agent's AI from the card (owner, 2026-12-18: "the agents are
 * always AI"). `status` is what the card shows right now, in plain words: it is what the AI reads, never what is shown.
 * No line until it is ready (owner, 2026-12-18: no "typing…", never a canned line). */
export function AgentLine({ messageId, agent, status }: { messageId: number; agent: string; status: string }) {
  const line = trpc.opsChat.boardCardLine.useQuery({ messageId, agent, status }, {
    // The line is written once (owner-approved 2026-12-19): when the card's status changes, the saved line stays on screen.
    retry: false, refetchOnWindowFocus: false, staleTime: 60_000, placeholderData: (previous) => previous,
    refetchInterval: (query) => (query.state.data?.pending ? 6_000 : false),
  });
  return line.data?.line ? <>{line.data.line}</> : <NoLineYet />;
}

/** The agent's line on a card that has no message of its own (escalations, "which board", lead moments): written by the
 * agent's AI from what the card shows. `subject` is the kind of card ("Needs a manager", "Lead: replied"…). */
export function AgentNoteLine({ subject, agent, status, phone = null, since = null, cardId = null }: { subject: string; agent: string; status: string;
  /** Whose conversation it is and when the card was posted: the agent also gets the clock, the customer's cleanings and the
   * conversation around the card (owner-approved 2026-12-18). */ phone?: string | null; since?: number | null;
  /** Which card this is, so its line is written once and kept (owner-approved 2026-12-19). */ cardId?: string | null }) {
  const line = trpc.opsChat.boardNoteLine.useQuery({ subject, agent, status, phone, since, cardId }, {
    retry: false, refetchOnWindowFocus: false, staleTime: 60_000, placeholderData: (previous) => previous,
    refetchInterval: (query) => (query.state.data?.pending ? 6_000 : false),
  });
  return line.data?.line ? <>{line.data.line}</> : <NoLineYet />;
}

/** While the AI is still writing the agent's line: nothing (owner, 2026-12-18: "i never asked for this typing"; never a
 * canned line either). The card shows the agent's name and time, and the line appears when it is ready. */
export function NoLineYet() {
  return null;
}
