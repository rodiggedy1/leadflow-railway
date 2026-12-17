// Baseboard Schedule (owner, 2026-12-17): small pure rules for /admin/schedule-board, kept here so tests can check them
// without loading the page. The data, the rules for live status and every action stay in the old schedule and Day Board
// pages (LeadflowScheduleCRMExactLive.tsx and DayBoardExactLive.tsx); this file only decides what is shown.

export type ScheduleTab = "schedule" | "day-board";

/** The prototype's two tabs. "?tab=day-board" opens the Day Board tab directly. */
export function scheduleTabFromSearch(search: string): ScheduleTab {
  return new URLSearchParams(search).get("tab") === "day-board" ? "day-board" : "schedule";
}

/** Day Board status filter (the prototype's "All statuses" menu). */
export const DAY_BOARD_STATUS_FILTERS = ["All statuses", "Not started", "Active", "Issues", "Done"] as const;
export type DayBoardStatusFilter = typeof DAY_BOARD_STATUS_FILTERS[number];

/** The same status groups the Day Board counts use (DayBoardExactLive.tsx stats). */
export const DAY_BOARD_ACTIVE_STATUSES = ["in_progress", "on_the_way", "arrived", "finishing_up", "wrapping_up"];
export const DAY_BOARD_ISSUE_STATUSES = ["issue_at_property", "no_show"];

export function dayBoardStatusMatches(jobStatus: string | null | undefined, filter: DayBoardStatusFilter): boolean {
  const status = jobStatus ?? "";
  if (filter === "All statuses") return true;
  if (filter === "Active") return DAY_BOARD_ACTIVE_STATUSES.includes(status);
  if (filter === "Issues") return DAY_BOARD_ISSUE_STATUSES.includes(status);
  if (filter === "Done") return status === "completed";
  return !DAY_BOARD_ACTIVE_STATUSES.includes(status) && !DAY_BOARD_ISSUE_STATUSES.includes(status) && status !== "completed";
}

/** The Day Board lane a job sits in: the same key the board uses (cleaner, then team, then Unassigned). */
export function dayBoardLane(job: { cleanerName: string | null; teamName: string | null }): string {
  return job.cleanerName ?? job.teamName ?? "Unassigned";
}

/** Team filter value on the Schedule tab: "all" or a team id. */
export function scheduleTeamVisible(filter: string, teamId: number | null): boolean {
  return filter === "all" || (teamId != null && filter === String(teamId)) || (teamId == null && filter === "unassigned");
}

/** Initials for the prototype's round avatars. */
export function scheduleInitials(value: string | null | undefined): string {
  return (value ?? "").split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join("").toUpperCase() || "?";
}
