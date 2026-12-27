/**
 * The "Today's jobs" card's view model (owner, 2026-12-26; demo approved "it looks good man, just proceed and build it").
 * Pure: it turns the server's card (server/todaysJobsCard.ts, leadflowJobs.todaysJobsCard) into team rows, job blocks, the
 * "needs you" list and the selected job's details. TodaysJobsCard.tsx draws it.
 *
 * Colours, status names, team colours and customer pictures are the Day Board's (client/src/pages/DayBoardExactLive.tsx),
 * so the card and the Day Board always agree.
 */

export type JobStatus = "not_started" | "on_the_way" | "arrived" | "in_progress" | "running_late" | "finishing_up" | "completed" | "issue";
export type CardJob = {
  id: number; bookingId: number | null; customerName: string; area: string | null; serviceName: string | null; teamName: string | null;
  startMs: number | null; endMs: number | null; status: JobStatus; etaMs: number | null; arrivedAtMs: number | null; startedAtMs: number | null;
  tapAtMs: number | null; lateMinutes: number | null; noCheckinMinutes: number | null;
};
export type CardData = {
  date: string; generatedAtMs: number; jobs: CardJob[];
  counts: { total: number; done: number; cleaning: number; onTheWay: number; toStart: number; needYou: number };
};

/** How a job is shown: its status, or one of the card's own looks (late by ETA, no check-in, no team). */
export type Look = JobStatus | "late" | "no_checkin" | "unassigned";
export type Filter = "all" | "needs" | "onsite";

// Day Board status colours (DayBoardExactLive statusConfig) on the board card's light surface.
// The Paper demo's colours (owner, 2026-12-26: "the card has to look EXACTLY like your B. Paper demo").
export const LOOKS: Record<Look, { label: string; color: string; bg: string; ink: string; pill: string; fill?: string }> = {
  completed: { label: "Completed", color: "#2f6b45", bg: "#f1f5f2", ink: "#2f6b45", pill: "#e3ede6" },
  in_progress: { label: "In Progress", color: "#3f9a62", bg: "#eaf4ee", ink: "#2f7a4c", pill: "#dcede3", fill: "#3f9a62" },
  arrived: { label: "Arrived", color: "#2a8585", bg: "#e8f3f3", ink: "#1f6e6e", pill: "#d8ebeb" },
  finishing_up: { label: "Finishing Up", color: "#2a8585", bg: "#e8f3f3", ink: "#1f6e6e", pill: "#d8ebeb", fill: "#2a8585" },
  on_the_way: { label: "On the Way", color: "#3b6fd4", bg: "#edf2fb", ink: "#2c55a8", pill: "#dde7f8" },
  running_late: { label: "Running Late", color: "#c2821a", bg: "#fbf4e8", ink: "#8a5a1e", pill: "#f5e6cc" },
  late: { label: "Running Late", color: "#c2821a", bg: "#fbf4e8", ink: "#8a5a1e", pill: "#f5e6cc" },
  issue: { label: "Issue", color: "#c4453c", bg: "#fbefee", ink: "#a3352d", pill: "#f5dad8" },
  no_checkin: { label: "No check-in", color: "#c4453c", bg: "#fbefee", ink: "#a3352d", pill: "#f5dad8" },
  not_started: { label: "Not Started", color: "#8f8f8a", bg: "#f4f4f2", ink: "#5f5f5a", pill: "#ececea" },
  unassigned: { label: "Unassigned", color: "#7a68c9", bg: "#f4f2fb", ink: "#5747a8", pill: "#e6e1f7" },
};
export const LEGEND: Look[] = ["not_started", "on_the_way", "arrived", "in_progress", "running_late", "completed", "no_checkin", "unassigned"];
const ON_SITE: Look[] = ["arrived", "in_progress", "finishing_up"];
const NEEDS: Look[] = ["late", "running_late", "issue", "no_checkin", "unassigned"];

// The Day Board's customer pictures and the way it picks one by name (DayBoardExactLive CLIENT_PORTRAITS, customerPortrait).
export const CLIENT_PORTRAITS = [
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/xDBqJDhyFPziPsOt.png",
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/TtZGSsKomHzKvXmE.png",
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/ypcLWxzXhQzCCWcC.png",
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/DOtabpUhLIcbLXur.png",
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/bvdqcqtPZSJhgtqq.png",
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/gUCwvRBUvWDZUkGx.png",
  "https://files.manuscdn.com/user_upload_by_module/session_file/310519663254023424/CucZtKJOfkDlJvMg.png",
] as const;
const hash = (value: string) => Array.from(value).reduce((total, character) => ((total << 5) - total + character.charCodeAt(0)) | 0, 0);
export const customerPortrait = (name: string | null) => CLIENT_PORTRAITS[Math.abs(hash(name ?? "Client")) % CLIENT_PORTRAITS.length];
/** The Day Board's team colours (DayBoardExactLive teamColor) and initials (getInitials). */
export const teamColor = (name: string) => ["#8971ed", "#28b983", "#e676a5", "#4a94f5", "#e3ae42", "#39bbb7"][Math.abs(hash(name)) % 6];
export const initials = (value: string | null | undefined) =>
  (value ?? "Client").split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase() || "CL";

/** "12:25 PM" in New York time. */
export const clock = (ms: number) => new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" });
/** Hours since midnight in New York time (12.5 = 12:30 PM). */
export function etHours(ms: number): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(new Date(ms));
  const hour = Number(parts.find((part) => part.type === "hour")?.value ?? 0);
  const minute = Number(parts.find((part) => part.type === "minute")?.value ?? 0);
  return (hour % 24) + minute / 60;
}
const hourLabel = (hour: number) => `${hour % 12 || 12} ${hour >= 12 ? "PM" : "AM"}`;

export function lookOf(job: CardJob): Look {
  if (job.status === "completed") return "completed";
  if (job.status === "issue") return "issue";
  if (job.teamName === null) return "unassigned";
  if (job.lateMinutes !== null) return "late";
  if (job.noCheckinMinutes !== null) return "no_checkin";
  return job.status;
}

export function matchesFilter(look: Look, filter: Filter): boolean {
  return filter === "all" || (filter === "needs" ? NEEDS.includes(look) : ON_SITE.includes(look));
}

/** Where a job's block sits: from the arrival once they're there, at the ETA when they're late, else the booked time. */
export function blockTimes(job: CardJob, look: Look): { fromMs: number; toMs: number; shifted: boolean } | null {
  if (job.startMs === null) return null;
  const length = Math.max(30 * 60_000, (job.endMs ?? job.startMs + 2 * 3600_000) - job.startMs);
  let fromMs = job.startMs;
  if (look === "late" && job.etaMs !== null) fromMs = job.etaMs;
  else if (job.arrivedAtMs !== null && (ON_SITE.includes(look) || look === "completed")) fromMs = job.arrivedAtMs;
  let toMs = fromMs + length;
  if (look === "completed" && job.tapAtMs !== null && job.tapAtMs > fromMs) toMs = Math.max(job.tapAtMs, fromMs + 30 * 60_000);
  return { fromMs, toMs, shifted: Math.abs(fromMs - job.startMs) > 5 * 60_000 };
}

export type BlockView = {
  id: number; look: Look; leftPct: number; widthPct: number; fillPct: number; who: string; pic: string; area: string | null;
  time: string; label: string; late: string | null; ghost: { leftPct: number; widthPct: number } | null; dim: boolean; title: string;
};
export type RowView = {
  key: string; name: string; initials: string; color: string; ring: string; state: string; short: string; stateInk: string; blocks: BlockView[];
};
export type AttentionView = { id: number; look: Look; short: string; title: string; body: string };
export type TapView = { label: string; time: string; done: boolean; missing: boolean; look: Look };
export type SelectedView = {
  job: CardJob; look: Look; pic: string; booked: string; team: string; teamColor: string; teamInitials: string; expect: string; expectInk: string; taps: TapView[];
};
export type CardView = {
  rangeStartH: number; rangeEndH: number; nowPct: number; nowLabel: string; ticks: Array<{ pct: number; label: string }>;
  rows: RowView[]; attention: AttentionView[]; segments: Look[]; selected: SelectedView | null; counts: CardData["counts"];
};

/** Everything the card draws, for the time `nowMs`, the chosen filter and the chosen job. */
export function buildCardView(data: CardData, nowMs: number, filter: Filter, selectedId: number | null): CardView {
  const jobs = data.jobs;
  const looks = new Map(jobs.map((job) => [job.id, lookOf(job)]));
  const times = new Map(jobs.map((job) => [job.id, blockTimes(job, looks.get(job.id)!)]));
  // The hours shown: 8 AM to 5 PM at least, wider when a job starts earlier or ends later.
  let first = 8, last = 17;
  for (const value of Array.from(times.values())) {
    if (!value) continue;
    first = Math.min(first, Math.floor(etHours(value.fromMs)));
    last = Math.max(last, Math.ceil(etHours(value.toMs) + (etHours(value.toMs) < etHours(value.fromMs) ? 24 : 0)));
  }
  last = Math.min(24, last);
  const rangeStartH = first - 0.5, rangeEndH = last + 0.5, span = rangeEndH - rangeStartH;
  const pct = (hours: number) => Math.max(0, Math.min(100, ((hours - rangeStartH) / span) * 100));
  // Every hour like the Paper demo; every two hours only for a very long day.
  const step = span > 15 ? 2 : 1;
  const ticks: Array<{ pct: number; label: string }> = [];
  for (let hour = first; hour <= last; hour += step) ticks.push({ pct: pct(hour), label: hourLabel(hour) });

  const block = (job: CardJob): BlockView | null => {
    const look = looks.get(job.id)!, when = times.get(job.id);
    if (!when) return null;
    const fromH = etHours(when.fromMs), toH = fromH + (when.toMs - when.fromMs) / 3600_000;
    const fill = look === "in_progress" || look === "finishing_up" ? Math.max(0, Math.min(1, (nowMs - when.fromMs) / (when.toMs - when.fromMs))) : 0;
    const bookedH = job.startMs !== null ? etHours(job.startMs) : fromH;
    const bookedLen = job.startMs !== null && job.endMs !== null ? (job.endMs - job.startMs) / 3600_000 : toH - fromH;
    return {
      id: job.id, look, leftPct: pct(fromH), widthPct: Math.max(2, pct(toH) - pct(fromH)), fillPct: fill * 100, who: job.customerName,
      pic: customerPortrait(job.customerName), area: job.area, time: clock(when.fromMs), label: LOOKS[look].label,
      late: look === "late" && job.lateMinutes !== null ? `+${job.lateMinutes}m` : null,
      ghost: when.shifted && look === "late" ? { leftPct: pct(bookedH), widthPct: Math.max(2, pct(bookedH + bookedLen) - pct(bookedH)) } : null,
      dim: !matchesFilter(look, filter), title: `${job.customerName}${job.area ? `, ${job.area}` : ""}, ${clock(when.fromMs)}: ${LOOKS[look].label}`,
    };
  };

  const teamNames = Array.from(new Set(jobs.filter((job) => job.teamName).map((job) => job.teamName!)));
  const startOf = (team: string) => Math.min(...jobs.filter((job) => job.teamName === team).map((job) => job.startMs ?? Infinity));
  teamNames.sort((a, b) => startOf(a) - startOf(b) || a.localeCompare(b));
  const rows: RowView[] = teamNames.map((team) => {
    const mine = jobs.filter((job) => job.teamName === team).sort((a, b) => (a.startMs ?? 0) - (b.startMs ?? 0));
    const state = teamState(mine, looks);
    return { key: team, name: team, initials: initials(team), color: teamColor(team), ...state, blocks: mine.map(block).filter((b): b is BlockView => b !== null) };
  });
  const open = jobs.filter((job) => looks.get(job.id) === "unassigned");
  if (open.length) {
    rows.push({ key: "__unassigned", name: "Unassigned", initials: "?", color: LOOKS.unassigned.color, ring: LOOKS.unassigned.color,
      state: `${open.length} ${open.length === 1 ? "job needs" : "jobs need"} a team`, short: "Needs a team", stateInk: LOOKS.unassigned.ink,
      blocks: open.map(block).filter((b): b is BlockView => b !== null) });
  }

  const attention: AttentionView[] = [];
  for (const job of jobs) {
    const look = looks.get(job.id)!, team = job.teamName ?? "";
    const where = `${job.customerName}${job.area ? `, ${job.area}` : ""}`;
    if (look === "late") attention.push({ id: job.id, look, short: `${team} · ${job.lateMinutes} min late`, title: `${team} running late`,
      body: `${job.lateMinutes} min late to ${where}.${job.etaMs !== null ? ` Their ETA is ${clock(job.etaMs)}.` : ""}` });
    else if (look === "running_late") attention.push({ id: job.id, look, short: `${team} · running late`, title: `${team} running late`, body: `They marked running late for ${where}.` });
    else if (look === "no_checkin") attention.push({ id: job.id, look, short: `${team} · no check-in`, title: `${team} haven't checked in`,
      body: `${where} was due at ${job.startMs !== null ? clock(job.startMs) : "its booked time"}. No On the Way or Arrived tap yet.` });
    else if (look === "issue") attention.push({ id: job.id, look, short: `${job.customerName} · issue`, title: `Issue at ${job.customerName}`, body: `${team || "The team"} reported an issue at ${where}.` });
    else if (look === "unassigned") attention.push({ id: job.id, look, short: `${job.customerName} · no team`, title: `No team for ${job.customerName}`,
      body: `${job.area ? `${job.area}, ` : ""}${job.startMs !== null ? clock(job.startMs) : "no time"}${job.endMs !== null ? ` to ${clock(job.endMs)}` : ""}. Nobody is assigned yet.` });
  }

  const order: Look[] = ["completed", "finishing_up", "in_progress", "arrived", "on_the_way", "running_late", "late", "issue", "no_checkin", "not_started", "unassigned"];
  const segments = jobs.map((job) => looks.get(job.id)!).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const selectedJob = selectedId === null ? null : jobs.find((job) => job.id === selectedId) ?? null;
  return {
    rangeStartH, rangeEndH, nowPct: pct(etHours(nowMs)), nowLabel: clock(nowMs).replace(/ [AP]M$/, ""), ticks, rows, attention, segments,
    selected: selectedJob ? selectedView(selectedJob, looks.get(selectedJob.id)!, times.get(selectedJob.id) ?? null) : null, counts: data.counts,
  };
}

/** A team's row: where they are now, in words, from their taps. */
function teamState(mine: CardJob[], looks: Map<number, Look>): { ring: string; state: string; short: string; stateInk: string } {
  const at = (look: Look) => mine.find((job) => looks.get(job.id) === look);
  const site = mine.find((job) => ON_SITE.includes(looks.get(job.id)!));
  const where = (job: CardJob) => `${job.customerName}${job.area ? `, ${job.area}` : ""}`;
  if (site) {
    const look = looks.get(site.id)!;
    const verb = look === "arrived" ? "Just arrived at" : look === "finishing_up" ? "Finishing up at" : "Cleaning at";
    return { state: `${verb} ${where(site)}`, short: `${verb.replace(/ at$/, "")}${site.area ? ` · ${site.area}` : ""}`, stateInk: LOOKS[look].ink, ring: LOOKS[look].color };
  }
  const late = at("late") ?? at("running_late");
  if (late) {
    const minutes = late.lateMinutes;
    return { state: minutes !== null ? `${minutes} min late to ${late.customerName}${late.etaMs !== null ? `, ETA ${clock(late.etaMs)}` : ""}` : `Running late to ${late.customerName}`,
      short: `Late${late.area ? ` · ${late.area}` : ""}`, stateInk: LOOKS.late.ink, ring: LOOKS.late.color };
  }
  const driving = at("on_the_way");
  if (driving) return { state: `Driving to ${driving.customerName}${driving.etaMs !== null ? `, ETA ${clock(driving.etaMs)}` : ""}`,
    short: `Driving${driving.area ? ` · ${driving.area}` : ""}`, stateInk: LOOKS.on_the_way.ink, ring: LOOKS.on_the_way.color };
  const issue = at("issue");
  if (issue) return { state: `Reported an issue at ${issue.customerName}`, short: "Issue", stateInk: LOOKS.issue.ink, ring: LOOKS.issue.color };
  const missing = at("no_checkin");
  if (missing) return { state: `No check-in for ${missing.customerName}${missing.startMs !== null ? ` (due ${clock(missing.startMs)})` : ""}`,
    short: "No check-in", stateInk: LOOKS.no_checkin.ink, ring: LOOKS.no_checkin.color };
  const done = mine.filter((job) => looks.get(job.id) === "completed").length;
  if (done === mine.length) return { state: "Done for the day", short: "Done for the day", stateInk: LOOKS.completed.ink, ring: LOOKS.completed.color };
  const next = mine.find((job) => looks.get(job.id) !== "completed");
  const nextAt = next?.startMs != null ? clock(next.startMs) : "later";
  if (done > 0) return { state: `Free until ${next!.customerName} at ${nextAt}`, short: `Free · next ${nextAt.replace(":00", "")}`, stateInk: "#6a6a65", ring: "#d4d4cf" };
  return { state: `First job ${next!.customerName} at ${nextAt}`, short: `Starts ${nextAt.replace(":00", "")}`, stateInk: "#6a6a65", ring: "#d4d4cf" };
}

const STEP_ORDER: JobStatus[] = ["on_the_way", "arrived", "in_progress", "completed"];
function reached(status: JobStatus): number {
  if (status === "running_late") return 0;
  if (status === "finishing_up") return 2;
  return STEP_ORDER.indexOf(status);
}

function selectedView(job: CardJob, look: Look, when: { fromMs: number; toMs: number } | null): SelectedView {
  const L = LOOKS[look];
  let expect = job.startMs !== null ? `Due ${clock(job.startMs)}` : "No booked time", expectInk = "#6a6a65";
  if (look === "completed") expect = job.tapAtMs !== null ? `Finished at ${clock(job.tapAtMs)}` : "Finished";
  else if (ON_SITE.includes(look) && when) { expect = `On site since ${clock(job.arrivedAtMs ?? when.fromMs)} · done about ${clock(when.toMs)}`; expectInk = L.ink; }
  else if (look === "late") { expect = `${job.lateMinutes} min late${job.etaMs !== null ? ` · ETA ${clock(job.etaMs)}` : ""}`; expectInk = L.ink; }
  else if (look === "running_late") { expect = "Marked running late"; expectInk = L.ink; }
  else if (look === "on_the_way") { expect = `Driving there${job.etaMs !== null ? ` · ETA ${clock(job.etaMs)}` : ""}`; expectInk = L.ink; }
  else if (look === "no_checkin") { expect = `No tap yet · was due ${job.startMs !== null ? clock(job.startMs) : "earlier"}`; expectInk = L.ink; }
  else if (look === "issue") { expect = "The team reported an issue"; expectInk = L.ink; }
  else if (look === "unassigned") { expect = "No team yet"; expectInk = L.ink; }

  const level = job.teamName === null ? -1 : reached(job.status);
  const known: Array<number | null> = [
    job.status === "on_the_way" || job.status === "running_late" ? job.tapAtMs : null,
    job.arrivedAtMs, job.startedAtMs, job.status === "completed" ? job.tapAtMs : null,
  ];
  const labels = ["On the Way", "Arrived", "In Progress", "Completed"];
  const stepLooks: Look[] = ["on_the_way", "arrived", "in_progress", "completed"];
  const taps: TapView[] = job.teamName === null ? [] : labels.map((label, index) => {
    const done = index <= level;
    const missing = !done && index === 0 && look === "no_checkin";
    let time = done ? (known[index] !== null ? clock(known[index]!) : "done") : "—";
    if (!done && index === level + 1 && index === 1 && job.etaMs !== null) time = `ETA ${clock(job.etaMs)}`;
    if (missing) time = "missing";
    return { label, time, done, missing, look: stepLooks[index] };
  });
  return {
    job, look, pic: customerPortrait(job.customerName),
    booked: job.startMs !== null ? `Booked ${clock(job.startMs)}${job.endMs !== null ? ` to about ${clock(job.endMs)}` : ""}` : "No booked time",
    team: job.teamName ?? "No team assigned", teamColor: job.teamName ? teamColor(job.teamName) : "#b3a6f2", teamInitials: job.teamName ? initials(job.teamName) : "?",
    expect, expectInk, taps,
  };
}

// Client card size (owner, 2026-12-26: "give each card a minimum width that looks good, it should not be based on the
// time the job lasted"): every card is the same width, placed at its start time. A card that would overlap the one
// before it in the same team's row goes on the next line of that row, so nothing covers anything.
export const CARD_PX = { small: 140, big: 196 } as const;
export const CARD_LINE_PX = { small: 50, big: 62 } as const;
const CARD_GAP_PX = 4;

/** Where each card sits in a team's row: its left edge in pixels and its line (0 = first). */
export function laneLayout(blocks: ReadonlyArray<{ id: number; leftPct: number; width?: number }>, laneWidth: number, cardWidth: number): Map<number, { x: number; line: number }> {
  const placed = new Map<number, { x: number; line: number }>();
  const lineEnds: number[] = [];
  for (const block of [...blocks].sort((a, b) => a.leftPct - b.leftPct || a.id - b.id)) {
    // At its start time, but never hanging past the end of the day's line.
    // A card with a long name is wider (block.width, measured on screen); never narrower than cardWidth.
    const width = Math.max(cardWidth, block.width ?? 0);
    const x = Math.max(0, Math.min((block.leftPct / 100) * laneWidth, laneWidth - width));
    let line = lineEnds.findIndex((end) => end <= x);
    if (line === -1) { line = lineEnds.length; lineEnds.push(0); }
    lineEnds[line] = x + width + CARD_GAP_PX;
    placed.set(block.id, { x, line });
  }
  return placed;
}
