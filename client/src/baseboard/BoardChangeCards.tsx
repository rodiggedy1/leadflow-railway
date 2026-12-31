// Change cards on the boards (owner-approved demo 2026-12-30; owner: "Build groups A and B"). My Home changes arrive done
// (nothing for us to do); a payment that needs a look, and a move the customer only asked for, wait as "Over to you" with
// the usual Claim / Mark done, and finish the same way when someone marks them done. They stay open on the board (owner,
// 2026-12-30: "keep them open and don't close these ones") and show the same in threads. Display only: the same card
// message, the same Claim / Mark done (opsChat.boardCardAction); nothing about the booking is changed here.
import { useContext } from "react";
import { CardLink, ClaimFoot, ReceiptBelow, useBoardCardClaim } from "./BoardCard";
import { ChangeCard } from "./ChangeCard";
import { myHomeView, newBookingView, portalRequestView, readMyHomeChange, readNewBooking } from "./changeCardModel";

type CardMessage = { id: number; body?: string | null; metadata?: string | null; from?: string | null };
type Agent = { name: string; photo?: string | null };

export const MY_HOME_CHANGE = "customer_portal_visit_changed";
export const MY_HOME_REQUEST = "customer_portal_reschedule_request";
export const NEW_BOOKING = "announce_booking";

/** A new booking (owner, 2026-12-31: "i would rather use our new card… never close it"): always done, never folds. */
export function NewBookingCard({ message, at, agent }: { message: CardMessage; at: number; agent: Agent }) {
  const view = newBookingView(readNewBooking(message.metadata, message.body, message.from ?? null), at);
  return <ChangeCard momentKey={`card:${message.id}`} agent={agent} view={view} at={at}
    footer={<div className="bdr-links"><CardLink href="/admin/bookings">Open booking</CardLink></div>} />;
}

/** The customer moved, skipped or cancelled it themselves in My Home. */
export function MyHomeChangeCard({ message, at, agent, quiet = false }: { message: CardMessage; at: number; agent: Agent; quiet?: boolean }) {
  const claim = useBoardCardClaim(message.id, message.metadata);
  const receiptBelow = useContext(ReceiptBelow);
  const change = readMyHomeChange(message.metadata, message.body);
  if (!change) return null;
  const view = myHomeView(change, at);
  const done = claim.state.doneBy && claim.state.doneBy !== "LeadFlow" ? { name: claim.state.doneBy, at: claim.state.doneAt ?? null } : null;
  // A receipt below (LeadFlow, or a teammate) already finished it: that one stamps it.
  const below = quiet || (receiptBelow && Boolean(claim.state.doneBy));
  const waiting = view.state === "you" && !done && !below;
  return <ChangeCard momentKey={`card:${message.id}`} agent={agent} view={below ? { ...view, state: "done" } : view} at={at} quiet={below}
    closedBy={view.state === "you" && !below ? done : null} waitingNote={`${agent.name} did what she can`}
    footer={<>
      <div className="bdr-links"><CardLink href="/admin/bookings">{waiting ? "Open the Cancelled tab" : "Open booking"}</CardLink></div>
      {waiting ? <ClaimFoot claim={claim} /> : null}
    </>} />;
}

/** The customer asked to move it (My Home sends same-day and office-only moves to the office). */
export function PortalRequestCard({ message, at, agent, quiet = false }: { message: CardMessage; at: number; agent: Agent; quiet?: boolean }) {
  const claim = useBoardCardClaim(message.id, message.metadata);
  const receiptBelow = useContext(ReceiptBelow);
  const view = portalRequestView(message.body, message.metadata, at);
  const done = claim.state.doneBy && claim.state.doneBy !== "LeadFlow" ? { name: claim.state.doneBy, at: claim.state.doneAt ?? null } : null;
  // A receipt below (LeadFlow, or a teammate) already finished it: that one stamps it.
  const below = quiet || (receiptBelow && Boolean(claim.state.doneBy));
  return <ChangeCard momentKey={`card:${message.id}`} agent={agent} at={at} quiet={below}
    view={below ? { ...view, state: "done" } : view} closedBy={below ? null : done} waitingNote="Nothing is changed yet"
    footer={<>
      <div className="bdr-links"><CardLink href="/admin/bookings">Open booking</CardLink></div>
      {done || below ? null : <ClaimFoot claim={claim} />}
    </>} />;
}

/** What the agent's line is about (what the AI reads; never shown). */
export function changeCardStatus(quickAction: string | null | undefined, body: string | null | undefined, metadata: string | null | undefined): string | null {
  if (quickAction === MY_HOME_CHANGE) {
    const change = readMyHomeChange(metadata, body);
    return change ? myHomeView(change, null).status : null;
  }
  if (quickAction === MY_HOME_REQUEST) return portalRequestView(body, metadata, null).status;
  if (quickAction === NEW_BOOKING) return newBookingView(readNewBooking(metadata, body), null).status;
  return null;
}
