# Release: Baseboard board fixes (display only)

Prepared 2026-12-18 at the owner's request ("Update staging with this so you have everything on staging and then
prepare one big production push"). Nothing here goes live until the owner runs the normal release. Claude cannot
push to `main`.

- **Branch:** `claude/board-fixes-3`, at the commit that adds this note.
- **Base:** built directly on production `main` at `17bfd36e` (the Baseboard + lockout release from earlier today).
  It is a straight fast-forward with no merge, and `main` has nothing the branch lacks.
- **Same as staging?** Yes. Staging (`9f389e41`) has exactly this app code. The only differences:
  - staging-only support files (invented data, test tools, staging docs) stay off production;
  - this branch also carries notes and tests that main already has (`CLAUDE.md` parity rule,
    `docs/claude/baseboard/PARITY.md`, `server/baseboard*Parity.test.ts`).
- With this release, production has everything that is on staging.

## What staff will see change
Almost everything is on the **new Baseboard boards** (`/admin/boards/...`). The old pages look and work as they do today,
with one exception: a label rename.

**On the boards:**
- **Mentions:** `@mentions` of a teammate show in blue with the full name, in everyone's messages. Mention alerts and
  the mentions list work as before.
- **Photos:** people (staff, customers, teams) have round photos in the conversation. The AI teammates keep the
  rounded square.
- **Replies:** replying on a board shows a light card with the person's photo above the typing line.
- **Dates:** real date dividers (Today / Yesterday / Wed, Dec 16) replace the fixed "Today".
- **Cards with full context:**
  - **"Needs a manager":** shows the customer, their phone, their next cleaning and their newest text. Buttons: Text,
    Call, Customer profile, Open conversation and Resolve.
  - **Confirmation replies:** Felix explains the reply. The card shows the customer, the cleaning and the exact reply.
    Buttons: Text, Call and Customer profile. There is no Confirmation Calls link.
  - **New bookings:**
    - "New booking" alarms: Maya says "Congrats, there was a new booking folks…". The alarm also shows on the Sales
      board.
    - An AI booking with a card link is announced by the Sales AI, with a payment follow-up note and a "Card link
      sent" chip.
  - **Super Alerts** read as clean paragraphs.
  - **Answered calls:** Maya's line says what the call was about (hang-up, booked, quote, callback, cancel,
    voicemail).
  - **AI teammate lines:** warmer wording, with the same facts.
- **Texts the AI already handled:**
  - The cleaner's or customer's own text stays on the board.
  - Maya's task card then says what it was about and what was already done. For example: "Krystle texted that the
    team is running about 15 minutes late for Jane's cleaning. I already let Jane know 👍".
  - If it still needs a person, Maya says exactly what is left.
- **No duplicate reply cards:** when Maya's task already covers a customer's reply, the separate "Confirmation reply"
  card is replaced by the customer's own text.
- **Missed messages:**
  - Each board remembers where you stopped reading.
  - When you come back after being away, a bar says "N new messages since you were away · Show", and Show scrolls to
    the red "New messages" line.
  - New messages that arrive while you are scrolled up show an "N new messages" button.

**On the old pages:**
- **Draft label renamed.** On the SMS page, CS Inbox and the World-Class Reply panel, the AI draft's badge says
  "Suggested reply" instead of "World-class draft" or "World-class response". The Baseboard Inbox's + menu item says
  "Suggest a reply". The drafts work exactly as before. The "World-Class" buttons and the panel title keep their names.
- Nothing else changes on the old Command Chat page (`/admin/command-chat`). An independent review of every line
  confirmed this (see Checks).

## What the server does differently
- **One new read-only lookup, `opsChat.boardReadState`.** When a board opens, it reads where you stopped reading. It
  uses the same table and function as Command Chat's existing read marker, and it writes nothing.
- **No other changes:**
  - no database changes and no migration;
  - no change to scheduled jobs, texts, calls, AI instructions, payments or integrations;
  - no new settings.

## Checks done
All offline (no internet, no keys).
- **Full test suite:** 102 failing files, all on `main`'s existing list of 102; **no new failures**. More than 13,000
  tests pass.
- **Type check:** 581 errors, the same as `main`; none new.
- **Build:** succeeds on both this branch and the staging copy.
- **Board tests:** the new board tests and the page-parity tests pass.
- **Browser check** with invented data (screenshots sent to the owner): the away notice, the kept texts, Maya's
  explanation lines, and no duplicate reply card.
- **Old Command Chat page:** an independent line-by-line review of every change found **nothing different** on
  `/admin/command-chat`:
  - the new lookup, the "away" notice and the duplicate-card hiding are all switched off there;
  - its "Jump to unread" notice still reads as before;
  - all new styles apply only inside the boards.
  - Two small wording helpers now also run on that page, but they change no data and nothing they produce is shown there.
- **Staging:** deployed there (`9f389e41`) on 2026-12-18. The owner should look at the boards on staging before
  releasing.

## Release steps (owner)
1. **Backup (optional).** This release changes no data, so a database backup is not required. Taking one in TiDB Cloud
   is still a good habit.
2. **Confirm the starting point:** `main` on GitHub is still `17bfd36e`. If not, stop and tell Claude.
3. **Pick a quiet time.** A deploy restarts the app, so texts arriving during the switchover can be answered a few
   minutes late.
4. **Release** the tip of `claude/board-fixes-3` with `scripts/push-main-safe.sh` from your Mac, as usual. It is a
   fast-forward of `main`.
5. **Check right after:**
   - `/admin/command-chat` looks as usual;
   - `/admin/boards/mib-command` loads;
   - an `@mention` shows in blue.

## Rollback
- **Code:** Railway → Production → Deployments → redeploy the previous successful deployment (`17bfd36e`). The
  `pre-production-…` tag the release script creates marks that commit.
- **Database:** nothing to undo. This release writes no new data and changes no tables.
