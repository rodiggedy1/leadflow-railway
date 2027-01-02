# Quieter mentions (2027-01-02)

Branch: `claude/quiet-mentions` (from main 1cbf15781). Screen only: no server, database, texts, calls or scheduled jobs change.

## What changes
- **AI mentions go quiet.** An @you from an AI teammate or LeadFlow itself (author role "agent" or "system", or a card
  post) makes no sound and no pop-up card. It still shows in Command Chat and stays unread in the bell with the red count.
- **Quiet when you're looking.** If LeadFlow is the window in front and Command Chat is on screen (and, for a thread
  reply, that thread is open), a new mention makes no sound and no card. It just appears in the chat and counts as seen.
- **One ding per burst.** Mentions within 2 minutes of each other ring once (across tabs) and show as one
  "N new mentions" card with Open all / Dismiss.
- **Unchanged:** super alerts, the tab-title flash when away (now counts only people's mentions), the
  "While you were away" card, thread follow cards, and the mute button.

## Files
- client/src/lib/mentionAlertsModel.ts: `fromAi`, `aiAuthored`, `loudAlerts`, `watchingMention`, `burstGroup`, `ringAllowed`.
- client/src/components/MentionAlerts.tsx: uses them.
- server/mentionAlerts.test.ts (5 new tests), server/alertSoundsOff.test.ts (one updated line).

## Checks
Mention tests 81 passed; full suite: no new failures except clock-dependent "running late" time tests that fail the
same way on older code; tsc 579; build OK; guard 71/0; protected files unchanged.

## Rollback
- Code: revert this commit (`git revert <sha>`), release as usual.
- Database: none (nothing in the database changes). One new browser-storage key, `leadflow.mentions.lastRing.v1`, is
  harmless if left behind.
