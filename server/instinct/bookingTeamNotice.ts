/**
 * Team notice for approved cleaning instructions (owner-approved 2026-11-29). After the instructions are saved and
 * verified, the appointment's assigned team is texted through the EXISTING text-sending function (the same one that
 * texts teams about customer portal messages), with the existing cleaner-portal job link. Nothing else:
 *  - never the customer, never the customer-visible booking messages;
 *  - exactly one reserved attempt at a time; a retry only after a definite failure, and only by staff;
 *  - "sent" means the text service accepted it, never that the team read or acknowledged it;
 *  - when the outcome is unknown it is recorded as uncertain and never retried automatically.
 */
import { teamNoticeSmsText } from "../../shared/claudeBookingActions";
import type { TaskActor } from "../../shared/claudeCustomerTasks";
import type { BookingActionDb, TeamNoticeOutcome } from "./claudeBookingActions";

export interface TeamNoticeDeps {
  sendSms(input: { to: string; content: string }): Promise<{ success: boolean; messageId?: string; error?: string }>;
  cleanerJobLink(cleanerProfileId: number, jobId: number): Promise<string>;
}
/** The text service answered and did not send it (missing set-up, or it refused the message). Anything else, such as a
 * lost connection, may have been sent. */
export function definitelyNotSent(error: string): boolean {
  return error === "OpenPhone credentials not configured" || error.startsWith("OpenPhone API returned ");
}
async function existingCleanerJobLink(cleanerProfileId: number, jobId: number): Promise<string> {
  const { getOrCreateCleanerMagicLink } = await import("../db");
  // The same job link the existing cleaner notifications use.
  return `${await getOrCreateCleanerMagicLink(cleanerProfileId)}&job=${encodeURIComponent(`leadflow:${jobId}`)}`;
}
export async function sendTeamNotice(db: BookingActionDb, taskId: number, mode: "auto" | "retry", actor: TaskActor, deps: Partial<TeamNoticeDeps> = {}) {
  const actions = await import("./claudeBookingActions");
  const begun = await actions.beginTeamNotice(db, taskId, mode, actor);
  if (!begun.send) return begun.record;
  const { send } = begun;
  let link: string | null = null;
  try { link = await (deps.cleanerJobLink ?? existingCleanerJobLink)(send.cleanerProfileId, send.jobId); }
  catch (error) { console.error("[BookingTeamNotice] Cleaner portal link unavailable; texting without it.", error instanceof Error ? error.message : "error"); }
  let outcome: TeamNoticeOutcome;
  try {
    const sendSms = deps.sendSms ?? (await import("../openphone")).sendSms;
    const result = await sendSms({ to: send.phone, content: teamNoticeSmsText(send.text, send.language, link) });
    const error = result.error ?? "The text could not be sent.";
    outcome = result.success ? { status: "sent", messageId: result.messageId ?? null, linkIncluded: Boolean(link) }
      : { status: definitelyNotSent(error) ? "failed" : "uncertain", error, linkIncluded: Boolean(link) };
  } catch (error) {
    outcome = { status: "uncertain", error: error instanceof Error ? error.message : "The text service did not answer.", linkIncluded: Boolean(link) };
  }
  return actions.finishTeamNotice(db, taskId, send.attempt, outcome, actor);
}
