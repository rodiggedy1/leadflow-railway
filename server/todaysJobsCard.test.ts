/**
 * "Today's jobs" card (owner, 2026-12-26: "proceed and build it"): the server reader, Maya's show_todays_jobs, the router
 * query, and the card's view model. Invented data only.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  areaOf, buildTodaysJobs, estimatedMinutes, jobStatus, needsYou, todaysJobsForMaya, type TodaysJobRow,
} from "./todaysJobsCard";
import {
  blockTimes, buildCardView, CLIENT_PORTRAITS, customerPortrait, lookOf, LOOKS, matchesFilter, type CardData,
} from "../client/src/baseboard/todaysJobsModel";
import { todaysJobsFromMetadata } from "../client/src/baseboard/TodaysJobsCard";

const read = (path: string) => readFileSync(join(__dirname, "..", path), "utf8");
// 2026-12-26 at 12:25 PM New York time (EST, UTC-5).
const NOW = Date.parse("2026-12-26T17:25:00Z");
const at = (hhmm: string) => `2026-12-26T${hhmm}:00-05:00`;
const row = (over: Partial<TodaysJobRow>): TodaysJobRow => ({
  id: 1, bookingId: 10, customerName: "Nora Pike", jobAddress: "1 Elm St, Bethesda, MD 20814", serviceDateTime: at("09:00"),
  serviceName: "Standard Cleaning", bedrooms: 2, teamName: "Team Ana", bookingStatus: "scheduled",
  progressStatus: null, etaTimestamp: null, arrivedAt: null, startedAt: null, progressUpdatedAt: null, ...over,
});

describe("reader: statuses, late, no check-in, area, counts", () => {
  it("uses the Day Board's status names", () => {
    expect(jobStatus("scheduled", null)).toBe("not_started");
    expect(jobStatus("completed", null)).toBe("completed");
    expect(jobStatus("scheduled", "wrapping_up")).toBe("finishing_up");
    expect(jobStatus("scheduled", "issue_at_property")).toBe("issue");
    expect(jobStatus("scheduled", "no_show")).toBe("issue");
    expect(jobStatus("scheduled", "on_the_way")).toBe("on_the_way");
    expect(jobStatus("scheduled", "something_new")).toBe("not_started");
  });
  it("the Day Board's estimated length and the town, never the street", () => {
    expect(estimatedMinutes("Deep Cleaning", 3)).toBe(195);
    expect(estimatedMinutes("Standard Cleaning", 2)).toBe(105);
    expect(estimatedMinutes("Office", null)).toBe(130);
    expect(areaOf("12 Oak St, Chevy Chase, MD 20815")).toBe("Chevy Chase");
    expect(areaOf("12 Oak St")).toBeNull();
    expect(areaOf(null)).toBeNull();
  });
  it("late from the team's ETA (more than 5 minutes), only before they arrive", () => {
    const card = buildTodaysJobs("2026-12-26", [
      row({ id: 1, serviceDateTime: at("12:30"), progressStatus: "on_the_way", etaTimestamp: Date.parse(at("12:55")) }),
      row({ id: 2, serviceDateTime: at("12:30"), progressStatus: "on_the_way", etaTimestamp: Date.parse(at("12:34")), teamName: "Team Bo" }),
      row({ id: 3, serviceDateTime: at("11:00"), progressStatus: "arrived", etaTimestamp: Date.parse(at("11:40")), teamName: "Team Cy" }),
    ], NOW);
    expect(card.jobs.map((job) => job.lateMinutes)).toEqual([25, null, null]);
    expect(card.jobs.map(needsYou)).toEqual([true, false, false]);
  });
  it("no check-in: no tap at all more than 15 minutes after the booked time", () => {
    const card = buildTodaysJobs("2026-12-26", [
      row({ id: 1, serviceDateTime: at("12:00") }),
      row({ id: 2, serviceDateTime: at("12:15") }),
      row({ id: 3, serviceDateTime: at("12:00"), progressStatus: "on_the_way" }),
    ], NOW);
    expect(card.jobs.map((job) => job.noCheckinMinutes)).toEqual([25, null, null]);
  });
  it("no team: Unassigned or empty becomes null and needs someone until done", () => {
    const card = buildTodaysJobs("2026-12-26", [row({ id: 1, teamName: "Unassigned" }), row({ id: 2, teamName: " " }), row({ id: 3, teamName: null, bookingStatus: "completed" })], NOW);
    expect(card.jobs.map((job) => job.teamName)).toEqual([null, null, null]);
    expect(card.jobs.map(needsYou)).toEqual([true, true, false]);
  });
  it("counts the same way the card shows them", () => {
    const card = buildTodaysJobs("2026-12-26", [
      row({ id: 1, bookingStatus: "completed" }), row({ id: 2, progressStatus: "in_progress" }), row({ id: 3, progressStatus: "arrived" }),
      row({ id: 4, progressStatus: "on_the_way" }), row({ id: 5, progressStatus: "running_late" }), row({ id: 6, serviceDateTime: at("15:00") }),
    ], NOW);
    expect(card.counts).toEqual({ total: 6, done: 1, cleaning: 2, onTheWay: 2, toStart: 1, needYou: 1 });
    expect(card.jobs[0].customerName).toBe("Nora Pike");
    expect(card.jobs[0].area).toBe("Bethesda");
  });
  it("Maya gets counts, who needs someone and where each team is, in words", () => {
    const card = buildTodaysJobs("2026-12-26", [
      row({ id: 1, serviceDateTime: at("12:30"), progressStatus: "on_the_way", etaTimestamp: Date.parse(at("12:55")) }),
      row({ id: 2, teamName: "Team Bo", progressStatus: "in_progress", customerName: "Lee Park" }),
    ], NOW);
    const summary = todaysJobsForMaya(card);
    expect(summary).toMatchObject({ jobs: 2, cleaningNow: 1, onTheWay: 1 });
    expect(summary.needAttention).toEqual(["Nora Pike (12:30 PM, Bethesda): Team Ana running about 25 min late, ETA 12:55 PM"]);
    expect(summary.teamsNow).toEqual(["Team Ana: on the way at Nora Pike", "Team Bo: in progress at Lee Park"]);
  });
});

describe("wiring: read-only, the Day Board's permission, Maya's tool", () => {
  it("the reader only reads (no insert, update, delete or send)", () => {
    const source = read("server/todaysJobsCard.ts");
    expect(source).not.toMatch(/\.(insert|update|delete)\(|sendSms|sendEmail|startCall|requestEta/);
  });
  it("the router query uses the Day Board's procedure", () => {
    expect(read("server/leadflowJobsRouter.ts")).toMatch(/todaysJobsCard: dayBoardProcedure\.query\(/);
  });
  it("Maya's tool is read-only, on the Schedule page, has a doing label, and puts the card on her reply", () => {
    const tools = read("server/maya/tools.ts");
    expect(tools).toMatch(/\{ name: "show_todays_jobs"/);
    expect(tools).toMatch(/const READ_ONLY = \[[^\]]*"show_todays_jobs"/);
    expect(tools).toMatch(/todaysJobs: \(\) => todaysJobsCard/);
    expect(read("server/maya/pageAccess.ts")).toMatch(/show_todays_jobs: "schedule"/);
    expect(read("server/maya/doingLabels.ts")).toMatch(/show_todays_jobs: /);
    const chat = read("server/maya/chat.ts");
    expect(chat).toContain("if (options.todaysJobs) metadata.todaysJobs = options.todaysJobs;");
    expect(chat.match(/todaysJobs: tools\.todaysJobs\?\.\(\) \?\? null/g)?.length).toBe(2);
  });
  it("the board shows the card under Maya's reply; it has no send or call buttons", () => {
    expect(read("client/src/pages/CommandChatExactLive.tsx")).toMatch(/todaysJobs && <TodaysJobsCard meta=\{todaysJobs\}/);
    const card = read("client/src/baseboard/TodaysJobsCard.tsx");
    expect(card).toContain("trpc.leadflowJobs.todaysJobsCard.useQuery");
    expect(card).not.toMatch(/useMutation|requestEta|sendDayBoardMessage/);
  });
});

describe("card: pictures, metadata, starting small", () => {
  it("the same customer pictures, picked the same way, as the Day Board", () => {
    const dayBoard = read("client/src/pages/DayBoardExactLive.tsx");
    for (const url of CLIENT_PORTRAITS) expect(dayBoard).toContain(url);
    expect(dayBoard.match(/files\.manuscdn\.com\/user_upload_by_module\/session_file\/310519663254023424\/\w+\.png/g)?.length).toBeGreaterThanOrEqual(CLIENT_PORTRAITS.length);
    expect(customerPortrait("Nora Pike")).toBe(customerPortrait("Nora Pike"));
    expect(CLIENT_PORTRAITS).toContain(customerPortrait(null));
  });
  it("reads the card's details from a message", () => {
    expect(todaysJobsFromMetadata(JSON.stringify({ todaysJobs: { date: "2026-12-26", askedBy: "Sam" } }))).toEqual({ date: "2026-12-26", askedBy: "Sam" });
    expect(todaysJobsFromMetadata(JSON.stringify({ followUps: true }))).toBeNull();
    expect(todaysJobsFromMetadata("{todaysJobs")).toBeNull();
    expect(todaysJobsFromMetadata(null)).toBeNull();
  });
  it("starts small (owner 2026-12-26): the full view opens only with Expand, and the agent builds the board until the data arrives", () => {
    const card = readFileSync(join(__dirname, "../client/src/baseboard/TodaysJobsCard.tsx"), "utf8");
    expect(card).not.toMatch(/shouldAutoOpen|sessionStorage|AUTO_OPEN/);
    expect(card).toContain('const [host, setHost] = useState<HTMLElement | null>(null);'); // closed at first
    expect(card).toContain('if (!data && query.isLoading) return <BoardBuilding agent={agent} title="Today\'s jobs"');
    const page = readFileSync(join(__dirname, "../client/src/pages/CommandChatExactLive.tsx"), "utf8");
    expect(page).toContain("{agent && todaysJobs && <TodaysJobsCard meta={todaysJobs} agent={from} />}");
  });
  it("Paper look (owner 2026-12-26: \"let's go with B. paper\"): hairlines, flat tints, no moving stripes, every element kept", () => {
    const card = readFileSync(join(__dirname, "../client/src/baseboard/TodaysJobsCard.tsx"), "utf8");
    const css = readFileSync(join(__dirname, "../client/src/baseboard/todays-jobs.css"), "utf8");
    // Same pieces as before: header, tag, Expand, done count, counts, bar, chips, timeline, legend, footer buttons.
    for (const piece of ['className="tj-head-icon"', "<h3>Today's jobs</h3>", '"All on track"', 'aria-label="Expand to the full board"', "<Progress view={view} />",
      'className="tj-chips"', "<Timeline view={view} big={false}", 'className="tj-legend"', "Tap a job for details · updates by itself", ">Expand</button>", ">Open Day Board</a>"]) expect(card).toContain(piece);
    // Flat job blocks: tint, no outline (dashed only with no team), no edge bar, a still progress fill.
    expect(card).toContain("background: L.bg,");
    // Exactly the Paper demo's colours (owner: "the card has to look EXACTLY like your B. Paper demo").
    expect(LOOKS.completed).toMatchObject({ color: "#2f6b45", bg: "#f1f5f2" });
    expect(LOOKS.in_progress).toMatchObject({ color: "#3f9a62", bg: "#eaf4ee" });
    expect(LOOKS.arrived).toMatchObject({ color: "#2a8585", bg: "#e8f3f3" });
    expect(LOOKS.not_started).toMatchObject({ color: "#8f8f8a", bg: "#f4f4f2" });
    expect([LOOKS.on_the_way.color, LOOKS.late.color, LOOKS.no_checkin.color, LOOKS.unassigned.color]).toEqual(["#3b6fd4", "#c2821a", "#c4453c", "#7a68c9"]);
    expect(css).toContain(".tj-legend { display: flex; flex-wrap: wrap; gap: 8px 18px; padding: 10px 14px; background: #fafaf8; }");
    expect(css).toContain(".tj-card .tj-head .tj-icon { width: 32px; height: 32px; border: 1px solid #e2e2de;");
    expect(card).toContain('borderColor: block.look === "unassigned" ? L.color + "99" : "transparent"');
    // The small card shows flat tints like the demo; the progress fill stays in the full view.
    expect(card).toContain('{big && L.fill && <span className="tj-fill" style={{ width: `${block.fillPct}%`, background: L.color + "14" }} />}');
    expect(card).not.toContain("tj-job-edge");
    // Dark initials with the status ring; the Unassigned row keeps its colour.
    expect(card).toContain('background: row.key === "__unassigned" ? row.color : "#2b2b2b", boxShadow: `0 0 0 2px #fff, 0 0 0 ${big ? 4 : 3.5}px ${row.ring}`');
    expect(css).toContain("border: 1px solid #e2e2de; border-radius: 8px;");
    expect(css).not.toMatch(/tj-stripes|tj-glow|box-shadow: 0 1px 2px rgba\(30,30,28,\.04\), 0 8px 24px/);
    expect(css).toContain(".tj-bar { display: flex; gap: 2px; height: 4px; }");
    expect(css).toContain("border: 1px solid #c4453c; border-radius: 99px; background: #fff; color: #c4453c;");
    expect(css).toContain(".tj-card > .tj-foot { margin: 2px -22px 0; padding: 14px 22px; border-top: 1px solid #e8e8e4; }");
    expect(css).toContain(":is(.tj-card, .tj-full) .tj-btn.tj-main { background: #2b2b2b;");
    // As wide as the demo (owner: "make it wider like the demo"); still shrinks on a narrow screen.
    expect(css).toContain(".tj-card { box-sizing: border-box; width: 100%; max-width: 860px;");
    expect(css).toContain(".tj-team-col { flex: none; width: 184px; }");
    // Job blocks as in the Paper demo: status dot, photo, "Nora K.", tick after the name, 3px gap, hourly marks.
    expect(card).toContain('<span className="tj-job-dot" style={{ background: L.color }} />');
    // Full first and last name on every card (owner, 2026-12-26), never "Nora K.".
    expect(card).toContain("<span>{block.who}</span>");
    expect(card).not.toContain("shortName(");
    // Owner (2026-12-26): every card one width that looks good, not the time the job lasted.
    expect(card).toContain("left: spot ? spot.x : `${block.leftPct}%`, width: \"max-content\", minWidth: width, maxWidth, background: L.bg,");
    expect(card).not.toContain("width: `calc(${block.widthPct}% - 3px)`");
    expect(css).toContain(".tj-row { display: flex; min-height: 62px;");
    expect(css).toContain("font-size: 12.5px; font-weight: 600; line-height: 1.3; color: #111; }");
  });

});

describe("card view: rows, blocks, needs you, details", () => {
  const data = (rows: TodaysJobRow[]): CardData => buildTodaysJobs("2026-12-26", rows, NOW) as CardData;
  const day = data([
    row({ id: 1, teamName: "Team Ana", serviceDateTime: at("09:00"), bookingStatus: "completed", progressStatus: "completed", progressUpdatedAt: new Date(at("10:50")), arrivedAt: new Date(at("09:05")) }),
    row({ id: 2, teamName: "Team Ana", serviceDateTime: at("12:30"), progressStatus: "on_the_way", etaTimestamp: Date.parse(at("12:55")), customerName: "Lee Park", jobAddress: "2 Oak St, Rockville, MD" }),
    row({ id: 3, teamName: "Team Bo", serviceDateTime: at("11:00"), progressStatus: "in_progress", arrivedAt: new Date(at("11:02")), startedAt: new Date(at("11:05")) }),
    row({ id: 4, teamName: "Unassigned", serviceDateTime: at("15:00"), customerName: "Ivy Chen" }),
    row({ id: 5, teamName: "Team Cy", serviceDateTime: at("12:00"), customerName: "Max Ruiz" }),
  ]);
  it("one row per team in start order, then Unassigned; where each team is, in words", () => {
    const view = buildCardView(day, NOW, "all", null);
    expect(view.rows.map((r) => r.name)).toEqual(["Team Ana", "Team Bo", "Team Cy", "Unassigned"]);
    expect(view.rows.map((r) => r.state)).toEqual([
      "25 min late to Lee Park, ETA 12:55 PM", "Cleaning at Nora Pike, Bethesda", "No check-in for Max Ruiz (due 12:00 PM)", "1 job needs a team",
    ]);
    expect(view.attention.map((a) => a.look)).toEqual(["late", "unassigned", "no_checkin"]);
    expect(view.counts.total).toBe(5);
  });
  it("blocks: the late job sits at the ETA with the booked time behind it; the hours cover the day", () => {
    const view = buildCardView(day, NOW, "all", null);
    const late = view.rows[0].blocks[1];
    expect(late.look).toBe("late");
    expect(late.late).toBe("+25m");
    expect(late.time).toBe("12:55 PM");
    expect(late.ghost).not.toBeNull();
    expect(view.rows[0].blocks[0].look).toBe("completed");
    expect(view.rangeStartH).toBe(7.5);
    expect(view.ticks[0].label).toBe("8 AM");
    expect(view.nowPct).toBeGreaterThan(0);
    expect(view.nowPct).toBeLessThan(100);
  });
  it("filters dim the other jobs; Needs you and On site pick the right ones", () => {
    expect(matchesFilter("late", "needs")).toBe(true);
    expect(matchesFilter("in_progress", "needs")).toBe(false);
    expect(matchesFilter("in_progress", "onsite")).toBe(true);
    const view = buildCardView(day, NOW, "onsite", null);
    expect(view.rows.flatMap((r) => r.blocks).filter((b) => !b.dim).map((b) => b.id)).toEqual([3]);
  });
  it("job details: expected line and the team-app taps it has", () => {
    const view = buildCardView(day, NOW, "all", 3);
    expect(view.selected?.expect).toMatch(/^On site since 11:02 AM · done about /);
    expect(view.selected?.taps.map((t) => [t.label, t.time, t.done])).toEqual([
      ["On the Way", "done", true], ["Arrived", "11:02 AM", true], ["In Progress", "11:05 AM", true], ["Completed", "—", false],
    ]);
    const missing = buildCardView(day, NOW, "all", 5).selected!;
    expect(missing.taps[0]).toMatchObject({ missing: true, time: "missing" });
    expect(buildCardView(day, NOW, "all", 4).selected?.taps).toEqual([]);
  });
  it("finished job's block ends at the Completed tap; no team wins over every other look", () => {
    const done = day.jobs[0];
    expect(lookOf(done)).toBe("completed");
    expect(blockTimes(done, "completed")!.toMs).toBe(Date.parse(at("10:50")));
    expect(lookOf({ ...day.jobs[1], teamName: null })).toBe("unassigned");
  });
});

describe("client card width (owner, 2026-12-26: not the time the job lasted)", () => {
  it("every card is the same width at its start time; an overlapping one goes on the next line", async () => {
    const { laneLayout } = await import("../client/src/baseboard/todaysJobsModel");
    // A 700px day line, 140px cards: 9:00 (10%), 9:30 (15%, would overlap) and 1 PM (60%).
    const spots = laneLayout([{ id: 1, leftPct: 10 }, { id: 2, leftPct: 15 }, { id: 3, leftPct: 60 }], 700, 140);
    expect(spots.get(1)).toEqual({ x: 70, line: 0 });
    expect(spots.get(2)).toEqual({ x: 105, line: 1 });
    expect(spots.get(3)).toEqual({ x: 420, line: 0 });
  });
  it("a card near the end of the day never hangs past the line", async () => {
    const { laneLayout } = await import("../client/src/baseboard/todaysJobsModel");
    expect(laneLayout([{ id: 1, leftPct: 98 }], 700, 140).get(1)).toEqual({ x: 560, line: 0 });
  });
  it("a card with a long full name is wider, and the next card moves to make room", async () => {
    const { laneLayout } = await import("../client/src/baseboard/todaysJobsModel");
    const spots = laneLayout([{ id: 1, leftPct: 10, width: 220 }, { id: 2, leftPct: 40 }], 700, 140);
    expect(spots.get(1)).toEqual({ x: 70, line: 0 });
    expect(spots.get(2)).toEqual({ x: 280, line: 1 });
  });
});
