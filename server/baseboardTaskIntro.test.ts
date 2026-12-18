// Baseboard task card introductions (owner, 2026-12-18): when the AI made the booking change, Maya says what she did in the
// first person and the card says who approved or confirmed it. Display only; invented names.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { aiActionLine, approvedBy, dayWord, taskIntro, type TaskIntroInput } from "../client/src/baseboard/taskIntro";

const AT = Date.parse("2026-12-17T21:18:00Z"); // Dec 17, 4:18 PM Eastern
const STAFF = { id: "agent:7", name: "Rizalina" };
const AI = { id: "leadflow-ai", name: "LeadFlow AI" };
const record = (o: { type: string; source?: "claude" | "staff"; by?: { id: string; name: string } | null; expected?: any; previous?: any; change?: any; series?: any }): any => ({
  version: 1, taskId: 1, source: o.source ?? "claude", itemId: null, revision: 1, status: "verified",
  request: { type: o.type, visitDate: "2026-12-18", jobId: null, newDate: null, newTime: null, evidenceQuote: null },
  execution: o.by === null ? null : {
    by: o.by ?? STAFF, at: AT, bookingId: 1, jobId: 2, publicBookingNumber: "MIB-1", canonicalVisit: true,
    previous: o.previous ?? { date: "2026-12-18", time: "09:00" },
    expected: { date: "2026-12-18", time: "13:00", arrivalWindow: { start: "13:00", end: "15:00", label: "1-3 PM" }, cancelled: false, ...o.expected },
    availabilityConfirmed: true, lateRescheduleWarning: false, ...(o.change ? { change: o.change } : {}), ...(o.series ? { series: o.series } : {}),
  },
  verification: null, confirmation: null, history: [],
});
const base: TaskIntroInput = { first: "Sheila", name: "Sheila Nelson", done: true, completedBy: "Rizalina", owner: null, record: null, instinct: null, handledWithoutChange: false };

describe("Maya's line for a change the AI made", () => {
  it("days are read from when the change was made (Eastern)", () => {
    expect(dayWord("2026-12-17", AT)).toBe("today");
    expect(dayWord("2026-12-18", AT)).toBe("tomorrow");
    expect(dayWord("2026-12-19", AT)).toBe("Sat, Dec 19");
  });
  it("tells each kind of change in the first person", () => {
    expect(aiActionLine(record({ type: "reschedule_visit" }), "Sheila")).toBe("I scheduled Sheila's appointment for tomorrow, 1 PM–3 PM.");
    expect(aiActionLine(record({ type: "reschedule_visit", expected: { date: "2026-12-19", arrivalWindow: null, time: "10:00" } }), "Sheila")).toBe("I moved Sheila's appointment to Sat, Dec 19, 10 AM.");
    expect(aiActionLine(record({ type: "reschedule_visit", series: { recurrence: "biweekly", moved: [{ jobId: 2, date: "2026-12-19", time: "10:00" }], anchorDate: "2026-12-19", anchorTime: "10:00" }, expected: { date: "2026-12-19", arrivalWindow: null, time: "10:00" } }), "Sheila"))
      .toBe("I moved Sheila's regular cleanings to start Sat, Dec 19, 10 AM.");
    expect(aiActionLine(record({ type: "cancel_visit", expected: { cancelled: true } }), "Sheila")).toBe("I cancelled Sheila's cleaning tomorrow.");
    expect(aiActionLine(record({ type: "cancel_visit", expected: { cancelled: true }, previous: { date: "2026-12-19", time: "09:00" } }), "Sheila")).toBe("I cancelled Sheila's cleaning on Sat, Dec 19.");
    expect(aiActionLine(record({ type: "book_again", expected: { date: "2026-12-22", arrivalWindow: null, time: "09:00" } }), "Sheila")).toBe("All set! I booked Sheila's next cleaning for Tue, Dec 22, 9 AM.");
    const change = (kind: string, extra: any = {}) => ({ kind, scope: "visit", wholeBooking: false, changedJobIds: [2], instructions: null, team: null,
      original: { teamId: null, teamName: null, notesSha: "x" }, continuation: null, protectedJobIds: [], protectedFingerprint: "x", ...extra });
    expect(aiActionLine(record({ type: "skip_visit", change: change("skip_visit") }), "Sheila")).toBe("I skipped Sheila's cleaning tomorrow.");
    expect(aiActionLine(record({ type: "update_instructions", change: change("update_instructions", { instructions: "Shoe covers please" }) }), "Sheila")).toBe("I added the instructions to Sheila's cleaning tomorrow.");
    expect(aiActionLine(record({ type: "update_instructions", change: change("update_instructions", { scope: "future" }) }), "Sheila")).toBe("I added the instructions to Sheila's cleanings from tomorrow on.");
    expect(aiActionLine(record({ type: "reassign_team", change: change("reassign_team", { team: { id: 4, name: "Team Blue" } }) }), "Sheila")).toBe("I changed the team on Sheila's cleaning tomorrow to Team Blue.");
  });
  it("nothing when the AI made no change (not run yet, or staff set it up themselves)", () => {
    expect(aiActionLine(record({ type: "reschedule_visit", by: null }), "Sheila")).toBeNull();
    expect(aiActionLine(record({ type: "reschedule_visit", source: "staff" }), "Sheila")).toBeNull();
    expect(aiActionLine(null, "Sheila")).toBeNull();
  });
  it("the approver is the staff member who ran the change, never the AI", () => {
    expect(approvedBy(record({ type: "reschedule_visit" }))).toBe("Rizalina");
    expect(approvedBy(record({ type: "reschedule_visit", by: AI }))).toBeNull();
  });
});

describe("line and label together", () => {
  it("AI change approved by staff: first person + Approved by", () => {
    expect(taskIntro({ ...base, record: record({ type: "reschedule_visit" }) })).toEqual({ line: "I scheduled Sheila's appointment for tomorrow, 1 PM–3 PM.", chip: "Approved by Rizalina", attention: false });
  });
  it("AI change made on its own: first person; Handled by Instinct until staff confirm it", () => {
    const r = record({ type: "reschedule_visit", by: AI });
    expect(taskIntro({ ...base, record: r, instinct: "handled", done: true, completedBy: "Ana" }).chip).toBe("Confirmed by Ana");
    expect(taskIntro({ ...base, record: r, instinct: "handled", done: false, completedBy: null })).toMatchObject({ line: "I scheduled Sheila's appointment for tomorrow, 1 PM–3 PM.", chip: "Handled by Instinct" });
  });
  it("staff did it themselves: their name, and Confirmed by instead of Done ·", () => {
    expect(taskIntro(base)).toEqual({ line: "Rizalina wrapped up Sheila's request ✅", chip: "Confirmed by Rizalina", attention: false });
    expect(taskIntro({ ...base, record: record({ type: "reschedule_visit", source: "staff" }) }).line).toBe("Rizalina wrapped up Sheila's request ✅");
  });
  it("open tasks keep their wording", () => {
    expect(taskIntro({ ...base, done: false, completedBy: null, owner: "Ana" })).toEqual({ line: "Ana is on Sheila's request 👍", chip: "Claimed by Ana", attention: false });
    expect(taskIntro({ ...base, done: false, completedBy: null })).toEqual({ line: "Sheila Nelson sent in a new request and it needs someone on the team. Who can take it?", chip: "Needs staff", attention: true });
    expect(taskIntro({ ...base, done: false, completedBy: null, instinct: "partial", record: record({ type: "reschedule_visit", by: AI }) }).line).toBe("I took care of part of Sheila's request, but the rest needs someone on the team. Can someone finish it up?");
    expect(taskIntro({ ...base, done: false, completedBy: null, handledWithoutChange: true })).toMatchObject({ line: "I took care of Sheila's request 👍", chip: "Handled by Instinct" });
  });
});

describe("only the Baseboard board card changes", () => {
  const src = readFileSync("client/src/components/ClaudeCustomerTasks.tsx", "utf8");
  it("the board card uses the new line and label", () => {
    // Card redesign (owner-approved 2026-12-18): the agent's AI line (typing while it's written) and the card's tag.
    expect(src).toContain("const boardLine = <BoardAgentLine taskId={task.id} status={intro.line} agent={announcer.name} />;");
    expect(src).toContain('title={boardTitle} tag={boardTag} tagTone={bookingLink ? "ok" : "warn"}>');
    expect(src).not.toContain("finished ${first}'s request");
  });
  it("the production task popup label is unchanged", () => {
    expect(src).toContain('{done ? `Done · ${task.completedBy?.name || "Staff"}` : task.owner ? `Claimed by ${task.owner.name}` : "Unclaimed"}');
  });
});
