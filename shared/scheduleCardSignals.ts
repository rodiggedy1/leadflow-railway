/**
 * Smart schedule cards (owner-approved 2026-12-11, step 1): which tags a job card shows, in what order, and its edge
 * colour. Pure and explainable: every tag comes from one plain rule below, and the card's quick look lists the reasons.
 * The facts come from the read-only day lookup (server/scheduleDaySignals.ts); the assigned team comes from the page.
 */
import type { TeamRequest } from "./scheduleTeamRequest";

export type ScheduleJobSignals = {
  jobId: number;
  isVip: boolean;
  usualTeam: string | null;
  /** First AI-memory bullets for this customer (texts). */
  memory: string[];
  /** The customer's most recent visit before this one. */
  lastVisit: { date: string; teamName: string | null; rating: number | null } | null;
  /** The most recent rated visit before this one, within 180 days. */
  lastRated: { date: string; teamName: string | null; rating: number } | null;
  /** The most recent complaint in the last 90 days (automatic quality records; dismissed ones never count). */
  complaint: { daysAgo: number; teamId: number | null; teamName: string | null; teamAttributable: boolean; category: string; quote: string | null } | null;
  complaintsIn90Days: number;
  /** Appointment moves recorded for this booking in the last 30 days (staff, Day Board, customer and AI changes). */
  reschedulesIn30Days: number;
  /** Only real problems from this job's AI confirmation call (texts saying YES are not recorded yet). */
  confirmationProblem: "no_answer" | "reschedule" | "cancel" | null;
  /** LeadFlow booking paying by card with no saved card (never for check payers or customers still billed by Launch27). */
  cardMissing: boolean;
  teamRequest: TeamRequest | null;
};

export type CardTone = "red" | "amber" | "green" | "purple" | "blue";
export type CardTagKey = "complaint" | "same_team" | "low_rating" | "avoid_team" | "confirmation" | "reschedules" | "wrong_team" | "no_card" | "long_drive" | "vip" | "requested_team" | "new";
export type CardTag = { key: CardTagKey; label: string; tone: CardTone };
export type SpotlightKey = "risk" | "complaints" | "team_requests" | "confirmation" | "no_card" | "long_drive" | "vip" | "new";
export type CardSmarts = { health: "green" | "amber" | "red"; tags: CardTag[]; reasons: string[]; spotlight: SpotlightKey[] };

export const LONG_DRIVE_SECONDS = 30 * 60;
export const LOW_RATING = 3;
export const SPOTLIGHTS: Array<{ key: SpotlightKey; label: string; tone: CardTone }> = [
  { key: "risk", label: "At risk", tone: "red" }, { key: "complaints", label: "Complaint history", tone: "red" },
  { key: "team_requests", label: "Team requests", tone: "amber" }, { key: "confirmation", label: "Confirmation issue", tone: "amber" },
  { key: "no_card", label: "No card", tone: "amber" }, { key: "long_drive", label: "Long drives", tone: "amber" },
  { key: "vip", label: "VIP", tone: "purple" }, { key: "new", label: "New", tone: "blue" },
];

const ORDER: CardTagKey[] = ["complaint", "same_team", "low_rating", "avoid_team", "confirmation", "reschedules", "wrong_team", "no_card", "long_drive", "vip", "requested_team", "new"];
const sameName = (a: string | null | undefined, b: string | null | undefined) => Boolean(a && b && a.trim().toLowerCase() === b.trim().toLowerCase());
const ago = (days: number) => days <= 0 ? "today" : days === 1 ? "1d ago" : `${days}d ago`;
const CATEGORY: Record<string, string> = { cleaning_quality: "cleaning quality", team_service: "the team", office_service: "the office", pricing_billing: "pricing or billing", scheduling: "scheduling", other: "another issue" };

export function cardSmarts(job: { assignedTeamId: number | null; assignedTeamName: string | null; driveTimeSecs: number | null; isNewClient: boolean },
  signals: ScheduleJobSignals | null | undefined): CardSmarts {
  const tags: CardTag[] = [];
  const reasons: string[] = [];
  const spot = new Set<SpotlightKey>();
  const add = (key: CardTagKey, label: string, tone: CardTone, reason?: string) => { tags.push({ key, label, tone }); if (reason) reasons.push(reason); };
  const s = signals ?? null;

  if (s?.complaint) {
    const c = s.complaint;
    add("complaint", `Complaint · ${ago(c.daysAgo)}`, "red",
      `Complained ${c.daysAgo <= 0 ? "today" : `${c.daysAgo} day${c.daysAgo === 1 ? "" : "s"} ago`} about ${CATEGORY[c.category] ?? "an issue"}${c.quote ? `: “${c.quote}”` : "."}${s.complaintsIn90Days > 1 ? ` (${s.complaintsIn90Days} complaints in 90 days)` : ""}`);
    spot.add("complaints");
  }
  const rated = s?.lastRated && s.lastRated.rating <= LOW_RATING ? s.lastRated : null;
  if (s?.complaint?.teamAttributable && s.complaint.teamId != null && s.complaint.teamId === job.assignedTeamId) {
    add("same_team", "Same team as complaint", "red", `${job.assignedTeamName ?? "The same team"} is booked again after that complaint.`); spot.add("complaints");
  } else if (rated && sameName(rated.teamName, job.assignedTeamName)) {
    add("same_team", "Same team as low rating", "red", `${job.assignedTeamName} is booked again after the ${rated.rating}★ visit.`); spot.add("complaints");
  }
  if (rated) { add("low_rating", `${rated.rating}★ last visit`, "red", `Rated the last visit ${rated.rating}★ (${rated.date}${rated.teamName ? `, ${rated.teamName}` : ""}).`); spot.add("complaints"); }

  const request = s?.teamRequest ?? null;
  if (request) {
    spot.add("team_requests");
    const where = request.source === "appointment" ? "appointment notes" : request.source === "office" ? "office notes" : request.source === "general" ? "general instructions" : "booking notes";
    if (request.kind === "avoid") {
      if (request.teamId === job.assignedTeamId) add("avoid_team", `Asked not to send ${request.teamName}`, "red", `The ${where} ask not to send ${request.teamName}, and that team is booked.`);
    } else if (request.teamId === job.assignedTeamId) add("requested_team", `Requested ${request.teamName} ✓`, "green");
    else add("wrong_team", `Asked for ${request.teamName}`, "amber", `The ${where} ask for ${request.teamName}${job.assignedTeamName ? `, but ${job.assignedTeamName} is booked` : " and no team is assigned yet"}.`);
  }
  if (s?.confirmationProblem) {
    const p = s.confirmationProblem;
    add("confirmation", p === "cancel" ? "Asked to cancel" : p === "reschedule" ? "Asked to reschedule" : "Confirmation: no answer", p === "no_answer" ? "amber" : "red",
      p === "cancel" ? "Said they want to cancel on the confirmation call." : p === "reschedule" ? "Asked to reschedule on the confirmation call." : "Didn't answer the confirmation call.");
    spot.add("confirmation");
  }
  const moves = s?.reschedulesIn30Days ?? 0;
  if (moves >= 2) add("reschedules", `Rescheduled ${moves}× in 30d`, moves >= 3 ? "red" : "amber", `Moved this booking ${moves} times in the last 30 days.`);
  if (s?.cardMissing) { add("no_card", "No card", "amber", "Pays by card but has no card saved."); spot.add("no_card"); }
  if ((job.driveTimeSecs ?? 0) >= LONG_DRIVE_SECONDS) {
    const minutes = Math.round((job.driveTimeSecs ?? 0) / 60);
    add("long_drive", `${minutes} min drive`, "amber", `${minutes}-minute drive from the previous stop.`); spot.add("long_drive");
  }
  if (s?.isVip) { add("vip", "VIP", "purple"); spot.add("vip"); }
  if (job.isNewClient) { add("new", "New customer", "blue"); spot.add("new"); }

  tags.sort((a, b) => ORDER.indexOf(a.key) - ORDER.indexOf(b.key));
  const health = tags.some(tag => tag.tone === "red") ? "red" : tags.some(tag => tag.tone === "amber") ? "amber" : "green";
  if (health === "red") spot.add("risk");
  return { health, tags, reasons, spotlight: Array.from(spot) };
}
