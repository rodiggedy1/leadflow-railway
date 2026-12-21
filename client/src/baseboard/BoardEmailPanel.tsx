// Board email panel (owner-approved 2026-12-21): on the new boards, "Open the email thread" (task cards) and "Open email"
// (tasks panel) open the email in the same right-side panel as the new Emails page, without leaving the board. The email
// itself is the shared CommandChatEmailDetail (thread, Madison's draft, sending), unchanged; only the frame around it is the
// Emails page's (baseboard-emails.css). Closes with the X, Escape or a click outside. The old Command Chat page keeps its window.
import { useEffect } from "react";
import CommandChatEmailDetail from "@/pages/CommandChatEmailDetail";
import "./baseboard-emails.css";

export function BoardEmailPanel({ threadId, onClose }: { threadId: string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return <div className="bb-emails-backdrop" role="presentation" onMouseDown={onClose}>
    <section className="ccc-live-email-workspace-modal bb-emails-drawer" role="dialog" aria-modal="true" aria-label="Email conversation" onMouseDown={(event) => event.stopPropagation()}>
      <CommandChatEmailDetail key={threadId} initialThreadId={threadId} onCloseDetail={onClose} detailOnly />
    </section>
  </div>;
}
