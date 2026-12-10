import { useState } from "react";
import { Loader2 } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Modal } from "@/components/BookingCancelReinstate";

/**
 * "Move to LeadFlow" on a Launch27 job: one question, Yes, done (owner, 2026-12-09).
 * Yes moves the customer's Launch27 schedule to its own LeadFlow booking with the migration page's own migration,
 * whether or not the customer already has a LeadFlow booking (nothing is deleted or merged).
 * Nothing is sent to customers or teams; Launch27 isn't changed; payments follow the existing billing switch.
 */
export function Launch27MoveDialog({ jobId, customerName, onClose, onDone }: {
  jobId: number; customerName: string; onClose: () => void; onDone: (message: string) => void;
}) {
  const utils = trpc.useUtils();
  const preview = trpc.launch27Migration.movePreview.useMutation({ retry: false });
  const migrate = trpc.launch27Migration.moveMigrate.useMutation({ retry: false });
  const [error, setError] = useState<string | null>(null);
  const busy = preview.isPending || migrate.isPending;

  const move = async () => {
    setError(null);
    try {
      const { schedule, recurringVisitsOn } = await preview.mutateAsync({ jobId });
      if (!schedule) { setError("Launch27 doesn't list this job among its upcoming visits any more, so it can't be moved."); return; }
      if (schedule.status === "migrated") { setError("This customer is already in LeadFlow."); return; }
      const blocking = schedule.flags.filter(flag => flag.severity === "blocking").map(flag => flag.message);
      if (blocking.length) { setError(blocking.join(" ")); return; }
      if (!recurringVisitsOn && schedule.recurrence !== "one-time") { setError("Turn on Recurring visits (Settings → General) first."); return; }
      const outcome = await migrate.mutateAsync({ jobId, scheduleKey: schedule.key });
      if (outcome?.result !== "migrated") { setError(outcome?.reason ?? "Not moved."); return; }
      await utils.invalidate();
      onDone(`${customerName} moved to LeadFlow as ${outcome.publicBookingNumber}.`);
    } catch (caught) {
      setError((caught as Error).message);
    }
  };

  return <Modal label="Move to LeadFlow" onClose={busy ? () => undefined : onClose}>
    <div style={{ padding: "0 16px 16px" }} aria-busy={busy}>
      <p style={{ margin: "8px 0 0" }}>Move <b>{customerName}</b> to LeadFlow? Nothing is sent to anyone.</p>
      {error && <p style={{ color: "#b42318", fontSize: 13, marginTop: 8 }}>{error}</p>}
      <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
        <button type="button" className="bcr-book-again" disabled={busy} onClick={() => void move()}>
          {busy ? <><Loader2 size={14} className="animate-spin" /> Moving…</> : "Yes"}</button>
        <button type="button" className="settings-quiet" disabled={busy} onClick={onClose}>Cancel</button>
      </div>
    </div>
  </Modal>;
}
