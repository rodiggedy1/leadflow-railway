import { CreditCard, Loader2 } from "lucide-react";
import { trpc } from "@/lib/trpc";

function verifyAction(message: string): boolean {
  return window.confirm(message);
}

function savedWalletLabel(paymentMethod?: string | null): string | null {
  return paymentMethod === "apple_pay"
    ? "Apple Pay"
    : paymentMethod === "google_pay"
      ? "Google Pay"
      : null;
}

// Owner (2026-12-07): new holds and charges are made from each appointment's own buttons. This panel only finishes a hold
// placed earlier from the booking: Capture takes no more than the cleaning's current price, or Cancel hold.
export function BookingPaymentActions({ bookingId, totalCents, holdTotalCents, paymentStatus, paymentMethod, holdOnly = false }: { bookingId: number; totalCents: number; holdTotalCents?: number; paymentStatus: string; paymentMethod?: string | null; holdOnly?: boolean }) {
  const detail = trpc.bookingPaymentAdmin.getForBooking.useQuery({ bookingId }, { staleTime: 5_000 });
  const utils = trpc.useUtils();
  // Also the open appointment's own payment box: it reads the booking hold too, and would otherwise keep saying
  // "has a hold from the booking's payment section" after Cancel hold / Capture until the page is reloaded.
  const refetch = () => { void detail.refetch(); void utils.bookingPaymentAdmin.visits.forBooking.invalidate({ bookingId }); void utils.bookings.get.invalidate({ id: bookingId }); void utils.bookings.list.invalidate(); };
  // Refresh on a refusal too: a hold that had already ended in Stripe is recorded as released even though Capture fails.
  const captureHold = trpc.bookingPaymentAdmin.captureHold.useMutation({ onSuccess: refetch, onError: refetch });
  const cancelHold = trpc.bookingPaymentAdmin.cancelHold.useMutation({ onSuccess: refetch, onError: refetch });
  const pending = captureHold.isPending || cancelHold.isPending;
  const profile = detail.data?.profile;
  const activeHold = detail.data?.authorizations.find((authorization) => authorization.status === "authorized");
  const hasCard = paymentStatus === "card_on_file" || Boolean(profile?.stripePaymentMethodId);
  const amount = `$${(totalCents / 100).toFixed(0)}`;
  const holdAmount = `$${((activeHold?.amountCents ?? holdTotalCents ?? totalCents) / 100).toFixed(2)}`;
  const captureCents = detail.data?.holdCaptureAmountCents ?? null;
  const captureAmount = captureCents === null ? null : `$${(captureCents / 100).toFixed(2)}`;
  const captureRefused = detail.data?.holdCaptureRefused ?? null;
  const walletLabel = savedWalletLabel(paymentMethod);
  // Beside an open appointment's own buttons, show this panel only while a hold placed earlier from the booking is open.
  if (holdOnly && !activeHold) return null;
  if (detail.isLoading) return <div className="bookings-card-panel missing"><Loader2 className="animate-spin" /><div><strong>Loading payment</strong><p>Checking saved card status…</p></div></div>;
  if (paymentMethod === "cashapp" && paymentStatus === "captured") return <div className="space-y-3 rounded-xl border border-[#cfe9df] bg-[#f3fbf7] p-3.5"><div className="flex items-start gap-3"><CreditCard className="mt-0.5 h-5 w-5 shrink-0 text-[#168d61]" /><div><strong className="text-[12px] text-[#2a4539]">Cash App · paid</strong><p className="mt-1 text-[10px] leading-5 text-[#41695a]">{amount} was paid for the first cleaning. Refunds, if eligible, are handled manually in Stripe.</p></div></div></div>;
  if (!hasCard) return <div className="bookings-card-panel missing"><CreditCard /><div><strong>Payment not started</strong><p>Customer has not saved a card yet.</p></div></div>;
  return <div className="space-y-3 rounded-xl border border-[#cfe9df] bg-[#f3fbf7] p-3.5"><div className="flex items-start gap-3"><CreditCard className="mt-0.5 h-5 w-5 shrink-0 text-[#168d61]" /><div><strong className="text-[12px] text-[#2a4539]">{walletLabel ? `${walletLabel} card on file${profile?.cardLast4 ? ` •••• ${profile.cardLast4}` : ""}` : `${profile?.cardBrand ?? "Card"} •••• ${profile?.cardLast4 ?? "saved"}`}</strong><p className="mt-1 text-[10px] leading-5 text-[#41695a]">{activeHold ? `Hold active for ${holdAmount}.${captureRefused ? ` ${captureRefused}` : ""}` : `${walletLabel ? `${walletLabel} was securely saved.` : "Card is securely on file."} Pre-authorize and charge each appointment from its own buttons.`}</p></div></div>{activeHold ? <div className="grid grid-cols-2 gap-2"><button type="button" disabled={pending || captureCents === null} onClick={() => { if (captureCents !== null && verifyAction(`Capture ${captureAmount} from this booking hold?`)) captureHold.mutate({ bookingId, confirmed: true, expectedAmountCents: captureCents }); }} className="rounded-lg bg-[#168d61] px-3 py-2 text-[10px] font-bold text-white disabled:opacity-50">Capture {captureAmount ?? ""}</button><button type="button" disabled={pending} onClick={() => { if (verifyAction(`Cancel the ${holdAmount} hold for this booking?`)) cancelHold.mutate({ bookingId, confirmed: true }); }} className="rounded-lg border border-[#a5d8c3] bg-white px-3 py-2 text-[10px] font-bold text-[#276b53] disabled:opacity-50">Cancel hold</button></div> : null}{(captureHold.error || cancelHold.error) && <p role="alert" className="rounded-lg bg-red-50 px-2.5 py-2 text-[10px] font-semibold text-red-700">{captureHold.error?.message ?? cancelHold.error?.message}</p>}</div>;
}
