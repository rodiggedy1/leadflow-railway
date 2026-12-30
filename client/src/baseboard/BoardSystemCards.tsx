// Board cards (owner-approved card redesign, 2026-12-18) for the cards the agents post that are not customer tasks:
// payment declined (Mabel) and Launch27 changes (Felix). The same data and the same actions as before (the existing
// hooks); the browser "are you sure" becomes a question inside the card, the × that deleted the card is gone, and
// Claim / Mark done are saved in the card's own message. Display only on the boards: the old Command Chat page keeps its cards.
import { useContext, useState } from "react";
import { CreditCard, Loader2 } from "lucide-react";
import { useLaunch27ChangeCard, LAUNCH27_OUTCOME } from "@/components/Launch27ChangeCard";
import { OUTCOME as PAYMENT_OUTCOME, cardLabel, dayLabel, money, usePaymentRecoveryCard } from "@/components/PaymentRecoveryCard";
import { BookingPaymentLinkActions } from "@/components/BookingPaymentLinkActions";
import { BoardCard, CardButton, CardConfirm, CardLink, CardPanel, CardRows, ClaimFoot, DoneLine, ReceiptBelow, useBoardCardClaim } from "./BoardCard";
import { ChangeCard } from "./ChangeCard";
import type { ChangeStripData, ChangeTile } from "./changeCardModel";
import type { DoneStep } from "./doneReceiptModel";

/** `ts`: when the card was posted (the change cards show it). */
type CardMessage = { id: number; body?: string | null; metadata?: string | null; ts?: number | null };

const clockOf = (time: string | null) => {
  if (!time || !/^\d{2}:\d{2}$/.test(time)) return null;
  const [hours, minutes] = time.split(":").map(Number);
  return `${hours % 12 || 12}:${String(minutes).padStart(2, "0")} ${hours < 12 ? "AM" : "PM"}`;
};
const at = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** Mabel's payment declined card: the facts in the grey box, Card link / Retry with an "are you sure" in the card. */
export function BoardPaymentCard({ message }: { message: CardMessage }) {
  const card = usePaymentRecoveryCard(message);
  const claim = useBoardCardClaim(message.id, message.metadata);
  const [asking, setAsking] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  if (!card) return null;
  const { meta, done, ready, amountCents, busy, retry, copyCardLink, retryCard } = card;
  const target = meta.target;
  const visitStatus = card.check?.visitStatus;
  const askYes = target.kind === "visit" && !ready;
  const firstName = meta.customerName?.trim().split(/\s+/)[0] || "them";
  const cleaning = target.kind === "visit"
    ? [meta.visitDate ? dayLabel(meta.visitDate) : "Cleaning", visitStatus, meta.publicBookingNumber ? `Booking ${meta.publicBookingNumber}` : null].filter(Boolean).join(" · ")
    : [target.jobLabel ?? "Payments page hold", meta.publicBookingNumber ? `Booking ${meta.publicBookingNumber}` : null].filter(Boolean).join(" · ");
  const confirm = asking ? <CardConfirm text={`Pre-authorize ${money(amountCents)} on the ${cardLabel(retryCard)}?`} small="This places a new hold. Nothing is charged until someone presses Charge.">
    <CardButton disabled={busy} onClick={() => setAsking(false)}>Cancel</CardButton>
    <CardButton primary disabled={busy} onClick={() => { void retry(true).finally(() => setAsking(false)); }}>{busy ? <Loader2 className="animate-spin" /> : null}Yes, pre-authorize</CardButton>
  </CardConfirm> : undefined;
  return <BoardCard icon={<CreditCard aria-hidden="true" />} title="Payment declined" label={`Payment declined: ${meta.customerName || "customer"}`}
    tag={done ? undefined : ready ? "New card added · ready to retry" : "Waiting for a new card"} tagTone={ready ? "ok" : "warn"}>
    <CardRows rows={[["Customer", [meta.customerName, meta.customerPhone].filter(Boolean).join(" · ")], ["Cleaning", cleaning]]} />
    <CardPanel>
      <CardRows facts rows={[
        ["Amount", money(amountCents), "is-amount"],
        ["Card", cardLabel(done && meta.newCard ? meta.newCard : meta.declinedCard)],
        done ? null : ["Why it failed", `${meta.failure}${meta.declines > 1 ? ` (declined ${meta.declines} times)` : ""}`],
        !done && meta.newCard ? ["New card", `${cardLabel(meta.newCard)} · added ${at(meta.newCard.seenAt)}`, "is-good"] : null,
      ]} />
      <div className="bcd-links"><CardLink href={target.kind === "visit" ? "/admin/bookings" : "/admin/payments"}>{target.kind === "visit" ? "Open in Booking CRM" : "Open Payments"}</CardLink></div>
    </CardPanel>
    {!done && linkOpen && target.kind === "visit" && <div className="bcd-linkbox"><BookingPaymentLinkActions bookingId={target.bookingId} startWithText={askYes} /></div>}
    {done ? <DoneLine label={PAYMENT_OUTCOME[done.outcome]} name={done.by} at={done.at} />
      : <ClaimFoot claim={claim} confirm={confirm} actions={<>
        {target.kind === "payments_page"
          ? <CardButton disabled={card.cardLinkPending} onClick={() => void copyCardLink()}>Copy card link</CardButton>
          // Owner, 2026-12-28: Mabel asks "text her a link?"; this answers her and opens the usual text to review (nothing is
          // sent until Confirm & send). Once a new card is in, it is the plain Card link again.
          : askYes ? <CardButton primary aria-expanded={linkOpen} data-payment-link-yes="true" onClick={() => setLinkOpen(open => !open)}>Yes, text {firstName} the link</CardButton>
          : <CardButton aria-expanded={linkOpen} onClick={() => setLinkOpen(open => !open)}>Card link</CardButton>}
        <CardButton primary={!askYes} disabled={busy || amountCents < 50} onClick={() => setAsking(true)}>Retry {money(amountCents)}</CardButton>
      </>} />}
  </BoardCard>;
}

/** What Mabel's line is about (what the AI reads; never shown). */
export function paymentCardStatus(metadata: string | null | undefined): string {
  try {
    const meta = JSON.parse(metadata ?? "{}");
    if (meta.resolution) return `Closed: ${PAYMENT_OUTCOME[meta.resolution.outcome as keyof typeof PAYMENT_OUTCOME] ?? "resolved"} (${meta.resolution.by}).`;
    return meta.newCard ? "The customer added a new card; it is ready to retry." : "The card was declined; waiting for the customer to add a new card.";
  } catch { return "A card was declined."; }
}

/** Felix's Launch27 change card: "LeadFlow has" next to "Launch27 now says", the move/cancel with an "are you sure" in the card. */
export function BoardLaunch27Card({ message }: { message: CardMessage }) {
  const card = useLaunch27ChangeCard(message);
  const claim = useBoardCardClaim(message.id, message.metadata);
  const [asking, setAsking] = useState<"move" | "cancel" | null>(null);
  const receiptBelow = useContext(ReceiptBelow);
  const { meta, who, busy, done, move, cancel, moveVisit, cancelVisit, keep, seen, isNew, title, name } = card;
  if (!meta) return null;
  const firstName = name.split(/\s+/)[0] || name;
  const confirm = asking === "move" && meta.to ? <CardConfirm text={`Move ${firstName}'s LeadFlow visit to ${dayLabel(meta.to.date)}${meta.to.time ? ` at ${clockOf(meta.to.time)}` : ""}?`} small="Only this visit moves. Nothing is sent to the customer or the team.">
      <CardButton disabled={busy} onClick={() => setAsking(null)}>Cancel</CardButton>
      <CardButton primary disabled={busy} onClick={() => { void moveVisit(true).finally(() => setAsking(null)); }}>{move.isPending ? <Loader2 className="animate-spin" /> : null}Yes, move it</CardButton>
    </CardConfirm>
    : asking === "cancel" && meta.from ? <CardConfirm text={`Cancel ${firstName}'s LeadFlow visit on ${dayLabel(meta.from.date)}${meta.from.time ? ` at ${clockOf(meta.from.time)}` : ""}?`} small="Only this visit is cancelled. Nothing is sent to the customer or the team.">
      <CardButton disabled={busy} onClick={() => setAsking(null)}>Keep it</CardButton>
      <CardButton primary disabled={busy} onClick={() => { void cancelVisit(true).finally(() => setAsking(null)); }}>{cancel.isPending ? <Loader2 className="animate-spin" /> : null}Yes, cancel it</CardButton>
    </CardConfirm> : undefined;
  // The change card (owner-approved demo 2026-12-30): what LeadFlow has crossed against what Launch27 now says, "Over to
  // you" with the same buttons and the same "are you sure" until someone acts, then the done moment and the fold.
  const strip = launch27Strip(meta, done?.outcome ?? null);
  const verb = meta.kind === "cancelled" ? "cancelled" : meta.kind === "added" ? "added" : "moved";
  const stepWhen = (at: { date: string; time: string | null } | null | undefined) => at ? `${dayLabel(at.date)}${at.time ? ` at ${clockOf(at.time)}` : ""}` : "";
  const steps: DoneStep[] = isNew
    ? [{ text: `${firstName} booked ${meta.to ? stepWhen(meta.to) : "a cleaning"} in Launch27`, at: message.ts ?? null, kind: "done" },
      { text: "Nothing to change: just so you know", at: null, kind: "you" }]
    : [{ text: `${firstName} ${verb} ${meta.kind === "added" ? `a cleaning on ${stepWhen(meta.to)}` : `the ${stepWhen(meta.from)} cleaning`} in Launch27`, at: message.ts ?? null, kind: "done" },
      { text: meta.kind === "added" ? "LeadFlow doesn't have it yet" : `LeadFlow still has ${stepWhen(meta.from)}: line it up, or keep LeadFlow as is`, at: null, kind: "you" }];
  const byLeadFlow = Boolean(done && receiptBelow);
  return <ChangeCard momentKey={`card:${message.id}`} agent={{ name: "Felix" }} at={message.ts ?? null} quiet={byLeadFlow}
    view={{ state: byLeadFlow ? "done" : "you", title: isNew ? `New booking in Launch27${who.customerName ? `: ${who.customerName}` : ""}` : `${who.customerName || "A customer"} ${verb} a cleaning in Launch27`,
      sub: [isNew ? "Booked in Launch27" : "Changed in Launch27", !isNew && who.bookingNumber ? `Booking ${who.bookingNumber}` : null].filter(Boolean).join(" · "),
      strip, chips: isNew && meta.newCustomer ? [{ text: "New customer" }] : [], steps }}
    closedBy={done && !byLeadFlow ? { name: done.by, at: done.at, label: LAUNCH27_OUTCOME[done.outcome] } : null}
    waitingNote={isNew ? "Just so you know" : "LeadFlow doesn't match yet"}
    extra={!done && !isNew ? <p className="bcd-fine">Only this visit changes. Nothing is sent to the customer or the team.</p> : null}
    footer={<>
      <div className="bdr-links"><CardLink href="/admin/bookings">Open in Booking CRM</CardLink></div>
      {done ? null : <ClaimFoot claim={claim} confirm={confirm} actions={<>
        {!isNew && <CardButton disabled={busy} onClick={() => void keep()}>Keep LeadFlow as is</CardButton>}
        {meta.kind === "moved" && meta.leadflowJobId && meta.to && <CardButton primary disabled={busy} onClick={() => setAsking("move")}>Move to {dayLabel(meta.to.date)}</CardButton>}
        {meta.kind === "cancelled" && meta.leadflowJobId && meta.from && <CardButton primary disabled={busy} onClick={() => setAsking("cancel")}>Cancel LeadFlow visit</CardButton>}
        {isNew && <CardButton primary disabled={busy} onClick={() => void seen()}>Got it</CardButton>}
      </>} />}
    </>} />;
}

type VisitAt = { date: string; time: string | null };
/** The strip for a Launch27 change: what LeadFlow has against what Launch27 now says, and after someone acts, what it is now. */
export function launch27Strip(meta: { kind?: string; from?: VisitAt | null; to?: VisitAt | null }, outcome: string | null): ChangeStripData {
  const tile = (label: string, at: VisitAt | null | undefined, tone: ChangeTile["tone"]): ChangeTile => at
    ? { label, date: at.date, time: clockOf(at.time), kind: "date", tone } : { label, kind: "none", text: "Not on the schedule", tone };
  if (meta.kind === "new_booking" || meta.kind === "added" || !meta.from) {
    return { from: tile(meta.kind === "new_booking" ? "New booking" : outcome ? "On the schedule" : "Added in Launch27", meta.to, "new"), to: null };
  }
  if (meta.kind === "cancelled") {
    return outcome === "cancelled" || outcome === "matched" ? { from: tile("Cancelled", meta.from, "off"), to: null }
      : outcome === "kept" ? { from: tile("LeadFlow keeps", meta.from, "new"), to: { label: "Launch27 says", kind: "none", text: "Cancelled", tone: "off" } }
      : { from: tile("LeadFlow has", meta.from, "plain"), to: { label: "Launch27 now says", kind: "none", text: "Cancelled", tone: "ask" } };
  }
  return outcome === "moved" || outcome === "matched" ? { from: tile("Was", meta.from, "off"), to: tile("Moved to", meta.to, "new") }
    : outcome === "kept" ? { from: tile("LeadFlow keeps", meta.from, "new"), to: tile("Launch27 says", meta.to, "off") }
    : { from: tile("LeadFlow has", meta.from, "plain"), to: tile("Launch27 now says", meta.to, "ask") };
}

/** What Felix's Launch27 line is about (what the AI reads; never shown). */
export function launch27CardStatus(metadata: string | null | undefined): string {
  try {
    const meta = JSON.parse(metadata ?? "{}");
    if (meta.resolution) return `Closed: ${LAUNCH27_OUTCOME[meta.resolution.outcome as keyof typeof LAUNCH27_OUTCOME] ?? "resolved"} (${meta.resolution.by}).`;
    return meta.kind === "new_booking" ? "A new booking was made in Launch27; LeadFlow staff only need to know." : "Launch27 and LeadFlow don't match yet; someone needs to line them up or keep LeadFlow as is.";
  } catch { return "A booking changed in Launch27."; }
}
