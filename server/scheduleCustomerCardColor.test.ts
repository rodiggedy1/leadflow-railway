import { describe, expect, it } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const root = path.resolve(import.meta.dirname, "..");
const cssPath = "client/src/pages/schedule-crm-exact-live.css";
const read = (relativePath: string) => fs.readFileSync(path.join(root, relativePath), "utf8");
const baselineCommit = "166ab595dfd7730dad3da1b6ba5ab03fc767c918";
const baselineCss = execFileSync("git", ["show", `${baselineCommit}:${cssPath}`], { cwd: root, encoding: "utf8" });

const newColorBlock = `/* All customer cards share the same brown surface, independent of job or interaction state. */
.schedule-crm-exact-live .scr-job-card,
.schedule-crm-exact-live .scr-job-card:hover,
.schedule-crm-exact-live .scr-job-card.is-selected,
.schedule-crm-exact-live .scr-job-card.is-conflict { background: #2b201e; }

`;

const protectedBaselineHashes: Record<string, string> = {
  "client/src/pages/LeadflowScheduleCRMExactLive.tsx": "2b0c38bd4bc1f8b729928d2d9fe6a31a8ec1ec1acfa8a87a82cbc643908bb6c3",
  "client/src/components/LeadflowScheduleMap.tsx": "40fc78dd10c7de5f7d37d3248493d2e2ec449d9495bf56562ceb510c5f9a6886",
  "server/leadflowScheduleRouter.ts": "04dee4e6e8a5716afaa1e762e0f54ba5aeddd7078c5748255aa1fc997a22a605",
  "server/leadflowScheduleAssignmentDefaults.ts": "e1e77768e24889430e528f2dc5ec21329694d45f81edd431be5e0ccdcbec585a",
  "server/leadflowScheduleCallsRouter.ts": "216340489c7e6eec9afacfb94ff006e212e4abab9ef17e5e4c45117af713be61",
  "client/src/pages/schedule-crm-review.css": "59f71a787bf16a65613ed34510191c02c88fef0a870313a7a9061995f6a84ce4",
  "client/src/pages/schedule-card-density.css": "4f8c41a718be0c1bdb2913082e099cfcaca161d3c47a81f3be472e818b2a644f",
  "client/src/pages/schedule-palette-balance.css": "5bd60ecd8d1ac06e17fe229a3467e98ba39622675f630ce29fa50a7657f5c154",
  "client/src/pages/schedule-identity-portraits.css": "b9007109671acdd6ee1742f1c5945c3c526019c9aea26c00889d54a673b096c3",
  "client/src/pages/schedule-leads-cohesion.css": "d11781b01c593d501bcf680ee5821ece83c54c8637e92f57c041a873abfbf255",
};

const sha256 = (value: string) => crypto.createHash("sha256").update(value).digest("hex");
/**
 * Owner-approved later change (2026-12-11, customer drawer shows the old schedule's history, calls and messages):
 * these exact [now, before] edits are put back before the hash check, so every other line stays pinned.
 */
const approvedClientProfileChanges: Record<string, Array<[string, string]>> = {
 "client/src/pages/LeadflowScheduleCRMExactLive.tsx": [
  [
   "  ChevronRight,\n  Crown,\n",
   "  ChevronRight,\n"
  ],
  [
   "import { trpc } from \"@/lib/trpc\";\nimport ScheduleClientHistory from \"@/components/ScheduleClientHistory\";\n",
   "import { trpc } from \"@/lib/trpc\";\n"
  ],
  [
   "  checklistItems?: string | null;\n  jobTotalCents?: number | null;\n",
   "  checklistItems?: string | null;\n"
  ],
  [
   "  });\n  const profileQuery = trpc.leadflowSchedule.clientProfile.useQuery({ jobId: job?.id ?? 0 }, { enabled: Boolean(job), staleTime: 60_000, refetchOnWindowFocus: false });\n",
   "  });\n"
  ],
  [
   "  const name = customerName(job);\n  const profile = profileQuery.data && profileQuery.data.jobId === job.id ? profileQuery.data : null;\n  const history = profile?.history ?? job.clientHistory ?? null;\n  const size = [job.bedrooms ? `${job.bedrooms} bed` : null, job.bathrooms ? `${job.bathrooms} bath` : null].filter(Boolean).join(\" · \");\n",
   "  const name = customerName(job);\n  const history = job.clientHistory;\n"
  ],
  [
   "      <aside className=\"scr-client-drawer\" onClick={event => event.stopPropagation()} aria-label=\"Customer schedule profile\">\n        <header><div className=\"scr-client-identity\"><CustomerPortrait name={name} detail /><div><span className=\"scr-overline\">CLIENT PROFILE</span><h2>{name}{profile?.isVip && <span className=\"scr-vip-badge\"><Crown />VIP</span>}</h2><p><MapPin size={13} />{job.jobAddress || \"Address unavailable\"}</p></div></div><button type=\"button\" aria-label=\"Close customer profile\" onClick={onClose}><X /></button></header>\n",
   "      <aside className=\"scr-client-drawer\" onClick={event => event.stopPropagation()} aria-label=\"Customer schedule profile\">\n        <header><div className=\"scr-client-identity\"><CustomerPortrait name={name} detail /><div><span className=\"scr-overline\">CLIENT PROFILE</span><h2>{name}</h2><p><MapPin size={13} />{job.jobAddress || \"Address unavailable\"}</p></div></div><button type=\"button\" aria-label=\"Close customer profile\" onClick={onClose}><X /></button></header>\n"
  ],
  [
   "          <section className=\"scr-client-stats\"><div><b>{history?.totalBookings ?? \"—\"}</b><span>Cleanings</span></div><div><b>{history ? `$${history.lifetimeValue.toLocaleString()}` : \"—\"}</b><span>Lifetime</span></div><div><b>{history ? `$${history.avgPrice}` : \"—\"}</b><span>Avg / visit</span></div><div><b>{history?.usualTeam || job.assignment?.teamName || \"—\"}</b><span>Usual team</span></div></section>\n          <section><h3><CalendarDays />This Job</h3><div className=\"scr-detail-grid\"><article><label>Service</label><b>{service(job)}</b></article><article><label>Scheduled</label><b>{dateTimeLabel(job.serviceDateTime)}</b></article><article><label>Frequency</label><b>{frequency(job)}</b></article><article><label>Team</label><b>{job.assignment?.teamName || \"Unassigned\"}</b></article>{size && <article><label>Size</label><b>{size}</b></article>}{job.jobTotalCents != null && job.jobTotalCents > 0 && <article><label>Revenue</label><b className=\"scr-revenue\">${(job.jobTotalCents / 100).toLocaleString(\"en-US\", { minimumFractionDigits: job.jobTotalCents % 100 ? 2 : 0, maximumFractionDigits: 2 })}</b></article>}</div></section>\n",
   "          <section className=\"scr-client-stats\"><div><b>{history?.totalBookings ?? \"—\"}</b><span>Cleanings</span></div><div><b>{history ? `$${history.lifetimeValue.toLocaleString()}` : \"—\"}</b><span>Lifetime</span></div><div><b>{history ? `$${history.avgPrice}` : \"—\"}</b><span>Avg / visit</span></div><div><b>{history?.usualTeam || job.assignment?.teamName || \"—\"}</b><span>Usual team</span></div></section>\n          <section><h3><CalendarDays />This Job</h3><div className=\"scr-detail-grid\"><article><label>Service</label><b>{service(job)}</b></article><article><label>Scheduled</label><b>{dateTimeLabel(job.serviceDateTime)}</b></article><article><label>Frequency</label><b>{frequency(job)}</b></article><article><label>Team</label><b>{job.assignment?.teamName || \"Unassigned\"}</b></article></div></section>\n"
  ],
  [
   "          {(job.customerNotes || job.staffNotes || job.adminNotes || checklist.length > 0) && <section><h3><FileText />Notes & checklist</h3>{job.customerNotes && <div className=\"scr-note-card\"><label>Customer notes</label><p>{job.customerNotes}</p></div>}{job.staffNotes && <div className=\"scr-note-card\"><label>Staff notes</label><p>{job.staffNotes}</p></div>}{job.adminNotes && <div className=\"scr-note-card\"><label>Admin notes</label><p>{job.adminNotes}</p></div>}{checklist.length > 0 && <div className=\"scr-checklist\">{checklist.map((item, index) => <span key={`${item.text}-${index}`}>{item.checked ? \"✓\" : \"○\"} {item.text}</span>)}</div>}</section>}\n",
   "          {(job.customerNotes || job.staffNotes || job.adminNotes || checklist.length > 0) && <section><h3><FileText />Notes & checklist</h3>{job.customerNotes && <div className=\"scr-note-card\"><label>Customer notes</label><p>{job.customerNotes}</p></div>}{job.staffNotes && <div className=\"scr-note-card\"><label>Staff notes</label><p>{job.staffNotes}</p></div>}{job.adminNotes && <div className=\"scr-note-card\"><label>Admin notes</label><p>{job.adminNotes}</p></div>}{checklist.length > 0 && <div className=\"scr-checklist\">{checklist.map((item, index) => <span key={`${item.text}-${index}`}>{item.checked ? \"✓\" : \"○\"} {item.text}</span>)}</div>}</section>}\n          {job.recentCalls && job.recentCalls.length > 0 && <section><h3><Phone />Recent calls</h3>{job.recentCalls.map((call, index) => <div className=\"scr-call-card\" key={`${call.step}-${index}`}><b>{call.step.replaceAll(\"_\", \" \")} <i>{call.outcome}</i></b><p>{call.transcript || call.summary || \"No call summary available.\"}</p></div>)}</section>}\n"
  ],
  [
   "          {history?.aiMemoryBullets && history.aiMemoryBullets.length > 0 && <section><h3><Sparkles />AI memory</h3><ul className=\"scr-memory\">{history.aiMemoryBullets.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul></section>}\n          {profile ? <ScheduleClientHistory profile={profile} />\n            : profileQuery.isError ? <section><p className=\"scr-profile-state\">Customer history couldn't be loaded. Close and open the customer again.</p></section>\n            : <section><p className=\"scr-profile-state\">Loading customer history…</p></section>}\n",
   "          {history?.aiMemoryBullets && history.aiMemoryBullets.length > 0 && <section><h3><Sparkles />AI memory</h3><ul className=\"scr-memory\">{history.aiMemoryBullets.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul></section>}\n"
  ]
 ],
 "server/leadflowScheduleRouter.ts": [
  [
   "import { bookingTeamDefault, readBookingAssignmentsForSchedule } from \"./leadflowScheduleAssignmentDefaults\";\nimport { readScheduleClientProfile } from \"./scheduleClientProfile\";\n",
   "import { bookingTeamDefault, readBookingAssignmentsForSchedule } from \"./leadflowScheduleAssignmentDefaults\";\n"
  ],
  [
   "    }),\n\n  /** The customer drawer's history, calls and messages for one job (owner, 2026-12-11). Reads only. */\n  clientProfile: agentProcedure\n    .input(z.object({ jobId: z.number().int().positive() }))\n    .query(async ({ input }) => readScheduleClientProfile(await requireDb(), input.jobId)),\n",
   "    }),\n"
  ]
 ]
};
const withoutApprovedChanges = (relativePath: string, source: string) => (approvedClientProfileChanges[relativePath] ?? []).reduce((text, [now, before]) => {
  expect(text.split(now).length - 1, `${relativePath}: approved change present exactly once`).toBe(1);
  return text.replace(now, () => before);
}, source);

describe("Schedule customer-card color-only override", () => {
  it("covers normal, hover, selected, and conflict card states with the same scoped brown", () => {
    const css = read(cssPath);
    expect(css.match(new RegExp(newColorBlock.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"))).toHaveLength(1);

    const rule = newColorBlock.slice(newColorBlock.indexOf(".schedule-crm-exact-live"));
    const [selectorText, declarationText] = rule.slice(0, -1).split(" {");
    expect(selectorText.split(",\n")).toEqual([
      ".schedule-crm-exact-live .scr-job-card",
      ".schedule-crm-exact-live .scr-job-card:hover",
      ".schedule-crm-exact-live .scr-job-card.is-selected",
      ".schedule-crm-exact-live .scr-job-card.is-conflict",
    ]);
    expect(declarationText.trim()).toBe("background: #2b201e; }");
  });

  it("has no color override properties beyond the one background declaration", () => {
    const rule = newColorBlock.slice(newColorBlock.indexOf(".schedule-crm-exact-live"));
    const declaration = rule.slice(rule.indexOf("{") + 1, rule.lastIndexOf("}"));
    expect(declaration.match(/[\w-]+\s*:/g)).toEqual(["background:"]);
    expect(declaration.trim()).toBe("background: #2b201e;");
  });

  it("removes exactly the new block back to the pinned CSS baseline and preserves protected sources", () => {
    const css = read(cssPath);
    expect(css.replace(newColorBlock, "")).toBe(baselineCss);

    for (const [relativePath, expectedHash] of Object.entries(protectedBaselineHashes)) {
      expect(sha256(withoutApprovedChanges(relativePath, read(relativePath))), relativePath).toBe(expectedHash);
    }
  });
});
