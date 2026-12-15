import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { autoTextSummary, callSummary, combineThumbtackCards, followUpStream, latestAutoText, newestFirst, samePerson, withoutLostLeads, unlistedLeadId, waitingLabel, type LeadBoardEntry } from "../client/src/components/leadFollowUpModel";

function entry(partial: Partial<LeadBoardEntry>): LeadBoardEntry {
  return { group: "follow_up", actNowReason: null, doneReason: null, callCount: 0, talked: false, callInProgress: false, nextCall: null, callbackAtMs: null, waitingSinceMs: null, label: "", calls: [], ...partial };
}
const call = (partial: Partial<LeadBoardEntry["calls"][number]>): LeadBoardEntry["calls"][number] => ({
  callKey: "quo:1", source: "quo", direction: "outgoing", startedAtMs: 0, durationSec: null, outcome: "no_answer", result: null, callbackAtMs: null, agentName: null, resultNote: null, resultByName: null, ...partial,
});

describe("Command chat lead list groups (Leads Phase A)", () => {
  it("All leads is newest first, always, whatever the follow-up state (owner, 2026-12-13)", () => {
    const dec6 = { id: 1, ts: Date.UTC(2026, 11, 6) }, dec12 = { id: 2, ts: Date.UTC(2026, 11, 12) }, dec9 = { id: 3, ts: Date.UTC(2026, 11, 9) };
    expect(newestFirst([dec6, dec12, dec9]).map(l => l.id)).toEqual([2, 3, 1]);
  });
  it("lost leads (marked Lost, or a call logged as not interested) leave the list; booked and other leads stay", () => {
    const leads = [1, 2, 3, 4].map(id => ({ id, ts: id }));
    const board = new Map<string, LeadBoardEntry>([
      ["1", entry({ group: "done", doneReason: "lost", label: "Not interested" })],
      ["2", entry({ group: "done", doneReason: "booked" })],
      ["3", entry({ group: "act_now", actNowReason: "new_not_called" })],
    ]);
    expect(withoutLostLeads(leads, board).map(l => l.id)).toEqual([2, 3, 4]);
    expect(withoutLostLeads(leads, null).map(l => l.id)).toEqual([1, 2, 3, 4]); // board not loaded yet: nothing hidden
  });
  it("Follow-ups: replies and missed calls newest first, then calls due (earliest first); coming up by next call; new leads stay in All leads", () => {
    const leads = [1, 2, 3, 4, 5, 6, 7, 8].map(id => ({ id, ts: id * 1000 }));
    const board = new Map<string, LeadBoardEntry>([
      ["1", entry({ group: "act_now", actNowReason: "new_not_called", waitingSinceMs: 500 })],
      ["2", entry({ group: "act_now", actNowReason: "replied", waitingSinceMs: 100 })], // replied long ago
      ["3", entry({ group: "act_now", actNowReason: "replied", waitingSinceMs: 900 })], // replied just now
      ["4", entry({ group: "follow_up", nextCall: { number: 2, dueAtMs: 9_000 } })],
      ["5", entry({ group: "follow_up", callbackAtMs: 3_000 })],
      ["6", entry({ group: "act_now", actNowReason: "call_due", nextCall: { number: 2, dueAtMs: 700 } })],
      ["7", entry({ group: "act_now", actNowReason: "callback_due", callbackAtMs: 600 })],
      ["8", entry({ group: "done", doneReason: "booked" })],
    ]);
    const stream = followUpStream(leads, board);
    expect(stream.now.map(l => l.id)).toEqual([3, 2, 7, 6]);
    expect(stream.upcoming.map(l => l.id)).toEqual([5, 4]);
  });
  it("Thumbtack found leads take the feed's lead price and city, and the same lead is not shown twice", () => {
    type C = { id: number; name: string; phone: string | null; sessionId: number | null; sourceLabel: string; unlisted?: boolean; priceLabel: string | null; location: string | null };
    const feedUnlinked: C = { id: 10, name: "Maya Rivers", phone: null, sessionId: null, sourceLabel: "Thumbtack", priceLabel: "$23.40", location: "Cherry Hill, NJ" };
    const feedLinked: C = { id: 11, name: "Omar Diaz", phone: null, sessionId: 77, sourceLabel: "Thumbtack", priceLabel: "$18.10", location: "Camden, NJ" };
    const quote: C = { id: 12, name: "Maya R", phone: "+12155550199", sessionId: 5, sourceLabel: "Quote", priceLabel: "$189", location: "Philadelphia, PA" };
    const foundMaya: C = { id: -1, name: "Maya R.", phone: "+12155550123", sessionId: 501, sourceLabel: "Thumbtack", unlisted: true, priceLabel: null, location: null };
    const foundOmar: C = { id: -2, name: "Omar Diaz", phone: "+12155550124", sessionId: 502, sourceLabel: "Thumbtack", unlisted: true, priceLabel: null, location: null };
    const foundAva: C = { id: -3, name: "Ava Stone", phone: "+12155550125", sessionId: 503, sourceLabel: "Thumbtack", unlisted: true, priceLabel: null, location: "Voorhees" };
    const foundBark: C = { id: -4, name: "Maya Rivers", phone: "+12155550126", sessionId: 504, sourceLabel: "Bark.com", unlisted: true, priceLabel: null, location: null };
    const result = combineThumbtackCards([feedUnlinked, feedLinked, quote], [foundMaya, foundOmar, foundAva, foundBark],
      (found, feed) => ({ ...feed, id: found.id, unlisted: true, sessionId: found.sessionId, phone: found.phone }));
    expect(result.map(c => c.id)).toEqual([11, 12, -1, -2, -3, -4]); // unlinked feed card 10 is Maya's found card now
    expect(result.find(c => c.id === -1)).toMatchObject({ priceLabel: "$23.40", location: "Cherry Hill, NJ", sessionId: 501, phone: "+12155550123" });
    expect(result.find(c => c.id === -2)).toMatchObject({ priceLabel: "$18.10", sessionId: 502 }); // linked feed card 11 stays too
    expect(result.find(c => c.id === -3)).toMatchObject({ priceLabel: null, location: "Voorhees" }); // no feed match: no price
    expect(result.find(c => c.id === -4)).toMatchObject({ priceLabel: null, sourceLabel: "Bark.com" }); // only Thumbtack cards are matched
    expect(samePerson({ name: "Maya Rivers", phone: "+12155550123" }, { name: "Maya Rivers", phone: "+12155550999" })).toBe(false); // two real numbers must match
    expect(samePerson({ name: "Maya", phone: null }, { name: "Maya", phone: null })).toBe(false); // first name alone is not enough
  });
  it("labels calls and waiting time in plain words", () => {
    expect(callSummary(call({ outcome: "answered", durationSec: 250 }))).toBe("Talked 4 min");
    expect(callSummary(call({ outcome: "no_answer" }))).toBe("no answer");
    expect(callSummary(call({ outcome: "short", result: "voicemail" }))).toBe("Voicemail");
    expect(callSummary(call({ outcome: "office_missed" }))).toBe("office didn't pick up");
    expect(waitingLabel(0, 12 * 60_000)).toBe("12m");
    expect(waitingLabel(0, 125 * 60_000)).toBe("2h 5m");
    expect(waitingLabel(0, 50 * 3_600_000)).toBe("2d");
  });
  it("found leads get ids that cannot collide with chat or Thumbtack cards", () => {
    expect(unlistedLeadId(7)).toBe(-3_000_000_007);
    expect(unlistedLeadId(7)).toBeLessThan(-(2 ** 31));
  });
});

describe("page wiring", () => {
  const page = readFileSync("client/src/pages/CommandChatExactLive.tsx", "utf8");
  const strip = readFileSync("client/src/components/LeadFollowUp.tsx", "utf8");
  it("the lead list reads the board, keeps every existing card and button, and only adds the follow-up strip", () => {
    expect(page).toContain("trpc.leadBoard.board.useQuery(leadBoardInput");
    expect(page).toContain("leads={leadQueueLeads} smsInbox={smsInbox} board={leadBoard}");
    expect(page).toContain("{board?.get(String(lead.id)) && <LeadFollowUpStrip");
    expect(page).toContain("onCall={callLeadFromQueue}"); // the Call button still starts the office bridge as before
    // Claim fix (owner-approved 2026-12-15): Claim is no longer switched off for found leads.
    expect(page).toContain('aria-label={lead.claimedBy ? `Unclaim lead from ${lead.claimedBy}` : "Claim lead"} disabled={claimPending} onClick');
  });
  it("the strip only records results (and uses the existing Mark lost for Not interested); it sends nothing", () => {
    expect(strip).toContain("trpc.leadBoard.saveResult.useMutation()");
    expect(strip).toContain("trpc.leads.markAsLost.useMutation()");
    expect(strip).not.toMatch(/sendSms|sendMessage|startTwilioLeadBridge|opsChat\./);
  });
});

describe("automatic follow-up texts on the lead card and in Settings (Leads Phase B1)", () => {
  it("summarizes each text in plain words", () => {
    expect(autoTextSummary({ step: "t2", status: "sent", atMs: 1, reason: null })).toBe("Text 2 sent");
    expect(autoTextSummary({ step: "offer", status: "skipped", atMs: 1, reason: "replied" })).toBe("Offer text skipped (lead replied)");
    expect(autoTextSummary({ step: "t1", status: "preview", atMs: 1, reason: "preview_mode" })).toBe("Text 1 preview only");
    expect(autoTextSummary({ step: "last", status: "failed", atMs: 1, reason: "send_failed" })).toBe("Last text didn't send");
  });
  it("the card shows the newest text that went out (skipped steps are left out)", () => {
    expect(latestAutoText({ texts: [] })).toBeNull();
    expect(latestAutoText({})).toBeNull();
    const texts = [
      { step: "t1", status: "sent", atMs: 10, reason: null },
      { step: "t2", status: "held", atMs: 20, reason: "not_a_test_number" },
      { step: "offer", status: "skipped", atMs: 30, reason: "too_late" },
    ] as const;
    expect(latestAutoText({ texts: [...texts] })).toMatchObject({ step: "t2" });
  });
  it("the strip shows the latest text and the offer badge; Settings has Off / Preview only / On, test numbers and Run now", () => {
    const strip = readFileSync("client/src/components/LeadFollowUp.tsx", "utf8");
    expect(strip).toContain("{entry.offerSent && <p className=\"ccc-lead-followup-offer\">🏷️ Offer sent: $20 off the first cleaning ($30 if weekly or every 2 weeks). Take it off after they book.</p>}");
    const settings = readFileSync("client/src/pages/SettingsExactLive.tsx", "utf8");
    expect(settings).toContain("<NativeRecurrenceLive /><LeadFollowUpTextsLive />");
    expect(settings).toContain("trpc.leadBoard.setFollowUpTexts.useMutation(");
    expect(settings).toContain("trpc.leadBoard.runFollowUpTextsNow.useMutation(");
    expect(settings).toMatch(/next === "on" && !window\.confirm\(/); // On always asks first
  });
});

describe("Lead list: newest first, Follow-ups tab, found-lead label, Thumbtack price (owner-approved 2026-12-13)", () => {
  const page = readFileSync("client/src/pages/CommandChatExactLive.tsx", "utf8");
  it("All leads shows every lead newest first; Follow-ups is a separate view", () => {
    expect(page).toContain("const orderedLeads = newestFirst(withoutLostLeads(leads, board));");
    expect(page).toContain("const followUps = board ? followUpStream(orderedLeads, board) : null;");
    expect(page).toContain(': orderedLeads.length ? <div className="ccc-live-lead-list">{orderedLeads.map(renderLeadCard)}</div>');
    expect(page).toMatch(/onClick=\{\(\) => setLeadView\("all"\)\}>All leads <b>\{orderedLeads\.length\}<\/b>/);
    // Lead follow-ups (owner-approved 2026-12-13): the count of leads that need you now is a red bubble. Since 2026-12-15
    // "+N follow-ups coming up later" is a note under the tabs instead of inside the Follow-ups button.
    expect(page).toMatch(/onClick=\{\(\) => setLeadView\("followups"\)\}>Follow-ups <b className=\{followUps\.now\.length \? "is-due" : undefined\}>\{followUps\.now\.length\}<\/b><\/button><\/div>\{followUps\.upcoming\.length > 0 && <p className="ccc-lead-view-note">\+\{followUps\.upcoming\.length\} follow-up/);
    expect(page).not.toContain("groupLeadsForBoard");
  });
  it("found leads carry a small grey label", () => {
    expect(page).toContain('{lead.unlisted && <i className="ccc-lead-found-tag" title={FOUND_LEAD_HINT}>{FOUND_LEAD_LABEL}</i>}');
    expect(readFileSync("client/src/components/leadFollowUpModel.ts", "utf8")).toContain('export const FOUND_LEAD_LABEL = "Found lead";');
  });
  it("a Thumbtack found card never shows our quote as its price; the city comes from the lead note", () => {
    expect(page).toContain('const priceLabel = entry.price && sourceLabel !== "Thumbtack" ? (entry.price.startsWith("$") ? entry.price : `$${entry.price}`) : null;');
    expect(page).toContain("const location = entry.address ?? entry.city ?? null;");
  });
});
