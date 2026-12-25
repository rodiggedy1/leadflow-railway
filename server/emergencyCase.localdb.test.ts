// Emergency mode end to end on a REAL local throwaway TiDB, with a FAKE text service, FAKE AI answers and a FAKE team change
// (nothing is sent anywhere, no AI runs). Invented 555 numbers and names only. Runs only when EMERGENCY_TEST_DB points at 127.0.0.1.
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import {
  acceptJob, closeEmergency, emergencyWaitingOn, handleEmergencyTeamText, offerAgain, offerJobs, readEmergencyCard, runEmergencyChecks,
  sendHeldTexts, startEmergency, textToReschedule, type EmergencyDeps, type TeamContact, type TodayJob,
} from "./emergencyCase";
import { evaluatePostconditions } from "./migrations/postconditions";

const url = process.env.EMERGENCY_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any;

const T0 = Date.parse("2026-12-25T15:00:00Z"); // 10:00 AM Eastern
const MIN = 60_000;
const ROSA = "+12025550177", JO = "+12025550188", NOVA = "+12025550199", EMILY = "+12025550142", DAN = "+12025550143";
const contacts = new Map<number, TeamContact>([
  [1, { teamId: 1, name: "Team Rosa", launch27TeamId: null, phone: ROSA, cleanerProfileId: null }],
  [2, { teamId: 2, name: "Team Jo", launch27TeamId: null, phone: JO, cleanerProfileId: null }],
  [3, { teamId: 3, name: "Team Nova", launch27TeamId: null, phone: NOVA, cleanerProfileId: null }],
  [4, { teamId: 4, name: "Team Kit", launch27TeamId: null, phone: null, cleanerProfileId: null }],
  [5, { teamId: 5, name: "Team Park", launch27TeamId: null, phone: "+12025550166", cleanerProfileId: null }],
]);
const today = (over: Partial<TodayJob> & { jobId: number; teamId: number }): TodayJob => ({ bookingId: over.jobId + 500, teamName: contacts.get(over.teamId)!.name,
  customerName: "Jo Park", customerPhone: "+12025550100", address: "1 Main St, Washington, DC 20001", time: "09:00", timeLabel: "9–11 AM",
  service: "2 bed / 1 bath standard clean", instructions: null, portalStatus: null, serviceDateTime: null, ...over });
let jobs: TodayJob[] = [];
let clock = T0;
let settings: Record<string, string> = {};
let sent: Array<{ to: string; body: string }> = [];
let answers: string[] = [];
let assigned: Array<{ jobId: number; teamId: number }> = [];
let escalated: string[] = [];
let avoided = new Map<number, Array<{ teamId: number | null }>>();
const deps: EmergencyDeps = {
  now: () => clock,
  readSetting: async (key, fallback) => settings[key] ?? fallback,
  send: async (to, body) => { sent.push({ to, body }); return { success: true, messageId: `MSG-${sent.length}` }; },
  broadcast: () => {},
  read: async () => answers.shift() ?? "{}",
  assign: async (_db, job, team) => { assigned.push({ jobId: job.jobId, teamId: team.teamId }); return { ok: true }; },
  contacts: async () => contacts,
  todaysJobs: async () => jobs,
  avoided: async () => avoided,
  escalate: async (_db, _phone, reason) => { escalated.push(reason); },
};
const rows = async (query: string, params: unknown[] = []) => (await pool.query(query, params))[0] as any[];
const to = (phone: string) => sent.filter(item => item.to === phone).map(item => item.body);
const card = async (id: number) => (await readEmergencyCard(db, id))!;
const startRosa = (over: Record<string, unknown> = {}) => startEmergency(db, { teamId: 1, reason: "car broke down", evidenceQuote: "my car broke down", startedBy: "Team Rosa", ...over }, deps);

run("emergency mode on a real local TiDB", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 8, timezone: "Z" });
    db = drizzle(pool);
    await pool.query("DROP TABLE IF EXISTS emergency_job_offers");
    await pool.query(readFileSync("server/versioned-migrations/0096_create_emergency_job_offers.sql", "utf8"));
    // Re-running the migration is harmless (re-runnable).
    await pool.query(readFileSync("server/versioned-migrations/0096_create_emergency_job_offers.sql", "utf8"));
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => {
    for (const table of ["ops_chat_messages", "emergency_job_offers", "sms_opt_outs", "conversation_sessions", "instinct_conversation_pauses"]) await pool.query(`DELETE FROM ${table}`);
    clock = T0; sent = []; answers = []; assigned = []; escalated = []; avoided = new Map();
    settings = { aiUrgentSameDayTexts: "true", aiUrgentSameDayTestPhones: "" };
    jobs = [
      today({ jobId: 11, teamId: 1, customerName: "Emily Carter", customerPhone: EMILY, address: "12 Elm St, Arlington, VA 22201", time: "13:00", timeLabel: "1–3 PM", service: "3 bed / 2 bath standard clean", instructions: "Key under the mat." }),
      today({ jobId: 12, teamId: 1, customerName: "Dan Ruiz", customerPhone: DAN, address: "4 Oak Ave, Bethesda, MD 20814", time: "15:00", timeLabel: "3–5 PM" }),
      today({ jobId: 10, teamId: 1, customerName: "Kit Noone", portalStatus: "completed" }),
      today({ jobId: 21, teamId: 2 }), today({ jobId: 31, teamId: 3 }), today({ jobId: 41, teamId: 4 }),
    ];
  });

  it("the table the migration creates passes the deploy's own after-checks (same queries as the migration runner)", async () => {
    const expected = JSON.parse(readFileSync("server/versioned-migrations/0096_create_emergency_job_offers.postconditions.json", "utf8"));
    const columns = (await rows(`SELECT column_name, column_type, is_nullable, extra, column_default
         FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? ORDER BY ordinal_position`, [expected.table]))
      .map(row => ({ name: row.column_name, columnType: row.column_type, nullable: String(row.is_nullable).toUpperCase() === "YES",
        autoIncrement: String(row.extra).toLowerCase().includes("auto_increment"), default: row.column_default }));
    const indexMap = new Map<string, { name: string; unique: boolean; columns: string[] }>();
    for (const row of await rows(`SELECT index_name, non_unique, seq_in_index, column_name
         FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? ORDER BY index_name, seq_in_index`, [expected.table])) {
      const current = indexMap.get(row.index_name) ?? { name: row.index_name, unique: Number(row.non_unique) === 0, columns: [] };
      current.columns[row.seq_in_index - 1] = row.column_name;
      indexMap.set(row.index_name, current);
    }
    expect(columns.length).toBe(10);
    expect(evaluatePostconditions(expected, true, columns, Array.from(indexMap.values()))).toEqual({ tableExists: true, valid: true, differences: [] });
  });

  it("asks the team which jobs (completed jobs left out); a second report of the same team opens no second case", async () => {
    const first = await startRosa();
    expect(first).toMatchObject({ alreadyOpen: false, error: null });
    expect(to(ROSA)).toEqual(["Sorry about the car, Rosa. Which of today's jobs can't you make? Emily in Arlington 1–3 PM, Dan in Bethesda 3–5 PM."]);
    expect((await card(first.cardId!)).meta.jobs.map(job => job.jobId)).toEqual([11, 12]);
    const again = await startRosa({ startedBy: "Maya" });
    expect(again).toEqual({ cardId: first.cardId, alreadyOpen: true, error: null });
    expect((await rows("SELECT id FROM ops_chat_messages WHERE quickAction = 'emergency_case'")).length).toBe(1);
    expect(sent.length).toBe(1);
    expect(await emergencyWaitingOn(db, "(202) 555-0177")).toBe(true);
    expect(await emergencyWaitingOn(db, "(202) 555-0111")).toBe(false);
  });

  it("the team says which jobs → customers told, other working teams offered (don't-send and no-phone skipped, days off ignored)", async () => {
    avoided = new Map([[511, [{ teamId: 3 }]]]); // Emily's customer tagged Team Nova don't-send
    const { cardId } = await startRosa();
    answers.push(JSON.stringify({ cantMake: ["J11", "J12"], all: false, none: false, evidenceQuote: "both" }));
    expect(await handleEmergencyTeamText(db, ROSA, "both, sorry", deps)).toBe(true);
    expect(to(EMILY)).toEqual(["Hi Emily, the team scheduled for today had a vehicle problem. We're sorting it out and will update you shortly."]);
    expect(to(DAN).length).toBe(1);
    // Team Jo works today: one text with both jobs. Team Nova: only Dan's job. Team Kit: no phone. Team Park: no job today.
    expect(to(JO)).toEqual(["URGENT jobs today: 3 bed / 2 bath standard clean in Arlington, 1–3 PM; 2 bed / 1 bath standard clean in Bethesda, 3–5 PM. Can you take any of them?"]);
    expect(to(NOVA)).toEqual(["URGENT job today: 2 bed / 1 bath standard clean in Bethesda, 3–5 PM. Can you take it?"]);
    expect(to("+12025550166")).toEqual([]);
    const meta = (await card(cardId!)).meta;
    expect(meta.jobs.find(job => job.jobId === 11)).toMatchObject({ state: "offered", offeredTo: ["Team Jo"] });
    expect(meta.jobs.find(job => job.jobId === 11)!.skipped).toEqual(expect.arrayContaining(["Team Nova (don't-send)", "Team Kit (no phone)"]));
    // A restart re-running the offer step sends nothing twice.
    const before = sent.length;
    await offerJobs(db, cardId!, [11, 12], "auto", "LeadFlow AI", deps);
    expect(sent.length).toBe(before);
    expect((await rows("SELECT COUNT(*) AS n FROM emergency_job_offers"))[0].n).toBe(3);
  });

  it("first team to accept wins, even when two answer at the same moment; the job goes to one team only", async () => {
    const { cardId } = await startRosa({ jobIds: [11] });
    expect(to(JO).length).toBe(1); expect(to(NOVA).length).toBe(1);
    sent = [];
    const results = await Promise.all([acceptJob(db, cardId!, 11, 2, null, "Team Jo", deps), acceptJob(db, cardId!, 11, 3, null, "Team Nova", deps)]);
    expect(results.sort()).toEqual(["taken", "won"]);
    expect(assigned.length).toBe(1);
    const winner = assigned[0].teamId === 2 ? JO : NOVA, loser = winner === JO ? NOVA : JO;
    expect(await rows("SELECT teamId FROM emergency_job_offers WHERE wonKey IS NOT NULL")).toEqual([{ teamId: assigned[0].teamId }]);
    expect(to(winner)).toEqual(["Thanks, it's yours! Emily Carter, 12 Elm St, Arlington, VA 22201, 1–3 PM. Instructions: Key under the mat."]);
    expect(to(loser)).toEqual(["Thanks, that job's been taken."]);
    expect(to(EMILY)).toEqual(["Another Maids in Black team will be there between 1–3 PM. Sorry for the change!"]);
    const after = await card(cardId!);
    expect(after.active).toBe(false); // the only job to cover is covered: the case closes
    expect(await acceptJob(db, cardId!, 11, 3, null, "Team Nova", deps)).not.toBe("won");
  });

  it("a natural yes from a team takes the job; a later time asks the customer and tells the office", async () => {
    const { cardId } = await startRosa({ jobIds: [11, 12] });
    answers.push(JSON.stringify({ aboutOffer: true, takes: [{ jobKey: "J12", time: "16:00" }], declines: false, unclear: false, evidenceQuote: "I'll take Bethesda at 4" }));
    expect(await handleEmergencyTeamText(db, JO, "I'll take Bethesda at 4", deps)).toBe(true);
    expect(assigned).toEqual([{ jobId: 12, teamId: 2 }]);
    expect(to(DAN).at(-1)).toBe("Another Maids in Black team can be there at 4 PM instead of 3–5 PM. Is that OK?");
    expect(escalated.some(line => line.includes("was asked whether 4 PM is OK"))).toBe(true);
    // Team Nova was offered both jobs; it is told which one is taken.
    expect(to(NOVA).at(-1)).toBe("Thanks, that job's been taken (Bethesda, 3–5 PM).");
    expect((await card(cardId!)).meta.jobs.find(job => job.jobId === 11)!.state).toBe("offered");
  });

  it("unclear → asks back; a no → declined; a text about something else goes to the usual reply", async () => {
    const { cardId } = await startRosa({ jobIds: [11, 12] });
    answers.push(JSON.stringify({ aboutOffer: true, takes: [], declines: false, unclear: true, evidenceQuote: "I can do one" }));
    expect(await handleEmergencyTeamText(db, JO, "I can do one", deps)).toBe(true);
    expect(to(JO).at(-1)).toBe("Thanks! Which one can you take? Arlington 1–3 PM, Bethesda 3–5 PM.");
    answers.push(JSON.stringify({ aboutOffer: true, takes: [], declines: true, unclear: false, evidenceQuote: "can't today" }));
    expect(await handleEmergencyTeamText(db, NOVA, "sorry can't today", deps)).toBe(true);
    expect((await rows("SELECT status FROM emergency_job_offers WHERE teamId = 3"))).toEqual([{ status: "declined" }, { status: "declined" }]);
    answers.push(JSON.stringify({ aboutOffer: false, takes: [], declines: false, unclear: false, evidenceQuote: "" }));
    expect(await handleEmergencyTeamText(db, JO, "what time is my 9am tomorrow?", deps)).toBe(false);
    expect(assigned).toEqual([]);
    expect((await card(cardId!)).active).toBe(true);
  });

  it("nobody takes it in 15 minutes → the office is told, once", async () => {
    const { cardId } = await startRosa({ jobIds: [11] });
    clock += 14 * MIN; await runEmergencyChecks(db, deps);
    expect(escalated).toEqual([]);
    clock += 1 * MIN; await runEmergencyChecks(db, deps);
    clock += 1 * MIN; await runEmergencyChecks(db, deps);
    expect(escalated).toEqual(["nobody has taken Emily's job (1–3 PM) 15 minutes after I offered it."]);
    expect((await card(cardId!)).meta.jobs[0].state).toBe("office");
    // [Offer again] reminds the teams, and the 15 minutes start again.
    sent = [];
    expect((await offerAgain(db, cardId!, 11, "Ann (staff)", deps)).offered).toBe(2);
    expect((await card(cardId!)).meta.jobs[0]).toMatchObject({ state: "offered", alertedAt: null });
    // [Text Emily to reschedule]
    expect(await textToReschedule(db, cardId!, 11, "Ann (staff)", deps)).toBe("sent");
    expect(to(EMILY).at(-1)).toBe("Hi Emily, we're so sorry, we couldn't find another team for today. Can we reschedule your cleaning? Just reply with a day that works for you.");
  });

  it("urgent texts off → nothing sent on its own; texts wait on the card; [Send these texts] sends them, offers once per team", async () => {
    settings.aiUrgentSameDayTexts = "false";
    const { cardId } = await startRosa({ jobIds: [11] });
    expect(sent).toEqual([]);
    expect(await rows("SELECT id FROM emergency_job_offers")).toEqual([]);
    expect((await card(cardId!)).meta.held.map(item => item.kind).sort()).toEqual(["customer_first", "offer", "offer"]);
    expect((await sendHeldTexts(db, cardId!, "Ann (staff)", deps)).sent).toBe(3);
    expect(to(EMILY).length).toBe(1); expect(to(JO).length).toBe(1); expect(to(NOVA).length).toBe(1);
    expect((await sendHeldTexts(db, cardId!, "Ann (staff)", deps)).sent).toBe(0);
    expect(sent.length).toBe(3);
  });

  it("test numbers only: only those are texted on their own", async () => {
    settings.aiUrgentSameDayTestPhones = "2025550188";
    await startRosa({ jobIds: [11] });
    expect(sent.map(item => item.to)).toEqual([JO]);
  });

  it("never texts anyone who opted out, not even from a button", async () => {
    await pool.query("INSERT INTO sms_opt_outs (phone) VALUES (?), (?)", [NOVA, EMILY]);
    const { cardId } = await startRosa({ jobIds: [11] });
    expect(to(NOVA)).toEqual([]); expect(to(EMILY)).toEqual([]);
    expect(to(JO).length).toBe(1);
    await sendHeldTexts(db, cardId!, "Ann (staff)", deps);
    expect(await textToReschedule(db, cardId!, 11, "Ann (staff)", deps)).toBe("skipped");
    expect(to(NOVA)).toEqual([]); expect(to(EMILY)).toEqual([]);
  });

  it("the team can make it after all → closes, nothing else sent; Close button; a case from yesterday closes", async () => {
    const { cardId } = await startRosa();
    answers.push(JSON.stringify({ cantMake: [], all: false, none: true, evidenceQuote: "we got a ride" }));
    expect(await handleEmergencyTeamText(db, ROSA, "never mind we got a ride", deps)).toBe(true);
    expect((await card(cardId!)).active).toBe(false);
    expect(sent.length).toBe(1);
    const second = await startEmergency(db, { teamId: 2, reason: "sick", startedBy: "Maya", jobIds: [21] }, deps);
    expect(to(JO)).toEqual([]);
    expect(await closeEmergency(db, second.cardId!, "Ann (staff)", deps)).toBe(true);
    const third = await startEmergency(db, { teamId: 3, reason: "", startedBy: "Maya" }, deps);
    clock += 24 * 60 * MIN; await runEmergencyChecks(db, deps);
    expect((await card(third.cardId!)).meta.closedBy).toBe("end of day");
  });
});
