import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { addressArea, addressOpenForStatus, lockJobFields, notesOpenForStatus } from "./portalJobLock";
import { lateEtaTimestamp, runningLateText } from "./cleanerPortalProgressRouter";
import { forTeam } from "./cleanerPortalReadOnlyRouter";
import { ETA_CHOICES, LATE_CHOICES, clockIn, directionsUrl, lateClock, leaveBy, placeLine } from "../client/src/pages/cleanerPortalEta";

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");

// Invented job.
const job = { address: "12 Elm Street, Bethesda, MD 20814", customerNotes: "Door code 4455. Dog in back room.", staffNotes: "Use the side door." };

describe("Team portal ETA flow: what a team sees by status (owner, 2026-12-26)", () => {
  it("shows only the town before Start driving, and no entry details or instructions", () => {
    for (const status of ["assigned", null, undefined, "", "anything_else"]) {
      const locked = lockJobFields(status, job);
      expect(locked).toEqual({ address: "Bethesda, MD 20814", area: "Bethesda, MD 20814", addressLocked: true, customerNotes: null, staffNotes: null, notesLocked: true });
      expect(JSON.stringify(locked)).not.toContain("Elm");
      expect(JSON.stringify(locked)).not.toContain("4455");
    }
  });

  it("opens the street address on Start driving and Running late, but keeps entry details locked", () => {
    for (const status of ["on_the_way", "running_late"]) {
      const locked = lockJobFields(status, job);
      expect(locked.address).toBe(job.address);
      expect(locked.addressLocked).toBe(false);
      expect(locked.customerNotes).toBeNull();
      expect(locked.staffNotes).toBeNull();
      expect(locked.notesLocked).toBe(true);
    }
  });

  it("opens entry details and instructions once the team has arrived, and keeps them open through the job", () => {
    for (const status of ["arrived", "in_progress", "finishing_up", "wrapping_up", "issue_at_property"]) {
      const locked = lockJobFields(status, job);
      expect(locked.address).toBe(job.address);
      expect(locked.customerNotes).toBe(job.customerNotes);
      expect(locked.staffNotes).toBe(job.staffNotes);
      expect(locked.notesLocked).toBe(false);
    }
    expect(addressOpenForStatus("arrived")).toBe(true);
    expect(notesOpenForStatus("on_the_way")).toBe(false);
  });

  it("locks the street address again after the job is completed", () => {
    const locked = lockJobFields("completed", job);
    expect(locked.address).toBe("Bethesda, MD 20814");
    expect(locked.customerNotes).toBeNull();
  });

  it("finds the town from common address shapes and never returns the street", () => {
    expect(addressArea("12 Elm Street, Bethesda, MD 20814")).toBe("Bethesda, MD 20814");
    expect(addressArea("12 Elm Street, Bethesda, MD")).toBe("Bethesda, MD");
    expect(addressArea("12 Elm Street, Apt 4, Chevy Chase, MD 20815, USA")).toBe("Chevy Chase, MD 20815");
    expect(addressArea("12 Elm Street, Rockville")).toBe("Rockville");
    expect(addressArea("12 Elm Street")).toBe("");
    expect(addressArea(null)).toBe("");
  });

  it("applies the lock to every Today, Tomorrow and This week job the portal returns", () => {
    const portalJob = { jobStatus: "assigned", address: job.address, customerNotes: job.customerNotes, staffNotes: job.staffNotes, customerName: "Dana E." };
    expect(forTeam(portalJob)).toMatchObject({ address: "Bethesda, MD 20814", customerNotes: null, staffNotes: null, addressLocked: true, notesLocked: true, customerName: "Dana E." });
    const router = read("server/cleanerPortalReadOnlyRouter.ts");
    const lists = router.slice(router.indexOf("getMyJobsToday:"), router.indexOf("getMyTeamSchedule"));
    expect(lists.match(/forTeam\(portalJob\(/g)?.length).toBe(3);
  });

  it("leaves Instinct's view of today's jobs unchanged (separate item for the owner)", () => {
    const router = read("server/cleanerPortalReadOnlyRouter.ts");
    const reader = router.slice(router.indexOf("export async function readCleanerJobsToday"), router.indexOf("export const cleanerPortalReadOnlyRouter"));
    expect(reader).toContain("portalJob(");
    expect(reader).not.toContain("forTeam(");
  });

  it("locks the older team job routes and the message panel the same way", () => {
    const legacy = read("server/cleanerRouter.ts");
    expect(legacy.match(/jobs\.map\(lockLegacyJob\)/g)?.length).toBe(4);
    expect(legacy).toContain("if (!job.checklistItems || !notesOpenForStatus(job.jobStatus))");
    expect(legacy).toContain("const customerNotes = notesOpenForStatus(job.jobStatus) ? job.customerNotes ?? null : null;");
    const messages = read("server/cleanerPortalMessagesRouter.ts");
    expect(messages).toContain("lockJobFields(progress[0]?.jobStatus");
  });
});

describe("Start driving, Running late and today-only", () => {
  it("offers 10, 15, 20, 30, 45 and 60 minutes, and +10/15/20/30 when late", () => {
    expect([...ETA_CHOICES]).toEqual([10, 15, 20, 30, 45, 60]);
    expect([...LATE_CHOICES]).toEqual([10, 15, 20, 30]);
    const progress = read("server/cleanerPortalProgressRouter.ts");
    for (const minutes of ETA_CHOICES) expect(progress).toMatch(new RegExp(`ETA_CHOICES: readonly number\\[\\] = \\[[^\\]]*\\b${minutes}\\b`));
    expect(progress).toContain("const LATE_CHOICES: readonly number[] = [10, 15, 20, 30];");
  });

  it("sends Instinct's existing running-late text, word for word", () => {
    const text = runningLateText("Dana Evans", "10:40 AM");
    expect(text).toBe("Hi Dana! Your cleaning team is running a little behind and now expects to arrive around 10:40 AM. Thank you for your patience — we'll keep you updated.");
    const existing = read("server/fieldMgmtEngine.ts");
    expect(existing).toContain("Your cleaning team is running a little behind and now expects to arrive around ${etaTimeStr}. ` +");
    expect(existing).toContain("`Thank you for your patience — we'll keep you updated.`;");
  });

  it("adds late minutes to the time the customer was given, or to now if that time has passed", () => {
    const now = Date.UTC(2026, 11, 26, 15, 0);
    expect(lateEtaTimestamp(now + 10 * 60_000, 15, now)).toBe(now + 25 * 60_000);
    expect(lateEtaTimestamp(now - 10 * 60_000, 15, now)).toBe(now + 15 * 60_000);
    expect(lateEtaTimestamp(null, 10, now)).toBe(now + 10 * 60_000);
  });

  it("Running late sends exactly one text per tap, only while on the way, and only for today's job", () => {
    const progress = read("server/cleanerPortalProgressRouter.ts");
    const late = progress.slice(progress.indexOf("runningLate: cleanerProcedure"));
    expect(late).toContain("requireToday(job);");
    expect(late).toContain('if (rows[0]?.jobStatus !== "on_the_way") throw new TRPCError');
    expect(late.match(/notifyClient\(/g)?.length).toBe(1);
    expect(late).toContain("content: runningLateText(job.customerName, etaTimeStr)");
  });

  it("only lets Start driving, I've arrived (portal) and Start job change today's jobs", () => {
    const progress = read("server/cleanerPortalProgressRouter.ts");
    const setEta = progress.slice(progress.indexOf("setEta: cleanerProcedure"), progress.indexOf("markArrived: cleanerProcedure"));
    expect(setEta).toContain("requireToday(job);");
    expect(progress).toContain("markCleanerArrived(ctx.cleaner.cleanerId, input.portalJobKey, { todayOnly: true })");
    const start = progress.slice(progress.indexOf("startJob: cleanerProcedure"), progress.indexOf("runningLate: cleanerProcedure"));
    expect(start).toContain("requireToday(job);");
  });
});

describe("Navigate and the phone screen", () => {
  it("builds Google's documented directions link, and none when there is no address", () => {
    expect(directionsUrl("12 Elm Street, Bethesda, MD 20814")).toBe("https://www.google.com/maps/dir/?api=1&destination=12%20Elm%20Street%2C%20Bethesda%2C%20MD%2020814&travelmode=driving");
    expect(directionsUrl("Apt #4 & Co, Bethesda")).toBe("https://www.google.com/maps/dir/?api=1&destination=Apt%20%234%20%26%20Co%2C%20Bethesda&travelmode=driving");
    expect(directionsUrl("")).toBeNull();
    expect(directionsUrl("   ")).toBeNull();
    expect(directionsUrl(null)).toBeNull();
    expect(read("client/src/pages/CleanerPortalConnected.tsx")).toContain('toast.error("No address on this job: call the office.")');
  });

  it("shows the town on locked cards and the full address once open", () => {
    expect(placeLine({ address: "Bethesda, MD", area: "Bethesda, MD", addressLocked: true })).toBe("Bethesda, MD");
    expect(placeLine({ address: "", area: "", addressLocked: true })).toBe("Area not on file");
    expect(placeLine({ address: "12 Elm Street, Bethesda, MD", addressLocked: false })).toBe("12 Elm Street, Bethesda, MD");
  });

  it("works out the leave-by time as the job time minus 25 minutes", () => {
    expect(leaveBy("10:00 AM")).toBe("9:35 AM");
    expect(leaveBy("1:30 PM")).toBe("1:05 PM");
    expect(leaveBy("12:10 PM")).toBe("11:45 AM");
    expect(leaveBy("12:00 AM")).toBe("11:35 PM");
    expect(leaveBy("")).toBeNull();
    expect(leaveBy("Time pending")).toBeNull();
  });

  it("shows clock times under the tiles", () => {
    const now = Date.UTC(2026, 11, 26, 15, 0); // 10:00 AM in New York
    expect(clockIn(15, now).replace(/\s/g, " ")).toBe("10:15 AM");
    expect(lateClock(now + 20 * 60_000, 10, now).replace(/\s/g, " ")).toBe("10:30 AM");
  });

  it("asks for the previous job's sign-off before completing it and starting to drive", () => {
    const page = read("client/src/pages/CleanerPortalConnected.tsx");
    const flow = page.slice(page.indexOf("const sendEtaAndStartDriving"), page.indexOf("const choosePhotoGroup"));
    expect(flow).toContain("if (!previousSigned) return;");
    expect(flow.indexOf("completePreviousMutation.mutateAsync")).toBeLessThan(flow.indexOf("setEtaMutation.mutate"));
    expect(page).toContain("has no sign-off yet.</b>");
    expect(page).toContain(">Get sign-off</button>");
    expect(page).toContain(">Customer was not home</button>");
    expect(page).toContain("disabled={actionPending || (previousJob !== null && !previousSigned)}");
  });

  it("keeps photos and the customer sign-off section as they were", () => {
    const page = read("client/src/pages/CleanerPortalConnected.tsx");
    expect(page).toContain("<h3>Before & after photos</h3>");
    expect(page).toContain("Save customer sign-off");
    expect(page).toContain("Mark job complete");
  });
});

describe("Cleaner cards in the demo's look (owner, 2026-12-26: too many buttons)", () => {
  it("finds the town in addresses written without commas, never the street", () => {
    expect(addressArea("12 Elm St Bethesda MD 20814")).toBe("Bethesda, MD 20814");
    expect(addressArea("8 Oak Ave Apt 4 Silver Spring MD 20910")).toBe("Silver Spring, MD 20910");
    expect(addressArea("8 Oak Ave Apt 4 Silver Spring, MD 20910")).toBe("Silver Spring, MD 20910");
    expect(addressArea("4400 Connecticut Ave NW Washington DC 20008")).toBe("Washington, DC 20008");
    expect(addressArea("12 Elm St, Bethesda MD 20814")).toBe("Bethesda MD 20814");
    expect(addressArea("12 Elm St 20814")).toBe("20814");
    expect(addressArea("99 Long Hollow Winding Old Mill Rd X MD 20814")).toBe("X, MD 20814");
    for (const address of ["12 Elm St Bethesda MD 20814", "8 Oak Ave Apt 4 Silver Spring MD 20910", "12 Elm St 20814"]) {
      expect(addressArea(address)).not.toMatch(/Elm|Oak|\b12\b|\b8\b/);
    }
  });

  it("gives each card one action for its stage, and keeps pay on the card and the total in the top bar", () => {
    const page = read("client/src/pages/CleanerPortalConnected.tsx");
    const card = page.slice(page.indexOf("function JobCard("), page.indexOf("function SignaturePad("));
    expect(card).not.toContain("Contact client");
    expect(card).toContain('job.addressLocked && isNext && onSheet && <button className="cp-jc__btn cp-jc__btn--dark" onClick={() => onSheet("eta")}>Start driving</button>');
    expect(card).toContain("openDirections(job.address)}>Navigate</button>");
    expect(card).toContain('onSheet?.("arrive")}>I’ve arrived</button>');
    expect(card).toContain('onSheet?.("late")}>Running late?</button>');
    expect(card).toContain("{atHome && <button");
    expect(card).toContain("Team pay <b>{formatMoney(job.basePay)}</b>");
    expect(page).not.toContain('className="cp-hero"');
    expect(page).toContain('<div className="cp-dayhead__pay"><span>Team pay</span><strong>{formatMoney(dailyTeamPayment)}</strong>');
    expect(page).toContain("Leave by {leaveByLabel} for");
    // Only one Start driving at a time: none while the team is already on the way to a job.
    expect(page).toContain("const leaveJob = drivingNow ? null : todayJobs.find(");
    // Contact client stays in the job screen.
    expect(page.slice(page.indexOf("function JobDrawer("))).toContain("Contact client");
  });

  it("opens the job screen straight on the sheet the card button asked for", () => {
    const page = read("client/src/pages/CleanerPortalConnected.tsx");
    expect(page).toContain('const [etaOpen, setEtaOpen] = useState(initialSheet === "eta");');
    expect(page).toContain('const [lateOpen, setLateOpen] = useState(initialSheet === "late");');
    expect(page).toContain('const [arrivalConfirm, setArrivalConfirm] = useState(initialSheet === "arrive");');
  });
});
