/**
 * Reminders and team texts for the AI teammates (owner-approved 2026-12-19): "let's do reminders, but need a demo of the
 * reminder popup when a reminder is due. also text a team as well, they will need some intelligence so they understand
 * alba is team alba etc or they can see the customer's team assigned". Offline, invented people, teams and numbers, fakes
 * only: nothing is ever sent.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const fakes = vi.hoisted(() => ({ sendSms: vi.fn(), append: vi.fn(), teams: vi.fn(), inserted: [] as Record<string, unknown>[] }));
vi.mock("./openphone", () => ({ sendSms: fakes.sendSms }));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED" } }));
vi.mock("./sms/appendCsOutboundMessage", () => ({ appendCsOutboundMessage: fakes.append }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));
vi.mock("./teamPhones", () => ({ listTeamPhones: fakes.teams }));

import { matchTeams, personNamed, reminderOwnerKey, reminderTime, reminderWhen, teamKey } from "./maya/remindersAndTeams";
import { createMayaTools } from "./maya/tools";
import type { ChatRow } from "./maya/chat";
import { agents, cleanerProfiles, opsReminders } from "../drizzle/schema";
import { reminderBoard, reminderClock } from "../client/src/baseboard/BoardReminderPopup";
import { teammateReminder, systemIntro } from "../client/src/baseboard/systemIntro";

const read = (path: string) => readFileSync(resolve(import.meta.dirname, path), "utf8");
// Friday 2026-12-19, 10:00 AM in New York (EST, UTC-5).
const NOW = Date.parse("2026-12-19T15:00:00Z");
const message: ChatRow = { id: 91, channel: "payments", cleanerJobId: null, dmThread: null, authorName: "Robin Vale", authorRole: "office",
  body: "@Sofia remind me at 3 to call Casey Lark back", quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date(NOW) };
const sofia = { name: "Sofia", role: "Payments", channel: "payments", place: "the Payments board" };

const TEAMS = [
  { teamId: 1, teamName: "Team Alba", linked: true, phone: "(202) 555-0111" },
  { teamId: 2, teamName: "Team Ana", linked: true, phone: "202-555-0122" },
  { teamId: 3, teamName: "Team Anabel", linked: false, phone: "+12025550133" },
  { teamId: 4, teamName: "Team Bruno", linked: true, phone: null },
];

/** Enough database for the tools: the staff list, the teams' languages, a cleaner by phone, and the reminder insert. */
function fakeDb() {
  const rowsFor = (table: unknown) => table === agents ? [{ name: "Robin Vale" }, { name: "Sam Owner" }, { name: "Jo Park" }, { name: "Jo Quinn" }]
    : table === cleanerProfiles ? [{ phone: "(202) 555-0111", language: "es", name: "Team Alba" }, { phone: "202-555-0122", language: "en", name: "Team Ana" }] : [];
  return {
    select: () => ({ from: (table: unknown) => ({ where: () => { const rows = rowsFor(table); return Object.assign(Promise.resolve(rows), { limit: async () => rows.slice(0, 1) }); } }) }),
    insert: (table: unknown) => ({ values: async (row: Record<string, unknown>) => { if (table === opsReminders) fakes.inserted.push(row); return [{ insertId: 1 }]; } }),
  };
}
const tools = (db = fakeDb()) => createMayaTools(db, message, { nowMs: () => NOW, teammate: sofia });

beforeEach(() => {
  vi.clearAllMocks();
  fakes.inserted.length = 0;
  fakes.sendSms.mockResolvedValue({ success: true, messageId: "MSG_INVENTED" });
  fakes.append.mockResolvedValue(undefined);
  fakes.teams.mockResolvedValue(TEAMS);
});

describe("when a reminder goes off", () => {
  it("reads a New York date and time (winter and summer time), a time today, or minutes from now", () => {
    expect(reminderTime({ at: "2026-12-19 15:00" }, NOW)).toEqual({ ok: true, ms: Date.parse("2026-12-19T20:00:00Z") });
    expect(reminderTime({ at: "2027-07-01 09:30" }, NOW)).toEqual({ ok: true, ms: Date.parse("2027-07-01T13:30:00Z") });
    expect(reminderTime({ at: "15:00" }, NOW)).toEqual({ ok: true, ms: Date.parse("2026-12-19T20:00:00Z") });
    expect(reminderTime({ inMinutes: 20 }, NOW)).toEqual({ ok: true, ms: NOW + 20 * 60_000 });
  });
  it("refuses a time that has passed or isn't a time", () => {
    expect(reminderTime({ at: "2026-12-19 09:00" }, NOW)).toMatchObject({ ok: false, error: expect.stringMatching(/already passed/) });
    expect(reminderTime({ at: "tomorrow-ish" }, NOW)).toMatchObject({ ok: false });
    expect(reminderTime({ inMinutes: 0 }, NOW)).toMatchObject({ ok: false });
  });
  it("says the time in New York", () => {
    expect(reminderWhen(Date.parse("2026-12-19T20:00:00Z"))).toBe("Sat, Dec 19, 3:00 PM");
    expect(reminderClock(Date.parse("2026-12-19T20:00:00Z"))).toBe("3:00 PM");
  });
});

describe("who a reminder is for", () => {
  const people = ["Robin Vale", "Sam Owner", "Jo Park", "Jo Quinn"];
  it("finds a full name, or a first name only one person has", () => {
    expect(personNamed("sam owner", people)).toBe("Sam Owner");
    expect(personNamed("@Sam", people)).toBe("Sam Owner");
    expect(personNamed("Jo Quinn", people)).toBe("Jo Quinn");
  });
  it("won't guess between two people or a name nobody has", () => {
    expect(personNamed("Jo", people)).toBeNull();
    expect(personNamed("Taylor", people)).toBeNull();
  });
  it("a full name finds the shorter name on the staff list, when only one fits (owner, 2026-12-29: \"not taking Diane Ruiz\")", () => {
    const staff = ["Robin Vale", "Diane", "Rohan G", "Jo Park"];
    expect(personNamed("Diane Ruiz", staff)).toBe("Diane");
    expect(personNamed("@diane  ruiz", staff)).toBe("Diane");
    expect(personNamed("Rohan Gupta", staff)).toBe("Rohan G");
    expect(personNamed("Diane", staff)).toBe("Diane");
    // The full name on the list still wins.
    expect(personNamed("Diane Ruiz", [...staff, "Diane Ruiz"])).toBe("Diane Ruiz");
    // Another last name is another person, and two that could fit is not a match.
    expect(personNamed("Jo Quinn", staff)).toBeNull();
    expect(personNamed("Rohan Shah", staff)).toBeNull();
    expect(personNamed("Diane Ruiz", ["Diane Smith"])).toBeNull();
    expect(personNamed("Diane Ruiz", ["Diane", "Diane R"])).toBeNull();
  });
  it("keys the reminder by the person's name, so it reaches them however they sign in", () => {
    expect(reminderOwnerKey("  Sam   Owner ")).toBe("name:sam owner");
  });
});

describe("which team a name means", () => {
  it("\"Alba\" is Team Alba, with or without \"team\", in any case", () => {
    expect(teamKey("Team Alba")).toBe("alba");
    expect(matchTeams(TEAMS, "Alba").map((team) => team.teamName)).toEqual(["Team Alba"]);
    expect(matchTeams(TEAMS, "team alba").map((team) => team.teamName)).toEqual(["Team Alba"]);
    expect(matchTeams(TEAMS, "ALBA's team").map((team) => team.teamName)).toEqual(["Team Alba"]);
  });
  it("an exact name wins over a longer one; a part of a name can match more than one", () => {
    expect(matchTeams(TEAMS, "Ana").map((team) => team.teamName)).toEqual(["Team Ana"]);
    expect(matchTeams(TEAMS, "Anab").map((team) => team.teamName)).toEqual(["Team Anabel"]);
    expect(matchTeams(TEAMS, "An").map((team) => team.teamName)).toEqual(["Team Ana", "Team Anabel"]);
    expect(matchTeams(TEAMS, "")).toHaveLength(4);
  });
});

describe("set_reminder", () => {
  it("saves an ordinary reminder for the person who asked, on the teammate's board, tagging them", async () => {
    const { run } = await tools();
    const result = await run("set_reminder", { text: "Call Casey Lark back about Tuesday's charge", at: "2026-12-19 15:00" });
    expect(result.action).toMatchObject({ tool: "set_reminder", ok: true });
    expect(result.output).toEqual({ set: true, for: "Robin Vale", at: "Sat, Dec 19, 3:00 PM" });
    expect(fakes.inserted).toEqual([{ channel: "payments", body: "@Robin Vale Call Casey Lark back about Tuesday's charge", authorName: "Sofia",
      triggerAt: Date.parse("2026-12-19T20:00:00Z"), callerId: "name:robin vale" }]);
  });
  it("can be for someone else on the team, by name", async () => {
    const { run } = await tools();
    await run("set_reminder", { text: "Check the Alba invoice", inMinutes: 30, forPerson: "Sam" });
    expect(fakes.inserted[0]).toMatchObject({ body: "@Sam Owner Check the Alba invoice", callerId: "name:sam owner", triggerAt: NOW + 30 * 60_000 });
  });
  it("asks instead of guessing who, and saves nothing for a time that has passed", async () => {
    const { run } = await tools();
    expect(await run("set_reminder", { text: "Hi", inMinutes: 5, forPerson: "Jo" })).toMatchObject({ action: { ok: false, summary: expect.stringMatching(/couldn't tell who "Jo"/) } });
    expect(await run("set_reminder", { text: "Hi", at: "2026-12-19 08:00" })).toMatchObject({ action: { ok: false } });
    expect(fakes.inserted).toEqual([]);
  });
});

describe("find_team and text_team", () => {
  it("find_team gives each matching team's phone and language", async () => {
    const { run } = await tools();
    expect((await run("find_team", { name: "alba" })).output).toEqual({ teams: [{ teamName: "Team Alba", phone: "(202) 555-0111", language: "es" }], total: 1 });
  });
  it("texts the team from the customer service line and adds it to the team's text conversation, under the teammate's name", async () => {
    const { run } = await tools();
    const result = await run("text_team", { team: "Alba", text: "Hola equipo, el cliente pidió que lleguen a las 10." });
    expect(fakes.sendSms).toHaveBeenCalledWith({ to: "+12025550111", content: "Hola equipo, el cliente pidió que lleguen a las 10.", fromNumberId: "PN_CS_INVENTED" });
    expect(fakes.append).toHaveBeenCalledWith(expect.objectContaining({ recipientPhone: "+12025550111", recipientName: "Team Alba", senderName: "Sofia", openPhoneMessageId: "MSG_INVENTED" }));
    expect(result.action).toMatchObject({ tool: "text_team", ok: true, summary: expect.stringContaining("Texted Team Alba") });
  });
  it("asks which team when a name could be two, and never texts a team with no phone or a name nobody has", async () => {
    const { run } = await tools();
    expect((await run("text_team", { team: "An", text: "Hi" })).action).toMatchObject({ ok: false, summary: expect.stringMatching(/could be Team Ana, Team Anabel/) });
    expect((await run("text_team", { team: "Bruno", text: "Hi" })).action).toMatchObject({ ok: false, summary: expect.stringMatching(/no phone saved/) });
    expect((await run("text_team", { team: "Zed", text: "Hi" })).action).toMatchObject({ ok: false, summary: expect.stringMatching(/No active team/) });
    expect(fakes.sendSms).not.toHaveBeenCalled();
  });
  it("texts one cleaner by phone only when the number is a cleaner's; customers go through text_customer", async () => {
    const { run } = await tools();
    await run("text_team", { phone: "202-555-0111", text: "Hi Alba" });
    expect(fakes.sendSms).toHaveBeenCalledTimes(1);
    const noCleaner = { ...fakeDb(), select: () => ({ from: () => ({ where: () => Object.assign(Promise.resolve([]), { limit: async () => [] }) }) }) };
    const { run: runEmpty } = await tools(noCleaner);
    expect((await runEmpty("text_team", { phone: "202-555-0199", text: "Hi" })).action).toMatchObject({ ok: false, summary: expect.stringMatching(/isn't a team or cleaner/) });
    expect(fakes.sendSms).toHaveBeenCalledTimes(1);
  });
  it("a failed send is reported, never claimed", async () => {
    fakes.sendSms.mockResolvedValueOnce({ success: false, error: "OpenPhone credentials not configured" });
    const { run } = await tools();
    expect((await run("text_team", { team: "Alba", text: "Hi" })).action).toMatchObject({ ok: false, summary: expect.stringMatching(/not sent/) });
    expect(fakes.append).not.toHaveBeenCalled();
  });
  it("the tool descriptions carry the smarts: short names, the customer's assigned team, the team's language, ask when unsure", async () => {
    const { definitions } = await tools();
    const byName = Object.fromEntries(definitions.map((tool) => [tool.name, tool.description]));
    expect(byName.find_team).toMatch(/"Alba" means "Team Alba"/);
    expect(byName.find_team).toMatch(/upcoming_visits/);
    expect(byName.text_team).toMatch(/only when the person in the chat asked/);
    expect(byName.text_team).toMatch(/the team at Casey's/);
    expect(byName.text_team).toMatch(/ask instead of guessing/);
    expect(byName.text_team).toMatch(/team's language/);
  });
});

describe("the popup and the board post", () => {
  it("the popup finds reminders set for the person by name, as well as their own", () => {
    const router = read("opsChatRouter.ts");
    const due = router.slice(router.indexOf("getDueReminders: opsChatProcedure"), router.indexOf("dismissReminder: opsChatProcedure"));
    expect(due).toContain("const owners = [callerId, ...Array.from(names).filter((name) => name?.trim()).map(reminderOwnerKey)];");
    expect(due).toContain("inArray(opsReminders.callerId, owners),");
    expect(due).toContain("isNull(opsReminders.dismissedAt),");
  });
  it("the popup is on every Baseboard page, checks every 30 seconds and keeps snooze and dismiss", () => {
    expect(read("../client/src/baseboard/BbShell.tsx")).toContain("<BoardReminderPopup />");
    const popup = read("../client/src/baseboard/BoardReminderPopup.tsx");
    expect(popup).toContain("refetchInterval: 30_000");
    expect(popup).toContain("snooze.mutate({ reminderId: current.id, minutes })");
    expect(popup).toContain("dismiss.mutate({ reminderId: current.id })");
    expect(reminderBoard("payments")).toEqual({ label: "Payments", href: "/admin/boards/payments" });
    expect(reminderBoard("somewhere-else")).toBeNull();
  });
  it("a teammate's reminder is posted by that teammate; a person's reminder keeps Felix's line", () => {
    const post = (setBy: string) => ({ quickAction: "reminder", from: "System", body: "⏰ Reminder", metadata: JSON.stringify({ reminderBody: "@Robin Vale Call Casey back", setBy }) });
    expect(teammateReminder(post("Sofia"))).toEqual({ name: "Sofia", line: "⏰ @Robin Vale Call Casey back" });
    expect(teammateReminder(post("Robin Vale"))).toBeNull();
    expect(systemIntro(post("Robin Vale"))).toMatchObject({ persona: "felix", line: "⏰ Robin Vale asked me to remind you: @Robin Vale Call Casey back" });
  });
  it("the every-minute job that posts reminders is unchanged", () => {
    const cron = read("internalCron.ts");
    expect(cron).toContain('quickAction: "reminder",');
    expect(cron).toContain("metadata: JSON.stringify({ reminderBody: r.body, setBy: r.authorName }),");
  });
});
