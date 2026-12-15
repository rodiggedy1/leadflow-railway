# Release: the AI salesperson texts like a person (instructions, several short texts, timing line, test numbers)

Owner-approved 2026-12-15 (the four approved changes). Branch `claude/sales-agent-natural`, built from `main` at `1954ddde`.
Nothing here is released until the owner runs the normal release. Claude cannot push to `main`.

## What changes
1. **Instructions written as judgment, not a script** (`server/instinct/salesAgent/policy.ts`).
   - Removed: the lines that made it long and robotic:
     - "ask for all the missing booking details together in one text";
     - "give a price as soon as you know the size";
     - "show the value of regular cleaning";
     - "1–4 sentences, bullets for price lists".
   - Added: how a great salesperson texts:
     - build rapport;
     - find out what matters;
     - value when it's relevant;
     - earn trust;
     - handle objections;
     - notice when they're ready and make it easy;
     - short natural texts, with no question or selling point required in every text;
     - answer a price question promptly without a price list.
   - **Unchanged:** prices only from the pricing engine, booking rules, business facts, "never say booked unless it is".
   - One soft check was added: a text over 320 characters, or more than 3 texts, gets one "keep it short" rewrite. It is
     still sent if it stays long.
2. **Several short texts.** The salesperson may split a reply into up to 3 texts.
   - The first goes through the existing text service exactly as before.
   - The others follow about 2 seconds apart, in the background. The text service and Command Chat's refresh don't wait
     for them.
   - Right before each further text, LeadFlow checks:
     - the switch and the text service are still on;
     - the AI is not paused;
     - the customer hasn't texted again and nobody else has texted them;
     - they haven't opted out.
     If any check fails, the rest is not sent.
   - Each text is sent with the normal `sendSms`, so it never counts as a staff text and never pauses the AI. It is saved
     in the conversation as Instinct's text with Quo's message ID, and Command Chat refreshes.
   - A booking confirmation is always one text.
   - The customer's next text waits until the further texts are done, then is answered seeing them.
3. **Timing line.** One `[SalesAgent][Timing]` log line per text, with message IDs only and no message content. It shows:
   - Quo → LeadFlow;
   - LeadFlow → salesperson;
   - waiting for the previous text;
   - memory read;
   - customer check;
   - AI time and each AI call;
   - each tool;
   - rewrite yes/no;
   - memory save;
   - reply ready → first text accepted by Quo;
   - each further text's send time;
   - the total.
   Delivery to the phone: Quo's existing `[Webhook] Delivery event … messageId=…` lines carry the same message IDs.
4. **Test numbers only.** A field in the "AI salesperson" Settings card. While any numbers are listed, the salesperson
   answers only those numbers. Everyone else, including other new customers, gets the existing AI. An empty list means
   every new customer, as before. The routing rules are otherwise unchanged: switch ON, new customer, not paused. If the
   list can't be read, the existing AI answers.
5. **Quo name search remembered for 6 hours** (owner-approved 2026-12-15, `server/webhooks.ts`). Before an incoming text
   is saved, LeadFlow looks for the sender's name. Our own checks (team, past jobs, cleaner jobs, quote forms, other
   conversations) run first, unchanged, on every text. Only when they find nothing does it search Quo's whole contact
   list, 100 at a time. That search used to repeat on every text from an unknown number, delaying the save, Command Chat
   and the reply.
   - Now a **finished** Quo search is remembered per phone number for 6 hours: the name found, or "not in Quo". Later
     texts from that number skip only the Quo search.
   - A Quo error or failed request is never remembered: the next text searches again, as before.
   - Kept in server memory only (at most 5,000 numbers); a deploy or restart forgets it.

**Not changed:**
- the pricing engine;
- booking execution;
- payment links;
- memory format;
- the model (claude-sonnet-5-5, medium);
- who counts as a new customer;
- the existing AI;
- the staff pause and takeover;
- `server/webhooks.ts`, except the Quo name search in 5;
- `server/instinct/claudeCustomerSms.ts`;
- `server/instinct/claudeCustomerSmsApplication.ts`.

## Files
| File | Change |
|---|---|
| `server/instinct/salesAgent/policy.ts` | Instructions rewritten as judgment (see 1). |
| `server/instinct/salesAgent/agent.ts` | +3 lines: the "keep it short" soft check. |
| `server/instinct/salesAgent/texts.ts` (new) | Splits a reply into texts; the shape check. |
| `server/instinct/salesAgent/moreTexts.ts` (new) | Sends, checks and saves the 2nd and 3rd texts. |
| `server/instinct/salesAgent/live.ts` | Test numbers; first text to the text service, the rest after it; timing line; memory keeps only what was sent. |
| `server/settingsRouter.ts` | `settings.salesAgentSwitch` also returns the test numbers; new admin-only `settings.setSalesAgentTestPhones`. |
| `client/src/pages/SettingsExactLive.tsx` | "Test numbers only" field in the AI salesperson card. |
| `server/webhooks.ts` | 5: remember a finished Quo contact search for 6 hours (+14 lines). |
| Tests | `csInboundQuoContactLookup.test.ts` (new, 5 tests for 5); `claudeCustomerSmsWebhook.test.ts` (its copy of the handler now includes the two new declarations, taken from the real file); `texts.test.ts` (new), `live.test.ts`, `live.localdb.test.ts`, `switchCard.test.ts`; `claudeCustomerSmsLineRetry.test.ts` (its list of files that read a receiving number now includes the salesperson's two files, with checks that they only copy it from the verified reply and send by line ID). |

- **No database schema change. No new environment variables.**
- The only new data is one `app_settings` row (`instinctSalesAgentTestPhones`), written when the owner saves test
  numbers.

## Checks done
All offline (no internet, no keys) unless stated.
- Salesperson tests (`server/instinct/salesAgent/`) + the receiving-line test: 190 passed, 0 failed.
- Local test database (127.0.0.1 only): `live.localdb.test.ts` + `booking.localdb.test.ts`, 16 of 16 passed. These
  cover several texts saved with their Quo ids, the customer texting again (second text not sent, memory trimmed),
  the AI paused after the first text (not sent), and test-numbers routing.
- Full offline suite: 102 failing files, the same count as production `main` (102). One file differed:
  `claudeCustomerSmsLineRetry.test.ts` failed because of this change; fixed (see Files) and now passes.
  `cleanerRunningLate.test.ts` passed here and failed on `main` (timing-dependent; not touched).
- Type check: 581 errors, same as `main`; none in the changed files.
- Build: succeeds.

After adding 5 (Quo name search):
- The 5 new tests pass. They run the real incoming-text code against a fake Quo and fake database and check that:
  - an unknown number's 2nd text asks Quo nothing, while our own checks still run in the same order;
  - a name found in Quo is reused;
  - a Quo error is not remembered;
  - the number is searched again after 6 hours;
  - a name in our own records still wins.
  With the remembering switched off, tests 1, 2 and 4 fail (checked).
- Existing webhook tests: 102 of 102 pass.
- Full offline suite: 101 failing files, all on `main`'s list of 102; no new failures.
- Type check: 581, identical errors. Build: succeeds.

## Release steps (owner)
1. **Confirm the starting point.** Confirm `main` on GitHub is still `1954ddde`. If not, stop and tell Claude.
2. **Pick a quiet time.** A deploy switchover can delay texts that arrive during it. On 2026-12-14 a text sent during the
   switchover was answered about 3 minutes late.
3. **Release.** Release the tip commit of `claude/sales-agent-natural` with `scripts/push-main-safe.sh` from your Mac,
   as usual, with the exact commands in the release message. It is a straight fast-forward of `main`.
4. **After the deploy:**
   - In Settings → "AI salesperson", type your own phone number in **Test numbers only** and press **Save numbers**.
   - Then turn the switch ON.
   - From now on only your number gets the salesperson; every other customer gets the existing AI.
5. **Test on your phone.** Use a number with no booking. If your number has a booking, it counts as an existing
   customer and you get the existing AI. When you're happy, clear the list to open it to every new customer.

## Rollback
- **Instant:** turn the switch OFF (from the next text, no deploy). This does not affect 5 (the Quo name search), which
  applies to every incoming text.
- **Back to the previous behaviour without a deploy:** not possible. The new instructions, the several texts, the
  timing line and the Quo name memory are code. Use a code rollback for that.
- **Code:** Railway → Production → Deployments → redeploy the previous successful deployment (`1954ddde`). The
  `pre-production-…` tag the release script creates marks that commit; the script only moves `main` forward, so
  Railway Redeploy is the way back.
- **Database:** no schema change. Data written:
  - The `instinctSalesAgentTestPhones` row, if you saved numbers. It is harmless after a rollback. Optional cleanup, by
    the owner only: `DELETE FROM app_settings WHERE \`key\` = 'instinctSalesAgentTestPhones';`
  - Extra texts are saved in the conversation like any other sent text. Keep them: they were really sent.
  - The Quo name memory (5) is never written to the database; nothing to undo.

## Known limits
- If the customer texts again during the second or so while a further text is being handed to Quo, that customer text
  can be stopped as out of date and staff get the usual review task. The existing AI has the same narrow window for its
  one text.
- If the server restarts in the 2–4 seconds between texts, the remaining texts are not sent. The first one always is.
