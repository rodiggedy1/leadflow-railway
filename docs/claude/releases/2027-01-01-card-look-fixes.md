# Card look fixes (2027-01-01)

Branch: `claude/card-look-fixes`, from live main `b8e022504`.
Screen-only change (client code + tests). No server, database, scheduled-job, text-sending or pricing changes.

## What the owner reported
1. The Leads and Tasks panel headers lost their styling.
2. Texting a lead from the slide-in Leads list opened the text, but the list stayed on top, so you could not type.
3. After claiming, your photo should show on the card.
4. Audit both lists so no function is lost.

## Fixes
1. **Headers white again.** Only the card list area is light grey now (with a thin line above it); the header,
   tabs and hint line are white like before the card-look release. (`cards.css`)
2. **Lists slide away when you act.** Opening a lead's text, details, booking box or call notes closes the
   slide-in Leads list. Reply on the Texts list closes that list. Open text on the Tasks list closes that list.
   (`BoardLeadsRuntime.tsx`, `NewTextsButton.tsx`, `TaskCards.tsx`)
3. **Claimer photo.** Claimed leads and tasks show the claimer's photo and first name ("You" when it is you) on
   the card, in both the slide-in lists and the full panels. (`BoardLeadsRuntime.tsx`, `BoardTasksPanel.tsx`, `TaskCards.tsx`)
4. **Audit: two lost functions restored.**
   - Finished (Done) tasks in Closed today can be opened again to see the details and Open text / Open task.
     (`cardLook.tsx`, `cards.css`)
   - The dashed "Not claimed yet" circle is back on unclaimed tasks in the Tasks panel.
   - The slide-in Tasks card showed two Open task buttons when opened; now only one.

5. **Leads and Tasks open the full panel straight away** (owner follow-up, same day). The top-bar Leads and Tasks
   buttons no longer show the short "latest 10" list first; they open the full panels, and the cards still swoop in.
   The Texts button keeps its slide-in list. (`BbShell.tsx`, button wiring as it was before the card-look release)

## Audit (before the card-look release vs now)
- Leads panel: Show more, Try again, Refresh, Close, tabs, hint, Lost undo, Leads page link: all present.
- Lead card: Call, Claim, Text, Book / Unbook, Details, Unclaim, follow-up strip (Log call, Follow up, Done,
  Lost), Thumbtack tag, late time: all present.
- New-lead alert: Claim & call, Claim & text, View, Hide for me, +more: all present.
- Tasks panel: Looks good, Mark done, Claim, Take over, Open text, Open task, Closed-by chips, group faces,
  Refresh, tabs: all present (plus the two restored above).

## Tests
- `server/cardLook.test.ts`: new "card look fixes" block (7 tests) + 3 updated pins.
- `server/boardLeadsLookPins.test.ts`: claimer pin updated to the shared LeadClaimer.
- Button pins in `baseboardCommandBar`, `baseboardSameHeader`, `baseboardUtility`, `boardLeadsPanel`, `boardTasksPanel`
  and `baseboardBoardParity` tests put back to the pre-card-look wiring.
- Full offline suite compared with the card-look baseline; tsc 579; build OK; guard self-test 70/70;
  protected files unchanged.

## Rollback
- **Code:** fixes 1-4 went live as `913b2f3ff`; to undo only item 5 (the buttons), redeploy `913b2f3ff`.
  To undo everything in this note, redeploy `b8e022504`.
- **Database:** nothing to undo. No database changes.
