// Booked people come off the Follow-ups card and stop getting follow-up texts (owner, 2026-12-25), wherever they booked:
// another conversation, LeadFlow, Launch27 / the schedule, or the booking records. Only bookings made after that person's
// own conversation started count, so a returning customer asking for a new cleaning stays in. Invented 555 numbers; a fake
// database answers each table and records every statement, which must be a SELECT.
import { readFileSync } from "node:fs";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { describe, expect, it } from "vitest";
import { BOOKED_BEFORE_START_MS, easternDay, isRecurringFrequency, readBookedSince } from "./bookedSince";
import { readPhoneFacts as readTextPhoneFacts } from "./leadFollowUpTextJob";
import { readPhoneFacts as readNudgePhoneFacts } from "./conversationFollowUpJob";

const dialect = new MySqlDialect();
const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
type Row = Record<string, unknown>;
type Tables = Partial<Record<"sessions" | "bookings" | "jobs" | "history" | "records" | "changed", Row[]>>;

function fakeDb(tables: Tables) {
  const seen: Array<{ sql: string; params: unknown[] }> = [];
  return {
    seen,
    async execute(query: any) {
      const q = dialect.sqlToQuery(query);
      seen.push(q);
      const text = q.sql;
      if (text.includes("FROM leadflow_jobs") && text.includes("GROUP BY")) return [tables.history ?? []];
      if (text.includes("FROM leadflow_jobs")) return [tables.jobs ?? []];
      if (text.includes("FROM booking_funnel_records")) return [tables.records ?? []];
      if (text.includes("FROM bookings")) return [tables.bookings ?? []];
      if (text.includes("SELECT DISTINCT leadPhone FROM conversation_sessions")) return [tables.changed ?? []];
      if (text.includes("isBooked = 1")) return [tables.sessions ?? []];
      return [[]];
    },
  };
}

const START = Date.UTC(2026, 11, 20, 15); // the conversation started Dec 20 2026, 10 AM New York
const AFTER = new Date(START + 3_600_000), BEFORE = new Date(START - 30 * 86_400_000);
const starts = (...phones: string[]) => new Map(phones.map(phone => [phone, START] as [string, number]));

describe("readBookedSince: booked after this conversation started", () => {
  it("a one-time cleaning put on the schedule after the start counts, matched on digits whatever the format", async () => {
    const db = fakeDb({ jobs: [{ phone: "(215) 555-0101", at: AFTER, frequency: "One Time", origin: "launch27_import" }] });
    expect([...await readBookedSince(db, starts("2155550101", "2155550102"))]).toEqual(["2155550101"]);
    const jobs = db.seen.find(q => q.sql.includes("FROM leadflow_jobs"))!;
    expect(jobs.sql).toContain("REGEXP_REPLACE(customerPhone, '[^0-9]', '')");
    expect(jobs.sql).toContain("bookingStatus NOT IN ('cancelled', 'canceled')");
    expect(jobs.sql).toContain("origin <> 'leadflow_recurrence'");
    expect(jobs.sql).not.toMatch(/OR jobDate/);
    expect(jobs.params).toContain(easternDay(START - BOOKED_BEFORE_START_MS));
  });
  it("a booking record, a LeadFlow booking and another booked conversation each count", async () => {
    const db = fakeDb({ records: [{ phone: "+12155550103", at: AFTER }], bookings: [{ phone: "+12155550104", at: AFTER }], sessions: [{ phone: "12155550105", at: AFTER }] });
    expect([...await readBookedSince(db, starts("2155550103", "2155550104", "2155550105", "2155550106"))].sort())
      .toEqual(["2155550103", "2155550104", "2155550105"]);
    expect(db.seen.find(q => q.sql.includes("FROM booking_funnel_records"))!.sql).toContain("stage = 'booked'");
    expect(db.seen.find(q => q.sql.includes("FROM bookings"))!.sql).toContain("status NOT IN ('cancelled', 'canceled')");
    expect(db.seen.find(q => q.sql.includes("isBooked = 1"))!.sql).toContain("COALESCE(bookedAt, updatedAt)");
  });
  it("a booking made up to 10 minutes before the conversation was opened still counts", async () => {
    const db = fakeDb({ bookings: [{ phone: "+12155550111", at: new Date(START - 5 * 60_000) }] });
    expect((await readBookedSince(db, starts("2155550111"))).has("2155550111")).toBe(true);
  });
});

describe("returning customers asking for a new cleaning stay in", () => {
  it("bookings, records and booked conversations from before the start do not count", async () => {
    const db = fakeDb({
      bookings: [{ phone: "+12155550120", at: BEFORE }], records: [{ phone: "+12155550121", at: BEFORE }],
      sessions: [{ phone: "+12155550122", at: BEFORE }], jobs: [{ phone: "2155550123", at: BEFORE, frequency: "", origin: "launch27_import" }],
    });
    expect((await readBookedSince(db, starts("2155550120", "2155550121", "2155550122", "2155550123"))).size).toBe(0);
  });
  it("the next visit of a recurring schedule they already had does not count, even when it was imported after the start", async () => {
    const db = fakeDb({
      jobs: [{ phone: "2155550124", at: AFTER, frequency: "Every 2 weeks (10% OFF)", origin: "launch27_import" }],
      history: [{ phone: "2155550124", frequency: "Every 2 Weeks (10% OFF)", firstAt: BEFORE }],
    });
    expect((await readBookedSince(db, starts("2155550124"))).size).toBe(0);
    expect(db.seen).toHaveLength(5);
  });
  it("a new recurring schedule started after the start counts", async () => {
    const db = fakeDb({
      jobs: [{ phone: "2155550125", at: AFTER, frequency: "Monthly", origin: "launch27_import" }],
      history: [{ phone: "2155550125", frequency: "Monthly", firstAt: AFTER }, { phone: "2155550125", frequency: "Weekly", firstAt: BEFORE }],
    });
    expect([...await readBookedSince(db, starts("2155550125"))]).toEqual(["2155550125"]);
  });
  it("each person is judged from their own start, not the oldest lead's", async () => {
    const db = fakeDb({ bookings: [{ phone: "+12155550126", at: new Date(START + 86_400_000) }, { phone: "+12155550127", at: new Date(START + 86_400_000) }] });
    const booked = await readBookedSince(db, new Map([["2155550126", START], ["2155550127", START + 2 * 86_400_000]]));
    expect([...booked]).toEqual(["2155550126"]);
  });
  it("frequency names", () => {
    expect(["Weekly", "Every 2 weeks", "Monthly (10%OFF)", "Every 4 weeks"].every(isRecurringFrequency)).toBe(true);
    expect(["", "One Time", "one-time", "Once"].some(isRecurringFrequency)).toBe(false);
  });
});

describe("cost, and it only reads", () => {
  it("4 queries, a 5th only for a new recurring visit; no phones: nothing is read; every statement is a SELECT", async () => {
    const db = fakeDb({});
    expect((await readBookedSince(db, starts("2155550107"))).size).toBe(0);
    expect(db.seen).toHaveLength(4);
    expect(db.seen.every(q => /^\s*select/i.test(q.sql))).toBe(true);
    // bookings, booking records and conversations are matched on the exact phone forms, so their phone indexes are used
    for (const table of ["FROM bookings", "FROM booking_funnel_records", "isBooked = 1"]) {
      expect(db.seen.find(q => q.sql.includes(table))!.sql).not.toContain("REGEXP_REPLACE");
    }
    const none = fakeDb({});
    expect((await readBookedSince(none, new Map([["", START], ["12", START]]))).size).toBe(0);
    expect(none.seen).toHaveLength(0);
  });
  it("the schedule's day is the New York day", () => {
    expect(easternDay(Date.UTC(2026, 11, 21, 3))).toBe("2026-12-20"); // 10 PM Dec 20 in New York
  });
});

describe("both follow-up text jobs and the card use the same check", () => {
  it("never-replied texts: a schedule booking after the plan start marks the phone booked; one before does not", async () => {
    const db = fakeDb({ jobs: [{ phone: "215-555-0108", at: AFTER, frequency: "", origin: "launch27_import" }, { phone: "215-555-0109", at: BEFORE, frequency: "", origin: "launch27_import" }] });
    const facts = await readTextPhoneFacts(db, ["2155550108", "2155550109"], START - 86_400_000, starts("2155550108", "2155550109"));
    expect(facts.get("2155550108")!.isBooked).toBe(true);
    expect(facts.get("2155550109")!.isBooked).toBe(false);
  });
  it("went-quiet follow-ups: a booking record after the lead arrived marks the phone booked", async () => {
    const db = fakeDb({ changed: [{ leadPhone: "+12155550110" }], records: [{ phone: "2155550110", at: AFTER }] });
    const facts = await readNudgePhoneFacts(db, [{ leadPhone: "+12155550110", createdAtMs: START } as any], START);
    expect(facts.get("2155550110")!.isBooked).toBe(true);
  });
  it("the card's four groups pass each person's own start", () => {
    const board = read("server/leads/followUpBoard.ts");
    expect(board).toContain("const phoneFacts = await readTextPhoneFacts(db, keys, sinceMs - DAY, new Map(leads.map(lead => [leadPhoneKey(lead.leadPhone)!, planStartOf(lead");
    expect(board).toContain("readTextPhoneFacts(db, keys, now - SENT_LOOKBACK_MS - DAY, planStarts)");
    expect(board).toContain("const facts = await readNudgePhoneFacts(db, leads, sinceMs);");
    expect(board).toContain("const booked = await readBookedSince(db, starts);");
    expect(board).toContain("lead.optedOut || booked.has(key)) continue;");
    const job = read("server/leads/leadFollowUpTextJob.ts");
    expect(job).toContain("new Map(due.map(lead => [leadPhoneKey(lead.leadPhone)!, planStartOf(lead)] as [string, number]))");
  });
  it("nothing else uses it: reminders, confirmations and customer-service texts are untouched", () => {
    const users = ["server/leads/leadFollowUpTextJob.ts", "server/leads/conversationFollowUpJob.ts", "server/leads/followUpBoard.ts"];
    for (const file of users) expect(read(file)).toContain('from "./bookedSince"');
  });
});
