// Lockouts end to end on a REAL local throwaway TiDB, with a FAKE text service and a FAKE caller (nothing is sent or
// called anywhere, no AI runs). Invented 555 numbers only. Runs only when BOARD_ROUTING_TEST_DB points at 127.0.0.1.
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import {
  callCustomerFromButton, closeLockout, customerLockoutText, declineFromButton, handleLockoutCustomerText, handleLockoutTeamText,
  openLockoutLinesForTeam, readLockoutCard, runLockoutChecks, startLockoutCase, stagingTestStep, startStagingTestLockout, teamCheckText,
  textCustomerFromButton, type LockoutDeps,
} from "./lockoutCase";
import { pauseInstinct } from "./instinct/conversationPause";
import { resetBoardRoutingForTests, routeFeed } from "./boardRouting";

const url = process.env.BOARD_ROUTING_TEST_DB;
const local = Boolean(url && /^mysql:\/\/[^@]*@127\.0\.0\.1:\d+\//.test(url));
const run = local ? describe : describe.skip;
let pool: mysql.Pool, db: any;

const T0 = Date.parse("2026-12-18T15:00:00Z"); // 10:00 AM Eastern
const MIN = 60_000;
const CUSTOMER = "+12025550142", TEAM = "+12025550177";
let clock = T0;
let settings: Record<string, string> = {};
let sent: Array<{ to: string; body: string }> = [];
let sendOk = true;
let calls: Array<{ input: any; by: string }> = [];
const deps: LockoutDeps = {
  now: () => clock,
  readSetting: async (key, fallback) => settings[key] ?? fallback,
  send: async (to, body) => { sent.push({ to, body }); return sendOk ? { success: true, messageId: `MSG-${sent.length}` } : { success: false, error: "carrier refused" }; },
  placeCall: async (_db, input, by) => { calls.push({ input, by }); return { vapiCallId: `VAPI-${calls.length}` }; },
  broadcast: () => {},
};
const rows = async (query: string, params: unknown[] = []) => (await pool.query(query, params))[0] as any[];
let jobSeq = 0;
const start = (over: Record<string, unknown> = {}) => startLockoutCase(db, {
  jobKey: `leadflow:${++jobSeq}`, customerName: "Emily Carter", customerPhone: "(202) 555-0142", address: "123 Main St, Washington, DC 20001",
  jobTime: "10:00 AM", cleanerId: 4, cleanerName: "Team Rosa", cleanerPhone: "(202) 555-0177", evidenceQuote: "nobody is answering the door", ...over,
}, deps);
const card = async (id: number) => (await readLockoutCard(db, id))!;
const board = async () => (await rows("SELECT * FROM conversation_boards WHERE conversationKey = 'phone:+12025550142'"))[0] ?? null;
const tick = async (minutes: number) => { clock += minutes * MIN; await runLockoutChecks(db, deps); };
const boardOf = async (id: number) => { resetBoardRoutingForTests(); return (await routeFeed(db, { messageIds: [id], teamSessionIds: [] }, clock)).refs[`m:${id}`]?.board; };

run("lockouts on a real local TiDB", () => {
  beforeAll(async () => {
    pool = mysql.createPool({ uri: url!, connectionLimit: 8, timezone: "Z" });
    db = drizzle(pool);
    for (const [table, file] of [["conversation_boards", "0090_create_conversation_boards.sql"], ["instinct_conversation_pauses", "0085_create_instinct_conversation_pauses.sql"]]) {
      await pool.query(`DROP TABLE IF EXISTS ${table}`);
      await pool.query(readFileSync(`server/versioned-migrations/${file}`, "utf8"));
    }
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => {
    for (const table of ["ops_chat_messages", "conversation_boards", "instinct_conversation_pauses", "sms_opt_outs", "conversation_sessions", "field_mgmt_calls", "call_templates"]) {
      await pool.query(`DELETE FROM ${table}`);
    }
    clock = T0; sent = []; calls = []; sendOk = true;
    settings = { aiUrgentSameDayTexts: "true", aiUrgentSameDayTestPhones: "" };
  });

  it("switch on: texts Emily right away, checks with Rosa after 5 minutes, YES closes it", async () => {
    const started = await start();
    expect(started).toMatchObject({ customerTexted: true, alreadyOpen: false });
    expect(sent).toEqual([{ to: CUSTOMER, body: "Hi Emily, your Maids in Black team is at 123 Main St but can't get in. Can you call or text us back so we can get started?" }]);
    let c = await card(started.cardId!);
    expect(c.meta.step).toBe("customer_texted");
    const [row] = await rows("SELECT channel, authorName, quickAction, body, cardStatus, activeDedupKey FROM ops_chat_messages WHERE id = ?", [started.cardId]);
    expect(row).toMatchObject({ channel: "command", authorName: "LeadFlow AI", quickAction: "lockout_case", cardStatus: "active", activeDedupKey: `lockout:2026-12-18:leadflow:${jobSeq}` });
    expect(row.body).toBe("Rosa can't get into Emily's. I texted Emily and I'll check with Rosa at 10:05 AM.");

    await tick(4); // not yet
    expect(sent).toHaveLength(1);
    await tick(1);
    expect(sent[1]).toEqual({ to: TEAM, body: "Hi Rosa, did you get into Emily's? Reply YES or NO." });
    expect((await card(started.cardId!)).meta.step).toBe("asked_team");
    expect(await openLockoutLinesForTeam(db, "2025550177")).toHaveLength(1);

    expect(await handleLockoutTeamText(db, "(202) 555-0177", "YES", deps)).toBe("got_in");
    c = await card(started.cardId!);
    expect(c.active).toBe(false);
    expect(c.meta).toMatchObject({ step: "closed", outcome: "got_in", closedBy: "Rosa" });
    expect((await rows("SELECT cardStatus, activeDedupKey FROM ops_chat_messages WHERE id = ?", [started.cardId]))[0]).toEqual({ cardStatus: "resolved", activeDedupKey: null });
    expect(await board()).toBeNull(); // never escalated
    await tick(10);
    expect(sent).toHaveLength(2); // nothing more after it's closed
  });

  it("no answer → offers a call and raises it; call → result → asks again → NO → final call → office", async () => {
    const { cardId } = await start();
    expect(await boardOf(cardId!)).toBe("same-day-operations");
    await tick(5); // asks Rosa
    await tick(5); // no answer
    let c = await card(cardId!);
    expect(c.meta.step).toBe("offer_call");
    expect(c.meta.notes.at(-1)!.text).toBe("Rosa didn't answer in 5 minutes.");
    expect(await board()).toMatchObject({ escalatedBy: "AI", escalationReason: "Lockout: the team still can't get in" });
    expect(await boardOf(cardId!)).toBe("command"); // raised: shows in Command Chat with the call button

    // Staff press "Yes, call Emily": the existing script, filled with her first name.
    await pool.query("INSERT INTO call_templates (name, triggerType, targetType, scriptTemplate) VALUES ('Access Issue — Client', 'no_access', 'client', 'Hi {{client_name}}, this is Madison from Maids in Black. Your team is at your door.')");
    expect(await callCustomerFromButton(db, cardId!, "Rizalina", deps)).toEqual({ ok: true, message: "Calling Emily." });
    expect(calls[0]).toMatchObject({ by: "Rizalina", input: { phone: CUSTOMER, personName: "Emily Carter", audience: "customer", scriptMode: "literal", language: "en",
      script: "Hi Emily, this is Madison from Maids in Black. Your team is at your door.", leadflowJobId: jobSeq } });
    expect((await card(cardId!)).meta).toMatchObject({ step: "calling", round: 1 });
    expect((await callCustomerFromButton(db, cardId!, "Rizalina", deps)).ok).toBe(false); // no double call

    await tick(1); // call still going
    expect((await card(cardId!)).meta.step).toBe("calling");
    await pool.query(`INSERT INTO field_mgmt_calls (cleanerJobId, step, calledPhone, vapiCallId, outcome, durationSeconds, endedReason, summary, transcript, recordingUrl)
      VALUES (0, 'client', ?, 'VAPI-1', 'answered', 42, 'customer-ended-call', 'Emily is coming down to open the door.', 'AI: Hi Emily...\nUser: Coming down now!', 'https://example.com/rec-1.wav')`, [CUSTOMER]);
    await tick(1);
    c = await card(cardId!);
    expect(c.meta.step).toBe("after_call");
    expect(c.calls[0]).toMatchObject({ by: "Rizalina", final: false, ended: true, outcome: "answered", durationSeconds: 42, summary: "Emily is coming down to open the door.",
      transcript: "AI: Hi Emily...\nUser: Coming down now!", recordingUrl: "https://example.com/rec-1.wav" });

    await tick(5); // checks with Rosa again
    expect(sent.filter(s => s.to === TEAM)).toHaveLength(2);
    expect(await handleLockoutTeamText(db, TEAM, "no", deps)).toBe("still_out");
    c = await card(cardId!);
    expect(c.meta.step).toBe("offer_call");
    expect(c.meta.round).toBe(1);

    // "Yes, call Emily again (final notice)": the final script (fallback when none saved).
    expect((await callCustomerFromButton(db, cardId!, "Rizalina", deps)).ok).toBe(true);
    expect(calls[1].input.scenario).toContain("final notice");
    expect(calls[1].input.script).toContain("Emily");
    await tick(16); // the result never came back: after 15 minutes it moves on
    expect((await card(cardId!)).meta.step).toBe("after_call");
    await tick(5); // asks once more
    await tick(5); // no answer after the final call → the office decides
    c = await card(cardId!);
    expect(c.meta).toMatchObject({ step: "office", round: 2 });
    expect(c.calls[1]).toMatchObject({ final: true, ended: false, outcome: null });

    await closeLockout(db, cardId!, "got_in", "Rizalina", null, deps);
    expect(await board()).toMatchObject({ resolvedBy: "AI", resolvedAtMs: clock }); // handed back to its board
    expect(await boardOf(cardId!)).toBe("same-day-operations");
  });

  it("switch off: no text until someone presses \"Yes, text Emily\"", async () => {
    settings.aiUrgentSameDayTexts = "false";
    const { cardId, customerTexted } = await start();
    expect(customerTexted).toBe(false);
    expect(sent).toEqual([]);
    let c = await card(cardId!);
    expect(c.meta).toMatchObject({ step: "needs_text", heldReason: "texting on my own is off in Settings" });
    expect(await board()).toMatchObject({ escalatedBy: "AI", escalationReason: "Lockout: the team can't get in" });
    await tick(10);
    expect(sent).toEqual([]); // waits for staff

    expect(await textCustomerFromButton(db, cardId!, "Rizalina", deps)).toEqual({ ok: true, message: "Texted Emily." });
    expect(sent).toEqual([{ to: CUSTOMER, body: customerLockoutText("Emily Carter", "123 Main St") }]);
    c = await card(cardId!);
    expect(c.meta.step).toBe("customer_texted");
    expect(c.meta.texts[0]).toMatchObject({ by: "Rizalina", status: "sent" });
    expect((await textCustomerFromButton(db, cardId!, "Rizalina", deps)).ok).toBe(false); // only once
    // The team check also needs the switch: with it off, the card offers a call instead of texting Rosa.
    await tick(5);
    expect(sent).toHaveLength(1);
    expect((await card(cardId!)).meta.step).toBe("offer_call");
  });

  it("\"No thanks\" hands it to the office; nothing is sent or called", async () => {
    settings.aiUrgentSameDayTexts = "false";
    const { cardId } = await start();
    expect(await declineFromButton(db, cardId!, "Rizalina", deps)).toBe(true);
    const c = await card(cardId!);
    expect(c.meta.step).toBe("office");
    expect(c.meta.notes.at(-1)!.text).toBe("Rizalina said no thanks.");
    expect(sent).toEqual([]); expect(calls).toEqual([]);
  });

  it("test numbers: only listed numbers are texted on their own", async () => {
    settings.aiUrgentSameDayTestPhones = "(202) 555-0199";
    const { cardId } = await start();
    expect(sent).toEqual([]);
    expect((await card(cardId!)).meta).toMatchObject({ step: "needs_text", heldReason: "not one of the test numbers in Settings" });
    settings.aiUrgentSameDayTestPhones = "(202) 555-0142, (202) 555-0177";
    await start();
    expect(sent).toHaveLength(1);
  });

  it("opted out: never texted, not even from the button; a call is offered", async () => {
    await pool.query("INSERT INTO sms_opt_outs (phone) VALUES ('+12025550142')");
    const { cardId } = await start();
    expect(sent).toEqual([]);
    expect((await card(cardId!)).meta).toMatchObject({ step: "offer_call", heldReason: "they opted out of texts" });
    expect((await textCustomerFromButton(db, cardId!, "Rizalina", deps)).ok).toBe(false);
    expect(sent).toEqual([]);
  });

  it("staff are texting Emily (AI paused): the card asks staff first", async () => {
    await pauseInstinct(db, { phone: CUSTOMER, source: "button", byName: "Rizalina", at: T0 - MIN }, T0 - MIN);
    const { cardId } = await start();
    expect(sent).toEqual([]);
    expect((await card(cardId!)).meta).toMatchObject({ step: "needs_text", heldReason: "staff are texting them" });
  });

  it("a text that doesn't go through: the card offers a call", async () => {
    sendOk = false;
    const { cardId, customerTexted } = await start();
    expect(customerTexted).toBe(false);
    const c = await card(cardId!);
    expect(c.meta).toMatchObject({ step: "offer_call", heldReason: "my text didn't go through" });
    expect(c.meta.texts[0]).toMatchObject({ status: "failed", detail: "carrier refused" });
  });

  it("one case per job: saying it again adds a note, not a second text", async () => {
    const first = await start({ jobKey: "leadflow:500" });
    const again = await start({ jobKey: "leadflow:500" });
    expect(again).toEqual({ cardId: first.cardId, customerTexted: false, alreadyOpen: true });
    expect(sent).toHaveLength(1);
    expect((await card(first.cardId!)).meta.notes.at(-1)!.text).toBe("Rosa said again they can't get in.");
    expect(await rows("SELECT id FROM ops_chat_messages WHERE quickAction = 'lockout_case'")).toHaveLength(1);
  });

  it("Emily's reply is noted on the card; Rosa's normal chat doesn't move it", async () => {
    const { cardId } = await start();
    expect(await handleLockoutCustomerText(db, "2025550142", "So sorry, coming down now", deps)).toBe(true);
    expect((await card(cardId!)).meta.notes.at(-1)!.text).toBe('Emily replied: "So sorry, coming down now"');
    expect(await handleLockoutTeamText(db, TEAM, "Is there parking out front?", deps)).toBeNull();
    expect(await handleLockoutTeamText(db, TEAM, "yes", deps)).toBeNull(); // a plain yes before LeadFlow asked anything
    expect((await card(cardId!)).meta.step).toBe("customer_texted");
    expect(await handleLockoutTeamText(db, TEAM, "we're in now, thanks", deps)).toBe("got_in");
    expect(sent).toHaveLength(1);
  });

  it("closes itself on its own after 4 hours", async () => {
    settings.aiUrgentSameDayTexts = "false";
    const { cardId } = await start();
    await tick(241);
    expect((await card(cardId!)).meta).toMatchObject({ step: "closed", outcome: "expired" });
  });

  it("staging test case: nothing sent or called, never moved by the scheduled check, buttons drive it", async () => {
    const id = (await startStagingTestLockout(db, deps))!;
    let c = await card(id);
    expect(c.meta).toMatchObject({ test: true, step: "customer_texted" });
    expect(c.meta.texts[0]).toMatchObject({ status: "sent", detail: "Staging test: not really sent" });
    expect(sent).toEqual([]);
    await tick(30);
    expect((await card(id)).meta.step).toBe("customer_texted");
    await stagingTestStep(db, id, "skip", deps);
    expect((await card(id)).meta.step).toBe("asked_team");
    await stagingTestStep(db, id, "team_no", deps);
    expect((await card(id)).meta.step).toBe("offer_call");
    expect((await callCustomerFromButton(db, id, "Rizalina", deps)).ok).toBe(true);
    c = await card(id);
    expect(calls).toEqual([]);
    expect(c.calls[0]).toMatchObject({ ended: true, outcome: "answered" });
    expect(c.calls[0].transcript).toContain("AI: Hi Emily");
    expect(await board()).toBeNull(); // test cases never escalate a real conversation
    expect(sent).toEqual([]);
    expect(teamCheckText("Team Rosa", "Emily Carter")).toBe("Hi Rosa, did you get into Emily's? Reply YES or NO.");
  });
});
