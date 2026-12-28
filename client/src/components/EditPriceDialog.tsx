// "Edit price" popup (owner-approved 2026-12-01): a shortcut to the EXISTING price save (bookings.updateManualAmount, the
// same request as "Final price ($)" under Extras & price), with the same rules. Nothing is charged or refunded.
import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { formatNativeBookingAmount, nativeBookingAmountSummary, parseNativeBookingAmount } from "@/components/NativeBookingAmountEditor";
import { Modal } from "@/components/BookingCancelReinstate";

const RECURRING = new Set(["weekly", "biweekly", "triweekly", "fourweekly", "monthly"]);

export function EditPriceDialog({ active, appointment, onClose, onSaved }: { active: any; appointment?: { date: string; amountCents?: number | null } | null; onClose: () => void; onSaved: (message: string) => void }) {
  const mutation = trpc.bookings.updateManualAmount.useMutation({ retry: false });
  // The appointment the drawer was opened from (its date and price); otherwise the booking's first visit.
  const date: string | null = appointment?.date ?? active.requestedLocalDate ?? null;
  const current: number | null = appointment ? appointment.amountCents ?? null : active.firstCleaningTotalCents ?? null;
  const [amount, setAmount] = useState(current === null ? "" : formatNativeBookingAmount(current));
  const recurring = RECURRING.has(active.recurrence);
  // Owner, 2026-12-27: a recurring booking always asks "this appointment only" or "this and all future" (nothing pre-picked).
  const [scope, setScope] = useState<"visit" | "subsequent" | null>(recurring ? null : "visit");
  const [error, setError] = useState<string | null>(null);
  const cents = parseNativeBookingAmount(amount);
  const unavailable = !date || current === null;
  const unchanged = cents === current && scope !== "subsequent";
  const needsScope = scope === null;
  const save = async () => {
    if (cents === null || unavailable || mutation.isPending || scope === null) return;
    setError(null);
    try {
      const result = await mutation.mutateAsync({ bookingId: active.id, expectedDate: date!, expectedAmountCents: current!,
        expectedRevision: active.manualAmountRevision ?? 0, amountCents: cents, scope, requestId: crypto.randomUUID() });
      onSaved(nativeBookingAmountSummary(result));
    } catch (failure) {
      const message = (failure as { message?: string })?.message || "Please try again.";
      setError(`Price not saved: ${message}`);
    }
  };
  return (
    <Modal label="Edit price" onClose={onClose}>
      <dl className="bcx-facts">
        <dt>Customer</dt><dd>{active.customerName}</dd>
        {date && <><dt>Date</dt><dd>{new Date(`${date}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" })}</dd></>}
        <dt>Current price</dt><dd>{current === null ? "—" : `$${formatNativeBookingAmount(current)}`}</dd>
        {recurring && active.futureVisitTotalCents != null && <><dt>Future visits</dt><dd>${formatNativeBookingAmount(active.futureVisitTotalCents)}</dd></>}
      </dl>
      <label className="bcx-field">New price ($)
        <input type="text" inputMode="decimal" autoFocus value={amount} disabled={mutation.isPending || unavailable} aria-invalid={cents === null}
          onChange={event => setAmount(event.target.value)} onKeyDown={event => { if (event.key === "Enter") void save(); }} />
      </label>
      {recurring && (
        <div className="bcx-choices" role="radiogroup" aria-label="Apply price to">
          <label className={scope === "visit" ? "selected" : ""}><input type="radio" name="bcx-price-scope" checked={scope === "visit"} onChange={() => setScope("visit")} />
            <span><strong>This appointment only</strong><small>Future visits keep their price.</small></span></label>
          <label className={scope === "subsequent" ? "selected" : ""}><input type="radio" name="bcx-price-scope" checked={scope === "subsequent"} onChange={() => setScope("subsequent")} />
            <span><strong>This and all future appointments</strong><small>From this appointment on.</small></span></label>
        </div>
      )}
      {needsScope && !unchanged && <p className="bcx-muted" role="status">Choose this appointment only, or this and all future appointments.</p>}
      <p className="bcx-muted">No payment is charged or refunded.</p>
      {cents === null && <p className="bcx-error" role="alert">Enter an amount from $0.00 to $100,000.00 using no more than two decimal places.</p>}
      {unavailable && <p className="bcx-error" role="alert">This booking has no price or date to change yet.</p>}
      {error && <p className="bcx-error" role="alert">{error}</p>}
      <footer className="bcx-actions">
        <button type="button" disabled={mutation.isPending} onClick={onClose}>Keep price</button>
        <button type="button" className="primary" disabled={mutation.isPending || cents === null || unavailable || unchanged || needsScope} onClick={save}>{mutation.isPending ? "Saving…" : "Save price"}</button>
      </footer>
    </Modal>
  );
}
