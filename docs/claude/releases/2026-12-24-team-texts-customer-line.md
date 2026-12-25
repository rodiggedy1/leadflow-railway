# Team-app texts to customers: customer's own line + shown in the text drawer (2026-12-24)

Branch `claude/team-texts-customer-line`, built from live `main` 08fd2efe. The owner approved it with "Approve fix",
after Maya texted a customer that the team was running ~30 minutes late. That text went out from the secondary Quo
line and did not show in the text drawer.

## The cause
- The team app's texts to customers called the plain Quo send with no line, so they went out from the default line
  in the server settings (the secondary line). This covers on the way, ETA update, almost there, running late (also
  used by Maya) and the backup text when a running-late call fails. The day-before text and the ETA-call answer always
  used the customer-service line.
- None of them were saved into the customer's conversation. They only showed if Quo reported the sent text back to
  LeadFlow, and for this text it didn't.

## What changes
- Each team-app text to a customer goes out from **the line the customer last texted**. This is the same rule staff
  replies in the inbox already follow. A customer who has never texted gets the customer-service line.
- The cleaner's ETA answer still goes back on the line the customer asked on, where that is known.
- Each text is **saved into the customer's conversation as soon as it is sent**, with Quo's message ID, so it shows in
  the text drawer right away. When Quo reports the same text back later, LeadFlow sees the message ID and does not add
  it twice. These texts are labelled "Team update" in the conversation, and Maya reads them as messages from the team.
- A failed send is never saved as sent. A failed save never blocks or undoes a send.

## What does not change
- Wording, and when and to whom each text goes out. Only the sending line and the drawer change.
- Texts to cleaners and alerts to the office.
- The Retry button and the manual "send SMS" box on a field job, which are staff sends.
- No database schema change and no migration. Texts are saved in `conversation_sessions.messageHistory`, the same way
  staff and AI replies are.
- No scheduled jobs, calls, charges or AI instructions change.

## Files
- `server/sms/customerTeamText.ts` (new: picks the line, sends, saves into the conversation)
- `server/fieldMgmtEngine.ts` (the 8 customer-text sends now use it)
- `server/instinct/etaRelay.ts` (the cleaner's ETA answer no longer forces the customer-service line when the
  customer's line isn't known; the customer's own line is used instead)
- Tests: `server/sms/customerTeamText.test.ts`, `server/sms/customerTeamText.localdb.test.ts`

## Checks
- New tests: 19/19 pass offline. They cover:
  - the customer's line is chosen, or the customer-service line when they never texted or the lookup fails;
  - the text is saved with its message ID in the conversation Quo's report looks up;
  - a failed send is not saved;
  - a failed save doesn't fail the send;
  - every team-app customer text goes through it.
- Local-database tests: 5/5 pass on a throwaway local TiDB with invented data and a fake send (nothing sent). They
  cover:
  - the text lands in the customer's conversation;
  - Quo's later report finds it, so there's no second copy;
  - a new customer gets the customer-service line and a new conversation;
  - a failed send is not saved;
  - a phone stored in another format still finds the line.
- Existing team-app tests: the same 10 failures as live main 08fd2efe. Nothing new fails.
- Type check: 580 errors (baseline), none new.

## Owner release steps
1. Check `main` is still 08fd2efe.
2. Release the tip of `claude/team-texts-customer-line` with the usual release script (`scripts/push-main-safe.sh`).
   It is a fast-forward, no merge.
3. After the deploy, the next team-app text to a customer (for example "on the way") should:
   - come from the line that customer texts with;
   - show in that customer's text drawer right away, once only.

## Rollback
- **Code:** redeploy the previous production deploy (08fd2efe) in Railway, or use the rollback tag the release script
  creates. Texts then go back to the default line and stop showing in the drawer.
- **Database:** nothing to undo. The only writes are the sent texts added to the customer's conversation history. Those
  are records of texts that really went out, and they can stay.
