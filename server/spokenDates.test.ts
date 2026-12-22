// Dates and times said the way people say them (owner, 2026-12-20: the team was saying "Dec 19" and 24-hour times in
// the morning meeting). Invented names only.
import { describe, expect, it } from "vitest";
import { morningSpeech, ordinal, sayDatesAndTimes } from "../shared/morningVoice";
import { buildMeetingSquad, createMeetingPass, meetingMembers, spokenText } from "./maya/meeting";
import { MEETING_OPENING_TOOL, MORNING_REPORT_TOOL } from "./maya/morning";

const NOW = Date.parse("2026-12-20T13:00:00Z");
const say = (text: string) => sayDatesAndTimes(text, NOW);

describe("dates", () => {
  it("short month names become full names with the day said as a person would", () => {
    expect(say("Sat, Dec 19, 3:00 PM")).toBe("Saturday, December 19th, 3 PM");
    expect(say("Dec 1 at 9:00 AM")).toBe("December 1st at 9 AM");
    expect(say("Sept 3rd")).toBe("September 3rd");
    expect(say("Jan. 22")).toBe("January 22nd");
    expect(say("May 5")).toBe("May 5th");
    expect(say("Tue Dec 22")).toBe("Tuesday December 22nd");
  });

  it("number dates become words, and this year's dates are said without the year", () => {
    expect(say("Gabe on 2026-12-21 at 14:00")).toBe("Gabe on December 21st at 2 PM");
    expect(say("starts 2026-12-19T14:30:00")).toBe("starts December 19th at 2:30 PM");
    expect(say("2027-01-04")).toBe("January 4th, 2027");
    expect(say("Dec 19, 2027")).toBe("December 19th, 2027");
    expect(say("December 19, 2026")).toBe("December 19th");
    expect(say("Sun, 12/20")).toBe("Sunday, December 20th");
  });

  it("ordinals", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 31].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "31st"]);
  });
});

describe("times", () => {
  it("24-hour times become 12-hour times", () => {
    expect(say("13:45")).toBe("1:45 PM");
    expect(say("Friday at 16:30")).toBe("Friday at 4:30 PM");
    expect(say("Tue Dec 22 08:30")).toBe("Tuesday December 22nd 8:30 AM");
    expect(say("at 00:15")).toBe("at 12:15 AM");
    expect(say("9:00am")).toBe("9 AM");
    expect(say("3:00 PM.")).toBe("3 PM.");
  });

  it("leaves ordinary words, 12-hour times and other numbers alone", () => {
    for (const text of ["8:30 AM is fine", "window 10:30-12:00", "may 5 people", "score 3:2", "the sun is out", "Sat 7 jobs", "1/2 cup", "call 555-0142", ""]) {
      expect(say(text)).toBe(text);
    }
  });
});

describe("where it is used", () => {
  it("the recorded morning update", () => {
    expect(morningSpeech("Maya", "Customer care", "Sadie is on Tue, Dec 22 at 08:30.")).toContain("Sadie is on Tuesday, December 22nd at 8:30 AM.");
  });

  it("the meeting's answers (voice and transcript) keep their old clean-up too", () => {
    expect(spokenText("**Gabe** declined for 2026-12-21 14:00, see [booking](https://example.invalid/b)")).toBe("Gabe declined for December 21st at 2 PM, see booking");
  });

  it("every voice in the meeting is told to say dates and times like a person, and its update is in spoken form", () => {
    const agents = [{
      key: "outbound-sales:Diego", name: "Diego", role: "Payroll", channel: "outbound-sales", messageId: 42,
      report: { date: "2026-12-20", name: "Diego", channel: "outbound-sales", role: "", forPerson: "Jo Park", status: "needs_attention" as const, title: "One thing", intro: "Morning.", spoken: "Two jobs on Dec 21 at 13:00 have no team.", checks: [], audioUrl: null, seconds: null, at: NOW },
    }];
    const pass = createMeetingPass("Jo Park", meetingMembers(agents, ["outbound-sales:Diego"]), NOW);
    const prompt = (buildMeetingSquad(pass, "https://quote.example.invalid") as any).members[0].assistant.model.messages[0].content as string;
    expect(prompt).toContain('Say dates and times the way people say them out loud ("December 19th", "Tuesday the 22nd", "8:30 in the morning"');
    expect(prompt).not.toContain("Dec 21");
    expect(prompt).not.toContain("13:00");
  });

  it("the morning update and Maya's opening are written for speech", () => {
    const spoken = (MORNING_REPORT_TOOL.input_schema as any).properties.spoken.description as string;
    expect(spoken).toContain('never short month names like "Dec", 24-hour times like "14:00" or dates written in numbers');
    expect((MEETING_OPENING_TOOL.input_schema as any).properties.spoken).toBeTruthy();
  });
});
