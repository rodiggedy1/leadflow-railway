# Release note — Customer photo page (2026-12-31)

Branch: `claude/photo-page` (from main fc6abd93a). Owner-approved: "instead of "it's perfect" pout "it's great" but other
than that you cana build it." (after approving the demo).

## What it is
A mobile page the office sends a customer after a cleaning: `/photos/<link>`. It has the Maids in Black logo look and the
board's photo-card design. Staff copy the link and send it themselves; nothing is sent automatically.

## What the customer sees
- "Your home is ready, {first name}." with the service and date.
- Before/after photos (side by side, slider, full size), the team, arrived/finished times and the sign-off (signature or
  "you weren't home" line).
- What we did: the service and extras.
- Regular customer: the next visit, with **Change or skip** and **Add to calendar** (both open My Home already signed in).
  One-time customer: **Book again** / **See regular plans** (open My Home's booking form, signed in).
- **How did we do?** — **It's great** (thank you + Google review link) or **Something's not right** (areas, a note, up to 3
  photos → **Send to our office**).
- The 24-hour re-clean promise and the office number to text or call.
- Never shown: full name, phone, email, address or visit notes (notes can hold door codes).

## The link
- Signed with the existing sign-in secret, works for 60 days, cannot be changed to open another cleaning. No database row.
- The My Home sign-in link is made only when the customer taps a button (the same reusable link the reminder emails use).

## For staff
- **Booking CRM → drawer → Field → Before & after:** **Copy customer photo link** (shows when the cleaning has photos),
  plus **Preview**. Links use the site you are on (staging links stay on staging).
- **AI teammates:** new read-only tool `photo_page_link` (Bookings board) gives the link to the person who asked; it is
  told never to text or email it.
- **Something's not right** posts one urgent card on the board ("Reclean request from the photo page") with the customer,
  team, date, areas, their words and their photos, routed to the Renewals board (with low ratings). Maya's line asks
  someone to call the customer today. No AI teammate is woken by it. At most 3 reports per cleaning per hour.

## Files
- New: `server/photoPage.ts`, `client/src/pages/PhotoPage.tsx`, `client/src/pages/photo-page.css`,
  `client/public/mib-logo-240.png`.
- Changed: `server/routers.ts` (registers `photoPage`), `server/leadflowJobsRouter.ts` (`staffPhotoPageLink`),
  `server/maya/cleaningPhotos.ts`, `server/maya/tools.ts`, `server/maya/pageAccess.ts` (the AI tool),
  `server/boardRouting.ts` (card goes to Renewals), `server/customerPortalHandoffRoute.ts` + `client/src/pages/CustomerPortal.tsx`
  (My Home opens straight to Book again with `view=book`), `client/src/App.tsx` (route; board watchers skip `/photos/`
  so the page never sends customers to sign in), `client/src/baseboard/systemIntro.ts` (Maya's line),
  `client/src/pages/CommandChatExactLive.tsx` (customer photos on the card), `client/src/pages/BookingsCRMExactLive.tsx` (button).
- Tests: `server/photoPage.test.ts` (offline), `server/photoPage.localdb.test.ts` (local database).

## Not changed
No database schema change, no migration, no new setting, no scheduled job. No texts or emails are sent. Prices, payments,
sign-in for staff, webhooks and Manus are unchanged. The media proxy is the existing public one.

## Checks
- New offline tests (16) and local-database tests (6, invented customers): link round trip/tamper/expiry; page contents
  and what is hidden; next visit skips cancelled visits and other customers; one-time customers; My Home links; the
  reclean card, its photos, the hourly limit; the visit itself is never changed; the AI tool; the board line.
- Full offline suite: no new failures vs main. Type check: 579 (same as main). Build OK. Guard self-test: all PASS.
- Phone-size screenshots (390px) with invented data: regular, one-time, not-home, report form, viewer, dark mode; no
  sideways scrolling.

## Rollback — code
Revert the commit on main (or redeploy the previous main commit fc6abd93a). Links already sent stop working.

## Rollback — database
None needed. No schema change. Rows the feature may have written are normal rows: board cards
(`ops_chat_messages`, quickAction `reclean_request`) and My Home sign-in links (`customer_portal_handoff_tokens`), which
the reminder emails also make. They can stay.
