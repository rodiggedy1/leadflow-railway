// "Switch to new site" (owner-approved 2026-12-21): Command Chat keeps working as before; staff get a header button and a
// reminder popup that invite them to the new site's MIB Command board. Nobody is moved over automatically. The reminder
// shows a couple of minutes after Command Chat opens and again 30 minutes after "Not now". The time of the next reminder is
// kept only in this browser (nothing is stored on the server).
import { useEffect, useState } from "react";
import { Sparkles } from "lucide-react";
import "./new-site-switch.css";

export const NEW_SITE_PATH = "/admin/boards/mib-command";
export const NEW_SITE_FIRST_DELAY_MS = 2 * 60_000;
export const NEW_SITE_REMIND_EVERY_MS = 30 * 60_000;
export const NEW_SITE_PROMPT_STORAGE_KEY = "leadflow.newSitePrompt.nextAt";

/** When the reminder should next show: the saved time if it is still ahead, otherwise a couple of minutes from now. */
export function newSitePromptDueAt(now: number, savedNextAt: number | null): number {
  return savedNextAt !== null && savedNextAt > now ? savedNextAt : now + NEW_SITE_FIRST_DELAY_MS;
}

function readNextAt(): number | null {
  try {
    const value = Number(window.localStorage.getItem(NEW_SITE_PROMPT_STORAGE_KEY));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch { return null; }
}

function remindLater() {
  try { window.localStorage.setItem(NEW_SITE_PROMPT_STORAGE_KEY, String(Date.now() + NEW_SITE_REMIND_EVERY_MS)); } catch { /* browser storage is optional */ }
}

export function NewSiteSwitchButton() {
  return <a className="ccc-new-site-button" href={NEW_SITE_PATH} title="Open the new site"><Sparkles />Switch to new site</a>;
}

export function NewSiteSwitchPrompt({ onLater }: { onLater: () => void }) {
  return (
    <div className="ccc-new-site-backdrop">
      <section className="ccc-new-site-popup" role="dialog" aria-modal="true" aria-labelledby="ccc-new-site-title">
        <span className="ccc-new-site-icon"><Sparkles /></span>
        <h2 id="ccc-new-site-title">Try the new site</h2>
        <p>The new site has the same MIB Command board, messages and cards, in a cleaner layout. Command Chat keeps working, so you can come back any time.</p>
        <footer>
          <button type="button" className="ccc-new-site-later" onClick={onLater}>Not now</button>
          <a className="ccc-new-site-go" href={NEW_SITE_PATH} onClick={remindLater}>Switch now</a>
        </footer>
      </section>
    </div>
  );
}

export function NewSiteSwitchPopup() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (open) return;
    let timer: number | undefined;
    const arm = (at: number) => {
      timer = window.setTimeout(() => {
        // Another tab may have pressed "Not now" in the meantime: wait for that time instead.
        const saved = readNextAt();
        if (saved !== null && saved > Date.now()) arm(saved);
        else setOpen(true);
      }, Math.max(0, at - Date.now()));
    };
    arm(newSitePromptDueAt(Date.now(), readNextAt()));
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { remindLater(); setOpen(false); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  if (!open) return null;
  return <NewSiteSwitchPrompt onLater={() => { remindLater(); setOpen(false); }} />;
}
