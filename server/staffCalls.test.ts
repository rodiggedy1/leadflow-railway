/**
 * Calls between office staff (owner-approved 2026-12-25). Offline: Daily is a fake, the database is a fake, and the call's
 * line in the private conversation is checked through a stand-in for sendDirectMessage. Invented people only.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => [] as Array<{ from: string; toKey: string; body: string }>);
vi.mock("./commandChatSlack", async (importOriginal) => {
  const real = await importOriginal<typeof import("./commandChatSlack")>();
  return {
    ...real,
    sendDirectMessage: vi.fn(async (_db: unknown, identity: { key: string }, input: { toKey: string; body: string }) => {
      sent.push({ from: identity.key, toKey: input.toKey, body: input.body });
      return { id: sent.length };
    }),
  };
});

import {
  CALL_ROOM_MS, RING_MS, answerStaffCall, callLine, callPassRequest, callRoomRequest, callStore, declineStaffCall, leaveStaffCall,
  failureReason, startStaffCall, staffCallState, type DailyFetch,
} from "./staffCalls";
import type { ChatIdentity } from "./commandChatSlack";

const KEY = "test-daily-key-not-real";
const T0 = Date.UTC(2026, 11, 25, 15, 0, 0);

type Person = { id: number; name: string; email: string; profilePhotoUrl: string | null; isActive: number };
const NOVA: Person = { id: 11, name: "Nova Test", email: "nova@example.test", profilePhotoUrl: "https://example.test/nova.png", isActive: 1 };
const LENA: Person = { id: 12, name: "Lena Staff", email: "lena@example.test", profilePhotoUrl: null, isActive: 1 };
const KIT: Person = { id: 13, name: "Kit Noone", email: "kit@example.test", profilePhotoUrl: null, isActive: 1 };
const GONE: Person = { id: 14, name: "Rosa Prueba", email: "rosa@example.test", profilePhotoUrl: null, isActive: 0 };
const PEOPLE = [NOVA, LENA, KIT, GONE];

function identityOf(person: Person): ChatIdentity {
  return { key: person.email, legacyKey: person.name.toLowerCase().replace(/\s+/g, "-"), agentId: person.id, name: person.name, names: [person.name], canModerate: false } as ChatIdentity;
}

/** Answers `select(...).from(agents).where(eq(column, value)).limit(1)` from the invented staff list. */
function fakeDb() {
  return {
    select: () => ({
      from: () => ({
        where: (condition: { queryChunks?: unknown[] }) => ({
          limit: async () => {
            const chunks = (condition?.queryChunks ?? []) as Array<{ value?: unknown; name?: string }>;
            const column = chunks.find((chunk) => typeof chunk?.name === "string")?.name;
            const value = chunks.find((chunk) => chunk && "value" in chunk && (typeof chunk.value === "string" || typeof chunk.value === "number"))?.value;
            const hit = PEOPLE.find((person) => (column === "id" ? person.id === value : person.email === value));
            return hit ? [hit] : [];
          },
        }),
      }),
    }),
  };
}

type Recorded = { url: string; method: string; headers: Record<string, string>; body: unknown };
function fakeDaily(options: { fail?: boolean } = {}) {
  const calls: Recorded[] = [];
  let rooms = 0;
  const fetch: DailyFetch = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
    if (options.fail) return { ok: false, status: 401, json: async () => ({}), text: async () => `bad key ${KEY}` };
    if (url.endsWith("/rooms") && init.method === "POST") {
      rooms += 1;
      return { ok: true, status: 200, json: async () => ({ name: `room-${rooms}`, url: `https://example.daily.co/room-${rooms}` }), text: async () => "" };
    }
    if (url.endsWith("/meeting-tokens")) {
      const name = (JSON.parse(init.body ?? "{}") as { properties?: { user_name?: string } }).properties?.user_name;
      return { ok: true, status: 200, json: async () => ({ token: `pass-for-${name}` }), text: async () => "" };
    }
    return { ok: true, status: 200, json: async () => ({}), text: async () => "" };
  };
  return { fetch, calls };
}

function deps(daily: ReturnType<typeof fakeDaily>, now: number, extra: Record<string, unknown> = {}) {
  return { db: fakeDb(), apiKey: KEY, fetch: daily.fetch, now, ...extra };
}

beforeEach(() => {
  callStore.clear();
  sent.length = 0;
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("what Daily is asked for", () => {
  it("a private room for two, camera off at the start, closing itself after an hour, with recording never switched on", () => {
    const request = callRoomRequest(T0);
    expect(request.privacy).toBe("private");
    expect(request.properties).toMatchObject({ max_participants: 2, start_video_off: true, start_audio_off: false, eject_at_room_exp: true, enable_screenshare: true, enable_prejoin_ui: false });
    expect(request.properties.exp).toBe(Math.floor((T0 + CALL_ROOM_MS) / 1000));
    const text = JSON.stringify(request);
    expect(text).not.toMatch(/record|transcri/i);
  });

  it("a join pass for one named person in that one room, ending with the room", () => {
    const pass = callPassRequest("room-1", { key: NOVA.email, name: NOVA.name, photoUrl: null, agentId: NOVA.id }, T0);
    expect(pass.properties).toEqual({ room_name: "room-1", user_name: "Nova Test", user_id: "staff-11", exp: Math.floor((T0 + CALL_ROOM_MS) / 1000), eject_at_token_exp: true });
  });
});

describe("calls are off without the key", () => {
  it("reports calls as off and starts nothing", async () => {
    const daily = fakeDaily();
    const state = await staffCallState({ db: fakeDb(), apiKey: "", fetch: daily.fetch, now: T0 }, identityOf(NOVA));
    expect(state).toEqual({ enabled: false, incoming: [], mine: null });
    await expect(startStaffCall({ db: fakeDb(), apiKey: "", fetch: daily.fetch, now: T0 }, identityOf(NOVA), { toKey: LENA.email }))
      .rejects.toMatchObject({ code: "BAD_REQUEST", message: "Calls aren't set up yet." });
    expect(daily.calls).toHaveLength(0);
  });
});

describe("ringing, answering and the call's line", () => {
  it("rings the other person: room and pass from Daily with the key as a bearer header; the callee sees the ring", async () => {
    const daily = fakeDaily();
    const join = await startStaffCall(deps(daily, T0), identityOf(NOVA), { toKey: LENA.email });
    expect(join).toMatchObject({ url: "https://example.daily.co/room-1", token: "pass-for-Nova Test", withName: "Lena Staff", role: "caller" });
    expect(daily.calls.map((call) => `${call.method} ${call.url}`)).toEqual(["POST https://api.daily.co/v1/rooms", "POST https://api.daily.co/v1/meeting-tokens"]);
    expect(daily.calls[0].headers.Authorization).toBe(`Bearer ${KEY}`);

    const lena = await staffCallState(deps(daily, T0 + 1_000), identityOf(LENA));
    expect(lena.incoming).toEqual([{ callId: join.callId, fromName: "Nova Test", fromPhotoUrl: NOVA.profilePhotoUrl, startedAt: T0 }]);
    expect(lena.mine).toBeNull();
    const nova = await staffCallState(deps(daily, T0 + 1_000), identityOf(NOVA));
    expect(nova.incoming).toEqual([]);
    expect(nova.mine).toMatchObject({ callId: join.callId, status: "ringing", withName: "Lena Staff", role: "caller" });
    // Nobody else is told about the call.
    expect(await staffCallState(deps(daily, T0 + 1_000), identityOf(KIT))).toEqual({ enabled: true, incoming: [], mine: null });
  });

  it("answered and hung up after 12 minutes: one '📞 Call · 12 min' line from the caller, and the room is closed", async () => {
    const daily = fakeDaily();
    const join = await startStaffCall(deps(daily, T0), identityOf(NOVA), { toKey: LENA.email });
    const answered = await answerStaffCall(deps(daily, T0 + 5_000), identityOf(LENA), { callId: join.callId });
    expect(answered).toMatchObject({ url: join.url, token: "pass-for-Lena Staff", withName: "Nova Test", role: "callee" });
    expect((await staffCallState(deps(daily, T0 + 6_000), identityOf(NOVA))).mine?.status).toBe("active");

    const posted = vi.fn();
    await leaveStaffCall(deps(daily, T0 + 5_000 + 12 * 60_000, { onLinePosted: posted }), identityOf(LENA), { callId: join.callId });
    await leaveStaffCall(deps(daily, T0 + 5_000 + 12 * 60_000 + 500), identityOf(NOVA), { callId: join.callId });
    expect(sent).toEqual([{ from: NOVA.email, toKey: LENA.email, body: "📞 Call · 12 min" }]);
    expect(posted).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(daily.calls.some((call) => call.method === "DELETE" && call.url.endsWith("/rooms/room-1"))).toBe(true));
    // Shown to both for a few seconds (so each window closes), then forgotten.
    expect((await staffCallState(deps(daily, T0 + 5_000 + 12 * 60_000 + 10_000), identityOf(NOVA))).mine).toMatchObject({ status: "ended", outcome: "answered" });
    expect((await staffCallState(deps(daily, T0 + 5_000 + 12 * 60_000 + 60_000), identityOf(NOVA))).mine).toBeNull();
  });

  it("nobody answers within the ring time: '📞 Missed call'", async () => {
    const daily = fakeDaily();
    await startStaffCall(deps(daily, T0), identityOf(NOVA), { toKey: LENA.email });
    expect((await staffCallState(deps(daily, T0 + RING_MS - 1), identityOf(LENA))).incoming).toHaveLength(1);
    const later = await staffCallState(deps(daily, T0 + RING_MS), identityOf(LENA));
    expect(later.incoming).toEqual([]);
    expect(sent).toEqual([{ from: NOVA.email, toKey: LENA.email, body: "📞 Missed call" }]);
  });

  it("declined: '📞 Declined call'; the caller hanging up first: '📞 Missed call'", async () => {
    const daily = fakeDaily();
    const first = await startStaffCall(deps(daily, T0), identityOf(NOVA), { toKey: LENA.email });
    await declineStaffCall(deps(daily, T0 + 2_000), identityOf(LENA), { callId: first.callId });
    expect((await staffCallState(deps(daily, T0 + 3_000), identityOf(NOVA))).mine).toMatchObject({ status: "ended", outcome: "declined" });
    const second = await startStaffCall(deps(daily, T0 + 60_000), identityOf(NOVA), { toKey: KIT.email });
    await leaveStaffCall(deps(daily, T0 + 62_000), identityOf(NOVA), { callId: second.callId });
    expect(sent.map((line) => line.body)).toEqual(["📞 Declined call", "📞 Missed call"]);
  });

  it("pressing 📞 while that person is already calling you answers their call (no second room)", async () => {
    const daily = fakeDaily();
    const join = await startStaffCall(deps(daily, T0), identityOf(NOVA), { toKey: LENA.email });
    const back = await startStaffCall(deps(daily, T0 + 1_000), identityOf(LENA), { toKey: NOVA.email });
    expect(back).toMatchObject({ callId: join.callId, role: "callee", url: join.url });
    expect(daily.calls.filter((call) => call.url.endsWith("/rooms"))).toHaveLength(1);
    expect(callStore.get(join.callId)?.status).toBe("active");
  });

  it("a call longer than the room's hour ends with the room", async () => {
    const daily = fakeDaily();
    const join = await startStaffCall(deps(daily, T0), identityOf(NOVA), { toKey: LENA.email });
    await answerStaffCall(deps(daily, T0 + 1_000), identityOf(LENA), { callId: join.callId });
    await staffCallState(deps(daily, T0 + CALL_ROOM_MS), identityOf(NOVA));
    expect(sent.map((line) => line.body)).toEqual(["📞 Call · 60 min"]);
  });
});

describe("who may do what", () => {
  it("only active staff, never yourself", async () => {
    const daily = fakeDaily();
    for (const toKey of [NOVA.email, GONE.email, "nobody@example.test"]) {
      await expect(startStaffCall(deps(daily, T0), identityOf(NOVA), { toKey })).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
    expect(daily.calls).toHaveLength(0);
  });

  it("only the person being called can answer or decline; anyone else doesn't see the call", async () => {
    const daily = fakeDaily();
    const join = await startStaffCall(deps(daily, T0), identityOf(NOVA), { toKey: LENA.email });
    await expect(answerStaffCall(deps(daily, T0 + 1), identityOf(KIT), { callId: join.callId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(declineStaffCall(deps(daily, T0 + 1), identityOf(KIT), { callId: join.callId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(answerStaffCall(deps(daily, T0 + 1), identityOf(NOVA), { callId: join.callId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(declineStaffCall(deps(daily, T0 + 1), identityOf(NOVA), { callId: join.callId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await leaveStaffCall(deps(daily, T0 + 1), identityOf(KIT), { callId: join.callId });
    expect(callStore.get(join.callId)?.status).toBe("ringing");
    expect(sent).toEqual([]);
  });

  it("one call at a time", async () => {
    const daily = fakeDaily();
    await startStaffCall(deps(daily, T0), identityOf(NOVA), { toKey: LENA.email });
    await expect(startStaffCall(deps(daily, T0 + 1), identityOf(NOVA), { toKey: KIT.email })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(startStaffCall(deps(daily, T0 + 1), identityOf(KIT), { toKey: LENA.email })).rejects.toMatchObject({ code: "CONFLICT", message: "Lena Staff is on another call." });
  });

  it("a Daily failure shows a plain sentence, never Daily's answer or the key", async () => {
    const daily = fakeDaily({ fail: true });
    const error = await startStaffCall(deps(daily, T0), identityOf(NOVA), { toKey: LENA.email }).catch((caught: Error) => caught);
    expect(error).toMatchObject({ code: "BAD_REQUEST", message: "The call service didn't answer. Please try again." });
    expect(String((error as Error).message)).not.toContain(KEY);
    expect(callStore.size).toBe(0);
  });

  it("the call's line wording", () => {
    expect(callLine({ outcome: "answered", answeredAt: T0, endedAt: T0 + 20_000 })).toBe("📞 Call · 1 min");
    expect(callLine({ outcome: "answered", answeredAt: T0, endedAt: T0 + 150_000 })).toBe("📞 Call · 3 min");
    expect(callLine({ outcome: "missed", answeredAt: null, endedAt: T0 })).toBe("📞 Missed call");
    expect(callLine({ outcome: "declined", answeredAt: null, endedAt: T0 })).toBe("📞 Declined call");
  });
});

describe("wiring (source checks)", () => {
  const read = (path: string) => readFileSync(join(__dirname, "..", path), "utf8");
  const router = read("server/opsChatRouter.ts");
  const calls = read("client/src/components/StaffCalls.tsx");

  it("every call procedure is a signed-in staff chat procedure; the live update names nobody", () => {
    for (const name of ["staffCallState", "startStaffCall", "answerStaffCall", "declineStaffCall", "leaveStaffCall"]) {
      expect(router).toMatch(new RegExp(`${name}: opsChatProcedure[\\s\\S]{0,40}`));
    }
    const notify = router.slice(router.indexOf("function staffCallLinePosted"), router.indexOf("async function slackChatAction"));
    expect(notify).toContain('broadcastOpsUpdate("new_message", { channel: "dm" })');
  });

  it("the key is read on the server only, and nothing is recorded", () => {
    expect(read("server/staffCalls.ts")).toContain("process.env.DAILY_API_KEY");
    expect(calls).not.toMatch(/process\.env|import\.meta\.env|startRecording|startTranscription/);
    expect(read("server/staffCalls.ts")).not.toMatch(/enable_recording|startRecording|enable_transcription|start_transcription/);
  });

  it("the 📞 button shows only when calls are on, in the private conversation header", () => {
    expect(calls).toMatch(/if \(!state\.data\?\.enabled \|\| !canCall\) return null;/);
    const panel = read("client/src/components/CommandChatSlack.tsx");
    expect(panel).toMatch(/<StaffCallButton withKey=\{data\?\.with\.key \?\? withKey\} name=\{name\} canCall=\{Boolean\(data\?\.with\.active\)\}/);
  });

  it("the ring and call window are mounted on Baseboard pages and the classic Command Chat page, loading Daily only for a call", () => {
    expect(read("client/src/baseboard/BbShell.tsx")).toContain("{signedIn && queryClient ? <StaffCallLayer /> : null}");
    expect(read("client/src/pages/CommandChatExactLive.tsx")).toContain("<StaffCallLayer />");
    expect(calls).toContain('await import("@daily-co/daily-js")');
    expect(calls).not.toMatch(/^import .*@daily-co\/daily-js/m);
  });
});

describe("log reason when Daily can't be reached", () => {
  it("shows the hidden network cause behind \"fetch failed\"", () => {
    const inner = Object.assign(new Error("getaddrinfo ENOTFOUND api.daily.co"), { code: "ENOTFOUND" });
    const outer = new TypeError("fetch failed", { cause: inner });
    expect(failureReason(outer)).toBe("TypeError fetch failed ← ENOTFOUND getaddrinfo ENOTFOUND api.daily.co");
    expect(failureReason(new Error("Daily answered 401: unauthorized"))).toBe("Daily answered 401: unauthorized");
    expect(failureReason("odd")).toBe("odd");
    expect(failureReason(new Error("x".repeat(900))).length).toBe(500);
  });

  it("the key never reaches the log or the person", async () => {
    const warn = vi.mocked(console.warn);
    const failing: DailyFetch = async () => { throw new TypeError("fetch failed", { cause: Object.assign(new Error("connect ETIMEDOUT"), { code: "ETIMEDOUT" }) }); };
    await expect(startStaffCall({ db: fakeDb(), apiKey: KEY, fetch: failing, now: T0 } as never, identityOf(NOVA), { toKey: LENA.email }))
      .rejects.toThrow("The call service didn't answer. Please try again.");
    const logged = warn.mock.calls.map((call) => call.join(" ")).join("\n");
    expect(logged).toContain("[StaffCalls] Daily POST rooms failed: TypeError fetch failed ← ETIMEDOUT connect ETIMEDOUT");
    expect(logged).not.toContain(KEY);
  });
});
