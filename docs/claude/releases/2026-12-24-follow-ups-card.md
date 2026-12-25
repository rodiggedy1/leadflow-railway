# 2026-12-24 — "Follow-ups right now" card (step 1 of the follow-ups plan)

Base: main `74c5c331` (Leads card: lead cost for the day and blended cost per lead).

## The change
Owner approved step 1 of the follow-ups plan: a live card, in the same style as "Leads right now", that shows who is in
the automatic lead follow-ups and what goes out next, and when. **Read only**: it sends, skips, pauses and removes nothing.
Send now / Skip / Pause / Remove are step 2 and need their own approval.

Ask Maya "who's getting follow-ups?" (or similar). She answers with one line, and the card shows under her reply:
- Big numbers: **in follow-ups**, **due today**, **came back (24 hr)**.
- If a follow-up switch is Off or in Preview, a note says so: nothing is sent, and the list shows who *would* be texted.
- Chips: All / Never replied / Went quiet / Follow-up date. "Next:" shows the very next follow-up.
- Columns: **Next hour · Later today · Tomorrow · This week & later · Came back**.
- Tapping a person opens a side panel. It shows why they're here, their plan step by step (sent, skipped, next, later)
  and the next text: Madison's texts word for word, or for the AI follow-ups, "Maya writes this from the conversation
  when it's due". It also has "Open texts" (the existing text drawer).

Where the people come from (the same rules the sending jobs use, so the card agrees with them):
- **Never replied**: Madison's 4 texts (server/leads/leadFollowUpTexts.ts). Leads from the last 9 days, or since the
  switch was turned on.
- **Went quiet**: AI follow-ups 1–3 (server/leads/conversationFollowUps.ts). Conversations from the last 30 days.
- **Follow-up date**: dates saved for staff. These are labelled as staff follow-ups and are not texted.
- **Came back**: people who replied in the last 24 hours after a follow-up text went out. Labelled "Booked" if they booked.
- One line per person: came back first, then a follow-up date, then whichever automatic follow-up goes out first.
- Anyone the rules have stopped (replied, booked, lost, texted STOP, answered a call) is not shown.

Known limits: the Instinct pause is not read for AI follow-ups. A person whose Text 1 is waiting for an unanswered call
is shown under "Later today" with "after an unanswered call".

Files:
- server/leads/followUpBoard.ts (new): the reader. It only sends SELECTs.
- server/leads/leadFollowUpTextJob.ts, server/leads/conversationFollowUpJob.ts: a few helpers made `export` so the card
  can reuse them. No logic change.
- server/leadBoardRouter.ts: `leadBoard.followUps` (read-only query).
- server/maya/tools.ts, chat.ts, pageAccess.ts, doingLabels.ts: Maya's `show_follow_ups` tool. It is read-only, sits on
  the Leads page and carries the card on her reply. Replies split like the Leads card: an intro with the card, the
  rest as a second message.
- client/src/baseboard/FollowUpsCard.tsx + follow-ups.css (new). Shown in client/src/pages/CommandChatExactLive.tsx
  under Maya's replies, in the main chat and in threads. Refreshes every 60 seconds while on screen.

Unchanged: the sending jobs, their switches and timing, the wording of every text, scheduled jobs, the Leads card.
No database change.

## Also in this release: the lead side panel (owner-approved 2026-12-24)
Tapping a person in the "Leads right now" card now opens a side panel on the right, in the same look as the Follow-ups
panel, instead of going straight to the texts drawer. **Read only**: no send, call or change buttons.
- Header: name, stage, source, phone number, and the job (service, bedrooms, bathrooms) when known.
- One list, newest first, grouped by day (New York time), with "N calls · N texts" on top:
  - Texts: theirs on the left, ours on the right, with the same sender line as the texts drawer (staff name,
    "Claude AI · Automatic", Madison…). Photo counts are shown. Internal notes are left out.
  - Calls: we called / they called, who, answered or not and how long, the result staff saved (Talked, Callback…)
    with its note, and for calls Madison answered, her summary.
- "Open {name}'s texts" opens the existing texts drawer, where staff reply as before.
- Refreshes about every 30 seconds while open. Shows the newest 300 items.

Files: server/leads/leadHistory.ts (new reader, SELECTs only: conversation_sessions, lead_call_attempts,
twilio_lead_bridges, voice_calls), `leadBoard.history` in server/leadBoardRouter.ts (read-only query),
client/src/baseboard/LeadHistoryPanel.tsx + lead-history.css (new), and the tap in client/src/baseboard/LeadPipelineCard.tsx.
No database change.

Tests: server/leads/leadHistory.test.ts (6: texts and sender lines, notes left out, one list, repeats listed once,
newest 300, SELECTs only), server/leadHistoryPanel.test.ts (8: words, day groups, the picture, empty/loading/failure,
no action buttons, wiring), server/leads/leadHistory.localdb.test.ts (1, local throwaway TiDB: finds texts, a Quo call
and a Madison call by conversation and by phone; every statement a SELECT; database unchanged). Two expectations in
server/leadPipelineToday.test.ts were updated because a tap now opens the panel. Full suite: the same 735 failures with
and without this panel. Type check: 580 (baseline). Build: OK. Checked at desktop and phone widths: nothing overflows.

## Tests (offline, invented data)
- server/leads/followUpBoard.test.ts (20): columns by New York day. For each plan step, the card shows the time at which
  the job's own decision function sends it. Stopped people are hidden. Madison's text matches word for word. AI
  follow-ups handle quiet hours and a follow-up 1 that comes too late. One line per person. Counts. Scope checks: the
  reader has no writes or sends, Maya's tool is read-only, and the card has no action buttons.
- server/followUpsCard.test.ts (11): wording, the switch note, "+N more", the picture with invented people, the side
  panel (exact next text, no action buttons), and that it shows in the main chat and in threads.
- server/leads/followUpBoard.localdb.test.ts (2, local throwaway TiDB): real reader on invented leads. Every statement
  is a SELECT and the database is unchanged afterwards.
- Updated tool lists in server/mayaTools.test.ts and server/agentLookupsA.test.ts, and one quoted line in
  server/leadPipelineToday.test.ts.
- Full suite vs main: same failures as main, except 3 in server/cleanerRunningLate.test.ts. Those depend on the time of
  day: they also fail now on an older checkout, and the file imports nothing changed here.
- Type check: 580 errors (baseline). Build: OK. Look checked at wide and narrow chat widths and with the side panel open.

## Release (owner)
```
git fetch origin
git checkout -B claude/follow-ups-board origin/claude/follow-ups-board
scripts/push-main-safe.sh 74c5c331978615b2a658ddc2fa50da5cbef450d2 pre-production-2026-12-24-follow-ups-card
```

## Rollback
- Code: redeploy `74c5c331` in Railway, or use the tag above.
- Database: nothing to undo (no database change, reads only).
