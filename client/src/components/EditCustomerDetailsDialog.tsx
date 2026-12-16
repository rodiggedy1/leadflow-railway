// "Edit details" popup (owner, 2026-12-16): fix the customer's name, address or email on a LeadFlow booking.
// Saves with bookings.updateCustomerDetails: the booking and its upcoming appointments change; past ones keep theirs.
// Nothing is sent to the customer or the team.
import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { Modal } from "@/components/BookingCancelReinstate";

export function EditCustomerDetailsDialog({ active, onClose, onSaved }: { active: any; onClose: () => void; onSaved: (message: string) => void }) {
  const mutation = trpc.bookings.updateCustomerDetails.useMutation({ retry: false });
  const [name, setName] = useState<string>(active.customerName ?? "");
  const [address, setAddress] = useState<string>(active.address ?? "");
  const [email, setEmail] = useState<string>(active.customerEmail ?? "");
  const [error, setError] = useState<string | null>(null);
  const unchanged = name.trim() === (active.customerName ?? "").trim() && address.trim() === (active.address ?? "").trim()
    && email.trim() === (active.customerEmail ?? "").trim();
  const missing = !name.trim() || !address.trim();
  const save = async () => {
    if (unchanged || missing || mutation.isPending) return;
    setError(null);
    try {
      const result = await mutation.mutateAsync({ bookingId: active.id, customerName: name.trim(), address: address.trim(), customerEmail: email.trim() });
      onSaved(!result.changed ? "No changes to save."
        : `Customer details saved${result.updatedVisits ? ` · ${result.updatedVisits} upcoming appointment${result.updatedVisits === 1 ? "" : "s"} updated` : ""}.`);
    } catch (failure) {
      setError(`Not saved: ${(failure as { message?: string })?.message || "Please try again."}`);
    }
  };
  const enter = (event: React.KeyboardEvent) => { if (event.key === "Enter") void save(); };
  return (
    <Modal label="Edit details" onClose={onClose}>
      <label className="bcx-field">Name
        <input type="text" autoFocus value={name} maxLength={255} disabled={mutation.isPending} onChange={event => setName(event.target.value)} onKeyDown={enter} />
      </label>
      <label className="bcx-field">Address
        <input type="text" value={address} maxLength={500} disabled={mutation.isPending} onChange={event => setAddress(event.target.value)} onKeyDown={enter} />
      </label>
      <label className="bcx-field">Email
        <input type="email" value={email} maxLength={320} disabled={mutation.isPending} onChange={event => setEmail(event.target.value)} onKeyDown={enter} />
      </label>
      <p className="bcx-muted">Changes this booking and all upcoming appointments. Past appointments keep their details. Nothing is sent to the customer or the team.</p>
      {missing && <p className="bcx-error" role="alert">Name and address can't be empty.</p>}
      {error && <p className="bcx-error" role="alert">{error}</p>}
      <footer className="bcx-actions">
        <button type="button" disabled={mutation.isPending} onClick={onClose}>Cancel</button>
        <button type="button" className="primary" disabled={mutation.isPending || unchanged || missing} onClick={save}>{mutation.isPending ? "Saving…" : "Save details"}</button>
      </footer>
    </Modal>
  );
}
