// Lockouts (owner-approved 2026-12-18): the approved wording, the team's YES/NO reading, the settings reading, the staging
// gate, the AI reader's "can't get in", and the wiring (webhook replies, every-minute check, card buttons). Invented data only.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  customerLockoutText, firstName, formatTestPhones, lockoutCallScript, lockoutLine, lockoutStagingToolsAllowed, parseTestPhones,
  teamAnswer, teamCheckText, type LockoutMeta,
} from "./lockoutCase";
import { CLEANER_NOTICE_SCHEMA, CLEANER_NOTICE_SYSTEM_PROMPT, noticeForInstinct, validateCleanerNotice } from "./instinct/cleanerNotices";

const src = (path: string) => readFileSync(path, "utf8");
const meta = (over: Partial<LockoutMeta> = {}): LockoutMeta => ({
  version: 1, jobKey: "leadflow:12", jobDate: "2026-12-18", leadflowJobId: 12, customerName: "Emily Carter", customerPhone: "+12025550142",
  address: "123 Main St, Washington, DC 20001", jobTime: "10:00 AM", cleanerId: 4, cleanerName: "Team Rosa", cleanerPhone: "+12025550177",
  evidenceQuote: "nobody is answering", startedAt: Date.parse("2026-12-18T15:00:00Z"), step: "customer_texted", stepAt: Date.parse("2026-12-18T15:00:00Z"),
  round: 0, heldReason: null, escalated: false, texts: [], notes: [], calls: [], closedAt: null, closedBy: null, outcome: null, ...over,
});

describe("lockout wording (owner-approved 2026-12-18)", () => {
  it("texts the customer and the team exactly as approved", () => {
    expect(customerLockoutText("Emily Carter", "123 Main St, Washington, DC 20001"))
      .toBe("Hi Emily, your Maids in Black team is at 123 Main St but can't get in. Can you call or text us back so we can get started?");
    expect(customerLockoutText("Emily Carter", null))
      .toBe("Hi Emily, your Maids in Black team is at your home but can't get in. Can you call or text us back so we can get started?");
    expect(teamCheckText("Team Rosa", "Emily Carter")).toBe("Hi Rosa, did you get into Emily's? Reply YES or NO.");
    expect(teamCheckText("Rosa Martinez", "Emily Carter")).toBe("Hi Rosa, did you get into Emily's? Reply YES or NO.");
    expect(firstName("")).toBe("there");
  });

  it("calls with the existing scripts, first name filled in; no fee is ever mentioned", () => {
    const script = lockoutCallScript("Hi {{client_name}}, this is Madison from Maids in Black.", "Emily Carter");
    expect(script).toBe("Hi Emily, this is Madison from Maids in Black.");
    const code = src("server/lockoutCase.ts");
    expect(code).toContain('const SCRIPT_FIRST = "Access Issue — Client"');
    expect(code).toContain('const SCRIPT_FINAL = "Lockout Final Notice — Client"');
    expect(code).toContain('name === SCRIPT_FINAL ? "lockout_final" : "no_access"');
    expect(code).not.toMatch(/stripe|paymentIntent|chargeCard/i); // the AI never charges anything
    expect(src("server/seedCallTemplates.mjs")).toContain(code.match(/\[SCRIPT_FIRST\]: "([^"]+)"/)![1]);
    expect(src("server/seedCallTemplates.mjs")).toContain(code.match(/\[SCRIPT_FINAL\]: "([^"]+)"/)![1]);
  });

  it("first-person card lines say what was done and what's next", () => {
    expect(lockoutLine(meta())).toBe("Rosa can't get into Emily's. I texted Emily and I'll check with Rosa at 10:05 AM.");
    expect(lockoutLine(meta({ step: "needs_text", heldReason: "texting on my own is off in Settings" }))).toBe("Rosa can't get into Emily's. I haven't texted Emily (texting on my own is off in Settings).");
    expect(lockoutLine(meta({ step: "offer_call" }))).toBe("Rosa still can't get into Emily's. Should I call Emily?");
    expect(lockoutLine(meta({ step: "offer_call", round: 1 }))).toBe("Rosa still can't get into Emily's after my call. Should I call Emily one last time?");
    expect(lockoutLine(meta({ step: "office", round: 2 }))).toBe("Rosa still can't get into Emily's. The office decides whether the team waits or leaves.");
    expect(lockoutLine(meta({ step: "closed", outcome: "got_in" }))).toBe("Rosa got into Emily's. All set.");
  });
});

describe("the team's answer", () => {
  it("a plain YES or NO counts only while LeadFlow is waiting for it", () => {
    for (const text of ["YES", "yes!", "Yep", "y", "yeah we did"]) expect(teamAnswer(text, true)).toBe("yes");
    for (const text of ["NO", "no", "Nope", "nah"]) expect(teamAnswer(text, true)).toBe("no");
    expect(teamAnswer("YES", false)).toBeNull();
    expect(teamAnswer("no", false)).toBeNull();
  });
  it('"we\'re in" and "still can\'t get in" count any time; anything else is normal conversation', () => {
    for (const text of ["We're in", "we are inside now", "got in, thanks", "all good", "she let us in"]) expect(teamAnswer(text, false)).toBe("yes");
    for (const text of ["still can't get in", "Still waiting outside", "not yet"]) expect(teamAnswer(text, false)).toBe("no");
    for (const text of ["what's the gate code?", "Running 10 min late", "nobody is answering", "Is there parking?"]) expect(teamAnswer(text, true)).toBeNull();
    expect(teamAnswer("yes ".repeat(30), true)).toBeNull();
  });
});

describe("settings and staging gate", () => {
  it("reads test numbers like the other AI switches (last 10 digits, no duplicates)", () => {
    expect(parseTestPhones("(202) 555-0142, +1 202 555 0177; 2025550142\n12")).toEqual(["2025550142", "2025550177"]);
    expect(formatTestPhones(["2025550142"])).toBe("(202) 555-0142");
    expect(parseTestPhones(undefined)).toEqual([]);
  });
  it("staging tools only on the staging environment with scheduled jobs off and the staging database", () => {
    const env = { RAILWAY_ENVIRONMENT_NAME: "staging", PREVIEW_MODE: "true", CRON_DISABLED: "true", DATABASE_URL: "mysql://u:p@db.example.com:4000/leadflow_staging" };
    expect(lockoutStagingToolsAllowed(env)).toBe(true);
    expect(lockoutStagingToolsAllowed({ ...env, RAILWAY_ENVIRONMENT_NAME: "production" })).toBe(false);
    expect(lockoutStagingToolsAllowed({ ...env, RAILWAY_ENVIRONMENT_NAME: "preview" })).toBe(false);
    expect(lockoutStagingToolsAllowed({ ...env, CRON_DISABLED: undefined })).toBe(false);
    expect(lockoutStagingToolsAllowed({ ...env, DATABASE_URL: "mysql://u:p@db.example.com:4000/leadflow" })).toBe(false);
    expect(lockoutStagingToolsAllowed({ ...env, DATABASE_URL: "not a url" })).toBe(false);
  });
});

describe("the AI reader spots \"can't get in\"", () => {
  const jobs = [{ jobKey: "leadflow:12", time: "10:00 AM", customerName: "Emily Carter", status: "arrived" },
    { jobKey: "leadflow:13", time: "1:00 PM", customerName: "Sam Doe", status: "in_progress" }];
  const text = "We're at Emily's but nobody is answering the door";
  const check = (raw: unknown) => validateCleanerNotice(raw, { inboundText: text, jobs, today: "2026-12-18" });
  it("keeps a clear lockout at a job they haven't started (arrived is fine)", () => {
    expect(check({ runningLate: null, noAccess: { jobKey: "leadflow:12" }, availability: [], evidenceQuote: "nobody is answering the door" }))
      .toEqual({ runningLate: null, noAccess: { jobKey: "leadflow:12" }, availability: [], evidenceQuote: "nobody is answering the door" });
  });
  it("drops it for a job already under way, an unknown job, or words that aren't in the text", () => {
    expect(check({ runningLate: null, noAccess: { jobKey: "leadflow:13" }, availability: [], evidenceQuote: "nobody is answering the door" })).toBeNull();
    expect(check({ runningLate: null, noAccess: { jobKey: "leadflow:99" }, availability: [], evidenceQuote: "nobody is answering the door" })).toBeNull();
    expect(check({ runningLate: null, noAccess: { jobKey: "leadflow:12" }, availability: [], evidenceQuote: "we are locked out" })).toBeNull();
  });
  it("the prompt and schema ask for it; Instinct is told what LeadFlow does", () => {
    expect(CLEANER_NOTICE_SYSTEM_PROMPT).toContain("- noAccess: the team says they are at one of today's jobs now and can't get in");
    expect((CLEANER_NOTICE_SCHEMA as any).required).toContain("noAccess");
    const notice = { runningLate: null, noAccess: { jobKey: "leadflow:12" }, availability: [], evidenceQuote: "nobody" };
    expect(noticeForInstinct(notice, jobs, { lockoutTextsCustomer: true })).toEqual(["The team can't get into the 10:00 AM job (Emily Carter): text that customer right away to call or text back, then check back with the team in 5 minutes."]);
    expect(noticeForInstinct(notice, jobs)).toEqual(["The team can't get into the 10:00 AM job (Emily Carter): tell the office in Command Chat right away so staff can reach the customer."]);
  });
});

describe("wiring", () => {
  it("team and customer replies are read in the shared inbound-text handler, without changing anything else", () => {
    const hook = src("server/webhooks.ts");
    expect(hook).toContain('import("./lockoutCase").then(async ({ handleLockoutTeamText, handleLockoutCustomerText }) => {');
    expect(hook).toContain("if (isCleaner) await handleLockoutTeamText(db, fromPhone, inboundText);");
    expect(hook).toContain(".catch(err => console.error(\"[CS] lockout reply error:\", err));");
  });
  it("the 5-minute steps run in the every-minute scheduled job (off wherever scheduled jobs are off)", () => {
    const cron = src("server/internalCron.ts");
    const start = cron.indexOf("export function startInternalCron");
    const killSwitch = cron.indexOf('if (process.env.CRON_DISABLED === "true")', start);
    const lockout = cron.indexOf("const { runLockoutChecks } = await import(\"./lockoutCase\");");
    expect(killSwitch).toBeGreaterThan(start);
    expect(lockout).toBeGreaterThan(killSwitch);
    expect(src("server/lockoutCase.ts")).toContain("if (card.meta.test) continue; // staging test cases move only with their own buttons");
  });
  it("one text per problem: the lockout text replaces the usual arrived text for that job", () => {
    const work = src("server/instinct/instinctHandledWork.ts");
    expect(work).toContain("if (work.arrivedJobKey && work.arrivedJobKey !== lockoutTextedJob) {");
    expect(work).toContain('if (lockoutStarted && !items.length) return "none";');
  });
  it("buttons say exactly what happens (never a plain Approve) and calls only follow a button", () => {
    const card = src("client/src/baseboard/LockoutCaseCard.tsx");
    expect(card).toContain("Yes, text {customer}");
    expect(card).toContain("`Yes, call ${customer} again (final notice)` : `Yes, call ${customer}`");
    expect(card).toContain(">No thanks</button>");
    expect(card).not.toMatch(/>Approve</);
    expect(src("server/lockoutCase.ts").match(/placeCall\b/g)?.length).toBe(3); // type, default, and the one use in callCustomerFromButton
    expect(src("server/lockoutCaseRouter.ts")).toContain("callCustomer: agentProcedure");
  });
  it("Settings > General: the switch box sits right after the existing autopilot switches (their order unchanged)", () => {
    expect(src("client/src/pages/SettingsExactLive.tsx")).toContain("<SalesAgentSwitchLive /><AutopilotSwitchesLive /><UrgentSameDayTextsLive /><NativeRecurrenceLive />");
  });
  it("lockout cards stay on Same Day Operations, and show in Command Chat while raised (tested on a real database in lockoutCase.localdb.test.ts)", () => {
    expect(src("server/boardRouting.ts")).toContain('refs[`m:${card.id}`] = entry.escalation ? entry : { ...entry, board: SAME_DAY_BOARD }; continue; }');
  });
  it("the card is styled on the old Command Chat page too (dark look), without touching the Baseboard look", () => {
    const card = src("client/src/baseboard/LockoutCaseCard.tsx");
    expect(card).toContain('import "./lockout-classic.css";');
    expect(card).toContain('const boardLook = Boolean(useTaskPopupLook()["data-cct-look"]);');
    expect(card).toContain('const base = `bb-feed-card bb-lockout${boardLook ? "" : " bb-lockout-classic"}`;');
    // Every rule in the old-page file needs the old-page class, so nothing leaks into other cards or the boards.
    const rules = src("client/src/baseboard/lockout-classic.css").replace(/\/\*[\s\S]*?\*\//g, "").split("}").map(rule => rule.split("{")[0].trim()).filter(Boolean);
    expect(rules.length).toBeGreaterThan(10);
    for (const selectorList of rules) for (const selector of selectorList.split(",")) expect(selector.trim()).toMatch(/^\.bb-lockout-classic\b/);
  });
  it("the AI Caller page still places its calls through the same shared code", () => {
    const router = src("server/leadflowCallMatrixRouter.ts");
    expect(router).toContain("export async function placeAiCall(db: Db, input: AiCallInput, callerName: string)");
    expect(router).toContain("return placeAiCall(db, input, callerName);");
  });
});
