# Release: the new AI salesperson for new customers' texts (switch OFF by default)

Owner-approved 2026-12-15. Branch `claude/sales-agent-production`, built from `main` at `a2b739e5`.
Nothing here is released until the owner runs the normal release. Claude cannot push to `main`.

## What changes for customers on release day
**Nothing.** The new switch is in its own **"AI salesperson"** card at the top of the right-hand Automation column
on the Settings page, just above "AI booking actions". It reads "AI: new salesperson for new customers" and starts
**OFF**. While it is off, every text is answered exactly as today by the existing AI.

When the owner turns it ON:
- **New customers** get the new salesperson for prices, questions, booking and the payment link. A new customer has no
  LeadFlow booking, no imported Launch27/LeadFlow job, no customer account, and is not a team member. A customer stays
  "new" for the salesperson's own booking until they save a card.
- **Everyone else** gets the existing AI, unchanged. That covers existing customers, appointment changes, cancellations,
  skips, team members and all operations.
- **Pause and takeover are unchanged.** If staff texted the customer in the last 3 hours or pressed "Pause AI", neither
  AI answers. If staff take over while a reply is being written, nothing is booked or sent.
- **One AI per text.** The choice is made once per text, inside the existing pipeline. The text is claimed, checked,
  sent and recorded by the same existing steps.
- **Bookings and payment links** use the existing text-booking steps, confirmation text and after-booking steps. The
  existing "Instinct books new customers by text" switch still applies.
- **If the salesperson can't book**, staff get a task: "Book the customer's cleaning (the AI salesperson couldn't book
  it)". If it can't write a reply at all, the customer gets the existing holding text and staff get the existing task.

## What is in the release (code only; no database schema change, no new environment variables)
| File | Change |
|---|---|
| `server/instinct/salesAgent/` (agent, tools, booking, readers, memory, policy + tests) | The frozen salesperson, byte-identical to the approved version (commit `30a8d3d3`). |
| `server/instinct/salesAgent/live.ts` (+ tests) | Wiring: who is new, its conversation memory (one hidden row per conversation), one text at a time per conversation. |
| `server/instinct/claudeCustomerSmsApplication.ts` | +6 lines: choose the writer per text; end its turn after each text. |
| `server/settingsRouter.ts` | The new switch setting (default "false"), plus two admin-staff-only endpoints that read and change it (`settings.salesAgentSwitch`, `settings.setSalesAgentSwitch`), like the other AI switches. |
| `client/src/pages/SettingsExactLive.tsx` (+ `server/instinct/salesAgent/switchCard.test.ts`) | The "AI salesperson" card at the top of the Automation column. |
| `server/bookingAutopilotUi.test.ts` | One check updated: the new card now sits just above "AI booking actions". |
| `server/instinct/generationRecoveryScope.test.ts` | The approved file fingerprint updated. |

- It uses the same `ANTHROPIC_API_KEY` production already has, with model claude-sonnet-5-5 at medium effort.
- No migration files were added, so the deploy's database update step has nothing new to apply.

## Checks done
- **Offline test suite:** the same 102 test files fail as on unchanged `main` (old failures). All new tests pass.
- **Type check:** 581 errors, identical to `main`. None are in the new or changed files.
- **Build:** succeeds.
- **Local database, end to end through the real text entry point:** 7 of 7 scenarios pass, covering:
  - switch OFF;
  - a new customer who books once with the payment link and stays with the salesperson until a card is saved;
  - a Launch27 customer, a team member and a portal account, who all go to the existing AI;
  - an AI pause;
  - a staff takeover while a reply is being written;
  - a held reply.
- **Other related local database tests:** 26 of 27 pass. The one failure also fails on unchanged `main`.
- **Settings card:** an on-screen test shows OFF as "Disabled", ON as "Enabled", and a non-admin login sees
  "Only admin staff can view or change this setting." with no switch.
- **Staging integration check** (staging `f7fba8c5`, owner's rehearsal 2026-12-15, switch ON, 4 scenarios through staging's
  real text entry point):
  - **Who answered:** the two new customers were answered by the new salesperson; the two existing customers (move a
    cleaning, ask the time) were answered by the existing AI. Both existing-customer scenarios passed.
  - **One reply per text:** every customer text got exactly one reply. No errors, no holding texts, no replaced replies.
  - **Booking:** the new customer was booked once with the payment link. When they then asked to add the fridge, the
    booking was replaced by the existing text-booking step (old one cancelled quietly, new one at $314 with a new link).
    Only one booking stays active.
  - The rehearsal's price and quote checks were written for the existing AI's saved quotes, which the salesperson does
    not use, so they report "no quote" even where the price was right. This matches the earlier approved comparison and
    is not a wiring problem.

## Release steps (owner)
1. **Confirm the starting point.** Confirm `main` on GitHub is still `a2b739e5`. If Manus has changed `main` since then,
   stop and tell Claude, who will rebuild the branch on the new `main` and re-run the checks.
2. **Release.** Release the tip commit of `claude/sales-agent-production` with `scripts/push-main-safe.sh`, from your Mac
   as usual, with the expected live commit `a2b739e5`. It is a straight fast-forward of `main`.
3. **What the deploy does.** It does the usual things (see `docs/claude/RELEASE_PROCESS.md`):
   - restarts scheduled jobs;
   - re-registers Vapi;
   - runs the database update step, which finds nothing new to apply.
4. **After the deploy:**
   - Open Settings and confirm the "AI salesperson" card (top of the right-hand column) shows **Disabled**.
   - Watch a few ordinary customer texts. They should be answered by the existing AI, as before.
5. **Turning it on is a separate decision, made whenever you choose.** Switch it ON in the "AI salesperson" card. You must be signed in with an admin staff login. For the first day:
   - Watch new-customer conversations in Command Chat.
   - Look for tasks titled "Book the customer's cleaning (the AI salesperson couldn't book it)".
   - Look for holding-text tasks that say "Instinct's reply failed: SALES_AGENT_…".

## Rollback
**Instant: turn the switch OFF.** It takes effect from the next text. No restart or deploy is needed. The existing AI
answers everyone again.

**Code:** Railway → Production → Deployments → redeploy the previous successful deployment, or release the
`pre-production-…` tag that the release script creates.

**Database:** no schema change, so there is nothing to undo structurally. Data the feature writes:
- **The switch:** one `app_settings` row, `instinctSalesAgentNewCustomers`. Leave it, or set it to `false`.
- **Hidden memory rows:** one `ops_chat_messages` row per new-customer conversation, with `quickAction = 'sales_agent_memory'`.
  - They are invisible on every screen, and nothing reads them once the code is rolled back.
  - Optional cleanup, run by the owner only:
    `DELETE FROM ops_chat_messages WHERE quickAction = 'sales_agent_memory';`
- **Bookings the salesperson made:** these are real customer bookings, made through the normal booking steps. Keep them.
  They are handled like any other booking (booked by "Instinct · AI SMS").

## Known limits (accepted)
- No lead follow-up notes are written for the salesperson's conversations.
- A booking made while writing a reply, where the reply is then dropped (a newer text arrived, or staff took over), stays
  "needs attention" with a staff task. The existing AI behaves the same way.
- "One text at a time per conversation" holds within one server, and production runs one. If production is ever scaled
  to several servers, two texts could be handled side by side. Memory saves still never lose a booking.
- Only admin staff logins can see or change the switch, like the "AI booking actions" switches. The Manus owner login
  alone does not show it.
