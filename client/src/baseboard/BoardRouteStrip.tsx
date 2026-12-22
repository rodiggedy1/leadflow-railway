// Board routing (owner-approved 2026-12-18): what shows under a conversation's newest card on a Baseboard board.
// Command Chat: an escalation or a conversation the AI couldn't place arrives as a full card from an AI teammate
// (owner, 2026-12-18: "get rid of this card and build a regular card introduced by ai"), with Resolve or a board picker.
// Department boards: "Send to Command Chat" with a short reason. Only the routing row changes; no message is sent.
import { useState } from "react";
import { AlertTriangle, Hash } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { AgentNoteLine, BoardCard, CardButton, CardLink, CardPanel, CardRows, CardSlot, firstName } from "./BoardCard";
import { BOARD_PERSONAS, BoardDelivered, feedTime } from "./BoardDelivered";
import { SORTABLE_BOARD_KEYS, boardLabel, escalationIntro, escalationTiming, newBookingNotice, unsortedIntro, type RouteControl, type SortableBoardKey } from "./boardFeed";
import { customerProfileHref, telHref } from "./BoardCustomerButtons";
import { boardDayLabel, displayPhone, emailFromKey, phoneFromKey, visitClock, visitDay, visitLine, visitSlotLabel, type ProfileVisit } from "./cardContext";

export function BoardRouteStrip({ control, onNotice, name = null, sameAsCard = false, photoFor, at, onOpenConversation, latest = null }: {
  control: NonNullable<RouteControl>; onNotice: (message: string) => void;
  /** Who the conversation is with, when known. */ name?: string | null;
  /** The escalation reason is the card right above, so it isn't repeated. */ sameAsCard?: boolean;
  /** A team member's photo by name. */ photoFor?: (name: string) => string | null;
  /** When the conversation's newest item arrived (time shown on the "not sorted" card). */ at?: number;
  /** Opens the text conversation on the board (owner, 2026-12-18: "should be able to resolve it there"). */
  onOpenConversation?: (phone: string, name: string | null) => void;
  /** The newest text in the conversation (owner, 2026-12-18: "give the full context in the escalation"). */
  latest?: { text: string; fromCustomer: boolean; ts: number | null } | null;
}) {
  const utils = trpc.useUtils();
  const done = () => { void utils.opsChat.boardRouting.invalidate(); void utils.opsChat.boardUnreadCounts.invalidate(); };
  const fail = (failure: { message?: string }) => onNotice(failure.message || "That didn't save. Try again.");
  const escalate = trpc.opsChat.escalateConversation.useMutation({ onSuccess: () => { done(); onNotice("Sent to Command Chat."); }, onError: fail });
  const resolve = trpc.opsChat.resolveConversation.useMutation({ onSuccess: (_result, input) => { done(); onNotice(input.board ? `Moved to ${boardLabel(input.board)}.` : "Resolved. Back on its board."); }, onError: fail });
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const [target, setTarget] = useState<SortableBoardKey | "">("");
  const busy = escalate.isPending || resolve.isPending;
  // Who this is and their next cleaning (owner, 2026-12-18: "doesn't even give customer name, phone number, nothing").
  const phone = control.kind !== "escalate" ? phoneFromKey(control.key) : null;
  const email = control.kind !== "escalate" ? emailFromKey(control.key) : null;
  const profile = trpc.leadflowJobs.customerProfile.useQuery({ phone: phone ?? "" }, { enabled: Boolean(phone), staleTime: 60_000, refetchOnWindowFocus: false });

  // Card redesign (owner-approved 2026-12-18): both Command Chat routing cards in the shared frame. Same facts and the same
  // buttons as before (Resolve, the six boards and Move); the board drop-down became board buttons. The agent's line is
  // written by the agent's AI from the card; a person's escalation keeps their own words. No Claim here: these cards are a
  // conversation's routing row, not a message, so there is nowhere to keep it without a database change.
  const customer = name || profile.data?.name || null;
  const first = firstName(customer) && !/^(customer|unknown)/i.test(customer ?? "") ? firstName(customer) : null;
  const contact = [customer, displayPhone(phone) ?? email].filter(Boolean).join(" · ") || "Not on file";
  const said = latest ? <>
    <div className="bcd-label">{latest.fromCustomer ? `${first ?? "They"} said` : "Our last text"}{latest.ts ? <time> · {boardDayLabel(latest.ts, Date.now())} {feedTime(latest.ts)}</time> : null}</div>
    <p className="bcd-quote">{latest.text}</p></> : null;
  const links = phone ? <div className="bcd-links">
    {onOpenConversation && <CardLink onClick={() => onOpenConversation(phone, customer)}>Open the conversation</CardLink>}
    <CardLink href={customerProfileHref(phone)}>Customer profile</CardLink>
  </div> : null;
  const call = phone ? <a className="bcd-btn is-secondary" href={telHref(phone)}>Call {first ?? "customer"}</a> : null;

  if (control.kind === "resolve") {
    const intro = escalationIntro({ name: customer, by: control.by, reason: control.reason, sameAsCard });
    const upcoming = (profile.data?.upcoming ?? null) as ProfileVisit | null;
    const who = intro.fromAi ? BOARD_PERSONAS.maya : { name: control.by || "Team", photo: photoFor?.(control.by || "") ?? null };
    const title = newBookingNotice(control.reason) ? "New booking" : "Needs a manager";
    // Today's visit that has started or finished reads "Today's cleaning · Finished", not "Next cleaning" (owner, 2026-12-18).
    const slot = upcoming ? visitSlotLabel(upcoming, Date.now()) : null;
    // Owner-approved 2026-12-21: the time matches where the card sits (under the newest card), with when it was first raised.
    const timing = escalationTiming(control.key, control.at, at);
    const firstRaised = timing.movedOn ? `${boardDayLabel(control.at, Date.now())} ${feedTime(control.at)}` : null;
    const status = [intro.line, intro.detail, firstRaised ? `First raised: ${firstRaised}; the conversation has moved on since.` : null, `Customer: ${customer ?? "not on file"}.`,
      upcoming && slot ? `${slot.label}: ${[visitLine(upcoming, Date.now()), slot.state].filter(Boolean).join(" · ")}.` : phone && profile.isSuccess ? "No cleaning booked." : null,
      latest ? `${latest.fromCustomer ? "Their" : "Our"} last text: "${latest.text.slice(0, 300)}"` : null].filter(Boolean).join(" ");
    return (
      <div className="bb-route-card" role="group" aria-label="Escalation">
        <BoardDelivered name={who.name} photo={who.photo} time={feedTime(timing.shownAt)} person={!intro.fromAi}
          line={intro.fromAi ? <AgentNoteLine subject={title} agent={who.name} status={status} phone={phone} since={timing.shownAt} cardId={timing.lineId} /> : intro.line}>
          <BoardCard icon={<AlertTriangle aria-hidden="true" />} title={title} label={title} tagTone="warn"
            tag={intro.fromAi ? `Flagged by ${who.name}` : `Sent up by ${firstName(who.name) || who.name}`}>
            <CardRows rows={[["Customer", contact], firstRaised ? ["First raised", firstRaised] : null]} />
            <CardPanel>
              {intro.detail && <><div className="bcd-label">{intro.fromAi ? "Why I flagged it" : "Why"}</div><p className="bcd-why">{intro.detail}</p></>}
              {intro.detail && said ? <div className="bcd-split" /> : null}
              {said}
              {upcoming && slot ? <CardSlot visit slot={{ label: slot.label, day: visitDay(upcoming.date, Date.now()),
                time: [visitClock(upcoming.serviceDateTime), slot.state, upcoming.address?.trim() || null].filter(Boolean).join(" · ") || undefined,
                team: [upcoming.serviceName?.trim() || null, upcoming.teamName?.trim() || null].filter(Boolean).join(" · ") || undefined }} />
                : phone && profile.isSuccess ? <CardRows facts rows={[["Next cleaning", "None booked"]]} /> : null}
              {links}
            </CardPanel>
            <div className="bcd-foot">
              {call}
              <CardButton primary disabled={busy} title="Resolving sends it back to its board." onClick={() => resolve.mutate({ key: control.key })}>{busy ? "Saving…" : "Resolve"}</CardButton>
            </div>
          </BoardCard>
        </BoardDelivered>
      </div>
    );
  }
  if (control.kind === "sort") {
    const status = [unsortedIntro(customer), latest ? `${latest.fromCustomer ? "Their" : "Our"} last text: "${latest.text.slice(0, 300)}"` : null].filter(Boolean).join(" ");
    return (
      <div className="bb-route-card" role="group" aria-label="Not sorted yet">
        <BoardDelivered name={BOARD_PERSONAS.felix.name} photo={BOARD_PERSONAS.felix.photo} time={feedTime(at ?? Date.now())}
          line={<AgentNoteLine subject="Which board?" agent="Felix" status={status} phone={phone} since={at ?? null} cardId={`sort:${control.key}`} />}>
          <BoardCard icon={<Hash aria-hidden="true" />} title="Which board?" label="Which board?" tag="Not sorted">
            <CardRows rows={[["From", contact]]} />
            {(said || links) && <CardPanel>{said}{links}</CardPanel>}
            <div className="bcd-boards" role="radiogroup" aria-label="Board for this conversation">
              {SORTABLE_BOARD_KEYS.map((key) => <button type="button" role="radio" aria-checked={target === key} key={key} disabled={busy}
                className={`bcd-board${target === key ? " is-picked" : ""}`} onClick={() => setTarget(key)}><b>#</b>{boardLabel(key)}</button>)}
            </div>
            <div className="bcd-foot">
              <CardButton primary disabled={busy || !target} onClick={() => { if (target) resolve.mutate({ key: control.key, board: target }); }}>{busy ? "Saving…" : target ? `Move to ${boardLabel(target)}` : "Move"}</CardButton>
            </div>
          </BoardCard>
        </BoardDelivered>
      </div>
    );
  }
  if (!asking) {
    return (
      <div className="bb-route" role="group" aria-label="Escalate">
        <button type="button" className="bb-route-link" onClick={() => setAsking(true)}>Send to Command Chat</button>
      </div>
    );
  }
  const send = () => { const text = reason.trim(); if (text && !busy) escalate.mutate({ key: control.key, reason: text }, { onSuccess: () => { setAsking(false); setReason(""); } }); };
  return (
    <form className="bb-route is-asking" aria-label="Send to Command Chat" onSubmit={(event) => { event.preventDefault(); send(); }}>
      <input className="bb-route-input" autoFocus maxLength={255} value={reason} placeholder="Why does management need this?" aria-label="Reason for Command Chat"
        onChange={(event) => setReason(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") setAsking(false); }} />
      <button type="submit" className="bb-route-btn" disabled={busy || !reason.trim()}>{busy ? "Sending…" : "Send"}</button>
      <button type="button" className="bb-route-link" onClick={() => { setAsking(false); setReason(""); }}>Cancel</button>
    </form>
  );
}
