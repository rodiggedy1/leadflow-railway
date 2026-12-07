// Team notice for approved cleaning instructions (owner-approved 2026-11-29): the approved templates, the translation
// rules, and the unified card's team-message block and states. The real component rendered offline (fake tRPC, no
// network, invented data). Sending is covered by the local-database test and the browser run.
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { teamNoticeDraft, teamNoticeSmsText, teamInstructionsFor } from "../shared/claudeBookingActions";
import { definitelyNotSent } from "./instinct/bookingTeamNotice";
(globalThis as any).React = React;

let current: any = null;
vi.mock("@tanstack/react-query", () => ({ useQuery: (options: { enabled: boolean }) => options.enabled ? { data: current, isLoading: false, isError: false, isFetching: false } : { data: undefined, isLoading: false, isError: false } }));
vi.mock("@/lib/trpc", () => {
  const mutation = () => ({ useMutation: () => ({ mutateAsync: async () => ({}) }) });
  return { trpc: {
    useUtils: () => ({ claudeCustomerTasks: { invalidate: async () => {} }, client: {} }),
    claudeCustomerTasks: {
      bookingActionVersions: { useQuery: () => ({ data: current ? { "9": "v1" } : {}, isLoading: false, isError: false }) },
      bookingActionVisits: { useQuery: () => ({ data: [], isLoading: false }) },
      setupBookingAction: mutation(), editBookingAction: mutation(), dismissBookingAction: mutation(), executeBookingAction: mutation(), verifyBookingAction: mutation(),
      beginBookingConfirmation: mutation(), finishBookingConfirmation: mutation(), retryTeamNotice: mutation(), markTeamNotice: mutation(),
    },
    bookings: { teams: { useQuery: () => ({ data: [], isLoading: false, isError: false }) } },
    leads: { sendMessage: mutation() },
  } };
});

const INSTRUCTIONS = "Please use the side door.";
const request = (extra: any = {}) => ({ type: "update_instructions", visitDate: "2026-12-04", jobId: null, newDate: null, newTime: null, evidenceQuote: "x", scope: "visit",
  instructions: INSTRUCTIONS, teamId: null, teamName: null, teamTranslations: { source: INSTRUCTIONS, es: "Por favor usen la puerta lateral.", pt: "Por favor usem a porta lateral." }, ...extra });

describe("approved templates (fixed words, the same on the card and the server)", () => {
  it("English, Spanish and Portuguese, with the cleaner-portal link added when sent", () => {
    const at = { customerName: "Fiona Lane", date: "2026-12-04", time: "09:00" };
    expect(teamNoticeDraft({ ...at, request: request(), language: "en" }).text).toBe("Maids in Black: new instructions from Fiona for Fri, Dec 4 at 9:00 AM: Please use the side door.");
    expect(teamNoticeDraft({ ...at, request: request(), language: "es" }).text).toBe("Maids in Black: nuevas instrucciones de Fiona para el vie 4 dic a las 9:00 AM: Por favor usen la puerta lateral.");
    expect(teamNoticeDraft({ ...at, request: request(), language: "pt" }).text).toBe("Maids in Black: novas instruções de Fiona para sex, 4 dez às 9:00: Por favor usem a porta lateral.");
    expect(teamNoticeDraft({ ...at, customerName: null, request: request(), language: "es" }).text).toContain("nuevas instrucciones del cliente para");
    expect(teamNoticeSmsText("Hola", "es", "https://portal.example.invalid/x")).toBe("Hola\nDetalles: https://portal.example.invalid/x");
    expect(teamNoticeSmsText("Olá", "pt", "L")).toBe("Olá\nDetalhes: L"); expect(teamNoticeSmsText("Hi", "en", null)).toBe("Hi");
  });
  it("a translation is used only for the instructions it was made for; a staff edit only for its instructions and language", () => {
    expect(teamInstructionsFor(request(), "es")).toEqual({ text: "Por favor usen la puerta lateral.", translation: "translated" });
    expect(teamInstructionsFor(request({ instructions: "Use the back door." }), "es")).toEqual({ text: "Use the back door.", translation: "outdated" });
    expect(teamInstructionsFor(request({ teamTranslations: null }), "pt")).toEqual({ text: INSTRUCTIONS, translation: "missing" });
    const edit = { text: "Usen la puerta lateral, gracias.", instructions: INSTRUCTIONS, language: "es" };
    const at = { customerName: "Fiona", date: "2026-12-04", time: "09:00" };
    expect(teamNoticeDraft({ ...at, request: request({ teamMessage: edit }), language: "es" })).toMatchObject({ text: edit.text, edited: true });
    expect(teamNoticeDraft({ ...at, request: request({ teamMessage: edit, instructions: "Use the back door." }), language: "es" })).toMatchObject({ edited: false, editReset: true, translation: "outdated" });
    expect(teamNoticeDraft({ ...at, request: request({ teamMessage: edit }), language: "en" })).toMatchObject({ edited: false, editReset: true });
  });
  it("only a definite answer from the text service counts as not sent; anything else may have been sent", () => {
    expect(definitelyNotSent("OpenPhone credentials not configured")).toBe(true);
    expect(definitelyNotSent("OpenPhone API returned 400: invalid number")).toBe(true);
    for (const error of ["socket hang up", "fetch failed", "Unexpected end of JSON input"]) expect(definitelyNotSent(error)).toBe(false);
  });
  it("private to staff: never the customer-visible booking messages, never the customer conversation; the booking-change module never sends", () => {
    const notice = readFileSync("server/instinct/bookingTeamNotice.ts", "utf8"), module = readFileSync("server/instinct/claudeBookingActions.ts", "utf8");
    for (const source of [notice, module]) expect(source).not.toMatch(/leadflowBookingMessages|leadflow_booking_messages|leads\.sendMessage|customerPhone: send|to: task/);
    expect(module).not.toMatch(/sendSms|openphone/i);
    expect(notice).toContain('(await import("../openphone")).sendSms'); // the existing text-sending function
    expect(notice).toContain("getOrCreateCleanerMagicLink"); // the existing cleaner-portal link
  });
});

const task: any = { id: 9, sessionId: 4, customerPhone: "+13025550147", customerName: "Fiona Lane", status: "claimed", sourceText: INSTRUCTIONS,
  title: "Instructions", items: [{ id: "item-1", title: "Instructions", evidenceQuote: INSTRUCTIONS, completedBy: null, completedAt: null }], activity: [] };
const visit = { jobId: 601, bookingId: 77, publicBookingNumber: "B-10432", date: "2026-12-04", time: "09:00", arrivalWindow: null, serviceName: "Standard cleaning",
  address: "123 Test St", teamName: "Equipo Uno", recurrence: "weekly", canonicalVisit: false, continuation: true };
const recipient = { teamId: 5, teamName: "Equipo Uno", cleanerProfileId: 31, phoneLast4: "0901", language: "es", problem: null };
const proposed = (rec: any = {}, assess: any = {}) => ({ enabled: true, visits: [visit], record: { version: 1, taskId: 9, source: "claude", itemId: "item-1", revision: 1, status: "proposed",
  execution: null, verification: null, confirmation: null, history: [{ action: "proposed", actor: null, at: 1, note: null }], request: request(), ...rec },
  assessment: { executable: true, manualReasons: [], warnings: [], visit, paymentStatus: "captured", effectiveNewTime: null, requiresAvailabilityConfirmation: false,
    change: { scope: "visit", recurring: true, laterVisitCount: 0, nextVisit: null, team: null, currentTeamName: "Equipo Uno" }, teamRecipient: recipient, ...assess } });
let Panel: any;
const render = async (data: any) => { Panel ??= (await import("../client/src/components/ClaudeBookingChangePanel")).ClaudeBookingChangePanel; current = data;
  return renderToStaticMarkup(React.createElement(Panel, { task, manual: null })).replace(/<!-- -->/g, ""); };

describe("the unified card", () => {
  it("before approval: the prepared team message, editable, in the team's language, with the recipient; one approve button", async () => {
    const html = await render(proposed());
    expect(html).toContain("Team message");
    expect(html).toContain('aria-label="Message to the team"');
    expect(html).toContain(">Maids in Black: nuevas instrucciones de Fiona para el vie 4 dic a las 9:00 AM: Por favor usen la puerta lateral.</textarea>");
    expect(html).toContain("To Equipo Uno · Spanish · phone ending 0901 · portal link added when sent");
    expect(html).toContain("Translated by Claude from the instructions.");
    // Task popup layout (owner, 2026-12-07): the short list says the team will be texted; the message itself stays on the
    // card behind Edit (same field, same auto-save), and the one approve button is in the footer.
    expect(html.replace(/<svg[\s\S]*?<\/svg>/g, "")).toContain("<dt>Team text</dt><dd><span>Sent to Equipo Uno when approved</span></dd>");
    expect(html).toContain('<div class="tp-actions"><button type="button" class="cct-primary">Approve instructions &amp; notify team</button></div>');
    expect(html.match(/<button type="button" class="cct-primary"/g)).toHaveLength(1);
    expect(html).not.toMatch(/Send to team|Send again/); // no separate send button
  });
  it("edited instructions: the outdated translation is not used; no phone: says so and approves the instructions only", async () => {
    const outdated = await render(proposed({ request: request({ instructions: "Use the back door." }) }));
    expect(outdated).toContain(">Maids in Black: nuevas instrucciones de Fiona para el vie 4 dic a las 9:00 AM: Use the back door.</textarea>");
    expect(outdated).toContain("The instructions changed, so the earlier translation is not used.");
    const noPhone = await render(proposed({}, { teamRecipient: { ...recipient, phoneLast4: null, problem: "Equipo Uno has no phone number on file, so they can't be texted." } }));
    expect(noPhone).toContain("Equipo Uno has no phone number on file, so they can&#x27;t be texted. Approving saves the instructions only.");
    expect(noPhone).not.toContain("Message to the team");
    expect(noPhone).toMatch(/>Approve instructions<\/button>/);
  });
  const after = (status: string, notice: any = {}, extra: any = {}) => ({ enabled: true, visits: [], assessment: null, record: { ...proposed().record, status,
    execution: { by: { id: "11", name: "Ana" }, at: 1, bookingId: 77, jobId: 601, publicBookingNumber: "B-10432", canonicalVisit: false, previous: { date: "2026-12-04", time: "09:00" },
      expected: { date: "2026-12-04", time: "09:00", arrivalWindow: null, cancelled: false }, availabilityConfirmed: false, lateRescheduleWarning: false,
      change: { kind: "update_instructions", scope: "visit", wholeBooking: false, changedJobIds: [601], instructions: INSTRUCTIONS, team: null,
        original: { teamId: 5, teamName: "Equipo Uno", notesSha: "x" }, continuation: null, protectedJobIds: [], protectedFingerprint: "f" } },
    verification: { outcome: "verified", method: "direct_readback", explanation: "ok", checkedAt: 2, attempts: 1 },
    confirmation: { text: "Hi Fiona, thank you!", status: "ready", by: null, at: null },
    teamNotice: { status: "sent", jobId: 601, teamId: 5, teamName: "Equipo Uno", cleanerProfileId: 31, phoneLast4: "0901", language: "es", text: "Hola", linkIncluded: true,
      messageId: "M1", error: null, attempts: 1, approvedBy: { id: "11", name: "Ana" }, approvedAt: 1, by: { id: "11", name: "Ana" }, at: 2, ...notice }, ...extra } });
  it("after approval: instructions saved, team text sent / failed / uncertain / not sent are clearly different; never 'acknowledged'", async () => {
    const sent = await render(after("verified"));
    expect(sent).toContain('<p class="tp-callout-text">Instructions updated · Verified · approved by Ana</p>');
    expect(sent).toContain("Text sent to Equipo Uno · phone ending 0901"); expect(sent).toContain("Customer confirmation");
    const failed = await render(after("verified", { status: "failed", error: "OpenPhone API returned 402: no credits" }));
    expect(failed).toContain("Team text not sent: the text service refused it (error 402)."); expect(failed).not.toContain("no credits"); expect(failed).toContain("Send again");
    const uncertain = await render(after("verified", { status: "uncertain", error: "socket hang up" }));
    expect(uncertain).toContain("The text to Equipo Uno may have been sent. Check with the team before choosing.");
    expect(uncertain).toContain("It was not sent"); expect(uncertain).toContain("It was sent"); expect(uncertain).not.toContain("Send again");
    const notSent = await render(after("verified", { status: "not_sent", text: null, cleanerProfileId: null, phoneLast4: null, error: "Equipo Uno has no phone number on file, so they can't be texted." }));
    expect(notSent).toContain("Team not texted: Equipo Uno has no phone number on file, so they can&#x27;t be texted. Contact the team directly."); expect(notSent).not.toContain("Send again");
    const waiting = await render(after("verification_failed", { status: "pending", at: null, by: null }, { verification: { outcome: "not_verified", method: "direct_readback", explanation: "Not verified.", checkedAt: 2, attempts: 1 } }));
    expect(waiting).toContain("The team text is sent once the instructions are verified."); expect(waiting).toContain("Check again");
    const done = await render(after("closed", {}, { confirmation: { text: "x", status: "sent", by: { id: "11", name: "Ana" }, at: 3 } }));
    expect(done).toContain("Instructions updated · Verified · Team text sent · Confirmation sent");
    const doneFailed = await render(after("closed", { status: "failed", error: "OpenPhone API returned 402: no credits" }, { confirmation: { text: "x", status: "skipped", by: null, at: 3 } }));
    expect(doneFailed).toContain("Instructions updated · Verified · Team text not sent · No confirmation needed"); expect(doneFailed).toContain("Send again");
    for (const html of [sent, failed, uncertain, notSent, done]) expect(html).not.toMatch(/acknowledg|confirmed by the team|team (has )?(read|received)/i);
  });
});
