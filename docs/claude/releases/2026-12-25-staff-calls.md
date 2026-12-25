# 2026-12-25 — Calls between office staff (like Slack huddles), with Daily

Branch: `claude/staff-calls`: two plain commits (no merge commits) on top of main
`1941d87c7aa13bc1431613d8f5772e7236f119ac` (search-box release).

## What it does (owner-approved 2026-12-25: "Approve calls plan"; video wanted too)
1. A green 📞 button at the top of each private conversation in Command Chat (classic page and the boards). It only
   shows when calls are set up (the `DAILY_API_KEY` setting) and the other person is on the active staff list.
2. The other person sees "Incoming call from …" at the top of any Baseboard page or the Command Chat page, with a ring
   and Join / Decline. If their tab is in the background and they turned on desktop alerts in Command Chat, they also
   get a desktop pop-up. Unanswered after 45 seconds, it stops ringing.
3. The call opens in a small window at the bottom right (can be made bigger): mute, camera on/off, share screen and
   leave are Daily's own buttons. Calls start voice-only; each person can turn their camera on.
4. When the call ends, one line is added to the private conversation: "📞 Call · 12 min", "📞 Missed call" or
   "📞 Declined call" (an ordinary private message from the person who called).
5. Nothing is recorded or transcribed. Call rooms are private, for two people, and close themselves after an hour
   (closed straight away when the call ends).

Office staff only (Command Chat sign-in); cleaners can't call. One call at a time; calling someone already on a call
says "… is on another call." Pressing 📞 while that person is calling you answers their call.

## How it works
- Server `server/staffCalls.ts`: asks Daily (api.daily.co) for a private room and one join pass per person. Ringing is
  kept in memory, like "typing…" — no database table. A server restart forgets a ringing call (call again); a call
  that is going on keeps going (it runs on Daily).
- Router `server/opsChatRouter.ts`: `staffCallState`, `startStaffCall`, `answerStaffCall`, `declineStaffCall`,
  `leaveStaffCall` — all signed-in Command Chat procedures. The live update when a call line is added is the same
  as for any private message (`{ channel: "dm" }`, no names).
- Screen `client/src/components/StaffCalls.tsx` + `staff-calls.css`: 📞 button, ring box, call window. The page checks
  for ringing every 4 seconds (2 during a call), also in background tabs; once a minute while calls aren't set up.
  Daily's call screen loads only when a call starts.
- Mounted in `client/src/baseboard/BbShell.tsx` (all Baseboard pages) and `client/src/pages/CommandChatExactLive.tsx`
  (classic Command Chat page); button in `client/src/components/CommandChatSlack.tsx`.
- `package.json` / `pnpm-lock.yaml`: `@daily-co/daily-js` 0.85.0 listed directly. It was already installed (the Vapi
  voice package uses the same version), so nothing new is downloaded and the lockfile only gains 3 lines.

## Settings (owner)
- `DAILY_API_KEY` — from the Daily dashboard (Developers → API key). Add it on **staging first**. Without it, nothing
  appears and nothing calls Daily. Claude never sees the key.
- Free plan: 10,000 participant-minutes a month (a 10-minute call between 2 people = 20 minutes).

## Checks
- New tests `server/staffCalls.test.ts`: 18 passing (room and pass requests, no recording, ringing, answer, decline,
  missed, one line per call, room closed, permissions, one call at a time, Daily failure shows a plain sentence, wiring).
- Existing chat tests: same failures as main (9, all already failing). One test's fake server list gained the two new
  call functions.
- Full offline suite: main 743 failed / 14,225 passed; this branch 743 failed / 14,243 passed — the same failing tests
  (all already failing on main), plus the 18 new ones passing.
- Type check: 580 (baseline). Build: OK.
- Not tested here: a real call (Daily can't be reached from Claude's sandbox). Test on staging with two people.

## Also in this release: board private-message links (owner, 2026-12-25: "Fix board DM links")
- On the boards, a name under **Direct messages** in the sidebar, or a private message in the 🔔 bell, now opens that
  conversation in the MIB Command board's side panel (link `/admin/boards/mib-command?dm=<staff number>`, never an
  email; the number is taken off the address once it opens). Before, both jumped to the classic Command Chat page.
- Unchanged: the classic page, the "Command Chat" menu item and the + beside Direct messages (still the classic page).
- Screen only: no server or database change. Tests: `server/boardDmLinks.test.ts` (4 passing). Board, chat and
  Baseboard tests (112 files): 22 failed / 1,510 passed before and after — the same already-failing tests.
  Type check 580; build OK. Not checked in a real browser here.
- Rollback: same as below (code only).

## Staging test (owner, 2 people, 2 computers)
1. Add `DAILY_API_KEY` to the staging service; wait for it to restart.
2. Person A clicks person B under Direct messages on the MIB Command board and presses 📞. B sees the ring box (on any board).
3. B presses Join; both allow the microphone. Try mute, camera, share screen.
4. Hang up. Both see "📞 Call · N min" in the private conversation.
5. Try again and let it ring 45 seconds → "📞 Missed call". Try once more and Decline → "📞 Declined call".

## Release (owner)
```
git fetch origin
git checkout -B claude/staff-calls origin/claude/staff-calls
scripts/push-main-safe.sh 1941d87c7aa13bc1431613d8f5772e7236f119ac pre-production-2026-12-25-staff-calls
```
Then add `DAILY_API_KEY` to production when ready (until then the button stays hidden).

## Rollback
- Quickest: remove `DAILY_API_KEY` — the 📞 button disappears and nothing calls Daily.
- Code: redeploy `1941d87c` (search-box release, the main before this one) in Railway, or use the tag above.
- Database: nothing (no database change; call lines are ordinary private messages and stay).
