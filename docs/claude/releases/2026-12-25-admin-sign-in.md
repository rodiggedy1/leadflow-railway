# One sign-in page for the admin site — 2026-12-25

Branch `claude/admin-sign-in`, from main `356f921a` (includes the voice input fix).

## What the owner asked
- "make the site the main site … for the people that are logging in. what's the worldclass way?"
- "do not touch cleaner portal or customer portal. This is for the main admin site."
- "i need one login page for all signed out people" / "one path like a worldclass site"
- "they should land in command board not home"

## What changes (production-visible)
1. New page `/admin/sign-in`, in the boards' look. It uses the same email + password check as before (`/api/agents/login`, unchanged).
2. Anyone signed out on any `/admin…` or `/agent` page is sent to `/admin/sign-in`. After signing in they go straight back
   to the page they were opening (for example a board link from an alert).
3. With no page in mind, people land on the Command board (`/admin/boards/mib-command`).
4. `/admin` now goes to the Command board (it used to go to the old AI Center).
5. Staff whose page permissions leave out the AI Center still land on their first allowed page, exactly as before
   (the existing permission guard decides).
6. "Sign out" on the boards goes to the sign-in page (it used to go to the agent page).
7. Opening the sign-in page while already signed in goes straight on.
8. After sign-in, only addresses on the admin site are accepted; anything else (another website) goes to the Command board.

## What does NOT change
- Cleaner portal (`/portal-v2`, `/cleaner`) and customer pages (`/my-home`, booking, pay and invoice links): untouched.
- Passwords, accounts, the login check on the server, cookies, how long people stay signed in, page permissions: unchanged.
  Nobody is logged out by this release.
- Manus owner login keeps working: someone signed in that way counts as signed in.
- Old pages (AI Center, Command Chat, agent workspace, dashboards) still open at their own addresses; their old sign-in
  screens are left in the code but no longer appear, because signed-out people are sent to the one sign-in page first.
- No server change, no database change, no scheduled jobs, no texts/calls/payments, no environment variables.

## Restrictions — ✅ owner asked / ⚠️ my choice
- ✅ Cleaner portal and customer pages not included.
- ✅ One sign-in page for every signed-out person on the admin site.
- ✅ Land on the Command board.
- ⚠️ Return-to-page after sign-in (the "world-class" part of the plan).
- ⚠️ Only admin-site addresses accepted as the return page (stops a link sending someone to another website).
- ⚠️ Staff without the AI Center permission land on their first allowed page (keeps today's behaviour for them).
- ⚠️ A network error while checking who is signed in never sends anyone away.

## Files
- NEW `client/src/lib/adminSignIn.ts` — rules: which pages need sign-in, safe return address, signed-out check.
- NEW `client/src/components/AdminSignInGate.tsx` — sends signed-out people to the sign-in page.
- NEW `client/src/pages/AdminSignIn.tsx`, `client/src/pages/admin-sign-in.css` — the sign-in page.
- `client/src/App.tsx` — sign-in route, gate around the routes, `/admin` → Command board through the permission guard.
- `client/src/baseboard/BbShell.tsx` — Sign out goes to the sign-in page.
- NEW `server/adminSignIn.test.ts` (11 tests); `server/boardFeedStore.test.ts` — one expectation updated (sign-out address).

## Tests
- `server/adminSignIn.test.ts`: 11/11 pass (pages covered, cleaner/customer pages excluded, return addresses, outside
  websites refused, Manus login counts, wiring).
- 75 nearby test files (routes, boards' shell, permissions, cleaner and customer portal contracts): no new failures
  compared with main. The only file that failed only on the branch was `boardFeedStore.test.ts`, which checked the old
  sign-out address; updated, now passes.
- Type check: 580 errors, same as baseline. Build: passes.
- Local browser click-through with invented accounts (all API answers faked locally, nothing real contacted), 9 cases:
  signed-out board link → sign-in → back to the same board; `/admin` → sign-in → Command board; old AI Center → back to
  it; `/agent` → back to it; limited staff → their first allowed page; already signed in → Command board; outside website
  as return address → Command board; wrong password shows "Invalid email or password"; cleaner portal and customer
  portal: no redirect.

## Release (owner, on the Mac)
Live main when prepared: `356f921ac31342b5d5fd0af2ec6ff14e4d9745a6`. Tag name `pre-production-20261225-admin-sign-in` was free.

```bash
cd ~/leadflow-railway
```
```bash
git fetch origin
```
```bash
git checkout -B claude/admin-sign-in origin/claude/admin-sign-in
```
```bash
scripts/push-main-safe.sh 356f921ac31342b5d5fd0af2ec6ff14e4d9745a6 pre-production-20261225-admin-sign-in
```

After deploy, check:
1. In a private window open quote.maidinblack.com/admin → the new sign-in page → sign in → the Command board.
2. Sign out from the boards' menu → the sign-in page.
3. While signed out, open a board link (for example /admin/leads-board) → sign in → you are back on that board.
4. Signed in, open quote.maidinblack.com/admin/command-chat → you land on the Command board.

## Rollback
- Code: redeploy the previous main (`356f921a`) — the tag `pre-production-20261225-admin-sign-in` marks it.
- Database: nothing to undo (no database change).

## Added: old Command Chat address opens the Command board (owner, 2026-12-25)

- `/admin/command-chat` now forwards to `/admin/boards/mib-command`, keeping the rest of the address (a `?thread=` link opens that thread on the board).
- Every in-app link that said "Command Chat" therefore lands on the board. No links were edited.
- The old page's code is still in the app but can no longer be opened. No hidden way back (owner's choice). The desktop-alerts on/off switch was not moved to the board (owner's choice).
- No server, database or scheduled-job change. The old page had no server jobs of its own; its screen only ran while a tab had it open.
- Test: `server/adminSignIn.test.ts` ("old Command Chat address").
- Rollback, code: put back `component={AdminCommandChatExactLiveRoute}` on the `/admin/command-chat` route in client/src/App.tsx, or redeploy the previous main. Database: nothing.

## Added: the Command board stops loading three lists it never shows (owner, 2026-12-25)

- On the board (and the other boards built the same way), open issues, today's bookings and the email list are no longer loaded. They fed only the numbers row hidden on the board since Dec 18 and the old page's left-hand email list.
- Measured in a test browser over 90 seconds: 276 requests before, 252 after; only those three dropped (to zero).
- Still loaded because the board uses them: texts list (team texts, opening a customer's texts, new-text alerts), calls (call cards), leads (Sales board cards and bell notices).
- Screen-only change in client/src/pages/CommandChatExactLive.tsx. No server or database change.
- Tests: `server/adminSignIn.test.ts` ("Command board skips lists it never shows"); `server/baseboardEmailsParity.test.ts` updated to the new line.
- Rollback, code: remove `&& layout !== "board"` from those three lines, or redeploy the previous main. Database: nothing.
