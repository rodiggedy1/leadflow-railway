// Leads side panel and new-lead alert (owner-approved 2026-12-21, demo "Leads side panel"). Offline, invented data only.
// The panel and the alert use the Leads page's data and actions (useBaseboardLeads) and its components; these tests pin
// the new rules (tabs, clocks, when the alert rings) and that every lead action the Leads page has is still reachable.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { followUpStream, newestFirst, withoutLostLeads, type LeadBoardEntry } from "../client/src/components/leadFollowUpModel";
import {
  clockText, clockTone, hideAlarmLead, leadCameIn, leadOpenForAlarm, leadSourceTone, leadsButtonCount, leadsPanelLists, personPhoto, readNewLeadAlarm,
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

describe("leads panel lists (exactly Command Chat's lead column, owner 2026-12-21)", () => {
  const CHAT = read("client/src/pages/CommandChatExactLive.tsx");
  it("All leads: every lead newest first, lost leads left out; Follow-ups: Needs you now then Coming up, same order as Command Chat", () => {
    const a = lead({ ts: NOW - 2 * MIN }), b = lead({ ts: NOW - 6 * 24 * 60 * MIN }), booked = lead({ isBooked: true, ts: NOW - 5 * MIN }), lost = lead(), called = lead({ ts: NOW - 40 * MIN }), replied = lead({ ts: NOW - 90 * MIN });
    const board = new Map<string, LeadBoardEntry>([
      [String(a.id), entry({ waitingSinceMs: NOW - 2 * MIN })],
      [String(b.id), entry({ waitingSinceMs: NOW - 6 * 24 * 60 * MIN })],
      [String(booked.id), entry({ group: "done", actNowReason: null, doneReason: "booked" })],
      [String(lost.id), entry({ group: "done", actNowReason: null, doneReason: "lost" })],
      [String(called.id), entry({ group: "follow_up", actNowReason: null, callbackAtMs: NOW + 60 * MIN })],
      [String(replied.id), entry({ actNowReason: "replied", waitingSinceMs: NOW - 30 * MIN })],
    ]);
    const leads = [b, called, a, booked, lost, replied];
    const lists = leadsPanelLists(leads, board);
    const ordered = newestFirst(withoutLostLeads(leads, board));
    const stream = followUpStream(ordered, board);
    expect(lists.all).toEqual(ordered);
    expect(lists.all.map((item) => item.id)).toEqual([a.id, booked.id, called.id, replied.id, b.id]);
    expect(lists.now).toEqual(stream.now);
    expect(lists.upcoming).toEqual(stream.upcoming);
    expect(lists.loaded).toBe(true);
    // Command Chat builds its column the same way.
    expect(CHAT).toContain("const orderedLeads = newestFirst(withoutLostLeads(leads, board));");
    expect(CHAT).toContain("const followUps = board ? followUpStream(orderedLeads, board) : null;");
  });

  it("before calls and follow-ups load, only All leads is filled", () => {
    const old = lead({ ts: NOW - 60 * MIN }), fresh = lead({ ts: NOW - MIN });
    const lists = leadsPanelLists([old, fresh], null);
    expect(lists.all.map((item) => item.id)).toEqual([fresh.id, old.id]);
    expect(lists.now).toEqual([]);
    expect(lists.loaded).toBe(false);
  });

  it("the Leads button shows the same number as Command Chat's Leads tab (follow-ups that need someone now)", () => {
    const one = lead(), two = lead();
    expect(leadsButtonCount({ now: [one, two] })).toBe(2);
    expect(CHAT).toContain("followUpStream(leadQueueLeads, leadBoard).now.length");
  });

  it("the panel has Command Chat's two tabs and wording; All leads opens first", () => {
    expect(RUNTIME).toContain('useState<LeadsPanelTab>("all")');
    expect(RUNTIME).toContain('label: "All leads"');
    expect(RUNTIME).toContain('label: "Follow-ups"');
    expect(RUNTIME).not.toContain('label: "New"');
    expect(RUNTIME).toContain('lists.loaded ? "Newest first" : "Quote forms and Thumbtack · newest first"');
    expect(RUNTIME).toContain("coming up later");
    expect(RUNTIME).toContain("Needs you now");
    expect(RUNTIME).toContain("No replies, missed calls, follow-ups or calls due right now.");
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
    expect(SHELL).toContain("{signedIn ? <UtilityLeadsButton onOpen={() => toggleCardList(\"leads\")} active={cardList === \"leads\" || leadsOpen} count={leadsSummary.count} ringing={leadsSummary.ringing} waitingSince={leadsSummary.waitingSince} /> : null}");
    expect(RUNTIME).toContain("extra={<button type=\"button\" onClick={() => { onCloseList(); onOpen(); }}>All leads</button>}");
    expect(SHELL).toContain("<UtilityTasksLink onOpen={() => toggleCardList(\"tasks\")} active={cardList === \"tasks\" || tasksActive} />");
    expect(SHELL).toContain("const aside = leadsOpen ? null : pageAside;");
    expect(SHELL).toContain("if (onOpenTasks && tasksOpenRef.current) onOpenTasks();");
    expect(SHELL).toContain("if (tasksActive && !tasksWereOpen.current) { setLeadsOpen(false); setCardList(null); }");
    expect(UTILITY).toContain('className={`bb-tasksbtn bb-leadsbtn${active ? " is-active" : ""}`}');
  });

  it("uses the Leads page's data and actions; adds no server calls of its own except the call-notes check and the shared photo list", () => {
    expect(RUNTIME).toContain("const data = useBaseboardLeads();");
    expect(RUNTIME).not.toMatch(/\.useMutation\(/);
    // The photo list is the top bar's own (same query, same cache), so it adds no extra request while the top bar is up.
    expect(RUNTIME.match(/trpc\.[\w.]+\.useQuery\(/g)).toEqual(["trpc.opsChat.getAllAgentPhotoMap.useQuery(", "trpc.voice.getLeadCallNotesAvailability.useQuery("]);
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

describe("tight rows and teammate photos (owner, 2026-12-21: \"tighten up the three lines and add the photos and nothing else\")", () => {
  it("finds a teammate's photo by name, in any letter case, and nothing for someone without one", () => {
    const photos = { "Krystle Hart": "https://example.invalid/k.jpg", "Rohan G": "https://example.invalid/r.jpg", "No Photo": null };
    expect(personPhoto(photos, "Krystle Hart")).toBe("https://example.invalid/k.jpg");
    expect(personPhoto(photos, " rohan g ")).toBe("https://example.invalid/r.jpg");
    expect(personPhoto(photos, "No Photo")).toBeNull();
    expect(personPhoto(photos, "Somebody Else")).toBeNull();
    expect(personPhoto(undefined, "Krystle Hart")).toBeNull();
  });

  it("rows and the Taken alert show the person's photo from the same photo list the top bar uses (letters only without one)", () => {
    expect(RUNTIME).toContain("trpc.opsChat.getAllAgentPhotoMap.useQuery");
    expect(RUNTIME).toContain("<PersonFace name={lead.claimedBy} mine={mine} photoFor={photoFor} />");
    expect(RUNTIME).toContain("<PersonFace name={taken.who} photoFor={photoFor} />");
    // "New look" (owner-approved 2026-12-21): photo plus first name ("You" for you) under the time; full name on hover.
    expect(RUNTIME).toContain('<span className="bb-tp-whoname" title={mine ? "You" : lead.claimedBy}');
    expect(RUNTIME).toContain('<span className="bb-lp-ownname">{mine ? "You" : firstName(lead.claimedBy)}</span>');
    expect(UTILITY).toContain("trpc.opsChat.getAllAgentPhotoMap.useQuery");
  });

  it("each of the three lines stays on one line, for Leads rows only (the Tasks panel keeps its own rows)", () => {
    expect(CSS).toContain(".bb-root .bb-lp-item .bb-tp-title { height: 19px; overflow: hidden; }");
    expect(CSS).toContain(".bb-root .bb-lp-item .bb-tp-line { display: block; margin-top: 1px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }");
    expect(CSS).toContain(".bb-root .bb-lp-item .bb-lp-sub { flex-wrap: nowrap; margin-top: 1px; overflow: hidden; }");
    expect(read("client/src/baseboard/baseboard-tasks-panel.css")).not.toContain("bb-lp-item");
  });
});

// Opened lead card (owner-approved 2026-12-21, demo "Lead card": "seems a little unfinished"). Layout only: same buttons,
// same actions, one Claim, plain info line, one even button row.
describe("opened lead card: one card, one Claim, one even button row", () => {
  it("'came in' reads today / yesterday / a date, and nothing when the time is unknown", () => {
    const now = new Date(2026, 11, 21, 13, 0).getTime();
    expect(leadCameIn(new Date(2026, 11, 21, 9, 14).getTime(), now)).toBe("Came in today 9:14 AM");
    expect(leadCameIn(new Date(2026, 11, 20, 18, 5).getTime(), now)).toBe("Came in yesterday 6:05 PM");
    expect(leadCameIn(new Date(2026, 11, 15, 8, 0).getTime(), now)).toBe("Came in Tue, Dec 15, 8:00 AM");
    expect(leadCameIn(0, now)).toBe("");
    expect(leadCameIn(Number.NaN, now)).toBe("");
  });

  it("the button row has Call, Text, Book, Details and no second Claim; Claim stays top right, Unclaim is a link", () => {
    // Card look (owner-approved 2026-12-31): one button row on the card: Call, Claim (or Text), and when opened Text, Book,
    // Details and the Unclaim link. One Claim only.
    const row = RUNTIME.slice(RUNTIME.indexOf("function LeadRow("), RUNTIME.indexOf("function NewLeadAlert("));
    const acts = row.slice(row.indexOf("buttons={<>"), row.indexOf("</> : null}\n        </>} />"));
    expect(acts).toContain("void data.callLead(lead)");
    expect(acts).toContain("{rowClaim ? textButton : null}");
    expect(row).toContain('const textButton = lead.phone ? <button type="button" onClick={() => data.openText(lead)}><MessageSquare aria-hidden="true" />Text</button> : null;');
    expect(acts).toContain("data.requestLeadBooked(lead)");
    expect(acts).toContain("onDetails(lead)");
    expect(row.match(/>Claim<\/button>/g)).toHaveLength(1);
    expect(row).toContain('const second = rowClaim ? <button type="button" className={lead.phone ? undefined : "is-primary"} disabled={data.claimPending} title={`Claim ${lead.name}`} onClick={() => data.claimLead(lead)}>Claim</button>');
    expect(RUNTIME).toContain('{lead.claimedBy || !rowClaim ? <button type="button" className="bb-acard-link" disabled={data.claimPending}');
    expect(RUNTIME).toContain('onClick={() => lead.claimedBy ? void data.unclaimLead(lead) : data.claimLead(lead)}>{lead.claimedBy ? `✓ ${mine ? "You" : firstName(lead.claimedBy)} · Unclaim` : "Claim"}</button> : null}');
    expect(row).toContain('<dl className="bb-acard-facts">');
    expect(row).toContain("<LeadFollowUpStrip entry={entry} lead={lead} onSaved={data.refreshBoard} onNotice={data.showNotice} onLost={onLost} />");
    expect(RUNTIME).not.toContain("bb-lp-facts");
  });

  it("styles: one background, solid Claim when open, white call box unless flagged, even row; side panel only", () => {
    expect(CSS).toContain(".bb-root .bb-lp-item.is-open { border-radius: 14px; background: #f4f3ee; box-shadow: inset 0 0 0 1px #e8e6de; }");
    expect(CSS).toContain(".bb-root .bb-lp-item.is-open .bb-tp-claim { border-color: #315a49; background: #315a49; color: #ffffff; }");
    expect(CSS).toContain(".ccc-lead-followup:not(.is-act_now):not(.is-follow_up) { border-color: #e7e5dd; background: #ffffff; }");
    expect(CSS).toContain(".bb-root .bb-lp-item .bb-tp-acts.bb-lp-acts { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 8px; }");
    expect(CSS).toContain(".bb-root .bb-lp-item .bb-leads-strip .ccc-lead-followup-count { display: block;");
  });

  it("the call-count line is hidden everywhere else (Command Chat and the Leads page look unchanged)", () => {
    expect(read("client/src/components/lead-follow-up.css")).toContain(".ccc-lead-followup-count{display:none}");
    expect(read("client/src/components/LeadFollowUp.tsx")).toContain('<small className="ccc-lead-followup-count" aria-hidden="true">{entry.callCount} of {LEAD_PLAN_CALLS} calls made</small>');
    expect(read("client/src/baseboard/baseboard-leads-reuse.css")).not.toContain("ccc-lead-followup-count");
  });
});
