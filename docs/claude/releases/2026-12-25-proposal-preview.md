# Proposal preview card in chat (2026-12-25)

Branch: `claude/proposal-preview` (from main 4637a84a). Owner asked for the chat preview of a proposal to look like
their example: a picture of the top of page 1, then a bottom row with a file icon, "<Name> · Proposal", a muted
"Proposal" label and an expand icon at the bottom right. Owner: "actually don't change the full screen version of it
then, just fix the preview version of it", then "let's add the pdf reader and see how it looks?".

## What changes

1. A proposal PDF in chat now shows as a **card**: a picture of the top of page 1 (drawn from the PDF itself), and a
   bottom row: file icon, **"Jordan Ellis · Proposal"** (the name comes from the PDF's title), "Proposal", and an
   **expand icon** at the bottom right.
2. The **expand icon** (or a click on the picture) opens the same large inline PDF view as before. Click again to
   close it. **The expanded view is unchanged.**
3. Clicking the name opens the PDF in a new tab (same link as the old file chip). The proposal no longer shows a
   second, separate file chip.
4. If the picture cannot be drawn, the card shows just the bottom row ("Cleaning proposal" + expand icon), which still
   works.
5. Every other file in chat (morning reports, invoices, etc.) looks exactly as before.

## Restrictions — who asked for what

- ✅ Owner asked: preview card like the example; expanded view unchanged; add the PDF reader.
- ⚠️ My choices: the picture shows the top 53% of page 1 (band, prices, house picture and side details); the PDF
  reader is pdfjs-dist 5.7.284 (Apache-2.0, by Mozilla) rather than the newest 6.x, so it works on older browsers; it
  loads only when a proposal card is on screen, in its own file (a one-line addition to `vite.config.ts`), so no other
  page gets bigger or slower; the old separate file chip for the proposal is removed (the name in the card opens the
  PDF instead).

## Files

Changed: `client/src/components/CommandChatSlackExtras.tsx` (the card), `client/src/pages/command-chat-exact-live.css`
(card styles; the expanded view's style is unchanged), `package.json` + `pnpm-lock.yaml` (pdfjs-dist), `vite.config.ts`
(the reader goes in its own file), `server/proposals.test.ts` (wiring check updated).
New: `server/proposalPreviewCard.test.ts`.

## Not touched

No server change, no database change, no scheduled job, nothing sent. The proposal PDF, its link and the booking page
are unchanged.

## Checks

- Offline tests: `proposalPreviewCard` (4), `proposals` (20), `chatFileCard` (4) pass. In
  `commandChatSlackExtrasUi` / `agentTyping`, 3 tests fail exactly as they do on unchanged main (checked).
- Screenshots with an invented proposal: light board, dark Command Chat, phone width (390px), expanded, and the
  fallback card. No page errors, nothing overflows.
- Type check: 580 (baseline, none new). Build: passes; the PDF reader (416 kB, 123 kB zipped) and its worker are separate
  files; the shared vendor file is the same size as on main.

## Rollback

Code: re-release main 4637a84a9bb1f3709c2ae918875dd50569b349bf.
Database: nothing to undo (no database change).
