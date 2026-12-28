/**
 * AI teammates calling office staff (owner-approved 2026-12-26): only for an emergency nobody picked up in 20 minutes, or
 * when a person asks; everyone at once; the first to answer takes it; no answer = a missed-call line and nothing else;
 * one call per card. Invented people and data only; no network, no database.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { agents, opsChatMessages } from "../../drizzle/schema";
import {
  answerTeammateCall, answerTeammateCallTools, CARD_CALL_KEY_PREFIX, declineTeammateCall, EMERGENCY_UNANSWERED_MS, endTeammateCall,
  matchStaff, needsPersonSince, personActedOnCard, ringTeammateCall, runTeammateCallChecks, sweepTeammateCalls, TEAMMATE_RING_MS,
  teammateCallState, teammateCallStore, TeammateCallError, aiTeammateNames, type CallPerson,
} from "./teammateCalls";
import { MAYA_TEAMMATE } from "./chat";

const T0 = Date.UTC(2026, 11, 26, 16, 0, 0);
const STAFF = [
  { id: 1, name: "Avery Stone", email: "avery@example.test" },
  { id: 2, name: "Blake Rivers", email: "blake@example.test" },
  { id: 3, name: "Casey Moon", email: "casey@example.test" },
];
const person = (row: (typeof STAFF)[number]): CallPerson => ({ key: row.email, name: row.name, agentId: row.id });
const who = (row: (typeof STAFF)[number]) => ({ key: row.email, agentId: row.id, name: row.name });

function fakeDb(options: { cards?: Record<string, unknown>[]; replies?: Record<string, unknown>[] } = {}) {
  const inserted: Record<string, any>[] = [];
  const keys = new Set<string>();
  const chain = (rows: () => unknown[]) => {
    const self: any = { where: () => self, orderBy: () => self, limit: () => self, then: (done: (value: unknown) => unknown, fail?: (error: unknown) => unknown) => Promise.resolve(rows()).then(done, fail) };
    return self;
  };
  return {
    inserted,
    insert: () => ({
      values: async (values: Record<string, any>) => {
        if (values.activeDedupKey) {
          if (keys.has(values.activeDedupKey)) throw new Error("Duplicate entry for key uq_ops_active_sms_card");
          keys.add(values.activeDedupKey);
        }
        inserted.push(values);
        return [{ insertId: 5000 + inserted.length }];
      },
    }),
    select: () => ({ from: (table: unknown) => chain(() => table === agents ? STAFF : table === opsChatMessages ? options.replies ?? [] : []) }),
    execute: async () => [options.cards ?? []],
  };
}

const deps = (db: ReturnType<typeof fakeDb>, now = T0, extra: Record<string, unknown> = {}) => ({ db, now, publicKey: "public-test", origin: "https://app.example.test", ...extra });
const ask = (db: ReturnType<typeof fakeDb>, to: CallPerson[], now = T0) => ringTeammateCall(deps(db, now), {
  teammate: MAYA_TEAMMATE, to, about: "Emergency: are you at your desk?", brief: "Avery asked you to check if Casey is at her desk.",
  reason: "asked", askedBy: "Avery Stone", place: { channel: "command", parentId: 77 },
});

beforeEach(() => teammateCallStore.clear());

describe("when a card needs a person", () => {
  it("lockout: only the steps where the card waits for the office, never a test card", () => {
    expect(needsPersonSince("lockout_case", { step: "needs_text", stepAt: T0 })).toBe(T0);
    expect(needsPersonSince("lockout_case", { step: "offer_call", stepAt: T0 })).toBe(T0);
    expect(needsPersonSince("lockout_case", { step: "office", stepAt: T0 })).toBe(T0);
    expect(needsPersonSince("lockout_case", { step: "customer_texted", stepAt: T0 })).toBeNull();
    expect(needsPersonSince("lockout_case", { step: "calling", stepAt: T0 })).toBeNull();
    expect(needsPersonSince("lockout_case", { step: "office", stepAt: T0, test: true })).toBeNull();
  });
  it("emergency (team can't make it): the first job handed to the office, a held text, or 'Office: no answer'", () => {
    expect(needsPersonSince("emergency_case", { step: "working", jobs: [{ state: "office", alertedAt: T0 + 5 }, { state: "office", alertedAt: T0 }] })).toBe(T0);
    expect(needsPersonSince("emergency_case", { step: "working", held: [{ id: `${T0}-1` }] })).toBe(T0);
    expect(needsPersonSince("emergency_case", { step: "asking_team", notes: [{ text: "Office: no answer from the team", at: T0 }] })).toBe(T0);
    expect(needsPersonSince("emergency_case", { step: "asking_team", jobs: [{ state: "asked" }] })).toBeNull();
    expect(needsPersonSince("emergency_case", { step: "closed", jobs: [{ state: "office", alertedAt: T0 }] })).toBeNull();
  });
  it("a claim or a text by a person counts as a response; by an AI teammate or LeadFlow it doesn't", () => {
    const ai = aiTeammateNames();
    expect(personActedOnCard({ claimedBy: "Maya" }, T0, ai)).toBe(false);
    expect(personActedOnCard({ claimedBy: "Blake Rivers" }, T0, ai)).toBe(true);
    expect(personActedOnCard({ texts: [{ by: "LeadFlow AI", at: T0 + 1 }] }, T0, ai)).toBe(false);
    expect(personActedOnCard({ texts: [{ by: "Blake Rivers", at: T0 - 1 }] }, T0, ai)).toBe(false);
    expect(personActedOnCard({ calls: [{ by: "Blake Rivers", at: T0 + 1 }] }, T0, ai)).toBe(true);
  });
});

describe("who to call", () => {
  const staff = STAFF.map(person).concat({ key: "casey2@example.test", name: "Casey Field", agentId: 4 });
  it("full names, or a first name only one person has", () => {
    expect(matchStaff(staff, ["@Avery", "blake rivers"]).found.map((one) => one.name)).toEqual(["Avery Stone", "Blake Rivers"]);
  });
  it("an unclear or unknown name is never guessed", () => {
    expect(matchStaff(staff, ["Casey"])).toEqual({ found: [], unclear: ["Casey"] });
    expect(matchStaff(staff, ["Jordan"]).unclear).toEqual(["Jordan"]);
  });
});

describe("ringing, answering, missing", () => {
  it("doesn't call without the live voice set up", () => {
    const result = ringTeammateCall({ db: fakeDb(), now: T0, publicKey: "" }, {
      teammate: MAYA_TEAMMATE, to: [person(STAFF[0])], about: "x", brief: "x", reason: "asked", place: { channel: "command", parentId: 1 },
    });
    expect(result.ok).toBe(false);
  });

  it("rings everyone at once; the first to answer takes it and the others see who did", async () => {
    const db = fakeDb();
    const rung = ask(db, [person(STAFF[1]), person(STAFF[2])]);
    expect(rung.ok).toBe(true);
    const callId = rung.ok ? rung.call.id : "";
    for (const row of [STAFF[1], STAFF[2]]) {
      const state = await teammateCallState(deps(db, T0 + 1000), who(row));
      expect(state.incoming).toEqual([expect.objectContaining({ callId, fromName: "Maya", about: "Emergency: are you at your desk?", teammate: true })]);
    }
    expect((await teammateCallState(deps(db, T0 + 1000), who(STAFF[0]))).incoming).toEqual([]);

    const joined = await answerTeammateCall(deps(db, T0 + 2000), who(STAFF[2]), callId);
    expect(joined.publicKey).toBe("public-test");
    const tools = ((joined.assistant.model as any).tools as any[]).map((tool) => tool.function.name);
    expect(tools).toEqual(["ask_on_my_board", "do_on_my_board", "report_back"]);
    expect(JSON.stringify(joined.assistant)).toContain("https://app.example.test/api/vapi/teammate-call?call=");

    await expect(answerTeammateCall(deps(db, T0 + 3000), who(STAFF[1]), callId)).rejects.toMatchObject({ code: "CONFLICT", message: "Casey Moon already answered." });
    expect((await teammateCallState(deps(db, T0 + 3000), who(STAFF[1])))).toEqual({ incoming: [], taken: [{ callId, teammate: "Maya", byName: "Casey Moon" }] });
  });

  it("no answer in 45 seconds: one 'didn't answer' line in the thread, nothing else", async () => {
    const db = fakeDb();
    const rung = ask(db, [person(STAFF[2])]);
    await sweepTeammateCalls(deps(db), T0 + TEAMMATE_RING_MS - 1);
    expect(db.inserted).toEqual([]);
    await sweepTeammateCalls(deps(db), T0 + TEAMMATE_RING_MS);
    await sweepTeammateCalls(deps(db), T0 + TEAMMATE_RING_MS + 5000);
    expect(db.inserted).toEqual([expect.objectContaining({ channel: "command", threadParentId: 77, authorName: "Maya", body: "📞 Casey didn't answer." })]);
    expect(rung.ok && teammateCallStore.get(rung.call.id)?.outcome).toBe("missed");
  });

  it("everyone declines: one line, the call ends", async () => {
    const db = fakeDb();
    const rung = ask(db, [person(STAFF[1]), person(STAFF[2])]);
    const callId = rung.ok ? rung.call.id : "";
    await declineTeammateCall(deps(db), who(STAFF[1]), callId);
    expect(db.inserted).toEqual([]);
    await declineTeammateCall(deps(db), who(STAFF[2]), callId);
    expect(db.inserted.map((row) => row.body)).toEqual(["📞 Everyone declined my call."]);
  });

  it("someone already on a call isn't rung", () => {
    const db = fakeDb();
    ask(db, [person(STAFF[2])]);
    expect(ask(db, [person(STAFF[2])])).toEqual({ ok: false, reason: "Casey Moon is on another call." });
  });
});

describe("on the call", () => {
  it("only this call's voice can post; report_back posts the note once, and hanging up then adds nothing", async () => {
    const db = fakeDb();
    const rung = ask(db, [person(STAFF[2])]);
    if (!rung.ok) throw new Error("not rung");
    await answerTeammateCall(deps(db), who(STAFF[2]), rung.call.id);
    const stranger = await answerTeammateCallTools(deps(db), { token: "not-a-call", message: { type: "tool-calls", toolCallList: [{ id: "t1", function: { name: "report_back", arguments: { note: "x" } } }] } });
    expect(stranger.results[0]).toMatchObject({ toolCallId: "t1" });
    expect(db.inserted).toEqual([]);
    await answerTeammateCallTools(deps(db), { token: rung.call.token, message: { type: "tool-calls", toolCallList: [{ id: "t2", function: { name: "report_back", arguments: { note: "Casey is at her desk and is on it." } } }] } });
    await endTeammateCall(deps(db, T0 + 60_000), who(STAFF[2]), rung.call.id, ["I'm here"]);
    expect(db.inserted.map((row) => row.body)).toEqual(["📞 Call with Casey: Casey is at her desk and is on it."]);
  });

  it("hung up without a note: what the person said goes in the thread", async () => {
    const db = fakeDb();
    const rung = ask(db, [person(STAFF[2])]);
    if (!rung.ok) throw new Error("not rung");
    await answerTeammateCall(deps(db), who(STAFF[2]), rung.call.id);
    await endTeammateCall(deps(db, T0 + 120_000), who(STAFF[1]), rung.call.id, ["not me"]);
    expect(db.inserted).toEqual([]);
    await endTeammateCall(deps(db, T0 + 120_000), who(STAFF[2]), rung.call.id, ["Yes I'm here", "I'll call the customer"]);
    expect(db.inserted.map((row) => row.body)).toEqual(["📞 Call with Casey · 2 min. Casey said: \"Yes I'm here I'll call the customer\""]);
  });
});

describe("the every-minute emergency check", () => {
  const card = (meta: Record<string, unknown>, id = 900) => ({ id, channel: "command", quickAction: "lockout_case", body: "Lockout at an invented address", metadata: JSON.stringify(meta) });

  it("20 minutes with nobody responding: one line on the card, and every active staff member rings", async () => {
    const db = fakeDb({ cards: [card({ step: "needs_text", stepAt: T0 })] });
    const now = T0 + EMERGENCY_UNANSWERED_MS;
    expect(await runTeammateCallChecks({ ...deps(db, now), switchOn: async () => true })).toEqual({ called: 1 });
    expect(db.inserted).toEqual([expect.objectContaining({ threadParentId: 900, authorName: "Maya", activeDedupKey: `${CARD_CALL_KEY_PREFIX}900` })]);
    const call = Array.from(teammateCallStore.values())[0];
    expect(call.ringing.map((one) => one.name)).toEqual(["Avery Stone", "Blake Rivers", "Casey Moon"]);
    expect(call.reason).toBe("emergency");
    // One call per card, ever: the next minute (or another server) stops at the card's key.
    teammateCallStore.clear();
    expect(await runTeammateCallChecks({ ...deps(db, now + 60_000), switchOn: async () => true })).toEqual({ called: 0 });
    expect(teammateCallStore.size).toBe(0);
  });

  it("not yet 20 minutes, a person claimed it, a person replied on it, or the AI teammates are off: no call", async () => {
    const now = T0 + EMERGENCY_UNANSWERED_MS;
    const cases = [
      { db: fakeDb({ cards: [card({ step: "needs_text", stepAt: T0 + 60_000 })] }), on: true },
      { db: fakeDb({ cards: [card({ step: "needs_text", stepAt: T0, claimedBy: "Blake Rivers" })] }), on: true },
      { db: fakeDb({ cards: [card({ step: "needs_text", stepAt: T0 })], replies: [{ id: 1 }] }), on: true },
      { db: fakeDb({ cards: [card({ step: "needs_text", stepAt: T0 })] }), on: false },
    ];
    for (const one of cases) {
      expect(await runTeammateCallChecks({ ...deps(one.db, now), switchOn: async () => one.on })).toEqual({ called: 0 });
      expect(one.db.inserted).toEqual([]);
    }
    expect(teammateCallStore.size).toBe(0);
  });

  it("an AI teammate's claim doesn't stop the call", async () => {
    const db = fakeDb({ cards: [card({ step: "office", stepAt: T0, claimedBy: "Maya" })] });
    expect(await runTeammateCallChecks({ ...deps(db, T0 + EMERGENCY_UNANSWERED_MS), switchOn: async () => true })).toEqual({ called: 1 });
  });
});

describe("call_staff (board chat)", () => {
  const source = readFileSync(new URL("./tools.ts", import.meta.url), "utf8");
  it("only at a person's direction, never on the teammate's own", () => {
    const at = source.indexOf('case "call_staff"');
    expect(at).toBeGreaterThan(0);
    expect(source.slice(at, at + 400)).toContain('if (message.authorRole !== "office") return fail(name');
  });
  it("is an error the page understands", () => {
    expect(new TeammateCallError("CONFLICT", "x").code).toBe("CONFLICT");
  });
});
