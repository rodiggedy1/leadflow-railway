// Leads panel "New look", pinned bar and link pills on boards (owner-approved 2026-12-21: "change the leads design back
// to this version", "pin section is not the right design", "posting links ... too dark"). Offline, no data.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { leadRowStatus, leadRowWaiting, leadTown } from "../client/src/baseboard/leadsPanelModel";
import type { LeadBoardEntry } from "../client/src/components/leadFollowUpModel";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const RUNTIME = read("client/src/baseboard/BoardLeadsRuntime.tsx");
const PANEL_CSS = read("client/src/baseboard/baseboard-leads-panel.css");
const BOARD_CSS = read("client/src/baseboard/baseboard-board.css");

const entry = (over: Partial<LeadBoardEntry>) => ({ group: "act_now", actNowReason: null, followUp: null, callbackAtMs: null, ...over }) as unknown as LeadBoardEntry;
const base = { booked: false, claimed: false, textKind: "new", entry: null, dueLabel: "tomorrow 9:00 AM" } as const;

describe("lead row status (dot and word)", () => {
  it("shows Booked first, then the board's reason, then the follow-up date, then the text status", () => {
    expect(leadRowStatus({ ...base, booked: true, entry: entry({ actNowReason: "replied" }) })).toEqual({ kind: "status", label: "Booked", tone: "booked" });
    expect(leadRowStatus({ ...base, textKind: "booked" })).toEqual({ kind: "status", label: "Booked", tone: "booked" });
    expect(leadRowStatus({ ...base, entry: entry({ actNowReason: "replied" }) })).toEqual({ kind: "status", label: "Replied", tone: "replied" });
    expect(leadRowStatus({ ...base, entry: entry({ actNowReason: "missed_call" }) })).toEqual({ kind: "status", label: "Called us", tone: "called" });
    expect(leadRowStatus({ ...base, entry: entry({ actNowReason: "follow_up_due" }) })).toEqual({ kind: "status", label: "Follow-up due", tone: "due" });
    expect(leadRowStatus({ ...base, entry: entry({ actNowReason: "callback_due" }) })).toEqual({ kind: "status", label: "Callback due", tone: "due" });
    expect(leadRowStatus({ ...base, entry: entry({ actNowReason: "call_due" }) })).toEqual({ kind: "status", label: "Call due", tone: "due" });
    expect(leadRowStatus({ ...base, entry: entry({ group: "follow_up", followUp: { dueAtMs: 1 } as never }) })).toEqual({ kind: "status", label: "Follow-up tomorrow 9:00 AM", tone: "follow" });
    expect(leadRowStatus({ ...base, entry: entry({ group: "follow_up", callbackAtMs: 1 }) })).toEqual({ kind: "status", label: "Callback tomorrow 9:00 AM", tone: "follow" });
    expect(leadRowStatus({ ...base, textKind: "replied" })).toEqual({ kind: "status", label: "Replied", tone: "replied" });
    expect(leadRowStatus(base)).toEqual({ kind: "status", label: "New", tone: "new" });
  });

  it("shows \"Maya texted\" only when Maya sent the last text and nobody has claimed the lead", () => {
    expect(leadRowStatus({ ...base, textKind: "texted" })).toEqual({ kind: "ai", label: "Maya texted" });
    expect(leadRowStatus({ ...base, textKind: "texted", claimed: true })).toEqual({ kind: "status", label: "Texted", tone: "replied" });
  });
});

describe("red waiting time", () => {
  it("is red only while the lead waits on us and is unclaimed", () => {
    expect(leadRowWaiting({ ...base })).toBe(true);
    expect(leadRowWaiting({ ...base, textKind: "texted" })).toBe(false);
    expect(leadRowWaiting({ ...base, claimed: true })).toBe(false);
    expect(leadRowWaiting({ ...base, booked: true })).toBe(false);
    expect(leadRowWaiting({ ...base, textKind: "booked" })).toBe(false);
    expect(leadRowWaiting({ ...base, entry: entry({ actNowReason: "replied" }) })).toBe(true);
    expect(leadRowWaiting({ ...base, entry: entry({ actNowReason: null }) })).toBe(false);
    expect(leadRowWaiting({ ...base, claimed: true, entry: entry({ actNowReason: "missed_call" }) })).toBe(false);
  });

  it("town is the part before the first comma", () => {
    expect(leadTown("Silver Spring, MD 20910")).toBe("Silver Spring");
    expect(leadTown("Arlington")).toBe("Arlington");
    expect(leadTown(null)).toBe("");
    expect(leadTown(undefined)).toBe("");
  });
});

describe("row markup", () => {
  it("name on line 1 (plus the Thumbtack Bought / Not bought mark, owner 2026-12-24), the job on line 2, status dot + source + town on line 3", () => {
    expect(RUNTIME).toContain('<span className="bb-tp-title">\n            <span className="bb-tp-titletext">{lead.name}</span>\n            {bought ? <span className={`bb-lp-tt is-${bought.tone}`}>{bought.label}</span> : null}\n          </span>');
    expect(RUNTIME).toContain('{what ? <span className="bb-tp-line">{what}</span> : null}');
    expect(RUNTIME).toContain('<span className={`bb-lp-st is-${rowStatus.tone}`}>{rowStatus.label}</span>');
    expect(RUNTIME).toContain('<img className="bb-lp-aiface" src={mayaPhoto} alt="" aria-hidden="true" />');
    expect(RUNTIME).toContain("const mayaPhoto = teammatePhoto(\"Maya\");");
    expect(RUNTIME).toContain('<span className="bb-lp-where" title={lead.unlisted ? FOUND_LEAD_HINT : undefined}>');
    expect(RUNTIME).not.toContain("bb-lp-badge");
  });

  it("time on top (red dot when waiting), then Claim or the claimer's photo and first name", () => {
    expect(RUNTIME).toContain('<small className={`bb-lp-time${waiting ? " is-hot" : ""}`}>{waiting ? <i aria-hidden="true" /> : null}{timeText}</small>');
    expect(RUNTIME.indexOf("{right}\n          {lead.claimedBy ?")).toBeGreaterThan(0);
    expect(RUNTIME).toContain('<span className="bb-lp-ownname">{mine ? "You" : firstName(lead.claimedBy)}</span>');
    expect(RUNTIME).toContain('title={`Claim ${lead.name}`} onClick={() => data.claimLead(lead)}>Claim</button>');
  });

  it("tabs: Follow-ups count is a red badge; one line under the tabs with the coming-up note", () => {
    expect(RUNTIME).toContain('cls: lists.now.length ? "is-hot" : ""');
    expect(RUNTIME).toContain('<p className="bb-lp-hint">{hint}{lists.upcoming.length > 0 ? <em>+{lists.upcoming.length} follow-up');
    expect(PANEL_CSS).toContain("/* ---- \"New look\" lead rows");
  });
});

describe("pinned bar and link pills on boards", () => {
  const block = BOARD_CSS.slice(BOARD_CSS.indexOf("/* Pinned bar and link pills"));

  it("pinned bar is the light cream strip (prototype pinnedstrip) and keeps its height when opened", () => {
    expect(block).toContain(".bb-root .bb-board.ccc-live.ccc-widget-app .ccc-pin { flex: 0 0 auto;");
    expect(block).toContain("border: 1px solid #e3e0d7; border-radius: 10px; background: #faf9f5;");
    expect(block).toContain(".ccc-pin > button:not(.ccc-live-pins-more)");
  });

  it("link pills are pale green with green text", () => {
    expect(block).toMatch(/\.ccc-live-link-chip[^}]*background: #eef5f1;[^}]*color: #2f5a48;/);
  });

  it("every new rule is scoped to boards, so the old Command Chat page keeps its own look", () => {
    const selectors = block.replace(/\/\*[\s\S]*?\*\//g, "").split("}").map(rule => rule.split("{")[0]).join(",").split(",").map(s => s.trim()).filter(Boolean);
    expect(selectors.length).toBeGreaterThan(5);
    for (const selector of selectors) expect(selector, selector).toMatch(/^\.bb-root \.bb-board(-side)?[ .]/);
    // The old page's dark pin and link styles are untouched.
    expect(read("client/src/pages/command-chat-crm-review.css")).toContain("background:linear-gradient(95deg,rgba(109,94,43,.20),rgba(40,37,27,.44))");
    expect(read("client/src/pages/command-chat-exact-live.css")).toContain("#1d2a3d");
  });
});
