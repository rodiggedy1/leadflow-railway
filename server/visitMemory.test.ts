/**
 * What LeadFlow remembers about a visit (owner-approved 2026-12-17, fixes 1 and 3): Launch27 team requests on the new
 * schedule and next to the Booking CRM team picker, and confirmation-call notes on the schedule card and the drawer.
 * Everything here is display only: the lookups are SELECTs, nothing is written, sent or called.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql-proxy";
import { confirmationNotesFrom, confirmationNotesLine, noteRequestStatus, parseConfirmationNotes, requestedTeamStatus } from "../shared/visitMemory";
import { readVisitMemory } from "./visitMemoryService";

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
type Row = Record<string, unknown>;

describe("team request rules (same as the old schedule)", () => {
  it("matches when either team name contains the other, ignoring case", () => {
    expect(requestedTeamStatus("Rosa", "Team Rosa")).toBe("match");
    expect(requestedTeamStatus("team rosa (am)", "Team Rosa")).toBe("match");
    expect(requestedTeamStatus("Team Rosa", "Team Ana")).toBe("mismatch");
    expect(requestedTeamStatus("Team Rosa", null)).toBe("unassigned");
    expect(requestedTeamStatus("  ", "Team Ana")).toBeNull();
    expect(requestedTeamStatus(null, "Team Ana")).toBeNull();
  });

  it("compares a note request by team ID when known, and treats avoiding the assigned team as a mismatch", () => {
    const want = { kind: "want" as const, teamId: 3, teamName: "Team Rosa", quote: "Please send Team Rosa", source: "general" as const };
    const avoid = { ...want, kind: "avoid" as const, quote: "Do not send Team Rosa" };
    expect(noteRequestStatus(want, 3, "Renamed team")).toBe("match");
    expect(noteRequestStatus(want, 4, "Team Rosa")).toBe("mismatch");
    expect(noteRequestStatus(want, null, "Team Rosa")).toBe("match");
    expect(noteRequestStatus(want, null, null)).toBe("unassigned");
    expect(noteRequestStatus(avoid, 3, null)).toBe("mismatch");
    expect(noteRequestStatus(avoid, 4, null)).toBe("match");
    expect(noteRequestStatus(null, 3, "Team Rosa")).toBeNull();
  });
});

describe("confirmation-call notes", () => {
  it("reads the saved JSON list safely: bad data never throws, duplicates and blanks dropped, at most 6", () => {
    expect(parseConfirmationNotes(null)).toEqual([]);
    expect(parseConfirmationNotes("not json")).toEqual([]);
    expect(parseConfirmationNotes('{"a":1}')).toEqual([]);
    expect(parseConfirmationNotes('["Dog home", " dog  HOME ", "", 5, "Lockbox"]')).toEqual(["Dog home", "Lockbox"]);
    expect(parseConfirmationNotes(JSON.stringify(["1", "2", "3", "4", "5", "6", "7"]))).toHaveLength(6);
    expect(parseConfirmationNotes(JSON.stringify(["x".repeat(80)]))[0]).toHaveLength(60);
  });

  it("uses the newest call that had notes, and words it with the call's Eastern date", () => {
    const at = Date.parse("2026-12-16T22:30:00Z"); // 5:30 PM Eastern on Dec 16
    const notes = confirmationNotesFrom([
      { aiNotes: null, completedAt: at + 86_400_000 },            // a later voicemail call without notes
      { aiNotes: '["Dog home","Lockbox"]', completedAt: at },
      { aiNotes: '["Old note"]', completedAt: at - 86_400_000 },
    ]);
    expect(notes).toEqual({ at, notes: ["Dog home", "Lockbox"] });
    expect(confirmationNotesLine(notes)).toBe("From confirmation call, Dec 16: Dog home · Lockbox");
    expect(confirmationNotesLine({ at: null, notes: ["WFH"] })).toBe("From confirmation call: WFH");
    expect(confirmationNotesLine(null)).toBeNull();
    expect(confirmationNotesFrom([{ aiNotes: "[]", firedAt: at }])).toBeNull();
  });
});

/** A fake database that answers the visit lookups and records every statement (they must all be SELECTs). */
function fakeDb(data: { jobs?: Row[]; bookings?: Row[]; cleanerJobs?: Row[]; teams?: Row[]; calls?: Row[] }) {
  const statements: string[] = [];
  const db = drizzle(async (sql, params) => {
    statements.push(sql);
    const table = sql.match(/ from `([^`]+)`/)?.[1];
    const fields = sql.slice(7, sql.indexOf(" from ")).split(", ").map(field => field.match(/`([^`]+)`$/)?.[1] ?? field);
    const pick = (rows: Row[]) => ({ rows: rows.map(row => fields.map(field => row[field] ?? null)) });
    if (table === "leadflow_jobs" && sql.includes("`leadflow_jobs`.`id` = ?")) return pick((data.jobs ?? []).filter(row => row.id === params[0]));
    if (table === "leadflow_jobs") return pick((data.jobs ?? []).filter(row => row.bookingId === params[0] && row.launch27BookingId != null));
    if (table === "bookings") return pick((data.bookings ?? []).filter(row => row.id === params[0]));
    if (table === "cleaner_jobs") {
      const wanted = params.slice(0, -1);
      return pick((data.cleanerJobs ?? []).filter(row => wanted.includes(row.bookingId) && String(row.requestedTeam ?? "").trim()).sort((a, b) => Number(b.id) - Number(a.id)));
    }
    if (table === "scheduling_teams") return pick(data.teams ?? []);
    if (table === "confirmation_calls") return pick((data.calls ?? []).filter(row => row.leadflowJobId === params[0]).sort((a, b) => Number(b.id) - Number(a.id)));
    if (/^SELECT metadata FROM ops_chat_messages/.test(sql)) return { rows: [[]] };   // no saved notes in these fixtures
    throw new Error(`Unexpected query: ${sql}`);
  });
  return { db: db as any, statements };
}

const teams = [{ id: 3, name: "Team Rosa" }, { id: 4, name: "Team Ana" }];

describe("readVisitMemory (read-only lookup for the Booking CRM drawer)", () => {
  it("a Launch27 visit: its own requested team (newest saved), and its confirmation-call notes", async () => {
    const { db, statements } = fakeDb({
      jobs: [{ id: 70, bookingId: null, launch27BookingId: 555, customerNotes: null }],
      cleanerJobs: [{ id: 1, bookingId: 555, requestedTeam: "Team Old" }, { id: 2, bookingId: 555, requestedTeam: "Team Rosa" }, { id: 3, bookingId: 999, requestedTeam: "Other" }],
      teams,
      calls: [{ id: 9, leadflowJobId: 70, aiNotes: '["Dog home"]', completedAt: Date.parse("2026-12-16T15:00:00Z"), firedAt: null }],
    });
    const memory = await readVisitMemory(db, { leadflowJobId: 70 });
    expect(memory.launch27RequestedTeam).toBe("Team Rosa");
    expect(memory.noteRequest).toBeNull();
    expect(confirmationNotesLine(memory.confirmation)).toBe("From confirmation call, Dec 16: Dog home");
    expect(statements.every(sql => /^select /i.test(sql))).toBe(true);
  });

  it("a LeadFlow booking: the Launch27 request through its migrated visits, and a clear request in its notes", async () => {
    const { db, statements } = fakeDb({
      jobs: [{ id: 80, bookingId: 42, launch27BookingId: null, customerNotes: null }],
      bookings: [{ id: 42, companyNotes: "Gate code 1234. Please send Team Ana only.", specialRequestNotes: [], priceSnapshot: JSON.stringify({ launch27Migration: {
        version: 1, billedThrough: "launch27", launch27BookingIds: [601], phoneKey: "2025550101", addressKey: "1fixtureroad" } }) }],
      cleanerJobs: [{ id: 5, bookingId: 601, requestedTeam: "Team Rosa" }],
      teams,
    });
    const memory = await readVisitMemory(db, { bookingId: 42, leadflowJobId: 80 });
    expect(memory.launch27RequestedTeam).toBe("Team Rosa");
    expect(memory.noteRequest).toMatchObject({ kind: "want", teamId: 4, teamName: "Team Ana", source: "general" });
    expect(memory.confirmation).toBeNull();
    expect(statements.every(sql => /^select /i.test(sql))).toBe(true);
  });

  it("ignores an appointment that belongs to another booking, and returns nothing when there is nothing to show", async () => {
    const { db } = fakeDb({
      jobs: [{ id: 81, bookingId: 77, launch27BookingId: 700, customerNotes: "Please send Team Rosa" }],
      bookings: [{ id: 42, companyNotes: null, specialRequestNotes: [], priceSnapshot: "{}" }],
      cleanerJobs: [{ id: 1, bookingId: 700, requestedTeam: "Team Rosa" }],
      calls: [{ id: 1, leadflowJobId: 81, aiNotes: '["Lockbox"]', completedAt: 1 }],
      teams,
    });
    expect(await readVisitMemory(db, { bookingId: 42, leadflowJobId: 81 })).toEqual({ launch27RequestedTeam: null, noteRequest: null, confirmation: null });
    expect(await readVisitMemory(db, {})).toEqual({ launch27RequestedTeam: null, noteRequest: null, confirmation: null });
  });
});

describe("screens (display only)", () => {
  const drawer = read("client/src/pages/BookingsCRMExactLive.tsx");
  const piece = read("client/src/components/BookingVisitMemory.tsx");
  const schedule = read("client/src/pages/LeadflowScheduleCRMExactLive.tsx");
  const router = read("server/leadflowScheduleRouter.ts");
  const bookingsRouter = read("server/bookingsRouter.ts");

  it("the Booking CRM team row shows the request right after the team picker, before the portal link", () => {
    const team = drawer.slice(drawer.indexOf('aria-label="Team"'), drawer.indexOf("</section>", drawer.indexOf('aria-label="Team"')));
    expect(team.indexOf('aria-label="Assign cleaning team"')).toBeGreaterThan(0);
    expect(team.indexOf("<BookingTeamRequest")).toBeGreaterThan(team.indexOf('aria-label="Assign cleaning team"'));
    expect(team.indexOf("<BookingTeamRequest")).toBeLessThan(team.indexOf("<BookingTeamMagicLink"));
    expect(drawer).toContain("<BookingConfirmationNotes {...visitRef} />");
    expect(piece).toContain("trpc.bookings.visitMemory.useQuery");
    expect(piece).not.toMatch(/useMutation|fetch\(/);
  });

  it("the new schedule card shows Launch27 requests again, red with the assigned team when it does not match", () => {
    expect(router).toContain("requestedTeam: job.launch27BookingId != null ? requestedTeams.byBooking.get(job.launch27BookingId) ?? null : null,");
    expect(router).not.toContain("requestedTeam: null,");
    expect(schedule).toContain('<span className={`scr-request is-${status}`}');
    expect(schedule).toContain('{status === "mismatch" && ` · assigned to ${assigned}`}');
    expect(read("client/src/pages/schedule-palette-balance.css")).toContain(".scr-request.is-mismatch {");
  });

  it("the visit lookup is a read-only query for staff", () => {
    const procedure = bookingsRouter.slice(bookingsRouter.indexOf("visitMemory: bookingsAgentProcedure"), bookingsRouter.indexOf("saveGeneralInstructions: bookingsAgentProcedure"));
    expect(procedure).toContain(".query(");
    expect(procedure).not.toContain(".mutation(");
    expect(read("server/visitMemoryService.ts")).not.toMatch(/\.(insert|update|delete)\(|sendSms|execute\(sql`(UPDATE|INSERT|DELETE)/);
  });
});
