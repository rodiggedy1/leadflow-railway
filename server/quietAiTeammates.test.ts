// Quiet AI teammates (owner-approved 2027-01-01): a check that finds nothing new posts nothing, three quiet checks in a row
// and LeadFlow stops checking (one last one while it still helps before the card's appointment), only news that changed the
// open work starts the count again, no second reminder for the same purpose, and LeadFlow signs what code posts.
// Pure rules, the instructions as written, and how the code is wired. Offline, invented data only.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CHECK_GAPS_MS, checkGap, customerCheckAt, latestUsefulCheck, MAX_QUIET_CHECKS, nextCustomerCheckAt, quietChecks, samePurpose } from "./maya/cardDuty";
import { claimLook, lookRules } from "./maya/cardFollowUp";
import { moneyDeskBoardPosts } from "./money/moneyDeskBoard";
import { easternToMs } from "./leads/leadFollowUpRules";

const HOUR = 3_600_000, DAY = 24 * HOUR;
// Wednesday, March 4, 2026, 11 AM in New York.
const now = easternToMs(2026, 3, 4, 11, 0);
const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("three quiet checks, then LeadFlow stops checking", () => {
  it("the first check is as before; the second at least 3 days later, the third at least 7", () => {
    expect(MAX_QUIET_CHECKS).toBe(3);
    expect(nextCustomerCheckAt({ now, nextCleaning: null, quiet: 0 })).toBe(customerCheckAt({ now, nextCleaning: null, quiet: 0 }));
    expect(nextCustomerCheckAt({ now, nextCleaning: now + 2 * HOUR, quiet: 0 })).toBe(now + HOUR);
    expect(nextCustomerCheckAt({ now, nextCleaning: null, quiet: 1 })!).toBeGreaterThanOrEqual(now + 3 * DAY);
    expect(nextCustomerCheckAt({ now, nextCleaning: null, quiet: 2 })!).toBeGreaterThanOrEqual(now + 7 * DAY);
  });
  it("after three in a row: no next check", () => {
    for (const quiet of [3, 4, 20]) expect(nextCustomerCheckAt({ now, nextCleaning: now + 5 * DAY, quiet })).toBeNull();
    expect(nextCustomerCheckAt({ now, nextCleaning: null, quiet: 3, chosen: now + DAY })).toBeNull();
  });
  it("with the card's appointment still ahead, one last check while it still helps, and only once", () => {
    const appointment = easternToMs(2026, 3, 10, 14, 0);
    const last = nextCustomerCheckAt({ now, nextCleaning: null, quiet: 3, appointment });
    expect(last).toBe(latestUsefulCheck(appointment));
    expect(last!).toBeLessThan(appointment);
    // That check itself came due and found nothing: no more.
    expect(nextCustomerCheckAt({ now: last!, nextCleaning: null, quiet: 4, appointment })).toBeNull();
    // An appointment already past, or too close to help: nothing.
    expect(nextCustomerCheckAt({ now, nextCleaning: null, quiet: 3, appointment: now - HOUR })).toBeNull();
    expect(nextCustomerCheckAt({ now, nextCleaning: null, quiet: 3, appointment: now + HOUR })).toBeNull();
  });
  it("before the cap, a check about an appointment still lands before it", () => {
    const appointment = easternToMs(2026, 3, 6, 14, 0);
    expect(nextCustomerCheckAt({ now, nextCleaning: null, quiet: 2, appointment })!).toBeLessThanOrEqual(latestUsefulCheck(appointment));
  });
  it("a teammate's own reminders keep their gaps", () => {
    expect(CHECK_GAPS_MS).toEqual([0, 0, 0, 2 * HOUR, DAY, 3 * DAY, 7 * DAY]);
    expect([0, 3, 6, 50].map(checkGap)).toEqual([0, 2 * HOUR, 7 * DAY, 7 * DAY]);
  });
});

describe("the count: quiet checks that posted nothing count too; only a change that mattered starts it again", () => {
  const posted = (id: number, at: number) => ({ id, cardId: 1, authorName: "Maya", authorRole: "agent", body: "Still no answer.", at, metadata: JSON.stringify({ agentFollowThrough: { state: "needs_you", look: { reminder: true } } }) });
  const anchor = (at: number[]) => ({ id: 9, cardId: 1, authorName: "Maya", authorRole: "agent", body: "Texted Dana Reyes.", at: 5, metadata: JSON.stringify({ agentFollowThrough: { state: "needs_you" }, quietChecks: at }) });
  it("silent checks are counted from the message that held the reminder", () => {
    expect(quietChecks([anchor([100, 200])], { looks: [], chain: 0 })).toBe(2);
    expect(quietChecks([anchor([100]), posted(10, 150)], { looks: [], chain: 0 })).toBe(2);
  });
  it("news the teammate found changed nothing leaves the count; news that changed the open work starts it again", () => {
    // newsAt is only written after a look that posted (below): an unrelated text leaves it where it was.
    expect(quietChecks([anchor([100, 200])], { looks: [], chain: 0, newsAt: 50 })).toBe(2);
    expect(quietChecks([anchor([100, 200])], { looks: [], chain: 0, newsAt: 150 })).toBe(1);
  });
  it("a person writing on the card starts it again", () => {
    const person = { id: 11, cardId: 1, authorName: "Jo Park", authorRole: "office", body: "I'll call her", at: 160, metadata: null };
    expect(quietChecks([anchor([100, 200]), person], { looks: [], chain: 0 })).toBe(1);
  });

  // A stand-in for the chat table: one message, compare-and-swap always wins.
  const table = (metadata: Record<string, unknown>) => {
    const row = { id: 9, channel: "command", threadParentId: 1, authorName: "Maya", body: "x", metadata: JSON.stringify(metadata) };
    const db = {
      select: () => ({ from: () => ({ where: () => ({ limit: async () => [row] }) }) }),
      update: () => ({ set: (change: { metadata: string }) => ({ where: async () => { row.metadata = change.metadata; return [{ affectedRows: 1 }]; } }) }),
    };
    return { db: db as never, read: () => JSON.parse(row.metadata) };
  };
  const due = (events: Array<{ at: number; text: string; from?: "ai" }>, newsAt: number) => ({ anchorId: 9, claimedAt: 1, tries: 0, seen: 0, upTo: 10, events, history: { looks: [], chain: 0, newsAt } });
  it("taking a look no longer counts its news as a change by itself", async () => {
    for (const events of [[{ at: 5, text: "The customer texted: \"thanks\"" }], [{ at: 5, text: "Maya texted", from: "ai" as const }]]) {
      const { db, read } = table({ agentLook: { at: 1 } });
      expect(await claimLook(db, due(events, 40), 500)).toBe(true);
      expect(read().agentLook.newsAt).toBe(40);
    }
  });
  it("the look notes the news only when it changed the open work (it wasn't quiet)", () => {
    const code = source("./maya/followThrough.ts");
    const work = code.slice(code.indexOf("export async function lookAtCard("), code.indexOf("export async function lookForReminder("));
    expect(work).toContain("if (newsAt && !look.quiet && state !== \"failed\")");
    const again = code.slice(code.indexOf("export async function lookAgain("));
    expect(again).toContain("...(onlyFromAi(due.events) ? {} : { newsAt: claimedAt })");
  });
});

describe("a check that finds nothing new posts nothing", () => {
  it("their own and LeadFlow's checks may end with nothing new; one a person asked for always answers", () => {
    const code = source("./maya/followThrough.ts");
    expect(code).toContain("nothingNew = !toSend && Boolean(look && !look.reminder?.person) && input.nothing_new === true && outcome === \"needs_you\";");
    const quiet = code.slice(code.indexOf("if (look && nothingNew && !before.length"), code.indexOf("// The check on the customer's answer goes once the card moved on"));
    expect(quiet).toContain("look.quiet = true;");
    expect(quiet).toContain("if (look.reminder) await quietCheck(db,");
    expect(quiet).toContain("return \"checked\";");
    expect(quiet).not.toContain("postLook(");
    const live = source("./maya/live.ts");
    expect(live).toContain("...(timer.waitFor ? { waitFor: timer.waitFor } : {})");
    expect(live).toContain("...(Boolean(tell) && tell === request.authorName ? [] : [\"If nothing changed since your last message on this card, finish with nothing_new true: nothing is posted.\"])");
  });
  it("the quiet check is noted and the next one set on the message that held the reminder, none after the last", () => {
    const code = source("./maya/followThrough.ts");
    const quietCheck = code.slice(code.indexOf("async function quietCheck("), code.indexOf("/** What isn't worth a message by itself. */"));
    expect(quietCheck).toContain("quietChecks: [...(Array.isArray(metadata.quietChecks) ? metadata.quietChecks : []), now].slice(-10)");
    expect(quietCheck).toContain("if (!(await waitingReminders(db, input.root.id)).length)");
    expect(quietCheck).toContain("next ? { until: next.dueAt } : {}");
    const check = code.slice(code.indexOf("async function customerCheck("), code.indexOf("async function quietCheck("));
    expect(check).toContain("if (dueAt === null) return null;");
  });
  it("the rule is in their instructions, except for a reminder a person asked for", () => {
    const rule = "- Nothing that came in, or nothing since your last check, changes what is left: finish_card \"needs_you\" with nothing_new true. Nothing is posted and your last message stays.";
    expect(lookRules({ owner: null })).toContain(rule);
    expect(lookRules({ owner: null, reminder: "[⏱ Your reminder is up.]" })).toContain(rule);
    expect(lookRules({ owner: null, reminder: "[⏱ Your timer is up.]", personAsked: true })).not.toContain(rule);
  });
});

describe("no restating, no tagging the same person again, no summary of earlier work", () => {
  const rules = lookRules({ owner: null, last: true }).join("\n");
  it("says only what changed", () => {
    expect(rules).toContain("If that changed what is left, say in one or two sentences what changed");
    expect(rules).toContain("Don't repeat what is still the same or what was done before: the card already shows it.");
    expect(rules).not.toContain("say only what is still left, as it stands now");
  });
  it("tags a person once", () => {
    expect(rules).toContain("If you haven't already told the person who has to do what is left, on this card, tag them once with it. If you already did, use nothing_new.");
    expect(rules).not.toContain("say exactly what is left and tag the person who has to do it");
  });
  it("the finish message is what is new", () => {
    const code = source("./maya/followThrough.ts");
    expect(code).toContain("one or two short sentences on what is new since your last message: what changed, what you did, and what a person now has to do, if anything. Don't repeat earlier work.");
    expect(code).not.toContain("one to three short sentences saying what changed, what you did, and what is left for a person");
  });
});

describe("a text Instinct already answered", () => {
  it("is marked, and not answered or redone again; the look still decides what it changes (nothing is skipped by code)", () => {
    expect(lookRules({ owner: null }).join("\n")).toContain("- A text marked (already answered by us) got its reply, from Instinct or the office: don't answer it again or redo what was done. Only see whether it changes what is open on this card.");
    const code = source("./maya/cardFollowUp.ts");
    expect(code).toContain("`The customer texted: \"${text.text}\"${text.answered ? \" (already answered by us)\" : \"\"}`");
    // Unchanged: an answered text is only set aside while the card waits for a person here.
    expect(code).toContain("const told = (together && event.at <= covered) || (event.answered && (waits === \"staff\" || waits === \"approval\"));");
  });
});

describe("one reminder per purpose, several purposes per card", () => {
  it("the same purpose is the same words, whatever the case, punctuation or spacing", () => {
    expect(samePurpose("See whether the customer answered", "see whether the customer answered.")).toBe(true);
    expect(samePurpose("Check if Dana added her card!", "check if  dana added her card")).toBe(true);
    expect(samePurpose("Check if Dana added her card", "Check whether Rita & Jo confirmed Friday")).toBe(false);
    expect(samePurpose("", "")).toBe(false);
  });
  it("set_timer is refused only for a purpose still waiting on the card, never for one a person asked for", () => {
    const code = source("./maya/followThrough.ts");
    const guard = code.slice(code.indexOf("// One reminder per purpose on a card"), code.indexOf("// Their own checks that keep finding nothing new come further apart"));
    expect(guard).toContain("if (name === \"set_timer\" && !look?.reminder?.person)");
    expect(guard).toContain("samePurpose(timer.check, String(input.check ?? \"\"))");
    expect(guard).toContain("Nothing was set.");
  });
  it("Elena's next-day check on a card link stays as approved", () => {
    expect(source("./maya/followThrough.ts")).toContain("24. Card failed or expired: send_payment_link (the link to update their card). Set a timer for tomorrow to check if they added it; if not, remind them once.");
  });
});

describe("LeadFlow signs what code posts; the AI teammates sign what they write", () => {
  it("the code-made morning lines and the waiting card", () => {
    const snapshot = { day: "2026-03-04", builtAtMs: now, cards: [] } as never;
    expect(moneyDeskBoardPosts(snapshot)[0]!.authorName).toBe("LeadFlow");
    expect(source("./money/moneyDesk.ts")).toContain("channel: \"command\", authorName: \"LeadFlow\", authorRole: \"agent\", body,");
    expect(source("./money/moneyCohorts.ts")).toContain("authorName: \"LeadFlow\", authorRole: \"agent\", body: cohortMorningLine(summaries)");
    expect(source("./leads/waitingOnReply.ts")).toContain("channel: \"command\", authorName: \"LeadFlow\", authorRole: \"agent\", body,");
    expect(source("./leads/customerWaitingCard.ts")).toContain("channel: \"command\", authorName: \"LeadFlow\", authorRole: \"system\", body: input.body");
  });
  it("a card's news, which its teammate later rewrites in their own words, stays theirs", () => {
    expect(source("./instinct/cardUpdates.ts")).toContain("const author = owner ?? working ?? followThroughTeammate(\"claude_customer_task\")?.name ?? \"Maya\";");
  });
});
