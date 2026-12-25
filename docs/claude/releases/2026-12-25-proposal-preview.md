# Proposal preview card in chat (2026-12-25)

Branch: `claude/proposal-preview-card` (from main 4637a84a). Owner asked for the chat preview of a proposal to look like
their example: a picture of the top of page 1, then a bottom row with a file icon, "<Name> · Proposal", a muted
"Proposal" label and an expand icon at the bottom right. Owner: "let's add the pdf reader and see how it looks?". After
seeing the first version (card + browser PDF viewer below it): "could you just open the cut off version and show the full
version right there without the full pdf thing. it doesn't look good having both of these."

## What changes

1. A proposal PDF in chat now shows as a **card**: a picture of the top of page 1 (drawn from the PDF itself), and a
   bottom row: file icon, **"Jordan Ellis · Proposal"** (the name comes from the PDF's title), "Proposal", and an
   **expand icon** at the bottom right.
2. The **expand icon** (or a click on the picture) grows the same card to show the **whole proposal** (both pages),
   right there in the chat. **No PDF viewer.** Click again (shrink icon) to go back to the top of page 1.
3. Clicking the name opens the PDF in a new tab (same link as the old file chip). The proposal no longer shows a
   second, separate file chip.
4. If the picture cannot be drawn, the card shows just the bottom row ("Cleaning proposal"); the name still opens the
   PDF.
5. The expand icon now sits in the bottom-right corner on the light boards too (it sat right after "Proposal" there).
6. Every other file in chat (morning reports, invoices, etc.) looks exactly as before.

## Restrictions — who asked for what

- ✅ Owner asked: preview card like the example; add the PDF reader; expanded = the full proposal in the same card, no
  PDF viewer.
- ⚠️ My choices: the picture shows the top 53% of page 1 (band, prices, house picture and side details); the PDF
  reader is pdfjs-dist 5.7.284 (Apache-2.0, by Mozilla) rather than the newest 6.x, so it works on older browsers; it
  loads only when a proposal card is on screen, in its own file (a one-line addition to `vite.config.ts`), so no other
  page gets bigger or slower; the old separate file chip for the proposal is removed (the name in the card opens the
  PDF instead); up to 6 pages are drawn (a proposal has 2); links inside the pictures (website, Accept and book) are not
  clickable in chat (the name opens the real PDF, where they work); with no picture there is no expand icon.

## Files

Changed: `client/src/components/CommandChatSlackExtras.tsx` (the card), `client/src/pages/command-chat-exact-live.css`
(card styles; the old PDF-viewer style is removed), `package.json` + `pnpm-lock.yaml` (pdfjs-dist), `vite.config.ts`
(the reader goes in its own file), `server/proposals.test.ts` (wiring check updated).
New: `server/proposalPreviewCard.test.ts`.

## Not touched

No server change, no database change, no scheduled job, nothing sent. The proposal PDF, its link and the booking page
are unchanged.

## Checks

- Offline tests: `proposalPreviewCard` (5), `proposals` (20), `chatFileCard` (4) pass. In
  `commandChatSlackExtrasUi` / `agentTyping`, 3 tests fail exactly as they do on unchanged main (checked).
- Screenshots with an invented proposal, with all of the app's chat styles loaded: light board, dark Command Chat, phone
  width (390px), expanded (both pages in the card, about 1,500px tall) and closed again, and the fallback card. No page
  errors, nothing overflows, the expand icon is 15px from the right edge in every view.
- Type check: 580 (baseline, none new). Build: passes; the PDF reader (416 kB, 123 kB zipped) and its worker are separate
  files; the shared vendor file is the same size as on main.

## Release history

- First version (card + browser PDF viewer below it when expanded): released as 24c69237.
- Second version (expand grows the same card to the full proposal; icon in the corner on light boards): this commit,
  on top of 24c69237.

## Rollback

Code: re-release 24c6923743f89431f575714102115ee8bb8d5a73 (first card version), or
4637a84a9bb1f3709c2ae918875dd50569b349bf (before the card).
Database: nothing to undo (no database change).
