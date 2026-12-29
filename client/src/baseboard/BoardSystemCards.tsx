// Board cards (owner-approved card redesign, 2026-12-18) for the cards the agents post that are not customer tasks:
// payment declined (Mabel) and Launch27 changes (Felix). The same data and the same actions as before (the existing
// hooks); the browser "are you sure" becomes a question inside the card, the × that deleted the card is gone, and
// Claim / Mark done are saved in the card's own message. Display only on the boards: the old Command Chat page keeps its cards.
import { useContext, useState } from "react";
import { CalendarDays, CreditCard, Loader2 } from "lucide-react";
import { useLaunch27ChangeCard, LAUNCH27_OUTCOME } from "@/components/Launch27ChangeCard";
import { OUTCOME as PAYMENT_OUTCOME, cardLabel, dayLabel, money, usePaymentRecoveryCard } from "@/components/PaymentRecoveryCard";
import { BookingPaymentLinkActions } from "@/components/BookingPaymentLinkActions";
import { BoardCard, CardButton, CardCompare, CardConfirm, CardLink, CardPanel, CardRows, ClaimFoot, DoneLine, ReceiptBelow, useBoardCardClaim, type Slot } from "./BoardCard";

type CardMessage = { id: number; body?: string | null; metadata?: string | null };

const longDay = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" });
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
  const from: Slot | null = meta.from ? { label: done?.outcome === "moved" ? "Was" : "LeadFlow has", day: longDay(meta.from.date), time: clockOf(meta.from.time) } : null;
  const to: Slot | null = meta.kind === "cancelled" && meta.from
    ? { label: done ? "Cancelled" : "Launch27 now says", day: done ? longDay(meta.from.date) : "Cancelled", time: done ? clockOf(meta.from.time) : `${dayLabel(meta.from.date)}${meta.from.time ? ` at ${clockOf(meta.from.time)}` : ""}`,
      flag: "Customer cancelled it", tone: "gone" }
    : meta.to ? { label: done?.outcome === "moved" ? "Moved to" : "Launch27 now says", day: longDay(meta.to.date), time: clockOf(meta.to.time),
      flag: done?.outcome === "moved" ? "Matches Launch27" : meta.kind === "added" ? "Customer added it" : "Customer moved it", tone: "new" } : null;
  const confirm = asking === "move" && meta.to ? <CardConfirm text={`Move ${firstName}'s LeadFlow visit to ${dayLabel(meta.to.date)}${meta.to.time ? ` at ${clockOf(meta.to.time)}` : ""}?`} small="Only this visit moves. Nothing is sent to the customer or the team.">
      <CardButton disabled={busy} onClick={() => setAsking(null)}>Cancel</CardButton>
      <CardButton primary disabled={busy} onClick={() => { void moveVisit(true).finally(() => setAsking(null)); }}>{move.isPending ? <Loader2 className="animate-spin" /> : null}Yes, move it</CardButton>
    </CardConfirm>
    : asking === "cancel" && meta.from ? <CardConfirm text={`Cancel ${firstName}'s LeadFlow visit on ${dayLabel(meta.from.date)}${meta.from.time ? ` at ${clockOf(meta.from.time)}` : ""}?`} small="Only this visit is cancelled. Nothing is sent to the customer or the team.">
      <CardButton disabled={busy} onClick={() => setAsking(null)}>Keep it</CardButton>
      <CardButton primary disabled={busy} onClick={() => { void cancelVisit(true).finally(() => setAsking(null)); }}>{cancel.isPending ? <Loader2 className="animate-spin" /> : null}Yes, cancel it</CardButton>
    </CardConfirm> : undefined;
  return <BoardCard icon={<CalendarDays aria-hidden="true" />} title={title} label={`${title}: ${who.customerName || "customer"}`}
    tag={isNew && meta.newCustomer ? "New customer" : undefined}>
    <CardRows rows={[who.customerName ? ["Customer", who.customerName] : null, !isNew && who.bookingNumber ? ["Booking", who.bookingNumber] : null]} />
    <CardPanel label={isNew ? undefined : "What changed"}>
      {isNew ? <CardRows facts rows={[meta.to ? ["Cleaning", `${longDay(meta.to.date)}${meta.to.time ? ` at ${clockOf(meta.to.time)}` : ""}`] : null, ["Booked in", "Launch27"]]} />
        : from && to ? <CardCompare from={from} to={to} /> : <p>{who.text}</p>}
      <div className="bcd-links"><CardLink href="/admin/bookings">Open in Booking CRM</CardLink></div>
      {!done && !isNew && <p className="bcd-fine">Only this visit changes. Nothing is sent to the customer or the team.</p>}
    </CardPanel>
    {done && receiptBelow ? null : done ? <DoneLine label={LAUNCH27_OUTCOME[done.outcome]} name={done.by} at={done.at} />
      : <ClaimFoot claim={claim} confirm={confirm} actions={<>
        {!isNew && <CardButton disabled={busy} onClick={() => void keep()}>Keep LeadFlow as is</CardButton>}
        {meta.kind === "moved" && meta.leadflowJobId && meta.to && <CardButton primary disabled={busy} onClick={() => setAsking("move")}>Move to {dayLabel(meta.to.date)}</CardButton>}
        {meta.kind === "cancelled" && meta.leadflowJobId && meta.from && <CardButton primary disabled={busy} onClick={() => setAsking("cancel")}>Cancel LeadFlow visit</CardButton>}
        {isNew && <CardButton primary disabled={busy} onClick={() => void seen()}>Got it</CardButton>}
      </>} />}
  </BoardCard>;
}

/** What Felix's Launch27 line is about (what the AI reads; never shown). */
export function launch27CardStatus(metadata: string | null | undefined): string {
  try {
    const meta = JSON.parse(metadata ?? "{}");
    if (meta.resolution) return `Closed: ${LAUNCH27_OUTCOME[meta.resolution.outcome as keyof typeof LAUNCH27_OUTCOME] ?? "resolved"} (${meta.resolution.by}).`;
    return meta.kind === "new_booking" ? "A new booking was made in Launch27; LeadFlow staff only need to know." : "Launch27 and LeadFlow don't match yet; someone needs to line them up or keep LeadFlow as is.";
  } catch { return "A booking changed in Launch27."; }
}
