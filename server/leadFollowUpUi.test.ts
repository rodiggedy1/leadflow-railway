import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { callSummary, groupLeadsForBoard, unlistedLeadId, waitingLabel, type LeadBoardEntry } from "../client/src/components/leadFollowUpModel";

function entry(partial: Partial<LeadBoardEntry>): LeadBoardEntry {
  return { group: "follow_up", actNowReason: null, doneReason: null, callCount: 0, talked: false, callInProgress: false, nextCall: null, callbackAtMs: null, waitingSinceMs: null, label: "", calls: [], ...partial };
}
const call = (partial: Partial<LeadBoardEntry["calls"][number]>): LeadBoardEntry["calls"][number] => ({
  callKey: "quo:1", source: "quo", direction: "outgoing", startedAtMs: 0, durationSec: null, outcome: "no_answer", result: null, callbackAtMs: null, agentName: null, resultNote: null, resultByName: null, ...partial,
});

describe("Command chat lead list groups (Leads Phase A)", () => {
  it("puts replies and missed calls first, then the longest wait; unchecked new leads on top", () => {
    const leads = [1, 2, 3, 4, 5, 6].map(id => ({ id, ts: id * 1000 }));
    const board = new Map<string, LeadBoardEntry>([
      ["1", entry({ group: "act_now", actNowReason: "new_not_called", waitingSinceMs: 500 })],
      ["2", entry({ group: "act_now", actNowReason: "new_not_called", waitingSinceMs: 100 })],
      ["3", entry({ group: "act_now", actNowReason: "replied", waitingSinceMs: 900 })],
      ["4", entry({ group: "follow_up", nextCall: { number: 2, dueAtMs: 9_000 } })],
      ["5", entry({ group: "follow_up", callbackAtMs: 3_000 })],
      // 6 has no entry yet (arrived since the last check)
    ]);
    const groups = groupLeadsForBoard(leads, board);
    expect(groups.act_now.map(l => l.id)).toEqual([6, 3, 2, 1]);
    expect(groups.follow_up.map(l => l.id)).toEqual([5, 4]);
    expect(groups.done).toEqual([]);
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
    expect(page).toContain("disabled={claimPending || Boolean(lead.unlisted)}");
  });
  it("the strip only records results (and uses the existing Mark lost for Not interested); it sends nothing", () => {
    expect(strip).toContain("trpc.leadBoard.saveResult.useMutation()");
    expect(strip).toContain("trpc.leads.markAsLost.useMutation()");
    expect(strip).not.toMatch(/sendSms|sendMessage|startTwilioLeadBridge|opsChat\./);
  });
});
