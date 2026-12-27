import { useState } from "react";
import { Loader2 } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Modal } from "@/components/BookingCancelReinstate";

/**
 * "Move to LeadFlow" on a Launch27 job: one question, Yes, done (owner, 2026-12-09).
 * Yes moves the customer's Launch27 schedule to its own LeadFlow booking with the migration page's own migration,
 * whether or not the customer already has a LeadFlow booking (nothing is deleted or merged). When that schedule can't
 * move (no upcoming visits, a migration check, Recurring visits off), this job moves as it is (owner, 2026-12-27: any
 * Launch27 job can become a LeadFlow job).
 * Nothing is sent to customers or teams; Launch27 isn't changed; payments follow the existing billing switch.
 */
export function Launch27MoveDialog({ jobId, customerName, onClose, onDone }: {
  jobId: number; customerName: string; onClose: () => void; onDone: (message: string) => void;
}) {
  const utils = trpc.useUtils();
  const preview = trpc.launch27Migration.movePreview.useMutation({ retry: false });
  const migrate = trpc.launch27Migration.moveMigrate.useMutation({ retry: false });
  const moveJob = trpc.launch27Migration.moveJob.useMutation({ retry: false });
  const [error, setError] = useState<string | null>(null);
  const busy = preview.isPending || migrate.isPending || moveJob.isPending;

  const move = async () => {
    setError(null);
    try {
      const found = await preview.mutateAsync({ jobId }).catch(() => null);
      const schedule = found?.schedule ?? null;
      const whole = schedule !== null && schedule.status !== "migrated" && !schedule.flags.some(flag => flag.severity === "blocking")
        && (found!.recurringVisitsOn || schedule.recurrence === "one-time");
      let outcome: { result: string; reason?: string; publicBookingNumber?: string } | undefined =
        whole ? await migrate.mutateAsync({ jobId, scheduleKey: schedule.key }).catch(() => undefined) : undefined;
      if (outcome?.result !== "migrated") outcome = await moveJob.mutateAsync({ jobId });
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
