/**
 * Group texts (owner-approved 2026-12-23: "Approve all of it"): an AI teammate drafts one group text card, a person
 * presses Send, and the app texts each person once. Offline, invented teams and numbers, fakes only: nothing is sent.
 * The real-database proof (100 and 250 people, restart, double Send, Quo limits) is groupTexts.localdb.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const fakes = vi.hoisted(() => ({ sendSms: vi.fn(), append: vi.fn(), teams: vi.fn(), drafts: [] as any[], posts: [] as any[] }));
vi.mock("./openphone", () => ({ sendSms: fakes.sendSms }));
vi.mock("./_core/env", () => ({ ENV: { openPhoneCsNumberId: "PN_CS_INVENTED" } }));
vi.mock("./sms/appendCsOutboundMessage", () => ({ appendCsOutboundMessage: fakes.append }));
vi.mock("./sseBroadcast", () => ({ broadcastOpsUpdate: vi.fn() }));
vi.mock("./teamPhones", () => ({ listTeamPhones: fakes.teams }));
vi.mock("./groupTexts", async (importOriginal) => ({ ...(await importOriginal<typeof import("./groupTexts")>()),
  createGroupTextDraft: vi.fn(async (_db: unknown, input: any) => { fakes.drafts.push(input); return { id: 77, people: input.people.length }; }),
  setCardMessage: vi.fn(async () => undefined), sendGroupText: vi.fn(async () => ({ ok: true })) }));
vi.mock("./maya/chat", async (importOriginal) => ({ ...(await importOriginal<typeof import("./maya/chat")>()),
  postMayaMessage: vi.fn(async (_db: unknown, _message: unknown, body: string, _deps: unknown, metadata: unknown, teammate: any) => { fakes.posts.push({ body, metadata, teammate }); return 501; }) }));

import { classifyReply, firstNameFor, summaryLine, textFor, GROUP_TEXT_MAX_PEOPLE } from "./groupTexts";
import { sendOutcome } from "./groupTextLive";
import { createMayaTools } from "./maya/tools";
import type { ChatRow } from "./maya/chat";
import { cleanerProfiles, leadflowJobs } from "../drizzle/schema";
import { avatarColor, filterPeople, FIRST_PEOPLE_SHOWN, groupTextIdFromMetadata, initialsOf, personStatus } from "../client/src/baseboard/GroupTextCard";
// Recipient check (owner-approved 2027-01-01): a person on the team gave these invented numbers in the chat.
vi.mock("./maya/recipientCheck", async () => (await import("./maya/recipientCheckTestStaff")).staffGaveNumbers(["2025550111", "2025550122", "2025550133", "2025550155", "2025550161", "2025550162", "2025550163", "2025550164"]));
import { askFirstTools } from "./maya/followThrough";
import { doingLabel } from "./maya/doingLabels";

const read = (path: string) => readFileSync(resolve(import.meta.dirname, "..", path), "utf8");
const NOW = Date.parse("2026-12-23T15:00:00Z");
const message: ChatRow = { id: 91, channel: "schedule", cleanerJobId: null, dmThread: null, authorName: "Robin Vale", authorRole: "office",
  body: "@Grant text all the teams working tomorrow", quickAction: null, replyToId: null, threadParentId: null, createdAt: new Date(NOW) };
const grant = { name: "Grant", role: "Office", channel: "schedule", place: "the Schedule board" };
const TEAMS = [
  { teamId: 1, teamName: "Team Alba", linked: true, phone: "(202) 555-0111" },
  { teamId: 2, teamName: "Team Ana", linked: true, phone: "202-555-0122" },
  { teamId: 3, teamName: "Team Theo", linked: true, phone: "202-555-0133" },
  { teamId: 4, teamName: "Team Bruno", linked: true, phone: null },
  { teamId: 5, teamName: "Team Dana", linked: true, phone: "202-555-0155" },
];
const JOBS = [{ teamName: "Team Alba" }, { teamName: "Team Alba" }, { teamName: "Team Theo" }, { teamName: "Team Bruno" }, { teamName: null }, { teamName: "Team Gone" }];

function fakeDb() {
  const rowsFor = (table: unknown) => table === cleanerProfiles ? [{ phone: "(202) 555-0111", language: "es", name: "Team Alba" }, { phone: "202-555-0122", language: "en", name: "Team Ana" },
    { phone: "202-555-0133", language: "en", name: "Team Theo" }, { phone: "202-555-0155", language: "en", name: "Team Dana" }]
    : table === leadflowJobs ? JOBS : [];
  return { select: () => ({ from: (table: unknown) => ({ where: () => { const rows = rowsFor(table); return Object.assign(Promise.resolve(rows), { limit: async () => rows.slice(0, 1) }); } }) }) };
}
const sendDeps = { send: vi.fn() } as any;
const tools = (withPost = true, asked: ChatRow = message) => createMayaTools(fakeDb(), asked, { nowMs: () => NOW, teammate: grant, groupTexts: sendDeps,
  ...(withPost ? { post: { broadcast: vi.fn(), push: vi.fn(async () => undefined) } } : {}) });

beforeEach(() => {
  vi.clearAllMocks();
  fakes.drafts.length = 0;
  fakes.posts.length = 0;
  fakes.sendSms.mockResolvedValue({ success: true, messageId: "MSG_INVENTED" });
  fakes.append.mockResolvedValue(undefined);
  fakes.teams.mockResolvedValue(TEAMS);
});

describe("what each person gets", () => {
  it("their first name ({name}), and Spanish when they speak Spanish and there is a Spanish text", () => {
    const group = { textEn: "Hi {name}, are you working tomorrow?", textEs: "Hola {name}, ¿trabajas mañana?" };
    expect(firstNameFor("Team Alba")).toBe("Alba");
    expect(firstNameFor("Dana Whitfield")).toBe("Dana");
    expect(textFor(group, { name: "Team Alba", language: "es" })).toBe("Hola Alba, ¿trabajas mañana?");
    expect(textFor(group, { name: "Theo Banks", language: "en" })).toBe("Hi Theo, are you working tomorrow?");
    expect(textFor({ ...group, textEs: null }, { name: "Team Alba", language: "es" })).toBe("Hi Alba, are you working tomorrow?");
  });
});

describe("reading the answers", () => {
  it("Yes, No or Other (anything unclear is Other, for a person to read)", () => {
    for (const yes of ["Yes", "yes!", "Yep", "ok", "Sí", "si claro", "Sí.", "👍", "Confirmed", "We're working"]) expect(classifyReply(yes)).toBe("yes");
    for (const no of ["No", "nope", "Can't tomorrow", "No puedo", "👎", "I'm off", "sick today"]) expect(classifyReply(no)).toBe("no");
    for (const other of ["What time?", "Maybe after 2", "", "Who is this?", "nothing planned"]) expect(classifyReply(other)).toBe("other");
  });
  it("the teammate's summary line: counts, other answers to read, and who didn't get it", () => {
    const counts = { yes: 5, no: 1, other: 0, failed: 0, unsure: 0 } as any;
    expect(summaryLine({ title: "Working tomorrow?", counts })).toBe('Everyone has answered "Working tomorrow?": 5 yes, 1 no.');
    expect(summaryLine({ title: "Working tomorrow?", counts: { ...counts, other: 2, failed: 1, unsure: 1 } }))
      .toBe('Everyone has answered "Working tomorrow?": 5 yes, 1 no, 2 other answers to read. Also 1 not sent, 1 delivery uncertain (see the card).');
  });
});

describe("a send's outcome", () => {
  it("Quo said no: failed (Retry offered). No answer or a dropped connection: unsure (never resent on its own)", () => {
    expect(sendOutcome("OpenPhone API returned 400: bad number")).toMatchObject({ ok: false });
    expect(sendOutcome("OpenPhone API returned 400: bad number")).not.toHaveProperty("unsure");
    expect(sendOutcome("OpenPhone credentials not configured")).not.toHaveProperty("unsure");
    expect(sendOutcome("fetch failed")).toMatchObject({ ok: false, unsure: true });
    expect(sendOutcome(undefined)).toMatchObject({ ok: false, unsure: true });
  });
  it("Quo server errors (500-504) and timeouts are 'Delivery uncertain', never 'Not sent' (owner-approved fix before release)", () => {
    for (const code of [500, 501, 502, 503, 504]) {
      const outcome = sendOutcome(`OpenPhone API returned ${code}: upstream error`);
      expect(outcome).toMatchObject({ ok: false, unsure: true });
      expect(!outcome.ok && outcome.error).toMatch(/^Delivery uncertain .* It may have arrived\.$/);
    }
    expect(sendOutcome("OpenPhone API returned 408: Request Timeout")).toMatchObject({ ok: false, unsure: true });
    for (const timeout of ["The operation was aborted due to timeout", "This operation was aborted", "fetch failed", "socket hang up", "ETIMEDOUT"]) {
      expect(sendOutcome(timeout)).toMatchObject({ ok: false, unsure: true });
    }
    // A clear refusal stays "Not sent" (bulk Retry may resend it): bad number, not allowed, and 429 after the limiter's own retries.
    for (const code of [400, 401, 403, 404, 422, 429]) {
      const outcome = sendOutcome(`OpenPhone API returned ${code}: refused`);
      expect(outcome).not.toHaveProperty("unsure");
      expect(!outcome.ok && outcome.error).toMatch(/^The text was not sent/);
    }
  });
});

describe("group_text (sends once the reply is posted when a person asked; otherwise a draft for Send)", () => {
  it("everyone with a cleaning that day: one row per team with a phone, Spanish where they speak it, the rest listed as not reachable", async () => {
    const { run } = await tools();
    const result = await run("group_text", { title: "Working tomorrow?", text: "Hi {name}, are you working tomorrow?", text_es: "Hola {name}, ¿trabajas mañana?", date: "2026-12-24" });
    expect(fakes.sendSms).not.toHaveBeenCalled();
    expect(fakes.drafts).toHaveLength(1);
    const draft = fakes.drafts[0];
    expect(draft).toMatchObject({ channel: "schedule", agent: "Grant", requestedBy: "Robin Vale", requestMessageId: 91, title: "Working tomorrow?" });
    expect(draft.people).toEqual([
      { phone: "+12025550111", name: "Team Alba", language: "es", included: true, sentAtMs: null, note: "2 cleanings" },
      { phone: "+12025550133", name: "Team Theo", language: "en", included: true, sentAtMs: null, note: "1 cleaning" }]);
    expect(draft.notReachable).toEqual(["Team Bruno (no phone saved)", "Team Gone (not an active team)"]);
    // The card goes under the teammate's reply (owner-approved 2026-12-23): no separate message while the turn runs.
    expect(fakes.posts).toHaveLength(0);
    expect(result.action).toMatchObject({ tool: "group_text", ok: true, summary: expect.stringContaining("Group text to 2 people") });
    expect(result.output).toMatchObject({ drafted: true, people: 2, unassignedCleanings: 1 });
  });
  it("named teams or all of them; asks when a name could be two; refuses past the limit", async () => {
    const { run } = await tools();
    await run("group_text", { title: "Holiday hours", text: "Hi {name}", teams: ["all"] });
    expect(fakes.drafts[0].people.map((person: any) => person.name)).toEqual(["Team Alba", "Team Ana", "Team Theo", "Team Dana"]);
    expect((await run("group_text", { title: "x", text: "Hi", teams: ["An"] })).action).toMatchObject({ ok: false, summary: expect.stringMatching(/could be Team Alba, Team Ana|could be Team Ana/) });
    expect((await run("group_text", { title: "x", text: "Hi" })).action).toMatchObject({ ok: false, summary: expect.stringMatching(/Say who gets it/) });
    expect(GROUP_TEXT_MAX_PEOPLE).toBe(300);
  });
  it("can't draft where there's no board to post the card", async () => {
    const { run } = await tools(false);
    expect((await run("group_text", { title: "x", text: "Hi", teams: ["all"] })).action).toMatchObject({ ok: false });
    expect(fakes.drafts).toHaveLength(0);
  });
  it("people already texted one by one this turn are on the card as already texted (not ticked, with the time), never texted twice", async () => {
    const { run } = await tools();
    await run("text_team", { team: "Alba", text: "Hi" });
    const result = await run("group_text", { title: "x", text: "Hi {name}", teams: ["all"] });
    expect(fakes.drafts[0].people.find((person: any) => person.name === "Team Alba")).toMatchObject({ included: false, sentAtMs: NOW, note: "Texted one by one at 10:00 AM" });
    expect(result.output).toMatchObject({ alreadyTexted: ["Team Alba"], people: 3 });
    expect(fakes.sendSms).toHaveBeenCalledTimes(1);
  });
  it("2 texted one by one, then group_text for the rest: one card with all 4, the 2 marked already texted, never texted twice", async () => {
    const { run } = await tools();
    await run("text_team", { team: "Alba", text: "Hola" });
    await run("text_team", { team: "Theo", text: "Hi" });
    // The teammate only names the ones still to text: the two already texted are added on their own.
    const result = await run("group_text", { title: "Working tomorrow?", text: "Hi {name}", teams: ["Dana", "Ana"] });
    const people = fakes.drafts[0].people;
    expect(people.map((person: any) => [person.name, person.included, person.sentAtMs])).toEqual([
      ["Team Dana", true, null], ["Team Ana", true, null], ["Team Alba", false, NOW], ["Team Theo", false, NOW]]);
    expect(people.find((person: any) => person.name === "Team Alba")).toMatchObject({ language: "es", phone: "+12025550111" });
    expect(result.output).toMatchObject({ people: 2, alreadyTexted: ["Team Alba", "Team Theo"], next: expect.stringContaining("goes out to 2 people as soon as your reply is posted") });
    expect(fakes.sendSms).toHaveBeenCalledTimes(2);
  });
  it("owner, 2026-12-28: the group text a person asked for starts sending once the reply is posted, sent by that person; no second press", async () => {
    const groupTexts = await import("./groupTexts");
    const first = await tools();
    await first.run("group_text", { title: "Saturday", text: "Hi {name}, can you work Saturday?", teams: ["all"] });
    await first.placeGroupTexts(640, { send: true });
    expect(groupTexts.setCardMessage).toHaveBeenCalledWith(expect.anything(), 77, 640);
    expect(groupTexts.sendGroupText).toHaveBeenCalledTimes(1);
    expect(groupTexts.sendGroupText).toHaveBeenCalledWith(expect.anything(), 77, "Robin Vale", sendDeps);
    expect(fakes.posts).toHaveLength(0);
  });
  it("stays a draft (Send on the card) when the turn failed, when a card or a teammate asked, and on a card's work", async () => {
    const groupTexts = await import("./groupTexts");
    const failed = await tools();
    await failed.run("group_text", { title: "x", text: "Hi", teams: ["all"] });
    await failed.placeGroupTexts(null, { send: true });
    expect(fakes.posts[0]).toMatchObject({ body: expect.stringContaining("Nothing is sent until someone presses Send") });
    for (const authorRole of ["agent", "system"]) {
      const card = await tools(true, { ...message, authorName: "Felix", authorRole });
      const drafted = await card.run("group_text", { title: "x", text: "Hi", teams: ["all"] });
      expect(drafted.output).toMatchObject({ next: expect.stringContaining("Nothing is sent yet") });
      expect(drafted.action).toMatchObject({ summary: expect.stringContaining("Drafted a group text") });
      await card.placeGroupTexts(640, { send: true });
    }
    const onCard = await tools();
    await onCard.run("group_text", { title: "x", text: "Hi", teams: ["all"] });
    await askFirstTools(onCard as any, "payment_recovery").placeGroupTexts!(640, { send: true });
    expect(groupTexts.sendGroupText).not.toHaveBeenCalled();
  });
  it("the card is the teammate's reply: placeGroupTexts links it; with no reply (failure note) it gets its own card message, as before", async () => {
    const groupTexts = await import("./groupTexts");
    const first = await tools();
    await first.run("group_text", { title: "x", text: "Hi", teams: ["all"] });
    expect(first.groupText()).toBe(77);
    await first.placeGroupTexts(640);
    expect(groupTexts.setCardMessage).toHaveBeenCalledWith(expect.anything(), 77, 640);
    expect(fakes.posts).toHaveLength(0);
    await first.placeGroupTexts(640); // only once
    expect(groupTexts.setCardMessage).toHaveBeenCalledTimes(1);
    const second = await tools();
    await second.run("group_text", { title: "x", text: "Hi", teams: ["all"] });
    await second.placeGroupTexts(null);
    expect(fakes.posts[0]).toMatchObject({ metadata: { groupText: { id: 77 } }, body: expect.stringContaining("Nothing is sent until someone presses Send") });
    expect(groupTexts.setCardMessage).toHaveBeenLastCalledWith(expect.anything(), 77, 501);
  });
  it("the reply carries the card, and a failed turn still places it (source check)", () => {
    const chat = read("server/maya/chat.ts");
    expect(chat).toContain("if (options.groupText) metadata.groupText = { id: options.groupText };");
    expect(chat.match(/groupText: tools\.groupText\?\.\(\) \?\? null/g)).toHaveLength(2);
    expect(chat.match(/await tools\.placeGroupTexts\?\.\(replyId, \{ send: true \}\);/g)).toHaveLength(2);
    expect(chat.match(/await tools\.placeGroupTexts\?\.\(null\);/g)).toHaveLength(2);
    expect(read("server/maya/followThrough.ts")).toContain("await base.placeGroupTexts?.(null);");
  });
  it("its working label", () => { expect(doingLabel("group_text", {})).toBe("drafting a group text"); });
  it("a card's work never sends one: askFirstTools drops the send", () => {
    expect(read("server/maya/followThrough.ts")).toContain("placeGroupTexts: (replyId: number | null) => tools.placeGroupTexts!(replyId)");
  });
});

describe("no limit on texting one by one (owner, 2026-12-28: \"i can only text 2\")", () => {
  it("texts every team asked, one by one, with no cap (and the same team again)", async () => {
    const { run } = await tools();
    for (const team of ["Alba", "Theo", "Dana", "Ana", "Alba"]) expect((await run("text_team", { team, text: `Hi, your jobs tomorrow` })).action).toMatchObject({ ok: true });
    expect(fakes.sendSms).toHaveBeenCalledTimes(5);
  });
  it("texts 3 or more customers one by one too", async () => {
    const { run } = await tools();
    for (const phone of ["202-555-0161", "202-555-0162", "202-555-0163", "202-555-0164"]) {
      expect((await run("text_customer", { phone, customerName: "Invented Person", text: "Your cleaning moved to 10 AM." })).action).toMatchObject({ ok: true });
    }
    expect(fakes.sendSms).toHaveBeenCalledTimes(4);
  });
  it("the tool descriptions: same message to many is a group text that goes out without asking; a personal message per person goes one by one", async () => {
    const { definitions } = await tools();
    const byName = Object.fromEntries(definitions.map((tool) => [tool.name, tool.description]));
    for (const name of ["text_team", "text_customer"]) {
      expect(byName[name]).not.toMatch(/3 or more/);
      expect(byName[name]).toMatch(/same message goes to several .* use group_text/);
      expect(byName[name]).toMatch(/one by one with this tool, as many/);
    }
    expect(byName.group_text).toContain("whenever the same message goes to several of them, however many");
    expect(byName.group_text).toContain("it goes out as soon as your reply is posted: don't ask for an OK first");
    expect(byName.group_text).toContain("On a card you picked up on your own, it stays a draft");
    expect(byName.group_text).not.toMatch(/doesn't send anything|3 or more/);
  });
  it("the caps are gone from the code", () => {
    const code = read("server/maya/tools.ts");
    expect(code).not.toContain("customersTextedThisTurn.size >= 2");
    expect(code).not.toContain("textedThisTurn.size >= 2");
  });
});

describe("the card", () => {
  it("finds its group text in the message, and nothing on other messages", () => {
    expect(groupTextIdFromMetadata(JSON.stringify({ groupText: { id: 12 } }))).toBe(12);
    for (const value of [null, "", "{", JSON.stringify({ agentTimers: [] }), JSON.stringify({ groupText: { id: "12" } }), JSON.stringify({ groupText: { id: -1 } })]) {
      expect(groupTextIdFromMetadata(value)).toBeNull();
    }
  });
  it("each person's label", () => {
    const base = { id: 1, name: "Team Alba", language: "es", included: true, note: null, status: "sent", error: null, sentAtMs: NOW, reply: null, reminder: null };
    expect(personStatus(base, true).text).toBe("Will get it");
    expect(personStatus({ ...base, included: false, status: "waiting", sentAtMs: null }, true).text).toBe("Left out");
    expect(personStatus({ ...base, included: false, status: "skipped", sentAtMs: null }, false).text).not.toBe("Already texted ✓");
    // Texted one by one before the card (owner-approved 2026-12-23): already texted, in the draft and after Send; their answer shows.
    expect(personStatus({ ...base, included: false }, true)).toEqual({ className: "sent", text: "Already texted ✓" });
    expect(personStatus({ ...base, included: false }, false).text).toBe("Already texted ✓");
    expect(personStatus({ ...base, included: false, reply: { kind: "no", text: "No", at: NOW } }, false)).toEqual({ className: "no", text: "No" });
    expect(personStatus(base, false).text).toBe("Sent · no answer yet");
    expect(personStatus({ ...base, reminder: "sent" }, false).text).toBe("Reminded · no answer yet");
    expect(personStatus({ ...base, reply: { kind: "yes", text: "Sí", at: NOW } }, false)).toEqual({ className: "yes", text: "Yes" });
    expect(personStatus({ ...base, status: "unsure" }, false).text).toBe("Delivery uncertain");
    expect(personStatus({ ...base, status: "failed" }, false).text).toBe("Not sent");
  });
  it("is shown under the teammate's message, and its styles stay inside the card", () => {
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    expect(page).toContain("groupTextIdFromMetadata(metadata)");
    expect(page).toContain("{groupTextId && <GroupTextCard id={groupTextId} />}");
    const raw = read("client/src/baseboard/group-text-card.css").replace(/\/\*[\s\S]*?\*\//g, "");
    // Animations are named bb-gt-… so they can't clash with the page's own.
    for (const name of raw.match(/@keyframes\s+[\w-]+/g) ?? []) expect(name.replace(/@keyframes\s+/, "")).toMatch(/^bb-gt-/);
    const css = raw.replace(/@keyframes\s+[\w-]+\s*\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g, "");
    for (const rule of css.split("}").map((part) => part.split("{")[0]!.trim()).filter((selector) => selector && !selector.startsWith("@"))) {
      for (const selector of rule.split(",")) expect(selector.trim().startsWith(".bb-group-text")).toBe(true);
    }
  });
  it("Delivery uncertain: Retry on that person first shows a warning; only its 'Send again anyway' button confirms. Bulk Retry counts only 'Not sent'", () => {
    const card = read("client/src/baseboard/GroupTextCard.tsx");
    expect(card).toContain('person.status === "unsure" ? setConfirmRetry(person.id)');
    expect(card).toContain("may already have arrived. Retrying could text them twice.");
    expect(card.match(/confirmUncertain: true/g)).toHaveLength(1);
    expect(card.indexOf("confirmUncertain: true")).toBeGreaterThan(card.indexOf("Retrying could text them twice"));
    expect(card).toContain("{c.failed > 0 && <button type=\"button\" className=\"bb-gt-btn\" disabled={busy} onClick={() => retry.mutate({ id }, handle)}>{`Retry the ${c.failed} not sent`}");
  });
  it("an interrupted send shows Paused with Resume and Stop; nothing more goes out until Resume", () => {
    const card = read("client/src/baseboard/GroupTextCard.tsx");
    expect(card).toContain('data.status === "paused" ? { className: "stopped", text: "Paused · interrupted" }');
    expect(card).toContain("resume.mutate({ id }, handle)");
    expect(card).toContain("Nothing more goes out until someone presses Resume.");
    const routerFile = read("server/groupTextRouter.ts");
    expect(routerFile).toContain("resume: opsChatProcedure");
    expect(routerFile).toContain("confirmUncertain: input.confirmUncertain === true");
  });
  it("the new look (owner, 2026-12-28: \"Build this design\"): the first 8 of a long list, filters from the number tiles, Minimize, less motion when asked", () => {
    const people = Array.from({ length: 12 }, (_, index) => ({ id: index + 1, name: `Invented Person ${index}`, language: "en", included: true, note: null,
      status: "sent", error: null, sentAtMs: NOW, reminder: null, reply: index % 3 === 0 ? { kind: "yes" as const, text: "Yes", at: NOW } : index === 4 ? { kind: "no" as const, text: "No", at: NOW } : null }));
    expect(filterPeople(people, "yes").map((person) => person.id)).toEqual([1, 4, 7, 10]);
    expect(filterPeople(people, "no").map((person) => person.id)).toEqual([5]);
    expect(filterPeople(people, "none")).toHaveLength(7);
    expect(filterPeople(people, "all")).toHaveLength(12);
    expect(FIRST_PEOPLE_SHOWN).toBe(8);
    expect(initialsOf("Team Alba")).toBe("AL");
    expect(initialsOf("Dana Whitfield")).toBe("DW");
    expect(avatarColor("Dana Whitfield")).toBe(avatarColor("Dana Whitfield"));
    const card = read("client/src/baseboard/GroupTextCard.tsx");
    expect(card).toContain("`Show all ${people.length} people`");
    expect(card).toContain('{isFolded ? "Open" : "Minimize"}');
    expect(card).toContain("Each person sees their own first name");
    const css = read("client/src/baseboard/group-text-card.css");
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
    expect(css).toContain(".bb-group-text .bb-gt-row { display: grid; grid-template-columns: 24px 36px minmax(0, 1fr) 40px 182px;");
  });
});

describe("the two new tables (owner-approved schema change)", () => {
  const manifest = JSON.parse(read("server/versioned-migrations/manifest.json")).migrations as any[];
  for (const [id, table] of [["0092_create_group_texts", "group_texts"], ["0093_create_group_text_recipients", "group_text_recipients"]] as const) {
    it(`${id}: a new table only, re-runnable, recorded in the manifest with its checksum`, () => {
      const file = read(`server/versioned-migrations/${id}.sql`);
      const body = file.replace(/--.*$/gm, "");
      expect(body).toMatch(new RegExp(`CREATE TABLE IF NOT EXISTS \`?${table}\`?`));
      expect(body).not.toMatch(/\b(DROP|ALTER|DELETE|UPDATE|INSERT|TRUNCATE|RENAME)\b/i);
      const entry = manifest.find((one) => one.id === id);
      expect(entry).toBeTruthy();
      expect(entry.sha256).toBe(createHash("sha256").update(file).digest("hex"));
      const post = JSON.parse(read(`server/versioned-migrations/${id}.postconditions.json`));
      expect(JSON.stringify(post)).toContain(table);
    });
  }
  it("one row per person per group text (the database refuses a second)", () => {
    expect(read("server/versioned-migrations/0093_create_group_text_recipients.sql")).toMatch(/UNIQUE KEY `?uq_gtr_group_phone`? \(`?groupTextId`?, `?phone`?\)/);
  });
  it("0092 and 0093 come right after 0091, in order", () => {
    const at = (id: string) => manifest.findIndex((one) => one.id === id);
    expect(at("0092_create_group_texts")).toBe(at("0091_create_board_agent_lines") + 1);
    expect(at("0093_create_group_text_recipients")).toBe(at("0092_create_group_texts") + 1);
  });
});

describe("the every-minute check", () => {
  it("runs inside the existing every-minute job, after the follow-through check, in its own try", () => {
    const cron = read("server/internalCron.ts");
    const block = cron.slice(cron.indexOf('cron.schedule("15 * * * * *"'));
    expect(block.indexOf("resumeGroupTextsLive")).toBeGreaterThan(0);
    expect(block.indexOf("resumeGroupTextsLive")).toBeGreaterThan(block.indexOf("follow"));
    expect(cron.match(/resumeGroupTextsLive/g)!.length).toBeGreaterThanOrEqual(1);
  });
  it("Instinct's cleaner texts and single team texts aren't touched by group texts", () => {
    expect(read("server/groupTexts.ts")).not.toMatch(/instinct/i);
    expect(read("server/groupTextLive.ts")).not.toMatch(/instinct/i);
  });
});
