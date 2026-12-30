// Owner, 2026-12-29: "you should add the green line to the cards leadflow closes". Cards LeadFlow closed by itself
// (./selfClosing) get the done moment and fold into the green line, like cards an AI teammate finished. Offline, invented data.
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/trpc", () => ({ trpc: {} }));

import { closedNote, LEADFLOW_CLOSER } from "./selfClosingRules";
import { ClaimFoot, ReceiptBelow } from "../client/src/baseboard/BoardCard";
import { CardFold } from "../client/src/baseboard/CardFold";
import { resetFoldChoices, saveFoldChoice } from "../client/src/baseboard/cardFoldModel";
import { LeadFlowDone } from "../client/src/baseboard/DoneReceipt";
import { shouldCelebrate } from "../client/src/baseboard/doneReceiptModel";
import { leadflowClosed, leadflowFold } from "../client/src/baseboard/leadflowClosed";

const MIN = 60_000, NOW = Date.now(), POSTED = NOW - 45 * MIN;
const board = (over: Record<string, unknown> = {}) => JSON.stringify({ cleanerJobId: 7, boardCard: { claimedBy: null, claimedAt: null, doneBy: LEADFLOW_CLOSER, doneAt: NOW - 5 * MIN, note: closedNote("team arrived 9:12 AM"), v: 1, ...over } });
beforeEach(() => { vi.stubGlobal("React", React); resetFoldChoices(); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("which cards count as closed by LeadFlow", () => {
  it("reads the reason LeadFlow saved, without the words the line already says", () => {
    expect(leadflowClosed(board(), POSTED)).toEqual({ reason: "Team arrived 9:12 AM", at: NOW - 5 * MIN, startedAt: POSTED });
  });

  it("a booking change that now matches counts too", () => {
    const meta = JSON.stringify({ kind: "moved", resolution: { outcome: "matched", by: LEADFLOW_CLOSER, at: NOW } });
    expect(leadflowClosed(meta, POSTED)).toEqual({ reason: "LeadFlow now matches Launch27", at: NOW, startedAt: POSTED });
  });

  it("open cards, cards a person or a teammate closed, and unreadable ones don't", () => {
    for (const meta of [null, "", "{}", "LeadFlow {broken", "null", board({ doneBy: null }), board({ doneBy: "Jo Park" }), board({ doneBy: "Maya" }),
      JSON.stringify({ resolution: { outcome: "kept", by: "Jo Park", at: NOW }, note: "LeadFlow" })]) expect(leadflowClosed(meta, POSTED), String(meta)).toBeNull();
  });
});

describe("on the board", () => {
  const closed = leadflowClosed(board(), POSTED)!;
  const html = (info = leadflowFold(closed)) => renderToStaticMarkup(React.createElement(CardFold, { cardKey: "card:5", info } as never,
    React.createElement("div", null, "Full card"), React.createElement(LeadFlowDone, { closed, cardId: 5 })));

  it("once you've scrolled past it: just the green line with the reason, and a button that opens the card", () => {
    saveFoldChoice("card:5", "folded");
    const out = html();
    expect(out).not.toContain("Full card");
    expect(out).toContain("Team arrived 9:12 AM");
    expect(out).toContain("40 minutes · closed by LeadFlow");
    expect(out).toContain('title="Open card"');
  });

  it("until then the whole card is open with its DONE stamp, even when it closed before you opened the page", () => {
    const out = html();
    expect(out).toContain("Full card");
    expect(out).toContain("DONE</text>");
    expect(out).toContain('aria-expanded="true"');
    expect(shouldCelebrate(closed.at, NOW, new Set(), "card:5")).toBe(true);
  });

  it("the card doesn't say Done twice, and a card a person closed keeps its own Done line", () => {
    const claim = { state: { claimedBy: null, claimedAt: null, doneBy: "Jo Park", doneAt: NOW, note: "Called them", v: 1 }, mine: false, busy: false, error: null, run: () => undefined };
    const foot = (below: boolean) => renderToStaticMarkup(React.createElement(ReceiptBelow.Provider, { value: below }, React.createElement(ClaimFoot, { claim } as never)));
    expect(foot(true)).toBe("");
    expect(foot(false)).toContain("Called them");
  });

  it("wired in the feed: a teammate's own finish stays theirs, a card left for a person is LeadFlow's once it closes it", () => {
    const page = readFileSync(new URL("../client/src/pages/CommandChatExactLive.tsx", import.meta.url), "utf8");
    expect(page).toContain('const byLeadFlow = followDone && followDone.state !== "needs_you" ? null : leadflowClosed(message.metadata, message.ts);');
    // `keepOpen ? null :` first: My Home change cards never fold (owner, 2026-12-30); every other card as before.
    expect(page).toContain("info={keepOpen ? null : byLeadFlow ? leadflowFold(byLeadFlow) : followDone ?");
    expect(page).toContain("byLeadFlow ? <LeadFlowDone closed={byLeadFlow} cardId={message.id} /> : followDone");
  });
});
