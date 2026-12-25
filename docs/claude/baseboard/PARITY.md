# Baseboard pages — no lost functions (parity checklist)

Owner rule (2026-12-17): *"Make this your mission that all functionality is maintained as we build these pages …
we should not regress in functionality. Make this a check for each page."*

Every Baseboard page must keep **every function of the screen it replaces**. Where Command chat already shows the
same kind of conversation or record, the page must also have Command chat's functions, or list them below as
"not yet" so the owner can see what is still missing.

Every page gets:
1. A checklist here: each function, where it came from, and its status.
2. A test, `server/baseboard<Page>Parity.test.ts`. It fails if a function marked "Kept" or "Added" disappears from the page.
3. A check that the page still makes every server call the old page made. Any extra call must be one that Command chat already makes.

Status words:
- **Kept**: was on the old page and is still on the new one.
- **Added**: came from Command chat.
- **Not yet**: exists in Command chat but is not on the new page yet.

---

## MIB Command board (`/admin/boards/mib-command`)

**Replaces:** the middle of Command Chat (`/admin/command-chat`, `CommandChatExactLive.tsx`): the #mib-command channel.
The sidebar's **Command Chat** board (renamed from mib-command by the owner, 2026-12-18) opens this page. Command Chat itself is unchanged and still works.
**How:** the board is Command Chat itself, shown in the Baseboard board layout (`CommandChatExactLive` with
`layout="board"`). The header numbers, tools, team faces, pins, search, the message feed with every card, the quick
actions, the typing box, threads, private messages and every pop-up are the same pieces of code Command Chat renders,
so they save and behave exactly the same. Only the arrangement and the look change (`baseboard-board.css`, light).
**Data:** exactly Command Chat's lookups and actions; the board adds none.
**Tests:**
- `server/baseboardBoardParity.test.ts`
- `server/baseboardBoard.test.ts`: route, sidebar link, people line, styles kept inside the board.

In this section "Kept" means: in the middle of Command Chat and still on the board. "Added" means it came from
Command Chat's right-hand panel, or is new on the board.

| Function | Status |
|---|---|
| Message feed with every card type (team messages, call cards, payment declined, Launch27 changes, customer reply confirmations, system alerts, Claude customer tasks, booking announcements, team SMS items) | Kept |
| Call cards on the board in the prototype's plain style: caller, number, outcome, call type, date, time, length, summary, the recording (plain player) and "View transcript" (loaded when opened). Command Chat keeps its own call card | Kept |
| Task cards on the board in the light look: finished-task rows ("Done by …") and Instinct cards as single white cards, each still opening the task popup | Kept |
| Every card in the board feed arrives as a message (photo, name, time, one line) with one clean card underneath: Maya delivers calls and customer tasks (the Sales AI announces a booking the AI made), Mabel declined payments, Felix Launch27 changes, notices and confirmation replies (with the customer, cleaning and reply); team members (team texts) appear as themselves. Every button stays: Claim, Take over, Mark done, Open task, View conversation, Retry, Card link, Move/Cancel visit, Got it, recording and transcript; confirmation replies and escalations add Text, Call and Customer profile (the Open Confirmation Calls link was removed at the owner's request, 2026-12-18). Command Chat keeps its own cards. Email requests use the prototype's email card (mail tile, From / Subject, message in a grey box, buttons on the right) | Kept |
| On each message: react, reply with quote, start or open a thread, pin, edit and delete | Kept |
| Thread pane: read and reply in a thread, react, edit and delete replies | Kept |
| Private message pane (opens from search results and desktop alerts) | Kept |
| Typing box: mentions, photos and files, reply-to quote, send | Kept |
| Quick actions: away status, start new SMS, open issue, set reminder, pin a note, announce booking, broadcast | Kept |
| Team faces with presence, and each person's performance (today, this week, this month) | Kept |
| Top bar: search team chat (now a row in the one search bar, owner 2026-12-22), AI Calls, team availability | Kept |
| Pinned notes bar and search results | Kept |
| Unread line, jump to unread, new-message button, who is typing, seen by | Kept |
| Pop-ups: SMS conversation, lead details, email, all threads, photo viewer, super alert, lead booking amount, issue / reminder / pin / booking forms, issue engine, Madison, notices | Kept |
| Claude customer tasks: task cards in the feed open the light task popup; the task list is the Tasks page (left menu, with the open count on the top bar) | Kept |
| Tasks panel beside the board (owner-approved 2026-12-19): the top-bar Tasks button opens Open / Mine / Done with the same Claim, Take over and Open text; Looks good closes an AI-handled task in one click and Mark done shows only the small completion box (owner, 2026-12-19) | Added |
| Board pill: Command Chat (was #mib-command) with how many people and how many are online | Added |

### Taken off the board at the owner's request (2026-12-18: "let's fix the header ... I want it cleaner")

Still on Command Chat, unchanged. On the board the numbers row is hidden (Threads count with the all-threads list,
bookings today with its list, revenue today, Issues with the issue engine, next unread mention; mentions are in the
bell), as are the desktop-alerts on/off switch (alerts keep their setting from Command Chat), the Alerts (service
alerts) button and the Tasks tab (owner, 2026-12-18: "remove the brown alerts button", "remove the tasks from the
boards", "remove issues icon"). Since 2026-12-25 the board also stops loading open issues, today's bookings and the email list, which only that hidden row and the old left-hand list used. New issues can still be opened from the board's "+" menu. AI Calls and team
availability moved to the top bar, whose search icon opens the board's message search instead of the customer
search. Team members without a photo are not shown in the faces row (the people count still includes them).
"Conversation" stays as a subdued label on the left.

### Not on the board (still on Command Chat and the other Baseboard pages)

Command Chat's left column (SMS, email and private-message lists) and its right-hand Leads list are not part of the
board: the Inbox, Emails and Leads pages and the sidebar cover them, and Command Chat still has them. The sidebar's
"Direct messages" list and the other boards (urgent, dispatch-today, general, team-updates) are still the prototype's
samples; the other boards open Command Chat.

## Leads (`/admin/leads-board`)

**Replaces:** the Leads column on the right of Command chat (`LeadQueue`, `LeadDetailPanel` and the booking-amount
pop-up in `CommandChatExactLive.tsx`). The owner chose this column as the source of the functions (2026-12-17). The
sidebar's Leads link now opens this page. Command chat's Leads column and the old Leads CRM page (`/admin/leads`) are
unchanged and still work.
**Reused unchanged from Command chat:** the follow-up strip, the Lost "Undo" bar, the calls list (`LeadFollowUp.tsx`),
the call notes (`LeadCallNotes.tsx`) and the text conversation panel (`SmsConversationDrawer`). They save exactly as in
Command chat. The text conversation panel is the same Command chat panel in the light Baseboard look of the Inbox conversation (client/src/baseboard/baseboard-leads-text.css).
**Tests:**
- `server/baseboardLeadsParity.test.ts`
- `server/baseboardLeads.test.ts`: route, sidebar link, same server calls, nothing else changes data.

In this section "Kept" means: in Command chat's Leads column and still on the new page.

### From Command chat's Leads column

| Function | Status |
|---|---|
| Lead list: quote forms, Thumbtack and found leads, newest first | Kept |
| Lost leads leave the list; Bark leads without a real phone stay hidden | Kept |
| Booked status and who booked it | Kept |
| Calls, follow-ups and next call for every lead, refreshed every 30 seconds | Kept |
| "Needs you now" and "Coming up" | Kept |
| Badges: Replied, Called us, Follow-up due, Callback due, Call due, New | Kept |
| Blinking tabs for new leads and for leads that newly need you | Kept |
| Notice when a lead replies, calls in, or a follow-up or callback comes due | Kept |
| Status (New, Texted, Replied, Booked), received and called times | Kept |
| Phone, service, location, details and price | Kept |
| Claim and Unclaim, including Thumbtack and found leads | Kept |
| Book (asks for the amount and announces it in Command chat) and Unbook | Kept |
| Call through the office | Kept |
| Text: the same text conversation, with the Claude first-text draft for Thumbtack leads | Kept |
| Call notes | Kept |
| Log call, Follow up / Change / Done, Lost with a reason, call dots, last call, automatic texts, Offer sent | Kept |
| Undo after Lost | Kept |
| Lead details: Thumbtack fields, request, proposed times, payload references | Kept |
| Calls and follow-up history | Kept |
| Copy phone | Kept |
| Open CRM link | Kept |
| Live updates | Kept |
| New-lead alert sound (still plays in Command chat) | Not yet |

### Prototype items with no real function behind them (not built)

These are in the prototype's Leads page but LeadFlow has nothing that does them yet, so they are left out rather
than shown as fake buttons: "First response" and "Converted" tiles, the Email button, the "Quote amount" box, the
Owner picker, "Pause AI", "Take over", "Reschedule" and the "Conversation update" box. The four tiles show real
numbers instead (Needs you now, Active leads, Coming up, Booked).

---

## Inbox (`/admin/sms`)

**Replaces:** `client/src/pages/SmsExactLive.tsx`. It is still in the repo for rollback.
**Also mirrors:** the text conversation panel in Command chat (`SmsConversationDrawer` in `CommandChatExactLive.tsx`).
**Tests:**
- `server/baseboardInboxParity.test.ts`
- `server/baseboardInbox.test.ts`: same server calls, same conversation rules.

### From the old SMS page

| Function | Status |
|---|---|
| Conversation list with live updates (newest 50 first, Load more, search over every conversation, opens instantly from a saved copy, 30-second backup refresh) | Kept |
| Customer names looked up from phone numbers | Kept |
| Search and filters, including Resolved | Kept |
| "Last agent" on each row | Kept |
| Quo outgoing-text sync when a conversation opens | Kept |
| Full text history, with photos (viewer) and videos | Kept |
| AI call cards, with recording, summary and transcript | Kept |
| Suggested reply: streamed, with backup, plus Insert and Regenerate | Kept |
| Send a reply from the line the customer last texted | Kept |
| Internal notes | Kept |
| Resolve | Kept |
| Customer details and team details | Kept |
| Payment link, quote and agreement missions | Kept |
| Conversation actions (client and team panels) | Kept |
| New message, including the AI first message | Kept |
| World-class reply, FAQ, saved responses, objections and emoji | Kept |
| Customer profile link | Kept |

### From Command chat's text conversation panel

| Function | Status |
|---|---|
| What Instinct knows (customer card) | Added |
| Instinct pause switch ("Pause AI") | Added |
| Get Claude draft: Use reply and Discard, same safety checks | Added |
| A sent "Use reply" text is saved as a reviewed Claude draft | Added |
| Sender line: "Name · Claude draft" and "Claude AI · Automatic" | Added |
| AI summary line | Added |
| Text history states: "Loading…" and "could not be loaded" | Added |
| Today's live visit status in the header (on the way, arrived, ETA) | Not yet |
| Tasks shown inside the thread, next to the text they came from | Not yet |
| "$ Create quote with AI" (quote assistant) | Not yet |
| Team member "Today's schedule" card | Not yet |

---

## Calls (`/admin/calls-board`)

**Replaces:** the AI call cards in Command chat's feed (`IncomingCallHandoffCard` in `CommandChatExactLive.tsx`). The
owner chose these cards as the source of the functions (2026-12-17). The sidebar's Calls link now opens this page.
Command chat's call cards and the old All Calls page (`/admin/calls`) are unchanged and still work.
**Data:** the same call list Command chat reads for its call cards (`voice.listCalls`, transcripts left out), 50 calls
at a time with "Load more", and the same on-demand transcript call (`voice.getCallTranscript`). The page only reads:
it never calls anyone, sends a text or changes a record.
**Tests:**
- `server/baseboardCallsParity.test.ts`
- `server/baseboardCalls.test.ts`: route, sidebar link, same server calls, read only, paging.

In this section "Kept" means: on Command chat's call cards and still on the new page.

### From Command chat's call cards

| Function | Status |
|---|---|
| Caller name and phone number | Kept |
| Call outcome | Kept |
| Call type (Booking request, Quote request, Cancellation, Callback, Voicemail, Call summary) | Kept |
| Call length, date and time | Kept |
| Play the call recording | Kept |
| Recording available / No recording stored | Kept |
| Call summary | Kept |
| Transcript, loaded only when opened | Kept |
| New calls appear within 30 seconds | Kept |
| Name Madison wrote on the card for callers with no linked customer | Not yet |
| Caller picture and waveform drawing (the page uses the prototype's layout and a standard player instead) | Not yet |

### Prototype items with no real function behind them (not built)

LeadFlow records only Madison's inbound calls, so the prototype's Inbound and Outbound counts and filters are left out.
The board filter, the AI employee picture and the "SMS conversation" and board buttons are also left out. The filters
are the real call outcomes, and the tiles show real numbers (total calls, last 30 days, booked, average length).

## Emails (`/admin/emails-board`)

**Replaces:** the Email list in Command chat's left column and the email panel it opens (`EmailInboxRow` and
`ExactEmailWorkspaceOverlay` in `CommandChatExactLive.tsx`; the panel is `CommandChatEmailDetail.tsx` in its Command
chat mode). The owner chose these as the source of the functions (2026-12-17). The sidebar's Emails link now opens
this page. Command chat's email list and panel and the old Emails page (`/admin/emails`) are unchanged and still work.
**Data:** the same email list Command chat reads (`opsChat.listEmailInboxThreads`, refreshed every 15 seconds and on
the live "new Gmail messages" event), shown 50 at a time. Opening an email shows Command chat's own email panel, so
reading, Madison's draft, replying and resolving use exactly the same code; only its colours change.
**Tests:**
- `server/baseboardEmailsParity.test.ts`
- `server/baseboardEmails.test.ts`: route, sidebar link, same list request, filters, paging, styles kept inside Baseboard.

In this section "Kept" means: in Command chat's email list or panel and still on the new page.

### From Command chat's email list and email panel

| Function | Status |
|---|---|
| Sender name, newest email first | Kept |
| Subject and preview | Kept |
| Unread marker | Kept |
| Time of the latest email | Kept |
| Search by name, email address, subject and preview | Kept |
| New emails appear by themselves (15-second refresh and live Gmail update) | Kept |
| Whole email thread, received and sent, with who sent each reply | Kept |
| Madison's drafted reply: Insert Draft or dismiss | Kept |
| Write and send a reply (Cmd/Ctrl+Enter also sends) | Kept |
| Resolve the thread | Kept |
| Contact and booking context | Kept |
| "Email sent" confirmation with View message | Kept |
| Close the email (✕, Escape or clicking outside) | Kept |
| The panel's "Back to Command Chat" button closes the panel; its wording still says Command Chat | Not yet |

### Prototype items with no real function behind them (not built)

Command chat cannot write a brand-new email (its "+ New" button is switched off), so the prototype's Compose button is
left out. Every email in this list already has a Madison draft, so a "Drafts" filter would show the same list as All;
it is left out. LeadFlow has no board per email, so the board filter and board tags are left out, and Command chat
does not show attachments, so attachment links are left out. The filters are real: All, Needs reply, Sent (waiting on
the customer) and Unread, using the email workspace's existing rule for who sent the latest email.

## Schedule (`/admin/schedule-board`)

**Replaces:** the live Schedule page (`/admin/schedule`, `LeadflowScheduleCRMExactLive.tsx`) and the live Day Board
(`/admin/day-board`, `DayBoardExactLive.tsx`), as the prototype's two tabs "Schedule" and "Day Board". The sidebar's
Schedule link now opens this page. Both old pages are unchanged and still work.
**Data:** the same requests as the old pages (`leadflowSchedule.getSchedule`, `getJobLocks`, `analyzeSchedule`,
`suggestSlots`, `leadflowScheduleCalls.getDayIssues`, the smart-card lookups, `leadflowJobs.dayBoard` and
`dayBoardUnreadReplies`). The customer drawer, team manager, calls panel, raise-issue dialog, route map, smart cards,
Day Board timeline and Day Board drawer are the old pages' own components, so every action runs the same code; only
the layout and colours change. The map uses light colours here; the old page keeps its night map.
**Tests:**
- `server/baseboardScheduleParity.test.ts`
- `server/baseboardSchedule.test.ts`: route, sidebar link, tabs, Day Board filters, styles kept inside Baseboard.

In this section "Kept" means: on the old Schedule page or the old Day Board and still on the new page. "Added" means
new on this page.

### From the Schedule page (`/admin/schedule`)

| Function | Status |
|---|---|
| Jobs for the day grouped by team, in time order, plus the Unassigned list | Kept |
| Previous day, next day and pick a date | Kept |
| Job and team count for the day | Kept |
| Route filters All, New, Recurring and Move In/Out with counts | Kept |
| Smart cards: coloured edge, tags and quick look | Kept |
| Spotlight filters and the regulars-overdue list | Kept |
| Team header: off-today note, time-conflict and at-risk badges, drive time | Kept |
| Job card: customer, service, address, time, kind, requested team, time conflict, drive time, lock | Kept |
| Route map with team routes; clicking a pin opens the customer | Kept |
| Customer drawer: profile, this job, notes and checklist, AI memory, last jobs, calls and messages | Kept |
| Assign, change or override the team from the customer drawer | Kept |
| Raise issue (AI call) from the customer drawer | Kept |
| Teams: add a team, archive or restore it (also from a team's name) | Kept |
| Calls panel with the day's issue count | Kept |
| Optimize routes and Re-optimize | Kept |
| Reset, Rerun Distances and Lock All | Kept |
| Analyze: schedule analysis and its issues | Kept |
| Find best slot for an address | Kept |
| Weekly team schedule (available or off today) | Kept |
| The schedule refreshes by itself when a job changes | Kept |
| Team filter (show one team or Unassigned) | Added |
| Links to the other Field Management tabs (Control Tower, Job Log, Workflow, AI Concierge) | Not yet |

### From the Day Board (`/admin/day-board`)

| Function | Status |
|---|---|
| Timeline by team from 7 AM to 9 PM with the Now line and live status colours | Kept |
| Five-day date row and date picker | Kept |
| Counts: Total, Active, Issues, Done and SMS failed | Kept |
| SMS health bar on each job and the SMS activity strip | Kept |
| Unread customer replies: dot on the job, sound and notice | Kept |
| Test sound | Kept |
| Job drawer: status, start, duration, team, service, SMS steps, ETA and issue note | Kept |
| Job drawer Timeline of texts and calls | Kept |
| Job drawer Messages: read and send a text to the customer | Kept |
| Removed from Schedule list (cancelled and rescheduled), each one opens | Kept |
| Refreshes every minute | Kept |
| Close the drawer (✕, Escape or clicking outside) | Kept |
| Status and team filters (the old buttons did nothing) | Added |
| Links to Team availability and Workflow, and the Field Management button | Not yet |

### Prototype items with no real function behind them (not built)

The prototype's "+ New booking" button on the Day Board and its "One-time" route filter are left out: the schedule has
no booking form of its own (bookings are made in Bookings), and it has no one-time count (its filters are New,
Recurring and Move In/Out). The prototype's sample map and sample portraits are replaced by the real route map and
the real customer drawer. The customer drawer's "Text customer" button does nothing on the old page either (texts are
sent from Inbox); it is kept exactly as it was.

## Bookings (`/admin/bookings-board`)

**Replaces:** the live Bookings page (`/admin/bookings`, `BookingsCRMExactLive.tsx`). The sidebar's Bookings link now
opens this page. The old page is unchanged and still works.
**Data:** the same `NativeBookingsWorkspace` as the old page (`bookings.list`, `bookings.dayAppointments`,
`bookings.teams`, `bookingFunnel.list`, `bookings.staffRequests`, `leadflowJobs.list`, `leadflowJobs.importStatus`,
and the drawer's own lookups). The list rows, search, date picker, filters menu, Cancelled panel, booking drawer and
every popup (cancel, reinstate, book again, reclean, photos) are the old page's own components with the same
settings, so every action runs the same code; only the layout and colours change.
**Tests:**
- `server/baseboardBookingsParity.test.ts`
- `server/baseboardBookings.test.ts`: route, sidebar link, page permission, helper rules, styles kept inside Baseboard.

In this section "Kept" means: on the old Bookings page and still on the new page. "Added" means new on this page.

| Function | Status |
|---|---|
| New booking button (opens the internal booking form) | Kept |
| Refresh team & card details from Launch27 | Kept |
| Import next 30 days (off once the first import is done) | Kept |
| Tabs Bookings, Leads, Quotes and Cancelled | Kept |
| Cancel selected booking | Kept |
| Cancelled list: open a booking or reinstate it | Kept |
| Day buttons around the selected date and the month calendar | Kept |
| Counts: bookings, teams assigned, cards on file, revenue | Kept |
| Search all bookings (book again and reclean from a result) | Kept |
| Status filters All, Confirmed, Needs attention and Completed | Kept |
| Filters menu: show skipped and cancelled appointments | Kept |
| Import and refresh notices and errors | Kept |
| Loading, error and empty list states | Kept |
| Booking rows: time or arrival window, status dot, customer, address, service, home, frequency, source, team, payment, total | Kept |
| Booking drawer: Overview, Appointments, Payments, Notes, Field management and Activity | Kept |
| Drawer actions: reschedule, edit price, edit details, extras, frequency, team, Save changes | Kept |
| Drawer actions: book again, reclean, move to LeadFlow, skip or unassign a visit, reinstate, cancel booking | Kept |
| Payments: card link, pre-authorize and charge each appointment, team payout | Kept |
| Before and after photos open full size | Kept |
| Cancel, reinstate and book again popups | Kept |
| The list refreshes by itself when a booking changes | Kept |
| Previous day and next day arrows | Added |
| Today button | Added |
| Count of rows shown under the list | Added |

### Removed at the owner's request (2026-12-23)

- The "Sync <day>" button (sync the selected day with Launch27), on this page, the old Booking CRM page and the
  bookings workspace. A day sync was followed by a database outage. The server action (`leadflowJobs.syncDate`)
  is unchanged, and nothing runs it on a timer.

### Not built

The old page's left menu only showed pictures of links and did nothing; the Baseboard sidebar replaces it. The old
page also contained a "New booking" pop-up and a "New quote" pop-up that could never be opened (nothing set them to
open); New booking still opens the internal booking form, exactly as before.

## Payroll (`/admin/payroll-board`)

**Replaces:** the live Payroll Summary (`/admin/payroll-summary-live`, `PayrollSummaryExactLive.tsx`). The sidebar's
Payroll link now opens this page. The old page, and the classic `/admin/payroll-summary`, are unchanged and still work.
**Data:** the same two read-only lookups as the old page (`leadflowJobs.getPayrollSummary` and
`leadflowJobs.getPayrollTeamDetail`). The week maths, money format, CSV files and workbook are the old page's own
functions (exported from `PayrollSummaryExactLive.tsx`), so the figures and downloads are identical. Nothing on this page
writes data.
**Tests:**
- `server/baseboardPayrollParity.test.ts`
- `server/baseboardPayroll.test.ts`: route, sidebar link, totals and search rules, styles kept inside Baseboard.

In this section "Kept" means: on the old Payroll Summary and still on the new page. "Added" means new on this page.

| Function | Status |
|---|---|
| Back to Team Pay | Kept |
| Previous and next pay week, with the week's dates | Kept |
| Summary CSV download | Kept |
| Download workbook (summary plus one tab per team) | Kept |
| LeadFlow-only payroll source line | Kept |
| Totals: job amount, 13% ops cost, net amount, base pay, payroll adjustments, final payroll and job count | Kept |
| Team table: jobs, job amount, 13% ops, net amount, payout %, base pay, payroll adj., final pay, with a total row | Kept |
| Open a team's detail by click or keyboard (Enter or Space) | Kept |
| Loading, error and empty states | Kept |
| Total LeadFlow payout this period | Kept |
| Team detail: each job's date, time, customer, service and every pay figure, with totals | Kept |
| Team detail: check that the jobs add up to the summary row | Kept |
| Team detail: Detail CSV download | Kept |
| Close the team detail (Back to summary, ✕, Escape or clicking outside) | Kept |
| This week button | Added |
| Search teams | Added |

### Not built

The prototype's "Approve reviewed payroll", "Approve payout", "Save adjustment" and "Record payment" buttons and its
Needs review / Approved / Paid tabs were demo-only: LeadFlow has no payroll approval or payment records behind them, and
building them would need new database tables. Payroll adjustments stay where they are made today (the final-payout
ledger), and this page shows them.

## Invoices (`/admin/invoices-board`)

**Replaces:** the invoice workspace the sidebar used to open (`/admin/invoices/collect`, `InvoiceCollection.tsx` and
`components/invoices/ExistingInvoicePanel.tsx`). The sidebar's Invoices link now opens this page. The old workspace and
the invoice templates page (`/admin/invoices`) are unchanged and still work at their addresses.
**Data:** the same payable-invoice API (`/api/payable-invoices/admin/*`) with the same request bodies. The list and the
invoice popup use the saved-invoice calls (`existing/search`, `existing/:id`, `existing/:id/mark-paid`). The
**Group invoice** popup is the old "One invoice. Every service date." builder (`lookup`, `mark-paid`, `issue`,
`:id/send`), so it creates the same customer page where the customer pays one date, several dates or all of them in one
Stripe checkout. The saved-invoice helpers are imported from `ExistingInvoicePanel.tsx`. The builder's money, date and
request helpers are word-for-word copies in `baseboard/invoiceApi.ts`, because `InvoiceCollection.tsx` is frozen by its own
tests (`payableInvoiceExistingUi.test.ts`); the parity test fails if a copy stops matching the original.
**New on the server (read-only):** `POST /admin/clients/search` finds clients by name in LeadFlow jobs and bookings and
returns each client's phone and email, which then go through the unchanged `lookup` step. Admin login and the same-site
check apply, as for every other invoice action. `POST /admin/board/details` returns, for up to 50 invoices the list is
showing, the day each was issued (Eastern time) and its service name; it is one SELECT. No database changes.
**Tests:**
- `server/baseboardInvoicesParity.test.ts`
- `server/baseboardInvoices.test.ts`: route, sidebar link, status/tab/number-card rules, date shortcuts, the name search
  (grouping, read-only SQL, admin and same-site checks), styles kept inside Baseboard.

In this section "Kept" means: on the old invoice workspace and still on the new page. "Added" means new on this page.

| Function | Status |
|---|---|
| Find saved invoices by invoice number, client name, phone or email (blank shows recent) | Kept |
| Load more invoices | Kept |
| Open a saved invoice: lines, service period, due date, totals and status | Kept |
| Saved invoice: mark fully unpaid lines as already paid, with confirmation | Kept |
| Saved invoice: read-only notes for paid, void, under review or checkout in progress | Kept |
| Saved invoice: refresh, open customer page and copy invoice link | Kept |
| New invoice: find the client's bookings by phone or email and a from–to service-date period | Kept |
| New invoice: review service dates (paid, unpaid and needs-review reasons) | Kept |
| New invoice: mark services already paid before invoicing, with confirmation | Kept |
| New invoice: totals, payment due date and the secure-payments check | Kept |
| New invoice: create the invoice page (customer pays one date or all dates through Stripe) | Kept |
| New invoice: open customer page, copy invoice link and download PDF | Kept |
| New invoice: send the invoice to the verified billing email, with confirmation | Kept |
| Group invoice popup: find the client by name, then choose the dates as a separate step | Added |
| Date shortcuts: this month, last month, last 3 months | Added |
| Number cards: outstanding, overdue, paid and under review | Added |
| Status tabs and instant search box | Added |
| Saved invoice: download PDF | Added |
| Invoice list in the prototype's columns: invoice, customer with service, issued, due date, status, amount | Added |

### Removed at the owner's request (2026-12-18)

- The "Invoice templates" button. The templates page itself is unchanged at `/admin/invoices`.
- The footer line "Numbers above cover the invoices shown." with its "Classic invoice builder" link. The classic
  builder is unchanged at `/admin/invoices/collect` and stays in the workspace menu ("Invoices").

### Not built

The prototype's "Save draft", "Void", "Mark paid" (for a whole invoice) and "Send reminder" buttons were demo-only.
LeadFlow invoices have no draft or void step and no reminder email, and adding them would change customer
communications or need new database fields, so they are not built. Paid lines are recorded with the existing
"already paid" step above.

### Added later: repeat invoices and reminders (owner-approved 2026-12-25)

After "Search all" with a name, email, phone or invoice number, a "Repeat invoices & reminders" panel shows that
person's invoices (number, dates, amount, paid, balance, Paid / Open / Overdue / Part paid, when it was emailed, its
reminders, with Turn on / Stop reminders) and their weekly invoice set-ups (with Pause, Resume and Stop). It uses the
`invoiceSchedule` tRPC router (server/invoiceScheduleRouter.ts; admins only, like the rest of this page). Set-ups are
made by an AI teammate on a board and confirmed there; a morning job (8:07 AM New York) sends the weekly invoices and
the reminder emails (every 3 days once past due, until paid). Everything above on this page is unchanged.

---

## Utility bar (top right of every Baseboard page)

**Changed (owner, 2026-12-18):** the prototype's four buttons. Customers opens the new Customers page. Tasks opens the new
Tasks page and shows the number of open tasks. Search opens the prototype's white side panel. The bell opens the
prototype's Notifications popover.
**Tests:** `server/baseboardUtility.test.ts`, `server/baseboardMetrics.test.ts` (calls the shell makes).

| Function | Status |
|---|---|
| Customer search (same `opsChat.searchCustomers` lookup), now in the Search side panel | Kept |
| Search lists the boards by name | Added |
| Notifications: @mentions, unread thread replies and unread private messages (Command Chat's own rules and read markers) | Added |
| Notifications: All / Unread / Mentions, and Mark all read (mentions "last seen" + `opsChat.markAllActiveThreadsRead`) | Added |
| Tasks button with the real open-task count | Added |

The old bell (`NotificationBell`) never loaded anything on Baseboard: its feed was switched off. Nothing is lost by
replacing it. The MIB Command board's own search button keeps searching team chat messages and jumping to them; it now
opens in the same white side panel.

## Tasks (`/admin/tasks`)

**Compared with:** Command Chat's Tasks tab (`ClaudeCustomerTasksQueue`). That tab is unchanged.
**Data:** the same task list (`claudeCustomerTasks.list` through `ClaudeCustomerTasksProvider`) and the same shared
booking-change lookup (`claudeCustomerTasks.bookingActionVersions`). Every action runs in the existing task popup.
**Tests:** `server/baseboardTasksParity.test.ts`, `server/baseboardUtility.test.ts`.

| Function | Status |
|---|---|
| The same task list as Command Chat's Tasks tab | Kept |
| Open / Mine / Done views (as status filters plus "Only mine") | Kept |
| Refresh, and the "could not be refreshed" message | Kept |
| Open a task in the task popup: Claim, Take over, Mark done | Kept |
| Booking changes: approve, edit or dismiss in the popup | Kept |
| Open the customer's conversation from a task | Kept |
| Loading and empty messages | Kept |
| Approvals tab: tasks with a booking change waiting for staff | Added |
| Date and type (SMS / Phone call / AI call / Email) filters, and the four counts | Added |

### Look of the task popup (owner, 2026-12-18: "Restyle task popup")
On every Baseboard page (this page, the MIB Command board and the others) the task popup and its confirm dialogs
(Mark done, full call, the booking editor and Book again inside it) use the light Baseboard colours. It is the same
popup with the same buttons; only colours change (`client/src/components/task-popup-light.css`, generated from the
popup's own CSS files). Command Chat's popup keeps its dark look. Test: `server/baseboardTaskPopupLight.test.ts`.

## Customers (`/admin/customers`)

**Compared with:** the Customer Profile page (`/admin/customer-profile`, `CustomerProfileExactLive.tsx`). That page is
unchanged and still works.
**Data:** the same four read-only lookups (`leadflowJobs.customerDirectory`, `leadflowJobs.customerConversationSession`,
`leads.getCsConversation`, `leadflowJobs.customerProfile`). Nothing on this page writes data.
**Tests:** `server/baseboardCustomersParity.test.ts`, `server/baseboardUtility.test.ts`.

| Function | Status |
|---|---|
| Search customers by name, phone, email or address | Kept |
| Open a customer's profile | Kept |
| Overview, Bookings, Communication, Payments and My Home tabs | Kept |
| Customer messages and recorded calls, with call playback | Kept |
| Reply draft with the "Continue in the existing SMS workspace" notice (sends nothing) | Kept |
| Link to the SMS workspace (now the Baseboard Inbox) | Kept |
| Loading and error messages | Kept |
| Recurring / One-time filter and the three counts | Added |

### Not built
The prototype's Bookings count, Paid to date, Recorded payments, Edit notes and "Memory & notes" tab have no data
behind them on this page today, so they are not shown. Last service, Team and Upcoming services are shown instead.
