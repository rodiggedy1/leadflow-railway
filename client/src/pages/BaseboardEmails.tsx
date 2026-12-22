// Baseboard Emails (owner, 2026-12-17): the prototype's Emails page (Baseboard v33.2) with the real email threads and
// every email function of Command Chat. The list is the same list Command Chat shows (opsChat.listEmailInboxThreads,
// refreshed every 15 seconds and on the live "new Gmail messages" event). Opening a thread shows the exact Command Chat
// email panel (CommandChatEmailDetail in its Command Chat mode): the whole thread, Madison's drafted reply (Insert /
// dismiss), the reply box (Cmd/Ctrl+Enter sends), Send Reply, Resolve, contact and booking context, and the
// "Email sent" confirmation. Only its colours change here (baseboard-emails.css). Command Chat and /admin/emails are
// unchanged. The checklist is in docs/claude/baseboard/PARITY.md and server/baseboardEmailsParity.test.ts.
import { useEffect, useMemo, useState } from "react";
import { BbShell } from "@/baseboard/BbShell";
import { BbLoadingRows } from "@/baseboard/BbLoadingRows";
import { trpc } from "@/lib/trpc";
import { useOpsStream } from "@/hooks/useOpsStream";
import CommandChatEmailDetail from "@/pages/CommandChatEmailDetail";
import { dateLabel, emailThreadName, emailThreadSubject, formatTime } from "@/pages/CommandChatExactLive";
import { emailFilterMatches, emailInitials, emailWaitingOnCustomer, type EmailFilter } from "@/baseboard/emailList";
import "@/baseboard/baseboard-emails.css";

/** Threads shown at a time ("Show more" shows the next ones). */
export const EMAILS_PAGE_SIZE = 50;
const ownRequest = { trpc: { context: { batch: "none" } } } as const;

type EmailThread = {
  threadId: string; senderName: string | null; senderEmail: string | null; subject: string; snippet: string;
  lastMessageAt: number; messageCount: number; isUnread: boolean;
};

function EmailRow({ thread, inboxEmail, onOpen }: { thread: EmailThread; inboxEmail: string; onOpen: () => void }) {
  const name = emailThreadName(thread);
  const timestamp = thread.lastMessageAt;
  const time = timestamp && Date.now() - timestamp < 86_400_000 ? formatTime(timestamp) : timestamp ? dateLabel(timestamp) : "";
  const waiting = emailWaitingOnCustomer(thread, inboxEmail);
  return <div className="bb-emails-row" role="button" tabIndex={0} onClick={onOpen} onKeyDown={(event) => { if (event.key === "Enter") onOpen(); }}>
    <span className="bb-emails-avatar" aria-hidden="true">{emailInitials(name)}</span>
    <div className="bb-emails-content">
      <div>{thread.isUnread ? <span className="bb-emails-dot" aria-label="Unread" /> : null}<strong>{name}</strong> {thread.senderEmail && thread.senderEmail !== name ? <span className="bb-emails-muted">{thread.senderEmail}</span> : null}</div>
      <div className="bb-emails-subject">{emailThreadSubject(thread.subject)}</div>
      <div className="bb-emails-preview">{thread.snippet?.trim() || "No email preview available."}</div>
      <div className="bb-emails-tags">
        <span className="bb-emails-tag">{waiting ? "Sent · waiting on customer" : "Needs reply"}</span>
        {thread.isUnread ? <span className="bb-emails-tag">Unread</span> : null}
        <span className="bb-emails-tag">{thread.messageCount} message{thread.messageCount === 1 ? "" : "s"}</span>
      </div>
    </div>
    <span className="bb-emails-time">{time}</span>
  </div>;
}

function BaseboardEmailsPage() {
  const utils = trpc.useUtils();
  const { data: agentMe } = trpc.agents.me.useQuery(undefined, { retry: false, staleTime: 5 * 60_000 });
  const isAuthenticated = Boolean(agentMe);
  // Same request and refresh as Command Chat's Email list.
  const inbox = trpc.opsChat.listEmailInboxThreads.useQuery(undefined, { enabled: isAuthenticated, staleTime: 30_000, refetchOnWindowFocus: false, refetchInterval: 15_000, ...ownRequest });
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<EmailFilter>("All");
  const [shownCount, setShownCount] = useState(EMAILS_PAGE_SIZE);
  const [openThreadId, setOpenThreadId] = useState<string | null>(null);

  // Live updates (the same event Command Chat listens to for email).
  useOpsStream({
    onGmailNewMessages: () => {
      void utils.opsChat.listEmailInboxThreads.invalidate();
      if (openThreadId) {
        void utils.gmail.getThread.invalidate({ threadId: openThreadId });
        void utils.opsChat.getEmailDraftByThreadId.invalidate({ threadId: openThreadId });
      }
    },
  }, { enabled: isAuthenticated, label: "BaseboardEmails" });

  useEffect(() => {
    if (!openThreadId) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpenThreadId(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openThreadId]);
  useEffect(() => { setShownCount(EMAILS_PAGE_SIZE); }, [query, filter]);

  const inboxEmail = inbox.data?.inboxEmail?.toLowerCase() ?? "";
  // Newest first, as in Command Chat.
  const threads = useMemo(() => [...((inbox.data?.threads ?? []) as EmailThread[])].sort((left, right) => right.lastMessageAt - left.lastMessageAt), [inbox.data?.threads]);
  const term = query.trim().toLowerCase();
  // Same search fields as Command Chat: name, email address, subject and preview.
  const visible = threads.filter((thread) => emailFilterMatches(thread, filter, inboxEmail)
    && (!term || [emailThreadName(thread), thread.senderEmail, thread.subject, thread.snippet].some((value) => value?.toLowerCase().includes(term))));
  const shown = visible.slice(0, shownCount);
  const counts = {
    "Needs reply": threads.filter((thread) => emailFilterMatches(thread, "Needs reply", inboxEmail)).length,
    Unread: threads.filter((thread) => thread.isUnread).length,
  };
  const FILTERS: EmailFilter[] = ["All", "Needs reply", "Sent", "Unread"];

  return <BbShell active="emails">
    <section className="bb-emails">
      <div className="bb-emails-heading">
        <div><h1>Emails</h1><div className="bb-emails-muted">All business email conversations</div></div>
      </div>
      <div className="bb-emails-controls">
        <input type="search" placeholder="Search emails…" aria-label="Search emails" value={query} onChange={(event) => setQuery(event.target.value)} />
      </div>
      <div className="bb-emails-filters" role="group" aria-label="Filter emails">
        {FILTERS.map((value) => <button type="button" key={value} className={value === filter ? "bb-emails-on" : undefined} aria-pressed={value === filter} onClick={() => setFilter(value)}>
          {value}{value === "Needs reply" || value === "Unread" ? ` · ${counts[value]}` : ""}
        </button>)}
      </div>
      {!isAuthenticated ? <p className="bb-emails-muted">Sign in to see emails. <a href="/admin/command-chat">Open Command Chat to sign in</a>.</p>
        : inbox.isLoading ? <BbLoadingRows label="Loading email conversations…" />
        : inbox.isError ? <p className="bb-emails-muted" role="alert">Emails could not be loaded. <button type="button" className="bb-emails-btn" onClick={() => void inbox.refetch()}>Try again</button></p>
        : <>
          <div className="bb-emails-rows">
            {shown.map((thread) => <EmailRow key={thread.threadId} thread={thread} inboxEmail={inboxEmail} onOpen={() => setOpenThreadId(thread.threadId)} />)}
            {!shown.length ? <div className="bb-emails-empty">{term ? "No email threads match your search." : threads.length ? "No emails match this view." : "No active email conversations."}</div> : null}
          </div>
          {visible.length > EMAILS_PAGE_SIZE ? <div className="bb-emails-more">
            <span className="bb-emails-muted">Showing {shown.length.toLocaleString()} of {visible.length.toLocaleString()} emails</span>
            {shown.length < visible.length ? <button type="button" className="bb-emails-btn" onClick={() => setShownCount((count) => count + EMAILS_PAGE_SIZE)}>Show {Math.min(EMAILS_PAGE_SIZE, visible.length - shown.length)} more</button> : null}
          </div> : null}
        </>}
    </section>
    {openThreadId ? <div className="bb-emails-backdrop" role="presentation" onMouseDown={() => setOpenThreadId(null)}>
      {/* ccc-live-email-workspace-modal keeps Command Chat's layout rules (and its scroll-to-latest after "View message"). */}
      <section className="ccc-live-email-workspace-modal bb-emails-drawer" role="dialog" aria-modal="true" aria-label="Email conversation" onMouseDown={(event) => event.stopPropagation()}>
        <CommandChatEmailDetail key={openThreadId} initialThreadId={openThreadId} onCloseDetail={() => setOpenThreadId(null)} detailOnly />
      </section>
    </div> : null}
  </BbShell>;
}

export default function BaseboardEmails() {
  return <BaseboardEmailsPage />;
}
