// Lead list fixes (owner-approved 2026-12-15). Offline, invented data only, nothing is sent:
//  1. who called whom (a call is ours unless Quo clearly says the customer called us),
//  2. Claim works again on found and Thumbtack-combined lead cards,
//  3. the All leads / Follow-ups tabs keep blinking until the lead is called or texted by staff,
//  4. new leads nobody has called yet are orange.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { quoCallAttempt } from "./leadCallStore";
import {
  combineThumbtackCards, leadCardTone, leadClaimRoute, leadHandledSince, readLeadTabAlertMemory, updateLeadTabAlerts, writeLeadTabAlertMemory,
  type LeadBoardEntry,
} from "../../client/src/components/leadFollowUpModel";

const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
const T0 = Date.parse("2026-12-15T15:00:00Z");
const entry = (patch: Partial<LeadBoardEntry> = {}): LeadBoardEntry => ({ group: "act_now", actNowReason: "new_not_called", doneReason: null, callCount: 0, talked: false,
  callInProgress: false, nextCall: null, callbackAtMs: null, waitingSinceMs: null, label: "", calls: [], ...patch });
const call = (direction: "outgoing" | "incoming", startedAtMs: number) => ({ callKey: `quo:${startedAtMs}`, source: "quo" as const, direction, startedAtMs,
  durationSec: null, outcome: "no_answer", result: null, callbackAtMs: null, agentName: null, resultNote: null, resultByName: null });

describe("1. who called whom", () => {
  it("a call is ours unless Quo clearly says the customer called us", () => {
    expect(quoCallAttempt({ id: "A1", to: "+12155550101" }, "call.ringing")).toMatchObject({ direction: "outgoing", directionKnown: false, leadPhones: ["2155550101"] });
    expect(quoCallAttempt({ id: "A2", from: "+12155550101" }, "call.ringing")).toMatchObject({ direction: "outgoing", directionKnown: false, leadPhones: ["2155550101"] });
    expect(quoCallAttempt({ id: "A3", direction: "incoming", from: "+12155550101" }, "call.ringing")).toMatchObject({ direction: "incoming", directionKnown: true });
    expect(quoCallAttempt({ id: "A4", direction: "outgoing", to: ["+12155550101"] }, "call.answered")).toMatchObject({ direction: "outgoing", directionKnown: true });
    expect(quoCallAttempt({ id: "A5", to: ["+12155550101"] }, "call.initiated")).toMatchObject({ direction: "outgoing", directionKnown: true });
    expect(quoCallAttempt({ id: "A6", direction: "unknown-value", to: "+12155550101" }, "call.ringing")).toMatchObject({ direction: "outgoing", directionKnown: false });
  });
  it("without a direction, the lead's number is looked for on the 'to' side first, then 'from'; our own line is never a lead", () => {
    expect(quoCallAttempt({ id: "B1", to: "+12155550101", from: "+12155550202" }, "call.ringing")!.leadPhones).toEqual(["2155550101", "2155550202"]);
    expect(quoCallAttempt({ id: "B2", to: [{ phoneNumber: "+12155550101" }] }, "call.ringing")!.leadPhones).toEqual(["2155550101"]);
    expect(quoCallAttempt({ id: "B3", from: "+12028519290" }, "call.ringing")).toBeNull();
    expect(quoCallAttempt({ id: "B4" }, "call.ringing")).toBeNull();
  });
});

describe("2. Claim on found and combined lead cards", () => {
  it("an ordinary chat-card lead is unchanged", () => {
    expect(leadClaimRoute({ sessionId: 5 })).toEqual({ claimFoundSessionId: null, unclaimMessageId: null, unclaimFoundSessionId: null });
  });
  it("a found lead claims and unclaims through its conversation", () => {
    expect(leadClaimRoute({ unlisted: true, sessionId: 5 })).toEqual({ claimFoundSessionId: 5, unclaimMessageId: null, unclaimFoundSessionId: 5 });
  });
  it("a found card combined with a Thumbtack card claims through Thumbtack and unclaims through the Thumbtack card's message", () => {
    expect(leadClaimRoute({ unlisted: true, sessionId: 5, negotiationId: "neg-1", claimMessageId: 812 })).toEqual({ claimFoundSessionId: null, unclaimMessageId: 812, unclaimFoundSessionId: null });
    expect(leadClaimRoute({ unlisted: true, sessionId: 5, negotiationId: "neg-1", claimMessageId: null })).toEqual({ claimFoundSessionId: null, unclaimMessageId: null, unclaimFoundSessionId: 5 });
  });
  it("regression: the Claim button is never switched off for found leads, and a combined card keeps the Thumbtack claim", () => {
    const page = readFileSync("client/src/pages/CommandChatExactLive.tsx", "utf8");
    const claimButton = page.slice(page.indexOf('className={lead.claimedBy ? "is-claimed ccc-live-lead-claim-pill"'));
    expect(claimButton.slice(0, claimButton.indexOf("</button>"))).toContain("disabled={claimPending}");
    expect(page).not.toMatch(/disabled=\{claimPending \|\| Boolean\(lead\.unlisted\)\}/);
    expect(page).toContain("claimedBy: feed.claimedBy ?? found.claimedBy");
    expect(page).toContain("claimedBy: entry.claimedBy ?? null");
    // The combine step itself keeps whatever the page's enrich returns (here: the feed card's claim).
    const feed = { id: 812, name: "Jane Sample", phone: "+12155550101", sessionId: null, sourceLabel: "Thumbtack", claimedBy: "Rohan" };
    const found = { id: -3_000_000_005, name: "Jane Sample", phone: "+12155550101", sessionId: 5, sourceLabel: "Thumbtack", unlisted: true, claimedBy: null as string | null };
    const [combined] = combineThumbtackCards([feed], [found], (f, t) => ({ ...t, id: f.id, unlisted: true, sessionId: f.sessionId, claimedBy: t.claimedBy ?? f.claimedBy }));
    expect(combined).toMatchObject({ id: found.id, unlisted: true, sessionId: 5, claimedBy: "Rohan" });
  });
});

describe("3. tab blinks last until the lead is called or texted by staff", () => {
  const lead = (key: string, receivedAtMs: number, e: LeadBoardEntry | null = entry()) => ({ key, receivedAtMs, entry: e });
  const start = (leads = [lead("1", T0 - HOUR)]) => updateLeadTabAlerts(null, { leads, needingYou: [] }, T0).memory;

  it("the very first look in a browser starts with no blinks", () => {
    const result = updateLeadTabAlerts(null, { leads: [lead("1", T0 - MIN)], needingYou: [{ key: "1", entry: entry({ actNowReason: "replied", waitingSinceMs: T0 - MIN }) }] }, T0);
    expect(result).toMatchObject({ newLeadAlerts: [], followUpAlerts: [] });
    expect(result.memory.seenLeads).toEqual({ "1": T0 });
  });

  it("a new lead blinks All leads, keeps blinking on every refresh, and stops once someone calls it", () => {
    let memory = start();
    const fresh = lead("2", T0 + MIN);
    let result = updateLeadTabAlerts(memory, { leads: [lead("1", T0 - HOUR), fresh], needingYou: [] }, T0 + 2 * MIN);
    expect(result.newLeadAlerts).toEqual(["2"]);
    for (let i = 3; i < 60; i += 10) {
      result = updateLeadTabAlerts(result.memory, { leads: [lead("1", T0 - HOUR), fresh], needingYou: [] }, T0 + i * MIN);
      expect(result.newLeadAlerts).toEqual(["2"]);
    }
    result = updateLeadTabAlerts(result.memory, { leads: [lead("1", T0 - HOUR), lead("2", T0 + MIN, entry({ calls: [call("outgoing", T0 + HOUR)] }))], needingYou: [] }, T0 + 61 * MIN);
    expect(result.newLeadAlerts).toEqual([]);
    memory = result.memory;
    expect(memory.newLeads).toEqual({});
  });

  it("a staff text stops it; an AI text, a call from the lead, or a call before the lead came in do not", () => {
    const memory = start();
    const at = T0 + MIN;
    const check = (e: LeadBoardEntry) => updateLeadTabAlerts(memory, { leads: [lead("2", at, e)], needingYou: [] }, T0 + 5 * MIN).newLeadAlerts;
    expect(check(entry({ lastStaffTextAtMs: at + MIN }))).toEqual([]);
    expect(check(entry({ texts: [{ step: "t1", status: "sent", atMs: at + MIN, reason: null }] }))).toEqual(["2"]);
    expect(check(entry({ calls: [call("incoming", at + MIN)] }))).toEqual(["2"]);
    expect(check(entry({ calls: [call("outgoing", at - DAY)], lastStaffTextAtMs: at - DAY }))).toEqual(["2"]);
  });

  it("booked, lost or closed leads stop blinking; a lead missing only for a moment (list still loading) does not", () => {
    const memory = updateLeadTabAlerts(start(), { leads: [lead("2", T0 + MIN)], needingYou: [] }, T0 + 2 * MIN).memory;
    expect(updateLeadTabAlerts(memory, { leads: [lead("2", T0 + MIN, entry({ group: "done", doneReason: "booked" }))], needingYou: [] }, T0 + 3 * MIN).newLeadAlerts).toEqual([]);
    const briefly = updateLeadTabAlerts(memory, { leads: [], needingYou: [] }, T0 + 3 * MIN);
    expect(briefly.newLeadAlerts).toEqual([]); // not shown while it is off the list…
    expect(updateLeadTabAlerts(briefly.memory, { leads: [lead("2", T0 + MIN)], needingYou: [] }, T0 + 4 * MIN).newLeadAlerts).toEqual(["2"]); // …but back when it returns
    const gone = updateLeadTabAlerts(memory, { leads: [], needingYou: [] }, T0 + 30 * MIN); // lost: off the list for good
    expect(gone.memory.newLeads).toEqual({});
  });

  it("leads that came in while LeadFlow was closed still blink (memory kept in the browser); old leads first seen later do not", () => {
    const storage = new Map<string, string>();
    const store = { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v) };
    writeLeadTabAlertMemory(store, start());
    const reopened = readLeadTabAlertMemory(store);
    expect(reopened).not.toBeNull();
    const later = T0 + 10 * HOUR;
    const result = updateLeadTabAlerts(reopened, { leads: [lead("1", T0 - HOUR), lead("3", T0 + 2 * HOUR), lead("4", T0 - 5 * DAY)], needingYou: [] }, later);
    expect(result.newLeadAlerts).toEqual(["3"]);
    expect(readLeadTabAlertMemory({ getItem: () => "not json" })).toBeNull();
    expect(readLeadTabAlertMemory({ getItem: () => { throw new Error("blocked"); } })).toBeNull();
    expect(() => writeLeadTabAlertMemory({ setItem: () => { throw new Error("full"); } }, result.memory)).not.toThrow();
  });

  it("Follow-ups blinks when a lead moves into Needs you now and keeps blinking until it is called or texted after that", () => {
    const memory = start();
    const due = entry({ actNowReason: "follow_up_due", waitingSinceMs: T0 + 10 * MIN, calls: [call("outgoing", T0 - DAY)] });
    let result = updateLeadTabAlerts(memory, { leads: [lead("1", T0 - HOUR, due)], needingYou: [{ key: "1", entry: due }] }, T0 + 11 * MIN);
    expect(result).toMatchObject({ followUpAlerts: ["1"], newLeadAlerts: [] });
    result = updateLeadTabAlerts(result.memory, { leads: [lead("1", T0 - HOUR, due)], needingYou: [{ key: "1", entry: due }] }, T0 + 2 * HOUR);
    expect(result.followUpAlerts).toEqual(["1"]);
    const texted = { ...due, lastStaffTextAtMs: T0 + 3 * HOUR };
    result = updateLeadTabAlerts(result.memory, { leads: [lead("1", T0 - HOUR, texted)], needingYou: [{ key: "1", entry: texted }] }, T0 + 3 * HOUR);
    expect(result.followUpAlerts).toEqual([]);
    // The same lead needing you again later (it replied) blinks again.
    const replied = entry({ actNowReason: "replied", waitingSinceMs: T0 + 5 * HOUR });
    result = updateLeadTabAlerts(result.memory, { leads: [lead("1", T0 - HOUR, replied)], needingYou: [{ key: "1", entry: replied }] }, T0 + 5 * HOUR + MIN);
    expect(result.followUpAlerts).toEqual(["1"]);
  });

  it("leadHandledSince: only an outgoing call or a staff text at/after the time counts; a closed lead is handled", () => {
    expect(leadHandledSince(null, T0)).toBe(false);
    expect(leadHandledSince(entry({ group: "done", doneReason: "lost" }), T0)).toBe(true);
    expect(leadHandledSince(entry({ calls: [call("outgoing", T0)] }), T0)).toBe(true);
    expect(leadHandledSince(entry({ lastStaffTextAtMs: T0 - 1 }), T0)).toBe(false);
  });

  it("the tab styles: one row, the note under it, and a blink that does not stop by itself", () => {
    const css = readFileSync("client/src/components/lead-follow-up.css", "utf8");
    expect(css).toMatch(/\.ccc-lead-view-tabs button\.is-flashing\{animation:ccc-lead-tab-flash [^}]*infinite\}/);
    expect(css).toMatch(/\.ccc-lead-view-tabs button\{[^}]*white-space:nowrap/);
    const page = readFileSync("client/src/pages/CommandChatExactLive.tsx", "utf8");
    expect(page).toContain('className="ccc-lead-view-note"');
    expect(page).toContain('className={newLeadAlertCount ? "is-flashing" : undefined}');
    expect(page).toContain('className={followUpAlertCount ? "is-flashing" : undefined}');
  });
});

describe("4. new leads nobody has called yet are orange", () => {
  it("the New card uses the same orange as follow-up cards (was green)", () => {
    expect(leadCardTone(entry())).toEqual({ tone: "new", badge: "New", pulse: false });
    const css = readFileSync("client/src/components/lead-follow-up.css", "utf8");
    const rule = (selector: string) => css.match(new RegExp(`${selector.replace(/\./g, "\\.")}\\{([^}]*)\\}`))?.[1];
    expect(rule(".ccc-live .ccc-live-lead-primary.has-tone.is-tone-new")).toBe(rule(".ccc-live .ccc-live-lead-primary.has-tone.is-tone-due"));
    expect(rule(".ccc-lead-tone-badge.is-tone-new")).toBe(rule(".ccc-lead-tone-badge.is-tone-due"));
    expect(css).not.toMatch(/is-tone-new\{[^}]*70,205,130/);
  });
});
