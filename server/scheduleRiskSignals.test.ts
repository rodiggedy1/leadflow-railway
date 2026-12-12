import { describe, expect, it } from "vitest";
import { dayNumber, isOverdueRegular, isRegularOn, leftAfter, riskForAppointment, riskOn, type RiskHistory } from "../shared/scheduleRiskSignals";
import { computeRiskReport, type RiskCoverage } from "./scheduleRiskCheck";

const D = dayNumber("2026-01-01");
const history = (patch: Partial<RiskHistory> = {}): RiskHistory => ({
  visits: [], visitDetails: new Map(), complaints: [], singleCancels: [], moves: [], confirmationProblems: [], wholeCancels: [], ...patch,
});
/** Every `gap` days from `start`, `count` times. */
const every = (start: number, gap: number, count: number) => Array.from({ length: count }, (_, index) => start + gap * index);

describe("regular customer", () => {
  it("needs 3+ cleanings in 120 days, the latest within 60 days, and no cancelled schedule", () => {
    const visits = every(D - 100, 14, 7); // last visit D-16
    expect(isRegularOn(history({ visits }), D)).toBe(true);
    expect(isRegularOn(history({ visits: visits.slice(-2) }), D)).toBe(false);
    expect(isRegularOn(history({ visits }), D + 45)).toBe(false); // last cleaning 61 days ago
    expect(isRegularOn(history({ visits, wholeCancels: [D - 5] }), D)).toBe(false);
    expect(isRegularOn(history({ visits: [...visits, D - 2], wholeCancels: [D - 5] }), D)).toBe(true); // came back
  });
  it("only counts cleanings up to the day (never looks ahead)", () => {
    expect(isRegularOn(history({ visits: [D - 10, D + 5, D + 19] }), D)).toBe(false);
  });
});

describe("left", () => {
  const visits = every(D - 112, 14, 9); // last visit D-0
  it("whole schedule cancelled within 90 days = left on the cancel day", () => {
    expect(leftAfter(history({ visits, wholeCancels: [D + 20] }), D)).toBe(D + 20);
  });
  it("cancelled but booked again within 30 days = changed their mind, not left", () => {
    expect(leftAfter(history({ visits: [...visits, D + 14, D + 40, D + 54], wholeCancels: [D + 20] }), D)).toBeNull();
  });
  it("no cleaning at all in the next 90 days = left when the next one was due", () => {
    expect(leftAfter(history({ visits }), D)).toBe(D + 14);
  });
  it("skipping one cleaning is not leaving", () => {
    expect(leftAfter(history({ visits: [...visits, D + 28, D + 42], singleCancels: [D + 10] }), D)).toBeNull();
  });
});

describe("signals", () => {
  const visits = every(D - 140, 14, 10); // last D-14, usual gap 14
  it("overdue: much longer than the usual gap", () => {
    expect(riskOn(history({ visits }), D, D - 400).signals.overdue).toBe(false);
    expect(riskOn(history({ visits }), D + 20, D - 400).signals.overdue).toBe(true); // 34 days since last vs usual 14
  });
  it("booking less often: last three gaps 1.5× the earlier ones", () => {
    const slower = [...every(D - 200, 14, 8), D - 102 + 28, D - 102 + 56, D - 102 + 84];
    expect(riskOn(history({ visits: slower }), D - 15, D - 400).signals.less_often).toBe(true);
    expect(riskOn(history({ visits }), D, D - 400).signals.less_often).toBe(false);
  });
  it("complaint (record or note) within 90 days; low rating within 6 months", () => {
    const details = new Map(visits.map(day => [day, { team: "Team Ivy", rating: 5, complaintNote: false }]));
    expect(riskOn(history({ visits, visitDetails: details }), D, D - 400).signals.complaint).toBe(false);
    expect(riskOn(history({ visits, complaints: [D - 30] }), D, D - 400).signals.complaint).toBe(true);
    expect(riskOn(history({ visits, complaints: [D - 120] }), D, D - 400).signals.complaint).toBe(false);
    details.set(visits[8], { team: "Team Ivy", rating: 3, complaintNote: true });
    const snapshot = riskOn(history({ visits, visitDetails: details }), D, D - 400);
    expect(snapshot.signals.complaint).toBe(true);
    expect(snapshot.signals.low_rating).toBe(true);
  });
  it("different team from the usual one (case and spaces ignored)", () => {
    const details = new Map(visits.map(day => [day, { team: "Team Ivy", rating: null, complaintNote: false }]));
    expect(riskOn(history({ visits, visitDetails: details }), D, D - 400).signals.team_change).toBe(false);
    details.set(visits.at(-1)!, { team: " team ivy ", rating: null, complaintNote: false });
    expect(riskOn(history({ visits, visitDetails: details }), D, D - 400).signals.team_change).toBe(false);
    details.set(visits.at(-1)!, { team: "Team Oak", rating: null, complaintNote: false });
    expect(riskOn(history({ visits, visitDetails: details }), D, D - 400).signals.team_change).toBe(true);
  });
  it("new customer only when their first cleaning is after history begins", () => {
    expect(riskOn(history({ visits: [D - 40, D - 26, D - 12] }), D, D - 400).signals.new_customer).toBe(true);
    expect(riskOn(history({ visits: [D - 40, D - 26, D - 12] }), D, D - 60).signals.new_customer).toBe(false);
  });
  it("single cancels, moves and confirmation problems, each within its window", () => {
    const snapshot = riskOn(history({ visits, singleCancels: [D - 50], moves: [D - 20], confirmationProblems: [D - 5] }), D, D - 400);
    expect(snapshot.signals).toMatchObject({ single_cancel: true, rescheduled: true, confirmation: true });
    const old = riskOn(history({ visits, singleCancels: [D - 70], moves: [D - 40], confirmationProblems: [D - 35] }), D, D - 400);
    expect(old.signals).toMatchObject({ single_cancel: false, rescheduled: false, confirmation: false });
  });
  it("events after the day are ignored", () => {
    const snapshot = riskOn(history({ visits, complaints: [D + 1], singleCancels: [D + 1], moves: [D + 1], confirmationProblems: [D + 1] }), D, D - 400);
    expect(Object.values(snapshot.signals).some(Boolean)).toBe(false);
    expect(snapshot.tier).toBe("green");
  });
  it("points (from the owner's report): overdue = red; new customer or complaint = amber; the rest don't score", () => {
    expect(riskOn(history({ visits, complaints: [D - 3] }), D, D - 400).tier).toBe("amber");
    expect(riskOn(history({ visits, complaints: [D - 3], moves: [D - 2], singleCancels: [D - 5], confirmationProblems: [D - 1] }), D, D - 400).tier).toBe("amber");
    expect(riskOn(history({ visits: [D - 40, D - 26, D - 12] }), D, D - 400).tier).toBe("amber"); // new customer
    expect(riskOn(history({ visits }), D + 20, D - 400).tier).toBe("red"); // overdue
    expect(riskOn(history({ visits, moves: [D - 2], singleCancels: [D - 5], confirmationProblems: [D - 1] }), D, D - 400).tier).toBe("green");
  });
});

describe("appointments and lapsed regulars", () => {
  const visits = every(D - 140, 14, 10); // last D-14, usual gap 14
  it("an appointment is judged on its own day without counting itself", () => {
    const snapshot = riskForAppointment(history({ visits: [...visits, D + 21] }), D + 21, D - 400);
    expect(snapshot.daysSinceLast).toBe(35);
    expect(snapshot.daysPastDue).toBe(21);
    expect(snapshot.signals.overdue).toBe(true);
    expect(snapshot.visitCount).toBe(10);
    const onTime = riskForAppointment(history({ visits: [...visits, D] }), D, D - 400);
    expect(onTime.signals.overdue).toBe(false);
    expect(onTime.tier).toBe("green");
  });
  it("lapsed regulars: overdue, recent enough, schedule not cancelled", () => {
    expect(isOverdueRegular(history({ visits }), D + 30, D - 400)?.daysPastDue).toBe(30);
    expect(isOverdueRegular(history({ visits }), D, D - 400)).toBeNull(); // on time
    expect(isOverdueRegular(history({ visits }), D + 130, D - 400)).toBeNull(); // gone too long
    expect(isOverdueRegular(history({ visits, wholeCancels: [D - 2] }), D + 30, D - 400)).toBeNull(); // cancelled the schedule
    expect(isOverdueRegular(history({ visits: [D - 60, D - 30] }), D + 10, D - 400)).toBeNull(); // only 2 cleanings
  });
});

describe("report", () => {
  const coverage = (from: number | null): RiskCoverage => Object.fromEntries(
    ["visits", "visitDetails", "complaints", "singleCancels", "moves", "confirmationCalls", "wholeCancels"].map(key => [key, { from, rows: from == null ? 0 : 1 }])) as RiskCoverage;
  it("finds a planted pattern and never counts a customer whose future isn't known yet", () => {
    const today = dayNumber("2026-12-01"), start = today - 900;
    const histories = new Map<string, RiskHistory>();
    for (let index = 0; index < 200; index += 1) {
      const complainer = index % 4 === 0, drifter = index % 10 === 1;
      // Some customers without complaints also stop (so the normal leave rate isn't zero).
      const visits = every(start + (index % 14), 14, 70).filter(day => day <= today && (!drifter || day <= start + 450 + index));
      // Complainers complain once and stop coming a month later; everyone else keeps going.
      const complaintDay = start + 500 + (index % 50);
      histories.set(String(5550000000 + index), history({
        visits: complainer ? visits.filter(day => day <= complaintDay + 30) : visits,
        complaints: complainer ? [complaintDay] : [],
      }));
    }
    // A customer who only just stopped: their last 90 days are not over yet, so they must not appear as "left".
    histories.set("5559999999", history({ visits: every(today - 120, 14, 6) }));
    const report = computeRiskReport({ histories, coverage: coverage(start), historyStart: start, todayDay: today });
    const complaint = report.signals.find(signal => signal.key === "complaint")!;
    expect(complaint.ratio).toBeGreaterThan(3);
    expect(report.left).toBeGreaterThan(0);
    expect(report.caught.customersWhoLeft).toBe(70); // 50 complainers + 20 drifters, each counted once
    // Complainers were flagged (complaint = amber) before leaving; drifters gave no warning.
    expect(report.caught.flagged).toBeGreaterThanOrEqual(45);
    expect(report.caught.flagged).toBeLessThan(70 - report.caught.noSnapshotBefore);
    expect(report.text).toContain("SCHEDULE RISK CHECK");
    expect(report.snapshots.last).toBe("2026-09-02"); // 90 days before today
  });
  it("leaves a signal untested before its history begins", () => {
    const today = dayNumber("2026-12-01");
    const histories = new Map([["5551112222", history({ visits: every(today - 600, 14, 43) })]]);
    const report = computeRiskReport({ histories, coverage: { ...coverage(today - 900), moves: { from: null, rows: 0 } }, historyStart: today - 900, todayDay: today });
    const moved = report.signals.find(signal => signal.key === "rescheduled")!;
    expect(moved.withCount + moved.withoutCount).toBe(0);
    expect(moved.testedFrom).toBeNull();
  });
});
