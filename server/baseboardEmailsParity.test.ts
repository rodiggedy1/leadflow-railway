// Baseboard Emails — "no lost functions" check (owner rule, 2026-12-17; see docs/claude/baseboard/PARITY.md).
// Offline, no data. Fails if a function of Command chat's email list or email panel disappears from the new Emails
// page, or if the page's email data drifts from Command chat's (same server call, same refresh, same panel).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const PAGE = read("client/src/pages/BaseboardEmails.tsx");
const CMD = read("client/src/pages/CommandChatExactLive.tsx");
const DETAIL = read("client/src/pages/CommandChatEmailDetail.tsx");
const PARITY = read("docs/claude/baseboard/PARITY.md");
const EMAILS_SECTION = PARITY.slice(PARITY.indexOf("## Emails ("), PARITY.indexOf("## Schedule ("));

const PANEL = "<CommandChatEmailDetail key={openThreadId} initialThreadId={openThreadId} onCloseDetail={() => setOpenThreadId(null)} detailOnly />";

/** Each "Kept" row of the Emails section of PARITY.md and the code that proves it is still there. */
const CHECKLIST: Array<[string, Array<[string, string]>]> = [
  ["Sender name, newest email first", [[PAGE, "emailThreadName(thread)"], [PAGE, ".sort((left, right) => right.lastMessageAt - left.lastMessageAt)"]]],
  ["Subject and preview", [[PAGE, "emailThreadSubject(thread.subject)"], [PAGE, "thread.snippet?.trim() || \"No email preview available.\""]]],
  ["Unread marker", [[PAGE, "thread.isUnread ? <span className=\"bb-emails-dot\""]]],
  ["Time of the latest email", [[PAGE, "Date.now() - timestamp < 86_400_000 ? formatTime(timestamp) : timestamp ? dateLabel(timestamp)"]]],
  ["Search by name, email address, subject and preview", [[PAGE, "[emailThreadName(thread), thread.senderEmail, thread.subject, thread.snippet]"]]],
  ["New emails appear by themselves (15-second refresh and live Gmail update)", [[PAGE, "refetchInterval: 15_000"], [PAGE, "onGmailNewMessages: () => {"], [PAGE, "void utils.opsChat.listEmailInboxThreads.invalidate();"], [PAGE, "void utils.gmail.getThread.invalidate({ threadId: openThreadId });"], [PAGE, "void utils.opsChat.getEmailDraftByThreadId.invalidate({ threadId: openThreadId });"]]],
  ["Whole email thread, received and sent, with who sent each reply", [[PAGE, PANEL], [DETAIL, "trpc.gmail.getThread.useQuery("], [DETAIL, "{outbound ? \"↗ Sent\" : \"✉ Received\"}"], [DETAIL, "message.sentBy?.name?.trim() || \"You\""]]],
  ["Madison's drafted reply: Insert Draft or dismiss", [[PAGE, PANEL], [DETAIL, "Madison drafted a reply"], [DETAIL, "Insert Draft"], [DETAIL, "aria-label=\"Dismiss draft\""]]],
  ["Write and send a reply (Cmd/Ctrl+Enter also sends)", [[PAGE, PANEL], [DETAIL, "trpc.gmail.sendReply.useMutation("], [DETAIL, "Send Reply"], [DETAIL, "(event.metaKey || event.ctrlKey)"]]],
  ["Resolve the thread", [[PAGE, PANEL], [DETAIL, "trpc.gmail.completeThread.useMutation("], [DETAIL, "Resolve thread"]]],
  ["Contact and booking context", [[PAGE, PANEL], [DETAIL, "trpc.gmail.getBookingContext.useQuery("], [DETAIL, "<h3>Booking context</h3>"], [DETAIL, "<h3>Contact</h3>"]]],
  ["\"Email sent\" confirmation with View message", [[PAGE, PANEL], [DETAIL, "Your reply is on its way."], [DETAIL, "View message"]]],
  ["Close the email (✕, Escape or clicking outside)", [[DETAIL, "aria-label=\"Close email conversation\""], [PAGE, "if (event.key === \"Escape\") setOpenThreadId(null);"], [PAGE, "onMouseDown={() => setOpenThreadId(null)}"]]],
];

describe("Baseboard Emails — no lost functions (PARITY.md)", () => {
  it("every Kept function in the checklist is still there", () => {
    for (const [feature, evidence] of CHECKLIST) {
      for (const [source, snippet] of evidence) expect(source, `${feature}: missing ${snippet}`).toContain(snippet);
    }
  });

  it("the checklist file and this test list the same Kept functions", () => {
    const rows = [...EMAILS_SECTION.matchAll(/^\| (.+?) \| (Kept|Added) \|$/gm)].map((m) => m[1]);
    expect(rows).toEqual(CHECKLIST.map(([feature]) => feature));
  });

  it("reads the emails the same way Command chat does and opens Command chat's own panel", () => {
    expect(CMD).toContain("trpc.opsChat.listEmailInboxThreads.useQuery(\n    undefined,\n    { enabled: isAuthenticated && layout !== \"board\", staleTime: 30_000, refetchOnWindowFocus: false, refetchInterval: 15_000, ...ownRequest },");
    expect(PAGE).toContain("trpc.opsChat.listEmailInboxThreads.useQuery(undefined, { enabled: isAuthenticated, staleTime: 30_000, refetchOnWindowFocus: false, refetchInterval: 15_000, ...ownRequest });");
    expect(CMD).toContain("<CommandChatEmailDetail key={threadId} initialThreadId={threadId} onCloseDetail={onClose} detailOnly />");
    expect(PAGE).toContain('import CommandChatEmailDetail from "@/pages/CommandChatEmailDetail";');
    // Inside the same wrapper class, so Command chat's layout and its scroll-to-latest after "View message" still apply.
    expect(PAGE).toContain('className="ccc-live-email-workspace-modal bb-emails-drawer"');
    expect(DETAIL).toContain('document.querySelector<HTMLElement>(".ccc-live-email-workspace-modal .em2-msg-body-scroll-owner")');
    // Command chat's own name and subject rules, not copies.
    expect(PAGE).toContain('import { dateLabel, emailThreadName, emailThreadSubject, formatTime } from "@/pages/CommandChatExactLive";');
    for (const name of ["export function emailThreadName", "export function emailThreadSubject", "export function formatTime", "export function dateLabel"]) {
      expect(CMD, name).toContain(name);
    }
  });
});
