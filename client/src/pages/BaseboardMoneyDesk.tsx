// Money Desk page (owner, 2026-12-28: "it should be a page … in the left nav after threads"): the cohort studio from the
// owner's demo, on its own page. The Money Desk board stays a normal board chat; this page shows that same chat.
import { BbShell } from "@/baseboard/BbShell";
import { MoneyDeskStudio } from "@/baseboard/MoneyDeskStudio";
import "@/baseboard/baseboard-board.css";

export default function BaseboardMoneyDesk() {
  return (
    <BbShell active="money">
      <MoneyDeskStudio />
    </BbShell>
  );
}
