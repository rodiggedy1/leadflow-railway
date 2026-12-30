// Felix on his own (owner, 2026-12-30: "Temporarily disable Felix's autonomous AI activity immediately … reversible with a
// simple switch"). Offline: the switch, who it covers, timers, the 7:00 AM check, and that nothing else changed. Invented data.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED", ownerOpenId: "owner-open-id-invented" } }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));

import { FELIX_ON_OWN_SETTING, FELIX_PAUSED_NOTE, felixSwitch, felixSwitchValue, isFelix, mayStartAlone, readFelixSwitch } from "./maya/felixPause";
import { fireTimer, newTimer, timersFromMetadata } from "./maya/timers";

const read = (file: string) => readFileSync(path.join(__dirname, file), "utf8");
const NOW = Date.UTC(2026, 11, 30, 15, 0, 0);
const OFF = { on: false, since: null };

describe("the switch", () => {
  it("is off unless it says on: no row, off, or anything unreadable", () => {
    for (const value of [undefined, null, "", "off", "false", "true", "yes", "onward", "ON-ish"]) expect(readFelixSwitch(value)).toEqual(OFF);
    expect(readFelixSwitch("on")).toEqual({ on: true, since: null });
    expect(readFelixSwitch(`on:${NOW}`)).toEqual({ on: true, since: NOW });
    expect(readFelixSwitch(" ON:abc ")).toEqual({ on: true, since: null });
    expect(felixSwitchValue(true, NOW)).toBe(`on:${NOW}`);
    expect(felixSwitchValue(false, NOW)).toBe("off");
  });

  it("is read from Settings with off as the default, and a failed read counts as off", async () => {
    const reads: Array<[string, string]> = [];
    expect(await felixSwitch(async (key, fallback) => { reads.push([key, fallback]); return fallback; })).toEqual(OFF);
    expect(reads).toEqual([[FELIX_ON_OWN_SETTING, "off"]]);
    expect(await felixSwitch(async () => `on:${NOW}`)).toEqual({ on: true, since: NOW });
    expect(await felixSwitch(async () => { throw new Error("database down"); })).toEqual(OFF);
  });
});

describe("who it covers", () => {
  it("only Felix: every other teammate is started as before, whatever the switch", () => {
    for (const name of ["Maya", "Grant", "Elena", "Marcus", "Amara", "Bloom", "Rafael", null, undefined, ""]) {
      expect(mayStartAlone(name, OFF)).toBe(true);
    }
    expect(isFelix("Felix")).toBe(true);
    expect(isFelix("@felix")).toBe(true);
    expect(isFelix("Felicia")).toBe(false);
    expect(mayStartAlone("Felix", OFF)).toBe(false);
    expect(mayStartAlone("@Felix", OFF)).toBe(false);
  });

  it("on again: Felix starts on cards made from then on, not on the ones that piled up while he was off", () => {
    const on = { on: true, since: NOW };
    expect(mayStartAlone("Felix", on)).toBe(true); // a timer or hand-off: no card age
    expect(mayStartAlone("Felix", on, new Date(NOW + 60_000))).toBe(true);
    expect(mayStartAlone("Felix", on, NOW)).toBe(true);
    expect(mayStartAlone("Felix", on, new Date(NOW - 60_000))).toBe(false);
    expect(mayStartAlone("Felix", { on: true, since: null }, new Date(NOW - 60_000))).toBe(true);
  });
});

describe("Felix's timers while he is off", () => {
  it("end without waking him, marked as paused (not as an error)", async () => {
    let metadata = JSON.stringify({ agentTimers: [newTimer({ dueAt: NOW, check: "Check whether the team arrived", requester: "Felix", requestId: 300, setAt: NOW - 300_000, sequence: 1 })] });
    const id = timersFromMetadata(metadata)[0]!.id;
    const row = () => ({ id: 401, channel: "same-day-operations", threadParentId: null, authorName: "Felix", body: "I'll check at 10:00 AM.", metadata });
    const db = {
      select: () => ({ from: () => ({ where: () => ({ limit: async () => [row()] }) }) }),
      update: () => ({ set: (values: { metadata: string }) => ({ where: async () => { metadata = values.metadata; return [{ affectedRows: 1 }]; } }) }),
    };
    const wake = vi.fn(async () => "paused" as const);
    expect(await fireTimer(db, 401, id, NOW, wake)).toBe("failed");
    expect(wake).toHaveBeenCalledTimes(1);
    expect(timersFromMetadata(metadata)[0]).toMatchObject({ status: "failed", note: FELIX_PAUSED_NOTE });
  });

  it("the live wake-up checks the switch before any AI call, and the timer tool refuses a new Felix timer", () => {
    const live = read("maya/live.ts");
    const wake = live.slice(live.indexOf("export function timerWake"), live.indexOf("function timerRefresh"));
    const gate = wake.indexOf("if (!mayStartAlone(teammate.name, await felixSwitch())) return \"paused\";");
    expect(gate).toBeGreaterThan(wake.indexOf("if (timer.waitFor && (!card || !cardIsOpen(card))) {")); // LeadFlow's own re-open still runs
    for (const ai of ["lookForReminder(", "return continueAfterCall("]) expect(gate).toBeLessThan(wake.indexOf(ai));
    const tools = read("maya/tools.ts");
    const setTimer = tools.slice(tools.indexOf("case \"set_timer\": {"), tools.indexOf("case \"my_timers\": {"));
    expect(setTimer).toContain("isFelix(deps.teammate?.name) && !(await felixSwitch()).on");
    expect(setTimer.indexOf("felixSwitch")).toBeLessThan(setTimer.indexOf("newTimer("));
  });
});

describe("the 7:00 AM check", () => {
  it("leaves Felix out of the scheduled run only; a person's Refresh still asks him", () => {
    const morning = read("maya/morning.ts");
    const start = morning.slice(morning.indexOf("export async function startMorningUpdates"), morning.indexOf("const claim = await claimRun(db, trigger, now());"));
    expect(start).toContain("if (trigger === \"schedule\") {");
    expect(start).toContain("agents = agents.filter((agent) => mayStartAlone(agent.name, felix));");
    expect(start).toContain("Felix's own work is paused in Settings.");
  });
});

describe("the every-minute card check", () => {
  it("skips Felix for every way it starts a teammate: asks, new cards, resumes, looks again, never picked up", () => {
    const source = read("maya/followThrough.ts");
    const body = source.slice(source.indexOf("export async function followThroughNewCards"));
    expect(body).toContain("const felix = await (deps.felix ?? felixSwitch)()");
    expect(body).toContain("if (!mayStartAlone(ask.handoff.to, felix)) continue;");
    expect(body).toMatch(/cardsToFollowThrough\(db, nowMs, pickUpLate\)\)\.filter\(\(card\) => !inFlight\.has\(card\.id\) && startsAlone\(card, felix\)\)/);
    expect(body).toMatch(/workToResume\(db, nowMs\)\)\.filter\(\(entry\) => !inFlight\.has\(entry\.cardId\) && mayStartAlone\(entry\.authorName, felix\)\)/);
    expect(body).toContain("&& mayStartAlone((handoffTeammate(look.by) ?? followThroughTeammate(look.card.quickAction))?.name, felix));");
    expect(body).toMatch(/cardsNeverPickedUp\(db, nowMs\)\)\.filter\(\(card\) => !inFlight\.has\(card\.id\) && startsAlone\(card, felix\)\)/);
    // Nobody is started in his place: his cards are only left out, never given to another teammate.
    expect(source).not.toMatch(/felix[^\n]*MAYA_TEAMMATE|MAYA_TEAMMATE[^\n]*felix/i);
  });

  it("his arrival cards wait for nobody while he is off, so they close on the team's tap as before", () => {
    const source = read("selfClosing.ts");
    const fn = source.slice(source.indexOf("async function stillWithTeammate"), source.indexOf("async function jobCards"));
    expect(fn).toContain("mine = mine.filter(card => mayStartAlone(followThroughTeammate(card.kind)?.name, felix, card.at));");
  });
});

describe("Settings", () => {
  it("has the switch next to the AI teammates' switch, for admin staff, off by default", () => {
    const page = read("../client/src/pages/SettingsExactLive.tsx");
    expect(page).toContain("<MayaSwitchLive /><FelixOnOwnLive /><UrgentSameDayTextsLive />");
    expect(page).toContain("const enabled = state.data?.enabled ?? false;");
    expect(page).toContain("AI: Felix works on his own");
    const router = read("settingsRouter.ts");
    expect(router).toContain("felixOnOwn: adminAgentProcedure.query(");
    expect(router).toContain("setFelixOnOwn: adminAgentProcedure.input(z.object({ enabled: z.boolean() })).mutation(");
    expect(router).toMatch(/key: FELIX_ON_OWN_SETTING, value, label: "Felix works on his own"[\s\S]*?\.onDuplicateKeyUpdate\(\{ set: \{ value \} \}\)/);
  });

  it("no schema or migration change, and the three protected sections are not touched", () => {
    for (const file of ["maya/felixPause.ts", "maya/followThrough.ts", "maya/live.ts", "maya/timers.ts", "maya/tools.ts", "maya/morning.ts", "selfClosing.ts"]) {
      expect(read(file)).not.toMatch(/ALTER TABLE|CREATE TABLE/);
    }
    for (const file of ["webhooks.ts", "voiceRouter.ts", "claudeCustomerTasksRouter.ts"]) expect(read(file)).not.toContain("felix");
  });
});
