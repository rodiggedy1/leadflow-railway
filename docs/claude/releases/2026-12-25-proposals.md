# Cleaning proposals (2026-12-25)

Branch: `claude/proposals` (from main e42d6f6a). Owner approved the plan ("Approve proposals plan"), then added "need to
be able to adjust the booking amount" / "should be able to tell the agent what the final price is (if not the agent can
default to the calculated price)", and answered **"Every cleaning"** (the agreed regular price applies to every regular
cleaning on the schedule).

## What it does

1. **Ask any AI teammate on a board** to make a proposal for a lead, e.g. "make a proposal for Jane, 3 bed 2 bath,
   biweekly standard, first cleaning Friday 10am, kitchen and bathrooms, $150 every cleaning". The teammate uses what we
   know (chat, Thumbtack details). A missing address or email is fine.
2. It builds a **2-page PDF** in the approved demo design (MIB colors and logo, house picture, cleaning details,
   room checklist from what the client asked for, notes, the year's cleaning schedule, the itemized final price,
   extras they can add later). Every page links to **maidsinblack.com** (clickable). The "Accept and book" box links to
   the customer's own booking page.
3. **Prices**: from the pricing engine, unless the owner/staff gives the teammate a final price for the first cleaning
   and/or each regular cleaning. The agreed regular price is saved with the booking link and applies to every regular
   cleaning on the schedule at that frequency.
4. The PDF is **posted in the chat** with the proposal link; **Expand proposal** opens it large inline.
5. The PDF is **hosted** (same file storage as other PDFs) at `quote.maidinblack.com/proposal/<code>`, so a text can
   carry the link. **Nothing is texted** unless someone asks; then the teammate uses the existing text_customer tool.
6. **Accept and book** opens the existing booking link page (`/book/<token>`): it asks for any missing address or
   email, books the service, then saves the card — the same page and steps as today's booking links.

## Restrictions — who asked for what

- ✅ Owner asked: text the link only when asked; agent defaults to the calculated price; agreed price on every cleaning.
- ⚠️ My choices: proposal valid 30 days; stock house picture; "Prepared by" = the person who asked; the agreed regular
  price only applies at the frequency it was agreed for (if the customer picks another frequency on the booking page,
  the normal price for that frequency is used); standard PDF fonts (no new package); charge line reads "You're charged
  $X after each cleaning"; check marks drawn as lines.

## Files

New: `server/proposals/proposalPlan.ts` (details and prices), `server/proposals/proposalPdf.ts` (the PDF),
`server/proposals/makeProposal.ts` (link, storage, hosted address), `server/proposals.test.ts`,
`server/proposals.localdb.test.ts`.
Changed: `shared/publicBookingPricing.ts` + `shared/bookingFunnel.ts` (optional agreed regular price on a booking link;
nothing changes when it is not set), `server/maya/tools.ts` + `server/maya/doingLabels.ts` (the make_proposal tool),
`server/_core/index.ts` (the `/proposal/<code>` address), `client/src/components/CommandChatSlackExtras.tsx` +
`client/src/pages/command-chat-exact-live.css` (Expand proposal), `server/mayaTools.test.ts`,
`server/agentLookupsA.test.ts` (tool lists).

## Not touched

No database change (no migration). No new scheduled job. No text, email or call is sent by this feature. Existing
booking links, prices and the booking page work exactly as before when no agreed price is set. No new package.

## Checks

- Offline tests: `server/proposals.test.ts` (20), `mayaTools`, `agentLookupsA`, pricing and booking-link tests — 138
  passed. Other failures in the files around this change were already failing on main (checked on unchanged code).
- Local throwaway database (`server/proposals.localdb.test.ts`, 3 passed): a proposal's booking link books at $260 first
  / $150 each regular cleaning; with no price given it books at the calculated prices; a changed frequency does not
  carry the agreed price.
- Type check: 580 (baseline, none new). Build: passes; logo and house picture are in the built site.

## Rollback

- **Code**: re-release the version that is live now (main e42d6f6a) with the normal release steps.
- **Database**: nothing to undo (no schema change). Booking links made from proposals stay as ordinary unused links;
  stored proposal PDFs stay in file storage, unused.

## Staging test (owner)

1. On a board, ask: "make a proposal for Test Person, 555-0100, 3 bed 2 bath standard biweekly, Friday 10am, kitchen and
   bathrooms" → PDF + links posted; press **Expand proposal**; open the proposal link.
2. Ask again with "first cleaning $260, $150 every cleaning" → PDF shows those prices.
3. Click **Accept and book** in the PDF → booking page asks for address/email → finish with a Stripe test card → the
   booking in Booking CRM shows $260 first and $150 for regular cleanings.
4. Confirm no text was sent to the test number.
