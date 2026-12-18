# Board cards: one look, Claim / Mark done on every card, an AI line from every agent (2026-12-18)

Owner-approved 2026-12-18 ("Approved build it"). Branch `claude/board-cards`, one change commit on top of `main` 6e9c38ab,
plus the commit that adds these notes. Release it with the usual owner steps in docs/claude/RELEASE_PROCESS.md, expecting
`main` at 6e9c38ab.

**Staging was skipped at the owner's request** ("skip staging and prepare production"). Staging has no AI key, so the agent
lines could only be seen on production anyway. The look was checked on an offline copy of the boards instead (screenshots sent
to the owner).

## What staff will see (Baseboard boards only)
- **Every card has the approved look:** title, tag, detail rows, the grey box, and buttons at the bottom right. This covers
  emails, texts, calls, payments, Launch27 changes, booking changes, lockouts, confirmation replies, alerts, escalations,
  "Which board?" cards and lead cards.
- **Claim / Take over / Mark done** on payment, Launch27, lockout, confirmation reply, alert and AI call cards. It asks for
  confirmation inside the card. It shows who claimed it and who finished it.
- **No delete (x) on board cards.**
- **"Which board?"** shows six board buttons.
- **Escalations** keep Resolve.
- **Lead cards** show the lead's details, with Call and Claim.
- **Every agent's line above a card** is written by the AI in that agent's own voice. While it is being written, the card
  shows "Felix is typing…" (or the agent's name).
- **Unchanged:**
  - the old Command Chat page (/admin/command-chat) keeps its cards and its x;
  - the task popup;
  - task Claim / Take over / Mark done;
  - Instinct;
  - task creation;
  - every text and email to customers or staff.

## What is in the release (code only; no schema change, no new settings or environment variables)
| File | Change |
|---|---|
| `client/src/baseboard/BoardCard.tsx`, `board-card.css`, `BoardSystemCards.tsx`, `BoardBookingChange.tsx` (new) | Shared card frame, Claim / Mark done footer, agent line and "typing…" state. |
| `client/src/baseboard/BoardRouteStrip.tsx`, `LockoutCaseCard.tsx`, `baseboard-board.css` | "Which board?" buttons, lockout card, board-only button styling. |
| `client/src/pages/CommandChatExactLive.tsx` | Board feed uses the new cards. The old page's layout is untouched. |
| `client/src/components/ClaudeCustomerTasks.tsx`, `ClaudeBookingChangePanel.tsx`, `PaymentRecoveryCard.tsx`, `Launch27ChangeCard.tsx` | Board look only (`board` option). The old page renders as before. |
| `shared/boardCardState.ts`, `server/boardCardActions.ts` (new) | Claim / Take over / Mark done rules. The result is saved inside the card's own message (`metadata.boardCard`), version-checked. |
| `server/boardAgentLines.ts`, `server/opsChatRouter.ts` | Three new staff-only lookups/actions: `boardCardLine`, `boardNoteLine` (AI line, read only), `boardCardAction` (claim/done). |
| Tests | New: `server/boardCards.test.ts`. Updated to the approved markup: board parity, polish, card context, task intro, lockout, task popup, agent lines. |

- **Writes:** the only new write is `boardCardAction`. It updates the `boardCard` key in that one message's metadata. It
  never deletes a card, never changes the card's status and never sends anything.
- **AI lines:** read only. They use the same model, limits and memory cache as Maya's line, which is already live:
  - at most 2 lines are written at a time;
  - at most 4,000 lines a day across all agents;
  - a failed line waits 10 minutes before trying again.
- **No migration files.** The deploy's database update step has nothing new to apply.

## Checks done
- **Offline test suite:** the same 102 test files fail as on unchanged `main` (old failures). Nothing new fails.
- **Related tests:** 333 of 333 pass. Of the 37 files, the one that fails is an old baseline failure.
- **Type check:** 581 errors, identical to `main`.
- **Build:** succeeds.
- **Offline copy of the boards** (MIB Command, Sales, Same-day), at 1100 and 580 pixels wide:
  - every card was screenshotted;
  - nothing spills sideways;
  - no page errors.

## Owner release steps
1. **Check the starting point.** `main` must still be 6e9c38ab. If it has moved, stop and tell Claude.
2. **Release.** Release the tip of `claude/board-cards` (the commit that adds these notes) with
   `scripts/push-main-safe.sh`, expecting live commit 6e9c38ab. It is a straight fast-forward, no merge.
3. **After the deploy,** open a board (MIB Command, then Sales):
   - **The cards** should have the new look.
   - **The agent lines** should change from "… is typing…" to a written line within about 10 seconds.
   - **Claim, then Mark done,** on one payment or alert card. Your name should show, and the card should read as done.
   - **The old Command Chat page** (/admin/command-chat) should look as before.

## Rollback
- **Code:** in Railway, Production → Deployments → redeploy 6e9c38ab (the previous deployment). Or release the
  `pre-production-…` tag that the release script creates. The cards go back to the previous look.
- **Database:** nothing to undo. There is no schema change. The only data written is the `boardCard` key inside a message's
  metadata when someone presses Claim or Mark done. The old code ignores it. You can leave it, or the owner can optionally
  clear it with:
  `UPDATE ops_chat_messages SET metadata = JSON_REMOVE(metadata, '$.boardCard') WHERE JSON_VALID(metadata) AND JSON_CONTAINS_PATH(metadata, 'one', '$.boardCard');`

## Known limits (accepted)
- **Handled calls** show "Handled · Madison" with no buttons.
- **Escalations** keep Resolve only. Claim there would need a schema change.
- **Leads** have no Mark done.
- **If two people press Claim at the same moment,** the first one wins.
- **If the AI is down, or the daily limit of 4,000 lines is reached,** the line stays on "… is typing…" until it can be
  written. The owner's rule is never to show a canned line. The card itself and its buttons work as normal.
- **On a phone-width screen,** the board layout itself squeezes the feed narrow. This was already the case before; this
  change does not touch it.
