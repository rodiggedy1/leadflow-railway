# AI cost, Phase 1: less loaded upfront, everything one lookup away (2026-12-31)

Goes on top of main 0b0e1552d. The owner: "Approved. Build Phase 1 now. The overarching principle is full access to information,
minimal context loaded upfront. Do not remove information, tools, intelligence or existing functionality." Felix stays paused;
every autonomous rule is unchanged; no new approval steps; no hard limits on what the AI can read.

## What changes (AI teammates working a card: first pickup and look-agains)

1. **Card rules move into the saved instructions.** The 39-item card playbook and the "always leave for a person" list were
   written into every card's first message. They are now one part of the AI's instructions, word for word, saved for an hour
   (prompt cache) and shared by every card and teammate. The card's message says where they are. Hand-offs between teammates
   are unchanged (they never carried the playbook).
2. **A card summary instead of the full records dump.** Before, a card started with the customer's whole file pasted in,
   mostly the entire text conversation. Now it starts with the same file with every record in full (bookings, open tasks,
   memory, contact, reading rules) and, of the text conversation: the whole of it when it is 20 messages or fewer; otherwise
   the first message, the 10 before the card opened and everything since. The note says how many are not shown and how to
   get them: `read_customer` with section "conversation" (or `since` a day). `earlierMessagesOmitted`, which Instinct's
   reading rules already explain, gives the count.
3. **Board activity on a card is about this card and this customer.** The last 3 days of the board were pasted in whole. Now
   only the lines about this card, its thread, the same phone or conversation, or the customer's name or number, with the
   replies under them. The note says how many other lines there are and that `board_history` has them (and anything older).
   Command Chat messages (not cards) are unchanged.
4. **Organised tool answers.**
   - `read_customer` takes optional `section` ("conversation" or "records") and `since` (a day). Asked as before, it answers
     exactly as before.
   - `look_up_data`: one record with many very long values (one came to 648,000 characters) now stays within one answer: the
     start of each long value while there is room, then for the rest how to read them (`SUBSTRING`), as was already done for
     the values that were shown. Nothing is cut that can't be read; any value can still be read in full.
   - `board_history` matches the words in what a message says and its saved values, not the names of its saved fields (a
     search for "card" or "task" no longer matches every card). A message already given by `board_history` earlier in the
     same request is listed again as one short line ("already shown above").
5. **Re-reads.** A lookup asked again in the same request that comes back the same except for a few values (the clock, one
   new message) is given as "the same as your earlier answer, except" with those values. Exactly the same answers were
   already pointed to. Anything with more than 20 changes is given in full, as before.

## Not changed

- Which cards wake an AI, which teammate, when; the autonomous actions and every approval rule (texts and calls still wait
  for a person's click; change_booking autopilot as it was). Felix's pause. The models and effort settings.
- Every tool and every record the AI can read. Command Chat conversations with Maya. Instinct (customer texts), Madison
  (calls), the inbound-text webhook, the call list and the task list files.
- No database change, no new setting, no schema change, no customer-facing wording.

## Rollback

- **Code:** revert this commit on main (or redeploy the previous main, 0b0e1552d). Everything returns at once.
- **Database:** nothing to undo. This release writes nothing new and changes no table.

## Measuring

As agreed, measured together with the later phases, with `docs/claude/ai-cost/cost-by-kind.sql`.
