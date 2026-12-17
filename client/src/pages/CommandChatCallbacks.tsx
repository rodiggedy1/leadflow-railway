/**
 * Callbacks waiting (owner-approved 2026-12-17, fix 4): a phone button in the Command Chat header, next to the team
 * availability icon. It pulses while callers who asked Madison for a callback are waiting, and turns orange once one has
 * waited 2 hours. The list shows who called, why and how long ago; "Done" is the same callback tick as the admin
 * dashboard (voice.completeCallback). Nothing is texted or called, and no scheduled job is involved.
 */
import { useEffect, useRef, useState } from "react";
import { Check, PhoneIncoming, X } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { callbackAge, formatCallbackPhone, type WaitingCallback } from "@shared/callbacksWaiting";
import "./command-chat-callbacks.css";

export function CallbacksWaitingButton() {
  const utils = trpc.useUtils();
  const { data } = trpc.voice.waitingCallbacks.useQuery(undefined, { refetchInterval: 60_000, retry: false, staleTime: 30_000 });
  const { data: me } = trpc.agents.me.useQuery(undefined, { staleTime: 5 * 60 * 1000 });
  const complete = trpc.voice.completeCallback.useMutation({ onSettled: () => void utils.voice.waitingCallbacks.invalidate() });
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 60_000); return () => window.clearInterval(timer); }, []);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => { if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  const callbacks = (data?.callbacks ?? []) as WaitingCallback[];
  const total = data?.total ?? 0;
  const overdue = callbacks.some(callback => callbackAge(callback.createdAtMs, now).overdue);
  const label = total ? `${total} callback${total === 1 ? "" : "s"} waiting${overdue ? ", one or more over 2 hours" : ""}` : "No callbacks waiting";
  const markDone = (callback: WaitingCallback) => {
    setError(null);
    complete.mutate({ id: callback.id, completedByAgentName: me?.name || "Staff" }, { onError: () => setError("Not saved. Try again.") });
  };
  return (
    <div className="ccc-callbacks" ref={ref}>
      <button type="button" className={`ccc-callbacks-button${total ? " is-waiting" : ""}${overdue ? " is-overdue" : ""}`}
        aria-label={label} title={label} aria-expanded={open} onClick={() => setOpen(value => !value)}>
        <PhoneIncoming />{total > 0 && <b>{total}</b>}
      </button>
      {open && (
        <section className="ccc-callbacks-panel" role="dialog" aria-label="Callbacks waiting">
          <header><strong>Callbacks waiting</strong><small>Callers who asked for a callback · orange after 2 hours</small>
            <button type="button" aria-label="Close" onClick={() => setOpen(false)}><X /></button></header>
          {error && <p className="ccc-callbacks-error" role="alert">{error}</p>}
          {callbacks.length === 0 ? <p className="ccc-callbacks-empty">No callbacks waiting.</p> : (
            <ul>{callbacks.map(callback => {
              const age = callbackAge(callback.createdAtMs, now);
              const saving = complete.isPending && complete.variables?.id === callback.id;
              return (
                <li key={callback.id} className={age.overdue ? "is-overdue" : undefined}>
                  <div className="ccc-callbacks-meta">
                    <b>{callback.callerName || "Caller"}</b>
                    <a href={`tel:${callback.callerPhone}`}>{formatCallbackPhone(callback.callerPhone)}</a>
                    <time>{age.label}</time>
                  </div>
                  {callback.notes && <p className="ccc-callbacks-why">{callback.notes}</p>}
                  {callback.preferredCallbackTime && <p className="ccc-callbacks-when">Best time: {callback.preferredCallbackTime}</p>}
                  <button type="button" className="ccc-callbacks-done" disabled={saving} onClick={() => markDone(callback)}>
                    <Check />{saving ? "Saving…" : "Done"}
                  </button>
                </li>
              );
            })}</ul>
          )}
          {total > callbacks.length && <p className="ccc-callbacks-more">Showing the newest {callbacks.length} of {total}.</p>}
        </section>
      )}
    </div>
  );
}
