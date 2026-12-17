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

## Inbox (`/admin/sms`)

**Replaces:** `client/src/pages/SmsExactLive.tsx`. It is still in the repo for rollback.
**Also mirrors:** the text conversation panel in Command chat (`SmsConversationDrawer` in `CommandChatExactLive.tsx`).
**Tests:**
- `server/baseboardInboxParity.test.ts`
- `server/baseboardInbox.test.ts`: same server calls, same conversation rules.

### From the old SMS page

| Function | Status |
|---|---|
| Conversation list, refreshed every 5 seconds, plus live updates | Kept |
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
