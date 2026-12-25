// Booked people come off the Follow-ups card and stop getting follow-up texts (owner, 2026-12-25), wherever they booked:
// another conversation, LeadFlow, Launch27 / the schedule, or the booking records. Invented 555 numbers; a fake database
// answers each table and records every statement, which must be a SELECT.
import { readFileSync } from "node:fs";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { describe, expect, it } from "vitest";
import { easternDay, readBookedSince } from "./bookedSince";
import { readPhoneFacts as readTextPhoneFacts } from "./leadFollowUpTextJob";
import { readPhoneFacts as readNudgePhoneFacts } from "./conversationFollowUpJob";

const dialect = new MySqlDialect();
const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
type Tables = Partial<Record<"sessions" | "bookings" | "jobs" | "records" | "changed", Array<Record<string, unknown>>>>;

function fakeDb(tables: Tables) {
  const seen: Array<{ sql: string; params: unknown[] }> = [];
  return {
    seen,
    async execute(query: any) {
      const q = dialect.sqlToQuery(query);
      seen.push(q);
      const text = q.sql;
      if (text.includes("FROM leadflow_jobs")) return [tables.jobs ?? []];
      if (text.includes("FROM booking_funnel_records")) return [tables.records ?? []];
      if (text.includes("FROM bookings")) return [tables.bookings ?? []];
      if (text.includes("SELECT DISTINCT leadPhone FROM conversation_sessions")) return [tables.changed ?? []];
      if (text.includes("isBooked = 1")) return [tables.sessions ?? []];
      return [[]];
    },
  };
}

const SINCE = Date.UTC(2026, 11, 20, 15); // Dec 20 2026, 10 AM New York

describe("readBookedSince", () => {
  it("a Launch27 / schedule cleaning counts, matched on digits whatever the format", async () => {
    const db = fakeDb({ jobs: [{ phone: "(215) 555-0101" }] });
    expect([...await readBookedSince(db, ["2155550101", "2155550102"], SINCE)]).toEqual(["2155550101"]);
    const jobs = db.seen.find(q => q.sql.includes("FROM leadflow_jobs"))!;
    expect(jobs.sql).toContain("REGEXP_REPLACE(customerPhone, '[^0-9]', '')");
    expect(jobs.sql).toMatch(/createdAt >= \? OR jobDate >= \?/);
    expect(jobs.sql).toContain("bookingStatus NOT IN ('cancelled', 'canceled')");
    expect(jobs.params).toContain("2026-12-20");
  });
  it("a booking record at stage booked, a LeadFlow booking and another booked conversation each count", async () => {
    const db = fakeDb({ records: [{ phone: "+12155550103" }], bookings: [{ phone: "+12155550104" }], sessions: [{ phone: "12155550105" }] });
    expect([...await readBookedSince(db, ["2155550103", "2155550104", "2155550105", "2155550106"], SINCE)].sort())
      .toEqual(["2155550103", "2155550104", "2155550105"]);
    expect(db.seen.find(q => q.sql.includes("FROM booking_funnel_records"))!.sql).toContain("stage = 'booked'");
    expect(db.seen.find(q => q.sql.includes("FROM bookings"))!.sql).toContain("status NOT IN ('cancelled', 'canceled')");
  });
  it("nobody booked: nobody comes off; no phones: nothing is read; it only reads", async () => {
    const db = fakeDb({});
    expect((await readBookedSince(db, ["2155550107"], SINCE)).size).toBe(0);
    expect(db.seen).toHaveLength(4);
    expect(db.seen.every(q => /^\s*select/i.test(q.sql))).toBe(true);
    const none = fakeDb({});
    expect((await readBookedSince(none, ["", "12"], SINCE)).size).toBe(0);
    expect(none.seen).toHaveLength(0);
  });
  it("the schedule's day is the New York day", () => {
    expect(easternDay(Date.UTC(2026, 11, 21, 3))).toBe("2026-12-20"); // 10 PM Dec 20 in New York
  });
});

describe("both follow-up text jobs and the card stop for people booked in Launch27", () => {
  it("never-replied texts: a schedule booking marks the phone booked", async () => {
    const db = fakeDb({ jobs: [{ phone: "215-555-0108" }] });
    const facts = await readTextPhoneFacts(db, ["2155550108", "2155550109"], SINCE);
    expect(facts.get("2155550108")!.isBooked).toBe(true);
    expect(facts.get("2155550109")!.isBooked).toBe(false);
  });
  it("went-quiet follow-ups: a booking record marks the phone booked", async () => {
    const db = fakeDb({ changed: [{ leadPhone: "+12155550110" }], records: [{ phone: "2155550110" }] });
    const facts = await readNudgePhoneFacts(db, [{ leadPhone: "+12155550110", createdAtMs: SINCE } as any], SINCE);
    expect(facts.get("2155550110")!.isBooked).toBe(true);
  });
  it("the card's staff follow-up dates use the same check", () => {
    const board = read("server/leads/followUpBoard.ts");
    expect(board).toContain("const booked = await readBookedSince(db, open.map(item => item.leadPhone)");
    expect(board).toContain("lead.optedOut || booked.has(key)) continue;");
  });
});
