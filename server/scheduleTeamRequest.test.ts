// Team requests read from booking notes for the schedule's smart cards (owner, 2026-12-11). Pure rules, no database.
import { describe, expect, it } from "vitest";
import { findTeamRequest, teamAliases } from "../shared/scheduleTeamRequest";

const TEAMS = [
  { id: 1, name: "Team Rosa" }, { id: 2, name: "Team Ana & Bea" }, { id: 3, name: "Team Ivy" },
  { id: 4, name: "Team Grace (fictional)" }, { id: 5, name: "Team Solange" },
];
const read = (text: string, source: "appointment" | "office" | "general" | "booking" = "appointment") => findTeamRequest([{ source, text }], TEAMS);
const want = (text: string) => { const found = read(text); return found?.kind === "want" ? found.teamName : null; };
const avoid = (text: string) => { const found = read(text); return found?.kind === "avoid" ? found.teamName : null; };

describe("team names", () => {
  it("uses the name without the word Team, each first name, and ignores text in brackets", () => {
    expect(teamAliases("Team Rosa")).toEqual(["rosa"]);
    expect(teamAliases("Team Ana & Bea")).toEqual(["ana", "bea"]);
    expect(teamAliases("Team Grace (fictional)")).toEqual(["grace"]);
  });
});

describe("asking for a team", () => {
  it.each([
    ["Please send Team Rosa", "Team Rosa"],
    ["Requested: Team Rosa", "Team Rosa"],
    ["Preferred team: Solange", "Team Solange"],
    ["Customer prefers Ivy's team.", "Team Ivy"],
    ["Only Ivy’s team please — last time the other team left streaks.", "Team Ivy"],
    ["Team Rosa please, they know the house", "Team Rosa"],
    ["Would like the same team as last time, Team Ana", "Team Ana & Bea"],
    ["Prefer Ana and Bea if they're available.", "Team Ana & Bea"],
    ["Customer asked for Solange again", "Team Solange"],
    ["We love team rosa!!", "Team Rosa"],
    ["Pets: 1 dog. Keep Team Ivy on this home.", "Team Ivy"],
    ["Please send Team Rosa, not Team Ivy", "Team Rosa"],
  ])("%s → %s", (text, team) => expect(want(text)).toBe(team));
});

describe("asking NOT to have a team", () => {
  it.each([
    ["Don't send Team Rosa again", "Team Rosa"],
    ["Do not send Ivy's team", "Team Ivy"],
    ["Please no Solange", "Team Solange"],
    ["Customer was not happy with Team Ana last visit", "Team Ana & Bea"],
    ["Anyone but Rosa", "Team Rosa"],
    ["Never send team ivy", "Team Ivy"],
  ])("%s → avoid %s", (text, team) => expect(avoid(text)).toBe(team));
});

describe("no request: never tagged on a guess", () => {
  it.each([
    "Grace will be home, please lock the door",                 // a person's name, not a request for Team Grace
    "Team Rosa cleaned last time, please lock the door",        // mentions a team but asks for nothing about it
    "Do not move furniture. Use unscented products.",
    "Code 1234. Park in the driveway.",
    "Rosa is the dog's name",
    "Send Team Rosa or Team Ivy",                               // two different teams: unclear
    "",
  ])("%s", text => expect(read(text)).toBeNull());
  it("doesn't confuse the words 'do not' elsewhere in the sentence with avoiding the team", () => {
    expect(want("Do not move furniture, team Rosa preferred")).toBe("Team Rosa");
  });
  it("ignores a team that no longer exists", () => {
    expect(findTeamRequest([{ source: "appointment", text: "Please send Team Zelda" }], TEAMS)).toBeNull();
  });
});

describe("which notes win", () => {
  it("uses the most specific notes first (appointment, then office, then general instructions) and says where the request came from", () => {
    const found = findTeamRequest([
      { source: "appointment", text: "Gate code 4411" },
      { source: "office", text: "Customer called: wants Team Ivy from now on" },
      { source: "general", text: "Please send Team Rosa" },
    ], TEAMS);
    expect(found).toMatchObject({ kind: "want", teamId: 3, teamName: "Team Ivy", source: "office", quote: "Customer called: wants Team Ivy from now on" });
  });
  it("a clear request in the appointment notes beats the general instructions", () => {
    expect(findTeamRequest([{ source: "appointment", text: "This time send Solange's team" }, { source: "general", text: "Prefers Team Rosa" }], TEAMS))
      .toMatchObject({ teamId: 5, source: "appointment" });
  });
  it("shortens very long quotes", () => {
    const found = read(`Please send Team Rosa ${"because they are wonderful ".repeat(10)}`);
    expect(found?.quote.length).toBeLessThanOrEqual(160);
  });
});
