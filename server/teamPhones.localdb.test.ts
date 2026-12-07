// Settings → Team phones on a REAL local throwaway TiDB (invented data; nothing is sent).
// Runs only when ETA_TEST_DB points at 127.0.0.1; skipped otherwise.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { eq } from "drizzle-orm";
import { cleanerJobs, cleanerProfiles, leadflowJobs, schedulingTeams } from "../drizzle/schema";

vi.mock("./db", async importOriginal => ({ ...(await importOriginal<object>()), getDb: async () => (globalThis as any).__etaTestDb }));
vi.mock("./openphone", () => ({ sleep: async () => {}, sendSms: async () => { throw new Error("no texts in this test"); } }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: () => {} }));

const url = process.env.ETA_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any;
const NOW = Date.now();
const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(NOW));
const L27 = 880000 + (NOW % 10000);

run("team phones: real local TiDB", { timeout: 30_000 }, () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 4 });
    db = drizzle(pool);
    (globalThis as any).__etaTestDb = db;
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterAll(async () => { await pool?.end(); });

  it("lists active teams, shows missing phones, saves a phone, and the ETA lookup uses it", async () => {
    const { listTeamPhones, saveTeamPhone } = await import("./teamPhones");
    const { readTodayArrivalStatus } = await import("./instinct/todayArrivalStatus");
    // Team with a profile but no phone; team with no profile yet; team not linked to Launch27; archived team (hidden).
    const [a] = await db.insert(schedulingTeams).values({ name: "Team Phoneless", launch27TeamId: L27 + 1 });
    const [b] = await db.insert(schedulingTeams).values({ name: "Team Newprofile", launch27TeamId: L27 + 2 });
    const [c] = await db.insert(schedulingTeams).values({ name: "Team Unlinked" });
    await db.insert(schedulingTeams).values({ name: "Team Archived", launch27TeamId: L27 + 3, isArchived: 1 });
    const [profile] = await db.insert(cleanerProfiles).values({ name: "Team Phoneless", launch27TeamId: L27 + 1, phone: null });
    const teamA = Number(a.insertId), teamB = Number(b.insertId), teamC = Number(c.insertId), profileA = Number(profile.insertId);

    const before = await listTeamPhones(db);
    expect(before.find(row => row.teamId === teamA)).toEqual({ teamId: teamA, teamName: "Team Phoneless", linked: true, phone: null });
    expect(before.find(row => row.teamId === teamB)).toEqual({ teamId: teamB, teamName: "Team Newprofile", linked: true, phone: null });
    expect(before.find(row => row.teamId === teamC)).toEqual({ teamId: teamC, teamName: "Team Unlinked", linked: false, phone: null });
    expect(before.some(row => row.teamName === "Team Archived")).toBe(false);

    // A customer's cleaning today with Team Phoneless: no phone → Instinct can't ask the team.
    const customerPhone = `+1302555${String(NOW % 10000).padStart(4, "0")}`;
    const start = new Date(NOW + 30 * 60_000).toISOString();
    await db.insert(leadflowJobs).values({ origin: "launch27_import", launch27BookingId: L27, jobDate: TODAY, serviceDateTime: start, customerName: "Fiona Fictional", customerPhone, bookingStatus: "assigned", teamName: "Team Phoneless" });
    const [job] = await db.insert(cleanerJobs).values({ completedJobId: 0, bookingId: L27, cleanerProfileId: profileA, cleanerName: "Team Phoneless", teamName: "Team Phoneless", teamId: L27 + 1,
      jobDate: TODAY, serviceDateTime: start, customerName: "Fiona Fictional", customerPhone, bookingStatus: "assigned" });
    expect((await readTodayArrivalStatus(db, customerPhone, NOW)).arrival).toMatchObject({ askTeam: "not_possible" });

    // Bad numbers are refused. A team without a Launch27 link takes a phone too (owner, 2026-12-05), on its profile by name.
    await expect(saveTeamPhone(db, teamA, "12345")).rejects.toThrow(/10-digit/);
    expect(await saveTeamPhone(db, teamC, "(302) 555-1111")).toEqual({ phone: "+13025551111" });
    expect((await listTeamPhones(db)).find(row => row.teamId === teamC)).toEqual({ teamId: teamC, teamName: "Team Unlinked", linked: false, phone: "+13025551111" });

    // Add the missing phone: saved on the team's existing profile (no new profile), and the ETA lookup now finds it.
    expect(await saveTeamPhone(db, teamA, "(302) 555-0101")).toEqual({ phone: "+13025550101" });
    expect((await db.select().from(cleanerProfiles).where(eq(cleanerProfiles.launch27TeamId, L27 + 1))).map((row: any) => [row.id, row.phone])).toEqual([[profileA, "+13025550101"]]);
    const after = await readTodayArrivalStatus(db, customerPhone, NOW);
    expect(after.arrival).toMatchObject({ askTeam: "allowed" });
    expect(after.askTarget).toMatchObject({ cleanerJobId: Number(job.insertId), cleanerPhone: "+13025550101" });

    // A team with no profile yet gets one (linked by its Launch27 team ID), exactly as the operations feed would make it.
    await saveTeamPhone(db, teamB, "302-555-0202");
    expect((await db.select().from(cleanerProfiles).where(eq(cleanerProfiles.launch27TeamId, L27 + 2))).map((row: any) => [row.name, row.phone])).toEqual([["Team Newprofile", "+13025550202"]]);
    await saveTeamPhone(db, teamB, "302-555-0203");
    expect((await db.select().from(cleanerProfiles).where(eq(cleanerProfiles.launch27TeamId, L27 + 2))).map((row: any) => row.phone)).toEqual(["+13025550203"]);

    const list = await listTeamPhones(db);
    expect(list.find(row => row.teamId === teamA)?.phone).toBe("+13025550101");
    expect(list.find(row => row.teamId === teamB)?.phone).toBe("+13025550203");
  });

  it("a team is found by its phone in any stored format (E.164, 10 digits, formatted), from any incoming format", async () => {
    const { sameCleanerPhone } = await import("./cleanerPhoneMatch");
    const tail = String(NOW % 10000).padStart(4, "0");
    const stored = [`+1302556${tail}`, `302557${tail}`, `(302) 558-${tail}`];
    const ids: number[] = [];
    for (const phone of stored) ids.push(Number((await db.insert(cleanerProfiles).values({ name: `Team Format ${phone}`, phone }))[0].insertId));
    const incoming = [[`302556${tail}`, ids[0]], [`+1302557${tail}`, ids[1]], [`1-302-558-${tail}`, ids[2]]] as const;
    for (const [phone, id] of incoming)
      expect((await db.select({ id: cleanerProfiles.id }).from(cleanerProfiles).where(sameCleanerPhone(cleanerProfiles.phone, phone))).map((row: any) => row.id)).toEqual([id]);
    for (const bad of ["", null, "12345"])
      expect(await db.select({ id: cleanerProfiles.id }).from(cleanerProfiles).where(sameCleanerPhone(cleanerProfiles.phone, bad))).toEqual([]);
  });
});
