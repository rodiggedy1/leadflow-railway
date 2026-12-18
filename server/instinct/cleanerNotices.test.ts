import { describe, expect, it, vi } from "vitest";
import { addDays, attachCleanerNotice, clockLabel, cleanerNoticeOf, noticeForInstinct, rangeLabel, readCleanerNotice, validateCleanerNotice,
  type CleanerNoticeJob } from "./cleanerNotices";
import { isSoonCleaning, textBookingCheckTask, TEXT_BOOKING_CHECK_TITLE } from "./textBookingCardCheck";

const today = "2026-12-16"; // a Wednesday
const NOW = Date.parse("2026-12-16T15:00:00Z"); // 10:00 AM in New York
const jobs: CleanerNoticeJob[] = [
  { jobKey: "leadflow:11", time: "9:00 AM", customerName: "A. Customer", status: "arrived" },
  { jobKey: "leadflow:12", time: "1:00 PM", customerName: "B. Customer", status: "scheduled" },
];
const text = "Running 20 min late for the 1pm. Also I'm off Friday and Saturday, and from now on I can only start at 10am";
const check = (raw: unknown, inboundText = text) => validateCleanerNotice(raw, { inboundText, jobs, today });

describe("cleaner notice checks (owner-approved 2026-12-16)", () => {
  it("keeps a clear running-late job and availability changes quoted from the text", () => {
    expect(check({ runningLate: { jobKey: "leadflow:12", minutes: 20 }, evidenceQuote: "Running 20 min late for the 1pm",
      availability: [{ kind: "off", from: "2026-12-18", to: "2026-12-19", startTime: "" }, { kind: "start_time", from: today, to: "", startTime: "10:00" }] }))
      .toEqual({ runningLate: { jobKey: "leadflow:12", minutes: 20 }, noAccess: null, evidenceQuote: "Running 20 min late for the 1pm",
        availability: [{ kind: "off", from: "2026-12-18", to: "2026-12-19", startTime: null }, { kind: "start_time", from: today, to: null, startTime: "10:00" }] });
  });

  it("acts only on the cleaner's own words", () => {
    expect(check({ runningLate: { jobKey: "leadflow:12", minutes: 20 }, availability: [], evidenceQuote: "I will be 20 minutes late" })).toBeNull();
    expect(check({ runningLate: { jobKey: "leadflow:12", minutes: 20 }, availability: [], evidenceQuote: "" })).toBeNull();
    // Curly quotes and extra spaces in the text still match.
    expect(check({ runningLate: { jobKey: "leadflow:12", minutes: 10 }, availability: [], evidenceQuote: "I'm  running late" }, "Sorry I’m running late"))
      .not.toBeNull();
  });

  it("drops a running-late part for an unknown job, a job already arrived, or an odd number of minutes", () => {
    const late = (jobKey: string, minutes: number) => check({ runningLate: { jobKey, minutes }, availability: [], evidenceQuote: "Running 20 min late" });
    expect(late("leadflow:99", 20)).toBeNull();
    expect(late("leadflow:11", 20)).toBeNull(); // already arrived
    expect(late("leadflow:12", 2)).toBeNull();
    expect(late("leadflow:12", 300)).toBeNull();
    expect(late("leadflow:12", 5)?.runningLate).toEqual({ jobKey: "leadflow:12", minutes: 5 });
  });

  it("drops unclear or out-of-range availability parts and keeps the rest", () => {
    const one = (entry: Record<string, unknown>) => check({ runningLate: null, availability: [entry], evidenceQuote: "I'm off Friday" })?.availability ?? [];
    expect(one({ kind: "off", from: "2026-12-15", to: "2026-12-15", startTime: "" })).toEqual([]); // the past
    expect(one({ kind: "off", from: addDays(today, 121), to: addDays(today, 121), startTime: "" })).toEqual([]); // too far ahead
    expect(one({ kind: "off", from: "2026-12-18", to: "2027-01-30", startTime: "" })).toEqual([]); // over 31 days
    expect(one({ kind: "off", from: "2026-12-18", to: "", startTime: "" })).toEqual([]); // off needs an end date
    expect(one({ kind: "off", from: "2026-12-19", to: "2026-12-18", startTime: "" })).toEqual([]); // backwards
    expect(one({ kind: "off", from: "2026-02-30", to: "2026-02-30", startTime: "" })).toEqual([]); // no such day
    expect(one({ kind: "off", from: "2026-12-18", to: "2026-12-18", startTime: "10:00" })).toEqual([]); // a time on a day off
    expect(one({ kind: "start_time", from: today, to: "", startTime: "4:00" })).toEqual([]);
    expect(one({ kind: "start_time", from: today, to: "", startTime: "21:00" })).toEqual([]);
    expect(one({ kind: "maybe", from: "2026-12-18", to: "2026-12-18", startTime: "" })).toEqual([]);
    expect(one({ kind: "available", from: "2026-12-18", to: "2026-12-18", startTime: "" })).toEqual([{ kind: "available", from: "2026-12-18", to: "2026-12-18", startTime: null }]);
    const many = Array.from({ length: 8 }, (_, index) => ({ kind: "off", from: addDays(today, index + 1), to: addDays(today, index + 1), startTime: "" }));
    expect(check({ runningLate: null, availability: many, evidenceQuote: "I'm off Friday" })?.availability).toHaveLength(5);
  });

  it("is null when nothing usable is left", () => {
    expect(check({ runningLate: null, availability: [], evidenceQuote: "I'm off Friday" })).toBeNull();
    expect(check("not an object")).toBeNull();
  });
});

describe("reading a cleaner's text", () => {
  it("sends the text, today's date, a calendar and today's jobs, and returns the checked notice", async () => {
    const runner = vi.fn(async () => `Here: ${JSON.stringify({ runningLate: null, evidenceQuote: "I'm off Friday", availability: [{ kind: "off", from: "2026-12-18", to: "2026-12-18", startTime: "" }] })}`);
    const notice = await readCleanerNotice({ inboundText: text, cleanerName: "Team A", jobs }, runner, NOW);
    expect(notice?.availability).toEqual([{ kind: "off", from: "2026-12-18", to: "2026-12-18", startTime: null }]);
    const sent = JSON.parse((runner.mock.calls[0] as any)[0].userPrompt);
    expect(sent).toMatchObject({ text, team: "Team A", today });
    expect(sent.calendar[2]).toEqual({ date: "2026-12-18", day: "Friday" });
    expect(sent.calendar).toHaveLength(22);
    expect(sent.jobs.map((job: any) => job.jobKey)).toEqual(["leadflow:11", "leadflow:12"]);
  });

  it("never throws: a failed or unreadable read is null (Instinct answers as before)", async () => {
    expect(await readCleanerNotice({ inboundText: text, cleanerName: "Team A", jobs }, async () => { throw new Error("timeout"); }, NOW)).toBeNull();
    expect(await readCleanerNotice({ inboundText: text, cleanerName: "Team A", jobs }, async () => "no json here", NOW)).toBeNull();
    const runner = vi.fn(async () => "{}");
    expect(await readCleanerNotice({ inboundText: "  ", cleanerName: "Team A", jobs }, runner, NOW)).toBeNull();
    expect(runner).not.toHaveBeenCalled();
  });
});

describe("what Instinct is told and the labels", () => {
  it("lists what LeadFlow does after the reply", () => {
    expect(noticeForInstinct({ runningLate: { jobKey: "leadflow:12", minutes: 20 }, evidenceQuote: "x", availability: [
      { kind: "off", from: "2026-12-18", to: "2026-12-19", startTime: null },
      { kind: "available", from: "2026-12-21", to: "2026-12-21", startTime: null },
      { kind: "start_time", from: today, to: null, startTime: "10:00" },
    ] }, jobs)).toEqual([
      "Text the customer of the 1:00 PM job (B. Customer) the usual text that the team is running about 20 minutes behind.",
      "Mark the team off on the schedule: Fri, Dec 18 – Sat, Dec 19.",
      "Mark the team available on the schedule: Mon, Dec 21.",
      "Set the team's earliest start to 10:00 AM on the schedule: from Wed, Dec 16 on.",
    ]);
    expect(clockLabel("13:30")).toBe("1:30 PM");
    expect(clockLabel("00:05")).toBe("12:05 AM");
    expect(rangeLabel("2026-12-18", "2026-12-18")).toBe("Fri, Dec 18");
  });

  it("keeps the notice beside the cleanerToday record without adding it to what the AI sees", () => {
    const cleanerToday = { cleanerName: "Team A", jobs: [] };
    expect(cleanerNoticeOf(cleanerToday)).toBeNull();
    const attached = { notice: { runningLate: null, availability: [], evidenceQuote: "x" }, cleanerId: 7, cleanerName: "Team A", jobs: [] };
    attachCleanerNotice(cleanerToday, attached);
    expect(cleanerNoticeOf(cleanerToday)).toBe(attached);
    expect(JSON.stringify(cleanerToday)).toBe('{"cleanerName":"Team A","jobs":[]}');
    expect(cleanerNoticeOf(null)).toBeNull();
  });
});

describe("text booking task (owner-approved 2026-12-16, option A)", () => {
  const booking = (requestedLocalDate?: string) => ({ publicBookingNumber: "MB-1001", ...(requestedLocalDate ? { requestedLocalDate } : {}) });
  it("adds the check item only for a cleaning today or tomorrow (New York)", () => {
    expect(isSoonCleaning(today, NOW)).toBe(true);
    expect(isSoonCleaning("2026-12-17", NOW)).toBe(true);
    expect(isSoonCleaning("2026-12-18", NOW)).toBe(false);
    expect(isSoonCleaning(undefined, NOW)).toBe(true);
    // 11:30 PM on Dec 16 in New York is already Dec 17 in UTC: tomorrow is still Dec 17.
    expect(isSoonCleaning("2026-12-18", Date.parse("2026-12-17T04:30:00Z"))).toBe(false);

    expect(textBookingCheckTask(null, "Book me Thursday", booking("2026-12-17"), NOW)).toEqual({ title: TEXT_BOOKING_CHECK_TITLE, items: [{
      title: "Booked by text for tomorrow (Thu, Dec 17), booking MB-1001: check a team is free and the card gets added.", evidenceQuote: "Book me Thursday" }] });
    expect(textBookingCheckTask(null, "Book me today", booking(today), NOW)?.items[0].title).toContain("for today (Wed, Dec 16)");
    expect(textBookingCheckTask(null, "Book me Friday", booking("2026-12-18"), NOW)).toBeNull();
  });

  it("keeps the reply's own task and adds to it, or leaves it unchanged for a later cleaning", () => {
    const own = { title: "Customer asked about pets", items: [{ title: "Note the dog", evidenceQuote: "we have a dog" }] };
    expect(textBookingCheckTask(own, "Book me Friday", booking("2026-12-18"), NOW)).toBe(own);
    const added = textBookingCheckTask(own, "Book me tomorrow", booking("2026-12-17"), NOW);
    expect(added?.title).toBe("Customer asked about pets");
    expect(added?.items).toHaveLength(2);
  });
});
