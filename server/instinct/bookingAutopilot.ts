/**
 * Autonomous booking actions (owner-approved 2026-11-29). When the master switch and the action's own switch are on
 * (Settings → General → AI booking actions; all off by default), LeadFlow AI handles Claude's booking-change proposal
 * by itself with the EXISTING steps, in the existing order, recorded in the existing history as "LeadFlow AI":
 *   checks (the same as for staff approval) → execute → verify → text the team (instructions) → confirm with the
 *   customer. A fully completed one is marked done by the AI (owner, 2026-12-23; before that it stayed open for review),
 *   unless a warning (possible fee, schedule conflict, money on a cancelled booking) keeps it under Open for staff.
 * It stops at the first problem and leaves the task open (unclaimed) on the existing card, listing what it did and what
 * staff still need to do. Possible fees, and a conflict for the customer's preferred team, are flagged for staff; nothing is ever charged.
 * Launch27 bookings and team changes always stay with staff. No extra AI call is made.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { cleanerProfiles, leadflowJobs, schedulingTeams, teamAvailabilityCheckins, teamDayConfig, teamDayUnavailability } from "../../drizzle/schema";
import {
  AUTOPILOT_MASTER_SETTING, LEADFLOW_AI_ACTOR, autopilotSettingDefault, autopilotSettingFor, extrasWords, formatArrivalWindow, formatBookingDate, formatBookingTime, teamNoticeDraft,
  TEAM_TEXT_NOT_TODAY_NOTE, type Autopilot, type BookingActionAssessment, type BookingActionRecord,
} from "../../shared/claudeBookingActions";
import type { CustomerTask } from "../../shared/claudeCustomerTasks";
import type { BookingActionDb } from "./claudeBookingActions";
import { definitelyNotSent, sendTeamNotice, type TeamNoticeDeps } from "./bookingTeamNotice";
import { isStaffWarning, settleChangeCard, UNTOLD_FAILED_LINE, UNTOLD_LINE } from "./changeParts";
import { SCHEDULE_NOTICE } from "../bookingVisitChangeService";

type Send = (input: { to: string; content: string; fromNumberId?: string }) => Promise<{ success: boolean; messageId?: string; error?: string }>;
export interface AutopilotDeps extends Partial<TeamNoticeDeps> {
  readSetting?(key: string): Promise<string>;
  sendSms?: Send;
  /** false: no confirmation text to the customer (Maya, unless the team asked her to text them; owner 2026-12-19).
   * Left out (Instinct): the confirmation is sent as before. */
  textCustomer?: boolean;
  /** The name the customer confirmation shows under in the conversation (default LeadFlow AI; Maya's own: "Maya"). */
  senderName?: string;
  /** Who marks the task done when the change is fully finished (default LeadFlow AI, i.e. Instinct; Maya's own when she ran it). */
  closer?: { id: string; name: string };
  /** A board teammate switching a team because a person asked it to (owner-approved 2026-12-25, "Approve team plan"). Instinct
   * never sets this, so a team change from a customer's text stays on the card for staff, as before. */
  teamChangeAskedByPerson?: boolean;
  /** A coworker asked for this change in the chat: they see the notes in the answer and chose whether the customer is texted,
   * so a short gap and "not texted" are no steps for them (./changeParts flagLines). */
  askedByPerson?: boolean;
  /** An AI teammate made this change from a card and the customer's own words asking for it were found (./customerAsked;
   * owner, 2026-12-30: "keep leadflow's standard confirmation for a change the customer asks for"). */
  askedByCustomer?: { pickedDate: boolean };
  /** They asked by email: the confirmation goes in that same conversation instead of a text. */
  confirmByEmail?(text: string): Promise<{ ok: boolean; error?: string }>;
}
export type AutopilotResult = "off" | Autopilot["outcome"];
export { isStaffWarning };
type SmsTask = Extract<CustomerTask, { sessionId: number }>;
const AI = LEADFLOW_AI_ACTOR;
const rowsOf = (result: unknown): Array<Record<string, any>> => {
  const first = Array.isArray(result) ? result[0] : result;
  return Array.isArray(first) ? first as Array<Record<string, any>> : [];
};
/** An email that ended like this may still have gone out. */
const UNCLEAR_EMAIL = /time[ds]?[ -]?out|abort|network|socket|ECONN|fetch failed|EAI_AGAIN|\b50[0-9]\b|backend error/i;
/** Not a saved switch: the key a teammate's team switch is read under (its readSetting answers "true", like every change it
 * was asked for). */
const TEAMMATE_TEAM_CHANGE = "teammateTeamChangeAskedByPerson";
const messageOf = (error: unknown) => (error instanceof Error ? error.message : "unknown error").slice(0, 200);
const when = (date: string, time: string | null, window: { start: string; end: string } | null = null) =>
  `${formatBookingDate(date)}${window ? `, ${formatArrivalWindow(window)} window` : time ? ` at ${formatBookingTime(time)}` : ""}`;

/** Run once for a task's booking change. Returns "off" when it is not switched on (or not Claude's untouched proposal). */
/** Several changes from one text (owner, 2026-12-02): the run stops before its texts (`reached`), waits until the other
 * changes from that text are made (`release`), then sends them with the cleanings' final dates and times. */
export interface NoticeHold { reached: () => void; release: Promise<void> }
export async function runBookingAutopilot(db: BookingActionDb, taskId: number, deps: AutopilotDeps = {},
  hold: NoticeHold | null = null): Promise<AutopilotResult> {
  const actions = await import("./claudeBookingActions");
  // A switch that was never saved reads as its default: off, except book again by text (on, owner 2026-12-01).
  const read = deps.readSetting ?? (async (key: string) => (await import("../settingsRouter")).getSetting(key, autopilotSettingDefault(key)));
  const on = async (key: string) => (await read(key)).trim() === "true";
  const view = await actions.getBookingActionView(db, taskId);
  if (!view) return "off";
  const { record, assessment } = view;
  // One appointment: the reschedule switch. The recurring schedule ("this and future"): its own switch (owner, 2026-11-30).
  const setting = autopilotSettingFor(record.request)
    ?? (deps.teamChangeAskedByPerson && record.request.type === "reassign_team" && record.request.teamId ? TEAMMATE_TEAM_CHANGE : undefined);
  if (!setting || !await on(AUTOPILOT_MASTER_SETTING) || !await on(setting)) return "off";
  // Only Claude's own proposal, untouched by staff, and only once.
  if (record.source !== "claude" || record.status !== "proposed" || record.revision !== 1 || record.autopilot) return "off";
  const task = await actions.readBookingTask(db, taskId);
  const finish = async (outcome: Autopilot["outcome"], done: string[], remaining: string[], completedAt: number | null = null) => {
    try { await actions.saveAutopilot(db, taskId, { outcome, at: Date.now(), done, remaining, completedAt }, AI); }
    catch (error) { console.error("[BookingAutopilot] summary not saved:", messageOf(error)); }
    return outcome;
  };

  // 1. The same checks as for staff approval, plus: native booking, exactly one appointment, a clear request, latest message.
  const reasons: string[] = [];
  // Texts, and (owner-approved 2026-12-03) Madison's calls with the caller's own number. Email and staff calls: never.
  if ("email" in task || ("call" in task ? !actions.isCustomerCallTask(task) : typeof task.sessionId !== "number")) return "off";
  const bookAgain = record.request.type === "book_again";
  // No separate booking-system check (owner, 2026-12-01): the checks below only ever find the customer's LeadFlow
  // appointment on that date, so the change goes ahead whenever that LeadFlow appointment is found.
  if (!assessment || !assessment.executable || !(bookAgain ? assessment.bookAgain : assessment.visit)) reasons.push(...(assessment?.manualReasons.length ? assessment.manualReasons : ["LeadFlow couldn't match exactly one appointment."]));
  // No new time: the visit keeps its current time (or its arrival window). A short gap to the next cleaning is noted, not a
  // stop (owner, 2026-12-01): the customer's request goes ahead.
  // A later text from the customer no longer stops the change (owner, 2026-12-01).
  if (reasons.length) return finish("not_run", [], Array.from(new Set(reasons)));

  // 2. Execute (exactly once, the existing function), as LeadFlow AI, without claiming the task. Book again: the booking copied.
  const visit = bookAgain ? { jobId: assessment!.bookAgain!.sourceBookingId } : assessment!.visit!;
  // The same name staff see on the card (owner, 2026-12-01: the booking's name when the conversation has none).
  const teamNotice = record.request.type === "update_instructions"
    ? approvedTeamNotice(record, assessment!, (await (await import("./customerNameFromBooking")).withBookingName(db, task)).customerName) : undefined;
  let executed: BookingActionRecord;
  try {
    const result = await actions.executeBookingAction(db, taskId, { revision: record.revision, jobId: visit.jobId, availabilityConfirmed: true,
      ...(teamNotice ? { teamNotice } : {}) }, AI, { claimTask: false });
    if (!result.executedNow) return "off"; // staff handled it meanwhile
    executed = result.record;
  } catch (error) {
    return finish("open", [], [`The change could not be made (${messageOf(error)}). Review it and approve it on the card.`]);
  }
  const done = [changeLine(executed)];

  // 3. Verify the stored result (the existing check). Nothing else happens unless it is verified.
  let current = executed;
  try { current = await actions.verifyBookingAction(db, taskId, AI); } catch { /* shown as not verified */ }
  // Book again is finished once verified (its confirmation is the usual booking text): "closed" is its verified state.
  if (current.status !== "verified" && !(bookAgain && current.status === "closed" && current.verification?.outcome === "verified")) return finish("open", done, [`Not verified${current.verification ? `: ${current.verification.explanation}` : ""}. Use Check again on the card before confirming with the customer.`]);
  done.push(`Verified: ${current.verification!.explanation}`);
  const remaining: string[] = [];
  // Flags for staff (nothing is charged): possible fees, and known conflicts from the existing scheduling information.
  // Notes for staff, never a stop and never "partly handled" (owner, 2026-12-01): late fee, short gap, money, no time given.
  // No fee question when the change came from us (owner-approved 2026-12-30): it is noted instead.
  for (const warning of assessment!.warnings) if (/^Within 24 hours/.test(warning)) {
    const ours = await (await import("./changeFlags")).ourDoing(db, current);
    done.push(ours ? `Note: No late fee: ${ours}` : `Fee check: ${warning}`);
  }
  // A short gap is only a note when the customer picked that date themselves (owner, 2026-12-30); otherwise the card asks.
  const picked = assessment!.warnings.some(warning => warning.startsWith("Short gap:")) && !deps.askedByPerson
    && (deps.askedByCustomer ? deps.askedByCustomer.pickedDate : deps.senderName ? false : await (await import("./customerAsked")).pickedTheDate(db, task as never, record.request).catch(() => false));
  const shortGap = (warning: string) => deps.askedByPerson ? warning.replace(/^Short gap:/, "Short gap, told to the person who asked:")
    : picked ? warning.replace(/^Short gap:/, "Short gap, on the date the customer picked:").replace(/ Ask the customer whether to keep it or adjust the schedule\.$/, "") : warning;
  for (const warning of assessment!.warnings) if (/^(Short gap|The customer didn't state a time|The customer asked for)/.test(warning)) done.push(`Note: ${shortGap(warning)}`);
  // Skipped, but no next visit was added (the customer may have two schedules; owner, 2026-12-29).
  for (const warning of assessment!.warnings) if (SCHEDULE_NOTICE.test(warning)) done.push(`Note: ${warning}`);
  // Money on a cancelled or skipped booking is left as it is (owner, 2026-12-01): noted, and the task is still handled.
  for (const warning of assessment!.warnings) if (/^Money on this booking/.test(warning)) done.push(warning);
  // Instructions for a cleaning on another day: saved for the team's portal, no team text (owner, 2026-12-02).
  for (const warning of assessment!.warnings) if (warning === TEAM_TEXT_NOT_TODAY_NOTE) done.push(warning);
  if (record.request.type === "reschedule_visit") {
    // Flagged for staff; the customer's reschedule itself goes ahead. A schedule change checks every moved appointment.
    done.push(...await conflictLines(db, current));
  }

  // Book again: nothing is charged. No team and no saved card are normal for a new booking (owner, 2026-12-01): they are
  // noted, and the task is still handled.
  if (bookAgain) {
    const made = current.execution!.bookAgain;
    if (made && !made.teamName) done.push(`On the schedule as Unassigned${made.teamNote ? ` (${made.teamNote.replace(/ The booking is Unassigned: choose a team\.$/, "")})` : ""}.`);
    if (made && !made.card) done.push("Booked without a saved card (none on file).");
  }

  // Several changes from one text: the texts go out once every change is made, naming the final dates and times.
  if (hold) {
    hold.reached();
    await hold.release;
    try { current = await actions.refreshTextsToFinalState(db, taskId) ?? current; }
    catch (error) { console.error("[BookingAutopilot] texts not brought up to date:", messageOf(error)); }
  }

  // 4. Text the team (instructions; the existing team notice).
  if (current.teamNotice?.status === "pending") {
    try { current = await sendTeamNotice(db, taskId, "auto", AI, deps); } catch { current = (await actions.getBookingActionView(db, taskId))?.record ?? current; }
  }
  noticeLines(current, done, remaining);

  // 5. Confirm with the customer (the existing confirmation steps; approved wording). Book again: the usual booking
  // confirmation text already goes to the customer when the booking is made (no second text).
  if (bookAgain) done.push("The customer gets the usual booking confirmation text.");
  else if (deps.textCustomer === false) done.push(`${deps.askedByPerson ? "The customer was not texted: the person who asked for this change didn't ask for a text." : UNTOLD_LINE} The confirmation can still be sent from the card.`);
  else {
    const confirmation = await confirmCustomer(db, taskId, current, task as CustomerTask & { customerPhone: string }, deps);
    if (confirmation.state === "sent") done.push(`${deps.confirmByEmail ? "Confirmation emailed to the customer" : "Confirmation sent to the customer"}: “${confirmation.text}”`);
    else if (confirmation.state === "failed" && deps.askedByCustomer) done.push(`${UNTOLD_FAILED_LINE} The change itself is made.`);
    else if (confirmation.state === "uncertain") remaining.push("The customer confirmation may have been sent: check the conversation, then record it on the card.");
    else remaining.push("The customer confirmation was not sent: send it from the card.");
  }

  // 6. Anything else the customer asked for stays on this same card as its open steps (owner-approved 2026-12-29: one request,
  // one card, one owner): the card stays open until every part is done.
  const outcome = await finish(remaining.length ? "open" : "resolved", done, remaining, remaining.length ? null : Date.now());
  // Fully done (owner, 2026-12-23: "approved and cards with warnings stay open"): the task is marked done by the AI, the same
  // as Mark done. A possible fee, a possible schedule conflict or money on a cancelled booking keeps it open for staff.
  // Several requests on the card: only once all of them are done (./changeParts).
  if (outcome === "resolved") await settleChangeCard(db, taskId, deps.closer ?? AI);
  return outcome;
}

/** The change's schedule conflicts, as the card's note lines. */
export async function conflictLines(db: BookingActionDb, record: BookingActionRecord): Promise<string[]> {
  const ids = record.execution!.series?.moved.map(move => move.jobId) ?? [record.execution!.jobId], conflicts: string[] = [], notes: string[] = [];
  for (const id of ids) {
    const found = await knownScheduleConflicts(db, id), list = found.length && await onPreferredTeam(db, id) ? conflicts : notes;
    for (const conflict of found) if (!list.includes(conflict)) list.push(conflict);
  }
  const lines = (list: string[], label: string) => [...list.slice(0, 5).map(conflict => `${label}: ${conflict}`),
    ...(list.length > 5 ? [`${label}: ${list.length - 5} more on later appointments. Check the Day Board.`] : [])];
  // Only a note, the card closes (owner, 2026-12-30: "i don't want to keep cards open causeof a team overlap", "unless it's a prferred team").
  return [...lines(conflicts, "Possible schedule conflict"), ...lines(notes, "Note")];
}
/** Is this cleaning with the team the customer asked to always have (../teams/teamPreferences)? */
export async function onPreferredTeam(db: BookingActionDb, jobId: number): Promise<boolean> {
  const [job] = await db.select({ teamId: leadflowJobs.teamId, bookingId: leadflowJobs.bookingId }).from(leadflowJobs).where(eq(leadflowJobs.id, jobId)).limit(1);
  if (!job?.teamId || !job.bookingId) return false;
  try { return (await (await import("../teams/teamPreferences")).readTeamPreferences(db as never, [job.bookingId])).get(job.bookingId)?.teamId === job.teamId; }
  catch { return false; }
}
/** How the text to the team went, as the card's lines. */
export function noticeLines(record: BookingActionRecord, done: string[], remaining: string[]): void {
  const notice = record.teamNotice;
  if (!notice) return;
  const team = notice.teamName ?? "the team";
  if (notice.status === "sent") done.push(`Texted ${team}${notice.phoneLast4 ? ` (phone ending ${notice.phoneLast4})` : ""}${notice.linkIncluded ? " with the cleaner portal link" : ""}.`);
  else if (notice.status === "sending" || notice.status === "uncertain") remaining.push(`The text to ${team} may have been sent: check with the team, then record it on the card.`);
  else remaining.push(`${team} was not texted: ${notice.error ?? "the text was not sent"} Contact the team or use Send again on the card.`);
}

/** What the card shows staff before they approve the same instructions (the server checks it again). */
function approvedTeamNotice(record: BookingActionRecord, assessment: BookingActionAssessment, customerName: string | null) {
  const recipient = assessment.teamRecipient, visit = assessment.visit;
  if (!recipient || recipient.problem || !visit) return { cleanerProfileId: null, text: null };
  return { cleanerProfileId: recipient.cleanerProfileId, text: teamNoticeDraft({ request: record.request, language: recipient.language, customerName, date: visit.date, time: visit.time }).text };
}
export function changeLine(record: BookingActionRecord): string {
  const execution = record.execution!, change = execution.change, before = when(execution.previous.date, execution.previous.time);
  if (record.request.type === "reschedule_visit" && execution.series) return `Changed the recurring schedule: ${before} → ${when(execution.expected.date!, execution.expected.time, execution.expected.arrivalWindow)}`
    + ` and every later appointment (${execution.series.moved.length} moved; ${execution.series.recurrence}, prices, team and instructions unchanged).`;
  if (record.request.type === "reschedule_visit") return `Rescheduled ${before} → ${when(execution.expected.date!, execution.expected.time, execution.expected.arrivalWindow)}${execution.expected.arrivalWindow ? " (arrival window kept)" : ""}.`;
  if (record.request.type === "cancel_visit") return `Cancelled the one-time cleaning on ${before}.`;
  if (record.request.type === "book_again" && execution.bookAgain) {
    const made = execution.bookAgain;
    return `Booked again: ${execution.publicBookingNumber}, a one-time cleaning on ${when(execution.expected.date!, execution.expected.time, execution.expected.arrivalWindow)}, copied from ${made.sourcePublicBookingNumber}`
      + ` · $${(made.priceCents / 100).toFixed(2)}${made.card ? ` · ${made.card.brand ?? "Card"} •••• ${made.card.last4} attached (nothing charged)` : ""} · ${made.teamName ?? "Unassigned"}.`;
  }
  if (change?.kind === "skip_visit") return `Skipped ${before}${change.continuation ? `; next cleaning ${when(change.continuation.date, change.continuation.time)} (regular schedule)` : ""}.`;
  if (change?.extras) return `Extras on ${before}${change.scope === "future" ? " and every later appointment" : ""}: ${extrasWords(change.extras.items)}; price $${(change.extras.beforeCents / 100).toFixed(2)} → $${(change.extras.afterCents / 100).toFixed(2)} (team told: “${change.instructions ?? ""}”).`;
  return `Added cleaning instructions to ${before}${change?.scope === "future" ? " and every later appointment" : ""}: “${change?.instructions ?? ""}”.`;
}


/** Known conflicts for the team on the new date, from the existing scheduling information only (read-only). */
export async function knownScheduleConflicts(db: BookingActionDb, jobId: number): Promise<string[]> {
  const [job] = await db.select({ id: leadflowJobs.id, teamId: leadflowJobs.teamId, teamName: leadflowJobs.teamName, jobDate: leadflowJobs.jobDate,
    serviceDateTime: leadflowJobs.serviceDateTime, bookingId: leadflowJobs.bookingId }).from(leadflowJobs).where(eq(leadflowJobs.id, jobId)).limit(1);
  if (!job?.teamId) return [];
  return teamConflictsOn(db, { teamId: job.teamId, teamName: job.teamName, date: job.jobDate, serviceDateTime: job.serviceDateTime, leadflowTeam: job.bookingId !== null, jobId: job.id });
}
/** The same checks for a team on a day, for an appointment that exists (jobId) or is about to be added (jobId null: book
 * again by text, owner 2026-12-01). leadflowTeam: the team ID is a LeadFlow scheduling team (else the other system's team ID). */
export async function teamConflictsOn(db: BookingActionDb, input: { teamId: number; teamName: string | null; date: string; serviceDateTime: string | null;
  leadflowTeam: boolean; jobId: number | null }): Promise<string[]> {
  const job = { id: input.jobId, teamId: input.teamId, jobDate: input.date, serviceDateTime: input.serviceDateTime };
  const team = input.teamName ?? "The team", day = formatBookingDate(job.jobDate), found: string[] = [];
  const time = job.serviceDateTime ? new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(job.serviceDateTime)) : null;
  const sameDay = await db.select({ id: leadflowJobs.id, status: leadflowJobs.bookingStatus, at: leadflowJobs.serviceDateTime }).from(leadflowJobs)
    .where(and(eq(leadflowJobs.teamId, job.teamId), eq(leadflowJobs.jobDate, job.jobDate)));
  const active = sameDay.filter(row => !["cancelled", "canceled", "rescheduled", "missing_from_launch27"].includes(row.status.trim().toLowerCase()));
  // The appointment counts once: already among them when it exists, added when it is about to be made.
  const count = active.length + (job.id === null ? 1 : 0);
  if (job.serviceDateTime && active.some(row => row.id !== job.id && row.at === job.serviceDateTime)) found.push(`${team} already has another appointment at ${formatBookingTime(time!)} on ${day}.`);
  // Each source is optional: a missing table or row never blocks and never invents a conflict.
  try {
    const [off] = await db.select({ id: teamDayUnavailability.id }).from(teamDayUnavailability).where(and(eq(teamDayUnavailability.teamId, job.teamId), eq(teamDayUnavailability.date, job.jobDate))).limit(1);
    if (off) found.push(`${team} is marked unavailable on ${day} (Team availability).`);
  } catch { /* not available */ }
  try {
    const [config] = await db.select({ maxJobs: teamDayConfig.maxJobs, earliest: teamDayConfig.earliestStartTime }).from(teamDayConfig)
      .where(and(eq(teamDayConfig.teamId, job.teamId), eq(teamDayConfig.date, job.jobDate))).limit(1);
    if (config?.maxJobs != null && count > config.maxJobs) found.push(`${team} now has ${count} appointments on ${day}, above its limit of ${config.maxJobs}.`);
    if (config?.earliest && time && time < config.earliest) found.push(`${team} starts no earlier than ${formatBookingTime(config.earliest)} on ${day}.`);
  } catch { /* not available */ }
  try {
    // The team's cleaner profile is keyed by its Launch27 team ID; a LeadFlow visit stores the scheduling team ID (the
    // same mapping the cleaner portal uses). An imported Launch27 visit already stores the Launch27 team ID.
    const [mapped] = !input.leadflowTeam ? [{ launch27TeamId: job.teamId }]
      : await db.select({ launch27TeamId: schedulingTeams.launch27TeamId }).from(schedulingTeams).where(eq(schedulingTeams.id, job.teamId)).limit(1);
    const profileTeamId = mapped?.launch27TeamId ?? null;
    const profiles = profileTeamId === null ? [] : await db.select({ id: cleanerProfiles.id }).from(cleanerProfiles).where(and(eq(cleanerProfiles.launch27TeamId, profileTeamId), eq(cleanerProfiles.isActive, 1)));
    if (profiles.length) {
      const [checkin] = await db.select({ isAvailable: teamAvailabilityCheckins.isAvailable, maxJobs: teamAvailabilityCheckins.maxJobs }).from(teamAvailabilityCheckins)
        .where(and(inArray(teamAvailabilityCheckins.cleanerProfileId, profiles.map(row => row.id)), eq(teamAvailabilityCheckins.availabilityDate, job.jobDate)))
        .orderBy(desc(teamAvailabilityCheckins.submittedAt)).limit(1);
      if (checkin && !checkin.isAvailable) found.push(`${team} said they aren't available on ${day} (end-of-day check-in).`);
      else if (checkin?.maxJobs != null && count > checkin.maxJobs) found.push(`${team} said they can take ${checkin.maxJobs} appointments on ${day}; they now have ${count}.`);
    }
  } catch { /* not available */ }
  return found;
}

/** The name the confirmation text shows in the conversation (owner, 2026-12-23: it is Instinct's text, not "LeadFlow AI"). */
const INSTINCT_NAME = "Instinct";

/** The existing confirmation reservation, sent from the line the customer texted and added to the conversation like
 * LeadFlow's own replies. Never claims "sent" unless the text service accepted it. After an AI phone call (owner,
 * 2026-12-03): sent from the main business line to the caller's own number, and added to their text conversation if any. */
export async function confirmCustomer(db: BookingActionDb, taskId: number, record: BookingActionRecord, task: CustomerTask & { customerPhone: string }, deps: AutopilotDeps): Promise<{ state: "sent" | "failed" | "uncertain"; text: string }> {
  const actions = await import("./claudeBookingActions");
  const text = record.confirmation?.text ?? "";
  if (!text || record.confirmation?.status !== "ready") return { state: "failed", text };
  const fromNumberId = typeof task.receivingPhoneNumberId === "string" ? task.receivingPhoneNumberId : undefined;
  let begun: { text: string; sessionId: number | null };
  try { begun = await actions.beginBookingConfirmation(db, taskId, text, AI, { allowNoConversation: true }); } catch { return { state: "failed", text }; }
  if (deps.confirmByEmail) {
    const sent = await deps.confirmByEmail(begun.text).catch(error => ({ ok: false, error: messageOf(error) }));
    if (!sent.ok) console.error(`[BookingAutopilot] confirmation email not sent for task ${taskId}:`, sent.error ?? "unknown");
    // No clear answer: it may have gone out. It stays reserved and a person checks, as with a text.
    if (!sent.ok && UNCLEAR_EMAIL.test(sent.error ?? "")) return { state: "uncertain", text: begun.text };
    try { await actions.finishBookingConfirmation(db, taskId, sent.ok ? "sent" : "failed", AI); } catch { return { state: "uncertain", text: begun.text }; }
    return { state: sent.ok ? "sent" : "failed", text: begun.text };
  }
  let result: { success: boolean; messageId?: string; error?: string };
  try {
    const send = deps.sendSms ?? (await import("../openphone")).sendSms;
    result = await send({ to: task.customerPhone, content: begun.text, ...(fromNumberId ? { fromNumberId } : {}) });
  } catch { return { state: "uncertain", text: begun.text }; } // stays "sending"; shown as uncertain, never resent automatically
  if (!result.success) {
    if (!definitelyNotSent(result.error ?? "")) return { state: "uncertain", text: begun.text };
    try { await actions.finishBookingConfirmation(db, taskId, "failed", AI); } catch { /* stays reserved; shown as uncertain */ }
    return { state: "failed", text: begun.text };
  }
  if (begun.sessionId) try {
    const now = Date.now();
    const entry = { role: "assistant", content: begun.text, ts: now, senderName: deps.senderName ?? INSTINCT_NAME, ...(result.messageId ? { opMsgId: result.messageId } : {}),
      ...(fromNumberId ? { fromNumberId, receivingPhoneNumberId: fromNumberId } : {}), to: [task.customerPhone] };
    await db.execute(sql`UPDATE conversation_sessions SET messageHistory = JSON_ARRAY_APPEND(messageHistory, '$', CAST(${JSON.stringify(entry)} AS JSON)),
      lastMessageText = ${begun.text.slice(0, 255)}, lastMessageTs = ${now}, lastMessageRole = 'assistant', messageCount = messageCount + 1 WHERE id = ${begun.sessionId}`);
  } catch (error) { console.error("[BookingAutopilot] confirmation sent; conversation history not updated:", messageOf(error)); }
  try { await actions.finishBookingConfirmation(db, taskId, "sent", AI); }
  catch { return { state: "uncertain", text: begun.text }; } // sent, but not recorded: staff record it (never resent)
  return { state: "sent", text: begun.text };
}

/** The existing live updates: task cards, and Booking CRM's booking and appointment views (no extra polling). */
export async function announce(): Promise<void> {
  try {
    const { broadcastOpsUpdate } = await import("../sseBroadcast");
    broadcastOpsUpdate("task_update", { channel: "command" });
    broadcastOpsUpdate("booking_funnel_update");
  } catch { /* refresh only */ }
}

/** After LeadFlow's reply to the customer is accepted: find the task(s) for that message and run in the background.
 * Never throws and never delays the reply; everything it does is on the task card. Several booking changes from one message
 * (owner, 2026-12-02) run one after another, a reschedule last, so a change to the same cleaning is made before it moves;
 * their texts go out after all of them are made, naming the final dates and times. */
export function runBookingAutopilotInBackground(binding: { sessionId: number; providerMessageId: string }, deps: AutopilotDeps = {}): void {
  void (async () => {
    try {
      const { getDb } = await import("../db");
      const db = await getDb();
      if (!db) return;
      const rows = rowsOf(await db.execute(sql`SELECT id, metadata FROM ops_chat_messages WHERE sessionId = ${binding.sessionId}
        AND quickAction = 'claude_customer_task' ORDER BY id DESC LIMIT 20`));
      const ids = rows.filter(row => { try { return JSON.parse(String(row.metadata))?.task?.sourceMessageId === binding.providerMessageId; } catch { return false; } })
        .map(row => Number(row.id)).sort((a, b) => a - b);
      if (!ids.length) return;
      await runTasksInOrder(db as BookingActionDb, ids, deps);
    } catch (error) {
      console.error("[BookingAutopilot] run stopped; the task stays with staff:", messageOf(error));
    }
  })();
}

/** The runs for one message's (or call's) tasks; returns each task's outcome. */
async function runTasksInOrder(db: BookingActionDb, ids: number[], deps: AutopilotDeps): Promise<Array<AutopilotResult | "error">> {
  const actions = await import("./claudeBookingActions");
  const last = new Set<number>();
  for (const id of ids) {
    try { if ((await actions.getBookingActionView(db, id))?.record.request.type === "reschedule_visit") last.add(id); } catch { /* order only */ }
  }
  let changed = false;
  const order = [...ids.filter(id => !last.has(id)), ...ids.filter(id => last.has(id))];
  // Several changes (owner, 2026-12-02): every change is made first, in this order; then each one's texts go out, in the
  // same order, with the final dates and times. One change: exactly as before.
  const held: Array<{ release: () => void; run: Promise<AutopilotResult | "error"> }> = [];
  for (const id of order) {
    let reached!: () => void, release!: () => void;
    const atTexts = new Promise<void>(resolve => { reached = resolve; }), released = new Promise<void>(resolve => { release = resolve; });
    const run = runBookingAutopilot(db, id, deps, order.length > 1 ? { reached, release: released } : null)
      .catch(error => { console.error("[BookingAutopilot] run stopped; the task stays with staff:", messageOf(error)); return "error" as const; });
    await Promise.race([run, atTexts]);
    held.push({ release, run });
  }
  const outcomes: Array<AutopilotResult | "error"> = [];
  for (const { release, run } of held) { release(); const outcome = await run; outcomes.push(outcome); if (outcome !== "off" && outcome !== "error") changed = true; }
  if (changed) await announce();
  return outcomes;
}

/** AI phone calls (owner-approved 2026-12-03): after Madison's call task is saved, LeadFlow AI makes the call's booking
 * changes exactly as for a text (same switches, checks, steps and confirmation text), unless "AI: make booking changes from
 * phone calls" is off or the AI is paused for this number. It never closes any task (owner, 2026-12-03): the call's task
 * and its callback requests stay open for staff to review and mark done. Never throws. */
export function runCallBookingAutopilotInBackground(call: { taskId: number; providerCallId: string }, deps: AutopilotDeps & { db?: BookingActionDb } = {}): void {
  void runCallBookingAutopilot(call, deps).catch(error => console.error("[BookingAutopilot] call run stopped; the task stays with staff:", messageOf(error)));
}
export async function runCallBookingAutopilot(call: { taskId: number; providerCallId: string }, deps: AutopilotDeps & { db?: BookingActionDb } = {}): Promise<Array<AutopilotResult | "error"> | "off"> {
  const read = deps.readSetting ?? (async (key: string) => (await import("../settingsRouter")).getSetting(key, "true"));
  const { INSTINCT_CALL_BOOKING_CHANGES_SETTING } = await import("./callBookingChanges");
  if ((await read(INSTINCT_CALL_BOOKING_CHANGES_SETTING)).trim() === "false") return "off";
  const db = deps.db ?? (await (await import("../db")).getDb()) as BookingActionDb | null;
  if (!db) return "off";
  // The call's tasks: the one just saved and its other changes (saved together, right after it).
  const rows = rowsOf(await db.execute(sql`SELECT id, metadata FROM ops_chat_messages WHERE id >= ${call.taskId}
    AND quickAction = 'claude_customer_task' ORDER BY id ASC LIMIT 20`));
  const tasks = rows.map(row => { try { return { id: Number(row.id), task: JSON.parse(String(row.metadata))?.task }; } catch { return null; } })
    .filter(entry => entry && entry.task?.sourceMessageId === call.providerCallId && entry.task?.call?.provider === "vapi") as Array<{ id: number; task: Record<string, any> }>;
  if (!tasks.length) return "off";
  const phone = typeof tasks[0].task.customerPhone === "string" ? tasks[0].task.customerPhone : null;
  if (!phone) return "off";
  const { isInstinctPausedSafely } = await import("./conversationPause");
  if (await isInstinctPausedSafely(db as never, phone)) { console.log("[BookingAutopilot] AI paused for this caller; the call's booking change stays with staff."); return "off"; }
  return runTasksInOrder(db, tasks.map(entry => entry.id), deps);
}
