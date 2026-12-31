# Release note — Customer photo page, round 2 (2026-12-31)

Branch: `claude/photo-page`, on top of the live photo page (main e857e0517). Screen-only change.

Owner asked: "the design is still kind of wack … unable to click through the photos in any good way on mobile … if the
person already signed off saying it's great no need to ask how we do again", then "use a more clean photo thing … simple
two tabs and then a way to click each thumbnail", and "don't make the desktop version so narrow … desktop version is
desktop version and the narrow one is mobile".

## What changed for the customer
- **Photos:** two tabs, **Before** and **After** (a third, **More**, appears only if the team uploaded photos that are
  neither). Each tab shows one large photo and a row of thumbnails; tapping a thumbnail shows that photo. Tapping the
  large photo opens it full size, with **Previous / Next** buttons, the photo count and all thumbnails. Nothing has to be
  swiped (swiping, pinch and double-tap zoom also work there). The side-by-side and slider views are gone.
- **Speed:** every photo is loaded once when the page opens, so tapping a thumbnail, a tab or Previous/Next shows the
  photo at once (measured about 25 ms) instead of downloading it on each tap or playing a scroll animation.
- **Top section:** the orange block is gone. It now matches the website homepage: cream background, dark headline with
  the customer's name in terracotta, and the Washington skyline picture from the homepage (stored with the app as
  client/public/photo-page-skyline.webp, so it does not depend on Manus). On phones the skyline sits under the
  headline; on desktop it sits to the right.
- **Signed off "great":** "How did we do?" is not shown. Instead: "Glad you loved it, {first name}." with the Google review
  button. The 24-hour re-clean promise stays, with "or tell us here", which opens the same "Something's not right" form.
  Everyone else (no sign-off, touch-up/concern sign-off, or not home) still gets "How did we do?" as before.
- **Look:** stronger type, a visit timeline (Arrived → Finished → Signed off), team time on the home, a checklist for
  "What we did" and a calendar tile for the next visit.
- **Desktop:** a full-width layout (up to 1180px): photos on the left, the visit details on the right. Phones keep the
  single column.

## Files
`client/src/pages/PhotoPage.tsx`, `client/src/pages/photo-page.css`, `server/photoPage.test.ts`, this note.
Server, links, the report form and the staff button are unchanged.

## Checks
- Offline tests: 19 pass (new: no "How did we do?" after a "great" sign-off, still shown otherwise; Before/After tabs and
  thumbnails, no slider; desktop layout rules; visit-length label). Local-database tests: 6 pass.
- Full offline suite: no new failures vs the baseline. Type check: 579 (same as main). Build OK. Guard self-test: no FAIL.
- Screenshots with invented data at phone size (iPhone 13) and desktop (1440px): no sideways scrolling, no page errors;
  thumbnail taps, full-size view, Next button and closing all work.

## Rollback — code
Revert this commit on main (or redeploy main e857e0517, the first photo page). Links already sent keep working either way.

## Rollback — database
None needed. No database change of any kind.
