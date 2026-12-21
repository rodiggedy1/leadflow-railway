// Leads side panel and new-lead alert (owner-approved 2026-12-21, demo "Leads side panel"). Offline, invented data only.
// The panel and the alert use the Leads page's data and actions (useBaseboardLeads) and its components; these tests pin
// the new rules (tabs, clocks, when the alert rings) and that every lead action the Leads page has is still reachable.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { LeadBoardEntry } from "../client/src/components/leadFollowUpModel";
import {
  clockText, clockTone, hideAlarmLead, leadOpenForAlarm, leadSourceTone, leadsButtonCount, leadsPanelLists, readNewLeadAlarm,
  shouldRing, updateNewLeadAlarm, writeNewLeadAlarm, type AlarmLead,
} from "../client/src/baseboard/leadsPanelModel";

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const RUNTIME = read("client/src/baseboard/BoardLeadsRuntime.tsx");
const SHELL = read("client/src/baseboard/BbShell.tsx");
const UTILITY = read("client/src/baseboard/BbUtility.tsx");
const PAGE = read("client/src/pages/BaseboardLeads.tsx");
const CSS = read("client/src/baseboard/baseboard-leads-panel.css");

const MIN = 60_000;
const NOW = Date.UTC(2026, 11, 21, 17, 0, 0); // Dec 21 2026, 12:00 PM Eastern

function entry(over: Partial<LeadBoardEntry> = {}): LeadBoardEntry {
  return { group: "act_now", actNowReason: "new_not_called", doneReason: null, callCount: 0, talked: false, callInProgress: false,
    nextCall: null, callbackAtMs: null, followUp: null, waitingSinceMs: null, label: "", calls: [], ...over };
}
let nextId = 1;
function lead(over: Partial<{ id: number; ts: number; receivedAt: number; isBooked: boolean; claimedBy: string | null }> = {}) {
  const id = over.id ?? nextId++;
  return { id, ts: NOW - 10 * MIN, receivedAt: undefined as number | undefined, isBooked: false, claimedBy: null as string | null, ...over };
}

describe("leads panel lists", () => {
  it("New: leads nobody has called yet, newest first (owner, 2026-12-21); booked and lost leads are not there", () => {
    const a = lead({ ts: NOW - 2 * MIN }), b = lead({ ts: NOW - 30 * MIN }), booked = lead({ isBooked: true }), lost = lead(), called = lead();
    const board = new Map<string, LeadBoardEntry>([
      [String(a.id), entry({ waitingSinceMs: NOW - 2 * MIN })],
      [String(b.id), entry({ waitingSinceMs: NOW - 30 * MIN })],
      [String(booked.id), entry()],
      [String(lost.id), entry({ group: "done", actNowReason: null, doneReason: "lost" })],
      [String(called.id), entry({ group: "follow_up", actNowReason: null, callbackAtMs: NOW + 60 * MIN })],
    ]);
    const lists = leadsPanelLists([a, b, booked, lost, called], board, NOW);
    expect(lists.fresh.map((item) => item.id)).toEqual([a.id, b.id]);
    expect(lists.all.map((item) => item.id)).not.toContain(lost.id);
    expect(lists.comingUp.map((item) => item.id)).toEqual([called.id]);
    expect(lists.loaded).toBe(true);
  });

  it("Follow-ups: Overdue (due before today, Eastern) apart from Due now; replies and missed calls are never overdue", () => {
    const yesterday = NOW - 26 * 60 * MIN;
    const late = lead(), today = lead(), replied = lead();
    const board = new Map<string, LeadBoardEntry>([
      [String(late.id), entry({ actNowReason: "callback_due", callbackAtMs: yesterday })],
      [String(today.id), entry({ actNowReason: "call_due", nextCall: { number: 2, dueAtMs: NOW - 20 * MIN } })],
      [String(replied.id), entry({ actNowReason: "replied", waitingSinceMs: yesterday })],
    ]);
    const lists = leadsPanelLists([late, today, replied], board, NOW);
    expect(lists.overdue.map((item) => item.id)).toEqual([late.id]);
    expect(lists.dueNow.map((item) => item.id)).toEqual([replied.id, today.id]);
  });

  it("All: every lead, newest first; before calls and follow-ups load only All is filled", () => {
    const old = lead({ ts: NOW - 60 * MIN }), fresh = lead({ ts: NOW - MIN });
    const lists = leadsPanelLists([old, fresh], null, NOW);
    expect(lists.all.map((item) => item.id)).toEqual([fresh.id, old.id]);
    expect(lists.fresh).toEqual([]);
    expect(lists.loaded).toBe(false);
  });

  it("the Leads button counts unclaimed new leads plus follow-ups that need someone now", () => {
    const one = lead(), mine = lead({ claimedBy: "Dana" }), due = lead();
    expect(leadsButtonCount({ fresh: [one, mine], overdue: [due], dueNow: [] })).toBe(2);
  });
});

describe("waiting clock", () => {
  it("green under 5 minutes, amber to 15, red after", () => {
    expect(clockTone(4 * MIN + 59_000)).toBe("ok");
    expect(clockTone(5 * MIN)).toBe("warn");
    expect(clockTone(15 * MIN)).toBe("late");
  });
  it("reads m:ss, then hours, then days", () => {
    expect(clockText(42_000)).toBe("0:42");
    expect(clockText(12 * MIN + 5_000)).toBe("12:05");
    expect(clockText(80 * MIN)).toBe("1h 20m");
    expect(clockText(50 * 60 * MIN)).toBe("2d");
    expect(clockText(-5_000)).toBe("0:00");
  });
  it("picture colour by source", () => {
    expect(leadSourceTone("Thumbtack")).toBe("tt");
    expect(leadSourceTone("Website quote")).toBe("web");
    expect(leadSourceTone("Bark")).toBe("bark");
    expect(leadSourceTone("Yelp")).toBe("other");
  });
});

describe("new-lead alert: when it rings", () => {
  const alarmLead = (key: string, over: Partial<AlarmLead> = {}): AlarmLead => ({ key, receivedAtMs: NOW - MIN, phone: `+1202555${key.padStart(4, "0")}`, open: true, ...over });

  it("the first look in a browser never rings for the leads already there", () => {
    const first = updateNewLeadAlarm(null, [alarmLead("1"), alarmLead("2")], NOW);
    expect(first.ringing).toEqual([]);
    expect(first.fresh).toEqual([]);
  });

  it("a new lead rings at once, keeps ringing, and stops when it is claimed, booked or closed", () => {
    const first = updateNewLeadAlarm(null, [alarmLead("1")], NOW);
    const arrived = updateNewLeadAlarm(first.memory, [alarmLead("1"), alarmLead("2")], NOW + 1_000);
    expect(arrived.fresh).toEqual(["2"]);
    expect(arrived.ringing).toEqual(["2"]);
    const still = updateNewLeadAlarm(arrived.memory, [alarmLead("1"), alarmLead("2")], NOW + 61_000);
    expect(still.ringing).toEqual(["2"]);
    expect(still.fresh).toEqual([]);
    const claimed = updateNewLeadAlarm(still.memory, [alarmLead("1"), alarmLead("2", { open: false })], NOW + 70_000);
    expect(claimed.ringing).toEqual([]);
  });

  it("still rings when the AI already texted the lead (texts do not matter, only claim, booked or closed)", () => {
    const entryTexted = entry({ texts: [{ step: "t1", status: "sent", atMs: NOW, reason: null }], lastStaffTextAtMs: null });
    expect(leadOpenForAlarm({ claimedBy: null, isBooked: false }, entryTexted)).toBe(true);
    expect(leadOpenForAlarm({ claimedBy: "Marco", isBooked: false }, entryTexted)).toBe(false);
    expect(leadOpenForAlarm({ claimedBy: null, isBooked: true }, entryTexted)).toBe(false);
    expect(leadOpenForAlarm({ claimedBy: null, isBooked: false }, entry({ group: "done", doneReason: "lost" }))).toBe(false);
  });

  it("several new leads ring longest waiting first; Hide for me hides one in this browser only", () => {
    const first = updateNewLeadAlarm(null, [], NOW);
    const two = updateNewLeadAlarm(first.memory, [alarmLead("5", { receivedAtMs: NOW - 2 * MIN }), alarmLead("6", { receivedAtMs: NOW - 9 * MIN })], NOW);
    expect(two.ringing).toEqual(["6", "5"]);
    const hidden = updateNewLeadAlarm(hideAlarmLead(two.memory, "6", NOW), [alarmLead("5"), alarmLead("6")], NOW + 5_000);
    expect(hidden.ringing).toEqual(["5"]);
  });

  it("the same person under a new card id does not ring twice; leads older than 3 days do not ring", () => {
    const first = updateNewLeadAlarm(null, [alarmLead("7", { phone: "+12025550188" })], NOW);
    const moved = updateNewLeadAlarm(first.memory, [alarmLead("-3000000099", { phone: "(202) 555-0188" })], NOW + 30_000);
    expect(moved.ringing).toEqual([]);
    const old = updateNewLeadAlarm(first.memory, [alarmLead("8", { receivedAtMs: NOW - 4 * 24 * 60 * MIN })], NOW);
    expect(old.ringing).toEqual([]);
  });

  it("rings again every minute; a second tab does not ring a moment after the first", () => {
    expect(shouldRing({ ringing: 0, fresh: 0, lastRingAt: 0, nowMs: NOW })).toBe(false);
    expect(shouldRing({ ringing: 1, fresh: 1, lastRingAt: NOW - 1_000, nowMs: NOW })).toBe(false);
    expect(shouldRing({ ringing: 1, fresh: 1, lastRingAt: NOW - 5_000, nowMs: NOW })).toBe(true);
    expect(shouldRing({ ringing: 1, fresh: 0, lastRingAt: NOW - 30_000, nowMs: NOW })).toBe(false);
    expect(shouldRing({ ringing: 1, fresh: 0, lastRingAt: NOW - 60_000, nowMs: NOW })).toBe(true);
  });

  it("the browser memory survives a reload and ignores anything unreadable", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); } };
    const { memory } = updateNewLeadAlarm(null, [alarmLead("1")], NOW);
    writeNewLeadAlarm(storage, memory);
    expect(readNewLeadAlarm(storage)).toEqual(memory);
    store.set("leadflow.newLeadAlarm.v1", "{not json");
    expect(readNewLeadAlarm(storage)).toBeNull();
  });
});

describe("wiring: same data, same actions, one right-hand panel at a time", () => {
  it("the shell loads the leads panel after the page shows, only for someone signed in, beside the Tasks button", () => {
    expect(SHELL).toContain('const BoardLeadsRuntime = lazy(() => import("./BoardLeadsRuntime"));');
    expect(SHELL).toContain("{signedIn ? <UtilityLeadsButton onOpen={toggleLeads} active={leadsOpen} count={leadsSummary.count} ringing={leadsSummary.ringing} /> : null}");
    expect(SHELL).toContain("<UtilityTasksLink onOpen={onOpenTasks ?? toggleOwnTasks} active={tasksActive} />");
    expect(SHELL).toContain("const aside = leadsOpen ? null : pageAside;");
    expect(SHELL).toContain("if (onOpenTasks && tasksOpenRef.current) onOpenTasks();");
    expect(SHELL).toContain("if (tasksActive && !tasksWereOpen.current) setLeadsOpen(false);");
    expect(UTILITY).toContain('className={`bb-tasksbtn bb-leadsbtn${active ? " is-active" : ""}`}');
  });

  it("uses the Leads page's data and actions; adds no server calls of its own except the call-notes check", () => {
    expect(RUNTIME).toContain("const data = useBaseboardLeads();");
    expect(RUNTIME).not.toMatch(/\.useMutation\(/);
    expect(RUNTIME.match(/trpc\.[\w.]+\.useQuery\(/g)).toEqual(["trpc.voice.getLeadCallNotesAvailability.useQuery("]);
    expect(PAGE).toContain("export function LeadPanel(");
    expect(PAGE).toContain("export function BookingAmountDialog(");
  });

  it("every lead action of the Leads page is reachable from the panel", () => {
    for (const snippet of [
      "data.claimLead(lead)", "void data.unclaimLead(lead)", "void data.callLead(lead)", "data.openText(lead)",
      "data.requestLeadBooked(lead)", "void data.unbookLead(lead)", "<LeadFollowUpStrip entry={entry} lead={lead}", "<LeadLostUndoBar ",
      "<LeadPanel lead={details}", "<BookingAmountDialog ", "<LeadCallNotesDialog ", "<SmsConversationDrawer ", 'className="ccc-app ccc-live bb-root bb-leads-text"',
    ]) expect(RUNTIME, snippet).toContain(snippet);
  });

  it("the alert: Claim & call, Claim & text, View, Hide for me, +N more, Taken by, and the owner's three rules on screen", () => {
    for (const snippet of ["Claim &amp; call", "Claim &amp; text", ">View</button>", "Hide for me", "+{leads.length - 1} more", "Taken by {taken.by}",
      "Rings again every minute until someone claims it · everyone signed in sees this"]) expect(RUNTIME, snippet).toContain(snippet);
    expect(RUNTIME).toContain("const MUTE_KEY = \"ops_notification_muted\";");
    expect(RUNTIME).toContain('tag: `cmd-lead-${lead.id}`');
  });

  it("styles: scoped to the Baseboard shell; phone width and reduced motion handled", () => {
    const selectors = CSS.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "")
      .split("}").map((block) => block.split("{")[0]!.trim())
      .filter((head) => head && !head.startsWith("@")).flatMap((head) => head.split(",").map((part) => part.trim()));
    expect(selectors.length).toBeGreaterThan(40);
    for (const selector of selectors) expect(selector).toMatch(/^\.bb-root[ .]/);
    expect(CSS).toContain("@media (max-width: 720px)");
    expect(CSS).toContain("@media (prefers-reduced-motion: reduce)");
  });
});
