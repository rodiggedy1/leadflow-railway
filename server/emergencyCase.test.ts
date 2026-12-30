// Emergency mode (owner-approved 2026-12-25): the approved texts word for word, the AI-reply checks, the cleaner-text
// reader's new "can't work today" part, the new table, and where it is wired in. Offline: nothing is sent, no AI runs.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  askBackText, askTeamText, customerFirstText, customerSecondText, emergencyLine, isVehicleProblem, offerText, rescheduleText, serviceLine,
  takenText, timeLabel, townOf, validateOfferReply, validateWhichJobs, wonText, type EmergencyJob, type EmergencyMeta,
} from "./emergencyCase";
import { validateCleanerNotice } from "./instinct/cleanerNotices";

const read = (path: string) => readFileSync(resolve(__dirname, "..", path), "utf8");
const job = (over: Partial<EmergencyJob> = {}): EmergencyJob => ({
  jobId: 11, bookingId: 501, customerName: "Emily Carter", customerPhone: "+12025550142", address: "12 Elm St, Arlington, VA 22201",
  town: "Arlington", time: "13:00", timeLabel: "1–3 PM", service: "3 bed / 2 bath standard clean", instructions: "Key under the mat.",
  state: "confirmed", customerFirst: null, customerSecond: null, offeredAt: null, offeredTo: [], skipped: [], takenBy: null, alertedAt: null, ...over,
});
const dan = job({ jobId: 12, customerName: "Dan Ruiz", address: "4 Oak Ave, Bethesda, MD 20814", town: "Bethesda", time: "15:00", timeLabel: "3–5 PM", service: "2 bed / 1 bath deep clean" });

describe("the approved texts, word for word", () => {
  it("asks the team which jobs (the approved example)", () => {
    expect(askTeamText("Team Rosa", true, [job(), dan])).toBe("Sorry about the car, Rosa. Which of today's jobs can't you make? Emily in Arlington 1–3 PM, Dan in Bethesda 3–5 PM.");
  });
  it("customer text #1: vehicle problem only when it was the car, otherwise 'can't make it'", () => {
    expect(customerFirstText("Emily Carter", true)).toBe("Hi Emily, the team scheduled for today had a vehicle problem. We're sorting it out and will update you shortly.");
    expect(customerFirstText("Emily Carter", false)).toBe("Hi Emily, the team scheduled for today can't make it. We're sorting it out and will update you shortly.");
  });
  it("offer: town only, no pay, no address, no customer name; several jobs in one text", () => {
    expect(offerText([job()])).toBe("URGENT job today: 3 bed / 2 bath standard clean in Arlington, 1–3 PM. Can you take it?");
    const both = offerText([job(), dan]);
    expect(both).toBe("URGENT jobs today: 3 bed / 2 bath standard clean in Arlington, 1–3 PM; 2 bed / 1 bath deep clean in Bethesda, 3–5 PM. Can you take any of them?");
    expect(both).not.toMatch(/\$|Elm|Emily|Dan|Key/);
  });
  it("the other teams: taken", () => {
    expect(takenText(job(), false)).toBe("Thanks, that job's been taken.");
    expect(takenText(job(), true)).toBe("Thanks, that job's been taken (Arlington, 1–3 PM).");
  });
  it("customer text #2, and the later-time question", () => {
    expect(customerSecondText(job(), null)).toBe("Another Maids in Black team will be there between 1–3 PM. Sorry for the change!");
    expect(customerSecondText(job({ timeLabel: "1 PM" }), null)).toBe("Another Maids in Black team will be there at 1 PM. Sorry for the change!");
    expect(customerSecondText(job(), "15:30")).toBe("Another Maids in Black team can be there at 3:30 PM instead of 1–3 PM. Is that OK?");
  });
  it("the team that got it gets the address and the instructions", () => {
    expect(wonText(job(), null)).toBe("Thanks, it's yours! Emily Carter, 12 Elm St, Arlington, VA 22201, 1–3 PM. Instructions: Key under the mat.");
    expect(wonText(job({ instructions: null }), "15:00")).toBe("Thanks, it's yours! Emily Carter, 12 Elm St, Arlington, VA 22201, 3 PM.");
  });
  it("ask-back and reschedule", () => {
    expect(askBackText([job(), dan])).toBe("Thanks! Which one can you take? Arlington 1–3 PM, Bethesda 3–5 PM.");
    expect(rescheduleText("Emily Carter")).toBe("Hi Emily, we're so sorry, we couldn't find another team for today. Can we reschedule your cleaning? Just reply with a day that works for you.");
  });
});

describe("helpers", () => {
  it("times, towns, services, car words", () => {
    expect(timeLabel("13:00", "15:00")).toBe("1–3 PM");
    expect(timeLabel("11:00", "13:00")).toBe("11 AM–1 PM");
    expect(timeLabel("09:30", null)).toBe("9:30 AM");
    expect(timeLabel(null, null)).toBe("today");
    expect(townOf("12 Elm St, Arlington, VA 22201")).toBe("Arlington");
    expect(townOf("4 Oak Ave, Apt 2, Silver Spring, MD 20910, USA")).toBe("Silver Spring");
    expect(townOf("no commas here")).toBeNull();
    expect(serviceLine(3, 2, "Standard Cleaning")).toBe("3 bed / 2 bath standard clean");
    expect(serviceLine(null, null, null)).toBe("clean");
    for (const yes of ["car broke down", "flat tire", "the van won't start", "had an accident"]) expect(isVehicleProblem(yes), yes).toBe(true);
    for (const no of ["sick", "family emergency", "", "can't make it"]) expect(isVehicleProblem(no), no).toBe(false);
  });
  it("the card line says each job's state", () => {
    const meta = { teamName: "Team Rosa", reason: "car broke down", step: "working", closedBy: null,
      jobs: [job({ state: "taken", takenBy: { teamId: 2, teamName: "Team Jo", at: 0, laterTime: null, by: "Team Jo" } }), dan, job({ jobId: 13, customerName: "Kit Noone", state: "offered", offeredTo: ["Team Jo", "Team Nova"] })] } as unknown as EmergencyMeta;
    expect(emergencyLine(meta)).toBe("Team Rosa can't work today (car broke down). Emily: taken by Team Jo · Dan: getting it covered · Kit: offered to 2 teams");
  });
});

describe("reading the broken team's answer (which jobs)", () => {
  const text = "can't do Emily, Dan is fine";
  it("acts only on words that are in the text", () => {
    expect(validateWhichJobs({ cantMake: ["J11"], all: false, none: false, evidenceQuote: "can't do Emily" }, text, [job(), dan])).toEqual({ jobIds: [11], all: false, none: false });
    expect(validateWhichJobs({ cantMake: ["J11"], all: false, none: false, evidenceQuote: "I can't do Emily's job" }, text, [job(), dan])).toBeNull();
    expect(validateWhichJobs({ cantMake: ["J99"], all: false, none: false, evidenceQuote: "can't do Emily" }, text, [job(), dan])).toBeNull();
  });
  it("all / none", () => {
    expect(validateWhichJobs({ cantMake: [], all: true, none: false, evidenceQuote: "none" }, "none, sorry", [job(), dan])).toEqual({ jobIds: [11, 12], all: true, none: false });
    expect(validateWhichJobs({ cantMake: [], all: false, none: true, evidenceQuote: "we can make them" }, "nvm we can make them", [job(), dan])).toEqual({ jobIds: [], all: false, none: true });
  });
});

describe("reading an offer reply (no codes: natural replies)", () => {
  it("a plain yes, a choice by town, a later time", () => {
    expect(validateOfferReply({ aboutOffer: true, takes: [{ jobKey: "J11", time: "" }], declines: false, unclear: false, evidenceQuote: "yes" }, "Yes!", [job()]))
      .toEqual({ aboutOffer: true, takes: [{ jobId: 11, laterTime: null }], declines: false, unclear: false });
    expect(validateOfferReply({ aboutOffer: true, takes: [{ jobKey: "J12", time: "" }], declines: false, unclear: false, evidenceQuote: "i'll do the bethesda one" }, "I'll do the Bethesda one", [job(), dan])!.takes)
      .toEqual([{ jobId: 12, laterTime: null }]);
    expect(validateOfferReply({ aboutOffer: true, takes: [{ jobKey: "J11", time: "15:30" }], declines: false, unclear: false, evidenceQuote: "can be there 3:30" }, "can be there 3:30", [job()])!.takes)
      .toEqual([{ jobId: 11, laterTime: "15:30" }]);
  });
  it("a time that isn't later, or outside 6 AM–8 PM, is not a later time", () => {
    for (const time of ["12:00", "13:00", "21:00", "5pm"]) {
      expect(validateOfferReply({ aboutOffer: true, takes: [{ jobKey: "J11", time }], declines: false, unclear: false, evidenceQuote: "ok" }, "ok", [job()])!.takes, time).toEqual([{ jobId: 11, laterTime: null }]);
    }
  });
  it("no, unclear, not about the offer, made-up words", () => {
    expect(validateOfferReply({ aboutOffer: true, takes: [], declines: true, unclear: false, evidenceQuote: "can't today" }, "sorry can't today", [job()])!.declines).toBe(true);
    expect(validateOfferReply({ aboutOffer: true, takes: [], declines: false, unclear: true, evidenceQuote: "i can take one" }, "I can take one", [job(), dan])!.unclear).toBe(true);
    expect(validateOfferReply({ aboutOffer: false, takes: [], declines: false, unclear: false, evidenceQuote: "" }, "what's my pay this week", [job()])!.aboutOffer).toBe(false);
    expect(validateOfferReply({ aboutOffer: true, takes: [{ jobKey: "J11", time: "" }], declines: false, unclear: false, evidenceQuote: "yes I'll take it" }, "maybe", [job()])).toBeNull();
    expect(validateOfferReply({ aboutOffer: true, takes: [{ jobKey: "J77", time: "" }], declines: false, unclear: false, evidenceQuote: "yes" }, "yes", [job()])!.takes).toEqual([]);
  });
});

describe("the cleaner-text reader: any reason a team can't make it starts emergency mode", () => {
  const jobs = [{ jobKey: "leadflow:11", status: "scheduled" }, { jobKey: "leadflow:12", status: null }];
  const raw = (cantWorkToday: unknown, evidenceQuote: string) => ({ runningLate: null, noAccess: null, availability: [], cantWorkToday, evidenceQuote });
  for (const [text, reason] of [["my car broke down", "car broke down"], ["I'm sick, can't come in today", "sick"], ["family emergency, can't make it", "family emergency"], ["can't make it today", ""]]) {
    it(`"${text}"`, () => {
      expect(validateCleanerNotice(raw({ reason }, text), { inboundText: text, jobs, today: "2026-12-25" })?.cantWorkToday).toEqual({ reason });
    });
  }
  it("not when every job has already started or finished, and the key is left out when it is not set", () => {
    const started = [{ jobKey: "leadflow:11", status: "completed" }, { jobKey: "leadflow:12", status: "in_progress" }];
    expect(validateCleanerNotice(raw({ reason: "car" }, "car broke down"), { inboundText: "car broke down", jobs: started, today: "2026-12-25" })).toBeNull();
    const late = validateCleanerNotice({ ...raw(null, "15 min late"), runningLate: { jobKey: "leadflow:11", minutes: 15 } }, { inboundText: "15 min late", jobs, today: "2026-12-25" });
    expect(late).toEqual({ runningLate: { jobKey: "leadflow:11", minutes: 15 }, noAccess: null, availability: [], evidenceQuote: "15 min late" });
  });
});

describe("the new table (owner-approved: one table)", () => {
  const id = "0096_create_emergency_job_offers";
  const manifest = JSON.parse(read("server/versioned-migrations/manifest.json")).migrations as any[];
  it("a new table only, re-runnable, with the one-winner key, recorded with its checksum, last after 0095", () => {
    const file = read(`server/versioned-migrations/${id}.sql`);
    const body = file.replace(/--.*$/gm, "");
    expect(body).toMatch(/CREATE TABLE IF NOT EXISTS `emergency_job_offers`/);
    expect(body).toMatch(/UNIQUE KEY uq_ejo_won \(wonKey\)/);
    expect(body).toMatch(/UNIQUE KEY uq_ejo_case_job_team \(caseId, leadflowJobId, teamId\)/);
    expect(body).not.toMatch(/\b(DROP|ALTER|DELETE|UPDATE|INSERT|TRUNCATE|RENAME)\b/i);
    const entry = manifest.find((one) => one.id === id);
    expect(entry).toMatchObject({ mode: "create-table", replayMode: "verified-idempotent", sqlFile: `${id}.sql`, postconditionsFile: `${id}.postconditions.json` });
    expect(entry.sha256).toBe(createHash("sha256").update(file).digest("hex"));
    expect(JSON.stringify(JSON.parse(read(`server/versioned-migrations/${id}.postconditions.json`)))).toContain("emergency_job_offers");
    const at = (one: string) => manifest.findIndex((entry2) => entry2.id === one);
    expect(at(id)).toBe(at("0095_add_booking_team_preference_kind") + 1);
    // Only the invoice tables (owner-approved 2026-12-25) come after it.
    expect(manifest.slice(at(id) + 1).map((one: { id: string }) => one.id)).toEqual(["0097_create_invoice_schedules", "0098_create_invoice_schedule_runs", "0099_create_invoice_reminders"]);
  });
  it("released migrations are unchanged (0094, 0095)", () => {
    expect(manifest.find((one) => one.id === "0094_create_booking_team_preferences").sha256).toBe("7128aa4fb936f093a80812e8fcb06f9f70009f913e3c8273374e14f46d504942");
    expect(manifest.find((one) => one.id === "0095_add_booking_team_preference_kind").sha256).toBe("66c4985c5f0714da3e8d99ff190fb86067538671f5a08d1994b4db2c256a096b");
  });
  it("only emergencyCase.ts names the table (and changeFlags.ts, which only reads whether the team had an emergency)", () => {
    const files: string[] = [];
    const walk = (dir: string) => { for (const name of readdirSync(dir)) { const path = join(dir, name); if (statSync(path).isDirectory()) walk(path); else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) files.push(path); } };
    walk(resolve(__dirname)); walk(resolve(__dirname, "../client/src")); walk(resolve(__dirname, "../shared"));
    expect(files.filter((path) => readFileSync(path, "utf8").includes("emergency_job_offers")).map((path) => path.slice(path.lastIndexOf("/") + 1))).toEqual(["emergencyCase.ts", "changeFlags.ts"]);
  });
});

describe("where it is wired in", () => {
  it("team texts: emergency mode answers first, and then the usual AI reply is skipped", () => {
    const hook = read("server/webhooks.ts");
    expect(hook).toContain("if (await emergency.emergencyWaitingOn(db, fromPhone)) emergencyHandled = await emergency.handleEmergencyTeamText(db, fromPhone, inboundText);");
    expect(hook).toContain("claudeCustomerOwnsReply = emergencyHandled || await dispatchPersistedClaudeCustomerSms({");
  });
  it("the every-minute check, the Maya tool, the router, the card, the Schedule button", () => {
    expect(read("server/internalCron.ts")).toMatch(/runEmergencyChecks/);
    expect(read("server/maya/tools.ts")).toMatch(/case "team_emergency"/);
    expect(read("server/routers.ts")).toContain("emergencyCase: emergencyCaseRouter,");
    expect(read("client/src/pages/CommandChatExactLive.tsx").split('message.quickAction === "emergency_case"').length - 1).toBe(2);
    expect(read("client/src/pages/LeadflowScheduleCRMExactLive.tsx")).toContain("Emergency: team can't work");
  });
  it("every emergency procedure needs a staff login", () => {
    const router = read("server/emergencyCaseRouter.ts");
    expect(router).not.toMatch(/publicProcedure/);
    expect(router.match(/agentProcedure/g)!.length).toBeGreaterThanOrEqual(9);
  });
});
