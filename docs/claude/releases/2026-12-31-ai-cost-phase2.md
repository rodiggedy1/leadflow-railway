# AI cost, Phase 2: combined tools and code-run steps (2026-12-31)

Goes on top of main 621d23668 (Phase 1). The owner: "Proceed with Phase 2: combined tools and deterministic execution.
Build investigate_customer and resolve_card. Target two AI calls per typical card instead of 4.6. AI decides what needs to
happen; code executes, verifies and completes the work. Preserve all existing autonomous actions, approval rules, tools and
data access. Keep Felix paused." Phase 1 is unchanged.

## What changes

1. **resolve_card (AI teammates working a card).** A new card tool next to finish_card. Once the AI knows what needs doing,
   it gives the whole plan in one call: the steps (each one a tool it already has, with that tool's input) and how the card
   ends (finish_card's own fields). Code then runs each step through the very same path as if the AI had called that tool
   itself (every check runs: texts, emails, calls and payment links wait on the card for a person's click; nobody is called
   twice; nothing sent twice; no prices from a card; booking changes through the autopilot; money and fee questions stay
   open), and then finishes the card exactly as finish_card does (items ticked only when really done, task closed,
   receipt, fold). Everything worked: no further AI call. A step didn't work (an error, or the action says it failed):
   nothing after it runs, the card is not finished, and the AI gets what was done, what failed and what didn't run, once,
   to decide. finish_card and every separate tool still work exactly as before.
2. **investigate_customer (every board).** One lookup by phone that returns, in one answer, the board's own lookups the AI
   usually asks for one by one: records (read_customer), open tasks, booking notes, calls and board history (default), plus
   on request upcoming visits, invoices, emails and cleaning photos. Optional `since` (a day). Each part comes from the same
   lookup the AI would call itself, with the same page-access check; one part that fails says so inside that part. The
   separate lookups stay.
3. **Lookups asked for together run together.** When the AI asks for several lookups in one step (in a card, a Command Chat
   answer and the morning check), they run at the same time; the answers come back in the order asked. Anything that acts,
   and the tools that put something on the reply (documents, photos, record cards, reports, invoice PDFs), run one after
   another as before.
4. **Morning check and meeting opening: one call less each.** Once the teammate has sent its morning report (or the opening
   line), the run ends; before, one more AI call was made only to answer "OK". The morning request now also asks for every
   lookup at once in one step.
5. **Card instructions:** one sentence added to the card's "when you're done" line (first pickup and look-again) saying
   resolve_card does it all in one call and finish_card still works the same way.

Expected: a simple card 1 AI call, a typical card 2, a complex one 3 or more (it can still look up anything, as often as it
needs). No new limits.

## Not changed

- Which cards wake an AI, which teammate, when. Every autonomous action and every approval rule. Felix's pause. The models
  and effort settings. Every tool and every record the AI can read (one tool added). Phase 1's changes.
- Instinct (customer texts), Madison (calls), the webhooks, the call list and the task list files.
- No database change, no new setting, no schema change, no customer-facing wording.

## Tests

- `server/aiCostPhase2.test.ts` (offline, 17): lookups run together and keep their order; mixed steps run in order; several
  actions from one tool are all recorded; resolve_card runs steps in order then finishes, stops at a failed step (done /
  failed / not run), refuses finish_card, itself and tools not on the card, needs the finish; investigate_customer's lookups
  and inputs, the name search, per-part errors, bad input; the tool loop's unchanged lines.
- `server/aiCostPhase2.localdb.test.ts` (local TiDB, 6): a card done and finished in one AI call with every action recorded;
  a text to the customer waits for a click (not sent, one call); a price step refused and the AI asked once; a failed
  booking change stops the text after it and the AI decides once; a task card claimed, its item ticked, closed (one call);
  the morning check runs lookups together and ends at the report (2 calls, not 3).
- Existing related suites, the card and morning database tests, full suite, type check (579) and build: as on main.

## Rollback

- **Code:** revert this commit on main (or redeploy the previous main, 621d23668). Everything returns at once.
- **Database:** nothing to undo. This release writes nothing new and changes no table.

## Measuring

As agreed, measured together with the other phases, with `docs/claude/ai-cost/cost-by-kind.sql`.
